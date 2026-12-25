import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {crc32,deflateSync,gzipSync} from 'node:zlib'
import {digest as hash,safePath} from '../src/files.mjs'

const checker=resolve('scripts/privacy/check.py')
const historical='scripts/privacy/reviewed-history.json'
const policy='scripts/privacy/reviewed-media.json'
const marker='gh'+'p_'+'Q'.repeat(32)
const privatePath=['','home','fixture-private','project'].join('/')
const svg='<svg xmlns="http://www.w3.org/2000/svg"><title>Sample</title></svg>'

function makeSut(t,files={},media={}){
  const parent=mkdtempSync(join(tmpdir(),'factory-privacy-'))
  t.after(()=>rmSync(parent,{recursive:true,force:true}))
  const root=join(parent,'repo'),temp=join(parent,'receipts')
  mkdirSync(root);mkdirSync(temp)
  const env={...process.env,HOME:parent,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
    GIT_AUTHOR_NAME:'Fixture',GIT_COMMITTER_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',
    GIT_COMMITTER_EMAIL:'fixture@example.invalid',RUNNER_TEMP:temp}
  for(const key of Object.keys(env))if(key.startsWith('GIT_')&&!['GIT_CONFIG_NOSYSTEM','GIT_CONFIG_GLOBAL','GIT_AUTHOR_NAME','GIT_COMMITTER_NAME','GIT_AUTHOR_EMAIL','GIT_COMMITTER_EMAIL'].includes(key))delete env[key]
  delete env.FACTORY_PRIVACY_DENY_FILE
  for(const key of ['GITHUB_REF','GITHUB_OUTPUT','GITHUB_EVENT_NAME','FACTORY_EVENT_TAG','FACTORY_TAG_OBJECT'])delete env[key]
  function write(name,data){
    const path=join(root,name)
    mkdirSync(dirname(path),{recursive:true});writeFileSync(path,data)
    return path
  }
  function run(bin,args,extra={}){
    return spawnSync(bin,args,{cwd:root,env:{...env,...extra},maxBuffer:16*1024*1024,timeout:60000})
  }
  function command(bin,args,extra){
    const result=run(bin,args,extra)
    assert.equal(result.status,0,`${bin} fixture command failed`)
    return result.stdout
  }
  const git=(...args)=>command('git',args).toString().trim()
  function commit(message='Fixture change',extra={}){
    git('add','-A')
    command('git',['commit','-q','--allow-empty','-m',message],extra)
    env.GITHUB_SHA=git('rev-parse','HEAD')
    return env.GITHUB_SHA
  }
  function check(args,pass=true,extra={}){
    const result=run('python3',['-B',checker,...args],extra)
    if(!pass&&args[0]==='guest')assert.equal(result.stdout?.length,0)
    const output=String(result.stdout)+String(result.stderr)
    assert.ok(!output.includes(marker)&&!output.includes(privatePath)&&!output.includes(root))
    assert.equal(result.status,pass?0:1,output)
    if(!pass)assert.match(output,/^Distribution privacy check refused: [a-z-]+\s*$/)
    return output.trim()
  }
  function expectSourceRefusal(base,reason,...hiddenValues){
    const output=check(['source',base],false)
    for(const value of hiddenValues)assert.ok(!output.includes(value))
    assert.equal(output,`Distribution privacy check refused: ${reason}`)
  }
  function denyFileEnv(contents){
    const path=join(parent,'terms')
    writeFileSync(path,contents)
    return {FACTORY_PRIVACY_DENY_FILE:path}
  }
  function checkEvent(kind,payload,pass=true){
    const event=join(parent,'event.json')
    writeFileSync(event,JSON.stringify(payload))
    return check(['ci'],pass,{GITHUB_EVENT_PATH:event,GITHUB_EVENT_NAME:kind})
  }
  function checkPullRequest(baseSha,tipSha,pass=true){
    return checkEvent('pull_request',{
      pull_request:{base:{sha:baseSha},head:{sha:tipSha,ref:'topic'}}
    },pass)
  }
  git('init','-q','-b','main')
  write('.gitignore','dist/\n')
  write(historical,readFileSync(historical))
  write(policy,JSON.stringify(media))
  write('README.md','Public example <fixture@example.invalid>\n')
  for(const [name,data] of Object.entries(files))write(name,data)
  const base=commit('Public fixture')
  return {parent,root,temp,env,write,git,commit,check,expectSourceRefusal,checkEvent,checkPullRequest,denyFileEnv,command,base}
}

test('current distribution sources pass independently of personal Git history',t=>{
  const s=makeSut(t)
  const names=new Set([
    'scripts/privacy/check.py',policy,'tests/distribution-privacy.test.mjs',
    'src/workspace-dependencies.mjs','tests/independent-checks.test.mjs',
    'tests/workspace-dependencies.test.mjs','tests/factory-read-mcp.test.mjs',
    'tests/parity.test.mjs','docs/assets/sample-pr-review-report.html',
    'tests/local-integrations.test.mjs','tests/decisions.test.mjs',
    'tests/openai-compatible-provider.test.mjs','packaging/ubuntu/roles-smoke.sh',
    ...Object.keys(JSON.parse(readFileSync(policy,'utf8')))
  ])
  if(existsSync('.git')){
    const tracked=s.command('git',['-C',process.cwd(),'ls-files','--cached','-z']).toString('utf8').split('\0')
    assert.equal(tracked.pop(),'')
    assert.ok(tracked.includes('package.json'))
    for(const name of tracked)names.add(name)
  }else t.diagnostic('Source snapshot without Git metadata: checking the regression inputs and reviewed media only.')
  for(const name of names){
    const path=safePath(process.cwd(),name)
    assert.ok(lstatSync(path).isFile())
    s.write(name,readFileSync(path))
  }
  // Include tracked files even if a copied ignore rule would hide them in the fixture.
  s.git('add','--force','--','.')
  s.commit()
  s.check(['source','HEAD'])
})

test('the sealed history policy rejects drift even if the new policy is committed',t=>{
  const s=makeSut(t)
  s.write(historical,readFileSync(historical,'utf8')+'\n')
  s.expectSourceRefusal('HEAD','history-policy')
  s.commit()
  s.expectSourceRefusal('HEAD','history-policy')
})

test('historical permissions cannot leak from cached diff sides to other contexts',t=>{
  const s=makeSut(t)
  const ledger=JSON.parse(readFileSync(historical))
  const name='tests/factory-read-mcp.test.mjs'
  const oid=Object.keys(ledger.blobs[name])[0]
  const available=spawnSync('git',['--no-replace-objects','cat-file','-e',oid],{
    env:{...process.env,GIT_NO_LAZY_FETCH:'1'},stdio:'ignore'
  })
  if(available.status!==0)return t.skip('Historical objects unavailable in this snapshot')
  // Use real objects in one checker process so cache hits are observable.
  s.command('python3',['-B','-c',`
import os, sys
os.chdir(sys.argv[1])
sys.path.insert(0, 'scripts/privacy')
import check as c
from pathlib import Path
c.HISTORY = c.parse(Path(c.HISTORY_POLICY).read_bytes())
c.REVIEWED = c.parse(Path(c.POLICY).read_bytes())
def refused(reason, fn, *args):
    try:
        fn(*args)
    except c.Refusal as error:
        if str(error) == reason:
            return
    raise AssertionError(reason)
for name, objects in c.HISTORY['blobs'].items():
    reason = 'unreviewed-media' if name.endswith('.svg') else 'credential'
    for oid, entry in objects.items():
        for commit in entry['changes']:
            if c.check_blob(name, oid, commit) != entry['sha256']:
                raise AssertionError('digest')
        if entry.get('fixtureSpans'):
            start, stop = entry['fixtureSpans'][0]
            c.DENY = (c.blob(oid).decode()[start:stop].casefold(),)
            c.CACHE.clear()
            refused('local-deny-term', c.check_blob, name, oid, entry['changes'][0])
            c.DENY = ()
            c.check_blob(name, oid, entry['changes'][0])
        refused(reason, c.check_blob, name, oid)
        refused(reason, c.check_blob, name, oid, '0' * 40)
        refused(reason, c.check_blob, 'copy/' + name, oid, entry['changes'][0])
for commit in c.HISTORY['commits']:
    raw = c.git('cat-file', 'commit', commit).decode()
    c.inspect_git_metadata(raw, commit)
    refused('private-identifier', c.inspect_git_metadata, raw)
    refused('history-policy', c.inspect_git_metadata, raw + ' ', commit)
`,process.cwd()])
  const read=(kind,id)=>s.command('git',['--no-replace-objects','-C',process.cwd(),'cat-file',kind,id],{GIT_NO_LAZY_FETCH:'1'})
  const fixture=read('blob',oid)
  const diagram='docs/assets/pr-review-flow.svg'
  const image=read('blob',Object.keys(ledger.blobs[diagram])[0])
  for(const [path,bytes,reason] of [
    [name,fixture,'credential'],['tests/copy.test.mjs',fixture,'credential'],
    [name,fixture+'\n','credential'],[name,fixture+marker,'credential'],
    [diagram,image,'unreviewed-media'],[diagram,image+'\n','unreviewed-media']
  ]){
    const base=s.git('rev-parse','HEAD')
    s.write(path,bytes)
    s.commit()
    rmSync(join(s.root,path))
    s.commit()
    s.expectSourceRefusal(base,reason)
  }
  const trailer=read('commit',Object.keys(ledger.commits)[0]).toString().trimEnd().split('\n').at(-1)
  s.git('tag','-a','fixture-history','-m',trailer)
  assert.equal(s.check(['source','HEAD','fixture-history'],false),'Distribution privacy check refused: private-identifier')
  const base=s.git('rev-parse','HEAD')
  s.commit('New message\n\n'+trailer)
  s.expectSourceRefusal(base,'private-identifier')
})

test('published examples are scoped to their exact contexts and local terms still win',t=>{
  const config='npm_'+'config_userconfig'
  const fixture='.codex/skills/repo-worktree/secret-example.md'
  const url='https://operator:'+'fixture-secret'+'@ci.example/run/42'
  const id=['3b31af05','e68b','44e0','bedf','e3be465b11b8'].join('-')
  const source='src/workspace-dependencies.mjs',reader='tests/factory-read-mcp.test.mjs'
  const parity='tests/parity.test.mjs',report='docs/assets/sample-pr-review-report.html'
  const files={
    [source]:`${config}:'/dev/null', npm_${'config_globalconfig'}:'empty', npm_${'config_ignore_scripts'}:'true'`,
    'tests/independent-checks.test.mjs':`assert.notEqual(env.${config},env.npm_${'config_globalconfig'})`,
    'tests/workspace-dependencies.test.mjs':`assert.equal(input.env.${config},'/dev/null')`,
    [reader]:`const secret = '${fixture}'`,[parity]:`reference:'${url}'`,
    [report]:`data-id="${id}" href="http://127.0.0.1:4328/?activity=${id}&amp;finding=sample"`
  }
  const s=makeSut(t,files)
  s.check(['source','-'])
  assert.equal(s.check(['source','HEAD'],false,s.denyFileEnv(id)),'Distribution privacy check refused: local-deny-term')
  for(const [name,data,reason] of [
    [source,`${config}:'${'npm_'+'Q'.repeat(36)}'`,'credential'],
    [source,`${config}Extra:'value'`,'credential'],
    [reader,files[reader].replace(fixture,fixture+'.other'),'credential'],
    [parity,`reference:'${url.replace('fixture-secret','changed-value')}'`,'private-reference'],
    [report,files[report].replaceAll(id,id.slice(0,-1)+'9'),'private-reference'],
    [report,`unrelated ${id}`,'private-reference'],
    [report,files[report]+' '+['person','private.invalid'].join('@'),'private-identifier'],
    ['other.txt',files[source],'credential'],['other.txt',files[reader],'credential'],
    ['tests/other.test.mjs',files[parity],'private-reference'],['other.txt',files[report],'private-reference']
  ]){
    s.write(name,data);s.commit()
    assert.equal(s.check(['source','HEAD'],false),`Distribution privacy check refused: ${reason}`)
    s.write(name,files[name]??'public')
  }
})

test('Factory credential assignments are refused while public references remain valid',t=>{
  const key='ENGINEER_FACTORY_OPENAI_API_KEY',binding='EF_CONNECTION_DEMO'
  const names=[key,binding,'OPENAI_DECISIONS_API_KEY','GH_TOKEN','GITHUB_TOKEN',
    'JIRA_TOKEN','CODEX_API_KEY','OPENAI_API_KEY']
  const provider='tests/openai-compatible-provider.test.mjs'
  const assignment=`  process.env.${key} = `
  const examples=assignment+"'synthetic-key'\n"+assignment+'secret\n'
  const references=[...names.flatMap(name=>[`process.env.${name}`,`${name}=`,`${name}=""`]),
    JSON.stringify({apiKeyEnv:key,tokenEnv:binding})].join('\n')
  const s=makeSut(t,{[provider]:examples,'notes.txt':references})
  s.check(['source','-'])
  const value='Q'.repeat(32)
  const refusal='Distribution privacy check refused: credential'
  // Each range contains one assignment in its commit message and a public tree.
  for(const name of names){
    s.commit(`${name}=${value}`)
    s.expectSourceRefusal('HEAD~1','credential',value)
  }
  s.check(['source','HEAD'])
  for(const name of names){
    for(const data of [`${name}=${value}`,`${name} = '${value}'`,JSON.stringify({[name]:value}),`process.env["${name}"] = "${value}"`]){
      s.write('notes.txt',data);s.commit()
      s.expectSourceRefusal('HEAD','credential',value)
    }
  }
  s.write('notes.txt',references)
  s.write(provider,assignment+"'synthetic-other'\n");s.commit()
  assert.equal(s.check(['source','HEAD'],false),refusal)
  s.write(provider,examples);s.write('tests/other.test.mjs',examples);s.commit()
  assert.equal(s.check(['source','HEAD'],false),refusal)
})

function expectMessageAndFileRefusals(s,file,cases,...hiddenValues){
  // Keep the tree public while checking each message in its own outgoing range.
  for(const [data,reason] of cases){
    s.commit(data)
    s.expectSourceRefusal('HEAD~1',reason,...hiddenValues)
  }
  s.check(['source','HEAD'])
  for(const [data,reason] of cases){
    s.write(file,data);s.commit()
    s.expectSourceRefusal('HEAD',reason,...hiddenValues)
  }
}

test('empty assignments do not consume adjacent field names in files or commit messages',t=>{
  const lines=[
    'refresh_token=', 'refresh_token = ""',
    'idToken=', 'identityToken=',
    'authToken:', '  "refresh_token": ""',
    'refresh_token=', 'public_setting = ""',
    'refresh_token=', 'public_setting=""',
    'idToken'+'=', "  another_public_setting=''",
    'authToken=', 'public_setting= `public`'
  ]
  for(const newline of ['\n','\r\n']){
    const s=makeSut(t)
    const references=lines.join(newline)
    // Preserve CRLF in the commit object as well as the file.
    s.git('commit','-q','--allow-empty','--cleanup=verbatim','-m',references)
    assert.ok(s.git('cat-file','commit','HEAD').endsWith(references))
    s.check(['source','HEAD~1'])
    s.write('notes.txt',references);s.commit()
    s.check(['source','HEAD'])
  }
})

test('multiline authentication values are refused in files and commit messages',t=>{
  const s=makeSut(t)
  const value='Q7'.repeat(16)
  const minimum=value.slice(0,12)
  const cases=[
    `authToken=\n${minimum}`,
    `refresh_token=\n${minimum}=`,
    `refresh_token=\n${minimum}="`,
    `refresh_token=\r\n${minimum}==`,
    `{\n  "idToken":\n    "${minimum}"\n}`,
    `{\n  "idToken":\n    "${value}"\n}`,
    `authToken =\r\n\t'${value}!'`,
    `refresh_token:\n  ${value}`,
    `refresh_token=\n${value}==`,
    `refresh_token=\nrefresh_token = ${value}`
  ]
  expectMessageAndFileRefusals(s,'notes.txt',cases.map(data=>[data,'credential']),value,minimum)
})

test('opaque authentication fields are refused in plain text and JSON across Git inputs',t=>{
  const fields=['refresh_token','idToken','authToken','session-token','identityToken','apiSecret','credential','signature']
  const references=[
    ...fields.flatMap(field=>[field,`${field}=`,`${field} = ""`,`${field}=[redacted]`,
      JSON.stringify({[field]:'[redacted]'}),JSON.stringify({[field]:''})]),
    'const token = connector.tokenEnv ? process.env[connector.tokenEnv] : null',
    'const apiKey=saved.apiKeyEnv ? process.env[saved.apiKeyEnv] : null',
    'const signature=JSON.stringify(publicData)',
    "headers: {'X-Engineer-Token': session.token}"
  ].join('\n')
  const s=makeSut(t,{'notes.txt':references})
  s.check(['source','-'])
  const value='Q7'.repeat(16)
  const cases=fields.flatMap(field=>[`${field}=${value}`,JSON.stringify({[field]:value})])
  cases.push(`AUTH_TOKEN : ${value}`,`refreshToken = '${value}!'`,JSON.stringify({idToken:value+'!'}))
  expectMessageAndFileRefusals(s,'notes.txt',cases.map(data=>[data,'credential']),value)
})

test('credential options and URL parameters are refused in files and commit messages',t=>{
  const url='https://example.invalid/spec'
  const references=['--token','--password','--api-key','--token [redacted]',
    '--password\t"[redacted]"',`${url}?key=`,`${url}?view=full&auth=`,`${url}#auth=`,
    `${url}?key=[redacted]`,`${url}#auth=[redacted]`,`${url}?view=public#section`,
    'postgresql://127.0.0.1/db','db+v2.1-test://server/path/@public'].join('\n')
  const s=makeSut(t,{'notes.txt':references})
  s.check(['source','-'])
  const value='Q'.repeat(32)
  const minimum='X'.repeat(8)
  const login=`fixture:${value}@`
  const cases=[
    ...[
      `tool --token ${minimum}`,`${url}#auth=${minimum}`,
      `tool --token ${value}`,`tool --password\t${value}`,`tool --api-key "${value}"`,
      `tool --clientSecret '${value}'`,`tool -token=${value}`,`tool --access-token:${value}`,
      `${url}?key=${value}`,`${url}?view=full&auth=${value}`,`${url}#auth=${value}`,
      `${url}#access_token=${value}`,`${url}?API-Key=${value}`,`${url}?signature=${value}`,
      `${url}?refresh_token=${value}`,`${url}?key='${value}'`,`${url}#AUTH = ${value}`
    ].map(data=>[data,'credential']),
    [`postgresql://${login}127.0.0.1/db`,'private-reference'],
    [`db+v2.1-test://${login}server/db`,'private-reference'],
    [`REDIS://${login}cache:6379/0`,'private-reference']
  ]
  expectMessageAndFileRefusals(s,'notes.txt',cases,value,minimum)
})

test('HTTP Basic credentials are refused in files and commit messages without exposing values',t=>{
  const header='Authorization: Basic'
  const references=[header,'Basic authentication', 'WWW-Authenticate: Basic realm="public"',
    'headers: {Authorization: authorizationValue}', 'Proxy-Authorization: Basic'].join('\n')
  const s=makeSut(t,{'notes.txt':references})
  const value=Buffer.from('fixture:sample').toString('base64')
  const short=Buffer.from('a:b').toString('base64')
  s.check(['source','-'])
  s.commit(`${header} ${value}`)
  s.expectSourceRefusal(s.base,'credential',value)
  s.check(['source','HEAD'])
  for(const data of [
    `Request headers\r\n${header} ${value}\r\n`,
    `aUtHoRiZaTiOn :\tbAsIc\t${short}`,
    `Proxy-Authorization: Basic ${value}`,
    JSON.stringify({Authorization:`Basic ${value}`}),
    `authorization = 'Basic ${value}'`
  ]){
    s.write('notes.txt',data);s.commit()
    s.expectSourceRefusal('HEAD','credential',value,short)
  }
})

test('raw Factory session headers are refused in files and commit messages',t=>{
  const reference="headers: {'X-Engineer-Token': session.token}"
  const s=makeSut(t,{'notes.txt':reference})
  const value='aB'.repeat(32)
  s.check(['source','-'])
  s.commit(`X-Engineer-Token: ${value}`)
  s.expectSourceRefusal(s.base,'credential',value)
  s.check(['source','HEAD'])
  s.write('notes.txt',`Request headers\r\nx-EnGiNeEr-ToKeN:\t${value}\r\n`)
  s.commit()
  s.expectSourceRefusal('HEAD','credential',value)
})

test('authentication fixture exceptions require the published context and value',t=>{
  const gh='GH_TOKEN',github='GITHUB_TOKEN',key='OPENAI_DECISIONS_API_KEY'
  const jira='JIRA_TOKEN',codex='CODEX_API_KEY'
  const local='tests/local-integrations.test.mjs',decisions='tests/decisions.test.mjs'
  const smoke='packaging/ubuntu/roles-smoke.sh'
  const files={
    [local]:`{other:1,PATH:process.env.PATH,${jira}:'jira-secret',${gh}:'gh-secret',SSH_AUTH_SOCK:1,`+
      `${key}:'decision-secret',${codex}:'separate-key'}\n`+
      `{other:1,${gh}:'private',${github}:'private',next:1}`,
    [decisions]:`makeSut(t, undefined, { ${key}: key })`,
    [smoke]:`executorEnvironment({${gh}:1,SSH_AUTH_SOCK:1,GIT_ASKPASS:1},process.env.HOME)`
  }
  const s=makeSut(t,files)
  s.check(['source','-'])
  assert.equal(s.check(['source','HEAD'],false,s.denyFileEnv('decision-secret')),'Distribution privacy check refused: local-deny-term')
  for(const [name,data] of [
    [local,files[local].replace('jira-secret','changed')],
    [local,files[local].replace('separate-key','changed')],
    [local,files[local].replace('PATH:process.env.PATH','PATH:other')],
    [local,files[local].replace('gh-secret','changed')],
    [local,files[local].replace('decision-secret','changed')],
    [local,files[local].replace(`${github}:'private'`,`${github}:'changed'`)],
    [decisions,files[decisions].replace(': key',': changed')],
    [smoke,files[smoke].replace(`${gh}:1`,`${gh}:2`)],
    ['tests/other.test.mjs',files[local]],['notes.txt',files[decisions]]
  ]){
    s.write(name,data);s.commit()
    assert.equal(s.check(['source','HEAD'],false),'Distribution privacy check refused: credential')
    s.write(name,files[name]??'public')
  }
})

test('quoted credentials containing punctuation are refused without disclosing the value',t=>{
  const fields=['password','passwd','client_secret','apiKey','access_token','refresh_token','secret','token']
  const s=makeSut(t,{'notes.txt':fields.map(field=>`${field} = ""`).join('\n')})
  s.check(['source','-'])
  const letters='Q'.repeat(16)
  for(const [field,value] of [
    ['password',letters+'!'+letters],['passwd','four"'+letters],
    ['client_secret',letters+' #$%'+letters],['apiKey','four\\'+letters],
    ...fields.slice(4).map(field=>[field,letters+'!'+letters])
  ]){
    for(const data of [JSON.stringify({[field]:value}),`${field} = '${value}'`]){
      s.write('notes.txt',data);s.commit()
      const output=s.check(['source','HEAD'],false)
      assert.equal(output,'Distribution privacy check refused: credential')
      assert.ok(!output.includes(letters))
    }
  }
})

test('private filenames are refused by component even with neutral contents',t=>{
  const s=makeSut(t,{
    'docs/credentials-guide.md':'public','docs/secrets-guide.md':'public',
    'docs/environment.md':'public','docs/sample.env':'public',
    'docs/config.toml.example':'public','docs/hosts.yml.example':'public'
  })
  s.check(['source','-'])
  for(const name of [
    '.credentials.json','credentials.csv','nested/.CrEdEnTiAlS.backup.json',
    'nested/CREDENTIALS','nested/credentials.ini/entry.txt','nested/credential/value.txt',
    'nested/secrets.json','nested/secrets/value.txt','nested/.SeCrEtS.backup.json',
    'nested/SECRET/value.txt','nested/.envrc','nested/.EnVProduction',
    'nested/.env.local','nested/.envrc.d/value.txt','nested/config.toml','nested/GitHub/HOSTS.YML'
  ]){
    s.write(name,'neutral');s.commit()
    assert.equal(s.check(['source','HEAD'],false),'Distribution privacy check refused: sensitive-file')
    rmSync(join(s.root,name))
  }
})

test('distribution scans intermediate and deleted blobs and redacts diagnostics',t=>{
  const s=makeSut(t)
  s.check(['source','-'])
  s.write('discarded.txt',marker)
  const added=s.commit()
  rmSync(join(s.root,'discarded.txt'));s.commit()
  const refusal='Distribution privacy check refused: credential'
  assert.equal(s.check(['source',s.base],false),refusal)
  // Only the deletion is outgoing. Its old blob must still be inspected.
  assert.equal(s.check(['source',added],false),refusal)
  s.check(['source','HEAD'])
  s.check(['source','missing-ref'],false)
  s.check(['source','--all'],false)
})

test('merge ancestry and commit metadata are checked even with a clean final tree',t=>{
  const s=makeSut(t)
  s.git('checkout','-q','-b','side')
  s.commit(marker)
  s.git('checkout','-q','main');s.commit()
  s.git('merge','-q','--no-ff','side','-m','Merge fixture')
  s.check(['source',s.base],false)
  const before=s.git('rev-parse','HEAD')
  s.commit('Fixture author',{GIT_AUTHOR_EMAIL:['person','private.invalid'].join('@')})
  s.check(['source',before],false)
})

test('commits keep contributor addresses while files, messages, names and tags stay checked',t=>{
  const s=makeSut(t)
  const address=['contributor','mail.fixture.dev'].join('@')
  const refusal='Distribution privacy check refused: private-identifier'
  const refuse=env=>{
    const output=s.check(['source','HEAD~1'],false,env)
    assert.ok(!output.includes(address))
    return output
  }
  s.commit('Contributor change',{GIT_AUTHOR_EMAIL:address,GIT_COMMITTER_EMAIL:address})
  s.check(['source','HEAD~1'])
  const deny=join(s.parent,'deny.txt');writeFileSync(deny,address+'\n',{mode:0o600})
  assert.equal(refuse({FACTORY_PRIVACY_DENY_FILE:deny}),'Distribution privacy check refused: local-deny-term')
  s.git('tag','-a','fixture-release','-m','Public annotation')
  s.check(['source','HEAD~1','refs/tags/fixture-release'])
  s.commit(`Contact ${address}`)
  assert.equal(refuse(),refusal)
  s.commit('Address as a name',{GIT_AUTHOR_NAME:address})
  assert.equal(refuse(),refusal)
  for(const domain of ['machine.local','build.internal','host.lan','localhost.localdomain']){
    s.commit('Local identity',{GIT_AUTHOR_EMAIL:['fixture-user',domain].join('@')})
    assert.equal(refuse(),refusal)
  }
  s.write('notes.txt',address);s.commit()
  assert.equal(refuse(),refusal)
})

test('Git identities refuse single-label hostnames',t=>{
  const s=makeSut(t)
  const local=['fixture-user','fixture-machine'].join('@')
  const refusal='Distribution privacy check refused: private-identifier'
  s.commit('Public attribution',{
    GIT_AUTHOR_EMAIL:'fixture@users.noreply.github.com',
    GIT_COMMITTER_EMAIL:'noreply@github.com'
  })
  s.check(['source',s.base])
  for(const field of ['GIT_AUTHOR_EMAIL','GIT_COMMITTER_EMAIL']){
    s.commit('Fixture identity',{[field]:local})
    const output=s.check(['source','HEAD~1'],false)
    assert.equal(output,refusal)
    assert.ok(!output.includes(local))
  }
  // Header-like prose is not a structured Git identity.
  s.commit(`Public example\n\nauthor Fixture <${local}>`)
  s.check(['source','HEAD~1'])
})

test('final tree, local terms, sensitive names and shallow histories fail closed',t=>{
  const s=makeSut(t)
  s.write('notes.txt',privatePath);s.commit()
  s.check(['source','HEAD'],false)
  s.write('notes.txt','neutral-label');s.commit()
  const output=s.check(['source','HEAD'],false,s.denyFileEnv('NEUTRAL-LABEL\n'))
  assert.ok(!output.toLowerCase().includes('neutral-label'))
  s.check(['source','HEAD'],false,{FACTORY_PRIVACY_DENY_FILE:join(s.root,'notes.txt')})
  s.check(['source','HEAD'],false,{FACTORY_PRIVACY_DENY_FILE:join(s.parent,'missing')})
  s.write('nested/.env.local','fixture');s.commit()
  s.check(['source','HEAD'],false)
  rmSync(join(s.root,'nested/.env.local'));s.commit()
  s.write('.git/shallow',s.env.GITHUB_SHA+'\n')
  s.check(['source','-'],false)
})

test('public attribution and approved SVG pass while visual changes and metadata fail',t=>{
  const s=makeSut(t,{'docs/sample.svg':svg,'authors.txt':'Contributors <fixture@users.noreply.github.com>'},{'docs/sample.svg':hash(svg)})
  s.check(['source','-'])
  s.write('docs/sample.svg',svg.replace('Sample','Changed'));s.commit()
  s.check(['source','HEAD'],false)
  const unsafe=svg.replace('Sample',privatePath)
  s.write('docs/sample.svg',unsafe);s.write(policy,JSON.stringify({'docs/sample.svg':hash(unsafe)}));s.commit()
  s.check(['source','HEAD'],false)
  s.write('docs/sample.svg',svg);s.write(policy,JSON.stringify({'docs/sample.svg':hash(svg)}));s.commit()
  s.write('docs/unreviewed.png',Buffer.from([137,80,78,71]));s.commit()
  s.check(['source','HEAD'],false)
})

test('a local media policy cannot authorize different SVG bytes committed to HEAD',t=>{
  const name='docs/sample.svg'
  const reviewed={[name]:hash(svg)}
  const changed=svg.replace('Sample','Changed')
  const changedHash=hash(changed)
  const s=makeSut(t,{[name]:svg},reviewed)
  s.check(['source','HEAD'])
  // Equivalent JSON still differs from the exact policy bytes in HEAD.
  s.write(policy,JSON.stringify(reviewed,null,2))
  s.expectSourceRefusal('HEAD','media-policy-drift',reviewed[name])
  s.write(policy,JSON.stringify(reviewed))
  s.write(name,changed);s.commit()
  // Leave the replacement hash outside Git so only the checked-out policy differs.
  s.write(policy,JSON.stringify({[name]:changedHash}))
  s.expectSourceRefusal('HEAD','media-policy-drift',changedHash)
  s.write(policy,JSON.stringify(reviewed))
  s.expectSourceRefusal('HEAD','unreviewed-media',changedHash)
  s.write(name,svg);s.commit()
  s.check(['source','HEAD'])
})

test('matching media hashes reach format and metadata checks',t=>{
  function inspect(extension,data,reason,denyTerm){
    const name='docs/example.'+extension
    const s=makeSut(t,{[name]:data},{[name]:hash(data)})
    const env=denyTerm?s.denyFileEnv(denyTerm):{}
    const result=s.check(['source','HEAD'],!reason,env)
    if(reason)assert.equal(result,`Distribution privacy check refused: ${reason}`)
  }
  function word(value,little=false){
    const bytes=Buffer.alloc(4)
    if(little)bytes.writeUInt32LE(value)
    else bytes.writeUInt32BE(value)
    return bytes
  }
  function pngChunk(kind,body=Buffer.alloc(0)){
    const payload=Buffer.concat([Buffer.from(kind),body])
    return Buffer.concat([word(body.length),payload,word(crc32(payload))])
  }
  const png=(...metadata)=>Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),
    pngChunk('IHDR',Buffer.from('00000001000000010806000000','hex')),
    ...metadata,pngChunk('IDAT',deflateSync(Buffer.alloc(5))),pngChunk('IEND')
  ])
  inspect('png',png())
  inspect('png',png(pngChunk('tEXt',Buffer.from('Comment\0'+privatePath))),'private-reference')
  inspect('png',png(pngChunk('eXIf',Buffer.from('fixture'))),'unsupported-media-metadata')
  const damaged=png();damaged[damaged.length-1]^=1
  inspect('png',damaged,'invalid-media')

  const webp=Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==','base64')
  inspect('webp',webp)
  for(const tag of ['EXIF','XMP ']){
    const tagged=Buffer.concat([webp,Buffer.from(tag),word(4,true),Buffer.from('test')])
    tagged.writeUInt32LE(tagged.length-8,4)
    inspect('webp',tagged,'unsupported-media-metadata')
  }
  inspect('webp',webp.subarray(0,-1),'invalid-media')

  const gif=Buffer.from('47494638396101000100800000000000ffffff2c00000000010001000002024401003b','hex')
  inspect('gif',gif)
  const comment=(...parts)=>Buffer.concat([
    gif.subarray(0,-1),Buffer.from([0x21,0xfe]),
    ...parts.flatMap(part=>[Buffer.from([Buffer.byteLength(part)]),Buffer.from(part)]),
    Buffer.from([0,0x3b])
  ])
  inspect('gif',comment('Public ','example'))
  inspect('gif',comment(privatePath),'private-reference')
  inspect('gif',comment(privatePath.slice(0,5),privatePath.slice(5)),'private-reference')
  inspect('gif',comment(marker.slice(0,2),marker.slice(2)),'credential')
  inspect('gif',comment('neutral-','label'),'local-deny-term','NEUTRAL-LABEL')
  const animation=Buffer.from('21ff0b4e45545343415045322e30030100000021f9040000000000','hex')
  inspect('gif',Buffer.concat([gif.subarray(0,19),animation,gif.subarray(19,-1),gif.subarray(19)]))
  inspect('gif',Buffer.concat([gif.subarray(0,-1),Buffer.from([0x21,0xfe,5,65,0,0x3b])]),'invalid-media')
  inspect('gif',Buffer.concat([gif.subarray(0,-1),Buffer.from([0x21,0xfe,1,65,0x3b])]),'invalid-media')
  inspect('gif',Buffer.concat([gif,Buffer.from([0x3b])]),'invalid-media')
  inspect('gif',gif.subarray(0,-1),'invalid-media')

  // Minimal ISO media boxes exercise the metadata policy without a video encoder.
  const box=(kind,body=Buffer.alloc(0))=>Buffer.concat([word(body.length+8),Buffer.from(kind),body])
  const ftyp=box('ftyp',Buffer.concat([Buffer.from('isom'),word(512),Buffer.from('isomiso2')]))
  const movie=metadata=>Buffer.concat([ftyp,box('moov',metadata),box('mdat')])
  inspect('mp4',movie())
  const titleTag=Buffer.from('\xa9nam','latin1')
  function title(value,format=1){
    const data=box('data',Buffer.concat([word(format),word(0),Buffer.from(value)]))
    const items=box('ilst',box(titleTag,data))
    return movie(box('udta',box('meta',Buffer.concat([word(0),items]))))
  }
  inspect('mp4',title('Public'),undefined,'QZ')
  inspect('mp4',title('QzRx'),'local-deny-term','qzrx')
  inspect('mp4',title('Qz'),'local-deny-term','QZ')
  inspect('mp4',title('Éx'),'local-deny-term','éX')
  inspect('mp4',title(Buffer.from('Qz','utf16le').swap16(),2),'local-deny-term','qz')
  inspect('mp4',title(Buffer.from([0xff,0xfe,81,0,122,0]),2),'local-deny-term','qz')
  inspect('mp4',title('OK',13),'unsupported-media-metadata')
  inspect('mp4',title(Buffer.from([0xff])),'unsupported-media-metadata')
  const legacy=box(titleTag,Buffer.from([0,2,0,0,81,122]))
  inspect('mp4',movie(box('udta',legacy)),'local-deny-term','qz')
  inspect('mp4',movie(box('udta',legacy.subarray(0,-1))),'invalid-media')
  const handler=box('hdlr',Buffer.concat([Buffer.alloc(24),Buffer.from('Qz\0')]))
  inspect('mp4',movie(box('trak',box('mdia',handler))),'local-deny-term','qz')
  inspect('mp4',movie(box('udta',Buffer.from('com.apple.quicktime.location'))),'location-metadata')
  inspect('mp4',movie(box('udta',Buffer.from(privatePath,'utf16le'))),'private-reference')
  inspect('mp4',Buffer.concat([ftyp,box('moov')]),'invalid-media')
})

test('connection URLs refuse private destinations without user information across schemes',t=>{
  const schemes=['https','postgresql','REDIS','db+v2.1-test']
  const internal=['service','internal'].join('.')
  const address=[192,168,42,7].join('.')
  const allowed=schemes.flatMap(scheme=>[
    `${scheme}://127.0.0.1:5432/db`,`${scheme}://example.invalid/db`,
    `${scheme}://${internal}.example/db`,`${scheme}://service.internal-tools.example/db`,
    `${scheme}://example.invalid/${internal}/${address}`
  ])
  const s=makeSut(t,{'links.md':allowed.join('\n')})
  s.check(['source','-'])
  const cases=schemes.flatMap(scheme=>[
    [`${scheme}://${internal}?view=public`,'private-reference'],
    [`${scheme}://${address}:5432/db`,'private-reference']
  ])
  expectMessageAndFileRefusals(s,'links.md',cases,internal,address)
})

test('private hostnames are recognized at URL and markup boundaries',t=>{
  const url=suffix=>'https://'+'service.'+suffix
  const allowed=['internal.example','internal-tools.example','localized.example','corporate.example','language.example']
  const s=makeSut(t,{'links.md':allowed.map(url).join('\n')})
  s.check(['source','-'])
  for(const link of [`[service](${url('internal')})`,`${url('corp')}?view=public`,`${url('lan')}#section`,
    `<${url('local')}>`,`\`${url('INTERNAL')}\``,`${url('local')}.`,`${url('corp')}:443/path`]){
    s.write('links.md',link);s.commit()
    assert.equal(s.check(['source','HEAD'],false),'Distribution privacy check refused: private-reference')
  }
})

test('private endpoints, unsupported binaries and symlinks are refused',t=>{
  const s=makeSut(t)
  for(const data of ['https://'+'service'+'.internal/path',Buffer.from([1,0,2]),'https://'+'person:sample'+'@host.invalid/path']){
    s.write('input.txt',data);s.commit();s.check(['source','HEAD'],false)
  }
  rmSync(join(s.root,'input.txt'));symlinkSync('README.md',join(s.root,'input.txt'));s.commit()
  s.check(['source','HEAD'],false)
})

test('Git tar and gzip require exact checked tree, prefix and complete archive',t=>{
  const s=makeSut(t)
  const archive=s.command('git',['archive','--format=tar','--prefix=source/','HEAD'])
  const file=join(s.parent,'source.tar')
  const check=pass=>s.check(['tar','HEAD',file,'source/'],pass)
  writeFileSync(file,archive);check(true)
  writeFileSync(file,gzipSync(archive));check(true)
  writeFileSync(file,archive.subarray(0,archive.length-1));check(false)
  writeFileSync(file,Buffer.concat([archive,archive]));check(false)
  const altered=Buffer.from(archive);altered.write('../outside',0);writeFileSync(file,altered);check(false)
  s.check(['tar','HEAD',file,'../'],false)
})

test('Git archives require the original blob bytes even with export-subst',t=>{
  const s=makeSut(t,{'nested/note.txt':'Public text\n','empty.txt':''})
  const file=join(s.parent,'source.tar')
  function inspect(prefix,expanded){
    const archive=s.command('git',['archive','--format=tar','--prefix='+prefix,'HEAD'])
    assert.equal(archive.includes(marker),expanded)
    for(const data of [archive,gzipSync(archive)]){
      writeFileSync(file,data)
      const result=s.check(['tar','HEAD',file,...(prefix?[prefix]:[])],!expanded)
      if(expanded)assert.equal(result,'Distribution privacy check refused: archive-content')
    }
  }
  for(const prefix of ['','source/'])inspect(prefix,false)
  s.write('.gitattributes','note.txt export-subst\n')
  s.write('nested/note.txt','$Format:%s$\n')
  s.commit(marker)
  // The original blob passes. Only the exported member contains the commit subject.
  s.check(['source','HEAD'])
  for(const prefix of ['','source/'])inspect(prefix,true)
})

test('local HEAD checks the selected branch while detached and explicit commits remain usable',t=>{
  const s=makeSut(t)
  const term='restricted-label',branch='topic/'+term
  const ref='refs/heads/'+branch
  const env=s.denyFileEnv(ref.toUpperCase())
  s.check(['source','-','HEAD'],true,env)
  s.git('checkout','-q','-b',branch)
  for(const args of [['source','-'],['source','-','HEAD'],['source','-',ref]]){
    const output=s.check(args,false,env)
    assert.equal(output,'Distribution privacy check refused: local-deny-term')
    assert.ok(!output.includes(term))
  }
  s.check(['source','-',s.base],true,env)
  s.check(['source','-','refs/heads/main'],true,env)
  s.git('checkout','-q','--detach',s.base)
  s.check(['source','-'],true,env)
  s.check(['source','-','HEAD'],true,env)
})

test('local and CI checks inspect tag names, taggers and nested annotations',t=>{
  const s=makeSut(t)
  const annotate=(name,message,target='HEAD',extra={})=>s.command('git',['tag','-a','-m',message,name,target],extra)
  function check(name,reason){
    const ref='refs/tags/'+name
    const local=s.check(['source','-',ref],!reason)
    const ci=s.checkEvent('push',{ref,before:'0'.repeat(40),after:s.base},!reason)
    if(reason){
      assert.equal(local,`Distribution privacy check refused: ${reason}`)
      assert.equal(ci,local)
    }
  }
  s.git('tag','lightweight');check('lightweight')
  annotate('release','Public release');check('release')
  annotate('outer','Public annotation','refs/tags/release');check('outer')
  annotate('message',marker);check('message','credential')
  annotate('nested','Public annotation','refs/tags/message');check('nested','credential')
  annotate('identity','Public annotation','HEAD',{GIT_COMMITTER_EMAIL:['person','private.invalid'].join('@')})
  check('identity','private-identifier')
  annotate('local-identity','Public annotation','HEAD',{GIT_COMMITTER_EMAIL:['fixture-user','fixture-machine'].join('@')})
  check('local-identity','private-identifier')
  annotate('public-identity','Public annotation','HEAD',{GIT_COMMITTER_EMAIL:'fixture@users.noreply.github.com'})
  check('public-identity')
  s.git('tag',marker);check(marker,'credential')
  const object=s.git('rev-parse','refs/tags/message')
  assert.equal(s.check(['source',s.base,object],false),'Distribution privacy check refused: credential')
  let target='HEAD'
  for(let depth=1;depth<=17;depth++){
    annotate('layer-'+depth,'Public annotation',target)
    target='refs/tags/layer-'+depth
  }
  check('layer-16');check('layer-17','tag-depth')
  const tip=s.commit()
  const mismatch=s.checkEvent('push',{ref:'refs/tags/release',before:'0'.repeat(40),after:tip},false)
  assert.equal(mismatch,'Distribution privacy check refused: event-tag')
})

test('CI binds the original annotated object even after checkout replaces the local tag',t=>{
  const s=makeSut(t),ref='refs/tags/release',before='0'.repeat(40)
  const annotate=(name,message,target='HEAD')=>s.git('tag','-a','-m',message,name,target)
  annotate('inner','Public inner')
  annotate('release','Public outer','refs/tags/inner')
  const after=s.git('rev-parse',ref)
  s.git('update-ref','refs/factory/event-tag',after)
  s.git('update-ref',ref,s.base)
  Object.assign(s.env,{GITHUB_REF:ref,FACTORY_EVENT_TAG:'refs/factory/event-tag',GITHUB_OUTPUT:join(s.parent,'outputs')})
  const push=(extra={},pass=true)=>s.checkEvent('push',{ref,before,after,...extra},pass)
  push()
  assert.equal(readFileSync(s.env.GITHUB_OUTPUT,'utf8'),'tag_object='+after+'\n')
  assert.equal(push({deleted:true},false),'Distribution privacy check refused: event-range')
  assert.equal(push({after:'f'.repeat(40)},false),'Distribution privacy check refused: event-tag')
  assert.equal(push({ref:'refs/tags/other'},false),'Distribution privacy check refused: event-ref')
  annotate('other','Same commit')
  const other=s.git('rev-parse','refs/tags/other')
  s.git('update-ref','refs/factory/event-tag',other)
  assert.equal(push({},false),'Distribution privacy check refused: event-tag')
  assert.equal(push({after:other},false),'Distribution privacy check refused: event-tag')
  s.git('update-ref','-d','refs/factory/event-tag')
  assert.equal(push({},false),'Distribution privacy check refused: tool-failed')
  assert.equal(readFileSync(s.env.GITHUB_OUTPUT,'utf8'),'tag_object='+after+'\n')
})

test('CI refuses a lightweight tag replaced by an annotation on the same commit',t=>{
  const s=makeSut(t),ref='refs/tags/release',preserved='refs/factory/event-tag'
  const event={ref,before:'0'.repeat(40),after:s.base}
  Object.assign(s.env,{GITHUB_REF:ref,FACTORY_EVENT_TAG:preserved,GITHUB_OUTPUT:join(s.parent,'outputs')})
  s.git('tag','release')
  s.git('update-ref',preserved,s.base)
  s.checkEvent('push',event)
  const output='tag_object='+s.base+'\n'
  assert.equal(readFileSync(s.env.GITHUB_OUTPUT,'utf8'),output)
  s.git('tag','-f','-a','-m','Replacement annotation','release')
  const replacement=s.git('rev-parse',ref)
  assert.notEqual(replacement,event.after)
  assert.equal(s.git('rev-parse',ref+'^{commit}'),event.after)
  s.git('update-ref',preserved,replacement)
  assert.equal(s.checkEvent('push',event,false),'Distribution privacy check refused: event-tag')
  assert.equal(readFileSync(s.env.GITHUB_OUTPUT,'utf8'),output)
})

test('CI scans private inner annotations and rejects a missing original object',t=>{
  const s=makeSut(t)
  s.git('tag','-a','-m',marker,'inner')
  s.git('tag','-a','-m','Public','outer','refs/tags/inner')
  const ref='refs/tags/outer',after=s.git('rev-parse',ref)
  s.git('update-ref','refs/factory/event-tag',after)
  s.git('update-ref',ref,s.base)
  s.env.FACTORY_EVENT_TAG='refs/factory/event-tag'
  s.env.GITHUB_OUTPUT=join(s.parent,'outputs')
  const event={ref,before:'0'.repeat(40),after}
  assert.equal(s.checkEvent('push',event,false),'Distribution privacy check refused: credential')
  assert.equal(existsSync(s.env.GITHUB_OUTPUT),false)
  s.git('update-ref','-d','refs/factory/event-tag')
  assert.equal(s.checkEvent('push',event,false),'Distribution privacy check refused: tool-failed')
  assert.equal(existsSync(s.env.GITHUB_OUTPUT),false)
})

test('CI scans history before the previous target when an annotated tag is updated',t=>{
  const s=makeSut(t),ref='refs/tags/release',preserved='refs/factory/event-tag'
  s.commit(marker)
  const previous=s.commit('Previous public target')
  s.git('tag','-a','-m','Previous release','release')
  const before=s.git('rev-parse',ref)
  const head=s.commit('New public target')
  s.checkEvent('push',{ref:'refs/heads/main',before:previous,after:head})
  s.git('tag','-f','-a','-m','Updated release','release')
  const after=s.git('rev-parse',ref)
  assert.notEqual(before,after)
  assert.equal(s.git('rev-parse',before+'^{commit}'),previous)
  assert.equal(s.git('rev-parse',after+'^{commit}'),head)
  s.git('update-ref',preserved,after)
  s.git('update-ref',ref,head)
  Object.assign(s.env,{GITHUB_REF:ref,FACTORY_EVENT_TAG:preserved,GITHUB_OUTPUT:join(s.parent,'outputs')})
  assert.equal(s.checkEvent('push',{ref,before,after},false),'Distribution privacy check refused: credential')
  assert.equal(existsSync(s.env.GITHUB_OUTPUT),false)
})

test('CI validates new refs, push ranges and pull request identity',t=>{
  const s=makeSut(t)
  const push=(before,after,pass)=>s.checkEvent('push',{before,after,ref:'refs/heads/main'},pass)
  const newRef='0'.repeat(40)
  push(newRef,s.base)
  const tip=s.commit()
  push(s.base,tip)
  s.checkPullRequest(s.base,tip)
  push(s.base,s.base,false)
  push('f'.repeat(40),tip,false)
  const previous=s.commit(marker)
  const head=s.commit()
  push(previous,head)
  assert.equal(push(newRef,head,false),'Distribution privacy check refused: credential')
})

test('pull request merges require both event parents and inspect intermediate and merge commits',t=>{
  for(const [intermediate,mergeMessage,pass] of [
    ['Public intermediate','Public merge',true],
    [marker,'Public merge',false],
    ['Public intermediate',marker,false]
  ]){
    const s=makeSut(t)
    s.git('checkout','-q','-b','topic')
    const middle=s.commit(intermediate)
    const tip=s.commit('Public topic tip')
    s.git('checkout','-q','main')
    const base=s.commit('Public base change')
    s.git('merge','-q','--no-ff','topic','-m',mergeMessage)
    s.env.GITHUB_SHA=s.git('rev-parse','HEAD')
    assert.equal(s.git('rev-parse','HEAD^1'),base)
    assert.equal(s.git('rev-parse','HEAD^2'),tip)
    const output=s.checkPullRequest(base,tip,pass)
    if(!pass){
      // Only one commit message contains the credential. The final tree is clean.
      s.check(['source','HEAD'])
      assert.equal(output,'Distribution privacy check refused: credential')
    }else{
      const refusal='Distribution privacy check refused: event-parents'
      assert.equal(s.checkPullRequest(s.base,tip,false),refusal)
      assert.equal(s.checkPullRequest(base,middle,false),refusal)
    }
  }
})

function packageCheckout(t,version='1.0.0-alpha.1'){
  const icon='packaging/ubuntu/engineer-factory.svg'
  const files={'package.json':JSON.stringify({version}),'LICENSE':'Fixture license',
    'scripts/privacy/check.py':'# Fixture checker input\n','packaging/windows/build.sh':'# Fixture Windows\n',
    'packaging/macos/build.py':'# Fixture Mac\n','scripts/install-guest.sh':'# Fixture guest\n',
    'factory/host-bridge.mjs':'export {}','scripts/connect-host.mjs':'export {}',[icon]:svg}
  for(const name of ['build.sh','launch','isolation-profile','enable-isolation','postinst','prerm','engineer-factory.desktop','io.github.ayrtonmsa.EngineerFactory.metainfo.xml','engineer-factory-desktop.service'])files['packaging/ubuntu/'+name]='Fixture '+name+'\n'
  return makeSut(t,files,{[icon]:hash(svg)})
}

for(const [condition,prepare] of [
  ['modified tracked input',s=>s.write('README.md','local change')],
  ['untracked input',s=>s.write('untracked.txt','local change')],
  ['existing distribution directory',s=>mkdirSync(join(s.root,'dist'))],
  ['previous guest receipt',s=>writeFileSync(join(s.temp,'factory-privacy-amd64-guest.json'),'{}')],
  ['previous host receipt',s=>writeFileSync(join(s.temp,'factory-privacy-amd64-host.json'),'{}')]
])test(`clean refuses a checkout with ${condition} before production`,t=>{
  const s=packageCheckout(t)
  prepare(s)
  assert.equal(s.check(['clean','amd64'],false),'Distribution privacy check refused: unclean-build')
})

for(const version of ['0.2','v0.2.0','00.2.0','0.02.0','0.2.00','0.2.0-alpha.05','0.2.0-alpha.',
  '0.2.0-beta.1','0.2.0~alpha.5','0.2.0+build','0.2.0\n','0.2.x','０.2.0',null,2]){
  test(`distribution refuses noncanonical package version ${JSON.stringify(version)}`,t=>{
    const s=packageCheckout(t,version)
    assert.equal(s.check(['clean','amd64'],false),'Distribution privacy check refused: package-version')
    assert(!existsSync(join(s.root,'dist')))
  })
}

function packageSut(t,arch,version='1.0.0-alpha.1'){
  const s=packageCheckout(t,version)
  s.check(['clean',arch])
  const stage=join(s.parent,'stage'),app='opt/engineer-factory/'
  function put(name,data){const path=join(stage,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,data)}
  const read=name=>readFileSync(join(s.root,name))
  const manifest={}
  for(const name of s.git('ls-files').split('\n')){
    if(name==='packaging/windows/build.sh'||name==='packaging/macos/build.py')continue
    put(app+name,read(name));manifest[name]=hash(read(name))
  }
  put(app+'self-source.json',JSON.stringify(manifest))
  put(app+'build-info.json',JSON.stringify({base:s.base,localChanges:false,localCandidate:false,reusedDependencies:false}))
  put(app+'bin/node','runtime');put(app+'NODE-LICENSE','license')
  put(app+'lib/node_modules/npm/bin/npm-cli.js','vendor');put(app+'node_modules/fixture/index.js','vendor')
  symlinkSync('../lib/node_modules/npm/bin/npm-cli.js',join(stage,app+'bin/npm'))
  for(const [target,source] of Object.entries({
    [app+'bin/launch']:'launch',[app+'libexec/isolation-profile']:'isolation-profile',
    [app+'libexec/enable-isolation']:'enable-isolation',
    'usr/share/applications/engineer-factory.desktop':'engineer-factory.desktop',
    'usr/share/icons/hicolor/scalable/apps/engineer-factory.svg':'engineer-factory.svg',
    'usr/share/metainfo/io.github.ayrtonmsa.EngineerFactory.metainfo.xml':'io.github.ayrtonmsa.EngineerFactory.metainfo.xml',
    'usr/lib/systemd/user/engineer-factory-desktop.service':'engineer-factory-desktop.service',
    'DEBIAN/postinst':'postinst','DEBIAN/prerm':'prerm'}))put(target,read('packaging/ubuntu/'+source))
  put('usr/share/doc/engineer-factory/copyright',read('LICENSE'))
  put('DEBIAN/control',`Package: engineer-factory\nVersion: ${version.replace('-','~')}\nArchitecture: ${arch}\nMaintainer: Fixture <fixture@example.invalid>\nDescription: Synthetic package\n`)
  put('DEBIAN/triggers','interest-noawait /usr/bin/bwrap\n')
  const deb=join(s.root,'dist',`engineer-factory_${version}_${arch}.deb`)
  const name=arch==='arm64'?'Factory.zip':'Factory.exe'
  const artifact=join(s.root,'dist/host',name)
  mkdirSync(dirname(artifact),{recursive:true})
  function build(){s.command('dpkg-deb',['--build','--root-owner-group','--nocheck',stage,deb])}
  function sums(){s.write('dist/host/SHA256SUMS',hash(readFileSync(artifact))+'  '+name+'\n')}
  function produce({extra='',embeddedDeb=deb}={}){
    s.check(['record-deb',arch])
    const guest=s.check(['guest',arch]);assert.equal(guest,hash(readFileSync(deb)))
    if(arch==='amd64')writeFileSync(artifact,'MZ synthetic producer output')
    else s.command('python3',['-B','-c',`import pathlib,sys,zipfile
p=pathlib.Path
with zipfile.ZipFile(sys.argv[1],'w') as z:
 def add(name,data):
  i=zipfile.ZipInfo('Engineer Factory.app/Contents/'+name)
  i.external_attr=0o100644<<16
  z.writestr(i,data)
 add('MacOS/Factory',sys.argv[3])
 add('Info.plist','fixture')
 add('Resources/Factory.icns',b'icns'+(8).to_bytes(4,'big'))
 add('Resources/factory.deb',p(sys.argv[2]).read_bytes())
 for name in ['factory/host-bridge.mjs','scripts/connect-host.mjs','LICENSE']:
  add('Resources/'+name,p(name).read_bytes())
 add('Resources/install-guest.sh',p('scripts/install-guest.sh').read_bytes())
 add('Resources/transfer.sh','fixture')
 if sys.argv[4]: add(sys.argv[4],'unexpected')`,artifact,embeddedDeb,guest,extra])
    s.check(['record-host',arch]);sums()
  }
  return {...s,put,build,produce,sums,deb,artifact,verify:pass=>s.check(['verify',arch],pass)}
}

function writeSubstitutedDeb(source,destination=source){
  const replacement=readFileSync(source)
  const originalHash=hash(replacement)
  replacement[replacement.length-1]^=1
  writeFileSync(destination,replacement)
  assert.notEqual(hash(readFileSync(destination)),originalHash)
  return originalHash
}

test('guest withholds the digest when its receipt is missing or the Debian was substituted',t=>{
  const arch='arm64',s=packageSut(t,arch)
  s.build()
  const guest=['guest',arch]
  assert.equal(s.check(guest,false),'Distribution privacy check refused: unavailable-or-invalid-input')
  s.check(['record-deb',arch])
  writeSubstitutedDeb(s.deb)
  assert.equal(s.check(guest,false),'Distribution privacy check refused: guest-receipt')
})

for(const arch of ['amd64','arm64'])test(`release metadata binds ${arch} producer bytes and attempt`,t=>{
  const s=packageSut(t,arch,'1.2.3')
  s.build();s.produce()
  Object.assign(s.env,{GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/tags/v1.2.3',GITHUB_REPOSITORY:'fixture/release',
    GITHUB_RUN_ID:'123',GITHUB_RUN_ATTEMPT:'2',FACTORY_TAG_OBJECT:'z'.repeat(s.base.length),GITHUB_OUTPUT:join(s.parent,'outputs')})
  const proof=join(s.temp,`factory-release-${arch}.json`)
  assert.equal(s.verify(false),'Distribution privacy check refused: release-identity')
  assert.equal(existsSync(proof),false)
  assert.equal(existsSync(s.env.GITHUB_OUTPUT),false)
  s.env.FACTORY_TAG_OBJECT=s.base
  s.verify(true)
  const bytes=readFileSync(proof),record=JSON.parse(bytes)
  assert.deepEqual(record.slice(0,8),[1,'fixture/release','.github/workflows/validate.yml','123','2','refs/tags/v1.2.3',s.base,s.base])
  assert.equal(record[8],s.git('rev-parse','HEAD^{tree}'))
  const deb=readFileSync(s.deb),host=readFileSync(s.artifact)
  assert.deepEqual(record.slice(9),['1.2.3',arch,
    [`engineer-factory_1.2.3_${arch}.deb`,deb.length,hash(deb)],
    [arch==='amd64'?'Factory.exe':'Factory.zip',host.length,hash(host)]])
  assert.equal(readFileSync(s.env.GITHUB_OUTPUT,'utf8'),`proof=proof-2-${arch}-${deb.length}-${hash(deb)}-${host.length}-${hash(host)}-${hash(bytes)}\n`)
})

for(const arch of ['amd64','arm64'])test(`stable distribution verifies the complete ${arch} receipt chain`,t=>{
  const s=packageSut(t,arch,'0.2.0')
  s.build();s.produce();s.verify(true)
  for(const kind of ['guest','host']){
    const receipt=JSON.parse(readFileSync(join(s.temp,`factory-privacy-${arch}-${kind}.json`),'utf8'))
    assert.equal(receipt.version,'0.2.0')
    assert.equal(receipt.arch,arch)
  }
})

for(const arch of ['amd64','arm64'])test(`distribution accepts a synthetic ${arch} receipt chain and rejects substitution`,t=>{
  const s=packageSut(t,arch)
  s.build();s.produce();s.verify(true)
  for(const kind of ['guest','host']){
    const receipt=join(s.temp,`factory-privacy-${arch}-${kind}.json`)
    const original=readFileSync(receipt)
    rmSync(receipt)
    s.verify(false)
    writeFileSync(receipt,original)
    s.verify(true)
  }
  s.write('dist/host/extra.txt','unapproved')
  assert.equal(s.verify(false),'Distribution privacy check refused: upload-inventory')
  rmSync(join(s.root,'dist/host/extra.txt'))
  s.write('dist/host/SHA256SUMS','incorrect\n')
  assert.equal(s.verify(false),'Distribution privacy check refused: upload-checksum')
  s.sums()
  const original=readFileSync(s.artifact)
  writeFileSync(s.artifact,Buffer.concat([original,Buffer.from('changed')]))
  s.sums()
  assert.equal(s.verify(false),'Distribution privacy check refused: host-receipt')
  writeFileSync(s.artifact,original);s.sums()
  writeSubstitutedDeb(s.deb)
  assert.equal(s.verify(false),'Distribution privacy check refused: guest-receipt')
})

test('ZIP inspection rejects a substituted embedded guest despite valid receipts and checksum',t=>{
  const s=packageSut(t,'arm64')
  s.build()
  const embeddedDeb=join(s.parent,'substituted.deb')
  const originalHash=writeSubstitutedDeb(s.deb,embeddedDeb)
  s.produce({embeddedDeb})
  assert.equal(hash(readFileSync(s.deb)),originalHash)
  assert.equal(s.verify(false),'Distribution privacy check refused: zip-guest')
})

test('package inspection rejects changed first-party members even with fresh receipts',t=>{
  const s=packageSut(t,'amd64')
  s.put('opt/engineer-factory/README.md','changed')
  s.build();s.produce();s.verify(false)
})

test('package inspection rejects a dishonest source manifest and unexpected ZIP members',t=>{
  const bad=packageSut(t,'amd64')
  bad.put('opt/engineer-factory/self-source.json','{}')
  bad.build();bad.produce();bad.verify(false)
  const mac=packageSut(t,'arm64')
  mac.build();mac.produce({extra:'Resources/unexpected'})
  assert.equal(mac.verify(false),'Distribution privacy check refused: zip-inventory')
})
