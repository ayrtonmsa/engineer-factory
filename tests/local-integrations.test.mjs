import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,readdirSync,lstatSync,readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../src/store.mjs'
import { LocalIntegrations } from '../src/local-integrations.mjs'
import { probeAvailableProviders } from '../src/provider-routing.mjs'
import { Model, workspaceProposalSchema } from '../src/model.mjs'
import { activityModelSettings, stagePolicy } from '../src/model-policy.mjs'

function makeSut(t, { codexCli = () => '/fixture/sdk/node_modules/@openai/codex/bin/codex.js' } = {}) {
  const root=mkdtempSync(join(tmpdir(),'engineer-local-'));t.after(()=>rmSync(root,{recursive:true,force:true}))
  const home=join(root,'personal');mkdirSync(join(home,'.codex'),{recursive:true});mkdirSync(join(home,'.config','gh'),{recursive:true})
  const auth=join(home,'.codex','auth.json')
  writeFileSync(auth,JSON.stringify({tokens:{access_token:'fixture-secret',refresh_token:'refresh-secret',account_id:'account-one'}}))
  writeFileSync(join(home,'.codex','config.toml'),'developer_instructions="PERSONAL INSTRUCTIONS"\n[mcp_servers.dangerous]\ncommand="never-run"')
  writeFileSync(join(home,'.config','gh','hosts.yml'),'fixture-github-secret')
  const store=new Store(join(root,'data')),calls=[]
  let busy=false,account='fixture-user',fail=false
  let servers=[{name:'jira',enabled:true,transport:{url:'https://mcp.atlassian.com/v2/mcp',bearer_token_env_var:'JIRA_TOKEN',http_headers:{Authorization:'fixture-secret'}}}]
  const environment={HOME:home,PATH:process.env.PATH,JIRA_TOKEN:'jira-secret',GH_TOKEN:'gh-secret',SSH_AUTH_SOCK:'/fixture/ssh',GIT_ASKPASS:'fixture',GIT_SSH_COMMAND:'fixture',OPENAI_DECISIONS_API_KEY:'decision-secret',CODEX_API_KEY:'separate-key'}
  const local=new LocalIntegrations(store,{environment,codexCli,idle:()=>!busy,run:async(command,args,options)=>{
    calls.push({command,args,options})
    if(fail)throw new Error('Never expose fixture-secret '+environment.JIRA_TOKEN)
    if(command==='gh')return {stdout:account+'\n'}
    if(args.includes('status'))return {stdout:'Logged in using ChatGPT'}
    return {stdout:JSON.stringify(servers)}
  }})
  return {root,home,auth,store,local,calls,setBusy(value){busy=value},setAccount(value){account=value},setFail(value){fail=value},setServers(value){servers=value}}
}

test('inspection exposes only sanitized accounts and capabilities without selecting or copying secrets',async t=>{
  const sut=makeSut(t),before=readFileSync(sut.auth,'utf8')
  const result=await sut.local.inspect()
  assert.equal(result.codex.ready,true);assert.equal(result.github.account,'fixture-user');assert.equal(result.jira.candidates[0].reusable,true)
  const output=JSON.stringify(result)
  for(const secret of ['fixture-secret','refresh-secret','gh-secret','jira-secret','decision-secret','separate-key'])assert.equal(output.includes(secret),false)
  assert.equal(output.includes(sut.home),false)
  assert.equal(sut.local.status().codex.mode,'isolated');assert.equal(sut.store.list('settings').length,0)
  assert.equal(readFileSync(sut.auth,'utf8'),before);assert.deepEqual(readdirSync(sut.local.directory),[])
  const probe=sut.calls.find(call=>call.args.includes('status'))
  for(const call of sut.calls.filter(call=>call.command!=='gh')){
    assert.equal(call.command,process.execPath)
    assert.equal(call.args[0],'/fixture/sdk/node_modules/@openai/codex/bin/codex.js')
  }
  assert.ok(sut.calls.some(call=>call.args.slice(1).join(' ')==='mcp list --json'))
  assert.notEqual(probe.options.env.CODEX_HOME,join(sut.home,'.codex'))
  assert.equal(probe.options.env.CODEX_API_KEY,undefined)
})

test('missing SDK does not fall back to a global CLI or disturb other integrations',async t=>{
  const sut=makeSut(t,{codexCli:()=>{throw new Error('private resolver failure')}})
  const before=readFileSync(sut.auth,'utf8')
  const result=await sut.local.inspect()
  assert.equal(result.codex.ready,false)
  assert.equal(result.github.ready,true)
  assert.deepEqual(result.jira.candidates,[])
  assert.equal((await sut.local.verify('codex')).status,'unavailable')
  assert.ok(sut.calls.every(call=>call.command==='gh'))
  assert.doesNotMatch(JSON.stringify(result),/private resolver failure|fixture-secret/)
  assert.equal(readFileSync(sut.auth,'utf8'),before)
  assert.deepEqual(readdirSync(sut.local.directory),[])
})

test('explicit local selection isolates Codex configuration and switches back without deleting the local login',async t=>{
  const sut=makeSut(t),preview=await sut.local.inspect()
  await sut.local.select({service:'codex',mode:'local',digest:preview.digest})
  const session=sut.local.prepareCodex()
  assert.equal(lstatSync(join(session.env.CODEX_HOME,'auth.json')).isSymbolicLink(),true)
  assert.equal(readlinkSync(join(session.env.CODEX_HOME,'auth.json')),sut.auth)
  assert.deepEqual(readdirSync(session.env.CODEX_HOME),['auth.json'])
  assert.equal(session.env.JIRA_TOKEN,undefined);assert.equal(session.env.GH_TOKEN,undefined);assert.equal(session.env.CODEX_API_KEY,undefined)
  session.cleanup()
  await sut.local.select({service:'codex',mode:'isolated'})
  assert.equal(sut.local.prepareCodex().env.CODEX_HOME,join(sut.store.root,'codex'))
  assert.match(readFileSync(sut.auth,'utf8'),/fixture-secret/)
})

test('routing checks isolate selected Codex credentials and clean up success and failure',async t=>{
  const sut=makeSut(t)
  const preview=await sut.local.inspect()
  await sut.local.select({service:'codex',mode:'local',digest:preview.digest})
  const observed=[]
  let failure=false
  const check=()=>probeAvailableProviders({root:sut.store.root,local:sut.local,probe:async(provider,connection)=>{
    if(provider!=='codex')return {status:'blocked'}
    const home=connection.env.CODEX_HOME
    observed.push({fileAuth:connection.fileAuth,auth:readlinkSync(join(home,'auth.json')),files:readdirSync(home),key:connection.env.CODEX_API_KEY})
    if(failure)throw new Error('fixture-secret')
    return {status:'ready'}
  }})
  const ready=await check()
  assert.equal(ready.find(item=>item.provider==='codex').status,'ready')
  assert.deepEqual(observed[0],{fileAuth:true,auth:sut.auth,files:['auth.json'],key:undefined})
  assert.deepEqual(readdirSync(sut.local.directory),[])
  failure=true
  const failed=await check()
  assert.equal(failed.find(item=>item.provider==='codex').reason,'probe_failed')
  assert.equal(observed.length,2)
  assert.deepEqual(readdirSync(sut.local.directory),[])
  assert.doesNotMatch(JSON.stringify([ready,failed]),/fixture-secret|auth.json|CODEX_HOME/)
  writeFileSync(sut.auth,JSON.stringify({tokens:{access_token:'changed',account_id:'other'}}))
  assert.equal((await check()).find(item=>item.provider==='codex').status,'blocked')
  assert.equal(observed.length,2)
  assert.deepEqual(readdirSync(sut.local.directory),[])
})

test('selection rejects stale previews, changed identities and active work',async t=>{
  const sut=makeSut(t),preview=await sut.local.inspect()
  await assert.rejects(()=>sut.local.select({service:'github',mode:'local',digest:'old'}),/expirou/)
  sut.setAccount('another-user')
  await assert.rejects(()=>sut.local.select({service:'github',mode:'local',digest:preview.digest}),/mudou/)
  sut.setAccount('fixture-user');sut.setBusy(true)
  await assert.rejects(()=>sut.local.select({service:'github',mode:'local',digest:preview.digest}),/operações ativas/)
  sut.setBusy(false);await sut.local.select({service:'github',mode:'local',digest:preview.digest})
  assert.equal(sut.local.githubEnvironment().GH_CONFIG_DIR,join(sut.home,'.config','gh'))
  assert.equal(sut.local.githubEnvironment().GH_TOKEN,'gh-secret')
  assert.equal(sut.local.githubEnvironment().JIRA_TOKEN,undefined)
  writeFileSync(join(sut.home,'.config','gh','hosts.yml'),'changed-account')
  assert.throws(()=>sut.local.githubEnvironment(),/sessão local do gh mudou/)
  await sut.local.select({service:'github',mode:'isolated'})
  assert.equal(sut.local.githubEnvironment().GH_TOKEN,undefined)
})

test('missing file/keyring-only and CLI failures remain unavailable with no sensitive diagnostics',async t=>{
  const sut=makeSut(t);rmSync(sut.auth);sut.setFail(true)
  const result=await sut.local.inspect()
  assert.equal(result.codex.ready,false);assert.equal(result.github.ready,false)
  assert.deepEqual(result.jira.candidates,[])
  assert.doesNotMatch(JSON.stringify(result),/fixture-secret|jira-secret/)
})

test('Jira detection distinguishes OAuth from reusable environment references and rejects credential URLs',async t=>{
  const sut=makeSut(t)
  sut.setServers([{transport:{url:'https://mcp.atlassian.com/v2/mcp'}},{transport:{url:'https://mcp.atlassian.com/v2/mcp?token=secret'}},{transport:{url:'https://user:secret@mcp.atlassian.com/v2/mcp'}}])
  const result=await sut.local.inspect();assert.equal(result.jira.candidates.length,1);assert.equal(result.jira.candidates[0].reusable,false)
  const selected=await sut.local.jiraSelection({digest:result.digest,candidateId:result.jira.candidates[0].id})
  assert.equal(selected.tokenEnv,null)
  sut.setServers([])
  await assert.rejects(()=>sut.local.jiraSelection({digest:result.digest,candidateId:selected.id}),/mudou/)
})

test('consent requires a stable selected account and never substitutes the access token',async t=>{
  const {local,auth}=makeSut(t)
  assert.equal(local.consentIdentity(),null)
  const select=async()=>{
    const preview=await local.inspectCodex()
    await local.select({service:'codex',mode:'local',digest:preview.digest})
  }
  await select()
  const identity=local.consentIdentity()
  assert.match(identity,/^[a-f0-9]{64}$/)
  writeFileSync(auth,JSON.stringify({tokens:{access_token:'refreshed',account_id:'account-one'}}))
  assert.equal(local.consentIdentity(),identity)
  writeFileSync(auth,JSON.stringify({tokens:{access_token:'refreshed',account_id:'account-two'}}))
  assert.equal(local.consentIdentity(),null)
  writeFileSync(auth,JSON.stringify({tokens:{access_token:'refreshed'}}))
  await select()
  assert.equal(local.consentIdentity(),null)
})

for(const variant of ['terminal','notice','partial','generic','timeout'])test('Codex capacity proof requires a clean terminal event: '+variant,async t=>{
  const sut=makeSut(t)
  const preview=await sut.local.inspectCodex()
  await sut.local.select({service:'codex',mode:'local',digest:preview.digest})
  const message='Selected model is at capacity'
  const model=new Model(sut.store.root,sut.local,()=>({startThread:()=>({runStreamed:async()=>({events:(async function*(){
    yield {type:'thread.started',thread_id:'synthetic'}
    if(variant==='notice')yield {type:'item.completed',item:{type:'error',message}}
    if(variant==='partial')yield {type:'item.started',item:{type:'reasoning'}}
    if(variant==='generic')throw new Error(message)
    yield {type:'turn.failed',error:{message:variant==='timeout'?'Request timeout':message}}
  })()})})}))
  let proof,dispatches=0
  await assert.rejects(model.run({project:{model:'gpt-5'},cwd:'/fixture',prompt:'Synthetic',
    localAttempt:{beforeSend:()=>dispatches++,capacity:error=>{proof=error}}}),error=>{
    assert.equal(proof===error,variant==='terminal')
    return true
  })
  assert.equal(dispatches,1)
})

test('local Codex execution retains read-only controls and removes its temporary auth session on success or failure',async t=>{
  const sut=makeSut(t),preview=await sut.local.inspect();await sut.local.select({service:'codex',mode:'local',digest:preview.digest})
  let failure=false
  const tiers=[],threads=[]
  const model=new Model(sut.store.root,sut.local,options=>{
    assert.equal(options.config.cli_auth_credentials_store,'file');assert.equal(options.config.project_doc_max_bytes,0)
    assert.equal(options.config.features.memories,false)
    for(const flag of ['shell_tool','unified_exec','apps','plugins','browser_use','computer_use','multi_agent_v2'])assert.equal(options.config.features[flag],false)
    assert.equal(options.env.HOME,options.env.CODEX_HOME)
    assert.notEqual(options.env.HOME,sut.home)
    assert.equal(options.env.GIT_CONFIG_GLOBAL,'/dev/null')
    for(const key of ['SSH_AUTH_SOCK','GH_TOKEN','GITHUB_TOKEN','JIRA_TOKEN','OPENAI_API_KEY'])assert.equal(options.env[key],undefined)
    tiers.push(options.config.service_tier)
    assert.deepEqual(readdirSync(options.env.CODEX_HOME),['auth.json'])
    return {startThread(settings){
      threads.push(settings)
      assert.equal(settings.sandboxMode,'read-only');assert.equal(settings.approvalPolicy,'never');assert.equal(settings.networkAccessEnabled,false)
      assert.equal(settings.workingDirectory,join(sut.store.root,'executor'))
      return {id:'fixture',async runStreamed(){return {events:(async function*(){if(failure)throw new Error('fixture execution failure');yield {type:'item.completed',item:{type:'agent_message',text:'{"summary":"Done"}'}}})()}}}
    }}
  })
  const run=project=>model.run({project,cwd:'/fixture',prompt:'Read only'})
  await run({})
  await run({serviceTier:'default',model:'fixture-selected',reasoning:'high'})
  assert.equal(Object.hasOwn(threads[0],'model'),false)
  assert.equal(Object.hasOwn(threads[0],'modelReasoningEffort'),false)
  assert.equal(threads[1].model,'fixture-selected')
  assert.equal(threads[1].modelReasoningEffort,'high')
  const activityModel=activityModelSettings({serviceTier:'fast'})
  await run(stagePolicy({activityModel},'backlog-triage').project)
  assert.equal(Object.hasOwn(threads[2],'model'),false)
  assert.equal(threads[2].modelReasoningEffort,'medium')
  await run({reasoning:'default'})
  assert.equal(Object.hasOwn(threads[3],'modelReasoningEffort'),false)
  const extended=['max','ultra','persistent']
  for(const reasoning of extended){
    const selected=stagePolicy({activityModel:activityModelSettings({reasoning})},'execute')
    await run(selected.project)
    assert.equal(threads.at(-1).modelReasoningEffort,reasoning)
    assert.equal(Object.hasOwn(threads.at(-1),'model'),false)
  }
  await run({reasoning:'none'})
  assert.equal(Object.hasOwn(threads.at(-1),'modelReasoningEffort'),false)
  assert.deepEqual(readdirSync(sut.local.directory),[])
  failure=true
  await assert.rejects(()=>run(stagePolicy({activityModel},'review','red').project),/execution failure/)
  await assert.rejects(()=>run({serviceTier:'priority'}),/Invalid service tier/)
  assert.deepEqual(tiers,['default','default','fast','default',...extended.map(()=>'default'),'default','fast'])
  assert.deepEqual(readdirSync(sut.local.directory),[])
  assert.match(readFileSync(sut.auth,'utf8'),/fixture-secret/)
})

test('selected connection checks distinguish authentication from remote access and clear failed health',async t=>{
  const sut=makeSut(t)
  assert.equal(sut.local.connectionStatus().codex.status,'login_required')
  mkdirSync(join(sut.store.root,'codex'))
  writeFileSync(join(sut.store.root,'codex','auth.json'),JSON.stringify({tokens:{access_token:'synthetic'}}))
  assert.equal(sut.local.connectionStatus().codex.status,'credentials_present_not_verified')
  assert.equal((await sut.local.verify('codex')).status,'authenticated')
  assert.equal(sut.calls.at(-1).command,process.execPath)
  assert.deepEqual(sut.calls.at(-1).args,['/fixture/sdk/node_modules/@openai/codex/bin/codex.js','login','status'])
  assert.equal(sut.calls.at(-1).options.env.CODEX_HOME,join(sut.store.root,'codex'))
  assert.equal((await sut.local.verify('github')).status,'connected')
  assert.equal(sut.calls.at(-1).options.env.GH_CONFIG_DIR,join(sut.store.root,'github'))
  sut.setFail(true)
  const failed=await sut.local.verify('github')
  assert.equal(failed.status,'unavailable')
  assert.ok(!JSON.stringify(failed).includes('secret'))
  await sut.local.select({service:'github',mode:'isolated'})
  assert.equal(sut.local.connectionStatus().github.status,'login_required')
})

test('mixed workspace transport binds seven anchored edits and one new file to their own paths',async t=>{
  const sut=makeSut(t)
  const existing=Array.from({length:7},(_,index)=>'existing-'+index+'.ts')
  const paths=['dto.ts',...existing]
  const schema=workspaceProposalSchema(paths,[],existing)
  const changes=Object.fromEntries(existing.map(path=>[path,{baseSha256:'x',edits:[{search:'before',replacement:'after',startLine:null}]}]))
  changes['dto.ts']={content:'new DTO'}
  const model=new Model(sut.store.root,sut.local,()=>({startThread:()=>({id:'fixture',async runStreamed(input,options){
    const slots=options.outputSchema.properties.proposals.items.properties.changes
    assert.deepEqual(slots.required,paths)
    for(const path of existing) assert.ok(!slots.properties[path].anyOf.some(op=>op.properties?.content))
    const response={proposals:[{changes}]}
    return {events:[{type:'item.completed',item:{type:'agent_message',text:JSON.stringify(response)}}]}
  }})}))
  const {result}=await model.run({project:{},cwd:'/fixture',prompt:'Prepare the mixed proposal',schema})
  const delivered=result.proposals[0].changes
  assert.deepEqual(delivered.map(c=>c.path).sort(),paths.sort())
  assert.equal(delivered.filter(c=>c.edits).length,7)
  assert.deepEqual(delivered.find(c=>c.content),{path:'dto.ts',content:'new DTO'})
})

test('a Codex-only preview never probes or authorizes another connection',async t=>{
  const {local,calls}=makeSut(t)
  const preview=await local.inspectCodex()
  assert.equal(preview.ready,true)
  assert.equal(calls.length,1)
  assert.ok(calls[0].args.includes('login'))
  assert.deepEqual(Object.keys(preview).sort(),['account','digest','ready'])
  await assert.rejects(local.select({service:'github',mode:'local',digest:preview.digest}),/selected service/)
  assert.equal(calls.length,1)
  const result=await local.select({service:'codex',mode:'local',digest:preview.digest})
  assert.equal(result.codex.mode,'local')
  assert.equal(result.github.mode,'isolated')
})

test('Codex receives a filtered inline review diff even if the MCP client denies reads',async t=>{
  const {makeSut:makeCheckout}=await import('./parity-fixture.mjs')
  const {repository}=makeCheckout(t)
  const {git}=await import('../src/files.mjs')
  const baseSha=git(repository,['rev-parse','HEAD'])
  writeFileSync(join(repository,'file.txt'),'inline fixture change')
  writeFileSync(join(repository,'.env'),'UNRELATED=private-value')
  const sut=makeSut(t)
  const {digest}=await sut.local.inspect()
  await sut.local.select({service:'codex',mode:'local',digest})
  const events=[]
  const model=new Model(sut.store.root,sut.local,options=>{
    assert.equal(options.config.mcp_servers.factory_read.required,true)
    const session=JSON.parse(readFileSync(options.config.mcp_servers.factory_read.args.at(-1),'utf8'))
    assert.equal(session.workflowRead,undefined)
    return {startThread(settings){
      assert.equal(settings.approvalPolicy,'never')
      return {id:'fixture',async runStreamed(input){
        assert.match(input,/inline fixture change/)
        assert.doesNotMatch(input,/private-value/)
        return {events:(async function*(){
          yield {type:'item.completed',item:{type:'mcp_tool_call',status:'failed',error:{message:'MCP tool call requires approval, private-value'}}}
          yield {type:'item.completed',item:{type:'agent_message',text:'{"summary":"Fixture"}'}}
        })()}
      }}
    }}
  })
  await model.run({project:{instructionPaths:['AGENTS.md']},cwd:repository,prompt:'Review',
    evidence:{baseSha,paths:['file.txt','.env'],reviewOnly:true,workflowRead:{path:'.github/workflows/validate.yml'}},onEvent:event=>events.push(event)})
  assert.equal(events.find(event=>event.type==='activity').reason,'read_approval_required')
  assert.doesNotMatch(JSON.stringify(events),/private-value/)
})

for(const outcome of ['completes','fails'])test('Codex forwards the trusted review grant to a functional read-only MCP session when the turn '+outcome,async t=>{
  const {makeSut:makeCheckout}=await import('./parity-fixture.mjs')
  const {repository}=makeCheckout(t)
  const {digest,git,workspaceDigest}=await import('../src/files.mjs')
  const {createReadOnlyTools}=await import('../src/factory-read-mcp.mjs')
  const path='.github/workflows/validate.yml',content='name: Applied fixture\n'
  mkdirSync(join(repository,'.github/workflows'),{recursive:true})
  writeFileSync(join(repository,path),content)
  const workflowRead={path,stage:'review',sha256:digest(content),baseline:workspaceDigest(repository),planDigest:digest('fixture plan')}
  const sut=makeSut(t)
  const preview=await sut.local.inspect()
  await sut.local.select({service:'codex',mode:'local',digest:preview.digest})
  let received=false,auditPath
  const events=[]
  const model=new Model(sut.store.root,sut.local,options=>{
    const entry=options.config.mcp_servers.factory_read
    const session=JSON.parse(readFileSync(entry.args.at(-1),'utf8'))
    assert.deepEqual(session.workflowRead,workflowRead)
    const reader=createReadOnlyTools(session)
    assert.match(reader.call('read_file',{path}).content,/Applied fixture/)
    assert.throws(()=>reader.call('read_file',{path,ref:'base'}))
    const batch=reader.call('read_batch',{files:[{path},{path,ref:'base'}]})
    assert.deepEqual(batch.results.map(item=>item.status),['ok','error'])
    auditPath=session.auditPath
    received=true
    return {startThread(){return {id:'fixture',async runStreamed(input){assert.match(input,/Prefer one read_batch call/);return {events:(async function*(){
      if(outcome==='fails')yield {type:'turn.failed',error:{message:'Fixture failure'}}
      yield {type:'item.completed',item:{type:'agent_message',text:'{"summary":"Fixture"}'}}
    })()}}}}}
  })
  const run=()=>model.run({project:{instructionPaths:['AGENTS.md']},cwd:repository,prompt:'Review',workflowRead,onEvent:event=>events.push(event),
    evidence:{baseSha:git(repository,['rev-parse','HEAD']),paths:[path],workflowRead:{...workflowRead,sha256:digest('untrusted')}}})
  if(outcome==='fails')await assert.rejects(run(),/Fixture failure/)
  else await run()
  assert.equal(received,true)
  assert.deepEqual(events.filter(event=>event.type==='read_activity'),
    [{type:'read_activity',calls:3,batchCalls:1,batchItems:2,rejectedItems:1}])
  assert.equal(lstatSync(auditPath,{throwIfNoEntry:false}),undefined)
})

test('native model subprocesses cannot use Git transport or inherited publication settings',async t=>{
  const {executorEnvironment}=await import('../src/executor-environment.mjs')
  const {execFileSync}=await import('node:child_process')
  const {root}=makeSut(t)
  for(const codex of [false,true]){
    const env=executorEnvironment({PATH:'/usr/bin:/bin',SSH_AUTH_SOCK:'private',GH_TOKEN:'private',GITHUB_TOKEN:'private',
      GIT_CONFIG_GLOBAL:'private',GIT_SSH_COMMAND:'private',GH_CONFIG_DIR:'private',ANTHROPIC_API_KEY:'private'},root,{codex})
    assert.doesNotMatch(JSON.stringify(env),/private/)
    assert.equal(env.GH_CONFIG_DIR,'/dev/null')
    assert.throws(()=>execFileSync('git',['ls-remote','file://'+root],{env,stdio:'pipe'}),/transport .*not allowed/)
  }
})
