import {annotateThreads} from './pull-feedback.mjs'
import { importedCard } from './imported-card.mjs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { assert, digest, id, now } from './files.mjs'
import { request as httpsRequest } from 'node:https'
import { lookup } from 'node:dns/promises'
import { Readable } from 'node:stream'
import { boundVariable, endpointUrl, fields, isConnectionVariableName } from './connection-profiles.mjs'
import { LocalConnections, discover, invokeRead, publicTools, validReadSelection } from './local-connections.mjs'
import { join } from 'node:path'

export function importReason(error) {
  const detail=String(error?.stderr || error?.message || '')
  if (/Refresh feedback|Incomplete thread/.test(detail)) return 'feedback_changed'
  if (/HTTP 401|sessão local do gh mudou|gh auth login|not logged in|authentication required|Autorize a conexão/i.test(detail)) return 'authentication_required'
  if (/rate limit|HTTP 429/i.test(detail)) return 'rate_limited'
  if (/HTTP (403|404)/i.test(detail)) return 'access_or_resource_unavailable'
  if (/ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|network|timed out/i.test(detail) || error?.killed) return 'network_unavailable'
  if (error?.code==='ENOENT') return 'cli_missing'
  if (/Mais de uma/.test(detail)) return 'ambiguous_connection'
  if (/Nenhuma conexão/.test(detail)) return 'connection_missing'
  return 'import_failed'
}

const execute = promisify(execFile)

function publicAddress(address) {
  const [a, b, c] = address.split('.').map(Number)
  return a > 0 && a < 224 && a !== 10 && a !== 127 && !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 168 || b === 0 || b === 88 && c === 99)) && !(a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) && !(a === 203 && b === 0 && c === 113)
}

// Validate DNS answers and connect to the exact checked address while preserving TLS identity.
async function publicHost(hostname, signal) {
  signal.throwIfAborted()
  const addresses = await Promise.race([lookup(hostname, { family: 4, all: true }), new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('Connection expired.')), { once: true }))])
  signal.throwIfAborted()
  assert(addresses.length && addresses.every(item => publicAddress(item.address)), 'Private network destinations are unavailable.')
  return addresses[0].address
}

function remoteFetch(endpoint, signal) {
  const origin = endpointUrl(endpoint).origin
  let remaining = 1024 * 1024, count = 0
  return async (target, init = {}) => {
    const url = new URL(target)
    assert(++count <= 32 && url.origin === origin && url.protocol === 'https:' && !url.username && !url.password && !url.hash, 'Unapproved MCP or OAuth destination.')
    const combined = init.signal ? AbortSignal.any([signal, init.signal]) : signal
    const address = await publicHost(url.hostname, combined)
    const headers = new Headers(init.headers)
    assert(!headers.has('host') && !headers.has('cookie') && !headers.has('proxy-authorization'), 'Unsupported request headers.')
    const body = init.body instanceof URLSearchParams ? init.body.toString() : init.body
    assert(body == null || typeof body === 'string' && Buffer.byteLength(body) <= 128 * 1024, 'Unsupported request body.')
    if (init.body instanceof URLSearchParams && !headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded')
    return new Promise((resolve, reject) => {
      const request = httpsRequest(url, { agent: false, family: 4, signal: combined, method: init.method || 'GET', headers: Object.fromEntries(headers), lookup: (_host, _options, callback) => callback(null, address, 4) }, response => {
        const status = response.statusCode
        if (status >= 300 && status < 400 || Number(response.headers['content-length']) > remaining || response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') {
          response.destroy(); reject(new Error('Redirect or oversized MCP response.')); return
        }
        const output = Readable.from((async function * () {
          for await (const chunk of response) {
            remaining -= chunk.length
            if (remaining < 0) { response.destroy(); throw new Error('MCP response too large.') }
            yield chunk
          }
        })())
        try {
          const empty = [204, 205, 304].includes(status)
          if (empty) response.resume()
          resolve(new Response(empty ? null : Readable.toWeb(output), { status, headers: response.headers }))
        } catch (error) { response.destroy(); reject(error) }
      })
      request.on('error', reject)
      request.end(body ?? undefined)
    })
  }
}
const timedFetch = (url, init = {}) => fetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000) })
function githubEnvironment(root) {
  const env = { ...process.env, GH_CONFIG_DIR: join(root, 'github') }
  delete env.OPENAI_DECISIONS_API_KEY
  return env
}
class ProviderResponseError extends Error {}
const readName = /^(get|list|search|fetch|read)(?:$|[A-Z_])/

async function toolCatalog(client) {
  const tools = []; let cursor; const seen = new Set()
  do {
    const result = await client.listTools(cursor ? { cursor } : undefined)
    tools.push(...result.tools); cursor = result.nextCursor
    assert(tools.length <= 1000 && seen.size < 20 && (!cursor || !seen.has(cursor)), 'Tool catalog is too large or pagination repeated.')
    if(cursor)seen.add(cursor)
  } while(cursor)
  return tools
}
function payload(result) {
  assert(!result.isError, 'Provider read returned an error.')
  if (result.structuredContent) return result.structuredContent
  const text = (result.content || []).filter(item => item.type === 'text').map(item => item.text).join('\n')
  try { return JSON.parse(text) } catch { throw new ProviderResponseError('O Jira retornou dados incompatíveis com a configuração guiada.') }
}
function jiraSupport(tools) {
  const issue = tools.find(tool => tool.name === 'getJiraIssue')
  const resources = tools.find(tool => tool.name === 'getAccessibleAtlassianResources')
  const properties = issue?.inputSchema?.properties || {}
  return issue && resources && properties.cloudId?.type === 'string' && properties.issueIdOrKey?.type === 'string'
    && (issue.inputSchema.required || []).every(key => ['cloudId','issueIdOrKey'].includes(key))
    && !(resources.inputSchema?.required || []).length
}
function jiraSites(result) {
  const value = payload(result)
  const items = Array.isArray(value) ? value : value?.resources ?? value?.data?.resources ?? value?.data
  if (!Array.isArray(items)) throw new ProviderResponseError('O Jira não retornou uma lista de sites compatível.')
  return items.filter(item => item && typeof (item.id || item.cloudId) === 'string' && typeof item.url === 'string').flatMap(item => {
    try { const url = new URL(item.url); if(url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return []
      return [{ id: item.id || item.cloudId, name: String(item.name || url.hostname), url: url.origin }]
    } catch { return [] }
  })
}
function prose(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  if (value.text) return String(value.text)
  return (value.content || []).map(prose).join(value.type === 'doc' ? '\n' : '')
}

export class Connectors {
  constructor(store, origin, local = null, run = execute) {
    this.run = run; this.local = local; this.store = store; this.origin = origin; this.connecting = new Set()
    this.active = new Map()
    this.profiles = new LocalConnections(store, this.active)
    this.closed = false
  }
  close() {
    this.closed = true
    for (const controller of this.active.values()) controller.abort()
  }
  async bounded(key, operation) {
    assert(!this.closed && !this.connecting.has(key) && this.active.size < 4, 'Connection is busy or unavailable.')
    const controller = new AbortController()
    this.active.set(key, controller); this.connecting.add(key)
    const timer = setTimeout(() => controller.abort(), 20000)
    try { return await operation(controller.signal) }
    finally { clearTimeout(timer); controller.abort(); this.active.delete(key); this.connecting.delete(key) }
  }
  record(key) {
    assert(typeof key === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(key), 'Invalid connector identifier.')
    const record = this.store.list('connectors').find(item => item.id === key)
    assert(record, 'Unknown connector.')
    return record
  }
  save(input, trustedReference = false) {
    fields(input, ['kind', 'name', 'endpoint', 'tokenEnv', 'readTools'])
    if (input.kind === 'mcp') {
      const endpoint = endpointUrl(input.endpoint).href
      assert(input.readTools === undefined, 'Discover and select reads after connecting.')
      const name = input.name || new URL(endpoint).hostname
      assert(typeof name === 'string' && /^[\p{L}\p{N} ._-]{1,80}$/u.test(name) && !/(?:bearer|secret|password|token|api[_-]?key)/i.test(name), 'Invalid connection name.')
      const tokenEnv = input.tokenEnv ? boundVariable(this.store, endpoint, input.tokenEnv) : null
      return this.store.put('connectors', { id: id(), kind: 'mcp', name, endpoint, tokenEnv, readTools: [], taskTool: null, taskArguments: {}, createdAt: now(), revision: id(), connection: { status: 'not_verified' } })
    }
    if (input.tokenEnv && !trustedReference) {
      const destination = input.endpoint || (input.kind === 'jira' ? 'https://mcp.atlassian.com/v2/mcp' : 'https://mcp.linear.app/mcp')
      boundVariable(this.store, destination, input.tokenEnv)
    }
    assert(['github', 'jira', 'linear', 'mcp'].includes(input.kind), 'Unsupported connector kind.')
    const endpoint = input.kind === 'github' ? null : input.endpoint || (input.kind === 'jira' ? 'https://mcp.atlassian.com/v2/mcp' : 'https://mcp.linear.app/mcp')
    if (endpoint) {
      assert(!(input.kind === 'jira' && new URL(endpoint).hostname.endsWith('.atlassian.net')), 'Informe o endpoint MCP, não o endereço do site Jira. Use https://mcp.atlassian.com/v2/mcp.')
      const url = new URL(endpoint)
      assert(url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search, 'Use a public HTTPS MCP endpoint without credentials or query parameters.')
      assert(!/^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|\[|.*\.local$)/i.test(url.hostname), 'Local MCP endpoints are not supported.')
    }
    const readTools = input.readTools || []
    assert(Array.isArray(readTools) && readTools.every(name => typeof name === 'string' && readName.test(name)), 'Only explicitly selected read tools are permitted.')
    assert(!input.tokenEnv || /^[A-Z][A-Z0-9_]{1,100}$/.test(input.tokenEnv), 'Provide an environment variable name, not a token.')
    const value = { id: id(), kind: input.kind, name: String(input.name || input.kind), endpoint, readTools, taskTool: null, taskArguments: {}, tokenEnv: input.tokenEnv || null, createdAt: now() }
    return this.store.put('connectors', value)
  }
  provider(connector, signal) {
    let secret
    try { secret = this.store.get('credentials', connector.id) } catch (error) { if (error.code !== 'ENOENT') throw error; secret = { id: connector.id } }
    const persist = () => { signal?.throwIfAborted(); return this.store.put('credentials', secret) }
    const callback = this.origin + '/oauth/callback/' + connector.id
    return {
      redirectUrl: callback,
      clientMetadata: { client_name: 'Engineer Factory', redirect_uris: [callback], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
      state: () => { secret.state = id(); secret.stateAt = Date.now(); persist(); return secret.state },
      clientInformation: () => secret.client,
      saveClientInformation: client => { secret.client = client; persist() },
      tokens: () => secret.tokens,
      saveTokens: tokens => { secret.tokens = tokens; persist() },
      redirectToAuthorization: async url => {
        if (connector.kind === 'mcp') {
          assert(signal && url.protocol === 'https:' && url.origin === endpointUrl(connector.endpoint).origin && !url.username && !url.password && !url.hash && url.href.length <= 4096 && url.searchParams.get('state') === secret.state && url.searchParams.get('redirect_uri') === callback && !['access_token', 'client_secret', 'refresh_token'].some(key => url.searchParams.has(key)), 'Invalid OAuth destination.')
          await publicHost(url.hostname, signal)
        }
        secret.authorizationUrl = url.toString(); persist()
      },
      saveCodeVerifier: verifier => { secret.verifier = verifier; persist() },
      codeVerifier: () => { assert(secret.verifier, 'Missing OAuth verifier. Reconnect.'); return secret.verifier },
      invalidateCredentials: scope => {
        if (scope === 'all') { secret = { id: connector.id }; persist(); return }
        delete secret[scope === 'client' ? 'client' : scope === 'tokens' ? 'tokens' : 'verifier']; persist()
      },
    }
  }
  transport(connector, signal) {
    if (connector.kind === 'mcp') {
      assert(signal, 'Use an explicit manual MCP operation.')
      const endpoint = endpointUrl(connector.endpoint)
      const fetch = remoteFetch(endpoint.href, signal)
      if (connector.tokenEnv) {
        const token = process.env[boundVariable(this.store, endpoint.href, connector.tokenEnv)]
        assert(token && token.length <= 8192 && !/[\r\n]/.test(token), 'Missing environment reference.')
        return new StreamableHTTPClientTransport(endpoint, { fetch, requestInit: { headers: { Authorization: 'Bearer ' + token } } })
      }
      return new StreamableHTTPClientTransport(endpoint, { fetch, authProvider: this.provider(connector, signal) })
    }
    const token = connector.tokenEnv ? process.env[connector.tokenEnv] : null
    assert(!connector.tokenEnv || token, 'Configured token environment variable is missing.')
    return new StreamableHTTPClientTransport(new URL(connector.endpoint), token
      ? { fetch: timedFetch, requestInit: { headers: { Authorization: 'Bearer ' + token } } }
      : { fetch: timedFetch, authProvider: this.provider(connector) })
  }
  async manualUse(connector, signal, operation, authorize = false) {
    const transport = this.transport(connector, signal)
    const client = new Client({ name: 'engineer-factory', version: '0.1.0' })
    const cancel = () => { void transport.close().catch(() => {}) }
    signal.addEventListener('abort', cancel, { once: true })
    let initialized = false
    try {
      await client.connect(transport, { signal, timeout: 12000 }); initialized = true
      return await operation(client)
    } catch {
      signal.throwIfAborted()
      if (authorize && !initialized && !connector.tokenEnv) {
        let secret
        try { secret = this.store.get('credentials', connector.id) } catch {}
        if (secret?.state && secret.authorizationUrl && Date.now() - secret.stateAt < 600000) {
          const url = new URL(secret.authorizationUrl)
          assert(url.origin === endpointUrl(connector.endpoint).origin && url.searchParams.get('state') === secret.state, 'Invalid authorization request.')
          return { status: 'authorization_required', authorizationUrl: url.href }
        }
      }
      throw new Error('MCP connection failed.')
    } finally {
      signal.removeEventListener('abort', cancel)
      await client.close().catch(() => {})
      await transport.close().catch(() => {})
    }
  }
  async manual(action, input, taskUrls) {
    const key = input?.id
    assert(typeof key === 'string', 'Invalid connection.')
    const local = key.startsWith('local_')
    const allowed = { connect: ['id', 'revision'], tools: ['id', 'revision', 'readTools'], read: ['id', 'revision', 'tool', 'arguments'], disconnect: local ? ['id', 'revision'] : ['id'], rebind: ['id', 'revision', 'tokenEnv'] }
    fields(input, allowed[action])
    if (local) {
      assert(action !== 'rebind', 'Select a legacy remote MCP connection.')
      if (action === 'disconnect') return this.profiles.disconnect(key, input.revision)
      return this.bounded(key, signal => this.profiles.perform(action, input, signal))
    }
    const connector = this.record(key)
    assert(connector.kind === 'mcp', 'Select a manual MCP connection.')
    const reset = status => ({ ...connector, revision: id(), readTools: [], catalog: [], catalogDigest: null, connection: { status, checkedAt: now() } })
    if (action === 'rebind') {
      assert(input.revision === (connector.revision ?? null), 'The connection changed. Refresh and retry.')
      assert(typeof connector.tokenEnv === 'string' && connector.tokenEnv && !isConnectionVariableName(connector.tokenEnv), 'Select a legacy MCP environment reference.')
      return this.bounded(key, () => {
        const tokenEnv = boundVariable(this.store, connector.endpoint, input.tokenEnv)
        this.provider(connector).invalidateCredentials('all')
        const saved = this.store.put('connectors', { ...reset('not_verified'), tokenEnv })
        return { status: 'not_verified', revision: saved.revision, readTools: [] }
      })
    }
    if (action === 'disconnect') {
      this.active.get(key)?.abort()
      this.provider(connector).invalidateCredentials('all')
      this.store.put('connectors', reset('not_verified'))
      return { status: 'not_verified' }
    }
    assert(input.revision === connector.revision, 'The connection changed. Refresh and retry.')
    return this.bounded(key, async signal => {
      if (action === 'tools') {
        assert(connector.connection?.status === 'connected' && connector.catalogDigest && validReadSelection(input.readTools, connector.catalog), 'Select verified reads from the latest catalog.')
        const saved = this.store.put('connectors', { ...connector, revision: id(), readTools: input.readTools })
        return { status: 'connected', revision: saved.revision, readTools: saved.readTools }
      }
      if (action === 'read') assert(connector.connection?.status === 'connected' && connector.catalogDigest && connector.readTools.includes(input.tool), 'Select a verified MCP read.')
      try {
        if (action === 'connect' && !connector.tokenEnv) {
          let secret
          try { secret = this.store.get('credentials', key) } catch (error) { if (error.code !== 'ENOENT') throw error }
          if (secret?.state) { delete secret.state; delete secret.authorizationUrl; delete secret.verifier; this.store.put('credentials', secret) }
        }
        const result = await this.manualUse(connector, signal, async client => {
          const tools = await discover(client, signal)
          const catalogDigest = digest(tools)
          signal.throwIfAborted()
          assert(this.record(key).revision === connector.revision, 'Connection changed.')
          if (action === 'read') {
            assert(connector.catalogDigest === catalogDigest, 'The tool catalog changed.')
            let secrets = []
            if (connector.tokenEnv) secrets = [process.env[boundVariable(this.store, connector.endpoint, connector.tokenEnv)]]
            else {
              const tokens = this.provider(connector, signal).tokens()
              secrets = [tokens?.access_token, tokens?.refresh_token]
            }
            const text = await invokeRead(client, tools, input, signal, secrets, taskUrls)
            return { tool: input.tool, text, fetchedAt: now() }
          }
          return { status: 'connected', tools: publicTools(tools), catalogDigest }
        }, action === 'connect')
        signal.throwIfAborted()
        assert(this.record(key).revision === connector.revision, 'Connection changed.')
        if (action === 'read') return result
        const saved = reset(result.status)
        if (result.status === 'connected') {
          saved.catalogDigest = result.catalogDigest
          saved.catalog = result.tools.map(tool => tool.name)
          if (connector.catalogDigest === saved.catalogDigest) saved.readTools = connector.readTools
        }
        this.store.put('connectors', saved)
        return { ...result, revision: saved.revision, readTools: saved.readTools }
      } catch {
        if (this.record(key).revision === connector.revision) this.store.put('connectors', reset('unavailable'))
        throw new Error('MCP verification or read failed. Check the endpoint, authorization and selected tools.')
      }
    })
  }
  async use(key, operation) {
    const connector = this.store.get('connectors', key)
    assert(connector.kind !== 'github', 'Use the GitHub adapter.')
    assert(!this.connecting.has(key), 'Connector is busy.')
    const transport = this.transport(connector)
    this.connecting.add(key)
    const client = new Client({ name: 'engineer-factory', version: '0.1.0' })
    let initialized = false
    try { await client.connect(transport, { timeout: 30_000 }); initialized = true; return await operation(client, connector) }
    catch (error) {
      if (initialized) {
        const detail = error instanceof ProviderResponseError ? error.message : 'Não foi possível concluir a consulta ao provedor. Tente novamente e confira as permissões da conta.'
        throw new Error('Conexão MCP estabelecida. ' + detail)
      }
      let credentials
      try { credentials = this.store.get('credentials', key) } catch {}
      if (credentials?.authorizationUrl && credentials.state && Date.now() - credentials.stateAt < 600_000) {
        return { status: 'authorization_required', authorizationUrl: credentials.authorizationUrl }
      }
      throw new Error('Não foi possível acessar o MCP. Confira o endpoint, a rede e a autorização; tente verificar novamente.')
    } finally { await client.close().catch(() => {}); this.connecting.delete(key) }
  }
  correctJiraEndpoint(key) {
    const connector = this.store.get('connectors', key)
    assert(connector.kind === 'jira' && new URL(connector.endpoint).hostname.endsWith('.atlassian.net'), 'Selecione um conector Jira com endereço de site.')
    assert(!this.connecting.has(key), 'Connector is busy.')
    this.provider(connector).invalidateCredentials('all')
    return this.store.put('connectors', { ...connector, endpoint:'https://mcp.atlassian.com/v2/mcp', connection:{status:'not_verified'} })
  }
  jiraProgress(key) {
    const item = this.record(key)
    assert(item.kind==='jira','Select a Jira account.')
    if (this.connecting.has(key)) return {status:'connecting'}
    let secret
    try { secret=this.store.get('credentials',key) } catch(error) { if(error.code!=='ENOENT') throw error }
    if (secret?.state && secret.authorizationUrl)
      return {status:Date.now()-secret.stateAt < 600000 ? 'pending' : 'expired'}
    const status=item.connection?.status || 'not_verified'
    const reason=item.connection?.reason
    return {status,...(status==='cancelled' && ['access_denied','authorization_failed'].includes(reason) ? {reason} : {})}
  }
  async connect(key, revision) {
    const connector = this.record(key)
    if (connector.kind === 'mcp') return this.manual('connect', { id: key, revision })
    if (connector.kind==='jira') {
      const {status}=this.jiraProgress(key)
      assert(status!=='connecting','Connector is busy.')
      if(status==='pending')return {status:'authorization_required',authorizationUrl:this.store.get('credentials',key).authorizationUrl,reused:true}
    }
    try {
      if(connector.kind === 'jira' && new URL(connector.endpoint).hostname.endsWith('.atlassian.net')) throw new Error('O endereço informado é um site Jira. Corrija para o endpoint MCP da Atlassian antes de autorizar.')
      const result = await this.probe(key)
      this.store.put('connectors', { ...connector, connection:{status:result.status,checkedAt:now()} })
      return result
    } catch(error) {
      this.store.put('connectors', { ...connector, connection:{status:'unavailable',checkedAt:now()} })
      throw error
    }
  }
  async probe(key) {
    const connector = this.store.get('connectors', key)
    if (connector.kind === 'github') {
      const { stdout } = await execute('gh', ['api', 'user', '--jq', '{login: .login}'], { timeout: 30_000, maxBuffer: 100_000, env: this.local?.githubEnvironment() || githubEnvironment(this.store.root) })
      return { status: 'connected', account: JSON.parse(stdout) }
    }
    return this.use(key, async client => {
      const catalog = await toolCatalog(client)
      const tools = catalog.filter(tool => readName.test(tool.name) && tool.annotations?.readOnlyHint !== false).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
      const result = { status: 'connected', tools }
      if (connector.kind === 'jira') {
        result.jira = { supported: Boolean(jiraSupport(tools)), sites: [] }
        if (result.jira.supported) result.jira.sites = jiraSites(await client.callTool({ name: 'getAccessibleAtlassianResources', arguments: {} }, undefined, { timeout: 30_000 }))
      }
      return result
    })
  }
  async configureJira(input) {
    const connector = this.store.get('connectors', input.id)
    assert(connector.kind === 'jira', 'Select a Jira connector.')
    const discovery = await this.connect(input.id)
    if (discovery.status === 'authorization_required') return discovery
    assert(discovery.jira?.supported, 'Este servidor não oferece as ferramentas compatíveis. Use a configuração avançada.')
    const site = discovery.jira.sites.find(site => site.id === input.siteId)
    assert(site, 'Selecione um site disponível na conexão atual.')
    connector.connection = this.store.get('connectors', input.id).connection
    if(input.siteUrl!==undefined)assert(input.siteUrl===site.url &&
      input.search===discovery.tools.some(t=>t.name==='searchJiraIssuesUsingJql'),'Jira capabilities changed.')
    connector.jiraSite = site
    connector.readTools = ['getJiraIssue']
    if (discovery.tools.some(tool => tool.name === 'listJiraIssueComments')) connector.readTools.push('listJiraIssueComments')
    if (discovery.tools.some(tool => tool.name === 'searchJiraIssuesUsingJql' && tool.annotations?.readOnlyHint!==false)) connector.readTools.push('searchJiraIssuesUsingJql')
    connector.taskTool = 'getJiraIssue'
    connector.taskArguments = { cloudId: site.id, issueIdOrKey: '$key' }
    return this.store.put('connectors', connector)
  }
  async callback(key, state, code, denied=false) {
    assert(!this.connecting.has(key), 'Connector is busy.')
    const connector = this.record(key)
    let secret
    try { secret = this.store.get('credentials', key) } catch { throw new Error('OAuth state is invalid or expired.') }
    if (connector.kind === 'mcp') {
      assert(!connector.tokenEnv && connector.connection?.status === 'authorization_required' && typeof state === 'string' && state && state === secret.state && typeof code === 'string' && code.length > 0 && code.length <= 4096 && Date.now() - secret.stateAt < 600000, 'OAuth state is invalid or expired.')
      return this.bounded(key, async signal => {
        delete secret.state; delete secret.authorizationUrl
        this.store.put('credentials', secret)
        let transport
        try {
          transport = this.transport(connector, signal)
          await transport.finishAuth(code)
          signal.throwIfAborted()
          assert(this.record(key).revision === connector.revision, 'Connection changed.')
          this.store.put('connectors', { ...connector, connection: { status: 'not_verified' } })
          return { status: 'authorized' }
        } catch { throw new Error('OAuth authorization failed. Reconnect and try again.') }
        finally { await transport?.close().catch(() => {}) }
      })
    }
    assert(secret.state === state && state && Date.now() - secret.stateAt < 600_000 && (code || denied), 'OAuth state is invalid or expired.')
    if (denied) {
      delete secret.state; delete secret.authorizationUrl; delete secret.verifier
      this.store.put('credentials',secret)
      const reason=connector.kind==='jira' && typeof denied==='string'
        ? (denied==='access_denied'?'access_denied':'authorization_failed') : null
      const result={status:'cancelled',...(reason?{reason}:{})}
      this.store.put('connectors',{...connector,connection:{...result,checkedAt:now()}})
      return result
    }
    delete secret.state; delete secret.authorizationUrl
    this.store.put('credentials', secret)
    let transport
    this.connecting.add(key)
    try {
      transport = this.transport(this.store.get('connectors', key))
      await transport.finishAuth(code)
      this.store.put('connectors',{...connector,connection:{status:'authorized',checkedAt:now()}})
    } catch {
      this.store.put('connectors',{...connector,connection:{status:'unavailable',checkedAt:now()}})
      throw new Error('OAuth authorization failed. Reconnect and try again.')
    } finally { try { await transport?.close().catch(() => {}) } finally { this.connecting.delete(key) } }
    return { status: 'authorized' }
  }
  async read(key, input) {
    const connector = key === 'github-account' ? { kind: 'github' } : this.store.get('connectors', key)
    if (connector.kind === 'github') {
      const url = new URL(input.url)
      assert(url.protocol === 'https:' && url.hostname === 'github.com', 'Select a github.com issue or pull request URL.')
      const match = url.pathname.match(/^\/([\w.-]+)\/([\w.-]+)\/(issues|pull)\/(\d+)\/?$/)
      assert(match, 'Invalid GitHub item URL.')
      const [, owner, repo, kind, number] = match
      if(this.local?.connectionStatus?.().github.status==='login_required')throw new Error('Authentication required.')
      const endpoint = `repos/${owner}/${repo}/issues/${number}`
      const { stdout } = await this.run('gh', ['api', endpoint], { timeout: 30_000, maxBuffer: 2_000_000, env: this.local?.githubEnvironment() || githubEnvironment(this.store.root) })
      const item = JSON.parse(stdout)
      let pull = null
      if (kind === 'pull') {
        const response = await this.run('gh', ['api', `repos/${owner}/${repo}/pulls/${number}`], { timeout: 30_000, maxBuffer: 2_000_000, env: this.local?.githubEnvironment() || githubEnvironment(this.store.root) })
        const pr = JSON.parse(response.stdout); pull = { base: { ref: pr.base.ref, sha: pr.base.sha }, head: { ref: pr.head.ref, sha: pr.head.sha, fork: !pr.head.repo || pr.head.repo.id !== pr.base.repo?.id }, state: pr.state, draft: pr.draft, changedFiles: pr.changed_files, additions: pr.additions, deletions: pr.deletions }
      }
      const reviews = []
      let truncated = false
      if (kind === 'pull' && input.includeReviews) {
        for (const suffix of [`issues/${number}/comments`, `pulls/${number}/reviews`, `pulls/${number}/comments`]) {
          for (let page = 1; page <= 5; page++) {
            const result = await this.run('gh', ['api', `repos/${owner}/${repo}/${suffix}?per_page=100&page=${page}`], { timeout: 30_000, maxBuffer: 2_000_000, env: this.local?.githubEnvironment() || githubEnvironment(this.store.root) })
            const values = JSON.parse(result.stdout)
            reviews.push(...values.map(value => ({ id: value.id, kind: suffix.endsWith('/reviews') ? 'review' : suffix.startsWith('issues/') ? 'comment' : 'inline', author: value.user?.login || null, createdAt: value.submitted_at || value.created_at || null, updatedAt: value.updated_at || null, reviewId: value.pull_request_review_id || null, replyTo: value.in_reply_to_id || null, originalLine: value.original_line || null, body: value.body, state: value.state || null, path: value.path || null, line: value.line || null, commit: value.commit_id || null, url: value.html_url })))
            if (values.length < 100) break
            if (page === 5) truncated = true
          }
        }
      }
      return { provider: 'github', url: input.url, id: String(item.id), title: item.title, body: item.body, kind, pull, reviews, truncated, fetchedAt: now() }
    }
    if (connector.kind === 'mcp') return this.manual('read', { ...input, id: key })
    assert(connector.readTools.includes(input.tool) && readName.test(input.tool), 'Select a configured read tool.')
    return this.use(key, async client => {
      const catalog = await toolCatalog(client)
      const tool = catalog.find(tool => tool.name === input.tool)
      assert(tool && tool.annotations?.readOnlyHint !== false, 'Read tool is unavailable or marked as mutating.')
      const result = await client.callTool({ name: input.tool, arguments: input.arguments || {} }, undefined, { timeout: 30_000 })
      assert(!result.isError, 'Provider read returned an error.')
      assert(JSON.stringify(result).length < 2_000_000, 'Provider response is too large. Narrow the request.')
      return { provider: connector.kind, fetchedAt: now(), url: input.url || '', tool: input.tool, result }
    })
  }
  matches(connector, url) {
    const parsed = new URL(url)
    if (connector.kind === 'github') return parsed.hostname === 'github.com' && /^\/[\w.-]+\/[\w.-]+\/(pull|issues)\/\d+\/?$/.test(parsed.pathname)
    if (connector.kind === 'linear') return parsed.hostname === 'linear.app' && /\/issue\//.test(parsed.pathname)
    return connector.kind === 'jira' && connector.jiraSite?.url === parsed.origin && /\b[A-Z][A-Z0-9]+-\d+\b/.test(parsed.pathname)
  }
  async importLinks(input) {
    assert(input.followRelated === undefined || typeof input.followRelated === 'boolean','Invalid link scope.')
    assert(Array.isArray(input.links) && input.links.length > 0 && input.links.length <= 10, 'Informe de 1 a 10 links.')
    const queue = input.links.map(entry => ({ url: typeof entry === 'string' ? entry : entry.url, connectorId: entry.connectorId || input.connectorId || null, excerpt: entry.excerpt }))
    for (const entry of queue) {
      const url = new URL(entry.url)
      assert(url.protocol === 'https:' && !url.username && !url.password && (!url.search || /^\?focusedCommentId=\d+$/.test(url.search) && /^\/browse\/[A-Z][A-Z0-9]+-\d+\/?$/.test(url.pathname)), 'Use links HTTPS sem credenciais. Para comentários Jira, use apenas focusedCommentId.')
    }
    const items = [], errors = [], seen = new Set()
    const connectors = this.store.list('connectors')
    if (!connectors.some(item => item.kind === 'github')) connectors.push({ id: 'github-account', kind: 'github', name: 'Conta GitHub do executor' })
    for (const entry of queue) {
      if (seen.has(entry.url)) continue
      seen.add(entry.url)
      try {
        const url = new URL(entry.url)
        assert(url.protocol === 'https:' && !url.username && !url.password, 'Use um link HTTPS sem credenciais.')
        const candidates = entry.connectorId ? connectors.filter(item => item.id === entry.connectorId) : connectors.filter(item => this.matches(item, entry.url))
        assert(candidates.length === 1, candidates.length ? 'Mais de uma conexão compatível. Selecione a conexão para este link.' : 'Nenhuma conexão compatível. Configure a integração em Conexões.')
        const connector = candidates[0]
        if (['github','linear'].includes(connector.kind) || connector.jiraSite) assert(this.matches(connector, entry.url), 'O link não pertence à conexão selecionada.')
        let source
        if (url.searchParams.has('focusedCommentId')) {
          assert(connector.kind === 'jira' && connector.jiraSite?.url === url.origin, 'O link deve pertencer ao Jira configurado.')
          source = await this.selectedComment(connector, url, entry.excerpt)
        } else if (connector.kind === 'linear' && !connector.taskTool) {
          const discovery = await this.connect(connector.id)
          assert(discovery.status === 'connected', 'Autorize a conexão antes de importar.')
          const tool = discovery.tools.find(tool => ['get_issue','getIssue'].includes(tool.name) && tool.inputSchema?.properties?.id?.type === 'string' && (tool.inputSchema.required || []).every(key => key === 'id'))
          assert(tool, 'Configure uma ferramenta de leitura compatível em Conexões.')
          this.store.put('connectors', { ...connector, readTools: [...new Set([...connector.readTools, tool.name])], taskTool: tool.name, taskArguments: { id: '$url' } })
          source = await this.read(connector.id, { url: entry.url, tool: tool.name, arguments: { id: entry.url } })
        } else source = await this.resolve(connector.id, entry.url)
        if(input.reviewThreads===true && source.provider==='github' && source.kind==='pull'){
          await annotateThreads(source,(...args)=>this.run(...args),this.local?.githubEnvironment() || githubEnvironment(this.store.root))
        }
        assert(source.status !== 'authorization_required', 'Autorize a conexão antes de importar.')
        const card = importedCard(source)
        items.push({ ...source, ...(card ? {card, title:source.title || card.title} : {}), connectorId: connector.id, connectorName: connector.name })
        // Follow only one level of explicit issue links in a PR description, never arbitrary URLs.
        if (input.followRelated !== false && !entry.related && source.provider === 'github' && source.kind === 'pull') {
          const links = (source.body || '').match(/https:\/\/[^\s<>"')\]]+/g) || []
          for (const link of links) {
            if (queue.length >= 10) break
            try {
              const parsed = new URL(link)
              const issueLink = !parsed.username && !parsed.password && !parsed.search && ((parsed.hostname === 'linear.app' && parsed.pathname.includes('/issue/')) || (parsed.hostname.endsWith('.atlassian.net') && /\b[A-Z][A-Z0-9]+-\d+\b/.test(parsed.pathname)) || connectors.some(item => item.kind === 'jira' && this.matches(item, link)))
              if (issueLink && !queue.some(item => item.url === link)) queue.push({ url: link, related: true })
            } catch {}
          }
        }
      } catch (error) {
        const reason = importReason(error)
        errors.push({ url: entry.url, reason, message: /^(Informe|Use |Mais de|Nenhuma|Configure|Autorize|O link)/.test(error.message) ? error.message : 'Não foi possível ler este link. Verifique a conexão e sua permissão de acesso.' })
      }
    }
    const record = { id: id(), projectId: input.projectId, items, errors, ...(input.reviewThreads === true && {reviewThreads:true}), ...(input.followRelated === false && {followRelated:false}), links: input.links.map(link => typeof link === 'string' ? link : link.url), fetchedAt: now() }
    assert(JSON.stringify(record).length < 6_000_000, 'Contexto muito grande. Importe menos links.')
    return this.store.put('source-imports', record)
  }
  async selectedComment(connector, url, excerpt) {
    const commentId = url.searchParams.get('focusedCommentId')
    const key = url.pathname.split('/')[2]
    const text = String(excerpt || '').trim()
    assert(text && text.length <= 2000, 'Informe o trecho do comentário (até 2000 caracteres).')
    assert(!/(?:authorization|bearer\s|password|api[_-]?key|access[_-]?token|-----BEGIN|eyJ[\w-]+\.)/i.test(text), 'Use apenas o requisito, sem credenciais ou cabeçalhos.')
    assert(connector.readTools.includes('listJiraIssueComments'), 'Configure novamente o site em Conexões para habilitar a leitura de comentários Jira.')
    let startAt = 0
    while (true) {
      const response = await this.read(connector.id, { tool: 'listJiraIssueComments', arguments: {
        cloudId: connector.jiraSite.id, issueIdOrKey: key, startAt, maxResults: 20, responseContentFormat: 'html'
      } })
      const value = payload(response.result)
      const page = value.data || value
      const comments = page.comments || []
      const selected = comments.find(comment => String(comment.id) === commentId)
      if (selected) {
        const normalize = value => value.replace(/\s+/g, ' ').trim()
        const body = prose(selected.body).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
        assert(normalize(body).includes(normalize(text)), 'Informe um trecho literal do comentário selecionado.')
        return { provider: 'jira', kind: 'comment', url: url.href, title: key + ' · comentário ' + commentId, body: text, fetchedAt: now() }
      }
      startAt += comments.length
      if (!comments.length || page.isLast || startAt >= page.total) break
      assert(Number(page.startAt) === startAt - comments.length, 'O link retornou uma página de comentários inválida.')
    }
    throw new Error('O link não identificou um comentário acessível nesse card.')
  }
  async resolve(key, url) {
    const connector = key === 'github-account' ? { kind: 'github' } : this.store.get('connectors', key)
    if (connector.kind === 'github') return this.read(key, { url, includeReviews: true })
    const parsed = new URL(url)
    assert(parsed.protocol === 'https:', 'Task link must use HTTPS.')
    if (connector.jiraSite) assert(parsed.origin === connector.jiraSite.url && !parsed.username && !parsed.password, 'O link deve pertencer ao site Jira selecionado.')
    const issueKey = parsed.pathname.match(/\b[A-Z][A-Z0-9]+-\d+\b/)?.[0] || ''
    if (connector.jiraSite) assert(issueKey, 'Informe um link de tarefa Jira com uma chave, como PROJ-123.')
    assert(connector.taskTool && connector.readTools.includes(connector.taskTool), 'Configure the connector task tool and argument template.')
    const substitute = value => typeof value === 'string' ? value.replaceAll('$url', url).replaceAll('$key', issueKey)
      : Array.isArray(value) ? value.map(substitute) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, val]) => [key, substitute(val)])) : value
    const args = substitute(connector.taskArguments)
    if (connector.kind === 'mcp') {
      const taskUrls = new Map()
      for (const [name, template] of Object.entries(connector.taskArguments ?? {})) {
        if (template === '$url') taskUrls.set(name, url)
      }
      if (taskUrls.size) {
        assert(typeof url === 'string' && /^https:\/\//i.test(url) && !/[\u0000-\u001f\u007f]/.test(url), 'Invalid HTTPS task link.')
        endpointUrl(url)
      }
      const response = await this.manual('read', { id: key, revision: connector.revision, tool: connector.taskTool, arguments: args }, taskUrls)
      return { provider: 'mcp', url, tool: response.tool, fetchedAt: response.fetchedAt, result: { content: [{ type: 'text', text: response.text }] } }
    }
    const result = await this.read(key, { url, tool: connector.taskTool, arguments: args })
    assert(result.status !== 'authorization_required', 'Authorize the connector before importing a task.')
    if (connector.jiraSite) {
      const issue = payload(result.result)
      const item = issue.fields ? issue : issue.issue || issue.data || issue
      return { ...result, title: item.fields?.summary || item.summary || issueKey, body: prose(item.fields?.description || item.description), key: item.key || issueKey }
    }
    return result
  }
}
