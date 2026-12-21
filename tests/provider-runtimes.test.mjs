import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { createProviderRuntimes } from '../src/provider-runtimes.mjs'
import { application } from '../src/application.mjs'

function makeSut(t, {
  installed = true, initialPin = '0.177.1', searchPath, probe, readAccountFile = () => null, permissionStat,
  readAcl = async () => { throw Error('Unexpected ACL lookup') }, files, homeSuffix = '',
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'factory-runtimes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  const modules = join(root, 'node_modules')
  const sdkLink = join(modules, '@openai/codex-sdk')
  const calls = []
  const write = (file, content, mode = 0o644) => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o755 })
    writeFileSync(file, content, { mode })
  }
  const pin = value => write(join(root, 'package.json'), JSON.stringify({ optionalDependencies: { '@openai/codex-sdk': value } }))
  const install = value => {
    const sdk = join(modules, '.pnpm', 'sdk-' + value, 'node_modules/@openai/codex-sdk')
    write(join(sdk, 'package.json'), JSON.stringify({ name: '@openai/codex-sdk', version: value }))
    write(join(sdk, 'dist/index.mjs'), 'export class Codex {}\n')
    const cli = join(sdk, 'node_modules/@openai/codex')
    write(join(cli, 'package.json'), JSON.stringify({ name: '@openai/codex', version: value }))
    write(join(cli, 'bin/codex.js'), "if(process.argv.slice(2).join(' ')!=='login --device-auth')process.exitCode=1;else console.log('ABCD-1234')\n")
    mkdirSync(dirname(sdkLink), { recursive: true, mode: 0o755 })
    rmSync(sdkLink, { force: true })
    symlinkSync(sdk, sdkLink)
    return sdk
  }
  pin(initialPin)
  const first = installed ? install('0.173.0') : null
  const bin = join(home, '.local/bin')
  mkdirSync(bin, { recursive: true, mode: 0o755 })
  const native = (name, linked = name === 'claude') => {
    const file = name === 'claude' ? join(home, '.local/share/claude/versions/2.1.3')
      : linked ? join(home, '.antigravity/antigravity-cli/bin/agy') : join(bin, name)
    write(file, Buffer.from([0x7f, 0x45, 0x4c, 0x46]), 0o755)
    if (linked) symlinkSync(file, join(bin, name))
    return file
  }
  const start = (path = searchPath ?? bin) => createProviderRuntimes({
    root, home: home + homeSuffix, searchPath: path, readAccountFile, permissionStat, readAcl, files,
    resolveSdk: () => {
      if (!first) throw Object.assign(new Error('fixture-private'), { code: 'ERR_MODULE_NOT_FOUND' })
      return pathToFileURL(join(first, 'dist/index.mjs')).href
    },
    probe: async (command, args, options) => {
      calls.push({ command, args, options })
      if (probe) return probe(command, args, options)
      const target = args.at(-2)
      if (target === '/agy') return { stdout: 'agy version 1.2.3\n' }
      if (target === '/claude') return { stdout: '2.1.3 (Claude Code)\n' }
      return { stdout: 'codex-cli ' + (target.includes('sdk-0.177.1') ? '0.177.1' : '0.173.0') }
    },
  })
  return { root, home, bin, modules, first, calls, runtimes: start(), start, pin, install, native, write }
}

test('the SDK owns the nested CLI and disk refresh preserves the actual loaded version', async t => {
  const sut = makeSut(t)
  sut.write(join(sut.modules, '@openai/codex/bin/codex.js'), 'throw Error("wrong CLI")')
  const before = await sut.runtimes.inspect()
  assert.equal(before.codexSdk.loadedVersion, null)
  assert.equal(before.codexSdk.version, '0.173.0')
  assert.equal(before.codexSdk.pin, '0.177.1')
  assert.equal(before.codexSdk.installRequired, true)
  assert.equal(before.codexSdk.restartRequired, false)
  assert.equal(before.codexCli.version, '0.173.0')
  assert.equal(sut.runtimes.codexCli(), join(sut.first, 'node_modules/@openai/codex/bin/codex.js'))
  const loaded = await sut.runtimes.loadSdk()
  assert.equal(typeof loaded.Codex, 'function')
  const current = sut.install('0.177.1')
  rmSync(sut.first, { recursive: true })
  const after = await sut.runtimes.inspect()
  assert.equal(sut.runtimes.codexCli(), join(current, 'node_modules/@openai/codex/bin/codex.js'))
  assert.equal(sut.calls.at(-1).args.at(-2), sut.runtimes.codexCli())
  assert.equal(after.codexSdk.version, '0.177.1')
  assert.equal(after.codexCli.version, '0.177.1')
  assert.equal(after.codexSdk.loadedVersion, '0.173.0')
  assert.equal(after.codexSdk.installRequired, false)
  assert.equal(after.codexSdk.restartRequired, true)
  assert.equal(await sut.runtimes.loadSdk(), loaded)
  assert.equal(after.codexSdk.installCommand, 'pnpm install --frozen-lockfile')
  assert.deepEqual(after.codexSdk.updateCommands, [
    'pnpm add --save-optional --save-exact @openai/codex-sdk@X.Y.Z',
    'npm install --package-lock-only --ignore-scripts --include=optional',
  ])
  sut.pin('0.180.0')
  assert.equal((await sut.runtimes.inspect()).codexSdk.pin, '0.180.0')
})

test('the loaded SDK requires a restart when only the pin or only the disk version differs', async t => {
  const sut = makeSut(t)
  await sut.runtimes.loadSdk()

  const { codexSdk: pinMismatch } = await sut.runtimes.inspect()
  assert.equal(pinMismatch.loadedVersion, '0.173.0')
  assert.equal(pinMismatch.version, '0.173.0')
  assert.equal(pinMismatch.pin, '0.177.1')
  assert.equal(pinMismatch.restartRequired, true)

  const disk = makeSut(t, { initialPin: '0.173.0' })
  await disk.runtimes.loadSdk()
  disk.install('0.177.1')
  const { codexSdk: diskMismatch } = await disk.runtimes.inspect()
  assert.equal(diskMismatch.loadedVersion, '0.173.0')
  assert.equal(diskMismatch.pin, '0.173.0')
  assert.equal(diskMismatch.version, '0.177.1')
  assert.equal(diskMismatch.restartRequired, true)
})

test('a pin change before the first inspection requires a restart even without an SDK import', async t => {
  const sut = makeSut(t, { initialPin: '0.173.0' })
  sut.pin('0.177.1')
  sut.install('0.177.1')
  const report = await sut.runtimes.inspect()
  assert.equal(report.codexSdk.pin, '0.177.1')
  assert.equal(report.codexSdk.version, '0.177.1')
  assert.equal(report.codexSdk.loadedVersion, null)
  assert.equal(report.codexSdk.installRequired, false)
  assert.equal(report.codexSdk.restartRequired, true)
  assert.match(report.guidance.restart, /pinned version changed since startup/)
  assert.match(report.guidance.restart, /restart the Factory when idle before starting new activities/)
  assert.match(report.guidance.restart, /Check versions again after restarting/)
  assert.equal((await sut.runtimes.inspect()).codexSdk.restartRequired, true)

  const restarted = await sut.start().inspect()
  assert.equal(restarted.codexSdk.pin, '0.177.1')
  assert.equal(restarted.codexSdk.version, '0.177.1')
  assert.equal(restarted.codexSdk.loadedVersion, null)
  assert.equal(restarted.codexSdk.installRequired, false)
  assert.equal(restarted.codexSdk.restartRequired, false)
})

test('the first SDK import and operational CLI follow a refreshed link even while the old package exists', async t => {
  const sut = makeSut(t)
  assert.equal((await sut.runtimes.inspect()).codexCli.version, '0.173.0')
  const current = sut.install('0.177.1')
  const report = await sut.runtimes.inspect()
  assert.equal(report.codexSdk.loadedVersion, null)
  assert.equal(report.codexCli.version, '0.177.1')
  assert.equal(sut.runtimes.codexCli(), join(current, 'node_modules/@openai/codex/bin/codex.js'))
  assert.equal(sut.calls.at(-1).args.at(-2), sut.runtimes.codexCli())
  const loaded = await sut.runtimes.loadSdk()
  assert.equal(loaded, await import(pathToFileURL(join(current, 'dist/index.mjs')).href))
  const { codexSdk } = await sut.runtimes.inspect()
  assert.equal(codexSdk.loadedVersion, '0.177.1')
  assert.equal(codexSdk.restartRequired, false)
})

test('optional SDK absence does not prevent other providers or expose failure details', async t => {
  const sut = makeSut(t, { installed: false })
  sut.native('agy')
  const result = await sut.runtimes.inspect()
  assert.equal(result.codexSdk.status, 'missing')
  assert.equal(result.codexCli.status, 'missing')
  assert.equal(result.claude.status, 'missing')
  assert.equal(result.agy.version, '1.2.3')
  assert.equal(result.agy.updateCommand, 'agy update')
  assert.equal(result.claude.updateCommand, null)
  assert.equal(sut.calls.length, 1)
  assert.throws(() => sut.runtimes.codexCli(), /optional Codex SDK/)
  await assert.rejects(sut.runtimes.loadSdk(), /optional Codex SDK/)
  assert.doesNotMatch(JSON.stringify(result), /fixture-private|factory-runtimes-/)
})

test('version probes use fixed isolated arguments, bounded output and no inherited credentials', async t => {
  const sut = makeSut(t)
  sut.native('agy')
  sut.native('claude')
  const result = await sut.runtimes.inspect()
  assert.equal(result.claude.updateCommand, 'claude update')
  assert.equal(result.claude.version, '2.1.3')
  assert.equal(sut.calls.length, 3)
  for (const { command, args, options } of sut.calls) {
    assert.equal(command, '/usr/bin/bwrap')
    assert.equal(args.at(-1), '--version')
    assert.ok(args.includes('--unshare-all') && args.includes('--clearenv'))
    assert.ok(!args.includes('--share-net') && !args.includes('--bind'))
    assert.ok(!args.includes('update') && !args.includes('login') && !args.includes('usage'))
    assert.deepEqual(options.env, {})
    assert.equal(options.timeout, 5000)
    assert.equal(options.maxBuffer, 4096)
    assert.equal(options.shell, false)
  }
  assert.doesNotMatch(JSON.stringify(result), /factory-runtimes-|node_modules|auth\.json/)
})

test('a trailing slash in HOME does not stall or bypass ancestor checks', async t => {
  const sut = makeSut(t, { installed: false, homeSuffix: '/' })
  sut.native('agy')
  // A timer in the same event loop cannot interrupt a synchronous ancestor walk.
  const inspect = () => runInNewContext('inspect()', { inspect: sut.runtimes.inspect }, { timeout: 500 })
  assert.equal((await inspect()).agy.version, '1.2.3')
  chmodSync(sut.home, 0o777)
  assert.equal((await inspect()).agy.status, 'unavailable')
  assert.equal(sut.calls.length, 1)
})

test('working managed clients offer official guides without native update commands', async t => {
  const system = path => join(sut.root, 'system', path)
  const sut = makeSut(t, {
    installed: false, searchPath: '/usr/bin', permissionStat: path => lstatSync(system(path)),
    files: { locate: candidate => candidate, open: file => openSync(system(file), 'r') },
  })
  for (const name of ['agy', 'claude']) {
    sut.write(system('/usr/bin/' + name), Buffer.from([0x7f, 0x45, 0x4c, 0x46]), 0o755)
  }
  const app = application({ root: join(sut.root, 'data'), origin: 'http://localhost', runtimes: sut.runtimes })
  t.after(() => app.close())
  const result = await app.command('factory.runtimes', {})
  for (const [name, version, officialUrl] of [
    ['agy', '1.2.3', 'https://antigravity.google/'],
    ['claude', '2.1.3', 'https://code.claude.com/docs/en/setup'],
  ]) {
    assert.deepEqual(result[name], { status: 'installed', version, installation: 'managed', updateCommand: null, officialUrl })
  }
  assert.equal(sut.calls.length, 2)
})

test('owner-only directories protect group-writable native installations until permissions change', async t => {
  const sut = makeSut(t, { installed: false })
  const local = join(sut.home, '.local')
  const agy = sut.native('agy')
  const claude = sut.native('claude')
  chmodSync(sut.home, 0o755)
  chmodSync(local, 0o700)
  for (const path of [sut.bin, agy, dirname(claude), claude]) chmodSync(path, 0o775)
  const result = await sut.runtimes.inspect()
  assert.equal(result.agy.version, '1.2.3')
  assert.equal(result.claude.version, '2.1.3')
  assert.equal(result.agy.updateCommand, 'agy update')
  assert.equal(result.claude.updateCommand, 'claude update')
  assert.equal(sut.calls.length, 2)

  chmodSync(local, 0o755)
  const exposed = await sut.runtimes.inspect()
  assert.equal(exposed.agy.status, 'unavailable')
  assert.equal(exposed.claude.status, 'unavailable')
  assert.equal(sut.calls.length, 2)
})

function privateAccounts(uid, gid) {
  return {
    '/etc/nsswitch.conf': 'passwd: files systemd\ngroup: files systemd\n',
    '/etc/passwd': `operator:x:${uid}:${gid}::/home/operator:/bin/sh\n`,
    '/etc/group': `operator:x:${gid}:operator\n`,
  }
}

for (const [name, expectedVersion, officialUrl] of [
  ['claude', '2.1.3', 'https://code.claude.com/docs/en/setup'],
  ['agy', '1.2.3', 'https://antigravity.google/'],
]) {
  const installedClient = { status: 'installed', version: expectedVersion, installation: 'native', updateCommand: name + ' update', officialUrl }
  const unavailableClient = { status: 'unavailable', version: null, installation: 'unknown', updateCommand: null, officialUrl }

  test(name + ' rejects PATH traversal across a symlink before normalization', async t => {
    const sut = makeSut(t, { installed: false })
    sut.native(name)
    const alternate = join(sut.home, 'alternate')
    mkdirSync(join(alternate, 'sub'), { recursive: true })
    symlinkSync(join(alternate, 'sub'), join(sut.home, '.local/alias'))
    sut.write(join(alternate, 'bin', name), 'alternate client', 0o755)
    const ambiguous = sut.home + '/.local/alias/../bin'
    assert.equal(readFileSync(ambiguous + '/' + name, 'utf8'), 'alternate client')
    assert.equal(join(ambiguous, name), join(sut.bin, name))

    const runtimes = sut.start([ambiguous, sut.bin].join(delimiter))
    assert.deepEqual((await runtimes.inspect())[name], unavailableClient)
    assert.equal(sut.calls.length, 0)
    assert.deepEqual((await sut.runtimes.inspect())[name], installedClient)
    assert.equal(sut.calls.length, 1)
  })

  test(name + ' accepts direct relative links and rejects hidden intermediate links', async t => {
    const sut = makeSut(t, { installed: false })
    const target = sut.native(name, true)
    const candidate = join(sut.bin, name)
    rmSync(candidate)
    symlinkSync(relative(sut.bin, target), candidate)
    assert.deepEqual((await sut.runtimes.inspect())[name], installedClient)
    assert.equal(sut.calls.length, 1)

    const intermediate = join(sut.home, 'intermediate', name)
    mkdirSync(dirname(intermediate))
    chmodSync(dirname(intermediate), 0o777)
    symlinkSync(target, intermediate)
    rmSync(candidate)
    symlinkSync(intermediate, candidate)
    assert.deepEqual((await sut.runtimes.inspect())[name], unavailableClient)
    assert.equal(sut.calls.length, 1)
  })

  test(name + ' verifies the original link directory independently of its physical target', async t => {
    const uid = process.getuid()
    const gid = process.getgid()
    const accounts = privateAccounts(uid, gid)
    let foreignOwner = false
    let acl = 'user::rwx\ngroup::rwx\nother::r-x\n'
    const lookups = []
    const sut = makeSut(t, {
      installed: false,
      readAccountFile: path => accounts[path],
      permissionStat: path => {
        const info = lstatSync(path)
        if (path === sut.bin) Object.assign(info, { uid: foreignOwner ? uid + 1 : uid, gid })
        return info
      },
      readAcl: async (_, args) => {
        lookups.push(args.slice(args.indexOf('--') + 1))
        if (!acl) throw new Error('ACL unavailable')
        return { stdout: acl, stderr: '' }
      },
    })
    const target = sut.native(name, true)
    const local = join(sut.home, '.local')
    chmodSync(sut.home, 0o755)
    chmodSync(local, 0o700)
    chmodSync(sut.bin, 0o775)
    const accepted = async () => {
      const client = (await sut.runtimes.inspect())[name]
      assert.deepEqual(client, installedClient)
    }
    const rejected = async () => {
      const calls = sut.calls.length
      const client = (await sut.runtimes.inspect())[name]
      assert.deepEqual(client, unavailableClient)
      assert.equal(sut.calls.length, calls)
    }
    await accepted()
    assert.equal(sut.calls.length, 1)
    assert.deepEqual(lookups, [])
    chmodSync(sut.bin, 0o777)
    await rejected()
    chmodSync(sut.bin, 0o775)
    foreignOwner = true
    await rejected()
    foreignOwner = false
    chmodSync(local, 0o755)
    await accepted()
    assert.deepEqual(lookups, [[sut.bin]])
    acl = 'user::rwx\nuser:' + (uid + 1) + ':rwx\ngroup::r-x\nmask::rwx\nother::r-x\n'
    await rejected()
    acl = null
    await rejected()
    assert.equal(lookups.length, 3)
    delete accounts['/etc/group']
    await rejected()
    assert.equal(lookups.length, 3)
    chmodSync(sut.bin, 0o755)
    chmodSync(dirname(target), 0o777)
    await rejected()
    assert.equal(sut.calls.length, 2)
  })
}

test('a private primary group permits pnpm files and directories but shared or uncertain groups do not', async t => {
  const uid = process.getuid()
  const gid = process.getgid()
  const accounts = privateAccounts(uid, gid)
  let foreignGroup = false
  let aclPath
  const lookups = []
  const sut = makeSut(t, {
    readAcl: async (command, args, options) => {
      lookups.push({ command, args, options })
      if (aclPath === 'missing') throw Object.assign(new Error('ACL tool unavailable'), { code: 'ENOENT' })
      const stdout = args.slice(args.indexOf('--') + 1).map(path => path === aclPath
        ? 'user::rwx\nuser:' + (uid + 1) + ':rwx\ngroup::r-x\nmask::rwx\nother::r-x\n'
        : 'user::rwx\ngroup::rwx\nother::r-x\n').join('\n')
      return { stdout, stderr: '' }
    },
    readAccountFile: path => accounts[path],
    permissionStat: path => Object.assign(lstatSync(path), { gid: foreignGroup ? gid + 1 : gid }),
  })
  const cli = join(sut.first, 'node_modules/@openai/codex/bin/codex.js')
  const groupWritablePaths = []
  for (let current = cli; ; current = dirname(current)) {
    chmodSync(current, 0o775)
    groupWritablePaths.unshift(current)
    if (current === sut.modules) break
  }
  const result = await sut.runtimes.inspect()
  assert.equal(result.codexCli.version, '0.173.0')
  assert.equal(sut.calls.length, 1)
  assert.deepEqual(lookups, [{
    command: '/usr/bin/getfacl',
    args: ['--access', '--omit-header', '--numeric', '--absolute-names', '--no-effective', '--', ...groupWritablePaths],
    options: { env: { LC_ALL: 'C' }, cwd: '/', timeout: 1500, maxBuffer: 4096, killSignal: 'SIGKILL', shell: false },
  }])
  const { args } = sut.calls[0]
  assert.deepEqual(args.slice(args.indexOf('--')), ['--', '/node', cli, '--version'])
  assert.doesNotMatch(JSON.stringify(result), /\/home\/operator|\/etc\/group/)

  sut.pin(result.codexSdk.version)
  const rejected = async () => {
    const report = await sut.runtimes.inspect()
    assert.equal(report.codexSdk.status, 'installed')
    assert.equal(report.codexSdk.installRequired, false)
    assert.equal(report.codexCli.status, 'unavailable')
    assert.equal(report.codexCli.version, null)
    assert.equal(sut.calls.length, 1)
  }
  for (aclPath of [sut.modules, dirname(cli), cli, 'missing']) await rejected()
  aclPath = undefined
  accounts['/etc/group'] = `operator:x:${gid}:operator,peer\n`
  await rejected()
  accounts['/etc/group'] = `operator:x:${gid}:\n`
  accounts['/etc/passwd'] += `peer:x:${uid + 1}:${gid}::/home/peer:/bin/sh\n`
  await rejected()
  accounts['/etc/passwd'] = `operator:x:${uid}:${gid}::/home/operator:/bin/sh\n`
  foreignGroup = true
  await rejected()
  foreignGroup = false
  accounts['/etc/nsswitch.conf'] = 'passwd: files sss\ngroup: files sss\n'
  await rejected()
  accounts['/etc/nsswitch.conf'] = 'passwd: files\ngroup: files\n'
  delete accounts['/etc/group']
  await rejected()
  accounts['/etc/group'] = `operator:x:${gid}:\n`
  assert.equal((await sut.runtimes.inspect()).codexCli.status, 'installed')
  assert.equal(sut.calls.length, 2)
})

test('private ancestors never excuse world writes, foreign owners or exposed hard links', async t => {
  let foreignOwner = false
  const sut = makeSut(t, {
    installed: false,
    permissionStat: path => {
      const info = lstatSync(path)
      if (foreignOwner && path === sut.bin) info.uid = process.getuid() + 1
      return info
    },
  })
  const agy = sut.native('agy')
  chmodSync(join(sut.home, '.local'), 0o700)
  const rejected = async () => {
    const report = await sut.runtimes.inspect()
    assert.equal(report.agy.status, 'unavailable')
    assert.equal(report.agy.updateCommand, null)
    assert.equal(sut.calls.length, 0)
  }
  chmodSync(sut.bin, 0o777)
  await rejected()
  chmodSync(sut.bin, 0o775)
  chmodSync(agy, 0o777)
  await rejected()
  chmodSync(agy, 0o775)
  foreignOwner = true
  await rejected()
  foreignOwner = false
  linkSync(agy, join(sut.root, 'other-link'))
  await rejected()
})

test('an unsafe first PATH match blocks a later valid native client', async t => {
  const sut = makeSut(t, { installed: false })
  const target = sut.native('agy', true)
  const runtimes = sut.start([sut.bin, dirname(target)].join(delimiter))
  chmodSync(sut.bin, 0o777)
  assert.deepEqual((await runtimes.inspect()).agy, {
    status: 'unavailable', version: null, installation: 'unknown', updateCommand: null,
    officialUrl: 'https://antigravity.google/',
  })
  assert.equal(sut.calls.length, 0)

  rmSync(join(sut.bin, 'agy'))
  assert.deepEqual((await runtimes.inspect()).agy, {
    status: 'installed', version: '1.2.3', installation: 'native', updateCommand: 'agy update',
    officialUrl: 'https://antigravity.google/',
  })
  assert.equal(sut.calls.length, 1)
})

test('untrusted wrappers, writable executables and escaped links are never launched', async t => {
  const sut = makeSut(t, { installed: false })
  sut.write(join(sut.bin, 'agy'), '#!/bin/sh\necho unsafe', 0o755)
  const outside = join(sut.root, 'outside')
  sut.write(outside, Buffer.from([0x7f, 0x45, 0x4c, 0x46]), 0o755)
  symlinkSync(outside, join(sut.bin, 'claude'))
  let result = await sut.runtimes.inspect()
  assert.equal(result.agy.status, 'unavailable')
  assert.equal(result.claude.status, 'unavailable')
  assert.equal(result.claude.updateCommand, null)
  assert.match(result.claude.officialUrl, /^https:\/\//)
  const agy = sut.native('agy')
  chmodSync(agy, 0o777)
  result = await sut.runtimes.inspect()
  assert.equal(result.agy.status, 'unavailable')
  assert.equal(sut.calls.length, 0)
})

test('partial probe failures and malformed versions are sanitized independently', async t => {
  const sut = makeSut(t, { probe: async (_, args) => {
    if (args.at(-2) === '/agy') throw Object.assign(new Error('private-token /private/path'), { code: 'ETIMEDOUT' })
    if (args.at(-2) === '/claude') return { stdout: '2.1.3 (Claude Code)\nprivate-token' }
    return { stdout: 'codex-cli 0.173.0' }
  } })
  sut.native('agy')
  sut.native('claude')
  const result = await sut.runtimes.inspect()
  assert.equal(result.agy.status, 'unavailable')
  assert.equal(result.claude.status, 'unavailable')
  assert.equal(result.codexCli.status, 'installed')
  assert.doesNotMatch(JSON.stringify(result), /private-token|private\/path|ETIMEDOUT/)
  sut.pin(result.codexSdk.version)
  rmSync(join(sut.first, 'node_modules/@openai/codex/bin/codex.js'))
  const broken = await sut.runtimes.inspect()
  assert.equal(broken.codexSdk.status, 'installed')
  assert.equal(broken.codexCli.status, 'missing')
  assert.equal(broken.codexSdk.installRequired, true)
})

test('the application checks versions only on demand and rejects executable or provider inputs', async t => {
  const sut = makeSut(t)
  const app = application({ root: join(sut.root, 'data'), origin: 'http://localhost', runtimes: sut.runtimes,
    providerReadiness: async () => assert.fail('No account checks expected') })
  t.after(() => app.close())
  await app.command('overview', { view: 'dashboard' })
  assert.equal(sut.calls.length, 0)
  for (const input of [null, [], 'codex', { provider: 'claude' }, { executable: '/tmp/agy' }, { args: ['update'] }, { id: 'task' }]) {
    await assert.rejects(app.command('factory.runtimes', input), /empty object/)
  }
  const settings = app.store.list('settings')
  const entries = readdirSync(app.store.root).sort()
  const result = await app.command('factory.runtimes', {})
  assert.equal(result.codexSdk.version, '0.173.0')
  assert.equal(sut.calls.length, 1)
  assert.deepEqual(app.store.list('settings'), settings)
  assert.deepEqual(readdirSync(app.store.root).sort(), entries)
  assert.equal(app.store.list('tasks').length, 0)
  assert.match(result.guidance.endpoint, /operator-supplied/)
  assert.match(result.guidance.models, /separately/)
  assert.equal(readFileSync(join(sut.root, 'package.json'), 'utf8').includes('0.177.1'), true)
})

test('device login uses the SDK CLI without a global command', async t => {
  const sut = makeSut(t)
  const app = application({ root: join(sut.root, 'data'), origin: 'http://localhost', runtimes: sut.runtimes })
  t.after(() => app.close())
  assert.equal((await app.command('auth.start', { kind: 'codex' })).status, 'running')
  let result
  for (let attempt = 0; attempt < 100; attempt++) {
    result = await app.command('auth.inspect', { kind: 'codex' })
    if (result.status !== 'running') break
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal(result.status, 'completed')
  assert.equal(result.deviceCode, 'ABCD-1234')
  assert.equal(sut.calls.length, 0)
})
