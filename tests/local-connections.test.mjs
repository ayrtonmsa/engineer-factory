import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application } from '../src/application.mjs'

function makeSut(t, kind = 'cli') {
  const root = mkdtempSync(join(tmpdir(), 'factory-manual-'))
  const app = application({ root, origin: 'http://127.0.0.1:4328' })
  t.after(() => { app.close(); rmSync(root, { recursive: true, force: true }) })
  const cwd = join(root, 'connection-work', 'fixture')
  mkdirSync(cwd, { recursive: true, mode: 0o700 })
  const file = join(root, 'connection-profiles.json'), executable = join(root, 'fixture-client')
  const profile = { id: 'fixture', account: 'demo-user', kind, executable, cwd: 'fixture', args: [], env: [], ...(kind === 'cli' ? { status: ['status'], reads: [{ name: 'listIssues', args: ['list', 'fixed argument'] }] } : {}) }
  const save = (profiles = [profile]) => writeFileSync(file, JSON.stringify({ version: 1, profiles, bindings: [] }), { mode: 0o600 })
  const source = `#!${process.execPath}
const fs = require('node:fs')
const mode = fs.existsSync('mode') ? fs.readFileSync('mode','utf8') : ''
const args = process.argv.slice(2)
fs.appendFileSync('calls', JSON.stringify({args,env:Object.keys(process.env),pid:process.pid})+'\\n')
if(mode==='hang') setInterval(()=>{},1000)
else if(mode==='failure'){console.error('private-fixture-diagnostic');process.exitCode=2}
else if(mode==='large') process.stdout.write('a'.repeat(70000))
else if(args[0]==='status') console.log(JSON.stringify({authenticated:mode!=='installed',account:mode==='other'?'someone-else':'demo-user'}))
else if(args[0]==='list') console.log('fixture issues')
else {
 const lines = require('node:readline').createInterface({input:process.stdin})
 lines.on('line',line=>{
   const m=JSON.parse(line)
   if(m.id===undefined)return
   fs.appendFileSync('methods',m.method+'\\n')
   const result=m.method==='initialize'?{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:m.method==='tools/list'?{tools:[{name:'listIssues',annotations:{readOnlyHint:true},inputSchema:{type:'object',properties:mode==='changed'?{id:{type:'string'}}:{}}},{name:'getFile',annotations:{readOnlyHint:true},inputSchema:{type:'object'}},{name:'getUnknown',inputSchema:{type:'object'}}]}:{content:[{type:'text',text:'fixture MCP read'}]}
   if(m.method==='tools/list'&&mode==='schemas'){
     for(const [name,additionalProperties] of [['listClosed',false],['listOpen',true],['listEmpty',{}],['listTyped',{type:'string'}]]){
       result.tools.push({name,annotations:{readOnlyHint:true},inputSchema:{type:'object',additionalProperties}})
     }
   }
   console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result}))
 })
}`
  writeFileSync(executable, source, { mode: 0o700 })
  save()
  const command = app.command
  const select = async () => {
    const [item] = await command('connector.profiles')
    return command('connector.select', { profileId: item.profileId, revision: item.revision })
  }
  const calls = () => existsSync(join(cwd, 'calls')) ? readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n').map(JSON.parse) : []
  const mode = value => writeFileSync(join(cwd, 'mode'), value)
  const verify = async () => {
    const record = await select()
    return { id: record.id, ...await command('connector.connect', { id: record.id, revision: record.revision }) }
  }
  const allow = async () => {
    const verified = await verify()
    const saved = await command('connector.tools', { id: verified.id, revision: verified.revision, readTools: ['listIssues'] })
    return { id: verified.id, revision: saved.revision, tool: 'listIssues' }
  }
  return { root, app, command, cwd, file, executable, profile, save, select, calls, mode, verify, allow }
}

test('private profile discovery never launches a process or exposes definitions', async t => {
  const sut = makeSut(t)
  const profiles = await sut.command('connector.profiles')
  assert.equal(profiles[0].connection, null)
  assert.equal(JSON.stringify(profiles).includes(sut.root), false)
  assert.equal(JSON.stringify(profiles).includes('fixed argument'), false)
  await sut.select()
  assert.deepEqual(sut.calls(), [])
  assert.deepEqual(sut.app.store.list('connectors'), [])
  await assert.rejects(sut.command('connector.select', { profileId: 'fixture', revision: profiles[0].revision, executable: '/bin/sh' }))
  await assert.rejects(sut.command('connector.profiles', { path: sut.file }))
  assert.deepEqual(sut.calls(), [])
})

test('CLI rechecks the exact authenticated identity and uses only fixed read arguments', async t => {
  const sut = makeSut(t)
  const input = await sut.allow()
  assert.equal(sut.calls().length, 1)
  const result = await sut.command('connector.read', input)
  assert.match(result.text, /fixture issues/)
  assert.deepEqual(sut.calls().map(call => call.args), [['status'], ['status'], ['list', 'fixed argument']])
  assert.ok(sut.calls().every(call => !call.env.includes('HOME') && !call.env.includes('PATH') && !call.env.includes('OPENAI_API_KEY')))
  await assert.rejects(sut.command('connector.read', { ...input, args: ['other'] }))
  sut.mode('other')
  await assert.rejects(sut.command('connector.read', input), /Local connection failed/)
  assert.equal(sut.calls().filter(call => call.args[0] === 'list').length, 1)
  assert.deepEqual((await sut.command('connector.profiles'))[0].connection.readTools, [])
  assert.equal(sut.app.isIdle(), true)
})

test('installation, diagnostics, oversized output and stale selections fail closed', async t => {
  const sut = makeSut(t)
  for (const mode of ['installed', 'failure', 'large']) {
    sut.mode(mode)
    await assert.rejects(sut.verify(), error => !error.message.includes('private-fixture-diagnostic') && !error.message.includes(sut.root))
  }
  sut.mode('')
  const input = await sut.allow()
  await sut.command('connector.disconnect', { id: input.id, revision: input.revision })
  await assert.rejects(sut.command('connector.read', input))
  assert.equal(existsSync(sut.file), true)
  const selected = await sut.select()
  assert.notEqual(selected.revision, input.revision)
  await assert.rejects(sut.command('connector.read', input))
  await assert.rejects(sut.command('connector.disconnect', { id: input.id, revision: input.revision }), /Stale connection revision/)
  assert.equal((await sut.command('connector.profiles'))[0].connection.revision, selected.revision)
})

test('registry rejects unsafe files, duplicate profiles, project executables and forbidden environment names', async t => {
  const sut = makeSut(t)
  sut.save([sut.profile, sut.profile])
  await assert.rejects(sut.command('connector.profiles'), /Invalid private/)
  sut.save([{ ...sut.profile, env: ['NODE_OPTIONS'] }])
  await assert.rejects(sut.command('connector.profiles'), /Invalid private/)
  sut.save(); chmodSync(sut.file, 0o644)
  await assert.rejects(sut.command('connector.profiles'), /Invalid private/)
  chmodSync(sut.file, 0o600)
  writeFileSync(sut.file, ' '.repeat(132000))
  await assert.rejects(sut.command('connector.profiles'), /Invalid private/)
  rmSync(sut.file); symlinkSync(sut.executable, sut.file)
  await assert.rejects(sut.command('connector.profiles'), /Invalid private/)
  rmSync(sut.file); sut.save()
  sut.app.store.put('projects', { id: 'fixture-project', repository: sut.root })
  await assert.rejects(sut.command('connector.profiles'), /Invalid private/)
  assert.deepEqual(sut.calls(), [])
})

test('an old window cannot disconnect a replacement account or clear its read permissions', async t => {
  const sut = makeSut(t)
  const previous = await sut.allow()
  sut.save([{ ...sut.profile, account: 'someone-else' }])
  sut.mode('other')
  const current = await sut.allow()
  assert.equal(current.id, previous.id)
  assert.notEqual(current.revision, previous.revision)
  const [profile] = await sut.command('connector.profiles')
  assert.equal(profile.account, 'someone-else')
  for (const input of [{ id: current.id }, { id: current.id, revision: previous.revision }, { id: current.id, revision: profile.revision }]) {
    await assert.rejects(sut.command('connector.disconnect', input), /Stale connection revision/)
    assert.deepEqual((await sut.command('connector.profiles'))[0].connection, profile.connection)
  }
  assert.deepEqual(profile.connection.readTools, ['listIssues'])
  assert.equal((await sut.command('connector.read', current)).text.trim(), 'fixture issues')
  await sut.command('connector.disconnect', { id: current.id, revision: current.revision })
  assert.equal((await sut.command('connector.profiles'))[0].connection, null)
})

test('profile replacement and removal invalidate prior authorization without executing reads', async t => {
  const sut = makeSut(t)
  const input = await sut.allow(), before = sut.calls().length
  sut.save([{ ...sut.profile, account: 'other' }])
  assert.equal((await sut.command('connector.profiles'))[0].connection, null)
  await assert.rejects(sut.command('connector.read', input))
  rmSync(sut.file)
  assert.deepEqual(await sut.command('connector.profiles'), [])
  assert.equal(sut.calls().length, before)
})

test('stdio discovery accepts only absent or false additionalProperties without invoking tools', async t => {
  const sut = makeSut(t, 'stdio')
  sut.mode('schemas')
  const verified = await sut.verify()
  assert.deepEqual(verified.tools.map(item => item.name), ['listIssues', 'listClosed'])
  assert.doesNotMatch(readFileSync(join(sut.cwd, 'methods'), 'utf8'), /tools\/call/)
})

test('stdio discovery is passive, enforces tool policy and detects changed schemas', async t => {
  const sut = makeSut(t, 'stdio')
  const verified = await sut.verify()
  assert.deepEqual(verified.tools.map(item => item.name), ['listIssues'])
  const methods = () => readFileSync(join(sut.cwd, 'methods'), 'utf8')
  assert.doesNotMatch(methods(), /tools\/call/)
  for (const readTools of [['getFile'], ['listIssues', 'listIssues']]) {
    await assert.rejects(sut.command('connector.tools', { id: verified.id, revision: verified.revision, readTools }))
  }
  const saved = await sut.command('connector.tools', { id: verified.id, revision: verified.revision, readTools: ['listIssues'] })
  const input = { id: verified.id, revision: saved.revision, tool: 'listIssues', arguments: {} }
  assert.equal((await sut.command('connector.read', input)).text, 'fixture MCP read')
  sut.mode('changed')
  await assert.rejects(sut.command('connector.read', input))
  assert.equal(methods().match(/tools\/call/g).length, 1)
  assert.ok(sut.calls().every(call => { try { process.kill(call.pid, 0); return false } catch (error) { return error.code === 'ESRCH' } }))
})

test('disconnect cancels a running CLI check and prevents stale completion', async t => {
  const sut = makeSut(t), previous = await sut.select()
  await sut.command('connector.disconnect', { id: previous.id, revision: previous.revision })
  const selected = await sut.select()
  assert.equal(selected.id, previous.id)
  assert.notEqual(selected.revision, previous.revision)
  sut.mode('hang')
  const running = sut.command('connector.connect', { id: selected.id, revision: selected.revision })
  const rejected = assert.rejects(running)
  for (let attempt = 0; attempt < 100 && !sut.calls().length; attempt++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(sut.app.isIdle(), false)
  await assert.rejects(sut.command('connector.connect', { id: selected.id, revision: selected.revision }), /busy/)
  const signal = sut.app.connectors.active.get(selected.id).signal
  for (const input of [{ id: selected.id }, { id: selected.id, revision: previous.revision }]) {
    await assert.rejects(sut.command('connector.disconnect', input), /Stale connection revision/)
    assert.equal(signal.aborted, false)
    assert.equal(sut.app.isIdle(), false)
    assert.equal((await sut.command('connector.profiles'))[0].connection.revision, selected.revision)
  }
  await sut.command('connector.disconnect', { id: selected.id, revision: selected.revision })
  assert.equal(signal.aborted, true)
  await rejected
  assert.equal(sut.app.isIdle(), true)
  assert.equal((await sut.command('connector.profiles'))[0].connection, null)
})
