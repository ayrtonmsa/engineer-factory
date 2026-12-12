import { execFile } from 'node:child_process'
import { accessSync, closeSync, constants, lstatSync, openSync, readlinkSync, readSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { assert, inside, readJson, textFile } from './files.mjs'

const execute = promisify(execFile)
const product = fileURLToPath(new URL('../', import.meta.url))
const sdkName = '@openai/codex-sdk'
const cliName = '@openai/codex/bin/codex.js'
const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
const version = value => typeof value === 'string' && versionPattern.test(value) ? value : null
const state = (status, value = null) => ({ status, version: value })
const unavailable = () => state('unavailable')
const missing = () => state('missing')
const official = { agy: 'https://antigravity.google/', claude: 'https://code.claude.com/docs/en/setup' }

// A matching primary GID alone does not establish exclusive group membership.
function hasPrivatePrimaryGroup(readAccountFile) {
  try {
    const uid = process.getuid()
    const gid = process.getgid()
    const lines = path => readAccountFile(path).split('\n').map(line => line.trim())
      .filter(line => line && !line.startsWith('#'))
    const sources = lines('/etc/nsswitch.conf').map(line => line.split('#')[0].trim())
      .filter(line => /^(?:passwd|group|initgroups)\s*:/.test(line))
    for (const database of ['passwd', 'group', 'initgroups']) {
      const entries = sources.filter(line => line.split(':')[0].trim() === database)
      if (!entries.length && database === 'initgroups') continue
      if (entries.length !== 1 || !/:\s*files(?:\s+systemd)?$/.test(entries[0])) return false
    }
    const users = lines('/etc/passwd').map(line => line.split(':'))
    const groups = lines('/etc/group').map(line => line.split(':'))
    if (users.some(row => row.length !== 7 || !/^\d+$/.test(row[2]) || !/^\d+$/.test(row[3])) ||
        groups.some(row => row.length !== 4 || !/^\d+$/.test(row[2]))) return false
    const owners = users.filter(row => Number(row[2]) === uid || Number(row[3]) === gid)
    const matches = groups.filter(row => Number(row[2]) === gid)
    if (owners.length !== 1 || matches.length !== 1) return false
    const [name, , owner, primary] = owners[0]
    const [group, , , members] = matches[0]
    return Boolean(name && name === group && Number(owner) === uid && Number(primary) === gid &&
      users.filter(row => row[0] === name).length === 1 && groups.filter(row => row[0] === group).length === 1 &&
      (!members || members.split(',').every(member => member === name)))
  } catch { return false }
}

// On Linux the group bits can describe an ACL mask shared with named users and groups.
async function checkAccessAcls(paths, readAcl) {
  if (!paths.length) return
  const { stdout, stderr } = await readAcl('/usr/bin/getfacl',
    ['--access', '--omit-header', '--numeric', '--absolute-names', '--no-effective', '--', ...paths],
    { env: { LC_ALL: 'C' }, cwd: '/', timeout: 1500, maxBuffer: 4096, killSignal: 'SIGKILL', shell: false })
  const entries = stdout.trimEnd().split(/\n+/)
  // Only a complete base ACL proves that the group bits belong to the owning group alone.
  const base = [/^user::[r-][w-][x-]$/, /^group::[r-]w[x-]$/, /^other::[r-]-[x-]$/]
  assert(!stderr && entries.length === paths.length * 3 && entries.every((line, i) => base[i % 3].test(line)),
    'Unverified executable access permissions.')
}

function createFileVerifier(readAccountFile, permissionStat, readAcl) {
  let primaryGroupIsPrivate
  function protectedByPrivateGroup(gid) {
    if (gid !== process.getgid?.()) return false
    primaryGroupIsPrivate ??= hasPrivatePrimaryGroup(readAccountFile)
    return primaryGroupIsPrivate
  }
  return async function trustedFile(file, root, { parentsOnly = false } = {}) {
    assert(isAbsolute(root), 'Expected an absolute trust boundary.')
    const boundary = resolve(root)
    assert(inside(boundary, file), 'Unexpected executable location.')
    const chain = []
    for (let current = parentsOnly ? dirname(file) : file; ; current = dirname(current)) {
      chain.push(current)
      if (current === boundary) break
      assert(dirname(current) !== current, 'Unreachable trust boundary.')
    }
    const aclPaths = []
    let privateParent = false
    for (const current of chain.reverse()) {
      const info = permissionStat(current)
      const owned = info.uid === process.getuid?.()
      assert((current === file ? info.isFile() : info.isDirectory()) && !(info.mode & 0o002) &&
        (owned || info.uid === 0), 'Unsafe executable permissions.')
      if (info.mode & 0o020) {
        // A hard link may also be reachable outside the private directory.
        const protectedByParent = privateParent && (current !== file || info.nlink === 1)
        assert(boundary !== '/' && owned && (protectedByParent || protectedByPrivateGroup(info.gid)),
          'Unsafe executable group permissions.')
        if (!protectedByParent) aclPaths.push(current)
      }
      if (current !== file && owned && !(info.mode & 0o077)) privateParent = true
    }
    await checkAccessAcls(aclPaths, readAcl)
  }
}

const nativeFiles = {
  locate(candidate) {
    return lstatSync(candidate, { throwIfNoEntry: false }) && realpathSync.native(candidate)
  },
  open(file) {
    accessSync(file, constants.X_OK)
    return openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  },
}

async function nativeClient(name, home, searchPath, trustedFile, files) {
  const local = join(home, '.local/bin', name)
  const agy = join(home, '.antigravity/antigravity-cli/bin/agy')
  const versions = join(home, '.local/share/claude/versions')
  const system = ['/usr/bin', '/usr/local/bin'].map(dir => join(dir, name))
  for (const dir of searchPath.split(delimiter)) {
    // Reject parent traversal before join can collapse it across a symlink.
    if (!isAbsolute(dir) || dir.split('/').includes('..')) return unavailable()
    const candidate = join(dir, name)
    const file = files.locate(candidate)
    if (!file) continue
    const managed = system.includes(file) && (system.includes(candidate) || candidate === join('/bin', name))
    const native = name === 'claude'
      ? candidate === local && dirname(file) === versions && Boolean(version(basename(file)))
      : [local, agy].includes(candidate) && [local, agy].includes(file)
    if (!managed && !native) return unavailable()
    // The update command resolves the original link by name, independently of its target.
    if (native && candidate !== file) {
      await trustedFile(candidate, home, { parentsOnly: true })
      // Only a direct link proves that no intermediate link escaped both permission checks.
      const link = readlinkSync(candidate)
      const direct = relative(dirname(candidate), file)
      if (link !== file && link !== direct && link !== './' + direct) return unavailable()
    }
    await trustedFile(file, managed ? '/' : home)
    const handle = files.open(file)
    try {
      const magic = Buffer.alloc(4)
      if (readSync(handle, magic, 0, 4, 0) !== 4 || magic.readUInt32BE() !== 0x7f454c46) return unavailable()
    } finally { closeSync(handle) }
    return { file, installation: native ? 'native' : 'managed' }
  }
  return missing()
}

function parseVersion(name, stdout) {
  if (typeof stdout !== 'string' || stdout.length > 4096) return null
  const patterns = {
    codex: /^codex-cli\s+(\d+\.\d+\.\d+)$/i,
    claude: /^(\d+\.\d+\.\d+)(?: \(Claude Code\))?$/i,
    agy: /^(?:(?:agy|Antigravity(?: CLI)?)\s+)?(?:version[: ]+)?v?(\d+\.\d+\.\d+)$/i,
  }
  return version(patterns[name].exec(stdout.trim())?.[1])
}

// Keep credentials, the network and writable host directories outside the probe.
async function probeVersion(name, file, modules, probe) {
  try {
    const target = '/' + name
    const mount = modules
      ? ['--ro-bind', process.execPath, '/node', '--ro-bind', modules, modules]
      : ['--ro-bind', file, target]
    const command = modules ? ['/node', file] : [target]
    const args = ['--die-with-parent', '--unshare-all', '--new-session', '--clearenv',
      '--ro-bind', '/usr', '/usr', '--ro-bind-try', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
      '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', ...mount,
      '--setenv', 'HOME', '/tmp', '--setenv', 'PATH', '/usr/bin', '--setenv', 'LANG', 'C',
      '--chdir', '/tmp', '--', ...command, '--version']
    const { stdout } = await probe('/usr/bin/bwrap', args, {
      env: {}, cwd: '/', timeout: 5000, maxBuffer: 4096, killSignal: 'SIGKILL', shell: false,
    })
    const value = parseVersion(name, stdout)
    return value ? state('installed', value) : unavailable()
  } catch { return unavailable() }
}

export function createProviderRuntimes({
  root = product, home = homedir(), searchPath = process.env.PATH || '', probe = execute,
  readAccountFile = textFile, permissionStat = lstatSync, readAcl = execute, files = nativeFiles,
  resolveSdk = () => import.meta.resolve('@openai/codex-sdk'),
} = {}) {
  const initialPin = readPin()
  let loadedVersion = null
  let loading

  function readPin() {
    try { return version(readJson(join(root, 'package.json')).optionalDependencies?.[sdkName]) }
    catch { return null }
  }

  function sdkCliFile(sdk) {
    assert(sdk.entry, 'Missing Codex SDK.')
    const file = realpathSync.native(createRequire(pathToFileURL(sdk.entry)).resolve(cliName))
    assert(file.endsWith(sep + cliName) && inside(sdk.modules, file), 'Unexpected Codex CLI location.')
    assert(statSync(file).isFile(), 'Missing Codex CLI.')
    return file
  }

  function codexCli() {
    try {
      return sdkCliFile(diskSdk())
    } catch {
      throw Object.assign(new Error('The optional Codex SDK and its CLI are unavailable.'), { code: 'ENOENT' })
    }
  }

  function packageVersion(directory) {
    const manifest = readJson(join(directory, 'package.json'))
    const value = version(manifest.version)
    assert(manifest.name === sdkName && value, 'Invalid SDK manifest.')
    return value
  }

  function sdkDirectory(entry) {
    let directory = dirname(entry)
    while (dirname(directory) !== directory) {
      if (basename(directory) === 'codex-sdk' && basename(dirname(directory)) === '@openai') return directory
      directory = dirname(directory)
    }
    throw new Error('Unrecognized SDK location.')
  }

  async function loadSdk() {
    if (!loading) loading = (async () => {
      const { entry, version: installed } = diskSdk()
      assert(entry, 'Missing Codex SDK.')
      const sdk = await import(pathToFileURL(entry).href)
      assert(typeof sdk.Codex === 'function', 'Invalid Codex SDK.')
      loadedVersion = installed
      return sdk
    })().catch(() => {
      loading = undefined
      throw new Error('The optional Codex SDK is unavailable. Check the Factory dependencies.')
    })
    return loading
  }

  function diskSdk() {
    // Node caches ESM resolution. Follow the current package link again after a pnpm update.
    let directory = resolve(root)
    while (true) {
      const modules = join(directory, 'node_modules')
      const link = join(modules, sdkName)
      if (lstatSync(link, { throwIfNoEntry: false })) {
        const physical = realpathSync.native(link)
        const boundary = realpathSync.native(modules)
        assert(inside(boundary, physical), 'Unexpected SDK installation.')
        const resolvedEntry = fileURLToPath(resolveSdk())
        const entry = join(physical, relative(sdkDirectory(resolvedEntry), resolvedEntry))
        assert(inside(physical, entry) && statSync(entry).isFile(), 'Missing SDK entry.')
        return { ...state('installed', packageVersion(physical)), entry, modules: boundary }
      }
      if (dirname(directory) === directory) return missing()
      directory = dirname(directory)
    }
  }

  async function inspectCli(sdk, trustedFile) {
    if (!sdk.entry) return sdk.status === 'missing' ? missing() : unavailable()
    try {
      const file = sdkCliFile(sdk)
      // A missing ACL tool prevents verification of an already located CLI.
      try { await trustedFile(file, sdk.modules) } catch { return unavailable() }
      const manifest = readJson(join(dirname(dirname(file)), 'package.json'))
      assert(manifest.name === '@openai/codex' && version(manifest.version), 'Invalid Codex CLI manifest.')
      return await probeVersion('codex', file, sdk.modules, probe)
    } catch (error) {
      return ['MODULE_NOT_FOUND', 'ENOENT'].includes(error.code) ? missing() : unavailable()
    }
  }

  async function inspectNative(name, trustedFile) {
    const guidance = { officialUrl: official[name], updateCommand: null, installation: 'unknown' }
    try {
      const client = await nativeClient(name, home, searchPath, trustedFile, files)
      if (!client.file) return { ...client, ...guidance }
      const result = await probeVersion(name, client.file, null, probe)
      return { ...result, ...guidance, installation: client.installation,
        updateCommand: result.status === 'installed' && client.installation === 'native' ? name + ' update' : null }
    } catch { return { ...unavailable(), ...guidance } }
  }

  async function inspect() {
    const pin = readPin()
    let sdk
    try { sdk = diskSdk() } catch { sdk = unavailable() }
    const trustedFile = createFileVerifier(readAccountFile, permissionStat, readAcl)
    const [codexCli, agy, claude] = await Promise.all([
      inspectCli(sdk, trustedFile), inspectNative('agy', trustedFile), inspectNative('claude', trustedFile),
    ])
    const loadedSdkMismatch = Boolean(loadedVersion && (loadedVersion !== sdk.version || (pin && loadedVersion !== pin)))
    return {
      codexSdk: { status: sdk.status, version: sdk.version, pin, loadedVersion,
        installRequired: Boolean(pin && (pin !== sdk.version || codexCli.status === 'missing')),
        restartRequired: pin !== initialPin || loadedSdkMismatch,
        installCommand: 'pnpm install --frozen-lockfile',
        updateCommands: ['pnpm add --save-optional --save-exact @openai/codex-sdk@X.Y.Z', 'npm install --package-lock-only --ignore-scripts --include=optional'],
      },
      codexCli, agy, claude,
      guidance: {
        sdk: 'Run the install command in the Factory checkout to restore the pinned optional SDK and its CLI. For a new pin, replace X.Y.Z with the approved version, run both update commands and review the manifest and both lockfiles together.',
        restart: 'If the pinned version changed since startup or the loaded SDK differs from the installed or pinned version, finish installing dependencies and restart the Factory when idle before starting new activities. Check versions again after restarting.',
        native: 'Use the update command only for a confirmed native installation. Otherwise follow the official installation guide or use the original package manager.',
        models: 'Choose the model separately. Updating a client does not select a provider or model.',
        endpoint: 'OpenAI-compatible uses an operator-supplied endpoint. This check does not contact it.',
      },
    }
  }
  return { codexCli, loadSdk, inspect }
}

export const providerRuntimes = createProviderRuntimes()
