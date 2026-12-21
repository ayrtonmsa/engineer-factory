import { proseLanguage } from './locale.mjs'
import { execFile } from 'node:child_process'
import { promisify, stripVTControlCharacters } from 'node:util'
import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { assert, digest, id, now } from './files.mjs'
import { namedTestCandidates } from './change-evidence.mjs'
import { changedReviewPaths } from './stage-contract.mjs'
import { stagePolicy, reasoningEfforts } from './model-policy.mjs'
import { providerName, withStageProviders } from './provider-policy.mjs'
import { usageBreakdown } from './usage.mjs'
import { resolveValidationExecutable, validationSandbox } from './lint-preflight.mjs'

const exec = promisify(execFile)

export const focusedModes = Object.freeze(['isolated', 'integration'])
export const recipeModes = Object.freeze([...focusedModes, 'typecheck', 'openapi','full'])
export const mergeOnlyRecipe = mode => recipeModes.includes(mode) && !focusedModes.includes(mode)
export const sandboxedRecipe = mode => recipeModes.includes(mode) && mode !== 'integration'

export function validationScope(mode, recipe) {
  return mergeOnlyRecipe(mode) && !recipe?.pathPattern ? 'project' : 'touched-' + mode
}
const MAX_OUTPUT_CHARS = 24_000

export const testTriageSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string', description: 'One-sentence summary of the test failure run.' },
    failures: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          testName: { type: 'string', description: 'Exact failing test or suite name from output.' },
          file: { type: 'string', description: 'Relative path of the failing test or source file.' },
          line: { type: 'string', description: 'Line number digits only (e.g. "44"), or "" if unknown.' },
          error: { type: 'string', description: 'Exact assertion or runtime error message.' },
          suspectedCause: { type: 'string', description: 'Concise probable cause grounded strictly in the log.' },
        },
        required: ['testName', 'file', 'line', 'error', 'suspectedCause'],
      },
    },
  },
  required: ['summary', 'failures'],
}

const credentialName = /(?:(?:access|refresh|auth|bearer|session|identity|id|api|private|personalAccess|security)[_-]?)?token|(?:client|app|consumer|api|signing)[_-]?secret|password|passwd|secret|api[_-]?key|signature|credential/
const recipeCredential = new RegExp(String.raw`(?:^|[\s_?&#;+"'-])(?:${credentialName.source})(?:["']?\s*[=:]|\s|$)`, 'i')
const horizontalSpace = /[^\S\r\n\u2028\u2029]/
const credentialParameter = String.raw`[?&#](?:${credentialName.source}|key|auth)${horizontalSpace.source}*=${horizontalSpace.source}*`
const quotedAssignmentValue = new RegExp(String.raw`^${horizontalSpace.source}*\\*["']`)
const credentialField = String.raw`(?:${credentialName.source}|[?&#](?:key|auth))["']?${horizontalSpace.source}*[=:]${horizontalSpace.source}*`
const jsonCredentialField = String.raw`"(?:${credentialName.source})"[ \t\r\n]*:[ \t\r\n]*(?=")`
const credentialOption = String.raw`--?(?:${credentialName.source})(?:\s*[=:]\s*|[ \t]+)`
const nextParameter = new RegExp(String.raw`(?:&[\w.~-]+=|${credentialParameter})`, 'iy')
const embeddedCredential = new RegExp(String.raw`(?:${credentialField}|${credentialOption})`, 'iy')
const adjacentQuotedCredential = new RegExp(String.raw`[,;](?=["']?${credentialField}\\?["'])`, 'iy')
const compactFieldStart = new RegExp(String.raw`(?<=[,;]${horizontalSpace.source}*["']?)`, 'y')
const completeCompactValue = /(["'])(?:\\[^\r\n\u2028\u2029]|[^"'\\=:\r\n\u2028\u2029])*\1(?=[,;]|$)/my
const remainingLine = /[^\r\n\u2028\u2029]*/y
const jsonStringEnd = /"(?=\s*(?:,\s*"(?:[^"\\\r\n]|\\(?:["\\\/bfnrt]|u[\da-fA-F]{4}))*"\s*:|[}\]]\s*(?:[,}\]]|$)))/my

function credentialBoundary(text, index) {
  // Only hand off complete assignments to the structured field sanitizer.
  const boundary = /[?&#]/.test(text[index]) ? nextParameter : adjacentQuotedCredential
  boundary.lastIndex = index
  return boundary.test(text)
}

function isEnclosingJsonQuote(text, index) {
  jsonStringEnd.lastIndex = index
  return jsonStringEnd.test(text) && /(?:^|[:,\[\r\n])[ \t]*"(?:[^"\\\r\n]|\\.)*$/.test(text.slice(0, index))
}

function credentialParameterEnd(text, start) {
  let index = start
  const hasLineCharacter = () => index < text.length && !/[\r\n\u2028\u2029]/.test(text[index])
  let delimiter = '', closed = false, ambiguous = false
  while (hasLineCharacter()) {
    const escapeStart = index
    while (text[index] === '\\') index++
    if (!hasLineCharacter()) break
    const escapes = index - escapeStart
    const char = text[index]
    // Keep the enclosing JSON quote, including after an empty or truncated value.
    if (char === '"' && escapes % 2 === 0 && isEnclosingJsonQuote(text, index)) break
    if (ambiguous) {
      index++
      continue
    }
    const inQuotedValue = delimiter !== '' && !closed
    if (char === '"' || char === "'") {
      const quote = text.slice(escapeStart, index + 1)
      if (escapeStart === start && escapes <= 1) {
        delimiter = quote
      } else if (inQuotedValue && quote === delimiter) {
        // A matching quote can open a spaced option or another field.
        const next = index + 1
        if (horizontalSpace.test(text[escapeStart - 1])) {
          ambiguous = true
        } else if (credentialBoundary(text, next)) {
          return next
        } else if (/[,;#]/.test(text[next])) {
          closed = true
        } else {
          // Keep scanning only for a verified enclosing JSON quote or line end.
          ambiguous = true
        }
      } else if (!inQuotedValue || escapes % 2 === 0) {
        // Never resume inside a field whose opening quote was consumed.
        ambiguous = true
      }
    } else if (!escapes) {
      if (inQuotedValue) {
        // A later assignment can use the same quote as the unfinished value.
        if (credentialBoundary(text, index) || (/[=:]/.test(char) && quotedAssignmentValue.test(text.slice(index + 1)))) ambiguous = true
      } else if (credentialBoundary(text, index)) {
        break
      } else {
        // Never stop at whitespace after consuming another credential's name.
        embeddedCredential.lastIndex = index
        if (embeddedCredential.test(text) || (closed && (horizontalSpace.test(char) || /[=:]/.test(char)))) {
          ambiguous = true
        } else if (!delimiter && horizontalSpace.test(char)) {
          break
        }
      }
    }
    index++
  }
  return index
}
// Commas delimit structured fields but can be part of an unquoted command-line argument.
const outputCredential = new RegExp([
  String.raw`(${credentialParameter}|${credentialField}(?=\\["']))`,
  String.raw`(${credentialOption}|${credentialField}|${jsonCredentialField})(["'])(?:\\.|[^\\])*?(?:\3|\\?$)`,
  String.raw`(${credentialOption})[^\s"']+`,
  String.raw`(${credentialField})[^\s,"']+`,
].join('|'), 'gis')

function compactCredentialEnd(text, index, start, end) {
  compactFieldStart.lastIndex = index
  if (!compactFieldStart.test(text)) return end
  completeCompactValue.lastIndex = start
  if (completeCompactValue.test(text) || (text[start] === '"' && isEnclosingJsonQuote(text, end - 1))) return end
  // A later field's opening quote cannot safely close a truncated assignment.
  remainingLine.lastIndex = start
  remainingLine.test(text)
  return remainingLine.lastIndex
}

function redactCredentials(text) {
  let output = '', offset = 0, match
  outputCredential.lastIndex = 0
  while ((match = outputCredential.exec(text))) {
    const [, parameter, quoted, quote = '', option, field] = match
    output += text.slice(offset, match.index) + `${parameter || quoted || option || field}${quote}[redacted]${quote}`
    if (parameter) outputCredential.lastIndex = credentialParameterEnd(text, outputCredential.lastIndex)
    if (quoted) outputCredential.lastIndex = compactCredentialEnd(text, match.index, match.index + quoted.length, outputCredential.lastIndex)
    offset = outputCredential.lastIndex
  }
  return output + text.slice(offset)
}

export function redactTestOutput(text = '') {
  const sanitized = String(text || '')
    .replace(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g, '[redacted-key]')
    .replace(/(?:sk-|gh[pousr]_|github_pat_|AKIA)[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._+/=-]+/gi, '$1 [redacted]')
    .replace(/\b(?:xox[baprs]-|ASIA)[A-Za-z0-9_-]+|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted]')
  return redactCredentials(sanitized)
    .replace(/([a-z][a-z+.-]*:\/\/)[^\s/]+@/gi, '$1[redacted]@')
    .slice(0, MAX_OUTPUT_CHARS)
}

function assertRecipeText(value) {
  const invalid = 'Use credential-free recipe values without control characters.'
  let text = value
  for (let depth = 0; depth < 3; depth++) {
    assert(!/[\u0000-\u001f\u007f]/.test(text) && !/[?&#](?:key|auth)\s*=/i.test(text) && !recipeCredential.test(text) &&
      !/-----BEGIN [^-]*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA)[A-Za-z0-9_-]{8,}|\b(?:Bearer|Basic)\s+\S+|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|[a-z][a-z+.-]*:\/\/[^\s/]+@/i.test(text), invalid)
    if (!/%[a-f\d]{2}/i.test(text)) return
    try { text = decodeURIComponent(text) } catch { throw new Error(invalid) }
  }
  throw new Error(invalid)
}

const executableName = command => basename(command).toLowerCase().replace(/\.(?:exe|cmd)$/, '')
const shellDispatcher = /^(?:sh|bash|dash|ash|zsh|ksh|csh|tcsh|fish|cmd|powershell|pwsh|env|busybox)$/

// Strip only leading switches that take no separate operand in a short option group.
const interpreterOptions = new Map([
  ['python', {flags:/^-[bBdEhiIOPqRsSuvVx]+/, inline:/^-c/, operand:/^(?:-[WX]|--check-hash-based-pycs)$/}],
  ['ruby', {flags:/^-[acdlnpsSvwWy012]+/, inline:/^-e/, operand:/^-[CEIr]$/}],
  ['perl', {flags:/^-[acdfghlnpsStTuUvVwWX0-7]+/, inline:/^-[eE]/, operand:/^-I$/}],
  ['php', {flags:/^-[aehilmnsuvwx]+/, inline:/^-[rBRE]|^--(?:run|process-begin|process-code|process-end)(?:=|$)/,
    operand:/^(?:-[cdzSt]|--(?:php-ini|define|zend-extension|server|docroot))$/}],
])

function assertRecipeInvocation(executable, args) {
  const invalid = 'Inline code is not a validation recipe argument.'
  const javascript = /^(?:node(?:js)?|deno|bun)$/.test(executable)
  const interpreter = interpreterOptions.get(/^python[\d.]*$/.test(executable) ? 'python' : executable)
  const manager = /^(?:npm|npx|pnpm|pnpx|yarn|yarnpkg)$/.test(executable)
  const separator = args.indexOf('--')
  let options = manager && separator >= 0 ? args.slice(0, separator) : args
  if (manager) {
    const direct = executable === 'npx' || executable === 'pnpx'
    const operation = options.findIndex(arg => ['exec','x','dlx','run','run-script'].includes(arg))
    const delegated = direct || ['exec','x','dlx'].includes(options[operation])
    if (delegated) {
      assert(direct || !(/^yarn(?:pkg)?$/.test(executable) && options[operation] === 'exec'), invalid)
      let index = direct ? 0 : operation + 1
      // Only consume manager options with an unambiguous operand count.
      while (args[index]?.startsWith('-')) {
        const option = args[index++]
        if (option === '--') break
        if (option === '--package' || (direct && option === '-p')) {
          assert(args[index] && !args[index].startsWith('-') && !['{paths}','{pathsJson}'].includes(args[index]), invalid)
          index++
          continue
        }
        assert(/^(?:-y|--yes|--no|--no-install|--offline|--silent|--quiet|--package=\S+)$/.test(option), invalid)
      }
      const command = args[index]
      assert(command && /^(?:@[\w.-]+\/)?[\w./][\w./-]*$/.test(command), invalid)
      const target = executableName(command)
      assert(target && !shellDispatcher.test(target), invalid)
      const forwarded = args.slice(index + 1)
      // npm consumes its own separator even when it follows the command.
      if (executable === 'npm' && separator > index) forwarded.splice(separator - index - 1, 1)
      assertRecipeInvocation(target, forwarded)
      if (executable !== 'npm') options = options.slice(0, index)
    }
    assert(!options.some(arg => /^(?:--call|--shell-mode)(?:=|$)|^-c(?:=|$)/i.test(arg)), invalid)
    if (delegated) options = direct ? [] : options.slice(0, operation)
  }
  for (let index = 0; index < options.length; index++) {
    const arg = options[index]
    if (javascript || interpreter) {
      if (arg === '--') break
      // The path list can expand to zero arguments, so it cannot establish a script boundary.
      if (arg === '{paths}') continue
      if (index === 0 && (executable === 'deno' || executable === 'bun')) {
        assert(arg !== 'eval', invalid)
        if (arg === 'run') continue
      }
      if (!arg.startsWith('-') || arg === '-') break
      const option = interpreter ? arg.replace(interpreter.flags, '-') : arg
      assert(!(javascript ? /^-[ep]/ : interpreter.inline).test(option), invalid)
      // Skip operands of runtime options before looking for the entry script.
      if (javascript && /^(?:-r|-C|--require|--import|--loader|--experimental-loader|--conditions|--env-file|--env-file-if-exists|--title|--input-type|--test-reporter|--test-reporter-destination|--test-name-pattern|--test-skip-pattern|--test-concurrency|--test-timeout|--test-shard|--inspect-port|--icu-data-dir|--openssl-config|--redirect-warnings|--diagnostic-dir)$/.test(arg)) {
        index++
        continue
      }
      if (interpreter?.operand.test(option) && options[index + 1] !== '{paths}') {
        index++
        continue
      }
    }
    assert(!/^(?:--eval|--print|--shell|--command|--script-shell)(?:=|$)/i.test(arg), invalid)
  }
}

function validateSingleRecipe(mode, raw) {
  assert(recipeModes.includes(mode), 'Invalid validation recipe mode.')
  assert(raw && typeof raw === 'object' && !Array.isArray(raw), 'Invalid test recipe.')
  assert(Object.keys(raw).every(key => ['mode','command','args','pathPattern','prerequisites','timeoutMs'].includes(key)) &&
    (raw.mode === undefined || raw.mode === mode), 'Invalid validation recipe fields.')
  assert(typeof raw.command === 'string', 'Test recipe command must be an explicit executable.')
  const command = raw.command.trim()
  assertRecipeText(command)
  assert(!mergeOnlyRecipe(mode) || (!isAbsolute(command) && !command.split('/').includes('..') && !command.startsWith('-')),
    'Use an executable name or a workspace-relative executable for project checks.')
  const executable = executableName(command)
  assert(!shellDispatcher.test(executable), 'Shell and command dispatchers are not validation executables.')
  assert(command && !/[\s;|&$><`"'\\]/.test(command), 'Test recipe command must be an explicit executable without shell syntax.')
  assert(Array.isArray(raw.args), 'Test recipe args must be an array of strings.')
  const args = raw.args.map(item => {
    assert(typeof item === 'string' && item.length <= 8192, 'Invalid test recipe argument.')
    assertRecipeText(item)
    return item
  })
  assert(args.length <= 256, 'Too many validation recipe arguments.')
  assertRecipeInvocation(executable, args)
  assert(raw.pathPattern == null || typeof raw.pathPattern === 'string', 'Invalid pathPattern regex in test recipe.')
  const pathPattern = raw.pathPattern?.trim() || ''
  assert(mode!=='full' || !pathPattern && !args.some(arg=>arg.includes('{paths}') || arg.includes('{pathsJson}')),
    'Full validation must run without changed-path filters.')
  assert(pathPattern.length <= 1000, 'Validation path pattern is too long.')
  assertRecipeText(pathPattern)
  if (pathPattern) {
    try { new RegExp(pathPattern) } catch { assert(false, 'Invalid pathPattern regex in test recipe.') }
  }
  assert(raw.prerequisites == null || typeof raw.prerequisites === 'string', 'Invalid validation prerequisites.')
  const prerequisites = raw.prerequisites?.trim() || ''
  assert(prerequisites.length <= 500, 'Validation prerequisites are too long.')
  assertRecipeText(prerequisites)
  assert(raw.timeoutMs == null || typeof raw.timeoutMs === 'number' ||
    (typeof raw.timeoutMs === 'string' && /^\d+$/.test(raw.timeoutMs)), 'Invalid validation timeout.')
  const timeoutMs = raw.timeoutMs == null ? 120_000 : Number(raw.timeoutMs)
  assert(Number.isInteger(timeoutMs) && timeoutMs >= 5_000 && timeoutMs <= 600_000, 'timeoutMs must be between 5000 and 600000.')
  return { mode, command, args, pathPattern, prerequisites, timeoutMs }
}

export function validateTestRecipes(input = {}) {
  assert(input && typeof input === 'object' && !Array.isArray(input), 'Invalid test recipes payload.')
  assert(Object.keys(input).every(mode => recipeModes.includes(mode)), 'Unknown validation recipe mode.')
  const recipes = {}
  for (const mode of recipeModes) {
    if (input[mode] != null) recipes[mode] = validateSingleRecipe(mode, input[mode])
  }
  const keys = Object.keys(recipes)
  return {
    recipes,
    digest: keys.length ? digest(recipes) : null,
  }
}

function expandArgs(args, paths) {
  const expanded = []
  for (const arg of args) {
    if (arg === '{paths}') {
      for (const item of paths) expanded.push(item)
    } else if (arg === '{pathsJson}') {
      expanded.push(JSON.stringify(paths))
    } else {
      expanded.push(arg)
    }
  }
  return expanded
}

export function focusedTestTool(task, mode, modules) {
  const recipe = task.project?.testRecipes?.[mode]
  if (!recipe) return {status:'not_declared',reason:'recipe_not_declared'}
  const tool = resolveValidationExecutable(task.cwd,recipe.command,{modules:sandboxedRecipe(mode) ? modules : [],integration:mode === 'integration'})
  return tool.command ? {status:'ready',reason:'binary_resolved',...tool} : {status:'missing_binary',reason:tool.reason}
}

export async function probeFocusedSandbox(task, modules, signal) {
  try {
    await exec('bwrap',[...validationSandbox(task.cwd,modules),'/bin/true'],{signal,timeout:10_000,maxBuffer:4096})
    return true
  } catch (error) {
    if (signal?.aborted) throw error
    return false
  }
}

export const focusedTestRecipeDigest = recipe => digest(recipe ?? null)

export function focusedTestPaths(task, recipe, {includePlanned = false, requireDiff = false} = {}) {
  let changed = []
  try { changed = changedReviewPaths(task) }
  catch { if (requireDiff) return null }
  const planned = task.plan?.paths || []
  const candidates = mergeOnlyRecipe(recipe.mode) ? changed
    : includePlanned ? [...new Set([...changed,...planned])] : changed.length ? changed : planned
  const matcher = recipe.pathPattern ? new RegExp(recipe.pathPattern) : null
  if (matcher && recipe.mode==='isolated' && candidates.length) {
    const related=namedTestCandidates(task.cwd,candidates,Infinity).map(item=>item.path)
    return [...new Set([...candidates,...related])].filter(path=>matcher.test(path))
  }
  return matcher ? candidates.filter(path=>matcher.test(path)) : [...candidates]
}

export function hasMatchingRecipeFiles(task, recipe, scope) {
  if (scope === 'project') return true
  const paths = focusedTestPaths(task, recipe, {requireDiff:true})
  return paths === null ? null : paths.length > 0
}

export function previewFocusedTests(task, mode = 'isolated', prepared = null) {
  assert(focusedModes.includes(mode), 'Selecione o modo isolated ou integration.')
  return previewValidationRecipe(task, mode, prepared)
}

export function previewValidationRecipe(task, mode, prepared) {
  assert(recipeModes.includes(mode), 'Invalid validation recipe mode.')
  const recipe = task?.project?.testRecipes?.[mode]
  assert(recipe, `Nenhuma receita de testes focados (${mode}) configurada para este projeto.`)
  const scope = validationScope(mode, recipe)
  const needsPaths = scope !== 'project' || recipe.args.some(arg => ['{paths}','{pathsJson}'].includes(arg))
  const paths = needsPaths ? focusedTestPaths(task, recipe, {requireDiff:mergeOnlyRecipe(mode)}) : []
  assert(paths !== null, 'Cannot determine the reviewed paths for this validation recipe.')
  const resolvedArgs = expandArgs(recipe.args, paths)
  const recipeDigest = task.project.testRecipesDigest || digest(task.project.testRecipes)
  const preview = {
    taskId: task.id,
    baseline: task.baseline || task.baseSha || '',
    mode,
    scope,
    command: recipe.command,
    args: resolvedArgs,
    paths,
    prerequisites: recipe.prerequisites || '',
    timeoutMs: recipe.timeoutMs || 120_000,
    requiresDependencyConfirmation: mode === 'integration',
    recipeDigest,
    ...(prepared ? { validationIdentity:prepared.identity } : {}),
  }
  return { ...preview, digest: digest(preview) }
}

function sanitizedHostEnv() {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(?:OPENAI|ANTHROPIC|CLAUDE|GEMINI|GH|GITHUB|JIRA|LINEAR|AWS)_(?:API_)?(?:KEY|TOKEN|SECRET)/i.test(key)) continue
    env[key] = value
  }
  return env
}

function processFailure(error, start, isolated = false) {
  const stderr = error.stderr || ''
  const sandbox = isolated && (error.code === 'ENOENT' || /^bwrap:/m.test(stderr))
  const unavailable = sandbox || ['ENOENT','EACCES','EPERM','ENOEXEC'].includes(error.code)
  const interrupted = error.killed || error.signal || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
  return {exitCode:Number.isInteger(error.code) ? error.code : null, durationMs:Date.now() - start,
    stdout:error.stdout || '', stderr,
    ...(unavailable ? {failureKind:'not_started', reason:sandbox ? 'sandbox_unavailable' : 'test_executable_unavailable'} :
      interrupted ? {failureKind:'environment', reason:'process_interrupted'} : {})}
}

const sectionBoundary = /(?=^[ \t]*(?:●[ \t]+|console\.\w+[ \t]*(?=\r?\n|$)))/m
const consoleHeader = /^([ \t]*)(?:●[ \t]+Console|console\.\w+)[ \t]*(?=\r?\n|$)/

function jestFailureDiagnostics(streams) {
  const suiteBoundary = /(?=^[ \t]*(?:(?:PASS|FAIL)[ \t]+\S|(?:Test Suites|Tests|Snapshots|Time):|Ran all test suites\b))/m
  const testHeader = /^[ \t]*●[ \t]+/
  return streams.flatMap(stream => stream.split(suiteBoundary)
    .filter(suite => /^[ \t]*FAIL[ \t]+\S/.test(suite))
    .flatMap(suite => {
      const [preamble, ...sections] = suite.split(sectionBoundary)
      // Suite output without section headers can contain a direct failure diagnostic.
      if (!sections.length) return [preamble]
      return sections.filter(section => testHeader.test(section) && !consoleHeader.test(section))
    }))
}

function tapFailureDiagnostics(streams) {
  const failures = []
  for (const stream of streams) {
    const lines = stream.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const result = /^([ \t]*)(not ok|ok)\b/.exec(lines[i])
      if (!result) continue
      const indent = /^([ \t]+)---[ \t]*$/.exec(lines[i + 1])?.[1]
      let block = null
      if (indent && indent.length > result[1].length) {
        // A multiline YAML value can contain lines beginning with ok or not ok.
        const start = i + 2
        i++
        while (i + 1 < lines.length) {
          const line = lines[i + 1].trimEnd()
          if (line && !line.startsWith(indent)) break
          i++
          if (line === indent + '...') {
            block = {indent, diagnostic:lines.slice(start, i).join('\n')}
            break
          }
        }
      }
      // Keep incomplete failures so their console output cannot establish a network error.
      if (result[2] === 'not ok') failures.push(block)
    }
  }
  return failures
}

const assertionName = /\b(?:AssertionError|ERR_ASSERTION|AssertionFailedError)\b/
const assertionValues = /Expected(?: value)?:.*\r?\n\s*Received:/
const assertionError = new RegExp(String.raw`${assertionName.source}|^\s*${assertionValues.source}`, 'mi')
const directAssertionPattern = new RegExp(
  String.raw`^([^\S\r\n]*)(?:${assertionName.source}(?: \[ERR_\w+\])?(?=:|[ \t]*$)|${assertionValues.source})`, 'gmi')

function hasDirectAssertionInSpecStream(stream) {
  return stream.split(sectionBoundary).some(section => {
    const header = consoleHeader.exec(section)
    if (!header) return hasDirectAssertion(section)
    // Console output is nested under its header. A dedented line can start
    // an independent diagnostic from another step of the same recipe.
    const lines = section.split(/\r?\n/)
    const next = lines.findIndex((line, index) => {
      const indent = line.search(/\S/)
      return index > 0 && indent >= 0 && indent <= header[1].length
    })
    return next >= 0 && hasDirectAssertion(lines.slice(next).join('\n'))
  })
}

function hasDirectAssertion(stream) {
  // Match complete assertions before checking their context. The two value
  // labels can have different indentation, but a stack frame breaks the pair.
  for (const match of stream.matchAll(directAssertionPattern)) {
    const [diagnostic, indent] = match
    // Spec details and console output are indented. A failed test summary
    // identifies a separate recipe step that prints indented diagnostics.
    if (!indent) return true
    // Only blank lines may separate the diagnostic from its failed summary.
    const remainder = stream.slice(match.index + diagnostic.length)
    if (/^[^\r\n]*\r?\n(?:[ \t]*\r?\n)*[ \t]*Tests:[ \t]+.*\bfailed\b/i.test(remainder)) {
      return true
    }
  }
  return false
}

function failureDiagnostics(streams) {
  const tap = tapFailureDiagnostics(streams)
  const spec = [], jestReports = []
  let directAssertion = false
  for (const stream of streams) {
    const header = /^✖ failing tests:[ \t]*\r?$/m.exec(stream)
    if (!header) {
      directAssertion ||= assertionError.test(stream)
      jestReports.push(stream)
      continue
    }
    directAssertion ||= hasDirectAssertionInSpecStream(stream)
    // Separate Jest sections from adjacent reports after reading intact TAP blocks.
    jestReports.push(...stream.split(/(?=^(?:[✔✖ℹ▶][ \t]|test at |TAP version \d+|[ \t]*(?:not )?ok\b))/m))
    // The spec reporter repeats each failed case with its location, title and error.
    // Only the first indented diagnostic line belongs to the error itself.
    const cases = /^test at [^\r\n]+\r?\n[ \t]*✖[ \t]+[^\r\n]+\r?\n[ \t]+(\S[^\r\n]*)/gm
    for (const [, message] of stream.slice(header.index).matchAll(cases)) spec.push(message.trimEnd())
  }
  const jest = jestFailureDiagnostics(jestReports).map(section => section.replace(/^[^\r\n]*/, ''))
  return {spec, directAssertion, tap, jest}
}

function hasNetworkFailure(output, {spec, tap, jest}) {
  const networkError = /^(?<label>Error:[ \t]+)?(?:(?<operation>connect|read|getaddrinfo|request)[ \t]+)?(?:ECONNREFUSED|ENETUNREACH|ETIMEDOUT|EAI_AGAIN)(?<details>[ \t]+[^\r\n]*)?$/i
  function isNetworkDiagnostic(message, field) {
    const diagnostic = networkError.exec(message)?.groups
    if (!diagnostic) return false
    const {label, operation, details} = diagnostic
    if (field === 'code') return !label && !operation && !details
    // Free-form messages need a network operation before a code with trailing text.
    return !details || Boolean(operation)
  }
  if (spec.some(message => isNetworkDiagnostic(message, 'error'))) return true
  if (tap.length) {
    // Console output in a TAP run may come from a passing test.
    for (const block of tap) {
      if (!block) continue
      const {indent, diagnostic} = block
      for (const [, padding, field, , message] of diagnostic.matchAll(/^([ \t]+)(error|code):[ \t]+(['"]?)([^\r\n]*?)\3[ \t]*\r?$/gm)) {
        if (padding === indent && isNetworkDiagnostic(message, field)) return true
      }
    }
    return false
  }

  if (isNetworkDiagnostic(output.trim(), 'error')) return true

  return jest.some(section => section.split(/\r?\n/).some(line => isNetworkDiagnostic(line.trim(), 'error')))
}

function hasAssertionFailure({directAssertion, spec, tap, jest}) {
  const assertionHeaders = /^[ \t]*Expected[^:\r\n]*:[^\r\n]*\r?\n[ \t]*Received[^:\r\n]*:/mi
  const assertionDiff = /^[ \t]*-[ \t]+Expected(?:[ \t]+-[ \t]+\d+)?[ \t]*\r?\n[ \t]*\+[ \t]+Received(?:[ \t]+\+[ \t]+\d+)?[ \t]*\r?$/m
  const assertionNoThrow = /^[ \t]*Received function did not throw[ \t]*\r?$/m
  const assertionMatcher = /^[ \t]*expect\([^\r\n]*\)(?:\.(?:resolves|rejects|not))*\.\w+\([^\r\n]*\)/m
  return directAssertion || spec.some(message => assertionError.test(message)) ||
    tap.some(block => block && assertionError.test(block.diagnostic)) ||
    jest.some(diagnostic => assertionError.test(diagnostic) || assertionMatcher.test(diagnostic) || assertionHeaders.test(diagnostic) ||
      assertionDiff.test(diagnostic) || assertionNoThrow.test(diagnostic))
}

function testFailure(raw, stdout, stderr) {
  if (raw.failureKind) return {failureKind:raw.failureKind, reason:raw.reason}
  const streams = [stderr, stdout].map(stream => stripVTControlCharacters(stream))
  const diagnostics = failureDiagnostics(streams)
  if (hasAssertionFailure(diagnostics)) {
    return {failureKind:'code', reason:'test_assertion_failed'}
  }
  if (hasNetworkFailure(streams.join('\n'), diagnostics)) {
    return {failureKind:'environment', reason:'test_environment_unavailable'}
  }
  return {failureKind:'unknown', reason:'cause_not_recorded'}
}

export async function executeIsolated(cwd, command, args, timeoutMs, signal, projectRepo = null, prepared = null) {
  const nodeDir = dirname(realpathSync(process.execPath))
  const extraDeps = projectRepo && projectRepo !== cwd ? [join(projectRepo, 'node_modules')] : []
  const mounts = [...new Set(['/usr', '/bin', '/lib', '/lib64', nodeDir, cwd, ...extraDeps].filter(existsSync))]
  const bwrapArgs = prepared ? [...validationSandbox(cwd,prepared.modules,{precreatedMounts:prepared.precreatedMounts}),command,...args] : [
    '--die-with-parent', '--unshare-all', '--new-session', '--clearenv',
    '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
    ...mounts.flatMap(dir => ['--ro-bind', dir, dir]),
    '--setenv', 'PATH', `${nodeDir}:/usr/bin:/bin`,
    '--setenv', 'HOME', '/tmp',
    '--chdir', cwd,
    command, ...args,
  ]
  const start = Date.now()
  try {
    const out = await exec('bwrap', bwrapArgs, { signal, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 })
    return { exitCode: 0, durationMs: Date.now() - start, stdout: out.stdout, stderr: out.stderr }
  } catch (error) {
    if (signal?.aborted) throw error
    return processFailure(error, start, true)
  }
}

async function executeIntegration(cwd, command, args, timeoutMs, signal) {
  const start = Date.now()
  try {
    const out = await exec(command, args, {
      cwd,
      env: sanitizedHostEnv(),
      signal,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    })
    return { exitCode: 0, durationMs: Date.now() - start, stdout: out.stdout, stderr: out.stderr }
  } catch (error) {
    if (signal?.aborted) throw error
    return processFailure(error, start)
  }
}

export function compactTestEvidence(result, baseline, reportId = null, {includeExcerpt = true} = {}) {
  const hasTriage = Boolean(result.triage && (result.triage.summary || result.triage.failures?.length))
  return {
    baseline,
    ...(reportId ? { reportId } : {}),
    ...(result.attemptReportId ? {attemptReportId:result.attemptReportId} : {}),
    ...(result.validationIdentity ? {validationIdentity:result.validationIdentity} : {}),
    ...(result.validationItemId ? {validationItemId:result.validationItemId, source:result.source,
      approvalId:result.approvalId, executionDigest:result.executionDigest} : {}),
    ...(result.recipeDigest ? {recipeDigest:result.recipeDigest} : {}),
    ...(result.failureKind ? {failureKind:result.failureKind, reason:result.reason} : {}),
    mode: result.mode,
    scope: result.scope,
    status: result.status,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    paths: result.paths || [],
    ranAt: result.ranAt,
    triage: result.triage || null,
    triageMeta: result.triageMeta || null,
    ...(includeExcerpt && result.status === 'failed' && !hasTriage && result.excerpt ? { excerpt: result.excerpt.slice(0, 2000) } : {}),
  }
}

export function saveTestReport(store, task, outcome, validationIdentity = outcome.digest, compactOptions) {
  const baseline = task.baseline || task.baseSha || ''
  const reportId = digest([task.id, baseline, outcome.mode])
  const attemptReportId = id()
  const {fullReport, ...result} = outcome
  const recipeDigest = focusedTestRecipeDigest(task.project?.testRecipes?.[outcome.mode])
  const report = {taskId:task.id, baseline, ...result, reportId, attemptReportId, validationIdentity, recipeDigest,
    stdout:fullReport?.stdout || '', stderr:fullReport?.stderr || ''}
  store.put('test-reports', {...report, id:attemptReportId})
  store.put('test-reports', {...report, id:reportId})
  return compactTestEvidence(report, baseline, reportId, compactOptions)
}

function needsTestTriage(report) {
  return !report.triage && !report.triageMeta && canTriageTestFailure(report)
}

export function bindPendingTestReport(store,task) {
  const {attemptReportId} = task.testEvidence
  const report = store.get('test-reports',attemptReportId)
  const pending = {stage:task.stage,attemptReportId,reportDigest:digest(report)}
  delete task.pendingRecipient
  delete task.pendingTriage
  if (needsTestTriage(report)) task.pendingTriage = pending
  else {
    // A completed replacement still requires a protected start for the review.
    const {provider} = stagePolicy(task.project,task.stage,task.risk,{},task)
    task.pendingRecipient = {...pending,provider}
  }
}

export function readPendingTestReport(store,task,preview,validationIdentity) {
  const pending = task.pendingTriage || task.pendingRecipient
  const report = store.get('test-reports',pending.attemptReportId)
  assert(task.testEvidence?.attemptReportId === pending.attemptReportId &&
    task.testEvidence.validationIdentity === validationIdentity &&
    pending.stage === task.stage && report.taskId === task.id && report.baseline === task.baseline &&
    report.mode === 'isolated' && report.attemptReportId === pending.attemptReportId &&
    report.reportId === digest([task.id,task.baseline,'isolated']) && digest(report) === pending.reportDigest &&
    report.digest === preview.digest && report.validationIdentity === validationIdentity &&
    report.recipeDigest === focusedTestRecipeDigest(task.project.testRecipes.isolated) &&
    Boolean(task.pendingTriage) === needsTestTriage(report) &&
    store.get('test-reports',report.reportId).attemptReportId === report.attemptReportId,
    'The pending test result changed. Review the current validation evidence before resuming.')
  return report
}

export function completeTestTriage(store,report,result) {
  const updated = {...report,...result}
  store.put('test-reports',updated)
  if (store.get('test-reports',report.reportId).attemptReportId === report.attemptReportId) {
    store.put('test-reports',{...updated,id:report.reportId})
  }
  return compactTestEvidence(updated,report.baseline,report.reportId)
}

export function matchesAttemptTarget(item, mode, baseline) {
  return item.mode === mode && item.baseline === baseline &&
    (!mergeOnlyRecipe(mode) || (item.validationItemId === mode && item.source === 'factory'))
}

export function matchesRecipeDigest(item, recipeDigest, allowMissingDigest) {
  if (!recipeDigest) return false
  if (item.recipeDigest) return item.recipeDigest === recipeDigest
  return allowMissingDigest && !mergeOnlyRecipe(item.mode)
}

export function appendTestEvidence(history = [], evidence, task = {}, receipt) {
  const items = [...history, evidence]
  if (items.length <= 20) return items
  const baseline = task.finalDigest || task.baseline || evidence.baseline
  const retained = new Set()
  for (const mode of recipeModes) {
    const deliveredDigest = receipt?.testRecipesAtDelivery?.[mode]?.recipeDigest
    if (deliveredDigest) {
      const delivered = items.findLast(item => matchesAttemptTarget(item, mode, receipt.baseline) &&
        matchesRecipeDigest(item, deliveredDigest, false))
      if (delivered) retained.add(delivered)
    }
    const recipe = task.project?.testRecipes?.[mode]
    if (task.project && !recipe) continue
    const recipeDigest = recipe && focusedTestRecipeDigest(recipe)
    const latest = items.findLast(item => matchesAttemptTarget(item, mode, baseline) &&
      (!recipe || matchesRecipeDigest(item, recipeDigest, !task.project.testRecipesDigest)))
    if (latest) retained.add(latest)
  }
  while (items.length > 20) {
    const duplicate = items.findIndex((item, index) => !retained.has(item) && items.slice(index + 1).some(next =>
      next.mode === item.mode && next.baseline === item.baseline && next.recipeDigest === item.recipeDigest))
    const discard = duplicate >= 0 ? duplicate : items.findIndex(item => !retained.has(item))
    items.splice(discard, 1)
  }
  return items
}

export async function runFocusedTests(task, input = {}, options = {}) {
  assert(focusedModes.includes(input.mode || 'isolated'), 'Select isolated or integration for focused tests.')
  return runValidationRecipe(task, input, options)
}

export async function runValidationRecipe(task, input = {}, { model = null, signal = undefined, runner = null, includeFullReport = false, prepared = null } = {}) {
  const mode = input.mode || 'isolated'
  const preview = previewValidationRecipe(task, mode, prepared)
  assert(!mergeOnlyRecipe(mode) || prepared?.tools?.[mode]?.status === 'ready',
    'Project validation requires a prepared sandbox executable.')
  assert(input.digest === preview.digest, 'O preview de testes focados expirou. Gere um novo preview antes de executar.')
  if (mode === 'integration') {
    assert(input.confirmDependenciesReady === true, 'Confirme explicitamente que Docker, banco e serviços locais necessários estão rodando antes de executar testes de integração.')
  }

  const tool = prepared?.tools[mode]
  assert(!tool || tool.status === 'ready', 'Focused test executable is unavailable. Refresh workspace validation for details.')
  const triageEnabled = input.runTriage !== false
  const overrideProvider = triageEnabled && input.triageProvider != null ? providerName(input.triageProvider) : null
  const overrideReasoning = triageEnabled ? input.triageReasoning ?? null : null
  assert(overrideReasoning === null || overrideReasoning === 'default' || reasoningEfforts.includes(overrideReasoning), 'Invalid triage effort.')
  const execFn = runner || (sandboxedRecipe(mode)
    ? (cwd, cmd, args, timeout, sig) => executeIsolated(cwd, cmd, args, timeout, sig, task.project?.repository, prepared)
    : executeIntegration)
  const raw = await execFn(task.cwd || task.project.repository, runner ? preview.command : tool?.command || preview.command, preview.args, preview.timeoutMs, signal)
  const stdout = redactTestOutput(raw.stdout)
  const stderr = redactTestOutput(raw.stderr)
  const passed = raw.exitCode === 0 && !raw.failureKind
  const failure = passed ? {} : testFailure(raw, stdout, stderr)

  const outcome = {
    status: passed ? 'passed' : 'failed',
    ...failure,
    mode: preview.mode,
    scope: preview.scope,
    command: preview.command,
    args: preview.args,
    paths: preview.paths,
    exitCode: raw.exitCode,
    durationMs: raw.durationMs,
    digest: preview.digest,
    confirmedDependencies: mode === 'integration' ? true : false,
    ranAt: now(),
    triage: null,
    triageMeta: null,
    excerpt: passed ? '' : [stderr, stdout].filter(Boolean).join('\n').slice(0, 4000),
  }
  if (triageEnabled && model && canTriageTestFailure(outcome)) {
    Object.assign(outcome,await triageTestFailure(task,{...outcome,stdout,stderr},
      {model,signal,locale:input.locale,overrideProvider,overrideReasoning}))
  }
  return includeFullReport ? { ...outcome, fullReport: { stdout, stderr } } : outcome
}

export function canTriageTestFailure(result) {
  return focusedModes.includes(result.mode) && result.status === 'failed' &&
    !['not_started','environment'].includes(result.failureKind)
}

// The caller supplies only bounded, redacted output from the deterministic run.
export async function triageTestFailure(task,report,{model,signal,locale,overrideProvider,overrideReasoning}) {
  assert(canTriageTestFailure(report) && model,'Select an eligible failed test report.')
  const {stdout,stderr} = report
  let triage = null
  let triageMeta = null
  {
    const currentPolicy = task.project.providerPolicy || { provider: 'codex', stages: {} }
    const baseProject = overrideProvider
      ? { ...task.project, providerPolicy: withStageProviders(currentPolicy, { 'test-triage': overrideProvider }) }
      : task.project
    const policy = stagePolicy(baseProject, 'test-triage', task.risk || 'green', {}, task)
    const projectForStage = overrideReasoning ? { ...policy.project, reasoning: overrideReasoning } : policy.project
    const requestedRuntime = {
      stage: policy.stage,
      provider: policy.provider,
      model: policy.model,
      reasoning: projectForStage.reasoning,
      serviceTier: policy.serviceTier,
      requestedServiceTier: policy.requestedServiceTier,
      serviceTierApplied: policy.serviceTierApplied,
    }
    const prompt = [
      `You are a read-only test failure triage stage. Write the summary and failure causes in ${proseLanguage(locale || task.locale)}.`,
      'Extract only failing tests and concise actionable causes from the redacted deterministic test output below.',
      'Do not invent passing or failing tests that are not present in the output.',
      '',
      `MODE: ${report.scope}`,
      `COMMAND: ${report.command} ${report.args.join(' ')}`,
      `EXIT_CODE: ${report.exitCode}`,
      `TOUCHED_PATHS: ${report.paths.join(', ') || '(none)'}`,
      '',
      'STDOUT:',
      stdout || '(empty)',
      '',
      'STDERR:',
      stderr || '(empty)',
    ].join('\n')
    let usage = null
    try {
      const response = await model.run({
        project: projectForStage,
        evidence: { testTriage: true },
        cwd: task.cwd || task.project.repository,
        prompt,
        schema: testTriageSchema,
        signal,
        onEvent: event => {
          if (event.type === 'usage' && usageBreakdown(event.usage)) usage = event.usage
        },
      })
      triage = response.result
      triageMeta = {
        provider: policy.provider || 'codex',
        requestedRuntime,
        model: response.reportedModel || response.requestedModel || policy.model || 'default',
        requestedModel: response.requestedModel || policy.model || null,
        reportedModel: response.reportedModel || null,
        reasoning: projectForStage.reasoning || policy.reasoning,
        usage: response.usage || usage,
      }
    } catch (error) {
      if (signal?.aborted || error.feedbackCheck && task.status!=='blocked') throw error
      triageMeta = {
        provider: policy.provider || 'codex',
        requestedRuntime,
        status: 'triage_failed',
        reason: error.message,
        usage,
      }
    }
  }

  return {triage,triageMeta}
}
