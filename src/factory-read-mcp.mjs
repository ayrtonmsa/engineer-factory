import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { isUtf8 } from 'node:buffer'
import { tmpdir } from 'node:os'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { assert, digest, safePath } from './files.mjs'
import { skillRootPrefixes } from './skill-paths.mjs'
import { isBlockedInstructionPath, prioritizeReviewPaths, protectedPath, secret } from './workspace-context.mjs'

const MAX_RESPONSE_BYTES = 48_000
const DEFAULT_LINE_WINDOW = 250
const MAX_LINE_WINDOW = 500
const MAX_SEARCH_MATCHES = 150
const MAX_BATCH_ITEMS = 8
const GIT_TIMEOUT_MS = 30_000
// MCP clients commonly abandon a tool call after 60 seconds. All items share this limit.
const BATCH_TIME_LIMIT_MS = 40_000
const MAX_BATCH_ERROR_CHARS = 300
const MIN_BATCH_EXTRA_BYTES = 512

const jsonBytes = value => Buffer.byteLength(JSON.stringify(value))

// Reject credential-bearing fields before slicing protected workflow evidence.
// Keep these names aligned with the distribution privacy check. A protected read
// cannot safely return a partial value or rely on a log redactor's output limit.
const workflowCredentialName = /(?:(?:access|refresh|auth|bearer|session|identity|id|api|private|personalAccess|security)[_-]?)?token|(?:client|app|consumer|api|signing)[_-]?secret|password|passwd|secret|api[_-]?key|signature|credential/
const workflowCredentialField = new RegExp(String.raw`(?:\b|_)(?:${workflowCredentialName.source}|(?:proxy-)?authorization|X-Engineer-Token|EF_CONNECTION_[A-Z][A-Z0-9_]{0,63})["']?\]?\s*[:=](?![=>])|[?&#](?:key|auth)\s*=|(?:^|[^\w-])--?(?:${workflowCredentialName.source})(?:\s|[=:])`, 'i')
const workflowCredentialValue = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|glpat-|xox[baprs]-|sk-|npm_|AIza)[\w-]{16,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\beyJ[\w-]{12,}\.eyJ[\w-]{10,}\.[\w-]{10,}|\b(?:Bearer|Basic)\s+[\w.~+/=-]+|[a-z][a-z0-9+.-]*:\/\/[^\s/?#"'<>]+@/i

function normalizeRelPath(input) {
  assert(typeof input === 'string' && input.trim().length > 0 && input.length <= 1024, 'Path must be a nonempty relative path.')
  const cleaned = input.trim().replaceAll('\\', '/')
  assert(!cleaned.includes('\0') && !cleaned.startsWith('/'), 'Absolute or null-byte paths are forbidden.')
  const normalized = posix.normalize(cleaned)
  assert(normalized && normalized !== '.' && normalized !== '..' && !normalized.startsWith('../'), 'Path traversal outside checkout is forbidden.')
  return normalized
}

function isInsideRoot(rootReal, targetReal) {
  return targetReal === rootReal || targetReal.startsWith(rootReal + sep)
}

// Reads never need the user's Git config, helpers, agent sockets or provider tokens.
const readEnv = {PATH:'/usr/bin:/bin',HOME:'/nonexistent',GIT_CONFIG_GLOBAL:'/dev/null',
  GIT_CONFIG_NOSYSTEM:'1',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'none'}
const readConfig = ['-c','core.quotePath=false','-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','-c','credential.helper=']

function runGitReadOnly(cwd, args, { allowExit1 = false, timeout = GIT_TIMEOUT_MS } = {}) {
  try {
    return execFileSync('git', [...readConfig, ...args], {env:readEnv,
      cwd,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      timeout,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    if (allowExit1 && error.status === 1) return error.stdout ? String(error.stdout) : ''
    throw new Error(`Git read failed (${args[0]}): ${String(error.stderr || error.message || '').trim().slice(0, 240)}`)
  }
}

function runGitBuffer(cwd, args, timeout = GIT_TIMEOUT_MS) {
  return execFileSync('git', [...readConfig, ...args], {env:readEnv,
    cwd,
    maxBuffer: 8 * 1024 * 1024,
    timeout,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function assertPolicyAllowed(relPath, instructionPaths, reviewPath = null) {
  const instruction = isBlockedInstructionPath(relPath, instructionPaths)
  const reviewInstruction = instruction && relPath === reviewPath
  assert(!instruction || reviewInstruction, `Access denied for worktree instruction path (use the frozen instructions embedded in the prompt): ${relPath}`)
  // Exempt only the leading dot of a recognized skill root from the hidden-path filter.
  const hiddenSkillRoot = reviewInstruction && relPath.startsWith('.') && skillRootPrefixes.some(prefix => relPath.startsWith(prefix))
  const candidate = hiddenSkillRoot ? relPath.slice(1) : relPath
  const protectedReviewName = reviewInstruction && /(?:^|\/)(?:auth\.json|node_modules)(?:\/|$)/i.test(relPath)
  assert(!protectedPath.test(candidate) && !protectedReviewName, `Access denied for protected path: ${relPath}`)
}

function assertRealHeadPath(rootReal, cwd, relPath, instructionPaths, reviewPath = null) {
  assertPolicyAllowed(relPath, instructionPaths, reviewPath)
  const target = safePath(cwd, relPath)
  const stat = lstatSync(target, { throwIfNoEntry: false })
  assert(stat, `File not found: ${relPath}`)
  const resolved = realpathSync(target)
  assert(isInsideRoot(rootReal, resolved), `Symlink target outside checkout is forbidden: ${relPath}`)
  const realRel = relative(rootReal, resolved).split(sep).join('/')
  assertPolicyAllowed(realRel, instructionPaths, reviewPath)
  const realStat = lstatSync(resolved, { throwIfNoEntry: false })
  assert(realStat?.isFile(), `Path is not a regular file: ${relPath}`)
  return { resolved, realRel }
}

// Keep the longest prefix whose JSON-escaped form fits, without splitting a surrogate pair.
function clipSerialized(text, budget) {
  let low = 0
  let high = Math.min(text.length, budget)
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (jsonBytes(text.slice(0, middle)) - 2 <= budget) low = middle
    else high = middle - 1
  }
  const clipped = text.slice(0, low)
  return /[\uD800-\uDBFF]$/.test(clipped) ? clipped.slice(0, -1) : clipped
}

// A serialized budget is strict and applies to batch items. Single reads always keep their first line.
function sliceLinesWithByteBudget(lines, startLine, endLine, serializedBudget = null) {
  const totalLines = lines.length
  const safeStart = Math.max(1, Math.min(totalLines || 1, Math.floor(startLine || 1)))
  const requestedEnd = endLine ? Math.floor(endLine) : safeStart + DEFAULT_LINE_WINDOW - 1
  const cappedEnd = Math.min(totalLines, Math.max(safeStart, Math.min(requestedEnd, safeStart + MAX_LINE_WINDOW - 1)))
  const out = []
  let bytes = 0
  let actualEnd = safeStart - 1
  let nextStartLine = null
  let partialLine = false
  for (let lineNo = safeStart; lineNo <= cappedEnd; lineNo++) {
    const formatted = `${lineNo}: ${lines[lineNo - 1]}`
    const size = serializedBudget === null ? Buffer.byteLength(formatted) + 1 : jsonBytes(formatted + '\n') - 2
    if (serializedBudget !== null && bytes + size > serializedBudget) {
      nextStartLine = lineNo
      if (!out.length) {
        out.push(clipSerialized(formatted, serializedBudget))
        actualEnd = lineNo
        partialLine = true
      }
      break
    }
    if (serializedBudget === null && out.length && bytes + size > MAX_RESPONSE_BYTES) break
    out.push(formatted)
    bytes += size
    actualEnd = lineNo
  }
  return {
    totalLines,
    startLine: totalLines ? safeStart : 0,
    endLine: totalLines ? actualEnd : 0,
    truncated: partialLine || actualEnd < totalLines,
    content: out.join('\n'),
    ...(nextStartLine !== null && { batchTruncated: { reason: 'shared_response_limit', nextStartLine, ...(partialLine && { partialLine }) } }),
  }
}

export function createReadOnlyTools(config, { clock = () => performance.now() } = {}) {
  const cwd = resolve(config.cwd)
  const rootReal = realpathSync(cwd)
  const baseSha = config.baseSha && /^[a-f0-9]{40}$/.test(config.baseSha) ? config.baseSha : null
  const instructionPaths = Array.isArray(config.instructionPaths) ? config.instructionPaths : []
  const declaredPaths = Array.isArray(config.paths) ? config.paths.filter(p => typeof p === 'string') : []
  const auditPath = typeof config.auditPath === 'string' && config.auditPath ? config.auditPath : null

  const audit = (tool, details = {}) => {
    if (!auditPath) return
    try {
      appendFileSync(auditPath, JSON.stringify({ tool, ...details, at: new Date().toISOString() }) + '\n', { mode: 0o600 })
    } catch {}
  }

  const tools = [
    {
      name: 'list_changed_files',
      description: 'List changed/untracked files in the reviewed checkout with git status and line counts. Optional arguments: { "prefix": "optional/dir/prefix", "limit": 200 }.',
      inputSchema: {
        type: 'object',
        properties: {
          prefix: { type: 'string', description: 'Optional path prefix filter (e.g. "apps/api/").' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Max entries to return (default 200).' },
        },
      },
    },
    {
      name: 'get_file_diff',
      description: 'Return the git unified diff against the pinned base commit for one repository-relative path. Arguments: { "path": "relative/file.ts", "contextLines": 3, "startLine": 1, "endLine": 250 }.',
      inputSchema: {
        type: 'object',
        required: ['path'],
        properties: {
          path: { type: 'string', description: 'Checkout-relative file path.' },
          contextLines: { type: 'integer', minimum: 0, maximum: 10, description: 'Unified diff context lines (default 3).' },
          startLine: { type: 'integer', minimum: 1, description: 'Optional 1-based start line of the diff output for pagination (default 1).' },
          endLine: { type: 'integer', minimum: 1, description: 'Optional 1-based end line of the diff output (default startLine + 249).' },
        },
      },
    },
    {
      name: 'read_file',
      description: 'Read a bounded line range of a repository file at "head" (current checkout, default) or "base" (pinned base commit via git show). Arguments: { "path": "relative/file.ts", "ref": "head", "startLine": 1, "endLine": 250 }.',
      inputSchema: {
        type: 'object',
        required: ['path'],
        properties: {
          path: { type: 'string', description: 'Checkout-relative file path.' },
          ref: { type: 'string', enum: ['head', 'base'], description: 'Version to read: "head" (default) or "base" (pinned base commit).' },
          startLine: { type: 'integer', minimum: 1, description: '1-based start line (default 1).' },
          endLine: { type: 'integer', minimum: 1, description: '1-based end line inclusive (default startLine + 249, max 500 lines).' },
        },
      },
    },
    {
      name: 'search_code',
      description: 'Search literal text in checkout source files using read-only git grep (excludes secrets and worktree instruction files). Arguments: { "query": "SymbolName", "pathPrefix": "optional/dir", "maxMatches": 50 }.',
      inputSchema: {
        type: 'object',
        required: ['query'],
        properties: {
          query: { type: 'string', description: 'Literal text or symbol to search for.' },
          pathPrefix: { type: 'string', description: 'Optional checkout-relative directory or file prefix.' },
          maxMatches: { type: 'integer', minimum: 1, maximum: MAX_SEARCH_MATCHES, description: 'Maximum matches (default 50, max 150).' },
        },
      },
    },
  ]

  const itemSchema = name => tools.find(tool => tool.name === name).inputSchema
  tools.push({
    name: 'read_batch',
    description: `Return several already known file ranges and literal searches in one call (1 to ${MAX_BATCH_ITEMS} items in total). Items take the same arguments and pass the same checks as read_file and search_code. All items share one ${MAX_RESPONSE_BYTES}-byte response. Each result has its type, its index in the input array and its own status or error. batchTruncated marks an item cut by the shared limit. Continue a file from nextStartLine. Arguments: { "files": [{ "path": "relative/file.ts", "startLine": 1, "endLine": 80 }], "searches": [{ "query": "SymbolName" }] }.`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        files: { type: 'array', maxItems: MAX_BATCH_ITEMS, items: itemSchema('read_file'), description: 'File ranges with read_file arguments.' },
        searches: { type: 'array', maxItems: MAX_BATCH_ITEMS, items: itemSchema('search_code'), description: 'Literal searches with search_code arguments.' },
      },
    },
  })

  const frozen = new Map((config.frozenFiles || []).map(file=>[file.path,file.content]))
  if(frozen.size)tools.push({
    name:'read_instruction',
    description:'Read an exact path from the frozen instruction bundle. No checkout fallback.',
    inputSchema:{type:'object',additionalProperties:false,required:['path'],properties:{
      path:{type:'string'},startLine:{type:'integer',minimum:1},endLine:{type:'integer',minimum:1}
    }}
  })

  for (const tool of tools) {
    tool.annotations = {readOnlyHint:true,destructiveHint:false,openWorldHint:false}
  }

  function listChangedFiles(args = {}) {
    const prefix = typeof args.prefix === 'string' && args.prefix.trim() ? args.prefix.trim().replace(/^\/+/, '') : ''
    const limit = Math.max(1, Math.min(500, Number.isInteger(args.limit) ? args.limit : 200))
    const statusMap = new Map()
    const numstatMap = new Map()
    if (baseSha) {
      const nameStatus = runGitReadOnly(cwd, ['diff', '--name-status', '-z', '-M', baseSha, '--'])
      const parts = nameStatus.split('\0')
      for (let i = 0; parts[i];) {
        const status = parts[i++]
        const first = parts[i++]
        const target = status.startsWith('R') ? parts[i++] : first
        if (target) statusMap.set(target, { status, ...(target !== first ? { from: first } : {}) })
      }
      const numstat = runGitReadOnly(cwd, ['diff', '--numstat', '-z', '-M', baseSha, '--'])
      const nums = numstat.split('\0')
      for (let i = 0; nums[i];) {
        const token = nums[i++]
        const [added, removed, rest] = token.split('\t')
        let target = rest
        if (rest === '') {
          // Rename entry in -z numstat emits empty third field followed by old and new paths
          i++
          target = nums[i++]
        }
        if (target) numstatMap.set(target, {
          additions: added === '-' ? null : Number(added),
          deletions: removed === '-' ? null : Number(removed),
        })
      }
    }
    const untracked = runGitReadOnly(cwd, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)
    const isVisible = path => !protectedPath.test(path) && !isBlockedInstructionPath(path, instructionPaths)
    const combined = prioritizeReviewPaths([...statusMap.keys(), ...untracked])
      .filter(isVisible)
      .filter(path => !prefix || path.startsWith(prefix))
    const files = combined.slice(0, limit).map(path => {
      const { status, from } = statusMap.get(path) ?? {}
      return {
        path,
        status: status ?? '?',
        ...(from && isVisible(from) ? { from } : {}),
        ...(numstatMap.get(path) || {}),
      }
    })
    audit('list_changed_files', { prefix, count: files.length, total: combined.length })
    return { baseSha, total: combined.length, truncated: combined.length > files.length, files }
  }

  function getFileDiff(args = {}) {
    const relPath = normalizeRelPath(args.path)
    assertPolicyAllowed(relPath, instructionPaths)
    assert(baseSha, 'No pinned baseSha is configured for diff comparison.')
    const contextLines = Math.max(0, Math.min(10, Number.isInteger(args.contextLines) ? args.contextLines : 3))
    // If file exists in head, verify symlink does not escape checkout.
    const candidate = safePath(cwd, relPath)
    if (lstatSync(candidate, { throwIfNoEntry: false })) {
      assertRealHeadPath(rootReal, cwd, relPath, instructionPaths)
    }
    let patch = runGitReadOnly(cwd, ['--literal-pathspecs', 'diff', `-U${contextLines}`, '--no-ext-diff', '--no-textconv', baseSha, '--', relPath])
    let untrackedFile = false
    if (!patch && existsSync(candidate)) {
      const untracked = runGitReadOnly(cwd, ['ls-files', '--others', '--exclude-standard', '--', relPath]).trim()
      if (untracked) {
        untrackedFile = true
        const { resolved } = assertRealHeadPath(rootReal, cwd, relPath, instructionPaths)
        const bytes = readFileSync(resolved)
        assert(isUtf8(bytes) && !bytes.includes(0), `Binary or non-UTF-8 file cannot be diffed as text: ${relPath}`)
        const text = bytes.toString('utf8')
        assert(!secret.test(text), `Content redacted due to secret pattern in ${relPath}`)
        patch = text.split('\n').map(line => '+' + line).join('\n')
      }
    }
    assert(!secret.test(patch), `Diff redacted due to secret pattern in ${relPath}`)
    const lines = patch ? patch.split('\n') : []
    const sliced = sliceLinesWithByteBudget(lines, args.startLine, args.endLine)
    audit('get_file_diff', { path: relPath, contextLines, lines: lines.length })
    return { path: relPath, baseSha, untrackedFile, empty: lines.length === 0, ...sliced }
  }

  // Batch limits are internal. They bound output and time but never change an access check.
  function readFile(args = {}, limits = null) {
    const relPath = normalizeRelPath(args.path)
    const ref = args.ref === 'base' ? 'base' : 'head'
    const isProtectedWorkflow = relPath === '.github/workflows/validate.yml'
    let bytes
    const developmentConfig = /^(?:[\w-]+\/)*(?:\.swcrc|\.(?:eslintrc|prettierrc)(?:\.(?:json|js|cjs|yaml|yml))?)$/.test(relPath)
    if (config.planning === true && developmentConfig) {
      const unavailable = 'Unavailable tracked development configuration: ' + relPath
      assert(args.path === relPath && (args.ref === undefined || args.ref === 'head') &&
        !protectedPath.test(relPath.replace(/(^|\/)\./, '$1')) && !isBlockedInstructionPath(relPath, instructionPaths), unavailable)
      const entry = runGitBuffer(cwd, ['ls-tree', 'HEAD', '--', relPath], limits?.gitTimeout()).toString().trimEnd()
      const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/.exec(entry)
      assert(match && match[2] === relPath, unavailable)
      const path = safePath(cwd, relPath)
      const stat = lstatSync(path)
      assert(stat.isFile() && stat.nlink === 1 && stat.size <= 65536, unavailable)
      bytes = runGitBuffer(cwd, ['cat-file', 'blob', match[1]], limits?.gitTimeout())
      assert(bytes.equals(readFileSync(path)) && !workflowCredentialField.test(bytes.toString()) &&
        !workflowCredentialValue.test(bytes.toString()), unavailable)
    } else if (isProtectedWorkflow) {
      const grant = config.workflowRead
      const unavailable = 'Protected workflow evidence unavailable or stale. Request a fresh executor-verified snapshot and check the approved plan.'
      assert(args.path === relPath && (args.ref === undefined || args.ref === 'head') &&
        grant?.path === relPath && declaredPaths.includes(relPath) &&
        !isBlockedInstructionPath(relPath, instructionPaths) &&
        ['execute','remediate','simplify','quality','review','understanding','documentation-check'].includes(grant.stage) &&
        [grant.sha256, grant.planDigest, grant.baseline].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)), unavailable)
      try {
        const path = safePath(rootReal, relPath)
        const stat = lstatSync(path)
        assert(stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= 1024 * 1024 && realpathSync(path) === path, unavailable)
        bytes = readFileSync(path)
        assert(bytes.length === stat.size && digest(bytes) === grant.sha256, unavailable)
        const current = lstatSync(path)
        assert(current.isFile() && current.dev === stat.dev && current.ino === stat.ino && current.nlink === 1 &&
          safePath(rootReal, relPath) === path && realpathSync(path) === path, unavailable)
      } catch { throw new Error(unavailable) }
    } else if (ref === 'base') {
      assertPolicyAllowed(relPath, instructionPaths)
      assert(baseSha, 'No pinned baseSha is configured for base reads.')
      try {
        bytes = runGitBuffer(cwd, ['show', `${baseSha}:${relPath}`], limits?.gitTimeout())
      } catch {
        throw new Error(`File not found at base ${baseSha.slice(0, 8)}: ${relPath}`)
      }
    } else {
      const isHeadRequest = args.ref === undefined || args.ref === 'head'
      const reviewPath = isHeadRequest && args.path === relPath && declaredPaths.includes(relPath) ? relPath : null
      const { resolved } = assertRealHeadPath(rootReal, cwd, relPath, instructionPaths, reviewPath)
      const stat = lstatSync(resolved)
      assert(stat.size <= 2 * 1024 * 1024, `File exceeds 2 MiB read limit: ${relPath}`)
      bytes = readFileSync(resolved)
    }
    assert(isUtf8(bytes) && !bytes.includes(0), `Binary or non-UTF-8 file cannot be read as text: ${relPath}`)
    const text = bytes.toString('utf8')
    assert(!secret.test(text), `Content redacted due to secret pattern in ${relPath}`)
    if (isProtectedWorkflow) {
      assert(!workflowCredentialField.test(text) && !workflowCredentialValue.test(text),
        'Workflow contains sensitive content. Request a sanitized, approved snapshot.')
    }
    const lines = text.split('\n')
    const contentBudget = limits && limits.bytes - jsonBytes({ path: relPath, ref, baseSha }) - 300
    assert(!limits || contentBudget >= 256, 'Item metadata exceeds its share of the batch response. Read it separately.')
    const sliced = sliceLinesWithByteBudget(lines, args.startLine, args.endLine, contentBudget)
    const record = limits?.audit || audit
    record('read_file', { path: relPath, ref, startLine: sliced.startLine, endLine: sliced.endLine })
    return { path: relPath, ref, ...(ref === 'base' ? { baseSha } : {}), ...sliced }
  }

  function searchCode(args = {}, limits = null) {
    assert(typeof args.query === 'string' && args.query.trim().length > 0 && args.query.length <= 200, 'Query must be a nonempty string up to 200 characters.')
    const query = args.query
    const maxMatches = Math.max(1, Math.min(MAX_SEARCH_MATCHES, Number.isInteger(args.maxMatches) ? args.maxMatches : 50))
    let prefix = null
    if (typeof args.pathPrefix === 'string' && args.pathPrefix.trim()) {
      prefix = normalizeRelPath(args.pathPrefix)
      assertPolicyAllowed(prefix, instructionPaths)
    }
    const gitArgs = ['grep', '--untracked', '-I', '-n', '-z', '-F', '-e', query, '--', ...(prefix ? [prefix] : ['.'])]
    const matchBudget = limits ? limits.bytes - jsonBytes({ query, pathPrefix: prefix }) - 300 : MAX_RESPONSE_BYTES
    assert(!limits || matchBudget >= 256, 'Item metadata exceeds its share of the batch response. Search separately.')
    const raw = runGitReadOnly(cwd, gitArgs, { allowExit1: true, timeout: limits?.gitTimeout() })
    const matches = []
    let bytes = 0
    let cut = false
    for (const row of raw.split('\n')) {
      if (!row) continue
      const firstSep = row.indexOf('\0')
      if (firstSep < 0) continue
      const secondSep = row.indexOf('\0', firstSep + 1)
      if (secondSep < 0) continue
      const filePath = row.slice(0, firstSep)
      const lineNo = Number(row.slice(firstSep + 1, secondSep))
      const text = row.slice(secondSep + 1)
      if (protectedPath.test(filePath) || isBlockedInstructionPath(filePath, instructionPaths)) continue
      if (secret.test(text)) continue
      const clipped = text.length > 300 ? text.slice(0, 300) + '…' : text
      const entry = { path: filePath, line: lineNo, text: clipped }
      const size = jsonBytes(entry) + (limits ? 1 : 0)
      if (matches.length >= maxMatches) break
      if (bytes + size > matchBudget) {
        cut = Boolean(limits)
        break
      }
      matches.push(entry)
      bytes += size
    }
    const record = limits?.audit || audit
    record('search_code', { query: secret.test(query) ? '[redacted]' : query.slice(0, 60), pathPrefix: prefix, matches: matches.length })
    return { query, pathPrefix: prefix, count: matches.length, truncated: cut || matches.length >= maxMatches, matches,
      ...(cut && { batchTruncated: { reason: 'shared_response_limit' } }) }
  }

  function readBatch(args = {}) {
    assert(args && typeof args === 'object' && !Array.isArray(args) && Object.keys(args).every(key => ['files', 'searches'].includes(key)),
      'A batch accepts only files and searches.')
    const { files = [], searches = [] } = args
    assert(Array.isArray(files) && Array.isArray(searches), 'Batch files and searches must be arrays.')
    const items = [
      ...files.map((input, index) => ({ type: 'file', index, input })),
      ...searches.map((input, index) => ({ type: 'search', index, input })),
    ]
    assert(items.length >= 1 && items.length <= MAX_BATCH_ITEMS, `A batch requires 1 to ${MAX_BATCH_ITEMS} items in total.`)
    audit('read_batch', { items: items.length })
    const deadline = clock() + BATCH_TIME_LIMIT_MS
    const timeMessage = 'Batch time limit reached. Retry this item separately.'
    let rejected = 0
    let remaining = MAX_RESPONSE_BYTES - 100
    // Reads never exceed the given share, including the comma that separates results.
    const read = ({ type, index, input }, share) => {
      let details = {}
      assert(clock() < deadline, timeMessage)
      assert(input && typeof input === 'object' && !Array.isArray(input), 'Batch item must be an object.')
      const limits = {
        bytes: share - 100,
        gitTimeout: () => Math.max(1, Math.min(GIT_TIMEOUT_MS, Math.floor(deadline - clock()))),
        audit: (tool, value) => { details = value },
      }
      const entry = { type, index, status: 'ok', ...(type === 'file' ? readFile(input, limits) : searchCode(input, limits)) }
      assert(jsonBytes(entry) + 1 <= share, 'Item exceeds its share of the batch response. Read it separately.')
      return { entry, details }
    }
    // Reserve the response envelope, then give each item an equal share of what remains.
    const outcomes = items.map((item, position) => {
      let outcome
      try {
        outcome = read(item, Math.floor(remaining / (items.length - position)))
      } catch (error) {
        const message = clock() >= deadline ? timeMessage : String(error?.message || 'Read-only MCP tool error.')
        outcome = { entry: { type: item.type, index: item.index, status: 'error', error: message.slice(0, MAX_BATCH_ERROR_CHARS) }, details: {} }
        rejected++
      }
      remaining -= jsonBytes(outcome.entry) + 1
      return outcome
    })
    // Small items leave unused space. Offer it once to the items that the first pass cut.
    const cut = items.flatMap((item, position) => outcomes[position].entry.batchTruncated ? [position] : [])
    for (const [order, position] of cut.entries()) {
      const extra = Math.floor(remaining / (cut.length - order))
      if (extra < MIN_BATCH_EXTRA_BYTES) continue
      const used = jsonBytes(outcomes[position].entry) + 1
      try {
        const outcome = read(items[position], used + extra)
        remaining += used - jsonBytes(outcome.entry) - 1
        outcomes[position] = outcome
      } catch {} // The first bounded result remains valid when the retry cannot finish.
    }
    const results = outcomes.map(({ entry, details }, position) => {
      audit(items[position].type === 'file' ? 'read_file' : 'search_code', { batch: true, index: entry.index,
        status: entry.status === 'error' ? 'rejected' : entry.batchTruncated ? 'truncated' : 'ok', ...details })
      return entry
    })
    return { items: items.length, rejected, results }
  }

  function dispatch(name, args) {
    if (name==='read_instruction' && frozen.size) {
      const path=normalizeRelPath(args?.path)
      const text=frozen.get(path)
      assert(typeof text==='string' && !secret.test(text),'Unavailable frozen instruction.')
      const result=sliceLinesWithByteBudget(text.split('\n'),args.startLine,args.endLine)
      assert(Buffer.byteLength(result.content)<=MAX_RESPONSE_BYTES,'Instruction exceeds response limit.')
      audit(name,{path})
      return {path,...result}
    }
    if (name === 'list_changed_files') return listChangedFiles(args)
    if (name === 'get_file_diff') return getFileDiff(args)
    if (name === 'read_file') return readFile(args)
    if (name === 'search_code') return searchCode(args)
    if (name === 'read_batch') return readBatch(args)
    throw new Error(`Unknown read-only tool: ${name}`)
  }

  // Rejected calls are round trips too. Record them without their raw arguments.
  function call(name, args) {
    try {
      return dispatch(name, args)
    } catch (error) {
      audit(tools.some(tool => tool.name === name) ? name : 'unknown', { status: 'rejected' })
      throw error
    }
  }

  return { tools, call }
}

export function createReadOnlyMcpServer(config) {
  const { tools, call } = createReadOnlyTools(config)
  const server = new Server(
    { name: 'factory-read', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }))
  server.setRequestHandler(CallToolRequestSchema, async request => {
    try {
      const data = call(request.params.name, request.params.arguments || {})
      return { content: [{ type: 'text', text: JSON.stringify(data) }] }
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text', text: String(error?.message || 'Read-only MCP tool error.') }],
      }
    }
  })
  return server
}

const mcpEntrypoint = fileURLToPath(import.meta.url)

export function prepareReadMcpSession(provider, { cwd, baseSha = null, paths = [], instructionPaths = [], workspace = null, frozenFiles = [], planning = false, workflowRead = null } = {}) {
  if (!['gemini', 'claude', 'codex'].includes(provider) || !cwd) return null
  if (!lstatSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return null
  const dir = mkdtempSync(join(tmpdir(), 'factory-read-mcp-'))
  const ownWorkspace = !workspace
  const activeWorkspace = workspace || join(dir, 'workspace')
  let pluginDir = null
  const cleanup = () => {
    if (pluginDir && !ownWorkspace) rmSync(pluginDir, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    if (ownWorkspace) mkdirSync(activeWorkspace, { recursive: true, mode: 0o700 })
    const configPath = join(dir, 'mcp-session.json')
    const auditPath = join(dir, 'mcp-audit.jsonl')
    writeFileSync(configPath, JSON.stringify({
      cwd: resolve(cwd),
      baseSha: baseSha && /^[a-f0-9]{40}$/.test(baseSha) ? baseSha : null,
      paths: Array.isArray(paths) ? paths : [],
      ...(planning === true && {planning:true}),
      ...(workflowRead && { workflowRead }),
      instructionPaths: Array.isArray(instructionPaths) ? instructionPaths : [],
      auditPath,
      ...(provider==='codex' && {frozenFiles:frozenFiles.map(({path,content})=>({path,content}))}),
    }), { mode: 0o600 })
    const serverEntry = { command: process.execPath, args: [mcpEntrypoint, configPath] }
    let claudeMcpConfigPath = null
    if (provider === 'gemini') {
      pluginDir = join(activeWorkspace, '.agents', 'plugins', 'factory')
      mkdirSync(pluginDir, { recursive: true, mode: 0o700 })
      writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({ name: 'factory' }), { mode: 0o600 })
      writeFileSync(join(pluginDir, 'mcp_config.json'), JSON.stringify({ mcpServers: { read: serverEntry } }), { mode: 0o600 })
    } else if(provider==='claude') {
      claudeMcpConfigPath = join(dir, 'claude-mcp-config.json')
      writeFileSync(claudeMcpConfigPath, JSON.stringify({ mcpServers: { factory_read: serverEntry } }), { mode: 0o600 })
    }
    const readAudit = () => {
      let raw
      try { raw = readFileSync(auditPath, 'utf8') } catch { return [] }
      // A terminated server can leave a partial last line.
      return raw.split('\n').flatMap(line => {
        try {
          const entry = JSON.parse(line)
          return entry && typeof entry === 'object' ? [entry] : []
        } catch { return [] }
      })
    }
    // Numbers only. Null means that no call was recorded, not a measured zero.
    const readActivity = () => {
      const totals = { calls: 0, batchCalls: 0, batchItems: 0, rejectedItems: 0 }
      for (const entry of readAudit()) {
        if (entry.batch === true) {
          totals.batchItems++
          if (entry.status === 'rejected') totals.rejectedItems++
        } else {
          totals.calls++
          if (entry.tool === 'read_batch') totals.batchCalls++
        }
      }
      return totals.calls ? totals : null
    }
    return { workspace: activeWorkspace, serverEntry, claudeMcpConfigPath, configPath, auditPath, readAudit, readActivity, cleanup }
  } catch (error) {
    cleanup()
    throw error
  }
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === mcpEntrypoint
if (isEntrypoint) {
  const configPath = process.argv[2]
  if (!configPath) {
    process.stderr.write('Missing MCP session config path.\n')
    process.exit(1)
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8'))
  const server = createReadOnlyMcpServer(config)
  await server.connect(new StdioServerTransport())
}
