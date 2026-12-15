import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { application } from '../src/application.mjs'
import { compareDependencies } from '../src/lint-preflight.mjs'
import { digest, git, workspaceDigest } from '../src/files.mjs'
import { managerIdentity } from '../src/workspace-dependencies.mjs'

async function makeSut(t, {manager='npm',version='10.0.0',runner,resolveManager,focusedSandboxProbe} = {}) {
  const root = mkdtempSync(join(tmpdir(),'factory-workspace-deps-'))
  const repo = join(root,'repo'), data = join(root,'data')
  mkdirSync(repo)
  git(repo,['init','-b','main'])
  writeFileSync(join(repo,'AGENTS.md'),'Synthetic instructions')
  writeFileSync(join(repo,'package.json'),JSON.stringify({name:'fixture',packageManager:manager+'@'+version}))
  const lock = {npm:'package-lock.json',pnpm:'pnpm-lock.yaml',yarn:'yarn.lock'}[manager]
  const bytes = manager === 'yarn' && version !== '1.22.22' ? '__metadata:\n  version: 8\n' : 'fixture lock\n'
  writeFileSync(join(repo,lock),bytes)
  git(repo,['add','.'])
  git(repo,['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Fixture'])
  const calls = []
  const model = {async run() { assert.fail('Validation commands must not run a model.') }}
  const open = () => application({root:data,origin:'http://localhost',model,focusedSandboxProbe,
    workspaceManagerResolver:resolveManager ?? (async name=>({executable:'/fixture/'+name,version,fingerprint:digest([name,version])})),
    workspaceInstallRunner:async input=>{
      calls.push(input)
      assert.equal(input.env.npm_config_userconfig,'/dev/null')
      assert.equal(input.env.YARN_ENABLE_SCRIPTS,'false')
      assert.ok(!JSON.stringify(input.env).includes('fixture-secret'))
      writeFileSync(join(input.staging,'node_modules','fixture-installed'),'prepared')
      await runner?.(input)
    },
  })
  let app = open()
  t.after(async()=>{app.close(); await idle(app); rmSync(root,{recursive:true,force:true})})
  const project = await app.command('project.save',{repository:repo,instructionsRoot:repo,instructionPaths:['AGENTS.md'],baseBranch:'main'})
  const activity = () => {
    const workspace = app.projects.workspace(project.id,'HEAD')
    writeFileSync(join(workspace.path,'package.json'),JSON.stringify({name:'fixture',packageManager:manager+'@'+version,private:true}))
    return app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Synthetic dependency preparation'})
  }
  return {root,repo,data,lock,bytes,calls,activity,get app(){return app},restart(){app.close(); app=open(); return app}}
}

async function waitFor(predicate) {
  for (let attempt=0; attempt<250; attempt++) {
    if (predicate()) return
    await delay(10)
  }
  assert.fail('Timed out waiting for workspace preparation.')
}
const idle = app => waitFor(()=>app.isIdle())
const preview = (app,task) => app.command('task.install-preview',{id:task.id})
const approve = (app,task,view) => app.command('task.install-approve',{id:task.id,digest:view.digest,note:'Displayed installation approved'})

const pnpmInstallArgs = ['install','--frozen-lockfile','--ignore-scripts','--store-dir','/install/.cache/pnpm','--config.enable-global-virtual-store=false']

for (const [manager,version,flags] of [
  ['npm','10.0.0',['ci','--ignore-scripts','--no-audit','--no-fund']],
  ['pnpm','10.0.0',pnpmInstallArgs],
  ['yarn','1.22.22',['install','--frozen-lockfile','--ignore-scripts']],
  ['yarn','4.0.0',['install','--immutable','--mode=skip-build']],
]) {
  test(`digest approval installs using ${manager} ${version} and reuses completed files after restart`,async t=>{
    const sut = await makeSut(t,{manager,version})
    const task = sut.activity()
    const view = await preview(sut.app,task)
    assert.deepEqual(view.args,flags)
    assert.equal(view.lockfileDigest,digest(sut.bytes))
    assert.equal(view.version,version)
    assert.doesNotMatch(JSON.stringify(view),new RegExp(sut.root))
    assert.equal(sut.calls.length,0)
    await assert.rejects(approve(sut.app,task,{digest:'stale'}),/expired/)
    assert.equal(sut.calls.length,0)
    const result = await approve(sut.app,task,view)
    assert.deepEqual(sut.calls[0].args,flags)
    assert.equal(result.validation.dependencyOrigin,'private_cache')
    assert.deepEqual(result.validation.differences,[{path:'package.json',change:'changed'}])
    assert.equal(readFileSync(join(task.cwd,sut.lock),'utf8'),sut.bytes)
    assert.equal(existsSync(join(task.cwd,'node_modules')),false)
    assert.equal(existsSync(join(sut.repo,'node_modules')),false)
    const app = sut.restart()
    const reused = await approve(app,task,await preview(app,task))
    assert.equal(reused.validation.dependencyOrigin,'private_cache')
    assert.equal(sut.calls.length,1)
    const inspection = await app.command('task.inspect',{id:task.id})
    assert.equal(inspection.task.workspaceInstall.status,'completed')
  })
}

test('modern Yarn skips workspace lifecycle scripts under the approved policy',async t=>{
  const marker = 'node_modules/.fixture-postinstall'
  const postinstall = 'node -e "require(\'node:fs\').writeFileSync(\'../../' + marker + '\',\'ran\')"'
  const member = 'packages/member/package.json'
  const sut = await makeSut(t,{manager:'yarn',version:'4.0.0',runner:({args,staging})=>{
    const staged = JSON.parse(readFileSync(join(staging,member),'utf8'))
    assert.equal(staged.scripts.postinstall,postinstall)
    // Model modern Yarn allowing workspace builds unless the install skips its build phase.
    if (!args.includes('--mode=skip-build')) writeFileSync(join(staging,marker),'ran')
  }})
  const task = sut.activity()
  const manifest = join(task.cwd,'package.json')
  writeFileSync(manifest,JSON.stringify({...JSON.parse(readFileSync(manifest,'utf8')),workspaces:['packages/*']}))
  const child = join(task.cwd,member)
  mkdirSync(dirname(child),{recursive:true})
  const writeMember = postinstall => writeFileSync(child,JSON.stringify({name:'fixture-member',scripts:{postinstall}}))
  writeMember('echo previous')
  const stale = await preview(sut.app,task)
  writeMember(postinstall)
  await assert.rejects(approve(sut.app,task,stale),/expired/)
  assert.equal(sut.calls.length,0)

  const view = await preview(sut.app,task)
  assert.equal(view.scripts,'disabled')
  assert.deepEqual(view.args,['install','--immutable','--mode=skip-build'])
  assert.equal((await approve(sut.app,task,view)).status,'completed')
  assert.equal(sut.calls.length,1)
  assert.deepEqual(sut.calls[0].args,view.args)
  const directory = join(sut.data,view.destination.slice('factory-private:/'.length))
  assert.equal(existsSync(join(directory,marker)),false)
  assert.equal(JSON.parse(readFileSync(child,'utf8')).scripts.postinstall,postinstall)
})

test('approval rebuilds a private cache with a missing executable and an intact receipt',async t=>{
  const sut = await makeSut(t,{focusedSandboxProbe:async()=>true,runner:({staging})=>{
    const bin = join(staging,'node_modules/.bin')
    mkdirSync(bin)
    writeFileSync(join(bin,'fixture-tool'),'#!/bin/sh\nexit 0\n',{mode:0o755})
  }})
  const first = sut.activity(), app = sut.app
  await app.command('project.test-recipes',{id:first.projectId,isolated:{command:'fixture-tool',args:[]}})
  const task = sut.activity()
  const view = await preview(app,task)
  const installed = await approve(app,task,view)
  assert.equal(installed.validation.checks.isolated.status,'ready')
  const directory = join(sut.data,view.destination.slice('factory-private:/'.length))
  const receipt = join(directory,'.complete.json')
  const originalReceipt = readFileSync(receipt,'utf8')
  rmSync(join(directory,'node_modules/.bin/fixture-tool'))
  assert.equal(readFileSync(receipt,'utf8'),originalReceipt)

  const missing = await app.command('task.validation-check',{id:task.id})
  assert.equal(missing.dependencyOrigin,'none')
  assert.equal(missing.checks.isolated.status,'missing_binary')
  assert.equal(sut.calls.length,1)
  const fresh = await preview(app,task)
  assert.equal(fresh.destination,view.destination)
  const repaired = await approve(app,task,fresh)
  assert.equal(sut.calls.length,2)
  assert.equal(repaired.validation.dependencyOrigin,'private_cache')
  assert.equal(repaired.validation.checks.isolated.status,'ready')
})

async function makeNpmSut(t, {requested='10',versions=['10.8.1'],observe} = {}) {
  const npmRoots = [], probes = []
  const probe = async (command,args,options)=>{
    const distribution = args[args.indexOf('/factory-manager')-1]
    const version = JSON.parse(readFileSync(join(distribution,'package.json'),'utf8')).version
    probes.push({command,args,options,distribution})
    return {stdout:(observe ? observe(version,distribution) : version)+'\n'}
  }
  const sut = await makeSut(t,{version:requested,resolveManager:(name,signal,version)=>
    managerIdentity(name,signal,version,{npmRoots,probe})})
  const distributions = versions.map((version,index)=>{
    const root = join(sut.root,'node-'+index), layout = 'lib/node_modules/npm'
    const distribution = join(root,layout)
    npmRoots.push([root,layout])
    mkdirSync(join(root,'bin'),{recursive:true,mode:0o755})
    mkdirSync(join(distribution,'bin'),{recursive:true,mode:0o755})
    mkdirSync(join(distribution,'lib'),{mode:0o755})
    writeFileSync(join(distribution,'package.json'),JSON.stringify({name:'npm',version,bin:{npm:'bin/npm-cli.js'}}),{mode:0o644})
    writeFileSync(join(distribution,'bin/npm-cli.js'),'// Synthetic npm launcher\n',{mode:0o644})
    writeFileSync(join(distribution,'lib/npm.js'),'// Synthetic implementation\n',{mode:0o644})
    symlinkSync('../lib/node_modules/npm/bin/npm-cli.js',join(root,'bin/npm'))
    return distribution
  })
  return {sut,npmRoots,distributions,probes}
}

test('npm major preserves the declaration and selects the bundled stable version first',async t=>{
  const {sut,distributions,probes} = await makeNpmSut(t,{versions:['10.8.1','10.9.0']})
  const task = sut.activity()
  const {target,differences} = compareDependencies(task.cwd,sut.repo)
  assert.equal(target.lock.version,'10')
  assert.equal(target.lock.manager,'npm')
  assert.deepEqual(differences,[{path:'package.json',change:'changed'}])
  const view = await preview(sut.app,task)
  assert.equal(view.version,'10.8.1')
  assert.equal(view.command,'npm')
  assert.deepEqual(view.args,['ci','--ignore-scripts','--no-audit','--no-fund'])
  assert.equal(view.scripts,'disabled')
  assert.match(view.destination,/^factory-private:\/validation-dependencies\//)
  assert.ok(!JSON.stringify(view).includes(sut.root))
  assert.equal(sut.calls.length,0)
  assert.equal(probes.length,1)
  const {command,args,options,distribution} = probes[0]
  assert.equal(command,'bwrap')
  assert.equal(distribution,distributions[0])
  assert.ok(args.includes('--unshare-all') && args.includes('--clearenv'))
  assert.ok(!args.includes('--share-net'))
  assert.deepEqual(args.filter(arg=>arg === sut.root || arg.startsWith(sut.root+'/')),[distribution])
  assert.ok(!args.includes(task.cwd))
  assert.deepEqual(args.slice(args.indexOf(distribution)-1,args.indexOf(distribution)+2),['--ro-bind',distribution,'/factory-manager'])
  assert.deepEqual(args.slice(-3),[fs.realpathSync(process.execPath),'/factory-manager/bin/npm-cli.js','--version'])
  assert.equal(options.timeout,10_000)
  assert.equal(options.maxBuffer,4096)
  assert.equal((await approve(sut.app,task,view)).status,'completed')
  assert.equal(sut.calls.length,1)
  assert.equal(sut.calls[0].distribution,distributions[0])
  assert.deepEqual(sut.calls[0].launcherArgs,['/factory-manager/bin/npm-cli.js'])
})

for (const requested of ['10','10.8.1']) {
  test(`npm@${requested} falls back to a verified local distribution and binds its full tree`,async t=>{
    const {sut,distributions,probes} = await makeNpmSut(t,{requested,versions:['11.0.0','10.8.1']})
    const task = sut.activity(), app = sut.app
    const original = await preview(app,task)
    assert.equal(original.version,'10.8.1')
    assert.equal(probes[0].distribution,distributions[1])
    assert.ok(!JSON.stringify(original).includes(sut.root))
    writeFileSync(join(distributions[1],'lib/npm.js'),'// Replacement implementation\n')
    await assert.rejects(approve(app,task,original),/expired/)
    assert.equal(sut.calls.length,0)
    const current = await preview(app,task)
    assert.notEqual(current.digest,original.digest)
    assert.notEqual(current.destination,original.destination)
    assert.equal((await approve(app,task,current)).status,'completed')
    assert.equal(sut.calls[0].distribution,distributions[1])
  })
}

test('npm major and exact pins reject incompatible observed versions at the plan boundary',async t=>{
  let observed = '11.0.0'
  const sut = await makeSut(t,{version:'10',resolveManager:async()=>({version:observed,executable:'/fixture/npm',fingerprint:'fixture'})})
  const task = sut.activity()
  for (const [requested,version] of [['10','11.0.0'],['1','10.8.1'],['10','10.8.1-beta.1'],['10','10.08.1'],['10.8.1','10.8.2']]) {
    observed = version
    writeFileSync(join(task.cwd,'package.json'),JSON.stringify({private:true,packageManager:'npm@'+requested}))
    await assert.rejects(preview(sut.app,task),/version declared by packageManager/)
  }
  assert.equal(sut.calls.length,0)
})

test('npm major requires one npm lock and does not extend other manager syntax',async t=>{
  const {sut,probes} = await makeNpmSut(t)
  const task = sut.activity(), app = sut.app
  const declare = packageManager=>writeFileSync(join(task.cwd,'package.json'),JSON.stringify({private:true,packageManager}))
  for (const value of ['npm@^10','npm@~10.8.1','npm@10.x','npm@10.8','npm@010','npm@>=10','npm@10+sha512.abc',['npm@10']]) {
    declare(value)
    await assert.rejects(preview(app,task),/supported lockfile/)
  }
  declare('npm@10')
  for (const name of ['yarn.lock','pnpm-lock.yaml','npm-shrinkwrap.json']) {
    const path = join(task.cwd,name)
    writeFileSync(path,'fixture lock\n')
    assert.equal(compareDependencies(task.cwd,sut.repo).target.lock,null)
    await assert.rejects(preview(app,task),/supported lockfile/)
    rmSync(path)
  }
  rmSync(join(task.cwd,sut.lock))
  await assert.rejects(preview(app,task),/supported lockfile/)
  for (const [manager,lock] of [['pnpm','pnpm-lock.yaml'],['yarn','yarn.lock']]) {
    writeFileSync(join(task.cwd,lock),'fixture lock\n')
    declare('npm@10')
    await assert.rejects(preview(app,task),/supported lockfile/)
    declare(manager+'@10')
    await assert.rejects(preview(app,task),/supported lockfile/)
    rmSync(join(task.cwd,lock))
  }
  assert.equal(probes.length,0)
  declare('npm@10')
  writeFileSync(join(task.cwd,'npm-shrinkwrap.json'),'fixture lock\n')
  assert.equal((await preview(app,task)).lockfile,'npm-shrinkwrap.json')
  declare('npm@10.8.1')
  writeFileSync(join(task.cwd,sut.lock),sut.bytes)
  assert.equal((await preview(app,task)).lockfile,'npm-shrinkwrap.json')
  assert.equal(sut.calls.length,0)
})

test('npm selection rejects unverifiable identities without executing arbitrary launchers',async t=>{
  const {sut,npmRoots,distributions,probes} = await makeNpmSut(t,{versions:['11.0.0','10.8.1-beta.1','10.8.1','10.8.1','10.8.1','10.8.1','10.8.1']})
  const manifest = (index,fields)=>writeFileSync(join(distributions[index],'package.json'),JSON.stringify({name:'npm',version:'10.8.1',bin:{npm:'bin/npm-cli.js'},...fields}))
  manifest(2,{name:'other'})
  manifest(3,{bin:{npm:'lib/npm.js'}})
  const link = join(npmRoots[4][0],'bin/npm')
  rmSync(link)
  symlinkSync(join(distributions[4],'lib/npm.js'),link)
  symlinkSync(sut.repo,join(distributions[5],'lib/external'))
  const launcher = join(distributions[6],'bin/npm-cli.js')
  rmSync(launcher)
  symlinkSync(join(distributions[6],'lib/npm.js'),launcher)
  const task = sut.activity()
  await assert.rejects(preview(sut.app,task),error=>/matching local npm/.test(error.message) && !error.message.includes(sut.root))
  assert.equal(probes.length,0)
  assert.equal(sut.calls.length,0)
})

test('npm rejects group-writable files and world-writable directories before probing',async t=>{
  const {sut,distributions,probes} = await makeNpmSut(t,{versions:['11.0.0','10.8.1','10.8.1']})
  chmodSync(join(distributions[1],'lib/npm.js'),0o664)
  chmodSync(join(distributions[2],'lib'),0o757)
  const task = sut.activity()
  await assert.rejects(preview(sut.app,task),/matching local npm/)
  assert.equal(probes.length,0)
  assert.equal(sut.calls.length,0)
})

test('npm rejects a probe that disagrees with its manifest or changes the distribution',async t=>{
  let mutate = false
  const {sut,probes} = await makeNpmSut(t,{observe:(version,distribution)=>{
    if (!mutate) return '10.9.0'
    writeFileSync(join(distribution,'lib/npm.js'),'// Changed during probe\n')
    return version
  }})
  const task = sut.activity()
  await assert.rejects(preview(sut.app,task),/matching local npm/)
  mutate = true
  await assert.rejects(preview(sut.app,task),/matching local npm/)
  assert.equal(probes.length,2)
  assert.equal(sut.calls.length,0)
})

test('npm rechecks the fallback tree under the lock before reusing a completed cache',async t=>{
  const {sut,distributions} = await makeNpmSut(t,{versions:['11.0.0','10.8.1']})
  const task = sut.activity(), app = sut.app
  const view = await preview(app,task)
  await approve(app,task,view)
  const lock = join(sut.data,view.destination.slice('factory-private:/'.length))+'.lock'
  writeFileSync(lock,JSON.stringify({pid:process.pid,origin:'fixture'}))
  t.after(()=>rmSync(lock,{force:true}))
  const pending = assert.rejects(approve(app,task,view),/expired/)
  await waitFor(()=>app.store.get('tasks',task.id).workspaceInstall?.status === 'running')
  writeFileSync(join(distributions[1],'lib/npm.js'),'// Changed while waiting\n')
  rmSync(lock)
  await pending
  assert.equal(sut.calls.length,1)
})

test('independent npm approval binds the selected distribution location',async t=>{
  const {sut,distributions,npmRoots} = await makeNpmSut(t,{versions:['10.8.1','10.8.1']})
  const task = sut.activity(), app = sut.app
  await idle(app)
  const baseline = workspaceDigest(task.cwd)
  app.store.put('tasks',{...app.store.get('tasks',task.id),status:'ready_for_manual_review',baseline,finalDigest:baseline})
  const input = {id:task.id,independent:true}
  const original = await app.command('task.install-preview',input)
  assert.equal(original.version,'10.8.1')
  assert.equal(original.independent,true)
  assert.equal(sut.calls.length,0)
  npmRoots.shift()
  const approveIndependent = view=>app.command('task.install-approve',{...input,digest:view.digest,note:'Approve synthetic npm'})
  await assert.rejects(approveIndependent(original),/expired/)
  assert.equal(sut.calls.length,0)
  const current = await app.command('task.install-preview',input)
  assert.notEqual(current.digest,original.digest)
  assert.equal((await approveIndependent(current)).status,'completed')
  assert.equal(sut.calls[0].distribution,distributions[1])
  assert.equal(app.store.get('tasks',task.id).workspaceInstall,undefined)
})

for (const [manager,version,entry,bin] of [
  ['pnpm','10.0.0','bin/pnpm.cjs',{pnpm:'bin/pnpm.cjs'}],
  ['yarn','1.22.22','bin/yarn.js',{yarn:'./bin/yarn.js'}],
  ['yarn','4.0.0','yarn.js',['yarn','yarnpkg']],
]) {
  test(`approval binds the locally cached Corepack distribution for ${manager} ${version}`,async t=>{
    let corepackHome
    const probes = []
    const probe = async (command,args)=>{ probes.push({command,args}); return {stdout:version+'\n'} }
    const sut = await makeSut(t,{manager,version,resolveManager:(name,signal,requestedVersion)=>
      managerIdentity(name,signal,requestedVersion,{corepackHome,probe})})
    corepackHome = join(sut.root,'fixture-corepack')
    const distribution = join(corepackHome,'v1',manager,version)
    const launcher = join(distribution,entry)
    mkdirSync(dirname(launcher),{recursive:true})
    writeFileSync(launcher,'// Local manager entry point\n')
    writeFileSync(join(distribution,'.corepack'),JSON.stringify({locator:{name:manager,reference:version},bin}))
    const task = sut.activity(), app = sut.app
    const original = await preview(app,task)
    assert.equal(original.version,version)
    assert.ok(!JSON.stringify(original).includes(corepackHome))
    assert.equal(sut.calls.length,0)
    const {command,args} = probes[0]
    assert.equal(command,'bwrap')
    assert.ok(args.includes('--clearenv'))
    assert.ok(!args.includes('--share-net'))
    assert.ok(!args.includes(corepackHome))
    assert.deepEqual(args.slice(args.indexOf(distribution)-1,args.indexOf(distribution)+2),['--ro-bind',distribution,'/factory-manager'])
    assert.deepEqual(args.slice(-2),['/factory-manager/'+entry,'--version'])

    writeFileSync(launcher,'// Replacement entry point with the same version\n')
    await assert.rejects(approve(app,task,original),/expired/)
    assert.equal(sut.calls.length,0)
    const updated = await preview(app,task)
    assert.notEqual(updated.digest,original.digest)
    assert.equal((await approve(app,task,updated)).status,'completed')
    assert.equal(sut.calls.length,1)
    assert.equal(sut.calls[0].distribution,distribution)
    assert.deepEqual(sut.calls[0].launcherArgs,['/factory-manager/'+entry])
    assert.equal(sut.calls[0].env.HOME,'/install/.home')
    assert.equal(sut.calls[0].env.COREPACK_ENABLE_NETWORK,'0')
  })
}

test('shared install survives cancellation of one interested activity',async t=>{
  let finish
  const barrier = new Promise(resolve=>{finish=resolve})
  t.after(finish)
  const sut = await makeSut(t,{runner:()=>barrier})
  const one = sut.activity(), two = sut.activity(), app = sut.app
  const views = await Promise.all([preview(app,one),preview(app,two)])
  assert.equal(views[0].destination,views[1].destination)
  assert.notEqual(views[0].digest,views[1].digest)
  const first = approve(app,one,views[0]), second = approve(app,two,views[1])
  const cancelled = assert.rejects(first,/cancelled/)
  await waitFor(()=>app.store.get('tasks',two.id).workspaceInstall?.status === 'running' && app.store.get('tasks',one.id).workspaceInstall?.status === 'running')
  await app.command('task.stop',{id:one.id})
  await cancelled
  assert.equal(sut.calls.length,1)
  assert.equal(sut.calls[0].signal.aborted,false)
  finish()
  assert.equal((await second).status,'completed')
  assert.equal(app.store.get('tasks',one.id).workspaceInstall.status,'interrupted')
})

test('stopping a queued activity immediately persists its installation as interrupted',async t=>{
  const {promise:barrier,resolve:finish} = Promise.withResolvers()
  t.after(finish)
  const sut = await makeSut(t,{runner:()=>barrier})
  const app = sut.app, blocker = sut.activity(), task = sut.activity()
  app.workflows.model.run = async ({cwd,signal}) => {
    assert.equal(cwd,blocker.cwd)
    await delay(60_000,undefined,{signal})
    assert.fail('The blocking stage should be interrupted.')
  }
  await app.command('settings.save',{concurrency:1})
  await app.command('task.start',{id:blocker.id})
  await waitFor(()=>app.store.get('tasks',blocker.id).status === 'running')

  const view = await preview(app,task)
  const cancelled = assert.rejects(approve(app,task,view),/cancelled/)
  await waitFor(()=>sut.calls.length === 1)
  const queued = await app.command('task.start',{id:task.id})
  assert.equal(queued.status,'queued')
  assert.equal(queued.workspaceInstall.status,'running')

  const stopping = app.command('task.stop',{id:task.id})
  // Read before the rejected approval can update the record in a microtask.
  const persisted = app.store.get('tasks',task.id)
  const stopped = await stopping
  assert.equal(stopped.status,'interrupted')
  assert.equal(stopped.workspaceInstall.status,'interrupted')
  assert.equal(persisted.status,'interrupted')
  assert.deepEqual(persisted.workspaceInstall,stopped.workspaceInstall)

  await cancelled
  finish()
  await app.command('task.stop',{id:blocker.id})
  await idle(app)
  const inspected = (await app.command('task.inspect',{id:task.id})).task
  assert.equal(inspected.status,'interrupted')
  assert.deepEqual(inspected.workspaceInstall,stopped.workspaceInstall)
})

test('cancelling the last request and restarting discards the partial cache',async t=>{
  let number = 0
  const sut = await makeSut(t,{runner:async ({signal})=>{
    if (++number === 1) await delay(60_000,undefined,{signal})
  }})
  const app = sut.app, task = sut.activity()
  const view = await preview(app,task)
  const installing = assert.rejects(approve(app,task,view),/cancelled/)
  await waitFor(()=>sut.calls.length === 1)
  const partial = sut.calls[0].staging
  assert.ok(existsSync(partial))
  const restarted = sut.restart()
  await installing
  await idle(app)
  assert.equal(existsSync(partial),false)
  assert.equal(restarted.store.get('tasks',task.id).workspaceInstall.status,'interrupted')
  assert.equal((await restarted.command('task.validation-check',{id:task.id})).dependencyOrigin,'none')
  assert.equal(sut.calls.length,1)
  assert.equal((await approve(restarted,task,await preview(restarted,task))).status,'completed')
  assert.equal(sut.calls.length,2)
})

test('a manager failure stays private and a changed manifest invalidates approval despite the same lock',async t=>{
  const sut = await makeSut(t,{runner:()=>{throw new Error('fixture-secret raw manager output')}})
  const task = sut.activity(), app = sut.app
  const old = await preview(app,task)
  const manifest = join(task.cwd,'package.json')
  writeFileSync(manifest,readFileSync(manifest,'utf8')+'\n')
  const next = await preview(app,task)
  assert.equal(old.lockfileDigest,next.lockfileDigest)
  assert.notEqual(old.destination,next.destination)
  await assert.rejects(approve(app,task,old),/expired/)
  assert.equal(sut.calls.length,0)
  await assert.rejects(approve(app,task,next),error=>/installation failed/.test(error.message) && !error.message.includes('fixture-secret'))
  assert.equal(existsSync(sut.calls[0].staging),false)
  assert.ok(!JSON.stringify(app.store.events(task.id)).includes('fixture-secret'))
  writeFileSync(join(task.cwd,'.npmrc'),'//example.invalid/:_authToken=fixture-secret')
  await assert.rejects(preview(app,task),error=>error.message.includes('.npmrc') && !error.message.includes('fixture-secret'))
  assert.equal(sut.calls.length,1)
})

for (const change of ['manifest','manager','activity']) {
  test(`installation rechecks the ${change} after waiting for the lock`,async t=>{
    let fingerprint = 'first-manager'
    const sut = await makeSut(t,{resolveManager:async name=>({executable:'/fixture/'+name,version:'10.0.0',fingerprint})})
    const task = sut.activity(), app = sut.app
    const view = await preview(app,task)
    const path = join(sut.data,view.destination.slice('factory-private:/'.length)) + '.lock'
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,JSON.stringify({pid:process.pid,origin:'fixture'}))
    t.after(()=>rmSync(path,{force:true}))
    const pending = assert.rejects(approve(app,task,view),/expired/)
    await waitFor(()=>app.store.get('tasks',task.id).workspaceInstall?.status === 'running')
    if (change === 'manifest') {
      const manifest = join(task.cwd,'package.json')
      writeFileSync(manifest,readFileSync(manifest,'utf8')+'\n')
    } else if (change === 'manager') {
      fingerprint = 'replacement-manager'
    } else {
      const latest = app.store.get('tasks',task.id)
      app.store.put('tasks',{...latest,organization:{...latest.organization,state:'closed'}})
    }
    rmSync(path)
    await pending
    assert.equal(sut.calls.length,0)
    assert.equal(existsSync(path.replace(/\.lock$/,'.staging')),false)
  })
}

test('an approved cache variant stays selected across checks and restart',async t=>{
  let version = '10.0.0'
  const sut = await makeSut(t,{resolveManager:async name=>({executable:'/fixture/'+name,version,fingerprint:version})})
  const task = sut.activity()
  writeFileSync(join(task.cwd,'package.json'),' {"name":"fixture","private":true}\n')
  const views = []
  for (const candidate of ['10.0.0','10.1.0']) {
    version = candidate
    views.push(await preview(sut.app,task))
  }
  views.sort((a,b)=>a.destination.localeCompare(b.destination))
  version = views[0].version
  const first = await approve(sut.app,task,views[0])
  version = views[1].version
  const second = await approve(sut.app,task,views[1])
  assert.equal(sut.calls.length,2)
  assert.notEqual(first.validation.identity,second.validation.identity)
  const app = sut.restart()
  const latest = app.store.get('tasks',task.id)
  const selected = app.workflows.workspaceDependencies.context(latest).modules[0].source
  assert.equal(selected,join(sut.data,views[1].destination.slice('factory-private:/'.length),'node_modules'))
  assert.equal((await app.command('task.validation-check',{id:task.id})).identity,second.validation.identity)
})

test('install previews identify invalid root and member manifests without quoting input',async t=>{
  const sut = await makeSut(t)
  const task = sut.activity(), app = sut.app
  const manifest = join(task.cwd,'package.json')
  const expectInvalid = path => assert.rejects(preview(app,task),error=>{
    assert.equal(error.message,'Invalid package manifest JSON. Check '+path+'.')
    assert.doesNotMatch(error.message,/fixture-secret/)
    return true
  })
  writeFileSync(manifest,'{"name":fixture-secret}')
  await expectInvalid('package.json')
  writeFileSync(manifest,'{"name":"fixture","workspaces":["packages/*"]}')
  mkdirSync(join(task.cwd,'packages/child'),{recursive:true})
  writeFileSync(join(task.cwd,'packages/child/package.json'),'{"name":fixture-secret}')
  await expectInvalid('packages/child/package.json')
  assert.equal(sut.calls.length,0)
})

test('preview and approval report denied manifest reads using only relative input paths',async t=>{
  const sut = await makeSut(t)
  const task = sut.activity(), app = sut.app
  writeFileSync(join(task.cwd,'package.json'),'{"name":"fixture","workspaces":["packages/*"]}')
  const member = 'packages/child/package.json'
  mkdirSync(dirname(join(task.cwd,member)),{recursive:true})
  writeFileSync(join(task.cwd,member),'{"name":"child"}')
  await idle(app)
  const view = await preview(app,task)
  const read = fs.readFileSync
  for (const input of ['package.json',member]) {
    const denied = join(task.cwd,input)
    const mock = t.mock.method(fs,'readFileSync',(path,...args)=>{
      if (path === denied) throw Object.assign(new Error('EACCES: '+denied),{code:'EACCES',path:denied})
      return read(path,...args)
    })
    syncBuiltinESMExports()
    try {
      const safeError = error=>{
        assert.equal(error.message,'Cannot read dependency input. Check access to '+input+'.')
        assert.ok(!error.message.includes(sut.root))
        return true
      }
      await assert.rejects(preview(app,task),safeError)
      await assert.rejects(approve(app,task,view),safeError)
    } finally {
      mock.mock.restore()
      syncBuiltinESMExports()
    }
  }
  assert.equal(sut.calls.length,0)
})

const pnpmLock = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:
  .:
    dependencies:
      fixture-dep:
        specifier: ^1.0.0
        version: 1.0.0

packages:
  fixture-dep@1.0.0:
    resolution: {integrity: sha512-${Buffer.alloc(64).toString('base64')}}

snapshots:
  fixture-dep@1.0.0: {}
`

test('pnpm settings preserve the original lockfile bytes and require current approval',async t=>{
  const bytes = Buffer.from(pnpmLock.replaceAll('\n','\r\n'))
  const sut = await makeSut(t,{manager:'pnpm',runner:({staging})=>{
    assert.deepEqual(readFileSync(join(staging,'pnpm-lock.yaml')),bytes)
  }})
  const task = sut.activity(), app = sut.app
  const manifest = join(task.cwd,'package.json')
  writeFileSync(manifest,JSON.stringify({...JSON.parse(readFileSync(manifest,'utf8')),dependencies:{'fixture-dep':'^1.0.0'}}))
  const lock = join(task.cwd,sut.lock)
  writeFileSync(lock,pnpmLock)
  const old = await preview(app,task)
  writeFileSync(lock,bytes)
  const view = await preview(app,task)
  assert.equal(view.manager,'pnpm')
  assert.equal(view.version,'10.0.0')
  assert.equal(view.lockfile,sut.lock)
  assert.equal(view.lockfileDigest,digest(bytes))
  assert.notEqual(view.digest,old.digest)
  assert.notEqual(view.destination,old.destination)
  assert.ok(view.destination.startsWith('factory-private:/validation-dependencies/'+view.lockfileDigest+'/'))
  assert.equal(view.scripts,'disabled')
  assert.deepEqual(view.args,pnpmInstallArgs)
  assert.equal(sut.calls.length,0)
  await assert.rejects(app.command('task.install-approve',{id:task.id,digest:view.digest}),/explicit approval/)
  await assert.rejects(approve(app,task,old),/expired/)
  assert.equal(sut.calls.length,0)

  const installed = await approve(app,task,view)
  assert.equal(installed.status,'completed')
  assert.equal(installed.validation.dependencyOrigin,'private_cache')
  assert.equal(sut.calls.length,1)
  assert.deepEqual(sut.calls[0].args,view.args)
  assert.deepEqual(readFileSync(lock),bytes)
  assert.equal(readFileSync(join(sut.repo,sut.lock),'utf8'),sut.bytes)
  for (const root of [sut.repo,task.cwd]) assert.equal(existsSync(join(root,'node_modules')),false)
})

test('ordinary pnpm settings do not hide external specs or credentials',async t=>{
  const sut = await makeSut(t,{manager:'pnpm'})
  const task = sut.activity(), app = sut.app
  const lock = join(task.cwd,sut.lock)
  writeFileSync(lock,pnpmLock)
  const view = await preview(app,task)
  const assertLockRejected = async content=>{
    writeFileSync(lock,content)
    const denied = {message:'Dependency input requires external preparation. Check pnpm-lock.yaml.'}
    await assert.rejects(preview(app,task),denied)
    await assert.rejects(approve(app,task,view),denied)
  }
  for (const spec of [
    'file:../outside',"'FiLe:../outside'",'"link:../outside"','portal:../outside',
    'git+https://example.invalid/repo.git','git://example.invalid/repo.git',
    'github:owner/repo','gitlab:owner/repo','bitbucket:owner/repo',
    'patch:fixture-dep@1.0.0#./fixture.patch','exec:./fixture.js',
    "'fixture-dep@file:../outside'",'"1.0.0(peer@link:../outside)"',
    String.raw`"fixture-dep\u0040file:../outside"`,
    String.raw`"1.0.0(peer\x40link:../outside)"`,
    'npm:fixture-dep@portal:../outside',
    'https://user:fixture-secret@example.invalid/archive.tgz',
    'https://example.invalid/archive.tgz?token=fixture-secret',
    'https://example.invalid/archive.tgz?download=1&signature=fixture-secret',
  ]) {
    await assertLockRejected(pnpmLock.replace('specifier: ^1.0.0','specifier: '+spec))
  }
  for (const value of ['file:../outside','https://example.invalid/archive.tgz?token=fixture-secret']) {
    await assertLockRejected(pnpmLock.replace('excludeLinksFromLockfile: false','excludeLinksFromLockfile: '+value))
  }
  writeFileSync(lock,pnpmLock)
  const manifest = join(task.cwd,'package.json')
  const pkg = JSON.parse(readFileSync(manifest,'utf8'))
  writeFileSync(manifest,JSON.stringify({...pkg,dependencies:{'fixture-dep':'file:../outside'}}))
  await assert.rejects(preview(app,task),{message:'Dependency input requires external preparation. Check package.json.'})
  writeFileSync(manifest,JSON.stringify({...pkg,pnpm:{patchedDependencies:{'fixture-dep@1.0.0':'fixture.patch'}}}))
  await assert.rejects(preview(app,task),/extensions require external preparation/)
  assert.equal(sut.calls.length,0)
})

test('pnpm installation accepts links between staged workspace members',async t=>{
  const sut = await makeSut(t,{manager:'pnpm',runner:({staging})=>{
    assert.equal(readFileSync(join(staging,'packages/core/package.json'),'utf8'),'{"name":"core","bin":"bin.cjs"}')
    mkdirSync(join(staging,'packages/app/node_modules/.bin'),{recursive:true})
    symlinkSync('../../core',join(staging,'packages/app/node_modules/core'))
    symlinkSync('../core/bin.cjs',join(staging,'packages/app/node_modules/.bin/core'))
  }})
  const task = sut.activity(), app = sut.app
  for (const member of ['app','core']) mkdirSync(join(task.cwd,'packages',member),{recursive:true})
  writeFileSync(join(task.cwd,'packages/core/package.json'),'{"name":"core","bin":"bin.cjs"}')
  writeFileSync(join(task.cwd,'packages/core/bin.cjs'),'#!/usr/bin/env node\n',{mode:0o755})
  writeFileSync(join(task.cwd,'packages/app/package.json'),'{"name":"app","dependencies":{"core":"workspace:*"}}')
  writeFileSync(join(task.cwd,'pnpm-workspace.yaml'),'packages:\n  - packages/*\n')
  const lock = join(task.cwd,sut.lock)
  const lockContent = link=>`lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:
  .: {}
  packages/app:
    dependencies:
      core:
        specifier: workspace:*
        version: link:${link}
  packages/core: {}
`
  for (const link of ['../../../outside','../undeclared']) {
    writeFileSync(lock,lockContent(link))
    await assert.rejects(preview(app,task),/external preparation.*pnpm-lock\.yaml/)
  }
  assert.equal(sut.calls.length,0)
  writeFileSync(lock,lockContent('../core'))
  assert.equal((await approve(app,task,await preview(app,task))).validation.dependencyOrigin,'private_cache')
  assert.equal(sut.calls.length,1)
})

test('workspace inventory compares current member manifests and ignores nonmembers',async t=>{
  const sut = await makeSut(t)
  const task = sut.activity()
  for (const checkout of [sut.repo,task.cwd]) {
    writeFileSync(join(checkout,'package.json'),JSON.stringify({workspaces:['packages/*','!packages/excluded']}))
    for (const name of ['packages/client','packages/excluded','samples/other']) {
      mkdirSync(join(checkout,name),{recursive:true})
      writeFileSync(join(checkout,name,'package.json'),'{}')
    }
  }
  writeFileSync(join(task.cwd,'packages/client/package.json'),'{"name":"updated"}')
  writeFileSync(join(task.cwd,'packages/excluded/package.json'),'{"name":"excluded"}')
  writeFileSync(join(task.cwd,'samples/other/package.json'),'{"name":"other"}')
  assert.deepEqual(compareDependencies(task.cwd,sut.repo).differences,[{path:'packages/client/package.json',change:'changed'}])
  rmSync(join(sut.repo,'packages/client/package.json'))
  assert.equal(compareDependencies(task.cwd,sut.repo).differences[0].change,'added')
  rmSync(join(task.cwd,'packages/client/package.json'))
  assert.deepEqual(compareDependencies(task.cwd,sut.repo).differences,[])
  for (const checkout of [sut.repo,task.cwd]) {
    writeFileSync(join(checkout,'pnpm-workspace.yaml'),'packages:\n  - packages/*\n  - "!packages/excluded"\n')
    writeFileSync(join(checkout,'pnpm-lock.yaml'),'fixture')
    writeFileSync(join(checkout,'package.json'),'{}')
  }
  assert.equal(compareDependencies(task.cwd,sut.repo).target.lock,null)
  writeFileSync(join(task.cwd,'package.json'),'{"packageManager":"pnpm@10.0.0"}')
  const pnpm = compareDependencies(task.cwd,sut.repo)
  assert.equal(pnpm.target.lock.manager,'pnpm')
  assert.deepEqual(pnpm.target.members,['.'])
})

test('Factory pnpm workspace ignores nested packages and detects root manifest changes',async t=>{
  const sut = await makeSut(t,{manager:'pnpm',version:'12.21.0'})
  const task = sut.activity()
  const policy = readFileSync(new URL('../pnpm-workspace.yaml', import.meta.url))
  const manifest = readFileSync(join(sut.repo,'package.json'))
  writeFileSync(join(task.cwd,'package.json'),manifest)
  for (const checkout of [sut.repo,task.cwd]) {
    writeFileSync(join(checkout,'pnpm-workspace.yaml'),policy)
  }
  const nested = join(sut.repo,'packages','example')
  mkdirSync(nested,{recursive:true})
  writeFileSync(join(nested,'package.json'),JSON.stringify({name:'example'}))

  const {source,target,differences} = compareDependencies(task.cwd,sut.repo)
  assert.deepEqual(source.members,['.'])
  assert.deepEqual(target.members,['.'])
  assert.deepEqual(differences,[])

  writeFileSync(join(task.cwd,'package.json'),JSON.stringify({...target.pkg,private:true}))
  assert.deepEqual(compareDependencies(task.cwd,sut.repo).differences,[{path:'package.json',change:'changed'}])
})

test('pnpm inline workspace patterns include quoted alternatives and preserve embedded comment markers',async t=>{
  const sut = await makeSut(t,{manager:'pnpm',version:'10.0.0'})
  const app = sut.app, task = sut.activity()
  const manifest = readFileSync(join(task.cwd,'package.json'))
  const declaration = "packages: ['{apps,packages}/*', \"{tools,scripts}/*\", 'owner''s # local/*', '!apps/excluded',] # members\n"
  for (const checkout of [sut.repo,task.cwd]) {
    writeFileSync(join(checkout,'package.json'),manifest)
    writeFileSync(join(checkout,'pnpm-workspace.yaml'),declaration)
    for (const member of ['apps/client','apps/excluded','tools/cli',"owner's # local/lib"]) {
      mkdirSync(join(checkout,member),{recursive:true})
      writeFileSync(join(checkout,member,'package.json'),'{}')
    }
  }
  const check = () => app.command('task.validation-check',{id:task.id})
  await idle(app)
  assert.equal((await check()).dependencyOrigin,'principal')

  writeFileSync(join(task.cwd,'apps/client/package.json'),' {"name":"changed"}'.trimStart())
  const changed = await check()
  assert.equal(changed.dependencyOrigin,'none')
  assert.deepEqual(changed.differences,[{path:'apps/client/package.json',change:'changed'}])

  writeFileSync(join(task.cwd,'apps/excluded/package.json'),'{"name":"excluded"}')
  writeFileSync(join(task.cwd,'tools/cli/package.json'),'{"name":"cli"}')
  writeFileSync(join(task.cwd,"owner's # local/lib/package.json"),'{"name":"lib"}')
  assert.deepEqual((await check()).differences.map(item=>item.path),[
    'apps/client/package.json',"owner's # local/lib/package.json",'tools/cli/package.json',
  ])
  assert.equal(sut.calls.length,0)
})

test('pnpm block patterns include quoted members with embedded comment markers',async t=>{
  const sut = await makeSut(t,{manager:'pnpm',version:'10.0.0'})
  const app = sut.app, task = sut.activity()
  const manifest = readFileSync(join(task.cwd,'package.json'))
  const declaration = 'packages:\n  - "apps # local/*" # applications\n' +
    "  - 'owner''s # local/*' # libraries\n"
  const members = ['apps # local/client',"owner's # local/lib"]
  for (const checkout of [sut.repo,task.cwd]) {
    writeFileSync(join(checkout,'package.json'),manifest)
    writeFileSync(join(checkout,'pnpm-workspace.yaml'),declaration)
    for (const member of members) {
      mkdirSync(join(checkout,member),{recursive:true})
      writeFileSync(join(checkout,member,'package.json'),'{}')
    }
  }
  const check = () => app.command('task.validation-check',{id:task.id})
  await idle(app)
  assert.equal((await check()).dependencyOrigin,'principal')
  for (const member of members) {
    const path = member + '/package.json'
    writeFileSync(join(task.cwd,path),'{"name":"changed"}')
    const changed = await check()
    assert.equal(changed.dependencyOrigin,'none',member)
    assert.deepEqual(changed.differences,[{path,change:'changed'}])
    writeFileSync(join(task.cwd,path),'{}')
  }
  assert.equal(sut.calls.length,0)
})

test('pnpm install preview rejects indented and quoted root settings',async t=>{
  const sut = await makeSut(t,{manager:'pnpm',version:'10.0.0'})
  const app = sut.app, task = sut.activity()
  const workspace = join(task.cwd,'pnpm-workspace.yaml')
  const declaration = "  'packages': []\n  catalogs:\n    fixture:\n      nodeLinker: 1.0.0\n"
  await idle(app)

  writeFileSync(workspace,declaration)
  assert.equal((await preview(app,task)).manager,'pnpm')

  for (const key of ['nodeLinker',"'nodeLinker'",'"nodeLinker"']) {
    writeFileSync(workspace,declaration + '  ' + key + ': hoisted\n')
    await assert.rejects(preview(app,task),{message:'Custom pnpm configuration requires external preparation.'})
  }
  assert.equal(sut.calls.length,0)
})

test('indented pnpm root packages exclude unrelated manifests from dependency comparisons',async t=>{
  const sut = await makeSut(t,{manager:'pnpm',version:'10.0.0'})
  const app = sut.app, task = sut.activity()
  writeFileSync(join(sut.repo,'package.json'),readFileSync(join(task.cwd,'package.json')))
  for (const checkout of [sut.repo,task.cwd]) {
    for (const member of ['apps/client','unrelated']) {
      mkdirSync(join(checkout,member),{recursive:true})
      writeFileSync(join(checkout,member,'package.json'),'{}')
    }
  }
  writeFileSync(join(task.cwd,'unrelated/package.json'),'{"name":"outside"}')
  const check = () => app.command('task.validation-check',{id:task.id})
  await idle(app)

  for (const declaration of [
    "  packages: ['apps/*']\n",
    "  packages: ['apps/*']\n\n  # Other workspace settings\n  catalogs:\n    packages:\n      example: 1.0.0\n",
    "  catalogs:\n    packages:\n      example: 1.0.0\n  packages:\n  - apps/*\n",
  ]) {
    for (const checkout of [sut.repo,task.cwd]) {
      writeFileSync(join(checkout,'pnpm-workspace.yaml'),declaration)
    }
    const report = await check()
    assert.equal(report.dependencyOrigin,'principal')
    assert.deepEqual(report.differences,[])
  }

  writeFileSync(join(task.cwd,'apps/client/package.json'),'{"name":"inside"}')
  const changed = await check()
  assert.equal(changed.dependencyOrigin,'none')
  assert.deepEqual(changed.differences,[{path:'apps/client/package.json',change:'changed'}])
  assert.equal(sut.calls.length,0)
})

test('unreadable pnpm workspace patterns prevent principal reuse',async t=>{
  const sut = await makeSut(t,{manager:'pnpm',version:'10.0.0'})
  const app = sut.app, task = sut.activity()
  writeFileSync(join(sut.repo,'package.json'),readFileSync(join(task.cwd,'package.json')))
  await idle(app)
  for (const declaration of [
    "packages: ['apps/*' 'tools/*']\n",
    "packages: ['apps/*, tools/*]\n",
    "packages: ['apps/*',, 'tools/*']\n",
    "packages: ['apps/*'] extra\n",
    "packages: [['apps/*']]\n",
    "packages: ['apps/*']\n  - tools/*\n",
    "{packages: ['apps/*']}\n",
    "  packages: ['apps/*']\nother: true\n",
    "packages:\n",
    "packages:\n  - 'apps # local/*\n",
    "packages:\n  - 'apps/*' trailing\n",
    "packages:\n  - [apps/*]\n",
    "packages:\n  - apps/*: other\n",
  ]) {
    for (const checkout of [sut.repo,task.cwd]) {
      writeFileSync(join(checkout,'pnpm-workspace.yaml'),declaration)
    }
    const report = await app.command('task.validation-check',{id:task.id})
    assert.equal(report.dependencyOrigin,'none',declaration)
    assert.deepEqual(report.checks.eslint,{status:'config_resolution_failed',reason:'invalid_dependency_inputs'},declaration)
    assert.equal(report.canInstall,false,declaration)
  }
  assert.equal(sut.calls.length,0)
})

test('activity reports a non-executable recipe without running it',async t=>{
  const sut = await makeSut(t)
  const first = sut.activity()
  await sut.app.command('project.test-recipes',{id:first.projectId,isolated:{command:'./fixture-tool',args:[]}})
  const task = sut.activity()
  const tool = join(task.cwd,'fixture-tool')
  writeFileSync(tool,'#!/bin/sh\nexit 99\n')
  chmodSync(tool,0o644)
  await idle(sut.app)
  const report = await sut.app.command('task.validation-check',{id:task.id})
  assert.deepEqual(report.checks.isolated,{status:'missing_binary',reason:'permission_denied'})
  assert.equal(report.actions.isolated,'Check the executable permission on the binary.')
  assert.equal(report.checks.eslint.status,'not_declared')
  assert.deepEqual((await sut.app.command('task.inspect',{id:task.id})).task.workspaceValidation,report)
  assert.equal(sut.calls.length,0)
})

test('equal manifests with missing declared ESLint can use a private cache without changing the principal',async t=>{
  const sut=await makeSut(t)
  const task=sut.activity()
  const pkg=JSON.stringify({name:'fixture',packageManager:'npm@10.0.0',devDependencies:{eslint:'9.0.0'}})
  for(const root of [sut.repo,task.cwd])writeFileSync(join(root,'package.json'),pkg)
  const status=await sut.app.command('task.validation-check',{id:task.id})
  assert.equal(status.canInstall,true)
  const view=await preview(sut.app,task)
  await approve(sut.app,task,view)
  await idle(sut.app)
  assert.equal(sut.calls.length,1)
  assert.equal(existsSync(join(sut.repo,'node_modules')),false)
})
