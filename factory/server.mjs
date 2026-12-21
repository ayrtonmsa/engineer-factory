import {installed} from './self-project.mjs'
import { acquireProcessLock } from '../src/process-lock.mjs'
import { createServer } from 'node:http'
import { readFileSync, mkdirSync, openSync, writeFileSync, closeSync, unlinkSync, realpathSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { factoryApplication } from './application.mjs'
import { assert, writeJson } from '../src/files.mjs'

const product = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = resolve(process.env.ENGINEER_FACTORY_DATA || process.env.ENGINEER_LOOP_DATA || join(product, '.data'))
import manifest from '../package.json' with {type:'json'}
const port = Number(process.env.ENGINEER_FACTORY_PORT || process.env.ENGINEER_LOOP_PORT || 4328)
assert(Number.isInteger(port) && port > 1024 && port <= 65535, 'Invalid local port.')
const origin = `http://127.0.0.1:${port}`
mkdirSync(root, { recursive: true, mode: 0o700 })
const lockPath = join(root, 'server.lock')
acquireProcessLock(lockPath, origin)
const token = randomBytes(32).toString('hex')
const {providerDialog,confirmDialog} = await import('./local-dialog.mjs')
const app = factoryApplication({ root, origin, providerDialog, confirmDialog })
if(installed || process.env.ENGINEER_FACTORY_REGISTER_SELF==='1' || (process.env.npm_lifecycle_event==='start' && !process.env.ENGINEER_LOOP_DATA && !process.env.ENGINEER_FACTORY_DATA)){
  try {
    const result=await app.command('factory.self-register')
    if(!result.ready)console.error('Factory project needs skill repair.',result.missing)
  }catch{console.error('Factory project unavailable. Check factory.self-status and installation permissions.')}
}
const assets = {
  '/room-inspection.webp': ['room-inspection.webp', 'image/webp'],
  '/room-inspection-active.webp': ['room-inspection-active.webp', 'image/webp'],
  '/room-assembly.webp': ['room-assembly.webp', 'image/webp'],
  '/room-assembly-active.webp': ['room-assembly-active.webp', 'image/webp'],
  '/room-welding.webp': ['room-welding.webp', 'image/webp'],
  '/room-welding-active.webp': ['room-welding-active.webp', 'image/webp'],
  '/review-report.css':['review-report.css','text/css'], '/review-report.js':['review-report.js','text/javascript'], '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/styles.css': ['styles.css', 'text/css'] }
function json(response, code, value) { response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(value)) }
function authenticate(request) {
  const value = request.headers['x-engineer-token'] || ''
  assert(typeof value === 'string' && value.length === token.length && timingSafeEqual(Buffer.from(value), Buffer.from(token)), 'Invalid local session.')
}
async function body(request) {
  const chunks = []; let size = 0
  for await (const chunk of request) { size += chunk.length; assert(size < 71_000_000, 'Request exceeds 71 MB.'); chunks.push(chunk) }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}
const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
  try {
    assert(request.headers.host === `127.0.0.1:${port}`, 'Untrusted host.')
    if (request.headers.origin) assert(request.headers.origin === origin, 'Untrusted origin.')
    const url = new URL(request.url, origin)
    if (request.method === 'GET' && url.pathname.startsWith('/oauth/callback/')) {
      let result
      try {
        const denied=url.searchParams.has('error') ? (url.searchParams.get('error')==='access_denied'?'access_denied':'authorization_failed') : false
        result=await app.connectors.callback(url.pathname.split('/').at(-1),url.searchParams.get('state'),denied?null:url.searchParams.get('code'),denied)
      } catch {
        response.writeHead(400,{'Content-Type':'text/plain; charset=utf-8'})
        response.end('Autorização inválida, expirada ou já utilizada. Volte à Factory e confira a conexão.\nInvalid, expired or used authorization. Return to Factory and check the connection.')
        return
      }
      response.writeHead(200, {'Content-Type':'text/plain; charset=utf-8'})
      response.end(result?.reason==='access_denied'?'Acesso recusado. Volte à Factory para revisar a conexão. / Access denied. Return to Factory to review the connection.':
        result?.reason==='authorization_failed'?'Falha na autorização. Confira a conexão na Factory. / Authorization failed. Check the connection in Factory.':
        result?.status==='cancelled'?'Autorização cancelada. / Authorization cancelled.':'Conexão autorizada. Volte à Factory. / Connection authorized. Return to Factory.')
      return
    }
    if (request.method === 'GET' && assets[url.pathname]) {
      const [file, type] = assets[url.pathname]
      response.writeHead(200, { 'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type }); response.end(readFileSync(join(product, 'public', file))); return
    }
    if (request.method === 'GET' && url.pathname === '/api/session') {
      assert(!request.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(request.headers['sec-fetch-site']), 'Cross-site session access denied.')
      json(response, 200, { token }); return
    }
    authenticate(request)
    if (request.method === 'POST' && url.pathname === '/api/command') {
      assert(request.headers['content-type']?.startsWith('application/json'), 'JSON content type required.')
      const value = await body(request)
      const controller = new AbortController()
      response.once('close',()=>{if (!response.writableEnded) controller.abort()})
      if (response.destroyed) controller.abort()
      json(response, 200, await app.command(value.command, value.input, controller.signal)); return
    }
    json(response, 404, { error: 'Not found.' })
  } catch (error) { json(response, 400, { error: error.message }) }
})
server.requestTimeout = 150_000
server.listen(port, '127.0.0.1', () => {
  writeJson(join(root, 'session.json'), { origin, token, pid: process.pid, version:manifest.version })
  process.stdout.write(`Engineer Factory: ${origin}\nDados isolados: ${root}\n`)
})
const polling=setInterval(()=>app.pollAutomation().catch(()=>console.error('Check local Jira automation state.')),15000)
let stopping = false
function shutdown() {
  if (stopping) return
  stopping = true; clearInterval(polling); app.close(); server.close(); server.closeIdleConnections()
  // Do not release ownership until all model operations have observed cancellation.
  const wait = setInterval(() => {
    if (!app.isIdle()) return
    clearInterval(wait)
    for (const path of [join(root, 'session.json'), lockPath]) { try { unlinkSync(path) } catch {} }
  }, 100)
}
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown)
server.on('error', error => { process.stderr.write(error.message + '\n'); shutdown(); process.exitCode = 1 })
