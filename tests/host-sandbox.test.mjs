import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { digest, git, workspaceDigest } from '../src/files.mjs'
import { assessActivityLint } from '../src/activity-lint.mjs'
import {hookContext} from '../factory/hooks.mjs'
import { makeFactorySut, makeSut, paused } from './parity-fixture.mjs'
import { makeSut as makeContextSut } from './context-fixture.mjs'

test('workspace validation uses target configuration and local packages with read-only principal modules',async t=>{
  const sut = makeSut(t)
  const cwd = sut.workspace.path
  const manifest = JSON.stringify({workspaces:['packages/*'],devDependencies:{eslint:'8.0.0'}})
  for (const [root,value] of [[sut.repository,'principal'],[cwd,'workspace']]) {
    writeFileSync(join(root,'package.json'),manifest)
    writeFileSync(join(root,'00-ignored.js'),'// ignored by the workspace configuration\n')
    writeFileSync(join(root,'fixture.js'),'// validation target\n')
    writeFileSync(join(root,'.fixture-eslint'),value)
    mkdirSync(join(root,'packages/local'),{recursive:true})
    writeFileSync(join(root,'packages/local/package.json'),'{"name":"fixture-local","main":"index.js","bin":{"fixture-test":"bin.cjs"}}')
    writeFileSync(join(root,'packages/local/index.js'),'module.exports = '+JSON.stringify(value))
    writeFileSync(join(root,'packages/local/bin.cjs'),`#!/usr/bin/env node
const assert=require('node:assert/strict');
assert.equal(process.cwd(),${JSON.stringify(cwd)});
assert.equal(${JSON.stringify(value)},'workspace');
assert.equal(require('./index.js'),'workspace');
`,{mode:0o755})
  }
  const mods = join(sut.repository,'node_modules')
  mkdirSync(join(mods,'.bin'),{recursive:true})
  mkdirSync(join(mods,'eslint'))
  writeFileSync(join(mods,'eslint/package.json'),'{"version":"8.0.0"}')
  symlinkSync('../packages/local',join(mods,'fixture-local'))
  const script = `#!/usr/bin/env node
const fs=require('node:fs');
const assert=require('node:assert/strict');
assert.equal(process.cwd(),${JSON.stringify(cwd)});
assert.equal(require('fixture-local'),'workspace');
assert.equal(fs.readFileSync('.fixture-eslint','utf8'),'workspace');
const manifestPath='node_modules/eslint/package.json';
assert.equal(fs.readFileSync(manifestPath,'utf8'),'{"version":"8.0.0"}');
assert.throws(()=>fs.writeFileSync(manifestPath,'modified'));
if(process.argv[2]==='--print-config') {
  console.log(process.argv[3].startsWith('00-ignored')?'undefined':JSON.stringify({rules:{fixture:2}}));
}
`
  writeFileSync(join(mods,'.bin','eslint'),script,{mode:0o755})
  const binLink = join(mods,'.bin','fixture-test')
  symlinkSync('../fixture-local/bin.cjs',binLink)
  await sut.app.command('project.test-recipes',{id:sut.project.id,isolated:{command:'fixture-test',args:[]}})
  const task = sut.app.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Verify sandbox resolution'})
  const report = await sut.app.command('task.validation-check',{id:task.id})
  assert.equal(report.checks.eslint.status,'ready')
  assert.equal(report.checks.eslint.path,'fixture.js')
  assert.equal(report.checks.isolated.status,'ready')
  const preview = await sut.app.command('task.tests.preview',{id:task.id})
  const tested = await sut.app.command('task.tests.run',{id:task.id,digest:preview.digest,runTriage:false})
  assert.equal(tested.status,'passed',tested.excerpt)
  assert.equal(readFileSync(join(mods,'eslint/package.json'),'utf8'),'{"version":"8.0.0"}')
  for (let index=1; index<=10; index++) writeFileSync(join(cwd,'00-ignored-' + index + '.js'),'// ignored by the workspace configuration\n')
  const currentTask = sut.app.store.get('tasks',task.id)
  const incomplete = await sut.app.workflows.workspaceDependencies.check(currentTask)
  assert.equal(incomplete.report.checks.eslint.status,'inconclusive')
  assert.equal(incomplete.report.checks.eslint.reason,'probe_limit_reached')
  assert.match(incomplete.report.actions.eslint,/reached its file limit/)
  let lintCalls = 0
  const lint = await assessActivityLint(currentTask,undefined,async (root,installation,paths)=>{
    lintCalls++
    return paths.map(file=>({filePath:join(root,file),errorCount:0,warningCount:0,messages:[]}))
  },incomplete)
  assert.equal(lintCalls,1)
  assert.equal(lint.evidence.status,'passed')

  sut.app.store.put('tasks',{...sut.app.store.get('tasks',task.id),plan:{paths:['fixture.js']}})
  const prioritized = await sut.app.command('task.validation-check',{id:task.id})
  assert.equal(prioritized.checks.eslint.status,'ready')
  assert.equal(prioritized.checks.eslint.path,'fixture.js')

  const targetBin = join(cwd,'packages/local/bin.cjs')
  chmodSync(targetBin,0o644)
  const denied = await sut.app.command('task.validation-check',{id:task.id})
  assert.equal(denied.checks.isolated.reason,'permission_denied')
  chmodSync(targetBin,0o755)

  const outside = join(sut.root,'outside-bin.cjs')
  writeFileSync(outside,'#!/usr/bin/env node\n',{mode:0o755})
  rmSync(binLink)
  symlinkSync(relative(join(cwd,'node_modules/.bin'),outside),binLink)
  const escaped = await sut.app.command('task.validation-check',{id:task.id})
  assert.equal(escaped.checks.isolated.reason,'binary_not_found')

  writeFileSync(join(mods,'.bin','eslint'),'#!/bin/sh\necho "Cannot find module fixture-plugin" >&2\nexit 2\n',{mode:0o755})
  const broken = await sut.app.command('task.validation-check',{id:task.id})
  assert.equal(broken.checks.eslint.reason,'plugin_resolution_failed')
})

test('explicit project checks use read-only workspace and principal modules with bounded execution',async t=>{
  const sut = makeSut(t), {app,repository} = sut
  const cwd = sut.workspace.path
  for (const root of [repository,cwd]) writeFileSync(join(root,'package.json'),'{"name":"fixture-validation"}')
  const modules = join(repository,'node_modules')
  mkdirSync(join(modules,'.bin'),{recursive:true})
  writeFileSync(join(modules,'fixture-input'),'verified')
  writeFileSync(join(cwd,'fixture-input'),'workspace')
  writeFileSync(join(modules,'.bin/fixture-verify'),`#!/usr/bin/env node
const fs = require('node:fs')
const assert = require('node:assert/strict')
assert.equal(process.cwd(),${JSON.stringify(cwd)})
assert.deepEqual(process.argv.slice(2),['argument with spaces','literal;value'])
assert.equal(fs.readFileSync('fixture-input','utf8'),'workspace')
assert.equal(fs.readFileSync('node_modules/fixture-input','utf8'),'verified')
assert.throws(()=>fs.writeFileSync('fixture-input','changed'))
assert.throws(()=>fs.writeFileSync('node_modules/fixture-input','changed'))
assert.equal(process.env.HOME,'/tmp')
console.log('verification completed')
`,{mode:0o755})
  writeFileSync(join(cwd,'timeout.mjs'),'setInterval(()=>{},1000)\n')
  const task = paused(sut), id = task.id
  app.store.put('tasks',{...task,lintBeforeReview:false,results:[{stage:'review',baseline:task.baseline,
    result:{summary:'Reviewed fixture',findings:[],validationGaps:[]}}]})
  await app.command('project.test-recipes',{id:task.projectId,recipes:{
    typecheck:{command:'fixture-verify',args:['argument with spaces','literal;value']},
    openapi:{command:'node',args:['timeout.mjs'],timeoutMs:5000},
  }})
  const readiness = await app.command('task.validation-check',{id})
  assert.equal(readiness.checks.typecheck.status,'ready')
  assert.equal(readiness.checks.openapi.status,'ready')
  assert.equal(app.store.list('test-reports').length,0)
  const checkIds = ['typecheck','openapi']
  const preview = await app.command('task.merge-validation-preview',{id,checkIds})
  assert.deepEqual(preview.checks.map(item=>item.environment),['sandbox','sandbox'])
  assert.equal(JSON.stringify(preview).includes(repository),false)
  const outcome = await app.command('task.merge-validation-run',{id,checkIds,digest:preview.digest,note:'Approve sandbox fixture'})
  const [types,contract] = outcome.results.map(item=>item.evidence)
  const report = await app.command('task.test-report',{id,mode:'typecheck',attemptReportId:types.attemptReportId})
  assert.equal(types.status,'passed',report.stderr)
  assert.match(report.stdout,/verification completed/)
  assert.equal(contract.status,'failed')
  assert.equal(contract.failureKind,'environment')
  assert.equal(contract.reason,'process_interrupted')
  assert.equal(readFileSync(join(cwd,'fixture-input'),'utf8'),'workspace')
  assert.equal(readFileSync(join(modules,'fixture-input'),'utf8'),'verified')
  assert.equal(sut.calls.length,0)
})

test('isolated node tests import approved private pnpm modules and reject a stale cache',async t=>{
  const {app,repository,project,workspace} = makeSut(t)
  const cwd = workspace.path
  const link = '.pnpm/fixture-dep@2.0.0/node_modules/fixture-dep'
  const writePackage = (directory,version,origin)=>{
    mkdirSync(directory,{recursive:true})
    writeFileSync(join(directory,'package.json'),JSON.stringify({name:'fixture-dep',version,type:'module',exports:'./index.mjs'}))
    writeFileSync(join(directory,'index.mjs'),'export default '+JSON.stringify(origin)+'\n')
  }
  for (const [root,version] of [[repository,'1.0.0'],[cwd,'2.0.0']]) {
    writeFileSync(join(root,'package.json'),JSON.stringify({name:'fixture',private:true,packageManager:'pnpm@10.0.0',dependencies:{'fixture-dep':version}}))
    writeFileSync(join(root,'pnpm-lock.yaml'),`lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:
  .:
    dependencies:
      fixture-dep:
        specifier: ${version}
        version: ${version}

packages:
  fixture-dep@${version}:
    resolution: {integrity: sha512-${Buffer.alloc(64).toString('base64')}}

snapshots:
  fixture-dep@${version}: {}
`)
  }
  writePackage(join(repository,'node_modules/fixture-dep'),'1.0.0','principal')
  const file = 'tests/private.test.mjs'
  mkdirSync(join(cwd,'tests'))
  writeFileSync(join(cwd,file),`import test from 'node:test'
import assert from 'node:assert/strict'
import { readlinkSync, writeFileSync } from 'node:fs'
import origin from 'fixture-dep'

test('loads the approved private dependency',()=>{
  assert.equal(origin,'private')
  assert.equal(readlinkSync('node_modules/fixture-dep'),${JSON.stringify(link)})
  assert.throws(()=>writeFileSync('node_modules/fixture-dep/index.mjs','modified'),{code:'EROFS'})
  console.log('private import verified')
})
`)
  const dependencies = app.workflows.workspaceDependencies
  dependencies.resolveManager = async name=>({executable:'/fixture/'+name,version:'10.0.0',fingerprint:digest(name)})
  let installs = 0
  dependencies.installRunner = async ({staging})=>{
    installs++
    const modules = join(staging,'node_modules')
    writePackage(join(modules,link),'2.0.0','private')
    symlinkSync(link,join(modules,'fixture-dep'))
  }
  await app.command('project.test-recipes',{id:project.id,isolated:{command:'node',args:['--test','{paths}'],pathPattern:'^tests/.*\\.test\\.mjs$'}})
  const {id} = app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Verify private dependency resolution'})
  const checkoutDigests = () => [workspaceDigest(repository),workspaceDigest(cwd)]
  const before = checkoutDigests()
  const initial = await app.command('task.validation-check',{id})
  assert.equal(initial.dependencyOrigin,'none')
  assert.equal(initial.canInstall,true)
  const install = await app.command('task.install-preview',{id})
  assert.equal(installs,0)
  const approved = await app.command('task.install-approve',{id,digest:install.digest,note:'Approve the displayed private installation'})
  assert.equal(approved.validation.dependencyOrigin,'private_cache')
  assert.equal(installs,1)
  const ready = await app.command('task.validation-check',{id})
  assert.equal(ready.dependencyOrigin,'private_cache')
  assert.equal(ready.checks.isolated.status,'ready')
  assert.equal(ready.identity,approved.validation.identity)

  const preview = await app.command('task.tests.preview',{id})
  assert.deepEqual(preview.paths,[file])
  assert.deepEqual(preview.args,['--test',file])
  const tested = await app.command('task.tests.run',{id,digest:preview.digest,runTriage:false})
  assert.equal(tested.status,'passed',tested.excerpt)
  assert.equal(tested.validationIdentity,ready.identity)
  const report = await app.command('task.test-report',{id,baseline:tested.baseline,attemptReportId:tested.attemptReportId})
  assert.match(report.stdout,/private import verified/)
  const modules = join(app.store.root,install.destination.slice('factory-private:/'.length),'node_modules')
  assert.equal(readFileSync(join(modules,link,'index.mjs'),'utf8'),'export default "private"\n')
  assert.equal(readFileSync(join(repository,'node_modules/fixture-dep/index.mjs'),'utf8'),'export default "principal"\n')
  assert.equal(existsSync(join(cwd,'node_modules')),false)
  assert.deepEqual(checkoutDigests(),before)

  rmSync(join(modules,'fixture-dep'))
  const invalid = await app.command('task.validation-check',{id})
  assert.equal(invalid.dependencyOrigin,'none')
  assert.notEqual(invalid.identity,ready.identity)
  const current = await app.command('task.tests.preview',{id})
  assert.notEqual(current.validationIdentity,preview.validationIdentity)
  assert.notEqual(current.digest,preview.digest)
  await assert.rejects(app.command('task.tests.run',{id,digest:preview.digest,runTriage:false}),/preview expired/)
  assert.equal(installs,1)
  assert.deepEqual(checkoutDigests(),before)
})

test('approved merge validation runs ESLint once without preparing a fix',async t=>{
  const sut = makeSut(t), {app,repository} = sut
  const cwd = sut.workspace.path
  const manifest = '{"devDependencies":{"eslint":"8.0.0"}}'
  const source = 'var fixture = 1\n'
  for (const root of [repository,cwd]) writeFileSync(join(root,'package.json'),manifest)
  writeFileSync(join(cwd,'fixture.js'),source)
  const modules = join(repository,'node_modules')
  mkdirSync(join(modules,'.bin'),{recursive:true})
  mkdirSync(join(modules,'eslint'))
  writeFileSync(join(modules,'eslint/package.json'),'{"version":"8.0.0"}')
  writeFileSync(join(modules,'.bin/eslint'),`#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
if (process.argv[2] === '--print-config') {
  console.log(JSON.stringify({rules:{'fixture-rule':1}}));
} else {
  if (process.argv.slice(2,5).join(' ') !== '--format json --') process.exit(2);
  const reports = process.argv.slice(5).map(file => {
    const warning = fs.readFileSync(file,'utf8').startsWith('var ');
    return {filePath:path.resolve(file),errorCount:0,warningCount:Number(warning),
      messages:warning ? [{line:1,column:1,severity:1,ruleId:'fixture-rule',message:'Fixture warning',
        fix:{range:[0,3],text:'let'}}] : []};
  });
  console.log(JSON.stringify(reports));
}
`,{mode:0o755})
  const task = paused(sut)
  app.store.put('tasks',{...task,plan:{...task.plan,paths:['fixture.js']}})
  const readiness = await app.command('task.validation-check',{id:task.id})
  assert.equal(readiness.checks.eslint.status,'ready')
  const before = await app.command('task.inspect',{id:task.id})
  assert.equal(before.mergeValidation.checks.find(item=>item.id==='eslint').status,'pending')
  const preview = await app.command('task.merge-validation-preview',{id:task.id})
  assert.deepEqual(preview.checks.map(item=>[item.id,item.paths]),[['eslint',['fixture.js']]])
  const [{command,args,timeoutMs}] = preview.checks
  assert.equal(command,'eslint')
  assert.deepEqual(args,['--format','json','--','fixture.js'])
  assert.equal(timeoutMs,120_000)
  const run = await app.command('task.merge-validation-run',{id:task.id,digest:preview.digest,note:'Run the displayed ESLint check'})
  assert.equal(run.status,'completed')
  assert.deepEqual(run.results.map(item=>item.id),['eslint'])
  const [{evidence}] = run.results
  assert.equal(evidence.status,'warnings')
  assert.equal(evidence.baseline,task.baseline)
  assert.ok(evidence.attemptReportId)
  assert.ok(evidence.validationIdentity)
  assert.equal(evidence.preview,undefined)
  assert.equal(evidence.diagnostics[0].fixable,true)
  const report = await app.command('task.lint-report',{taskId:task.id,baseline:task.baseline,attemptReportId:evidence.attemptReportId})
  assert.equal(report.baseline,task.baseline)
  assert.equal(report.validationIdentity,evidence.validationIdentity)
  assert.equal(report.diagnostics[0].rule,'fixture-rule')
  const inspected = await app.command('task.inspect',{id:task.id})
  const eslint = inspected.mergeValidation.checks.find(item=>item.id==='eslint')
  assert.equal(eslint.status,'passed')
  assert.equal(eslint.evidence.attemptReportId,evidence.attemptReportId)
  assert.deepEqual(inspected.proposals,before.proposals)
  assert.equal(readFileSync(join(cwd,'fixture.js'),'utf8'),source)
  const next = await app.command('task.merge-validation-preview',{id:task.id})
  assert.deepEqual(next.checks,[])
  await assert.rejects(app.command('task.merge-validation-run',{id:task.id,digest:next.digest,note:'No eligible checks'}),/no eligible/)
  assert.equal(app.store.events(task.id).filter(event=>event.type==='merge_validation_checked').length,1)
  assert.equal(sut.calls.length,0)
})

test('lint records dependency input failures and skips inventory for undeclared historical ESLint',async t=>{
  const {app,repository,task} = makeSut(t)
  const legacy = {...task}
  delete legacy.workspaceValidation
  const manifest = '{"devDependencies":{"eslint":"8.0.0"}}'
  const declaration = 'packages: &members ["packages/*"]\n'
  const principalWorkspace = join(repository,'pnpm-workspace.yaml')
  writeFileSync(join(task.cwd,'fixture.js'),'// changed line\n')
  writeFileSync(join(task.cwd,'package.json'),manifest)
  writeFileSync(join(repository,'package.json'),'{"private":true}')
  writeFileSync(principalWorkspace,declaration)
  const run = async () => assert.fail('Lint must stop before invoking ESLint.')

  const skipped = await assessActivityLint(legacy,undefined,run)
  assert.equal(skipped.evidence.status,'not_declared')
  assert.deepEqual(skipped.evidence.paths,['fixture.js'])
  assert.deepEqual(skipped.changes,[])

  const assertLintFailure = async (activity,prepared) => {
    const {evidence,changes} = await assessActivityLint(activity,undefined,run,prepared)
    assert.equal(evidence.status,'tool_failed')
    assert.equal(evidence.reason,'invalid_dependency_inputs')
    assert.deepEqual(evidence.diagnostics,[])
    assert.deepEqual(changes,[])
  }
  const assertPreparedFailure = async () => {
    const prepared = await app.workflows.workspaceDependencies.check(app.store.get('tasks',task.id))
    assert.deepEqual(prepared.report.checks.eslint,{status:'config_resolution_failed',reason:'invalid_dependency_inputs'})
    await assertLintFailure(task,prepared)
  }

  writeFileSync(join(repository,'package.json'),'{')
  await assertLintFailure(legacy)
  writeFileSync(join(repository,'package.json'),manifest)
  await assertPreparedFailure()

  rmSync(principalWorkspace)
  writeFileSync(join(task.cwd,'pnpm-workspace.yaml'),declaration)
  await assertLintFailure(task)
  await assertPreparedFailure()
})

test('only historical lint mounts ancestor ESLint configuration and modules',async t=>{
  const sut = makeSut(t)
  const {app,repository,task} = sut
  const cwd = task.cwd
  const manifest = '{"devDependencies":{"eslint":"8.0.0"}}'
  for (const root of [repository,cwd]) writeFileSync(join(root,'package.json'),manifest)
  writeFileSync(join(cwd,'fixture.js'),'// changed line\n')
  writeFileSync(join(dirname(cwd),'.eslintrc.json'),'{"marker":"ancestor"}')
  mkdirSync(join(dirname(cwd),'node_modules'),{recursive:true})
  writeFileSync(join(dirname(cwd),'node_modules/fixture-rule'),'ancestor-rule')
  const modules = join(repository,'node_modules')
  mkdirSync(join(modules,'.bin'),{recursive:true})
  mkdirSync(join(modules,'eslint'))
  writeFileSync(join(modules,'eslint/package.json'),'{"version":"8.0.0"}')
  writeFileSync(join(modules,'.bin/eslint'),`#!/usr/bin/env node
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const read=file=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
const local=read('.eslintrc.json');
const parent=read('../.eslintrc.json');
if(local) assert.equal(parent,null);
else assert.equal(fs.readFileSync('packages/fixture/node_modules/legacy-marker','utf8'),'tracked member dependency');
const marker=local?.marker || (parent?.marker==='ancestor' && fs.readFileSync('../node_modules/fixture-rule','utf8'));
assert.ok(marker);
if(process.argv[2]==='--print-config') {
  console.log(JSON.stringify({rules:{[marker]:1}}));
} else {
  console.log(JSON.stringify(process.argv.slice(5).map(file=>({filePath:path.resolve(file),errorCount:0,warningCount:1,messages:[{line:1,column:1,severity:1,ruleId:marker,message:'Fixture warning'}]}))));
}
`,{mode:0o755})

  mkdirSync(join(cwd,'packages/fixture'),{recursive:true})
  writeFileSync(join(cwd,'packages/fixture/package.json'),'{}')
  git(cwd,['add','--','packages/fixture/package.json'])
  mkdirSync(join(repository,'packages/fixture/node_modules'),{recursive:true})
  writeFileSync(join(repository,'packages/fixture/node_modules/legacy-marker'),'tracked member dependency')
  const workspaceDeclaration = join(cwd,'pnpm-workspace.yaml')
  const principalDeclaration = join(repository,'pnpm-workspace.yaml')
  for (const path of [workspaceDeclaration,principalDeclaration]) writeFileSync(path,'packages: &members ["packages/*"]\n')
  const legacy = {...task}
  delete legacy.workspaceValidation
  const historical = await assessActivityLint(legacy)
  assert.equal(historical.evidence.status,'warnings')
  assert.equal(historical.evidence.diagnostics[0].rule,'ancestor-rule')
  rmSync(workspaceDeclaration)
  rmSync(principalDeclaration)

  writeFileSync(join(cwd,'.eslintrc.json'),'{"marker":"target-rule"}')
  const prepared = await app.workflows.workspaceDependencies.check(app.store.get('tasks',task.id))
  assert.equal(prepared.report.checks.eslint.status,'ready')
  const current = await assessActivityLint(task,undefined,undefined,prepared)
  assert.equal(current.evidence.status,'warnings')
  assert.equal(current.evidence.diagnostics[0].rule,'target-rule')
})

test('historical lint accepts absolute executable links only inside principal node_modules',async t=>{
  const {app,repository,task} = makeSut(t)
  const manifest = '{"devDependencies":{"eslint":"8.0.0"}}'
  for (const root of [repository,task.cwd]) writeFileSync(join(root,'package.json'),manifest)
  writeFileSync(join(task.cwd,'fixture.js'),'// changed line\n')

  const modules = join(repository,'node_modules')
  const bin = join(modules,'.bin/eslint')
  const executable = join(modules,'eslint/cli.cjs')
  mkdirSync(dirname(bin),{recursive:true})
  mkdirSync(dirname(executable))
  writeFileSync(join(modules,'eslint/package.json'),'{"version":"8.0.0"}')
  const script = `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
assert.equal(process.cwd(),${JSON.stringify(task.cwd)});
const manifest = path.join(__dirname,'package.json');
assert.equal(JSON.parse(fs.readFileSync(manifest,'utf8')).version,'8.0.0');
assert.throws(()=>fs.writeFileSync(manifest,'modified'));
console.log(JSON.stringify([{filePath:path.resolve('fixture.js'),errorCount:0,warningCount:1,
  messages:[{line:1,column:1,severity:1,ruleId:'fixture-rule',message:'Fixture warning'}]}]));
`
  writeFileSync(executable,script,{mode:0o755})
  symlinkSync(executable,bin)

  const legacy = {...task}
  delete legacy.workspaceValidation
  const historical = await assessActivityLint(legacy)
  assert.equal(historical.evidence.status,'warnings')
  assert.equal(historical.evidence.diagnostics[0].rule,'fixture-rule')

  const prepared = await app.workflows.workspaceDependencies.check(app.store.get('tasks',task.id))
  assert.equal(prepared.report.dependencyOrigin,'principal')
  assert.deepEqual(prepared.report.checks.eslint,{status:'missing_binary',reason:'binary_not_found'})

  const outside = join(repository,'node_modules-outside-eslint.cjs')
  writeFileSync(outside,script,{mode:0o755})
  rmSync(executable)
  symlinkSync(outside,executable)
  const escaped = await assessActivityLint(legacy)
  assert.equal(escaped.evidence.status,'no_verified_installation')
  assert.deepEqual(escaped.evidence.diagnostics,[])
})

test('delivery uses principal hooks and Node packages with the activity index and cwd', async t=>{
  const sut=makeSut(t)
  for(const [dir,version] of [[sut.repository,'principal'],[sut.workspace.path,'worktree']]){
    git(dir,['config','core.hooksPath','.husky'])
    mkdirSync(join(dir,'.husky'))
    mkdirSync(join(dir,'node_modules/tool'),{recursive:true})
    writeFileSync(join(dir,'node_modules/tool/index.js'),'module.exports='+JSON.stringify(version))
    writeFileSync(join(dir,'.git/info/exclude'),'.husky/\nnode_modules/\n')
    for(const name of ['pre-commit','commit-msg']){
      const path=join(dir,'.husky',name)
      writeFileSync(path,dir===sut.repository?'#!/bin/sh\nset -e\ntest "$(node -p \'require("tool")\')" = principal\ntest "$(git diff --cached --name-only)" = file.txt\n':'#!/bin/sh\nexit 11\n')
      chmodSync(path,0o755)
    }
  }
  writeFileSync(join(sut.workspace.path,'file.txt'),'after')
  const task=paused(sut)
  const plan=await sut.app.command('git.plan',{taskId:task.id,groups:[{message:'feat: fixture',paths:['file.txt']}]})
  assert.equal(plan.hooks.source,sut.repository)
  const committed=await sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Approve',hooksAuthorized:true})
  assert.equal(committed.status,'completed',committed.failureReason)
  assert.equal(git(sut.repository,['rev-parse','HEAD']),plan.head)
  assert.equal(readFileSync(join(sut.workspace.path,'node_modules/tool/index.js'),'utf8'),'module.exports="worktree"')
})

test('a frozen calculator uses selected workspace bytes and rejects stale instructions before execution', async t => {
  const sut = makeSut(t)
  const root = join(sut.repository,'.codex/skills/repo-example')
  mkdirSync(root,{recursive:true})
  writeFileSync(join(root,'SKILL.md'),'Fixture calculation.')
  writeFileSync(join(root,'calculator.json'),JSON.stringify({version:1,sources:['package-lock.json'],fields:['file']}))
  writeFileSync(join(root,'calculate.cjs'),"const fs=require('node:fs');const {inputs,files}=JSON.parse(fs.readFileSync(0,'utf8'));process.stdout.write(JSON.stringify(files[inputs.file].length))")
  sut.app.projects.save({...sut.project,instructionPaths:['AGENTS.md','.codex/skills']})
  writeFileSync(join(sut.workspace.path,'value.js'),'example')
  writeFileSync(join(sut.workspace.path,'package-lock.json'),'{}')
  const resolved = await sut.app.command('skill.resolve',{skill:'repo-example',cwd:sut.workspace.path})
  assert.equal(resolved.command,'skill.calculate')
  const input = {...resolved.input,inputs:{file:'value.js'}}
  assert.equal((await sut.app.command(resolved.command,input)).result,7)
  await assert.rejects(sut.app.command(resolved.command,{...input,inputs:{file:'../value.js'}}),/regular project source/)
  writeFileSync(join(root,'SKILL.md'),'Updated fixture.')
  await assert.rejects(sut.app.command(resolved.command,input),/digest/)
  assert.equal(sut.calls.length,0)
})

test('review records a declared frozen project verifier without loading later edits',async t=>{
  const sut = makeSut(t)
  const hooks = join(sut.repository,'.codex','review')
  mkdirSync(hooks,{recursive:true})
  const file = join(hooks,'fixture.mjs')
  const original = "import {readFileSync} from 'node:fs'; const {changes}=JSON.parse(readFileSync('/review/input.json')); console.log(JSON.stringify({findings:[{path:changes[0].path,rule:'fixture'}]}))"
  writeFileSync(join(sut.workspace.path,'file.txt'),'updated')
  writeFileSync(join(sut.repository,'.codex/review-policy.json'),JSON.stringify({version:1,verifier:{
    path:'.codex/review/fixture.mjs',sha256:digest(original),extensions:['.txt'],messages:{fixture:'Fixture finding'}
  }}))
  writeFileSync(file,original)
  const task = sut.app.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'audit',goal:'Fixture review'})
  writeFileSync(file,'throw new Error("changed fixture")')
  await sut.app.command('task.start',{id:task.id})
  for (let i=0;i<200 && !sut.app.store.get('tasks',task.id).patternReview;i++) await new Promise(resolve=>setTimeout(resolve,10))
  const evidence = sut.app.store.get('tasks',task.id).patternReview
  assert.equal(evidence.status,'signals')
  assert.equal(evidence.verifierDigest,digest(original))
  assert.equal(evidence.baseline,task.baseline)
})

{
  const makeSut = makeContextSut
test('context skill runs the selected revision in isolation and returns private artifacts',async t=>{
  const {repo,write,app,builder}=makeSut(t);write('.env','private')
  const route=await app.command('skill.resolve',{cwd:repo,skill:'repo-agent-context'})
  assert.equal(route.command,'skill.context-build')
  const result=await app.command(route.command,route.input)
  assert.equal(readFileSync(join(result.directory,'context-pack.md'),'utf8'),'{}')
  assert.equal(existsSync(join(repo,'changed.md')),false)
  write(builder,'throw Error()')
  await assert.rejects(app.command(route.command,route.input),/Confira novamente/)
})
}

{
  const makeSut = makeFactorySut
test('approved snapshot entry point receives the comparison once in the hook sandbox',t=>{
  const {root,base,head}=makeSut(t)
  const packet={mergeBase:base,head,changes:[{path:'limit.js'}]}
  const pkg={digest:'fixture',hooks:{SessionStart:[]},scripts:[{
    path:'.codex/hooks/snapshot-review.mjs',
    content:"import {readFileSync} from 'node:fs';const event=JSON.parse(readFileSync(0,'utf8'));process.stdout.write(JSON.stringify({systemMessage:event.hook_event_name+' '+event.paths.join(',')}))"
  }]}
  const evidence=hookContext(root,packet,pkg)
  assert.equal(evidence.observations.length,1)
  assert.equal(evidence.observations[0].advisory,'SnapshotReview limit.js')
  assert.ok(evidence.observations[0].durationMs>=0 && evidence.setupMs>=0)
})
}

test('verified formatter previews approved bytes offline and rejects mismatched versions',async t=>{
  const {task,repository}=makeSut(t)
  const {cwd}=task
  const devDependencies={eslint:'8.0.0',prettier:'2.8.8'}
  for(const root of [cwd,repository]){
    writeFileSync(join(root,'package.json'),JSON.stringify({devDependencies}))
    writeFileSync(join(root,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{
      '':{devDependencies},'node_modules/prettier':{version:'2.8.8'},'node_modules/eslint':{version:'8.0.0'}}}))
  }
  const mods=join(repository,'node_modules')
  for(const dir of ['.bin','prettier','eslint'])mkdirSync(join(mods,dir),{recursive:true})
  writeFileSync(join(mods,'eslint/package.json'),'{"version":"8.0.0"}')
  writeFileSync(join(mods,'.bin/eslint'),'#!/bin/sh\nexit 1',{mode:0o755})
  const metadata=join(mods,'prettier/package.json')
  writeFileSync(metadata,'{"name":"prettier","version":"2.8.8","bin":"cli.js"}')
  writeFileSync(join(mods,'prettier/cli.js'),'#!/bin/sh\nif echo bad > example.ts; then exit 1; fi\necho "const x = 1;"\n',{mode:0o755})
  symlinkSync('../prettier/cli.js',join(mods,'.bin/prettier'))
  task.plan={paths:['example.ts'],approval:{digest:'fixture'}}
  task.workspaceValidation={status:'checked'}
  writeFileSync(join(cwd,'example.ts'),'const x=1\n')
  const run=()=>assessActivityLint(task,undefined,async(root,installation,paths)=>paths.map(path=>({
    filePath:join(root,path),errorCount:0,warningCount:0,messages:[]})))
  const result=await run()
  assert.equal(result.evidence.prettier?.formatted,1,JSON.stringify(result.evidence))
  assert.deepEqual(result.changes,[{path:'example.ts',content:'const x = 1;\n'}])
  assert.equal(readFileSync(join(cwd,'example.ts'),'utf8'),'const x=1\n')
  writeFileSync(metadata,'{"name":"prettier","version":"2.8.7","bin":"cli.js"}')
  assert.deepEqual((await run()).changes,[])
})
