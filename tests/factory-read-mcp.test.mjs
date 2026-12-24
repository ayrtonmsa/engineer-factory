import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { digest, git } from '../src/files.mjs'
import { createReadOnlyTools, prepareReadMcpSession } from '../src/factory-read-mcp.mjs'

function makeSut(t) {
  const root = mkdtempSync(join(tmpdir(), 'factory-read-mcp-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const outside = join(root, 'outside.txt')
  writeFileSync(outside, 'TOP_SECRET_OUTSIDE\n')
  const repo = join(root, 'repo')
  mkdirSync(repo)
  git(repo, ['init', '-b', 'develop'])
  git(repo, ['config', 'user.name', 'Fixture'])
  git(repo, ['config', 'user.email', 'fixture@example.invalid'])
  const write = (rel, content) => {
    const full = join(repo, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  write('AGENTS.md', 'Worktree instructions that must never replace frozen instructions\n')
  write('.codex/skills/repo-code-review/SKILL.md', 'Worktree skill fallback\n')
  write('.codex/skills/repo-worktree/SKILL.md', 'Base worktree skill\n')
  write('.env', 'DATABASE_URL=postgres://secret\n')
  write('src/service.ts', 'export function greet(name: string) {\n  return `hi ${name}`\n}\n')
  write('src/service.spec.ts', 'import { greet } from "./service"\n// spec\n')
  write('docs/openapi/paths/greet.yaml', 'get:\n  summary: Greet\n')
  write('prisma/schema.prisma', 'model User {\n  id Int @id\n}\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'base commit'])
  const baseSha = git(repo, ['rev-parse', 'HEAD'])

  // Head changes
  write('AGENTS.md', 'Worktree instructions changed after the base commit\n')
  write('src/service.ts', 'export function greet(name: string) {\n  const clean = name.trim()\n  return `hello ${clean}`\n}\n')
  write('src/service.spec.ts', 'import { greet } from "./service"\n// updated spec for greet\n')
  write('prisma/migrations/001_init/migration.sql', 'ALTER TABLE users ADD COLUMN last_seen TIMESTAMPTZ;\n')
  write('docs/openapi/paths/greet.yaml', 'get:\n  summary: Greet trimmed\n')
  write('src/untracked.ts', 'export const newlyAdded = true\n')
  write('src/leaked.ts', 'export const key = "-----BEGIN PRIVATE ' + 'KEY-----\\nabc\\n"\n')
  write('src/binary.bin', Buffer.from([0x00, 0x01, 0x02, 0x03]))
  symlinkSync(outside, join(repo, 'src/escape-link.ts'))
  symlinkSync(join(repo, 'AGENTS.md'), join(repo, 'src/instructions-link.ts'))
  symlinkSync(join(repo, '.env'), join(repo, 'src/env-link.ts'))

  const instructionPaths = ['./AGENTS.md', './.codex/skills/']
  const auditPath = join(root, 'audit.jsonl')
  const tools = createReadOnlyTools({
    cwd: repo,
    baseSha,
    paths: ['src/service.ts', 'src/service.spec.ts', 'docs/openapi/paths/greet.yaml', 'prisma/migrations/001_init/migration.sql', 'src/untracked.ts'],
    instructionPaths,
    auditPath,
  })
  return { root, repo, outside, baseSha, instructionPaths, auditPath, tools, write }
}

test('declared scope is not a Git change and real statuses survive', t => {
  const {repo,write}=makeSut(t)
  git(repo,['add','-A'])
  git(repo,['commit','-m','Fixture baseline'])
  const baseSha=git(repo,['rev-parse','HEAD'])
  const list=()=>createReadOnlyTools({cwd:repo,baseSha,paths:['src/service.ts','future.mjs']}).call('list_changed_files',{})
  assert.equal(list().total,0)
  git(repo,['mv','src/service.ts','src/moved.ts'])
  git(repo,['rm','src/service.spec.ts'])
  write('src/new.ts','new')
  const rows=list().files
  assert.equal(rows.length,3)
  assert.match(rows.find(row=>row.path==='src/moved.ts').status,/^R/)
  assert.equal(rows.find(row=>row.path==='src/service.spec.ts').status,'D')
  assert.equal(rows.find(row=>row.path==='src/new.ts').status,'?')
})

test('workflow read requires exact head authorization and validates all original bytes', t => {
  const {repo,write,baseSha,outside}=makeSut(t)
  const path='.github/workflows/validate.yml', content='name: Fixture\n'
  write(path,content)
  const config={cwd:repo,baseSha,paths:[path]}
  const grant={path,stage:'execute',sha256:digest(content),baseline:digest('baseline'),planDigest:digest('approval')}
  const call=(workflowRead,args={path},tool='read_file')=>createReadOnlyTools({...config,workflowRead}).call(tool,args)
  assert.throws(()=>call(null),/workflow evidence/i)
  assert.match(call(grant).content,/Fixture/)
  for(const args of [{path,ref:'base'},{path,ref:'other'},{path:'./'+path},{path:'.github//workflows/validate.yml'},{path:'.env'},{path:'.github/workflows/other.yml'}])assert.throws(()=>call(grant,args))
  assert.throws(()=>call({...grant,sha256:'invalid'}))
  assert.throws(()=>call(grant,{path},'get_file_diff'))
  assert.throws(()=>call(grant,{query:'Fixture',pathPrefix:path},'search_code'))
  const unsafe=content+'value: gh'+'p_'+'x'.repeat(32)+'\n'
  write(path,unsafe)
  assert.throws(()=>call(grant),/stale/)
  assert.throws(()=>call({...grant,sha256:digest(unsafe)},{path,endLine:1}),/redacted|sensitive/i)
  rmSync(join(repo,path));symlinkSync(outside,join(repo,path))
  assert.throws(()=>call({...grant,sha256:digest(readFileSync(outside))}))
})

test('authorized workflow reads reject sensitive fields anywhere without returning their values', t => {
  const {repo,write,baseSha}=makeSut(t)
  const path='.github/workflows/validate.yml'
  const value='fixture'+'x'.repeat(24)
  const read=content=>{
    write(path,content)
    const workflowRead={path,stage:'review',sha256:digest(content),baseline:digest('baseline'),planDigest:digest('plan')}
    return createReadOnlyTools({cwd:repo,baseSha,paths:[path],workflowRead}).call('read_file',{path,startLine:1,endLine:1})
  }
  const prefix='name: Fixture\npermissions:\n  contents: read\n  persist-credentials: false\n'
  assert.match(read(prefix).content,/Fixture/)
  const fields=['session_token','refreshToken','identity-token','personalAccessToken','security_token',
    'consumerSecret','signing_secret','passwd','signature','credential','X-Engineer-Token',
    'ENGINEER_FACTORY_OPENAI_API_KEY','OPENAI_DECISIONS_API_KEY','CODEX_API_KEY','GH_TOKEN','JIRA_TOKEN','EF_CONNECTION_FIXTURE']
  const samples=fields.map(name=>JSON.stringify({[name]:value}))
  samples.push('refresh'+'_token:\n  '+value,'--session-token '+value,'?auth='+value,
    JSON.stringify({Authorization:'Basic '+value}),JSON.stringify({'Proxy-Authorization':'Basic '+value}),
    'Bearer '+value,'AI'+'za'+value,'ey'+'J'+value+'.ey'+'J'+value+'.'+value,
    'https://fixture:'+value+'@example.invalid/path')
  for(const sample of samples){
    assert.throws(()=>read(prefix+sample+'\n'),error=>{
      assert.match(error.message,/redacted|sensitive/i)
      assert.equal(error.message.includes(value),false)
      return true
    })
  }
  assert.match(read(prefix+'run: git -c credential.helper= status\n').content,/Fixture/)
})

test('factory-read MCP lists changed files in risk order and filters protected and instruction paths', t => {
  const { tools } = makeSut(t)
  const listed = tools.call('list_changed_files', {})
  assert.ok(listed.total >= 5)
  const paths = listed.files.map(item => item.path)
  // Schema/migration first, then OpenAPI/contracts, then production code, then tests
  assert.ok(paths.indexOf('prisma/migrations/001_init/migration.sql') < paths.indexOf('docs/openapi/paths/greet.yaml'))
  assert.ok(paths.indexOf('docs/openapi/paths/greet.yaml') < paths.indexOf('src/service.ts'))
  assert.ok(paths.indexOf('src/service.ts') < paths.indexOf('src/service.spec.ts'))
  assert.ok(!paths.includes('AGENTS.md'))
  assert.ok(!paths.includes('.env'))
  const filtered = tools.call('list_changed_files', { prefix: 'prisma/' })
  assert.deepEqual(filtered.files.map(item => item.path), ['prisma/migrations/001_init/migration.sql'])
})

test('factory-read MCP reads head, base, diffs, and search results while enforcing filesystem and secret boundaries', t => {
  const { tools, auditPath } = makeSut(t)

  // Head read with line range
  const head = tools.call('read_file', { path: 'src/service.ts', startLine: 1, endLine: 2 })
  assert.equal(head.ref, 'head')
  assert.equal(head.startLine, 1)
  assert.equal(head.endLine, 2)
  assert.equal(head.truncated, true)
  assert.match(head.content, /1: export function greet/)
  assert.match(head.content, /2:   const clean = name\.trim\(\)/)

  // Base read via git show
  const base = tools.call('read_file', { path: 'src/service.ts', ref: 'base' })
  assert.equal(base.ref, 'base')
  assert.match(base.content, /hi \$\{name\}/)
  assert.doesNotMatch(base.content, /name\.trim/)

  // Diff for modified and untracked files
  const diff = tools.call('get_file_diff', { path: 'src/service.ts', contextLines: 1 })
  assert.equal(diff.empty, false)
  assert.match(diff.content, /\+  const clean = name\.trim\(\)/)
  const untrackedDiff = tools.call('get_file_diff', { path: 'src/untracked.ts' })
  assert.equal(untrackedDiff.untrackedFile, true)
  assert.match(untrackedDiff.content, /\+export const newlyAdded = true/)

  // Search excludes protected paths, worktree instruction files, and secret lines
  const search = tools.call('search_code', { query: 'greet' })
  assert.ok(search.matches.some(m => m.path === 'src/service.ts'))
  const instructionSearch = tools.call('search_code', { query: 'Worktree instructions' })
  assert.equal(instructionSearch.count, 0)
  const envSearch = tools.call('search_code', { query: 'DATABASE_URL' })
  assert.equal(envSearch.count, 0)

  // Security boundaries: traversal, absolute path, symlinks, protected paths, instruction paths, secrets, binary
  assert.throws(() => tools.call('read_file', { path: '../outside.txt' }), /traversal/i)
  assert.throws(() => tools.call('read_file', { path: '/etc/passwd' }), /Absolute/i)
  assert.throws(() => tools.call('read_file', { path: 'src/escape-link.ts' }), /Symbolic links are not supported/i)
  assert.throws(() => tools.call('read_file', { path: 'src/instructions-link.ts' }), /Symbolic links are not supported/i)
  assert.throws(() => tools.call('read_file', { path: 'src/env-link.ts' }), /Symbolic links are not supported/i)
  assert.throws(() => tools.call('read_file', { path: '.env' }), /protected path/i)
  assert.throws(() => tools.call('read_file', { path: '.git/config' }), /protected path/i)
  assert.throws(() => tools.call('read_file', { path: 'AGENTS.md' }), /instruction path/i)
  assert.throws(() => tools.call('read_file', { path: '.codex/skills/repo-code-review/SKILL.md' }), /instruction path/i)
  assert.throws(() => tools.call('read_file', { path: 'AGENTS.md', ref: 'base' }), /instruction path/i)
  assert.throws(() => tools.call('read_file', { path: 'src/leaked.ts' }), /secret pattern/i)
  assert.throws(() => tools.call('read_file', { path: 'src/binary.bin' }), /Binary/i)
  assert.throws(() => tools.call('get_file_diff', { path: 'AGENTS.md' }), /instruction path/i)
  assert.throws(() => tools.call('get_file_diff', { path: 'src/leaked.ts' }), /secret pattern/i)

  // Audit log records only metadata, never secret payloads
  const auditLines = readFileSync(auditPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.ok(auditLines.some(entry => entry.tool === 'read_file' && entry.path === 'src/service.ts'))
})

test('factory-read MCP reads only explicitly declared head instruction files as review evidence', t => {
  const { repo, baseSha, instructionPaths, write } = makeSut(t)
  const skill = '.codex/skills/repo-worktree/SKILL.md'
  const sibling = '.codex/skills/repo-code-review/SKILL.md'
  const link = '.codex/skills/repo-worktree/link.md'
  const secret = '.codex/skills/repo-worktree/secret-example.md'
  const binary = '.codex/skills/repo-worktree/binary.md'
  const large = '.codex/skills/repo-worktree/large.md'
  const protectedFiles = ['.env', '.codex/skills/repo-worktree/.env', '.codex/skills/repo-worktree/auth.json', '.codex/skills/repo-worktree/example.pem']
  write(skill, 'Uncommitted worktree skill\n')
  write(sibling, 'Modified sibling skill\n')
  write('AGENTS.md', 'Uncommitted entry guide\n')
  write(secret, '-----BEGIN PRIVATE ' + 'KEY-----\nsynthetic fixture\n')
  write(binary, Buffer.from([0]))
  write(large, Buffer.alloc(2 * 1024 * 1024 + 1, 'x'))
  for (const path of protectedFiles) write(path, 'Protected fixture\n')
  symlinkSync(join(repo, skill), join(repo, link))
  const config = { cwd: repo, baseSha, instructionPaths }
  const tools = createReadOnlyTools({ ...config, paths: [skill, 'AGENTS.md', link, secret, binary, large, ...protectedFiles] })

  for (const args of [{ path: skill }, { path: skill, ref: 'head' }]) {
    const result = tools.call('read_file', args)
    assert.equal(result.ref, 'head')
    assert.match(result.content, /1: Uncommitted worktree skill/)
  }
  assert.match(tools.call('read_file', { path: 'AGENTS.md' }).content, /1: Uncommitted entry guide/)
  assert.throws(() => tools.call('read_file', { path: sibling }), /instruction path/i)
  assert.throws(() => tools.call('read_file', { path: './' + skill }), /instruction path/i)
  const directoryOnly = createReadOnlyTools({ ...config, paths: ['.codex/skills/repo-worktree'] })
  assert.throws(() => directoryOnly.call('read_file', { path: skill }), /instruction path/i)
  assert.throws(() => tools.call('read_file', { path: skill, ref: 'base' }), /instruction path/i)
  assert.throws(() => tools.call('get_file_diff', { path: skill }), /instruction path/i)
  assert.equal(tools.call('search_code', { query: 'Uncommitted worktree skill' }).count, 0)
  for (const path of protectedFiles) assert.throws(() => tools.call('read_file', { path }), /protected path/i)
  assert.throws(() => tools.call('read_file', { path: link }), /Symbolic links are not supported/i)
  assert.throws(() => tools.call('read_file', { path: secret }), /secret pattern/i)
  assert.throws(() => tools.call('read_file', { path: binary }), /Binary/i)
  assert.throws(() => tools.call('read_file', { path: large }), /2 MiB read limit/i)
})

test('factory-read MCP server speaks stdio protocol end-to-end and cleans session files', async t => {
  const { repo, baseSha, instructionPaths } = makeSut(t)
  const geminiSession = prepareReadMcpSession('gemini', {
    cwd: repo,
    baseSha,
    paths: ['src/service.ts'],
    instructionPaths,
  })
  assert.ok(geminiSession)
  const pluginConfig = join(geminiSession.workspace, '.agents', 'plugins', 'factory', 'mcp_config.json')
  assert.equal(existsSync(pluginConfig), true)
  const parsed = JSON.parse(readFileSync(pluginConfig, 'utf8'))
  const { command, args } = parsed.mcpServers.read

  const client = new Client({ name: 'test-client', version: '1.0.0' })
  const transport = new StdioClientTransport({ command, args })
  t.after(async () => {
    try { await client.close() } catch {}
    geminiSession.cleanup()
  })
  await client.connect(transport)
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['get_file_diff', 'list_changed_files', 'read_batch', 'read_file', 'search_code'])

  const batch = await client.callTool({ name: 'read_batch', arguments: { files: [{ path: 'src/service.ts' }, { path: 'AGENTS.md' }], searches: [{ query: 'greet' }] } })
  assert.equal(batch.isError, undefined)
  assert.deepEqual(JSON.parse(batch.content[0].text).results.map(item => [item.type, item.index, item.status]),
    [['file', 0, 'ok'], ['file', 1, 'error'], ['search', 0, 'ok']])

  const ok = await client.callTool({ name: 'read_file', arguments: { path: 'src/service.ts', ref: 'base' } })
  assert.equal(ok.isError, undefined)
  assert.match(ok.content[0].text, /hi \$\{name\}/)

  const blocked = await client.callTool({ name: 'read_file', arguments: { path: 'AGENTS.md' } })
  assert.equal(blocked.isError, true)
  assert.match(blocked.content[0].text, /instruction path/i)

  await client.close()
  const wsPath = geminiSession.workspace
  geminiSession.cleanup()
  assert.equal(existsSync(wsPath), false)

  const claudeSession = prepareReadMcpSession('claude', { cwd: repo, baseSha, paths: ['src/service.ts'], instructionPaths })
  assert.ok(claudeSession?.claudeMcpConfigPath)
  assert.equal(existsSync(claudeSession.claudeMcpConfigPath), true)
  const claudeCfg = JSON.parse(readFileSync(claudeSession.claudeMcpConfigPath, 'utf8'))
  assert.ok(claudeCfg.mcpServers.factory_read)
  claudeSession.cleanup()
  assert.equal(existsSync(claudeSession.claudeMcpConfigPath), false)
})

test('Codex only receives scoped checkout reads and exact frozen instructions over stdio',async t=>{
  const {repo,baseSha,instructionPaths}=makeSut(t)
  const session=prepareReadMcpSession('codex',{cwd:repo,baseSha,instructionPaths,
    frozenFiles:[{path:'AGENTS.md',content:'Frozen synthetic instructions'}]})
  const client=new Client({name:'codex-fixture',version:'1'})
  t.after(async()=>{try{await client.close()}finally{session.cleanup()}})
  await client.connect(new StdioClientTransport(session.serverEntry))
  const listed=(await client.listTools()).tools
  for(const tool of listed)assert.deepEqual(tool.annotations,{readOnlyHint:true,destructiveHint:false,openWorldHint:false})
  const tools=listed.map(entry=>entry.name).sort()
  assert.deepEqual(tools,['get_file_diff','list_changed_files','read_batch','read_file','read_instruction','search_code'])
  const read=(name,path)=>client.callTool({name,arguments:{path}})
  assert.match((await read('read_instruction','AGENTS.md')).content[0].text,/Frozen synthetic/)
  assert.match((await read('read_file','src\/service.ts')).content[0].text,/trim/)
  for(const path of ['../outside.txt','.env','.git/config','AGENTS.md','.ssh/id_ed25519']){
    assert.ok((await read('read_file',path)).isError,path)
  }
  assert.ok((await read('read_instruction','../outside.txt')).isError)
  assert.ok((await read('read_instruction','src/service.ts')).isError)
})

test('batch items match single reads and rejections without hiding their neighbors', t => {
  const { tools, auditPath, write } = makeSut(t)
  write('src/large.ts', 'x'.repeat(2 * 1024 * 1024 + 1))
  const file = { path: 'src/service.ts', startLine: 1, endLine: 2 }
  const base = { path: 'src/service.ts', ref: 'base' }
  const query = { query: 'greet', maxMatches: 2 }
  const mixed = tools.call('read_batch', { files: [file, base], searches: [query] })
  assert.deepEqual(mixed, { items: 3, rejected: 0, results: [
    { type: 'file', index: 0, status: 'ok', ...tools.call('read_file', file) },
    { type: 'file', index: 1, status: 'ok', ...tools.call('read_file', base) },
    { type: 'search', index: 0, status: 'ok', ...tools.call('search_code', query) },
  ] })

  const single = (name, args) => {
    try { tools.call(name, args) } catch (error) { return error.message }
    assert.fail('Expected a rejection')
  }
  const paths = ['../outside.txt', '/etc/passwd', 'src/escape-link.ts', 'src/env-link.ts', '.env', '.git/config', 'AGENTS.md',
    '.codex/skills/repo-code-review/SKILL.md', '.github/workflows/validate.yml', 'src/leaked.ts', 'src/binary.bin', 'src/large.ts', 'src/missing.ts']
  for (const bad of [...paths.map(path => ({ path })), { path: 'AGENTS.md', ref: 'base' }, {}]) {
    const { rejected, results } = tools.call('read_batch', { files: [file, bad, base] })
    assert.equal(rejected, 1)
    assert.deepEqual(results.map(item => item.status), ['ok', 'error', 'ok'])
    assert.deepEqual(results[1], { type: 'file', index: 1, status: 'error', error: single('read_file', bad) })
  }
  for (const bad of [{ query: '' }, { query: 'greet', pathPrefix: '.env' }, { query: 'greet', pathPrefix: '../' }]) {
    const { results } = tools.call('read_batch', { files: [file], searches: [bad, query] })
    assert.deepEqual(results.map(item => item.status), ['ok', 'error', 'ok'])
    assert.equal(results[1].error, single('search_code', bad))
  }
  for (const bad of [null, 'src/service.ts', []]) {
    const { results } = tools.call('read_batch', { files: [bad, file] })
    assert.deepEqual(results.map(item => item.status), ['error', 'ok'])
  }

  rmSync(auditPath)
  tools.call('read_batch', { files: [file, { path: '../outside.txt' }, { path: 'src/leaked.ts' }], searches: [query] })
  const audit = readFileSync(auditPath, 'utf8')
  const rows = audit.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(rows.map(row => [row.tool, row.batch, row.index, row.status]), [
    ['read_batch', undefined, undefined, undefined], ['read_file', true, 0, 'ok'],
    ['read_file', true, 1, 'rejected'], ['read_file', true, 2, 'rejected'], ['search_code', true, 0, 'ok'],
  ])
  assert.equal(rows[1].path, 'src/service.ts')
  assert.doesNotMatch(audit, /outside\.txt|leaked|PRIVATE|clean|export function/)
})

test('batch rejects invalid top-level input as a whole', t => {
  const { tools, auditPath } = makeSut(t)
  const file = { path: 'src/service.ts' }
  for (const args of [{}, { files: [] }, { files: Array(9).fill(file) }, { files: Array(5).fill(file), searches: Array(4).fill({ query: 'greet' }) },
    { files: file }, { files: null }, { files: [file], extra: true }, []]) {
    assert.throws(() => tools.call('read_batch', args), /batch/i)
  }
  const rows = readFileSync(auditPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(rows.length, 8)
  assert.ok(rows.every(row => row.tool === 'read_batch' && row.status === 'rejected'))
  assert.equal(tools.call('read_batch', { files: Array(8).fill(file) }).results.length, 8)
})

test('batch keeps the serialized response bounded and marks every cut item', t => {
  const { tools, write } = makeSut(t)
  write('src/lines.ts', Array.from({ length: 300 }, () => 'é"\\'.repeat(20)).join('\n'))
  write('src/giant.ts', '"😀\\'.repeat(100000))
  write('src/matches.ts', Array.from({ length: 200 }, () => '"needle' + 'é'.repeat(280)).join('\n'))
  const lines = { path: 'src/lines.ts' }
  const giant = { path: 'src/giant.ts' }
  const search = { query: 'needle', maxMatches: 150 }
  const result = tools.call('read_batch', { files: [lines, giant, lines, giant, lines], searches: [search, search, search] })
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 48000)
  assert.equal(result.results.length, 8)
  for (const item of result.results) {
    assert.equal(item.status, 'ok')
    assert.equal(item.batchTruncated?.reason, 'shared_response_limit')
  }
  const [first, long] = result.results
  assert.equal(first.batchTruncated.nextStartLine, first.endLine + 1)
  const next = first.batchTruncated.nextStartLine
  assert.ok(tools.call('read_file', { ...lines, startLine: next }).content.startsWith(next + ': '))
  assert.equal(long.batchTruncated.partialLine, true)
  assert.equal(long.batchTruncated.nextStartLine, 1)
  assert.equal(long.truncated, true)
  assert.ok(long.content.isWellFormed())
  assert.ok(result.results.at(-1).count > 0)

  const alone = Buffer.byteLength(JSON.stringify(tools.call('read_batch', { files: [giant] })))
  assert.ok(alone > 40000 && alone <= 48000)
  const small = tools.call('read_batch', { files: [{ path: 'src/service.ts', endLine: 1 }] }).results[0]
  assert.equal(small.truncated, true)
  assert.equal(small.batchTruncated, undefined)
})

test('batch honors the same workflow, declared instruction and planning permissions', t => {
  const { repo, baseSha, instructionPaths, write } = makeSut(t)
  const path = '.github/workflows/validate.yml'
  const content = 'name: Fixture\n'
  write(path, content)
  const workflowRead = { path, stage: 'execute', sha256: digest(content), baseline: digest('baseline'), planDigest: digest('plan') }
  const config = { cwd: repo, baseSha, instructionPaths, paths: [path, 'AGENTS.md'] }
  const read = (grant, files) => createReadOnlyTools({ ...config, workflowRead: grant }).call('read_batch', { files }).results
  const allowed = read(workflowRead, [{ path }, { path, ref: 'base' }, { path: 'AGENTS.md' }])
  assert.deepEqual(allowed.map(item => item.status), ['ok', 'error', 'ok'])
  assert.match(allowed[0].content, /Fixture/)
  for (const grant of [null, { ...workflowRead, sha256: digest('stale') }]) {
    const results = read(grant, [{ path }, { path: 'src/service.ts' }])
    assert.match(results[0].error, /workflow evidence/i)
    assert.equal(results[1].status, 'ok')
  }

  write('src/.swcrc', '{"jsc":{}}')
  git(repo, ['add', 'src/.swcrc'])
  git(repo, ['commit', '-m', 'Fixture configuration'])
  const plan = planning => createReadOnlyTools({ cwd: repo, planning }).call('read_batch', { files: [{ path: 'src/.swcrc' }] }).results[0].status
  assert.equal(plan(true), 'ok')
  assert.equal(plan(false), 'error')
})

test('batch stops starting items at its shared time limit and keeps completed results', t => {
  const { repo } = makeSut(t)
  let now = 0
  const tools = createReadOnlyTools({ cwd: repo }, { clock: () => { const value = now; now += 15000; return value } })
  const { rejected, results } = tools.call('read_batch', { files: Array(4).fill({ path: 'src/service.ts' }) })
  assert.deepEqual(results.map(item => item.status), ['ok', 'ok', 'error', 'error'])
  assert.equal(rejected, 2)
  assert.match(results[2].error, /time limit/)
})

test('batch gives space left by small items to items cut in the first pass', t => {
  const { repo, write } = makeSut(t)
  write('src/wide.ts', Array.from({ length: 400 }, (_, index) => `export const wide${index} = '${'x'.repeat(70)}'`).join('\n'))
  const tools = createReadOnlyTools({ cwd: repo })
  const wide = { path: 'src/wide.ts', endLine: 250 }
  const small = { path: 'src/service.ts', endLine: 1 }
  const single = tools.call('read_file', wide)
  for (const files of [[wide, small, small, small], [small, small, small, wide]]) {
    const batch = tools.call('read_batch', { files })
    const result = batch.results.find(item => item.path === 'src/wide.ts')
    assert.equal(result.content, single.content)
    assert.equal(result.batchTruncated, undefined)
    assert.deepEqual(batch.results.map(item => item.index), [0, 1, 2, 3])
    assert.ok(Buffer.byteLength(JSON.stringify(batch)) <= 48000)
  }
})

test('batch keeps the first bounded result when time runs out before redistribution', t => {
  const { repo, write } = makeSut(t)
  write('src/wide.ts', Array.from({ length: 400 }, () => 'x'.repeat(90)).join('\n'))
  let calls = 0
  const tools = createReadOnlyTools({ cwd: repo }, { clock: () => ++calls > 3 ? 60000 : 0 })
  const { rejected, results } = tools.call('read_batch', { files: [{ path: 'src/wide.ts', endLine: 250 }, { path: 'src/service.ts', endLine: 1 }] })
  assert.equal(rejected, 0)
  assert.deepEqual(results.map(item => item.status), ['ok', 'ok'])
  assert.equal(results[0].batchTruncated?.reason, 'shared_response_limit')
})

test('session read activity tolerates missing and partial audits', t => {
  const { repo, baseSha, instructionPaths } = makeSut(t)
  const session = prepareReadMcpSession('codex', { cwd: repo, baseSha, instructionPaths })
  t.after(session.cleanup)
  assert.equal(session.readActivity(), null)
  const tools = createReadOnlyTools(JSON.parse(readFileSync(session.configPath, 'utf8')))
  tools.call('read_file', { path: 'src/service.ts' })
  assert.throws(() => tools.call('read_file', { path: '.env' }))
  assert.throws(() => tools.call('private-tool-name', {}))
  tools.call('read_batch', { files: [{ path: 'src/service.ts' }, { path: '.env' }] })
  appendFileSync(session.auditPath, '{"tool":"read_fi')
  assert.deepEqual(session.readActivity(), { calls: 4, batchCalls: 1, batchItems: 2, rejectedItems: 1 })
  assert.doesNotMatch(readFileSync(session.auditPath, 'utf8'), /private-tool-name|\.env/)
  rmSync(session.auditPath)
  assert.equal(session.readActivity(), null)
})

test('planner reads only clean tracked development configuration without opening hidden directories',t=>{
  const {repo,write}=makeSut(t)
  write('src/.swcrc','{"jsc":{}}')
  write('.eslintrc.json','{"extends":["fixture"]}')
  write('.prettierrc','{"password":"example"}')
  git(repo,['add','src/.swcrc','.eslintrc.json','.prettierrc'])
  git(repo,['commit','-m','Fixture configuration'])
  const read=(path,options={},args={})=>createReadOnlyTools({cwd:repo,planning:true,...options}).call('read_file',{path,...args})
  assert.match(JSON.stringify(read('src/.swcrc')),/jsc/)
  assert.match(JSON.stringify(read('.eslintrc.json')),/fixture/)
  for(const path of ['.env','.npmrc','.prettierrc','.private/.swcrc','node_modules/.swcrc','src/.eslintrc.js'])assert.throws(()=>read(path))
  assert.throws(()=>read('src/.swcrc',{planning:false}))
  assert.throws(()=>read('src/.swcrc',{instructionPaths:['src']}))
  assert.throws(()=>read('src/.swcrc',{}, {ref:'base'}))
  write('src/.swcrc','local configuration')
  assert.throws(()=>read('src/.swcrc'))
})
