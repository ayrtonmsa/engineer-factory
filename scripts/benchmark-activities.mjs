// Local orchestration only. All repositories, activity data and model results are synthetic.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { factoryApplication } from '../factory/application.mjs'
import { workspaceContext } from '../src/workspace-context.mjs'
import { withContract } from '../tests/contract-fixture.mjs'

const root = mkdtempSync(join(tmpdir(), 'factory-benchmark-'))
const repository = join(root, 'fixture')
const prompts = new Map()
const model = {
  async run(input) {
    const stage = JSON.parse(input.prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0]).stage
    if (!prompts.has(stage)) prompts.set(stage, input.prompt.length)
    const unused = {status:'not_applicable',reason:'No fixture contract',paths:[],targets:[],evidence:['file.txt']}
    const result = {summary:'Fixture', paths:[], proposals:[], findings:[], validationGaps:[]}
    if (stage === 'plan' || stage === 'documentation-check') result.documentation = {openApi:unused,other:unused}
    if (stage === 'plan' || stage === 'understanding') result.paths = ['file.txt']
    if (stage === 'execute') result.proposals = [{title:'Update',reason:'Approved goal',changes:[{path:'file.txt',content:'updated'}]}]
    if (stage === 'understanding') result.understanding = Object.fromEntries(
      ['objective','changes','decisions','flow','troubleshooting','validation','risks','questions'].map(key=>[key,'Synthetic fixture file.txt']))
    return {result:withContract(input,result)}
  }
}
const app = factoryApplication({root:join(root,'data'),model})
const { command, store } = app
const samples = new Map()
async function measure(label, operation) {
  const start = performance.now()
  const result = await operation()
  if (!samples.has(label)) samples.set(label, [])
  samples.get(label).push(performance.now() - start)
  return result
}
try {
  const git = (...args) => execFileSync('git',['-C',repository,'-c','core.hooksPath=/dev/null',...args],{stdio:'ignore'})
  mkdirSync(join(repository,'skills'),{recursive:true})
  writeFileSync(join(repository,'AGENTS.md'),'Synthetic fixture')
  writeFileSync(join(repository,'file.txt'),'original')
  for (let i=0;i<100;i++) {
    const name = ['repo-simplify','repo-delivery-understanding'][i] || String(i)
    mkdirSync(join(repository,'skills',name))
    writeFileSync(join(repository,'skills',name,'SKILL.md'),'Fixture '+i)
  }
  const paths = Array.from({length:40},(_,i)=> 'fixture-'+i+'.txt')
  for (const path of paths) writeFileSync(join(repository,path),'initial')
  git('init','-b','main')
  git('add','.')
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-m','Fixture')
  const project = await command('project.save',{repository,instructionsRoot:repository,instructionsRef:'main',instructionPaths:['AGENTS.md','skills']})
  const input = {projectId:project.id,goal:'Inspect file.txt',profile:'question'}
  const seed = await command('task.create',input)
  for (let i=0;i<300;i++) {
    const id = 'history-'+i
    store.put('tasks',{...seed,id,objectiveId:id,status:'completed',results:[{stage:'answer',result:{summary:'a'.repeat(64000)}}]})
    store.put('proposals',{id,taskId:id,status:'rejected',changes:[{path:'file.txt',after:'b'.repeat(64000)}]})
  }
  const running = store.put('tasks',{...seed,id:'active',status:'running'})
  store.event(running,'stage_started',{stage:running.stage})
  for (let i=0;i<5000;i++) store.event(running,'model',{type:'activity',itemType:'command_execution',phase:'started'})
  writeFileSync(join(repository,'file.txt'),'changed')
  for (let i=0;i<8;i++) {
    const profile = i % 2 ? 'question' : 'code-review'
    const {id} = await measure('create',()=>command('task.create',{...input,profile}))
    await measure(profile,async()=>{
      await command('task.start',{id})
      while (!app.isIdle()) await setImmediate()
      const task = store.get('tasks',id)
      assert.equal(task.status,'completed',task.error)
      assert.equal(task.results.length,profile==='question'?1:2)
    })
    await measure('inspect',()=>command('task.inspect',{id}))
    await measure('dashboard',()=>command('overview',{view:'dashboard'}))
    await measure('progress',()=>command('task.progress',{id:running.id}))
    await measure('search',()=>command('task.search-goals',{projectId:project.id,query:'inspect'}))
  }
  for (const path of paths) writeFileSync(join(repository,path),'modified')
  const workspace = await command('workspace.create',{projectId:project.id,revision:'HEAD'})
  const patchSamples = []
  samples.set('40 patches',patchSamples)
  const patchOptions = {paths,baseSha:seed.baseSha,preferDiff:true,reviewOnly:true}
  for (let i=0; i<6; i++) {
    const start = performance.now()
    const evidence = workspaceContext(repository,project,patchOptions)
    const end = performance.now()
    patchSamples.push(end - start)
    const {diff,omitted} = JSON.parse(evidence.slice(evidence.lastIndexOf('\n')+1))
    assert.deepEqual(omitted,[])
    assert.deepEqual(diff.map(item=>item.path).sort(),[...paths].sort())
    assert.ok(diff.every(item=>item.patch.trim()))
    writeFileSync(join(workspace.path,'file.txt'),'original')
    const {id} = await command('task.create',{...input,workspaceId:workspace.id,profile:'feature',goal:'Update file.txt'})
    async function settle(expected) {
      await setImmediate()
      while (!app.isIdle()) await setImmediate()
      const task = store.get('tasks',id)
      assert.equal(task.status,expected,task.error)
      return task
    }
    await measure('feature',async()=>{
      await command('task.start',{id})
      const {plan} = await settle('awaiting_plan_approval')
      await command('task.approve-plan',{id,digest:plan.digest,note:'Fixture plan'})
      const {proposalIds} = await settle('awaiting_changes_approval')
      const proposal = store.get('proposals',proposalIds[0])
      await command('proposal.decide',{id:proposal.id,digest:proposal.digest,decision:'approve',note:'Fixture proposal'})
      const done = await settle('ready_for_manual_review')
      assert.deepEqual(done.results.map(item=>item.stage),['plan','execute','simplify','documentation-check','quality','review','understanding'])
    })
  }
  for (const [name,times] of samples) {
    const warm = times.slice(1).sort((a,b)=>a-b)
    console.log(name,'first ms',times[0].toFixed(2),'warm median ms',warm[Math.floor(warm.length/2)].toFixed(2))
  }
  console.log('Prompt characters',Object.fromEntries(prompts))
} finally {
  app.close()
  rmSync(root,{recursive:true,force:true})
}
