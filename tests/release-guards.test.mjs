import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,lstatSync,existsSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {syncBuiltinESMExports} from 'node:module'
import child from 'node:child_process'
import {LocalIntegrations} from '../src/local-integrations.mjs'
import {verifyCommitTree} from '../factory/independent-checks.mjs'
import {PullRequests} from '../src/pull-requests.mjs'
import {restoreMoves} from '../src/worktree-cleanup.mjs'
import {operatorActions} from '../factory/operator-actions.mjs'
import {Closed} from '../factory/local-dialog.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'
import {digest} from '../src/files.mjs'
import {GitDelivery} from '../src/git-delivery.mjs'
import {hookEvidence} from '../src/git-hooks.mjs'

function makeSut(t){
  const root=mkdtempSync(join(tmpdir(),'factory-guards-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const map=new Map()
  const store={root,get:(type,id)=>structuredClone(map.get(type+id)),
    put:(type,row)=>{map.set(type+row.id,structuredClone(row));return row}}
  return {root,store}
}
function mockGit(t,read){
  const mock=t.mock.method(child,'execFileSync',(file,args)=>{
    assert.equal(file,'git')
    assert.ok(['rev-parse','--no-replace-objects'].includes(args[2]))
    return read(args)
  })
  syncBuiltinESMExports()
  t.after(()=>{mock.mock.restore();syncBuiltinESMExports()})
}

test('only verified Git blobs, modes, names and exact parent are accepted',t=>{
  const {root}=makeSut(t)
  const head='a'.repeat(40),parent='b'.repeat(40),blob='c'.repeat(40)
  const preview={revision:parent,gitContent:digest([['file','100644',blob]])}
  let tree='100644 blob '+blob+'\tfile\0'
  mockGit(t,args=>args.includes('rev-list')?head+' '+parent:tree)
  verifyCommitTree(root,head,preview)
  assert.throws(()=>verifyCommitTree(root,head,{...preview,revision:head}),/ancestry/)
  for(const entry of [tree.replace(blob,head),tree.replace('644','755'),tree.replace('file','other'),tree+tree,'']){
    tree=entry
    assert.throws(()=>verifyCommitTree(root,head,preview),/verified content/)
  }
})

test('publisher preflight checks GitHub CLI features, immutable IDs and permission',async t=>{
  const {root,store}=makeSut(t)
  store.put('settings',{id:'local-integrations',github:{mode:'isolated'}})
  let push=true,help='isDraft isCrossRepository headRefOid baseRefName headRefName --draft'
  const local=new LocalIntegrations(store,{environment:{HOME:root},run:async(bin,args)=>{
    assert.equal(bin,'/usr/bin/gh')
    return {stdout:args.includes('--help')?help:JSON.stringify(args.includes('user')?
      {login:'fixture',id:1}:{id:2,full_name:'example/test',permissions:{push}})}
  }})
  assert.deepEqual(await local.publisher('example/test'),{account:'fixture',userId:1,repositoryId:2,mode:'isolated'})
  await assert.rejects(local.publisher('example/other'),/permission/)
  push=false
  await assert.rejects(local.publisher('example/test'),/permission/)
  help=''
  await assert.rejects(local.publisher('example/test'),/CLI/)
})

test('unconfirmed PR receipt reconciles only by read and rejects stale content',t=>{
  const {store}=makeSut(t)
  const original={id:'receipt',taskId:'task',repository:'example/test',headSha:'h',headBranch:'feature',base:'main',
    title:'Title',body:'Body',status:'pending',at:'fixture'}
  const url='https://github.com/example/test/pull/7'
  const hash=digest(original)
  const record={...original,status:'created_unverified',digest:hash,url,approval:{digest:hash}}
  store.put('pull-requests',record)
  let isDraft=false
  const prs=new PullRequests(store,{},args=>{
    assert.deepEqual(args.slice(0,5),['pr','view','7','--repo','example/test'])
    return JSON.stringify({isDraft,url,state:'OPEN',isCrossRepository:false,baseRefName:'main',
      headRefName:'feature',headRefOid:'h',title:'Title',body:'Body'})
  })
  assert.throws(()=>prs.reconcile(record),/Reconcile/)
  store.put('pull-requests',{...record,body:'changed'})
  assert.throws(()=>prs.reconcile(record),/intact/)
  store.put('pull-requests',record)
  isDraft=true
  assert.equal(prs.reconcile(record).status,'published')
  assert.throws(()=>prs.reconcile(record),/intact/)
})

test('MCP revocation while waiting for a local decision prevents application',async()=>{
  let allowed=true
  const calls=[]
  await assert.rejects(dispatch({scope:()=>allowed?['fixture']:[],ui:{tr:s=>s,confirm:async()=>{allowed=false;return true}},
    command:async name=>{calls.push(name);return {digest:'approved',events:[]}}},
  'factory_hooks',{projectId:'fixture',operation:'enable'}),/Unauthorized/)
  assert.deepEqual(calls,['project.hooks-preview'])
})

function makeJiraOperatorSut(en,commands,{choose=()=>'existing',confirm=()=>true}={}){
  const calls=[],messages=[],opened=[],shown=[]
  const actions=operatorActions(async(name,input)=>{
    calls.push({name,input})
    assert.ok(Object.hasOwn(commands,name),'Unexpected command: '+name)
    return commands[name](input)
  },{tr:(pt,english)=>en?english:pt,choose,confirm,
    info:value=>messages.push(value),open:url=>opened.push(url),show:value=>shown.push(value)})
  return {actions,calls,messages,opened,shown}
}

for(const en of [false,true]){
  for(const busy of [true,false])test('desktop Jira checks initial rejection without starting another login '+en+' busy='+busy,async()=>{
    const {actions,calls,messages,opened}=makeJiraOperatorSut(en,{
      'factory.jira-accounts':()=>[{id:'existing',name:'Fixture'}],
      'connector.connect':()=>{throw Error('private connection detail')},
      'connector.jira.progress':()=>{
        if(!busy)throw Error('private progress detail')
        return {status:'connecting'}
      }
    })
    await actions.connections('jira')
    assert.deepEqual(calls,[
      {name:'factory.jira-accounts',input:undefined},
      {name:'connector.connect',input:{id:'existing'}},
      {name:'connector.jira.progress',input:{id:'existing'}}
    ])
    assert.deepEqual(opened,[])
    assert.equal(messages.length,1)
    assert.match(messages[0],busy
      ?(en?/Verification in progress\. Wait/:/Verificação em andamento\. Aguarde/)
      :(en?/Could not verify Jira/:/Não foi possível verificar o Jira/))
    assert.doesNotMatch(messages[0],/private connection detail|private progress detail/)
  })

  for(const reason of ['connection_missing','authentication_required','access_or_resource_unavailable']){
    test('desktop Jira import explains '+reason+' without login or task creation '+en,async()=>{
      const url='https://fixture.atlassian.net/browse/DEMO-1'
      const {actions,calls,messages,opened}=makeJiraOperatorSut(en,{
        'project.operator-catalog':()=>({missing:[]}),
        'source.import':()=>({items:[],errors:[{reason,message:'private provider detail'}]})
      })
      const result=await actions.create('fixture','issue',{url,goal:'Review fixture',selection:{}})
      assert.deepEqual(result,{started:false,status:'import_failed',service:'jira',reason,
        nextAction:reason==='access_or_resource_unavailable'?'check_url_and_access':'configure_connection'})
      assert.deepEqual(calls.map(call=>call.name),['project.operator-catalog','source.import'])
      assert.deepEqual(opened,[])
      assert.equal(messages.length,1)
      const expected={
        connection_missing:en?/Check the site.*select or configure a connection/:/Confira o site.*selecione ou configure uma conexão/,
        authentication_required:en?/resume Jira authorization/:/retome a autorização Jira/,
        access_or_resource_unavailable:en?/permission to read the issue/:/permissão para ler a tarefa/
      }
      assert.match(messages[0],expected[reason])
      if(reason==='connection_missing')assert.doesNotMatch(messages[0],/authorization|autorização/i)
      assert.doesNotMatch(messages[0],/private provider detail/)
    })
  }
}

for(const en of [false,true]){
  const authorizationUrl='https://auth.atlassian.com/authorize?state=fixture-existing'
  const initialCalls=[
    {name:'factory.jira-accounts',input:undefined},
    {name:'connector.connect',input:{id:'existing'}}
  ]
  function makeReusedChallenge(progress,cancel=false){
    const choices=['jira','existing'],confirmations=[]
    const sut=makeJiraOperatorSut(en,{
      'factory.jira-accounts':()=>[{id:'existing',name:'Fixture'}],
      'connector.connect':()=>({status:'authorization_required',reused:true,authorizationUrl}),
      'connector.jira.progress':()=>({...progress,detail:'private provider response'})
    },{choose:()=>choices.shift(),confirm(label,packet){
      confirmations.push({label,packet})
      if(cancel && confirmations.length===2)throw new Closed()
      return true
    }})
    return {...sut,confirmations}
  }
  function checkConfirmations(confirmations){
    assert.equal(confirmations.length,2)
    assert.deepEqual(confirmations[0].packet,{choice:'existing'})
    assert.match(confirmations[1].label,en?/Reopen the existing browser authorization/:/Reabrir a autorização existente no navegador/)
    assert.deepEqual(confirmations[1].packet,{})
    assert.doesNotMatch(JSON.stringify(confirmations),/https:|fixture-existing/)
  }
  for(const [progress,pt,english] of [
    [{status:'cancelled',reason:'access_denied'},/Acesso recusado.*consentimento/,/Access denied.*consent/],
    [{status:'expired'},/Autorização expirada.*nova autorização/,/Authorization expired.*new authorization/],
    [{status:'cancelled',reason:'authorization_failed'},/Falha na autorização.*retome esta conexão/,/Authorization failed.*resume this connection/]
  ])test('Jira resumes one challenge and explains '+(progress.reason||progress.status)+' safely '+en,async()=>{
    const {actions,calls,messages,opened,confirmations}=makeReusedChallenge(progress)
    await actions.settings('fixture','connections')
    checkConfirmations(confirmations)
    assert.deepEqual(calls,[...initialCalls,{name:'connector.jira.progress',input:{id:'existing'}}])
    assert.deepEqual(opened,[authorizationUrl])
    assert.equal(messages.length,2)
    assert.match(messages[0],en?/existing tab/:/aba existente/)
    assert.match(messages.at(-1),en?english:pt)
    assert.doesNotMatch(messages.join(' '),/https:|fixture-existing|access_denied|authorization_failed|private provider response/)
  })
  test('cancelling Jira challenge reopening stops before browser access and polling '+en,async()=>{
    const {actions,calls,messages,opened,confirmations}=makeReusedChallenge({status:'expired'},true)
    await assert.rejects(actions.settings('fixture','connections'),Closed)
    checkConfirmations(confirmations)
    assert.deepEqual(calls,initialCalls)
    assert.deepEqual(opened,[])
    assert.deepEqual(messages,[])
  })
}

test('Jira setup shows the site and search capability and keeps authorization local',async()=>{
  const choices=['jira','new','site'],site={id:'site',url:'https://example.atlassian.net'}
  const authorizationUrl='https://auth.atlassian.com/authorize',confirmations=[]
  let count=0
  const {actions,calls,messages,opened,shown}=makeJiraOperatorSut(false,{
    'factory.jira-accounts':()=>[],
    'connector.save':()=>({id:'link'}),
    'connector.connect':()=>++count===1?{status:'authorization_required',authorizationUrl}:
      {jira:{supported:true,sites:[site]},tools:[{name:'searchJiraIssuesUsingJql'}]},
    'connector.jira.progress':()=>({status:'authorized'}),
    'connector.jira.configure':()=>({jiraSite:site,readTools:['searchJiraIssuesUsingJql']})
  },{choose:()=>choices.shift(),confirm(label,packet){
    confirmations.push({packet,callCount:calls.length})
    return true
  }})
  await actions.settings('fixture','connections')
  assert.deepEqual(calls,[
    {name:'factory.jira-accounts',input:undefined},
    {name:'connector.save',input:{kind:'jira',name:'Jira Cloud'}},
    {name:'connector.connect',input:{id:'link'}},
    {name:'connector.jira.progress',input:{id:'link'}},
    {name:'connector.connect',input:{id:'link'}},
    {name:'connector.jira.configure',input:{id:'link',siteId:'site',siteUrl:site.url,search:true}}
  ])
  assert.deepEqual(confirmations,[
    {packet:{choice:'new'},callCount:1},
    {packet:{site,search:true},callCount:5}
  ])
  assert.deepEqual(opened,[authorizationUrl])
  assert.deepEqual(shown,[{site:site.url,search:true}])
  assert.equal(messages.length,1)
  assert.match(messages[0],/aba existente/)
  assert.doesNotMatch(JSON.stringify({confirmations,messages,shown}),/auth\.atlassian\.com/)
})

test('interrupted dependency moves refuse stale approval, collisions and active work',t=>{
  const {root,store}=makeSut(t)
  const path=join(root,'checkout'),admin=join(root,'admin'),folder=join(root,'worktree-recovery-job')
  const saved=join(folder,'files/node_modules'),live=join(path,'node_modules')
  for(const dir of [path,admin,saved])mkdirSync(dir,{recursive:true})
  writeFileSync(join(path,'.git'),'fixture')
  writeFileSync(join(admin,'gitdir'),join(path,'.git'))
  writeFileSync(join(saved,'sample'),'preserved')
  const identity=p=>{const s=lstatSync(p,{bigint:true});return [s.dev,s.ino,s.birthtimeNs].map(String)}
  const checkout=[identity(path),identity(admin),identity(join(path,'.git')),admin,digest('fixture')]
  const item={path,identity:checkout,files:[{kind:'directory',path:'node_modules',tree:{identity:identity(saved)}}]}
  const manifest={projectId:'demo',item}
  writeFileSync(join(folder,'manifest.json'),JSON.stringify(manifest))
  store.put('worktree-removals',{id:'job',projectId:'demo',pending:{path,identity:checkout},manifestDigest:digest(manifest)})
  store.put('projects',{id:'demo',repository:root})
  store.list=()=>[]
  mockGit(t,()=>admin)
  const request={projectId:'demo',recoveryId:'job'}
  const restore=(args,apply=true,busy=false)=>restoreMoves(store,args,apply,()=>()=>{},()=>busy)
  const packet={...restore(request,false),confirm:true}
  assert.throws(()=>restore({...packet,digest:'stale'}),/Confirm/)
  assert.throws(()=>restore(packet,true,true),/busy/)
  mkdirSync(live)
  assert.throws(()=>restore(packet),/overwrite/)
  rmSync(live,{recursive:true})
  assert.ok(restore(packet).restored)
  assert.equal(existsSync(saved),false)
  assert.equal(readFileSync(join(live,'sample'),'utf8'),'preserved')
  assert.throws(()=>restore(packet),/pending/)
})

test('verification reads the exact bytes and mode and still blocks protected inputs',async t=>{
  const {root}=makeSut(t)
  const {snapshotFiles}=await import('../factory/independent-checks.mjs')
  writeFileSync(join(root,'file'),'hello\n',{mode:0o600})
  const result=snapshotFiles(root,['file'],'sha1')
  assert.equal(result.gitContent,digest([['file','100644','ce013625030ba8dba906f756967f9e9ca394464a']]))
  assert.throws(()=>snapshotFiles(root,['.env'],'sha1'),/protected/)
  writeFileSync(join(root,'file'),['-----BEGIN','PRIVATE','KEY-----'].join(' '))
  assert.throws(()=>snapshotFiles(root,['file'],'sha1'),/Unsafe/)
})

test('approved destination refuses changed origin, URL, base or an existing branch without a write',async()=>{
  const {verifyRemoteTarget}=await import('../src/git-delivery.mjs')
  const task={project:{repository:'fixture'},cwd:'copy'}
  const remote='https://github.com/fixture/demo.git',branch='feature/demo'
  const value={remote,branch,verified:{remote,origin:remote,branch,base:'main',baseSha:'first'}}
  const base='first\trefs/heads/main'
  const check=responses=>verifyRemoteTarget(task,value,[],{},(_,args)=>{
    assert.ok(args.includes('get-url') || args.includes('ls-remote'))
    return responses.shift()
  })
  check([remote,remote,remote,base])
  for(let i=0;i<4;i++){
    const responses=[remote,remote,remote,base]
    responses[i]='changed'
    assert.throws(()=>check(responses))
  }
  assert.throws(()=>check([remote,remote,remote,base+'\nother\trefs/heads/'+branch]))
  assert.throws(()=>verifyRemoteTarget(task,{...value,branch:'other'},[],{},()=>assert.fail()),/Unapproved/)
})

test('GitHub selection requires local confirmation and the displayed account digest',async()=>{
  for(const approve of [false,true]){
    const calls=[],choices=['github','local']
    const actions=operatorActions(async(name,input)=>{
      if(name==='local.inspect-github')return {account:'demo',ready:true,digest:'snapshot'}
      calls.push([name,input])
    },{tr:s=>s,choose:()=>choices.shift(),confirm:(_,packet)=>!packet.digest||approve})
    await actions.settings('demo','connections')
    assert.deepEqual(calls,approve?[['local.select',{digest:'snapshot',service:'github',mode:'local'}]]:[])
  }
})

test('the native provider window separates send, scoped consent, resume and cancellation',async t=>{
  makeSut(t)
  const {providerDialog}=await import('../factory/local-dialog.mjs')
  const {EventEmitter}=await import('node:events')
  const {PassThrough}=await import('node:stream')
  for(const locale of ['pt-BR','en'])for(const [mode,choice] of [
    ['ordinary','send'],['ordinary','cancel'],['offer','send'],['offer','allow'],
    ['offer','cancel'],['resume','resume'],['resume','revoke'],['resume','cancel'],
  ]){
    const en=locale==='en'
    const label=mode==='resume' ? (en?'Resume Quality':'Retomar Quality') : (en?'Send context once':'Enviar contexto uma vez')
    const extraLabel=mode==='offer' ? (en?'Send and allow one resume':'Enviar e autorizar uma retomada')
      : mode==='resume' ? (en?'Revoke':'Revogar') : null
    const signal=new AbortController()
    let launches=0,body=''
    const result=await providerDialog({mode,locale,minutes:30,preview:{startDigest:'displayed'}},signal.signal,(_,args)=>{
      launches++
      const child=new EventEmitter()
      child.stdin=new PassThrough();child.stdout=new PassThrough()
      child.stdin.on('data',chunk=>{body+=chunk})
      assert.ok(args.includes('--ok-label='+label))
      assert.ok(args.includes('--cancel-label='+(en?'Cancel':'Cancelar')))
      assert.deepEqual(args.filter(arg=>arg.startsWith('--extra-button=')),extraLabel?['--extra-button='+extraLabel]:[])
      queueMicrotask(()=>{
        if(['allow','revoke'].includes(choice))child.stdout.write(extraLabel+'\n')
        child.emit('close',['send','resume'].includes(choice)?0:1)
      })
      return child
    })
    assert.equal(result,choice)
    assert.equal(launches,1)
    assert.match(body,/displayed/)
    assert.match(body,en?/Sending includes the goal/:/O envio inclui objetivo/)
    if(mode==='offer'){
      assert.match(body,en?/one explicit Quality resume.*30 minutes/:/uma única retomada explícita de Quality.*30 minutos/)
      assert.match(body,en?/No automatic retry\. Revoke/:/Sem repetição automática\. Revogue/)
    }
    if(mode==='resume')assert.match(body,en?/Cancelling ends authorization/:/Cancelar encerra a autorização/)
    if(mode==='ordinary')assert.doesNotMatch(body,/Quality|Optional:|Opcional:/)
  }
})

test('local decisions close idle connections and never retry an ambiguous POST',async t=>{
  const {root}=makeSut(t)
  const previous=process.env.ENGINEER_FACTORY_DATA
  process.env.ENGINEER_FACTORY_DATA=root
  t.after(()=>{if(previous===undefined)delete process.env.ENGINEER_FACTORY_DATA;else process.env.ENGINEER_FACTORY_DATA=previous})
  const session={origin:'http://127.0.0.1:4338',token:'synthetic-local-session'}
  writeFileSync(join(root,'session.json'),JSON.stringify(session))
  const {command}=await import('../factory/local-dialog.mjs?synthetic-connection-test')
  let elapsed=0
  const requests=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,session.origin+'/api/command')
    assert.equal(options.method,'POST')
    assert.equal(options.redirect,'error')
    assert.equal(options.headers.Connection,'close')
    assert.equal(options.headers['X-Engineer-Token'],session.token)
    assert.ok(options.signal instanceof AbortSignal)
    const body=JSON.parse(options.body)
    requests.push({command:body.command,elapsed})
    if(body.command==='task.approve-plan')throw new Error('Response unavailable')
    return {ok:true,json:async()=>({status:'awaiting_plan_approval'})}
  })
  await command('task.inspect',{id:'fixture'})
  elapsed+=60000
  await assert.rejects(command('task.approve-plan',{id:'fixture',digest:'displayed',note:'Confirmed'}),/Response unavailable/)
  assert.deepEqual(requests,[{command:'task.inspect',elapsed:0},{command:'task.approve-plan',elapsed:60000}])
  writeFileSync(join(root,'session.json'),JSON.stringify({...session,origin:'https://example.invalid'}))
  await assert.rejects(command('task.inspect'))
  assert.equal(requests.length,2)
})

test('a cancelled asynchronous confirmation cannot return a late approval',async()=>{
  const {confirmDialog}=await import('../factory/local-dialog.mjs')
  const {EventEmitter}=await import('node:events')
  const controller=new AbortController()
  const dialog=new EventEmitter()
  dialog.stdin=Object.assign(new EventEmitter(),{end(){}})
  const request=confirmDialog('Synthetic',{},controller.signal,()=>dialog)
  controller.abort()
  dialog.emit('close',0)
  await assert.rejects(request)
})

test('a fresh administrative MCP launcher verifies on loopback and respects revocation',async t=>{
  const {createServer}=await import('node:http')
  const {once}=await import('node:events')
  const {createClient,connectClient,revokeClient,probe}=await import('../factory/client-setup.mjs')
  const {default:applicationManifest}=await import('../package.json',{with:{type:'json'}})
  const {root}=makeSut(t)
  const requests=[]
  const server=createServer(async(req,res)=>{
    let body=''
    for await(const chunk of req)body+=chunk
    const {command}=JSON.parse(body)
    requests.push(command)
    res.end(JSON.stringify(command==='factory.projects'?[]:command==='factory.capabilities'?
      {version:applicationManifest.version,administrativeRevision:1,activityRouting:true}:{defaultProvider:'codex'}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  writeFileSync(join(root,'session.json'),JSON.stringify({origin:'http://127.0.0.1:'+server.address().port,token:'temporary-test-only',version:applicationManifest.version}))
  const name=createClient(root,'manual')
  const {launcher}=await connectClient(root,name,{})
  assert.deepEqual(requests,['factory.projects','factory.routing.current','factory.setup-status','factory.capabilities'])
  revokeClient(root,name,{})
  await assert.rejects(probe(launcher))
  assert.equal(requests.length,4)
})

test('upgrade readiness refuses a running policy and exposes no policy details',async t=>{
  const {root}=makeSut(t)
  const {factoryApplication}=await import('../factory/application.mjs')
  const app=factoryApplication({root,origin:'http://127.0.0.1:4328'})
  t.after(()=>app.close())
  assert.deepEqual(await app.command('factory.upgrade-status'),{idle:true})
  app.store.put('jira-policies',{id:'demo',enabled:true})
  assert.deepEqual(await app.command('factory.upgrade-status'),{idle:false})
  app.store.put('jira-policies',{id:'demo',enabled:false})
  assert.deepEqual(await app.command('factory.upgrade-status'),{idle:true})
})

const publicationChanges={
  approval:/Approve the exact/,target:/Approve the exact/,receipt:/Invalid publication evidence/,
  blob:/verified content/,origin:/destination changed/,base:/Remote base changed/
}
for(const [change,expected] of Object.entries(publicationChanges)){
  test('publication refuses changed '+change+' before transport',t=>{
    const {root:cwd,store}=makeSut(t)
    const head='a'.repeat(40),baseSha='b'.repeat(40),blob='c'.repeat(40)
    const remote='https://github.com/fixture/demo.git',branch='feature/demo'
    let writes=0
    const mock=t.mock.method(child,'execFileSync',(bin,args)=>{
      assert.equal(bin,'git')
      if(args.includes('push')){writes++;throw Error('No writes permitted')}
      if(args.includes('config'))return ''
      if(args.includes('rev-parse'))return args.includes('HEAD')?head:join(cwd,'hooks')
      if(args.includes('ls-files')||args.includes('diff'))return ''
      if(args.includes('rev-list'))return head+' '+baseSha
      if(args.includes('ls-tree'))return '100644 blob '+(change==='blob'?head:blob)+'\tsource\0'
      if(args.includes('remote'))return change==='origin'?remote+'-other':remote
      if(args.includes('ls-remote'))return args.includes('--get-url')?remote:(change==='base'?head:baseSha)+'\trefs/heads/main'
      throw Error('Unexpected operation')
    })
    syncBuiltinESMExports()
    t.after(()=>{mock.mock.restore();syncBuiltinESMExports()})
    store.put('tasks',{id:'t',cwd,project:{repository:cwd},branch})
    const report={id:'r',taskId:'t',preview:{revision:baseSha,gitContent:digest([['source','100644',blob]])},results:[{status:'passed'}]}
    const value={id:'p',taskId:'t',remote,branch,head,status:'pending',baseline:digest([head,'','',[]]),hooks:hookEvidence(cwd,'push'),
      verified:{remote,branch,origin:remote,reportId:'r',reportDigest:digest(report),base:'main',baseSha}}
    value.digest=digest(value)
    store.put('independent-reports',change==='receipt'?{...report,at:'changed'}:report)
    store.put('publications',change==='target'?{...value,branch:'other'}:value)
    const delivery=new GitDelivery(store,null,{active:new Set(),resourceLock:()=>()=>{}})
    assert.throws(()=>delivery.publish({id:'p',note:'fixture',digest:change==='approval'?'stale':value.digest}),expected)
    assert.equal(writes,0)
    assert.equal(store.get('publications','p').status,'pending')
  })
}
