import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js'
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { assert, digest, id, now } from './files.mjs'
import { fields, readOperation, registry } from './connection-profiles.mjs'

const outputLimit = 64 * 1024
const sensitive = /(?:authorization|bearer\s|password|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|-----BEGIN|eyJ[\w-]+\.|gh[pousr]_|sk-[A-Za-z0-9_-]{12})/i
const propertyName = /^(?:id|key|name|title|term|query|text|search|limit|offset|page|count|number|owner|repo|project|team|issueId|issueKey|projectId|teamId|accountId)$/

export function safeOutput(value, secrets = []) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  assert(typeof text === 'string' && text.trim() && Buffer.byteLength(text) <= outputLimit && !sensitive.test(text) && !secrets.some(secret => secret && text.includes(secret)), 'The read result cannot be displayed safely.')
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
}

function compatible(tool) {
  const schema = tool.inputSchema
  if (!readOperation(tool.name) || tool.annotations?.readOnlyHint !== true || tool.annotations?.destructiveHint === true || tool.execution?.taskSupport === 'required') return false
  if (!schema || schema.type !== 'object' || Object.keys(schema).some(key => !['type', 'properties', 'required', 'additionalProperties', 'description', '$schema'].includes(key))) return false
  if (Object.hasOwn(schema, 'additionalProperties') && schema.additionalProperties !== false) return false
  const properties = schema.properties ?? {}, required = schema.required ?? []
  if (typeof properties !== 'object' || Array.isArray(properties) || Object.keys(properties).length > 12 || !Array.isArray(required) || !required.every(key => Object.hasOwn(properties, key))) return false
  return Object.entries(properties).every(([key, rule]) => propertyName.test(key) && rule && ['string', 'integer', 'boolean'].includes(rule.type) && Object.keys(rule).every(name => ['type', 'description', 'title', 'minLength', 'maxLength', 'minimum', 'maximum', 'enum'].includes(name)) && (!rule.enum || Array.isArray(rule.enum) && rule.enum.length <= 32 && rule.enum.every(item => ['string', 'number', 'boolean'].includes(typeof item))))
}

function checkArguments(tool, args, taskUrls) {
  const schema = tool.inputSchema, properties = schema.properties ?? {}
  fields(args, Object.keys(properties))
  assert((schema.required ?? []).every(key => Object.hasOwn(args, key)), 'Missing required read argument.')
  for (const [key, value] of Object.entries(args)) {
    const rule = properties[key]
    if (rule.type === 'string') {
      const mappedUrl = taskUrls?.get(key) === value
      assert(typeof value === 'string' && value.length >= (rule.minLength ?? 1) && value.length <= Math.min(180, rule.maxLength ?? 180) && (mappedUrl || /^[\p{L}\p{N} _@.+-]+$/u.test(value)) && !value.includes('..') && !sensitive.test(value), 'Invalid read text.')
    }
    else if (rule.type === 'integer') assert(Number.isSafeInteger(value) && value >= Math.max(0, rule.minimum ?? 0) && value <= Math.min(10000, rule.maximum ?? 10000), 'Invalid read number.')
    else assert(typeof value === 'boolean', 'Invalid read flag.')
    assert(!rule.enum || rule.enum.includes(value), 'Unsupported read value.')
  }
}

export async function discover(client, signal) {
  const tools = [], names = new Set(), cursors = new Set()
  let cursor
  do {
    signal.throwIfAborted()
    const result = await client.request({ method: 'tools/list', params: cursor ? { cursor } : {} }, ListToolsResultSchema, { signal, timeout: 12000 })
    assert(result.tools.length + names.size <= 128 && cursors.size < 8, 'Tool catalog is too large.')
    for (const tool of result.tools) {
      assert(!names.has(tool.name), 'Duplicate tool name.')
      names.add(tool.name)
      if (compatible(tool)) tools.push(tool)
    }
    cursor = result.nextCursor
    assert(!cursor || cursor.length <= 512 && !cursors.has(cursor), 'Invalid tool cursor.')
    if (cursor) cursors.add(cursor)
  } while (cursor)
  return tools
}

export function validReadSelection(readTools, catalog) {
  return Array.isArray(readTools) && new Set(readTools).size === readTools.length && readTools.every(name => catalog.includes(name))
}

export function publicTools(tools) {
  return tools.map(tool => ({ name: tool.name, parameters: Object.entries(tool.inputSchema.properties ?? {}).map(([name, rule]) => ({ name, type: rule.type, required: (tool.inputSchema.required ?? []).includes(name) })) }))
}

export async function invokeRead(client, tools, input, signal, secrets, taskUrls) {
  const tool = tools.find(item => item.name === input.tool)
  assert(tool && compatible(tool), 'Read tool unavailable.')
  const args = input.arguments ?? {}
  checkArguments(tool, args, taskUrls)
  signal.throwIfAborted()
  const response = await client.callTool({ name: tool.name, arguments: args }, undefined, { signal, timeout: 12000 })
  assert(!response.isError && !response.task && response.content?.every(item => item.type === 'text'), 'Unsupported read result.')
  return safeOutput(response.structuredContent ?? response.content.map(item => item.text).join('\n'), secrets)
}

function launch(profile, args, signal, stdio) {
  signal.throwIfAborted()
  const env = Object.create(null)
  for (const name of profile.env) {
    assert(process.env[name], 'Missing configured environment variable.')
    env[name] = process.env[name]
  }
  const child = spawn(profile.executable, [...profile.args, ...args], { cwd: profile.cwd, env, shell: false, detached: true, windowsHide: true, stdio: [stdio ? 'pipe' : 'ignore', 'pipe', 'ignore'] })
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    child.stdin?.destroy()
    child.stdout.destroy()
    if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL') } catch { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }
    }
  }
  signal.addEventListener('abort', stop, { once: true })
  const closed = new Promise(resolve => child.once('close', (code, reason) => {
    signal.removeEventListener('abort', stop)
    stop()
    resolve({ code, reason })
  }))
  child.on('error', stop)
  return { child, stop, closed, secrets: [...Object.values(env), profile.cwd, profile.executable] }
}

async function cli(profile, args, signal) {
  const process = launch(profile, args, signal, false)
  try {
    const chunks = []
    let bytes = 0
    for await (const chunk of process.child.stdout) {
      bytes += chunk.length
      assert(bytes <= outputLimit, 'CLI output is too large.')
      chunks.push(chunk)
    }
    const exit = await process.closed
    signal.throwIfAborted()
    assert(exit.code === 0 && !exit.reason, 'CLI command failed.')
    return { text: Buffer.concat(chunks).toString('utf8'), secrets: process.secrets }
  } finally { process.stop(); await process.closed }
}

class PrivateStdio {
  constructor(profile, signal) { this.profile = profile; this.signal = signal }
  async start() {
    const running = this.running = launch(this.profile, [], this.signal, true)
    const buffer = new ReadBuffer({ maxBufferSize: 256 * 1024 })
    let bytes = 0, messages = 0
    const fail = () => { running.stop(); this.onerror?.(new Error('Local MCP transport failed.')) }
    running.child.stdin.on('error', fail)
    running.child.stdout.on('error', fail)
    running.child.stdout.on('data', chunk => {
      try {
        bytes += chunk.length
        assert(bytes <= 512 * 1024, 'MCP output is too large.')
        buffer.append(chunk)
        let message
        while ((message = buffer.readMessage())) {
          assert(++messages <= 128 && !('method' in message && 'id' in message), 'Unexpected server request.')
          this.onmessage?.(message)
        }
      } catch { fail() }
    })
    running.closed.then(() => this.onclose?.())
    await once(running.child, 'spawn')
  }
  async send(message) {
    this.signal.throwIfAborted()
    const data = serializeMessage(message)
    assert(Buffer.byteLength(data) <= outputLimit && !this.running.child.stdin.destroyed, 'Invalid MCP request.')
    await new Promise((resolve, reject) => this.running.child.stdin.write(data, error => error ? reject(error) : resolve()))
  }
  async close() { this.running?.stop(); await this.running?.closed }
}

export class LocalConnections {
  constructor(store, active) { this.store = store; this.active = active }
  records() { return this.store.list('local-connections') }
  profiles() {
    let profiles
    try { profiles = registry(this.store).profiles } catch {
      for (const record of this.records()) this.revoke(record)
      throw new Error('Invalid private connection registry. Check its format, ownership and permissions.')
    }
    const records = this.records()
    for (const record of records) {
      const current = profiles.find(item => item.id === record.profileId)
      if (!current || current.revision !== record.profileRevision) this.revoke(record)
    }
    return profiles.map(({ id: profileId, kind, account, revision }) => {
      const record = records.find(item => item.profileId === profileId && item.profileRevision === revision && item.selected)
      return { profileId, kind, account, revision, connection: record ? { id: record.id, status: record.status, checkedAt: record.checkedAt, revision: record.revision, readTools: record.readTools } : null }
    })
  }
  revoke(record) {
    this.active.get(record.id)?.abort()
    if (!record.selected && !record.readTools.length) return
    this.store.put('local-connections', { id: record.id, profileId: record.profileId, profileRevision: record.profileRevision, selected: false, status: 'not_verified', readTools: [], revision: id() })
  }
  select(input) {
    fields(input, ['profileId', 'revision'])
    const profile = this.profiles().find(item => item.profileId === input.profileId && item.revision === input.revision)
    assert(profile, 'Refresh the registered profiles before selecting an account.')
    const key = 'local_' + profile.profileId
    assert(!this.active.has(key), 'Connection is busy.')
    if (profile.connection) return profile.connection
    const record = { id: key, profileId: profile.profileId, profileRevision: profile.revision, selected: true, status: 'not_verified', readTools: [], revision: id() }
    this.store.put('local-connections', record)
    return { id: key, status: record.status, revision: record.revision, readTools: [] }
  }
  get(key) {
    assert(typeof key === 'string' && /^local_[a-z][a-z0-9_-]{0,47}$/.test(key), 'Invalid local connection.')
    const record = this.records().find(item => item.id === key && item.selected)
    assert(record, 'Select a registered connection first.')
    return record
  }
  current(record) {
    const profile = registry(this.store).profiles.find(item => item.id === record.profileId)
    assert(profile && profile.revision === record.profileRevision && this.get(record.id).revision === record.revision, 'The profile changed. Refresh and select it again.')
    return profile
  }
  disconnect(key, revision) {
    const record = this.get(key)
    assert(revision === record.revision, 'Stale connection revision.')
    this.revoke(record)
    return { status: 'not_verified' }
  }
  async perform(action, input, signal) {
    const record = this.get(input.id)
    try {
      assert(input.revision === record.revision, 'Stale connection revision.')
      const profile = this.current(record)
      const read = action === 'read'
      if (read) assert(record.status === 'connected' && record.readTools.includes(input.tool), 'Select a verified read first.')
      if (action === 'tools') {
        assert(record.status === 'connected' && validReadSelection(input.readTools, record.catalog), 'Select discovered reads only.')
        const saved = this.store.put('local-connections', { ...record, readTools: input.readTools, revision: id() })
        return { status: saved.status, revision: saved.revision, readTools: saved.readTools }
      }
      let tools, text
      if (profile.kind === 'cli') {
        assert(input.arguments === undefined, 'CLI reads do not accept arguments.')
        const status = JSON.parse((await cli(profile, profile.status, signal)).text)
        assert(status?.authenticated === true && status.account === profile.account, 'CLI account verification failed.')
        this.current(record)
        tools = profile.reads.map(({ name }) => ({ name, inputSchema: { type: 'object' } }))
        if (read) {
          const operation = profile.reads.find(item => item.name === input.tool)
          assert(operation && record.catalogDigest === digest(tools), 'CLI operation changed.')
          const result = await cli(profile, operation.args, signal)
          text = safeOutput(result.text, result.secrets)
        }
      } else {
        const transport = new PrivateStdio(profile, signal)
        const client = new Client({ name: 'engineer-factory', version: '0.1.0' })
        try {
          await client.connect(transport, { signal, timeout: 12000 })
          tools = await discover(client, signal)
          if (read) {
            assert(record.catalogDigest === digest(tools), 'The tool catalog changed.')
            this.current(record)
            text = await invokeRead(client, tools, input, signal, transport.running.secrets)
          }
        } finally { await transport.close(); await client.close().catch(() => {}) }
      }
      signal.throwIfAborted()
      this.current(record)
      if (read) return { tool: input.tool, text, fetchedAt: now() }
      const catalogDigest = digest(tools)
      const saved = this.store.put('local-connections', { ...record, status: 'connected', checkedAt: now(), revision: id(), catalog: tools.map(tool => tool.name), catalogDigest, readTools: record.catalogDigest === catalogDigest ? record.readTools : [] })
      return { status: saved.status, revision: saved.revision, tools: publicTools(tools), readTools: saved.readTools }
    } catch {
      const latest = this.records().find(item => item.id === record.id)
      if (latest?.selected && latest.revision === record.revision && input.revision === record.revision && action !== 'tools') {
        this.store.put('local-connections', { ...record, status: 'unavailable', checkedAt: now(), revision: id(), readTools: [], catalog: [], catalogDigest: null })
      }
      throw new Error('Local connection failed. Refresh profiles, verify the account in your terminal and reconnect.')
    }
  }
}
