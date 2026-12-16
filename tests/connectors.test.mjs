import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

test('generic MCP requires an explicit public endpoint and privately bound environment reference', t => {
  const { connectors, store } = makeSut(t)
  for (const endpoint of [undefined, 'http://example.com/mcp', 'https://127.0.0.1/mcp', 'https://user:password@example.com/mcp', 'https://example.com/mcp?token=value']) {
    assert.throws(() => connectors.save({ kind: 'mcp', endpoint }), /HTTPS/)
  }
  const endpoint = 'https://mcp.example.com/mcp', tokenEnv = 'EF_CONNECTION_DEMO'
  assert.throws(() => connectors.save({ kind: 'mcp', endpoint, tokenEnv }), /not authorized/)
  assert.throws(() => connectors.save({ kind: 'mcp', endpoint, token: 'private-value' }), /Unexpected/)
  writeFileSync(join(store.root, 'connection-profiles.json'), JSON.stringify({ version: 1, profiles: [], bindings: [{ endpoint, tokenEnv }] }), { mode: 0o600 })
  const saved = connectors.save({ kind: 'mcp', endpoint, tokenEnv })
  assert.equal(saved.endpoint, endpoint)
  assert.deepEqual(saved.readTools, [])
  assert.throws(() => connectors.save({ kind: 'mcp', endpoint: 'https://other.example.com/mcp', tokenEnv }), /not authorized/)
  assert.throws(() => connectors.save({ kind: 'mcp', endpoint, readTools: ['listIssues'] }), /Discover/)
})

test('generic HTTPS endpoints validate complete path segments up to the length limit', t => {
  const { connectors } = makeSut(t)
  const origin = 'https://mcp.example.com'
  const longest = '/' + 'a'.repeat(512 - origin.length - 1)
  for (const path of ['/', '/mcp', '/mcp/', '/A0._~-/v2/reads/', longest]) {
    const endpoint = origin + path
    assert.equal(connectors.save({ kind: 'mcp', endpoint }).endpoint, endpoint)
  }
  for (const path of ['//', '//mcp', '/mcp//v2', '/mcp//', '/mcp!', '/mcp%20read', longest.slice(0, -1) + '!', longest + 'a']) {
    assert.throws(() => connectors.save({ kind: 'mcp', endpoint: origin + path }), /HTTPS/)
  }
})

function makeManualSut(t) {
  const sut = makeSut(t), calls = []
  const connector = sut.connectors.save({ kind: 'mcp', endpoint: 'https://mcp.example.com/mcp' })
  const tools = [
    { name: 'listIssues', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
    { name: 'getFile', annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } },
    { name: 'getUnknown', inputSchema: { type: 'object' } },
    { name: 'listAndDelete', annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } },
    { name: 'getIssue', annotations: { readOnlyHint: true, destructiveHint: true }, inputSchema: { type: 'object' } },
    { name: 'readData', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
  ]
  sut.connectors.manualUse = async (_connector, _signal, operation) => operation({
    async request(request) { assert.equal(request.method, 'tools/list'); return { tools } },
    async callTool(input) { calls.push(input); return { content: [{ type: 'text', text: 'fixture response' }] } },
  })
  const verify = () => sut.connectors.connect(connector.id, sut.store.get('connectors', connector.id).revision)
  const allow = async () => {
    const result = await verify()
    const saved = await sut.connectors.manual('tools', { id: connector.id, revision: result.revision, readTools: ['listIssues'] })
    return { id: connector.id, revision: saved.revision, tool: 'listIssues', arguments: { id: 'DEMO-1' } }
  }
  return { ...sut, calls, connector, tools, verify, allow }
}

function makeLegacyTaskSut(t) {
  const sut = makeManualSut(t)
  const { id, kind, endpoint, name, createdAt } = sut.connector
  sut.store.put('connectors', { id, kind, endpoint, name, createdAt, tokenEnv: null, readTools: ['listIssues'], taskTool: 'listIssues', taskArguments: { id: '$url', issueKey: '$key' } })
  sut.tools[0].inputSchema.properties.issueKey = { type: 'string' }
  return sut
}

function makeLegacyReferenceSut(t) {
  const sut = makeLegacyTaskSut(t)
  const { id, endpoint } = sut.connector
  const tokenEnv = 'EF_CONNECTION_LEGACY_FIXTURE'
  const legacy = sut.store.put('connectors', { ...sut.store.get('connectors', id), tokenEnv: 'MCP_TOKEN', connection: { status: 'connected' }, catalog: ['listIssues'], catalogDigest: 'previous' })
  const credentials = sut.store.put('credentials', { id, state: 'fixture-state', verifier: 'fixture-verifier' })
  const bind = destination => writeFileSync(join(sut.store.root, 'connection-profiles.json'), JSON.stringify({ version: 1, profiles: [], bindings: [{ endpoint: destination, tokenEnv }] }), { mode: 0o600 })
  bind(endpoint)
  const input = { id, revision: null, tokenEnv }
  return { ...sut, legacy, credentials, bind, input }
}

test('legacy MCP environment recovery preserves task mappings and requires fresh authorization', async t => {
  const { connectors, store, legacy, input, calls, verify } = makeLegacyReferenceSut(t)
  const { id, tokenEnv } = input
  const result = await connectors.manual('rebind', input)
  assert.equal(result.status, 'not_verified')
  assert.ok(result.revision)
  assert.deepEqual(result.readTools, [])
  const saved = store.get('connectors', id)
  assert.equal(store.list('connectors').length, 1)
  assert.equal(saved.id, legacy.id)
  assert.equal(saved.endpoint, legacy.endpoint)
  assert.equal(saved.tokenEnv, tokenEnv)
  assert.equal(saved.taskTool, legacy.taskTool)
  assert.deepEqual(saved.taskArguments, legacy.taskArguments)
  assert.equal(saved.revision, result.revision)
  assert.equal(saved.connection.status, 'not_verified')
  assert.deepEqual(saved.catalog, [])
  assert.equal(saved.catalogDigest, null)
  assert.deepEqual(saved.readTools, [])
  assert.deepEqual(store.get('credentials', id), { id })
  await assert.rejects(connectors.manual('rebind', input), /changed/)
  await assert.rejects(connectors.manual('rebind', { ...input, revision: saved.revision }), /legacy/)
  const url = 'https://tasks.example.com/issue/DEMO-1'
  await assert.rejects(connectors.resolve(id, url), /Configure the connector task tool/)
  await assert.rejects(connectors.manual('tools', { id, revision: saved.revision, readTools: ['listIssues'] }), /verified reads/)
  const verified = await verify()
  assert.deepEqual(verified.readTools, [])
  await assert.rejects(connectors.resolve(id, url), /Configure the connector task tool/)
  assert.deepEqual(calls, [])
  await connectors.manual('tools', { id, revision: verified.revision, readTools: ['listIssues'] })
  const resolved = await connectors.resolve(id, url)
  assert.equal(resolved.provider, 'mcp')
  assert.deepEqual(calls, [{ name: 'listIssues', arguments: { id: url, issueKey: 'DEMO-1' } }])
})

test('legacy MCP recovery rejects stale or unauthorized replacements without changing state', async t => {
  const { connectors, store, legacy, credentials, bind, input } = makeLegacyReferenceSut(t)
  const { id, tokenEnv } = input
  await assert.rejects(connectors.manual('rebind', { id, tokenEnv }), /changed/)
  await assert.rejects(connectors.manual('rebind', { ...input, revision: 'stale' }), /changed/)
  await assert.rejects(connectors.manual('rebind', { ...input, endpoint: 'https://other.example.com/mcp' }), /Unexpected/)
  await assert.rejects(connectors.manual('rebind', { ...input, tokenEnv: 'MCP_TOKEN' }), /not authorized/)
  await assert.rejects(connectors.manual('rebind', { ...input, tokenEnv: 'EF_CONNECTION_OTHER' }), /not authorized/)
  await assert.rejects(connectors.manual('rebind', { ...input, id: 'local_demo' }), /legacy remote/)
  bind('https://mcp.example.com/other')
  await assert.rejects(connectors.manual('rebind', input), /not authorized/)
  assert.deepEqual(store.get('connectors', id), legacy)
  assert.deepEqual(store.get('credentials', id), credentials)
  bind(legacy.endpoint)
  const current = store.put('connectors', { ...legacy, revision: 'after-failed-check', connection: { status: 'unavailable' } })
  await assert.rejects(connectors.manual('rebind', input), /changed/)
  assert.deepEqual(store.get('connectors', id), current)
  assert.deepEqual(store.get('credentials', id), credentials)
  const recovered = await connectors.manual('rebind', { ...input, revision: current.revision })
  assert.notEqual(recovered.revision, current.revision)
  assert.equal(store.get('connectors', id).tokenEnv, tokenEnv)
})

test('environment recovery leaves OAuth, specialized connectors and busy connections untouched', async t => {
  const { connectors, store, legacy, input, credentials } = makeLegacyReferenceSut(t)
  const { id } = input
  for (const record of [{ ...legacy, tokenEnv: null }, { ...legacy, kind: 'jira' }]) {
    store.put('connectors', record)
    await assert.rejects(connectors.manual('rebind', input), /legacy|manual MCP/)
    assert.deepEqual(store.get('connectors', id), record)
  }
  store.put('connectors', legacy)
  await connectors.bounded(id, async signal => {
    await assert.rejects(connectors.manual('rebind', input), /busy/)
    assert.equal(signal.aborted, false)
  })
  assert.deepEqual(store.get('connectors', id), legacy)
  assert.deepEqual(store.get('credentials', id), credentials)
})

test('legacy MCP task mappings resolve verified HTTPS links without changing the selection', async t => {
  const sut = makeLegacyTaskSut(t)
  const url = 'https://tasks.example.com/issue/DEMO-1'
  const { id } = sut.connector
  await assert.rejects(sut.connectors.resolve(id, url), /Select a verified MCP read/)
  const verified = await sut.verify()
  await assert.rejects(sut.connectors.resolve(id, url), /Configure the connector task tool/)
  const selected = await sut.connectors.manual('tools', { id, revision: verified.revision, readTools: ['listIssues'] })
  await assert.rejects(sut.connectors.manual('read', { id, revision: verified.revision, tool: 'listIssues', arguments: { id: url } }), /changed/)
  assert.deepEqual(sut.calls, [])
  const result = await sut.connectors.resolve(id, url)
  assert.equal(result.provider, 'mcp')
  assert.equal(result.url, url)
  assert.equal(result.tool, 'listIssues')
  assert.deepEqual(result.result.content, [{ type: 'text', text: 'fixture response' }])
  assert.deepEqual(sut.calls, [{ name: 'listIssues', arguments: { id: url, issueKey: 'DEMO-1' } }])
  const current = sut.store.get('connectors', id)
  assert.equal(current.revision, selected.revision)
  assert.equal(current.connection.status, 'connected')
  assert.deepEqual(current.readTools, ['listIssues'])
  sut.tools[0].inputSchema.properties.id.maxLength = 100
  await assert.rejects(sut.connectors.resolve(id, url), /MCP verification or read failed/)
  assert.equal(sut.calls.length, 1)
  assert.deepEqual(sut.store.get('connectors', id).readTools, [])
})

test('legacy task URL validation cannot be requested through manual reads or unrelated arguments', async t => {
  const sut = makeLegacyTaskSut(t)
  const input = await sut.allow()
  const url = 'https://tasks.example.com/issue/DEMO-1'
  for (const invalid of ['http://tasks.example.com/issue/DEMO-1', 'https://user:pass@tasks.example.com/issue/DEMO-1', 'https://127.0.0.1/issue/DEMO-1', url + '?token=value', url + '#fragment']) {
    await assert.rejects(sut.connectors.resolve(input.id, invalid), /HTTPS/)
  }
  assert.equal(sut.store.get('connectors', input.id).revision, input.revision)
  const read = { ...input, arguments: { id: url } }
  await assert.rejects(sut.connectors.read(input.id, { ...read, taskUrls: { id: url } }), /Unexpected connection fields/)
  await assert.rejects(sut.connectors.read(input.id, read), /MCP verification or read failed/)
  await sut.allow()
  const current = sut.store.get('connectors', input.id)
  sut.store.put('connectors', { ...current, taskArguments: { id: '$url', issueKey: url } })
  await assert.rejects(sut.connectors.resolve(input.id, url), /MCP verification or read failed/)
  assert.deepEqual(sut.calls, [])
})

test('mapped task URLs still obey declared string limits and enums', async t => {
  const sut = makeLegacyTaskSut(t)
  const url = 'https://tasks.example.com/issue/DEMO-1'
  for (const rule of [{ maxLength: 12 }, { minLength: 100 }, { enum: ['DEMO-1'] }]) {
    sut.tools[0].inputSchema.properties.id = { type: 'string', ...rule }
    await sut.allow()
    await assert.rejects(sut.connectors.resolve(sut.connector.id, url), /MCP verification or read failed/)
  }
  sut.tools[0].inputSchema.properties.id = { type: 'string' }
  await sut.allow()
  await assert.rejects(sut.connectors.resolve(sut.connector.id, url + '/' + 'a'.repeat(180)), /MCP verification or read failed/)
  assert.deepEqual(sut.calls, [])
})

test('generic discovery accepts additionalProperties only when absent or false', async t => {
  const sut = makeManualSut(t)
  const schema = sut.tools[0].inputSchema
  assert.deepEqual((await sut.verify()).tools.map(tool => tool.name), ['listIssues'])
  schema.additionalProperties = false
  assert.deepEqual((await sut.verify()).tools.map(tool => tool.name), ['listIssues'])
  const input = await sut.allow()
  schema.additionalProperties = {}
  await assert.rejects(sut.connectors.manual('read', input))
  assert.deepEqual(sut.store.get('connectors', input.id).readTools, [])
  for (const value of [true, {}, { type: 'string' }, null, 0, 'false', [], undefined]) {
    schema.additionalProperties = value
    assert.deepEqual((await sut.verify()).tools, [])
  }
  assert.deepEqual(sut.calls, [])
})

test('generic discovery requires a safe schema and positive read evidence without invoking tools', async t => {
  const sut = makeManualSut(t)
  const result = await sut.verify()
  assert.deepEqual(result.tools.map(item => item.name), ['listIssues'])
  assert.deepEqual(result.readTools, [])
  assert.deepEqual(sut.calls, [])
  for (const readTools of [['getFile'], ['listIssues', 'listIssues']]) {
    await assert.rejects(sut.connectors.manual('tools', { id: sut.connector.id, revision: result.revision, readTools }), /Select verified reads/)
  }
  const input = await sut.allow()
  await assert.rejects(sut.connectors.manual('read', { ...input, revision: result.revision }), /changed/)
  assert.equal((await sut.connectors.manual('read', input)).text, 'fixture response')
  assert.deepEqual(sut.calls, [{ name: 'listIssues', arguments: { id: 'DEMO-1' } }])
  sut.tools[0].inputSchema.properties.id.maxLength = 20
  await assert.rejects(sut.connectors.manual('read', input))
  assert.equal(sut.calls.length, 1)
  assert.deepEqual(sut.store.get('connectors', input.id).readTools, [])
})

test('generic reads reject filesystem arguments and disconnect invalidates OAuth and selection', async t => {
  const sut = makeManualSut(t)
  const input = await sut.allow()
  await assert.rejects(sut.connectors.manual('read', { ...input, arguments: { id: '../../private' } }))
  assert.equal(sut.calls.length, 0)
  const current = await sut.allow()
  const provider = sut.connectors.provider(sut.connector)
  provider.saveTokens({ access_token: 'fixture-secret', token_type: 'Bearer' })
  const state = provider.state()
  await assert.rejects(sut.connectors.manual('disconnect', { id: input.id, revision: current.revision }), /Unexpected connection fields/)
  await sut.connectors.manual('disconnect', { id: input.id })
  assert.deepEqual(sut.store.get('credentials', input.id), { id: input.id })
  await assert.rejects(sut.connectors.callback(input.id, state, 'fixture-code'), /invalid or expired/)
  await assert.rejects(sut.connectors.manual('read', current))
  assert.equal(JSON.stringify(sut.store.list('connectors')).includes('fixture-secret'), false)
})

test('late generic discovery cannot restore a revoked connection', async t => {
  const sut = makeManualSut(t)
  let release
  sut.connectors.manualUse = () => new Promise(resolve => { release = resolve })
  const pending = sut.verify()
  await sut.connectors.manual('disconnect', { id: sut.connector.id })
  release({ status: 'connected', tools: [], catalogDigest: 'stale' })
  await assert.rejects(pending)
  assert.equal(sut.store.get('connectors', sut.connector.id).connection.status, 'not_verified')
  assert.equal(sut.connectors.connecting.size, 0)
})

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
  const only = {projectId:'project',links:['https://github.com/org/repo/pull/1'],followRelated:false}
  const scoped = await sut.connectors.importLinks(only)
  assert.deepEqual(calls,only.links)
  assert.equal(scoped.errors.length,0)
  assert.equal(scoped.followRelated,false)
  await assert.rejects(sut.connectors.importLinks({...only,followRelated:'false'}),/Invalid link scope/)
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

for(const [error,reason] of [['access_denied','access_denied'],['untrusted-provider-detail','authorization_failed']])test('Jira records only the safe callback reason '+reason,async t=>{
  const {connectors,store}=makeSut(t),item=connectors.save({kind:'jira'})
  const provider=connectors.provider(item),state=provider.state()
  await provider.redirectToAuthorization(new URL('https://auth.atlassian.com/authorize'))
  assert.equal((await connectors.connect(item.id)).reused,true)
  await assert.rejects(connectors.callback(item.id,'wrong',null,error),/invalid or expired/)
  assert.deepEqual(await connectors.callback(item.id,state,null,error),{status:'cancelled',reason})
  assert.deepEqual(connectors.jiraProgress(item.id),{status:'cancelled',reason})
  await assert.rejects(connectors.callback(item.id,state,null,error),/invalid or expired/)
  const saved=store.get('connectors',item.id)
  assert.deepEqual(saved.readTools,[])
  assert.doesNotMatch(JSON.stringify(saved),/untrusted-provider-detail|auth\.atlassian\.com/)
  assert.equal(store.get('credentials',item.id).state,undefined)
})

test('Jira expiration blocks exchange and a busy connection cannot be restarted',async t=>{
  const {connectors,store}=makeSut(t),item=connectors.save({kind:'jira'})
  const provider=connectors.provider(item),state=provider.state()
  await provider.redirectToAuthorization(new URL('https://auth.atlassian.com/authorize'))
  store.put('credentials',{...store.get('credentials',item.id),stateAt:Date.now()-600001})
  assert.deepEqual(connectors.jiraProgress(item.id),{status:'expired'})
  await assert.rejects(connectors.callback(item.id,state,'fixture'),/invalid or expired/)
  connectors.connecting.add(item.id)
  await assert.rejects(connectors.connect(item.id),/busy/)
  assert.deepEqual(connectors.jiraProgress(item.id),{status:'connecting'})
})

test('Jira reuses a pending browser challenge and consumes cancellation once',async t=>{
  const {connectors}=makeSut(t)
  const item=connectors.save({kind:'jira'})
  const provider=connectors.provider(item)
  const state=provider.state()
  const url=new URL('https://auth.atlassian.com/authorize')
  await provider.redirectToAuthorization(url)
  assert.equal(connectors.jiraProgress(item.id).status,'pending')
  assert.equal((await connectors.connect(item.id)).authorizationUrl,url.href)
  await assert.rejects(connectors.callback(item.id,'wrong','',true),/invalid or expired/)
  assert.equal(connectors.jiraProgress(item.id).status,'pending')
  await connectors.callback(item.id,state,'',true)
  assert.equal(connectors.jiraProgress(item.id).status,'cancelled')
  await assert.rejects(connectors.callback(item.id,state,'',true),/invalid or expired/)
})
