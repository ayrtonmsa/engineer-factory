import {executorEnvironment} from './executor-environment.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, rmSync } from 'node:fs'
import { assert, digest, now } from './files.mjs'
import { providerRuntimes } from './provider-runtimes.mjs'

const execute = promisify(execFile)
const key = 'local-integrations'
const safeName = value => typeof value === 'string' && /^[a-zA-Z0-9_.@-]{1,100}$/.test(value)

export class LocalIntegrations {
  constructor(store, { environment = process.env, run = execute, idle = () => true, codexCli = providerRuntimes.codexCli } = {}) {
    this.codexCli = codexCli
    this.store = store; this.environment = { ...environment }; this.run = run; this.idle = idle
    this.codexHome = resolve(environment.CODEX_HOME || join(environment.HOME || homedir(), '.codex'))
    this.githubHome = resolve(environment.GH_CONFIG_DIR || join(environment.XDG_CONFIG_HOME || join(environment.HOME || homedir(), '.config'), 'gh'))
    this.directory = join(store.root, 'local-auth-sessions')
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    this.preview = null
    this.checks = {}
  }
  settings() {
    try { return this.store.get('settings', key) } catch(error) { if(error.code !== 'ENOENT')throw error; return { id:key, codex:{mode:'isolated'}, github:{mode:'isolated'} } }
  }
  status() {
    const settings = this.settings()
    return Object.fromEntries(['codex','github'].map(service => [service, { mode:settings[service].mode, account:settings[service].account || null, source:settings[service].mode === 'local' ? 'Ambiente local selecionado' : 'Conexão própria do Engineer Factory' }]))
  }
  connectionStatus() {
    return Object.fromEntries(['codex','github'].map(service => {
      const local = this.settings()[service].mode === 'local'
      const present = local || (service === 'codex' ? existsSync(join(this.store.root,'codex','auth.json')) : existsSync(join(this.store.root,'github','hosts.yml')))
      return [service, { status: present ? 'credentials_present_not_verified' : 'login_required', ...this.checks[service] }]
    }))
  }
  async verify(service) {
    assert(['codex','github'].includes(service), 'Unknown authentication provider.')
    let session
    const checkedAt = now()
    try {
      if(service === 'codex') {
        session = this.prepareCodex()
        await this.run(process.execPath,[this.codexCli(),'login','status'],{env:session.env,cwd:this.directory,timeout:15000,maxBuffer:100000})
        this.checks[service] = {status:'authenticated',checkedAt}
      } else {
        await this.run('gh',['api','user','--hostname','github.com','--jq','.login'],{env:this.githubEnvironment(),cwd:this.directory,timeout:15000,maxBuffer:100000})
        this.checks[service] = {status:'connected',checkedAt}
      }
    } catch { this.checks[service] = {status:'unavailable',checkedAt} }
    finally { session?.cleanup() }
    return this.checks[service]
  }
  authFile() {
    const path = realpathSync(join(this.codexHome, 'auth.json'))
    assert(statSync(path).isFile() && statSync(path).size < 100_000, 'Local credential file is unavailable.')
    const value = JSON.parse(readFileSync(path, 'utf8'))
    assert(!value.OPENAI_API_KEY && value.tokens?.access_token, 'Use o login por assinatura do Codex.')
    const account = value.tokens?.account_id ? 'ChatGPT · ' + String(value.tokens.account_id).slice(0,8) : 'ChatGPT local'
    // Identity changes invalidate selection; token refresh does not invalidate an account.
    const identity = digest(value.tokens?.account_id || value.tokens.access_token)
    return { path, account, identity, stable:typeof value.tokens.account_id === 'string' && !!value.tokens.account_id.trim() }
  }
  consentIdentity() {
    try {
      const selected = this.settings().codex
      if (selected.mode !== 'local') return null
      const auth = this.authFile()
      return auth.stable && auth.path === selected.path && auth.identity === selected.identity
        ? digest([auth.identity,auth.path]) : null
    } catch { return null }
  }
  session(path) {
    const home = mkdtempSync(join(this.directory,'session-'))
    try { symlinkSync(path,join(home,'auth.json')); return { home, cleanup:()=>rmSync(home,{recursive:true,force:true}) } }
    catch(error){rmSync(home,{recursive:true,force:true});throw error}
  }
  executorEnvironment(home) {
    return executorEnvironment(this.environment,home,{codex:true})
  }
  prepareCodex() {
    const selected=this.settings().codex
    if(selected.mode !== 'local') {
      const env=this.executorEnvironment(join(this.store.root,'codex'))
      const authPath=join(env.CODEX_HOME,'auth.json')
      if(existsSync(authPath)) {
        const auth=JSON.parse(readFileSync(authPath,'utf8'))
        assert(!auth.OPENAI_API_KEY && auth.tokens?.access_token, 'Use o login por assinatura do Codex.')
      }
      return {env,cleanup:()=>{}}
    }
    let auth
    try { auth=this.authFile() } catch { throw new Error('Login local do Codex indisponível. Verifique o ambiente local novamente.') }
    assert(auth.path===selected.path && auth.identity===selected.identity,'A conta local do Codex mudou. Verifique e selecione a conta novamente.')
    const session=this.session(auth.path)
    return {env:this.executorEnvironment(session.home),cleanup:session.cleanup}
  }
  githubIdentity() {
    let configuration='';try {configuration=readFileSync(join(this.githubHome,'hosts.yml'),'utf8')}catch(error){if(error.code!=='ENOENT')throw error}
    return digest([this.githubHome,configuration,this.environment.GH_TOKEN||this.environment.GITHUB_TOKEN||''])
  }
  githubEnvironment(local = this.settings().github.mode === 'local', probing = false) {
    if(local&&!probing){const selected=this.settings().github;assert(selected.directory===this.githubHome&&selected.identity===this.githubIdentity(),'A sessão local do gh mudou. Verifique e selecione a conta novamente.')}
    const env={...this.environment,GH_CONFIG_DIR:local?this.githubHome:join(this.store.root,'github'),GH_PROMPT_DISABLED:'1'}
    for(const name of Object.keys(env))if(/TOKEN|SECRET|PASSWORD|API_KEY/i.test(name) && !(local && ['GH_TOKEN','GITHUB_TOKEN'].includes(name)))delete env[name]
    return env
  }
  async probeCodex() {
    let session
    try {
      const auth=this.authFile();session=this.session(auth.path)
      await this.run(process.execPath,[this.codexCli(),'-c','cli_auth_credentials_store="file"','login','status'],{env:this.executorEnvironment(session.home),cwd:session.home,timeout:15000,maxBuffer:100000})
      return {ready:true,account:auth.account,source:'Login local em arquivo; configurações pessoais não serão herdadas.',path:auth.path,identity:auth.identity}
    } catch { return {ready:false,source:'Login em arquivo não disponível ou CLI incompatível. Keyring e sessões apenas no aplicativo exigem conexão própria nesta versão.'} }
    finally {session?.cleanup()}
  }
  async probeGithub() {
    try {
      const identity=this.githubIdentity()
      const {stdout}=await this.run('gh',['api','user','--hostname','github.com','--jq','.login'],{env:this.githubEnvironment(true,true),cwd:this.directory,timeout:15000,maxBuffer:100000})
      assert(identity===this.githubIdentity(),'GitHub configuration changed.')
      const account=stdout.trim();assert(safeName(account),'Invalid account.')
      return {ready:true,account,source:this.environment.GH_TOKEN||this.environment.GITHUB_TOKEN?'Token de ambiente usado pelo gh · github.com':'Sessão local do gh · github.com',directory:this.githubHome,identity}
    } catch {return {ready:false,source:'gh indisponível, sem sessão válida ou sem acesso ao GitHub. Conecte ou tente verificar novamente.'}}
  }
  async probeJira() {
    try {
      const {stdout}=await this.run(process.execPath,[this.codexCli(),'mcp','list','--json'],{env:{...this.executorEnvironment(this.codexHome)},cwd:this.directory,timeout:15000,maxBuffer:2_000_000})
      const rows=JSON.parse(stdout);assert(Array.isArray(rows),'Invalid MCP list.')
      const candidates=rows.filter(row=>row.enabled!==false).flatMap(row=>{
        const transport=row.transport || row
        try {
          const url=new URL(transport.url)
          if(url.protocol!=='https:'||url.hostname!=='mcp.atlassian.com'||url.username||url.password||url.search||url.hash)return []
          const variable=transport.bearer_token_env_var
          const tokenEnv=typeof variable==='string'&&/^[A-Z][A-Z0-9_]{1,100}$/.test(variable)?variable:null
          const reusable=Boolean(tokenEnv&&this.environment[tokenEnv])
          return [{id:digest([url.href,tokenEnv]),endpoint:url.href,tokenEnv:reusable?tokenEnv:null,reusable}]
        }catch{return []}
      })
      return {candidates:[...new Map(candidates.map(item=>[item.id,item])).values()],source:'OAuth do Codex/plugin não é transferido. Apenas referências a tokens de ambiente disponíveis podem ser reaproveitadas diretamente.'}
    }catch{return {candidates:[],source:'Nenhuma conexão Jira local compatível foi detectada. A conexão deste aplicativo pode estar disponível somente pelo plugin.'}}
  }
  async inspectGithub() {
    const github=await this.probeGithub()
    const record={github,at:now()}
    record.digest=digest(record)
    this.preview=record
    return {digest:record.digest,ready:github.ready,account:github.account}
  }
  async publisher(repository) {
    assert(/^[\w-]+\/[\w.-]+$/.test(repository) && !repository.includes('..'),'Invalid GitHub repository.')
    const env=this.githubEnvironment()
    const invoke=async args=>(await this.run('/usr/bin/gh',args,{env,cwd:this.directory,timeout:10000,maxBuffer:100000})).stdout.trim()
    for(const operation of ['view','list']){
      const help=await invoke(['pr',operation,'--help'])
      assert(['isDraft','isCrossRepository','headRefOid','baseRefName','headRefName'].every(field=>help.includes(field)),'Update GitHub CLI.')
    }
    assert((await invoke(['pr','create','--help'])).includes('--draft'),'GitHub CLI lacks draft PR support.')
    const user=JSON.parse(await invoke(['api','--hostname','github.com','user','--jq','{id,login}']))
    const repo=JSON.parse(await invoke(['api','--hostname','github.com','repos/'+repository,'--jq','{id,full_name,permissions}']))
    assert(safeName(user.login) && Number.isSafeInteger(user.id) && Number.isSafeInteger(repo.id) &&
      repo.full_name?.toLowerCase()===repository.toLowerCase() && repo.permissions?.push===true,'Check GitHub account and write permission.')
    const selected=this.settings().github
    assert(selected.mode!=='local'||selected.account===user.login,'GitHub account changed.')
    return {account:user.login,userId:user.id,repositoryId:repo.id,mode:selected.mode}
  }
  async inspectCodex() {
    const codex=await this.probeCodex()
    const record={codex,at:now()}
    record.digest=digest(record)
    this.preview=record
    return {digest:record.digest,ready:codex.ready,account:codex.account}
  }
  async inspect() {
    const [codex,github,jira]=await Promise.all([this.probeCodex(),this.probeGithub(),this.probeJira()])
    const record={codex,github,jira,at:now()};record.digest=digest(record);this.preview=record
    return {digest:record.digest,at:record.at,codex:{ready:codex.ready,account:codex.account,source:codex.source},github:{ready:github.ready,account:github.account,source:github.source},jira}
  }
  reviewed(expected) {
    assert(this.preview && this.preview.digest===expected && Date.now()-Date.parse(this.preview.at)<300000,'A verificação expirou ou mudou. Verifique o ambiente local novamente.')
    return this.preview
  }
  async select(input) {
    assert(['codex','github'].includes(input.service)&&['local','isolated'].includes(input.mode),'Selecione um serviço e modo válidos.')
    assert(this.idle(),'Aguarde as operações ativas antes de mudar a conexão.')
    let selection={mode:'isolated'}
    if(input.mode==='local') {
      const shown=this.reviewed(input.digest)[input.service]
      assert(shown,'Verify the selected service first.')
      const current=await (input.service==='codex'?this.probeCodex():this.probeGithub())
      assert(shown.ready&&current.ready&&shown.account===current.account&&shown.path===current.path&&shown.identity===current.identity&&shown.directory===current.directory,'A conexão local mudou ou não está disponível. Verifique novamente.')
      selection={mode:'local',account:current.account,...(input.service==='codex'?{path:current.path,identity:current.identity}:{directory:current.directory,identity:current.identity})}
    }
    assert(this.idle(),'Uma operação começou durante a verificação. Tente depois de concluí-la.')
    delete this.checks[input.service]
    const settings=this.settings();settings[input.service]=selection;this.store.put('settings',settings)
    return this.status()
  }
  async jiraSelection(input) {
    const shown=this.reviewed(input.digest).jira?.candidates.find(item=>item.id===input.candidateId)
    assert(shown,'Selecione a conexão Jira exibida.')
    const current=(await this.probeJira()).candidates.find(item=>item.id===shown.id)
    assert(current&&current.reusable===shown.reusable,'A conexão Jira local mudou. Verifique novamente.')
    return current
  }
}
