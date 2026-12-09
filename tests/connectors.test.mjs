import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/store.mjs'
import { Connectors } from '../src/connectors.mjs'

function makeSut(t) {
  const root = mkdtempSync(join(tmpdir(), 'engineer-factory-connectors-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new Store(root)
  return { store, connectors: new Connectors(store, 'http://127.0.0.1:4328') }
}

test('provider write tools cannot be selected for connector reads', async t => {
  const sut = makeSut(t)
  assert.throws(() => sut.connectors.save({ kind: 'jira', readTools: ['createJiraIssue'] }), /read tools/)
  const connector = sut.connectors.save({ kind: 'jira', readTools: ['getJiraIssue'] })
  await assert.rejects(() => sut.connectors.read(connector.id, { tool: 'createJiraIssue', arguments: {} }), /configured read tool/)
})

test('OAuth secrets remain separate from connector metadata', async t => {
  const sut = makeSut(t)
  const connector = sut.connectors.save({ kind: 'linear' })
  const provider = sut.connectors.provider(connector)
  provider.saveTokens({ access_token: 'fixture-secret', token_type: 'Bearer' })
  provider.saveCodeVerifier('fixture-verifier')
  const state = provider.state()
  assert.equal(JSON.stringify(sut.store.list('connectors')).includes('fixture-secret'), false)
  assert.equal(sut.store.get('credentials', connector.id).state, state)
  await assert.rejects(() => sut.connectors.callback(connector.id, 'wrong-state', 'code'), /invalid or expired/)
})

test('links cannot silently select a provider write operation', async t => {
  const sut = makeSut(t)
  const connector = sut.connectors.save({ kind: 'linear', readTools: ['get_issue'] })
  await assert.rejects(() => sut.connectors.resolve(connector.id, 'https://linear.app/team/issue/ABC-1/example'), /Configure the connector task tool/)
})

function makeJiraSut(t) {
  const sut = makeSut(t), calls = []
  const tools = [
    {name:'getAccessibleAtlassianResources',inputSchema:{type:'object',properties:{}}},
    {name:'getJiraIssue',inputSchema:{type:'object',properties:{cloudId:{type:'string'},issueIdOrKey:{type:'string'}},required:['cloudId','issueIdOrKey']}},
    {name:'createJiraIssue',inputSchema:{type:'object'}},
  ]
  let sites = [{id:'site-1',name:'Fixture Jira',url:'https://fixture.atlassian.net'}]
  sut.connectors.use = async (key,operation) => operation({
    async listTools(){return {tools}},
    async callTool(input){calls.push(input);return {content:[{type:'text',text:JSON.stringify(input.name==='getAccessibleAtlassianResources'?sites:{key:'TEST-42',fields:{summary:'Fixture issue',description:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Bounded task'}]}]}}})}]}}
  },sut.store.get('connectors',key))
  const connector=sut.connectors.save({kind:'jira'})
  return {...sut,connector,tools,calls,setSites(value){sites=value}}
}

test('guided Jira discovers sites and reads a selected site link without operator JSON',async t=>{
  const sut=makeJiraSut(t)
  const discovered=await sut.connectors.connect(sut.connector.id)
  assert.equal(discovered.jira.supported,true)
  assert.equal(discovered.tools.some(tool=>tool.name==='createJiraIssue'),false)
  const configured=await sut.connectors.configureJira({id:sut.connector.id,siteId:'site-1'})
  assert.deepEqual(configured.readTools,['getJiraIssue'])
  const issue=await sut.connectors.resolve(configured.id,'https://fixture.atlassian.net/browse/TEST-42')
  assert.equal(issue.title,'Fixture issue');assert.equal(issue.body,'Bounded task')
  assert.deepEqual(sut.calls.at(-1),{name:'getJiraIssue',arguments:{cloudId:'site-1',issueIdOrKey:'TEST-42'}})
  const before=sut.calls.length
  await assert.rejects(()=>sut.connectors.resolve(configured.id,'https://another.atlassian.net/browse/TEST-42'),/site Jira/)
  assert.equal(sut.calls.length,before)
})

test('guided Jira rechecks site membership and rejects incompatible or mutating tool schemas',async t=>{
  const sut=makeJiraSut(t)
  await sut.connectors.connect(sut.connector.id);sut.setSites([])
  await assert.rejects(()=>sut.connectors.configureJira({id:sut.connector.id,siteId:'site-1'}),/site disponível/)
  assert.equal(sut.store.get('connectors',sut.connector.id).taskTool,null)
  sut.tools[1].inputSchema.required.push('unsupported')
  assert.equal((await sut.connectors.connect(sut.connector.id)).jira.supported,false)
  sut.tools[1].inputSchema.required.pop();sut.tools[1].annotations={readOnlyHint:false}
  assert.equal((await sut.connectors.connect(sut.connector.id)).jira.supported,false)
})


test('multi-link import combines a PR and related Jira once and persists partial failures', async t => {
  const sut = makeJiraSut(t)
  await sut.connectors.configureJira({id:sut.connector.id,siteId:'site-1'})
  const github = sut.connectors.save({kind:'github'})
  const read = sut.connectors.resolve.bind(sut.connectors), calls=[]
  sut.connectors.resolve = async (id,url) => { calls.push(url); return id === github.id ? {provider:'github',kind:'pull',url,title:'PR',body:'https://fixture.atlassian.net/browse/TEST-42 https://unknown.atlassian.net/browse/ERR-1'} : read(id,url) }
  const result = await sut.connectors.importLinks({projectId:'project',links:['https://github.com/org/repo/pull/1','https://fixture.atlassian.net/browse/TEST-42']})
  assert.equal(result.items.length,2);assert.equal(result.errors.length,1)
  assert.match(result.errors[0].message,/Nenhuma conexão/)
  assert.equal(calls.filter(url=>url.includes('TEST-42')).length,1)
  assert.deepEqual(sut.store.get('source-imports',result.id),result)
})

test('link import rejects ambiguity and credentials without making provider requests', async t => {
  const sut=makeSut(t)
  sut.connectors.save({kind:'github'});sut.connectors.save({kind:'github'})
  sut.connectors.resolve=()=>{throw new Error('Unexpected provider call')}
  const result=await sut.connectors.importLinks({projectId:'project',links:['https://github.com/org/repo/pull/1']})
  assert.equal(result.items.length,0);assert.equal(result.errors.length,1)
  assert.match(result.errors[0].message,/Mais de uma/)
  await assert.rejects(()=>sut.connectors.importLinks({links:['https://user:secret@github.com/org/repo/pull/2']}),/sem credenciais/)
  assert.equal(JSON.stringify(sut.store.list('source-imports')).includes('secret'),false)
})

test('Linear import discovers only a compatible read tool and passes the issue URL', async t => {
  const sut=makeSut(t), connector=sut.connectors.save({kind:'linear'}), calls=[]
  sut.connectors.connect=async()=>({status:'connected',tools:[{name:'get_issue',inputSchema:{properties:{id:{type:'string'}},required:['id']}}]})
  sut.connectors.read=async(id,input)=>{calls.push({id,input});return {provider:'linear',url:input.url,result:{content:[{type:'text',text:'Issue context'}]}}}
  const url='https://linear.app/team/issue/TEST-1/title'
  const result=await sut.connectors.importLinks({projectId:'project',links:[url]})
  assert.equal(result.items.length,1);assert.equal(result.errors.length,0)
  assert.equal(sut.store.get('connectors',connector.id).taskTool,'get_issue')
  assert.deepEqual(calls[0],{id:connector.id,input:{url,tool:'get_issue',arguments:{id:url}}})
})


test('GitHub import reuses the executor account without requiring a duplicate connector', async t => {
  const sut=makeSut(t), calls=[]
  sut.connectors.read=async(key,input)=>{calls.push({key,input});return {provider:'github',kind:'pull',url:input.url,body:''}}
  const result=await sut.connectors.importLinks({projectId:'project',links:['https://github.com/org/repo/pull/1']})
  assert.equal(result.errors.length,0);assert.equal(result.items.length,1)
  assert.equal(calls[0].key,'github-account');assert.equal(calls[0].input.includeReviews,true)
  assert.equal(sut.store.list('connectors').length,0)
})

test('Jira rejects a site URL and repairs an existing connector through an explicit command', async t => {
  const sut=makeSut(t)
  assert.throws(()=>sut.connectors.save({kind:'jira',endpoint:'https://fixture.atlassian.net'}),/endpoint MCP/)
  const connector=sut.connectors.save({kind:'jira'})
  sut.store.put('connectors',{...connector,endpoint:'https://fixture.atlassian.net'})
  sut.connectors.provider(connector).saveTokens({access_token:'old-secret'})
  await assert.rejects(()=>sut.connectors.connect(connector.id),/site Jira/)
  assert.equal(sut.store.get('connectors',connector.id).connection.status,'unavailable')
  const repaired=sut.connectors.correctJiraEndpoint(connector.id)
  assert.equal(repaired.endpoint,'https://mcp.atlassian.com/v2/mcp')
  assert.equal(repaired.id,connector.id)
  assert.equal(sut.store.get('credentials',connector.id).tokens,undefined)
})

test('connector status tracks authorization, success and failure without persisting OAuth URLs', async t => {
  const sut=makeSut(t),connector=sut.connectors.save({kind:'jira'})
  sut.connectors.probe=async()=>({status:'authorization_required',authorizationUrl:'https://fixture.example/?secret=value'})
  await sut.connectors.connect(connector.id)
  assert.equal(sut.store.get('connectors',connector.id).connection.status,'authorization_required')
  assert.ok(!JSON.stringify(sut.store.list('connectors')).includes('secret'))
  sut.connectors.probe=async()=>({status:'connected',tools:[]})
  await sut.connectors.connect(connector.id)
  assert.equal(sut.store.get('connectors',connector.id).connection.status,'connected')
  sut.connectors.probe=async()=>{throw new Error('offline')}
  await assert.rejects(()=>sut.connectors.connect(connector.id),/offline/)
  assert.equal(sut.store.get('connectors',connector.id).connection.status,'unavailable')
})

test('guided Jira accepts the current data.resources cloudId response and preserves verified status', async t => {
  const sut=makeJiraSut(t)
  sut.setSites({data:{resources:[{cloudId:'cloud-v2',url:'https://fixture.atlassian.net',products:[{id:'jira',access:'granted'}]}]}})
  const discovery=await sut.connectors.connect(sut.connector.id)
  assert.deepEqual(discovery.jira.sites,[{id:'cloud-v2',name:'fixture.atlassian.net',url:'https://fixture.atlassian.net'}])
  const saved=await sut.connectors.configureJira({id:sut.connector.id,siteId:'cloud-v2'})
  assert.equal(saved.taskArguments.cloudId,'cloud-v2')
  assert.equal(saved.connection.status,'connected')
  await sut.connectors.resolve(saved.id,'https://fixture.atlassian.net/browse/TEST-42')
  assert.equal(sut.calls.at(-1).arguments.cloudId,'cloud-v2')
})

test('guided Jira accepts structured resources and rejects incompatible envelopes without calling them empty',async t=>{
  const sut=makeJiraSut(t),use=sut.connectors.use
  sut.connectors.use=(key,operation)=>use(key,(client,connector)=>operation({...client,callTool:async()=>({structuredContent:{data:{resources:[]}}})},connector))
  assert.deepEqual((await sut.connectors.connect(sut.connector.id)).jira.sites,[])
  sut.setSites({data:{unexpected:[]}})
  sut.connectors.use=use
  await assert.rejects(()=>sut.connectors.connect(sut.connector.id),/lista de sites compatível/)
})

test('post-initialization provider failures cannot masquerade as an expired authorization',async t=>{
  const sut=makeSut(t),connector=sut.connectors.save({kind:'jira'})
  sut.connectors.transport=()=>({
    async start(){},async close(){},
    async send(message){if(message.method==='initialize')queueMicrotask(()=>this.onmessage({jsonrpc:'2.0',id:message.id,result:{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}}))}
  })
  const provider=sut.connectors.provider(connector);provider.state();provider.redirectToAuthorization(new URL('https://fixture.example/authorize'))
  await assert.rejects(()=>sut.connectors.use(connector.id,async()=>{throw new Error('secret-provider-detail')}),error=>{
    assert.match(error.message,/Conexão MCP estabelecida/)
    assert.ok(!error.message.includes('secret-provider-detail'))
    return true
  })
})


test('PR imports include paginated discussion, change requests and inline replies with provenance',async t=>{
  const sut=makeSut(t),calls=[]
  sut.connectors.run=async(command,args)=>{
    assert.equal(command,'gh');calls.push(args)
    const endpoint=args[1]
    let value
    if(endpoint.endsWith('/issues/42'))value={id:42,title:'Fix retries',body:'Requirements'}
    else if(endpoint.endsWith('/pulls/42'))value={base:{ref:'develop',sha:'base'},head:{ref:'feature',sha:'head'}}
    else if(endpoint.includes('/issues/42/comments'))value=endpoint.endsWith('page=1')?Array.from({length:100},(_,id)=>({id,body:'Discussion',user:{login:'author'}})):[{id:101,body:'Last discussion'}]
    else if(endpoint.includes('/reviews?'))value=[{id:200,state:'CHANGES_REQUESTED',body:'Fix retries',user:{login:'reviewer'},submitted_at:'2026-11-17T10:00:00Z',html_url:'https://github.com/org/repo/pull/42#review-200'}]
    else if(endpoint.includes('/pulls/42/comments?'))value=[{id:300,body:'Release reservation',path:'retry.js',line:42,original_line:40,commit_id:'head',pull_request_review_id:200,in_reply_to_id:299}]
    else throw new Error('Unexpected endpoint '+endpoint)
    return {stdout:JSON.stringify(value)}
  }
  const result=await sut.connectors.importLinks({projectId:'project',links:['https://github.com/org/repo/pull/42']})
  assert.deepEqual(result.errors,[])
  const item=result.items[0];assert.equal(item.reviews.length,103);assert.equal(item.truncated,false)
  const review=item.reviews.find(value=>value.kind==='review')
  assert.equal(review.state,'CHANGES_REQUESTED');assert.equal(review.author,'reviewer');assert.equal(review.createdAt,'2026-11-17T10:00:00Z')
  const inline=item.reviews.find(value=>value.kind==='inline')
  assert.equal(inline.path,'retry.js');assert.equal(inline.line,42);assert.equal(inline.reviewId,200);assert.equal(inline.replyTo,299)
  assert.ok(calls.some(args=>args[1].endsWith('comments?per_page=100&page=2')))
  assert.deepEqual(sut.store.get('source-imports',result.id),JSON.parse(JSON.stringify(result)))
})

test('focused Jira comment import stores only a verified excerpt from the selected comment', async t => {
  const sut = makeJiraSut(t)
  sut.tools.push({name:'listJiraIssueComments', inputSchema:{type:'object'}})
  const configured = await sut.connectors.configureJira({id:sut.connector.id, siteId:'site-1'})
  const url = 'https://fixture.atlassian.net/browse/TEST-42?focusedCommentId=12'
  const read = (excerpt, link = url) => sut.connectors.importLinks({projectId:'project', links:[{url:link, excerpt}]})
  sut.connectors.read = async (_, input) => {
    assert.equal(input.tool, 'listJiraIssueComments')
    const second = input.arguments.startAt === 1
    const comments = second ? [{id:'12', body:'<p>Return the <code>company flag</code>.</p><pre>private sample</pre>'}] : [{id:'11', body:'Unrelated comment'}]
    return {result:{structuredContent:{data:{comments, startAt:second ? 1 : 0, total:2, isLast:second}}}}
  }
  assert.ok(configured.readTools.includes('listJiraIssueComments'))
  const imported = await read('Return the company flag.')
  assert.deepEqual(imported.errors, [])
  assert.equal(imported.items[0].body, 'Return the company flag.')
  assert.equal((await read('Not in the comment')).items.length, 0)
  assert.equal((await read('Bearer secret')).items.length, 0)
  await assert.rejects(read('ignored', url + '&token=secret'), /sem credenciais/)
  assert.doesNotMatch(JSON.stringify(sut.store.list('source-imports')), /private sample|Unrelated comment|Bearer secret|Not in the comment/)
})
