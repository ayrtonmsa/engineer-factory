import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync, mkdirSync, writeFileSync, renameSync, readdirSync } from 'node:fs'
import { dirname, resolve, relative, isAbsolute, join } from 'node:path'
import { execFileSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'

export const digest = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex')
export const now = () => new Date().toISOString()
export const id = () => randomUUID()
export function assert(condition, message) { if (!condition) throw new Error(message) }
export function inside(root, path) { const part = relative(root, path); return part === '' || (!part.startsWith('..' + '/') && part !== '..' && !isAbsolute(part)) }
export function safePath(root, name) {
  assert(typeof name === 'string' && name.length > 0 && !isAbsolute(name) && !name.includes('\\') && !name.includes('\0'), 'Invalid relative path.')
  const base = realpathSync(root)
  const path = resolve(base, name)
  assert(path !== base && inside(base, path), 'Path escapes its owner.')
  let current = base
  for (const part of relative(base, path).split('/')) {
    current = join(current, part)
    if (existsSync(current)) assert(!lstatSync(current).isSymbolicLink(), 'Symbolic links are not supported: ' + name)
  }
  return path
}
export function textFile(path) {
  if (!existsSync(path)) return null
  assert(lstatSync(path).isFile(), 'Expected a regular file: ' + path)
  return readFileSync(path, 'utf8')
}
export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = path + '.' + id() + '.tmp'
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  renameSync(temporary, path)
}
export function readJson(path) { return JSON.parse(readFileSync(path, 'utf8')) }
export function git(root, args, environment = {}, mountArgs = []) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/API_KEY|TOKEN|SECRET|PASSWORD/i.test(name)))
  // Even with optional locks disabled, diff can refresh stat entries after
  // a restore. Inspection must leave the protected worktree index byte-identical.
  const diff = args[0]==='diff' && args[1]==='--no-ext-diff' && args[2]==='--binary'
  const argv = ['-C', root, ...(diff ? ['-c','diff.autoRefreshIndex=false'] : []), ...args]
  const isolated = mountArgs.length > 0
  return execFileSync(isolated ? 'bwrap' : 'git', isolated ? ['--args','0','--','git',...argv] : argv, {
    ...(isolated && {input:Buffer.from(mountArgs.join('\0')+'\0')}), encoding: 'utf8', stdio: [isolated ? 'pipe' : 'ignore', 'pipe', 'pipe'], timeout: 30_000, maxBuffer: 20 * 1024 * 1024, env: { ...inherited, ...environment, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } }).trimEnd()
}
// Preserve literal per-file diff semantics and caller order. A patch body line
// has a diff marker, so an unprefixed "diff --git" starts the next file.
export function* filePatches(root, revisions, paths, contextLines) {
  const args = ['--literal-pathspecs','diff', ...(contextLines == null ? [] : ['-U' + contextLines]),
    '--no-ext-diff','--no-textconv','--no-renames',...revisions,'--']
  for (let start = 0; start < paths.length; start += 32) {
    const batch = paths.slice(start, start + 32)
    const headers = new Map(batch.map(path => ['diff --git a/' + path + ' b/' + path, path]))
    const patches = new Map()
    let fallback = false
    try {
      const raw = git(root, [...args, ...batch])
      if (batch.length === 1) {
        yield {path:batch[0], patch:raw}
        continue
      }
      for (const patch of raw ? raw.split(/\n(?=diff --git )/) : []) {
        const path = headers.get(patch.split('\n',1)[0])
        if (!path || patches.has(path)) { fallback = true; break }
        patches.set(path, patch.trimEnd())
      }
    } catch (error) {
      if (batch.length === 1 || !['ENOBUFS','E2BIG'].includes(error.code)) throw error
      fallback = true
    }
    // Quoted names, custom prefixes, type changes and oversized batches.
    for (const path of batch) yield {path, patch:fallback ? git(root, [...args, path]) : patches.get(path) ?? ''}
  }
}

export async function fetchGit(root, args, environment = {}, execute = promisify(execFile), onProgress = () => {}) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/API_KEY|TOKEN|SECRET|PASSWORD/i.test(name)))
  try {
    const pending = execute('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 180_000, maxBuffer: 20 * 1024 * 1024, env: { ...inherited, ...environment, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } })
    let buffer = ''
    pending.child?.stderr?.on('data', chunk => {
      buffer = (buffer + chunk.toString()).slice(-4096)
      const lines = buffer.split(/[\r\n]/); buffer = lines.pop().slice(-512)
      for (const line of lines) {
        const match = line.match(/^(?:remote: )?(Counting objects|Compressing objects|Receiving objects|Resolving deltas):\s+(\d{1,3})%/)
        if (match && Number(match[2]) <= 100) onProgress({ phase: { 'Counting objects':'counting', 'Compressing objects':'compressing', 'Receiving objects':'receiving', 'Resolving deltas':'resolving' }[match[1]], percent: Number(match[2]) })
      }
    })
    await pending
  } catch (error) {
    if (error.killed || error.code === 'ETIMEDOUT') throw new Error('A busca no origin excedeu 3 minutos. Confira a rede e o acesso Git e tente buscar novamente. Nenhum snapshot foi confirmado.')
    throw new Error('Não foi possível buscar as branches no origin. Confira os nomes das branches, a rede e o acesso Git ao repositório. Nenhum snapshot foi confirmado.')
  }
}
export function gitRoot(path) {
  const root = realpathSync(path)
  assert(realpathSync(git(root, ['rev-parse', '--show-toplevel'])) === root, 'Select the Git checkout root.')
  return root
}
export function workspaceDigest(root, excluded = []) {
  const paths = excluded.length ? ['--', '.', ...excluded.map(path => ':(top,exclude,literal)' + path)] : []
  const names = git(root, ['ls-files', '--others', '--exclude-standard', '-z', ...paths]).split('\0').filter(Boolean).sort()
  const files = names.map(name => {
    const path = safePath(root, name)
    assert(lstatSync(path).isFile(), 'Untracked non-file is unsupported: ' + name)
    return [name, digest(readFileSync(path))]
  })
  return digest([git(root, ['rev-parse', 'HEAD']), git(root, ['diff', '--no-ext-diff', '--binary', 'HEAD', ...paths]), git(root, ['diff', '--cached', '--no-ext-diff', '--binary', ...paths]), files])
}
export function listJson(directory) {
  if (!existsSync(directory)) return []
  return readdirSync(directory).filter(name => name.endsWith('.json')).sort().map(name => readJson(join(directory, name)))
}
