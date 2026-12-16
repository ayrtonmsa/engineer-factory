import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { assert, digest, inside, safePath } from './files.mjs'

const limit = 128 * 1024
const identifier = /^[a-z][a-z0-9_-]{0,47}$/
const account = /^[A-Za-z0-9][A-Za-z0-9_.@+-]{0,95}$/
const unsafe = /(?:delete|remove|create|update|write|mutate|execute|command|shell|script|upload|download|file|directory|filesystem|terminal|process|secret|credential|password|token|admin|grant|revoke|send|publish|deploy|install|patch|destroy|reset|drop|truncate|insert|append|move|rename|save|edit|modify|run|eval|querysql)/i

export function fields(value, allowed) {
  assert(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => allowed.includes(key)), 'Unexpected connection fields.')
}

export function isConnectionVariableName(name) {
  return typeof name === 'string' && /^EF_CONNECTION_[A-Z][A-Z0-9_]{0,63}$/.test(name)
}

export function readOperation(name) {
  return typeof name === 'string' && /^(?:get|list|search|fetch|read)(?:[A-Z][A-Za-z0-9]*|_[a-z][a-z0-9_]*)$/.test(name) && name.length <= 64 && !unsafe.test(name)
}

export function endpointUrl(value) {
  try {
    assert(typeof value === 'string' && value.length <= 512 && value === value.trim() && !/[\\\s?#]/.test(value), 'Invalid endpoint.')
    const url = new URL(value)
    assert(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !url.port, 'Invalid endpoint.')
    assert(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(url.hostname) && !/\.(?:local|localhost|internal|home|lan|invalid)$/i.test(url.hostname), 'Invalid endpoint.')
    const segments = url.pathname.slice(1).split('/')
    if (segments.at(-1) === '') segments.pop()
    assert(segments.every(segment => /^[A-Za-z0-9._~-]+$/.test(segment)) && !/(?:bearer|password|secret|access[_-]?token|api[_-]?key)/i.test(url.pathname), 'Invalid endpoint.')
    return url
  } catch { throw new Error('Provide a public HTTPS MCP endpoint without credentials, query or fragment.') }
}

function privatePath(path, directory) {
  const stat = lstatSync(path)
  assert(realpathSync(path) === resolve(path) && !stat.isSymbolicLink() && (directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1), 'Invalid private path.')
  assert(stat.uid === process.getuid() && !(stat.mode & 0o077), 'Private ownership and permissions are required.')
  return stat
}

function fixedArgs(args) {
  assert(Array.isArray(args) && args.length <= 32 && args.every(arg => typeof arg === 'string' && arg.length <= 512 && !/[\0\r\n]/.test(arg)), 'Invalid fixed arguments.')
}

function executable(path, projects) {
  assert(typeof path === 'string' && isAbsolute(path) && resolve(path) === path && realpathSync(path) === path, 'Invalid executable.')
  const stat = lstatSync(path)
  assert(stat.isFile() && stat.nlink === 1 && (stat.mode & 0o111) && !(stat.mode & 0o022) && [0, process.getuid()].includes(stat.uid), 'Untrusted executable.')
  assert(!projects.some(root => inside(root, path)), 'Project executables are not supported.')
  for (let parent = dirname(path); parent !== dirname(parent); parent = dirname(parent)) {
    const owner = lstatSync(parent)
    assert([0, process.getuid()].includes(owner.uid) && (!(owner.mode & 0o022) || (owner.mode & 0o1000) && owner.uid === 0), 'Untrusted executable directory.')
  }
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]
}

function readRegistry(store) {
  const root = resolve(store.root)
  privatePath(root, true)
  const path = safePath(root, 'connection-profiles.json')
  let before
  try { before = privatePath(path, false) } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, profiles: [], bindings: [] }
    throw error
  }
  assert(before.size <= limit, 'Registry is too large.')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    assert(stat.dev === before.dev && stat.ino === before.ino && stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() && !(stat.mode & 0o077) && stat.size <= limit, 'Registry changed.')
    const bytes = Buffer.alloc(limit + 1)
    let size = 0
    while (size < bytes.length) {
      const length = readSync(fd, bytes, size, bytes.length - size, null)
      if (!length) break
      size += length
    }
    const after = fstatSync(fd), current = privatePath(path, false)
    assert(size === stat.size && size <= limit && after.ctimeMs === stat.ctimeMs && current.ino === stat.ino && current.dev === stat.dev, 'Registry changed.')
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)))
  } finally { closeSync(fd) }
}

export function registry(store) {
  try {
    const value = readRegistry(store)
    fields(value, ['version', 'profiles', 'bindings'])
    assert(value.version === 1 && Array.isArray(value.profiles) && value.profiles.length <= 32 && Array.isArray(value.bindings ?? []) && (value.bindings ?? []).length <= 32, 'Invalid registry.')
    const projects = [...store.list('projects').map(item => item.repository), ...store.list('workspaces').map(item => item.path)].filter(Boolean).map(path => resolve(path))
    const ids = new Set(), bindings = new Map()
    for (const binding of value.bindings ?? []) {
      fields(binding, ['endpoint', 'tokenEnv'])
      const endpoint = endpointUrl(binding.endpoint).href
      assert(isConnectionVariableName(binding.tokenEnv) && !bindings.has(endpoint), 'Invalid environment binding.')
      bindings.set(endpoint, binding.tokenEnv)
    }
    const profiles = value.profiles.map(item => {
      fields(item, ['id', 'kind', 'account', 'executable', 'args', 'cwd', 'env', ...(item.kind === 'cli' ? ['status', 'reads'] : [])])
      assert(['cli', 'stdio'].includes(item.kind) && typeof item.id === 'string' && identifier.test(item.id) && !ids.has(item.id) && typeof item.account === 'string' && account.test(item.account), 'Invalid profile identity.')
      ids.add(item.id)
      fixedArgs(item.args)
      assert(Array.isArray(item.env) && item.env.length <= 8 && new Set(item.env).size === item.env.length && item.env.every(isConnectionVariableName), 'Invalid environment allowlist.')
      assert(typeof item.cwd === 'string' && identifier.test(item.cwd), 'Invalid private working directory.')
      const cwd = safePath(store.root, join('connection-work', item.cwd))
      privatePath(dirname(cwd), true)
      const directory = privatePath(cwd, true)
      assert(!projects.some(root => inside(cwd, root) || inside(root, cwd) && !inside(root, resolve(store.root))), 'Invalid working directory.')
      if (item.kind === 'cli') {
        fixedArgs(item.status)
        assert(item.status.length && Array.isArray(item.reads) && item.reads.length > 0 && item.reads.length <= 24, 'Invalid CLI operations.')
        const names = new Set()
        for (const operation of item.reads) {
          fields(operation, ['name', 'args'])
          assert(readOperation(operation.name) && !names.has(operation.name), 'Invalid CLI read name.')
          names.add(operation.name)
          fixedArgs(operation.args)
          assert(operation.args.length > 0, 'Empty CLI read.')
        }
      }
      const identity = executable(item.executable, projects)
      return { ...item, cwd, revision: digest([item, identity, directory.dev, directory.ino]) }
    })
    return { profiles, bindings }
  } catch { throw new Error('Invalid private connection registry. Check its format, ownership and permissions.') }
}

export function boundVariable(store, endpoint, name) {
  assert(isConnectionVariableName(name) && registry(store).bindings.get(endpointUrl(endpoint).href) === name, 'The environment reference is not authorized for this endpoint.')
  return name
}
