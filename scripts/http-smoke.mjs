import assert from 'node:assert/strict'
import http from 'node:http'

const port=Number(process.env.ENGINEER_FACTORY_PORT||process.env.ENGINEER_LOOP_PORT||4328)
const origin = `http://127.0.0.1:${port}`
const home = await fetch(origin)
assert.equal(home.status, 200)
assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/)
assert.match(await home.text(), /Engineer Factory/)
const script = await fetch(origin + '/app.js')
assert.equal(script.status, 200)
const session = await (await fetch(origin + '/api/session')).json()
const read = await fetch(origin + '/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Engineer-Token': session.token }, body: JSON.stringify({ command: 'overview', input: {} }) })
assert.equal(read.status, 200)
const overview = await read.json()
for(const key of ['projects','tasks','connectors'])assert.ok(Array.isArray(overview[key]))
const denied = await fetch(origin + '/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'overview' }) })
assert.equal(denied.status, 400)
const crossOrigin = await fetch(origin + '/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://untrusted.example', 'X-Engineer-Token': session.token }, body: JSON.stringify({ command: 'overview' }) })
assert.equal(crossOrigin.status, 400)
await new Promise((resolve, reject) => {
  const request = http.get(origin + '/api/session', { headers: { Host: 'untrusted.example' } }, response => {
    try { assert.equal(response.statusCode, 400); response.resume(); resolve() } catch (error) { reject(error) }
  }); request.on('error', reject)
})
console.log('HTTP checks passed: assets, CSP, authenticated overview, missing token, foreign origin and foreign host. No project task or provider call was made.')
