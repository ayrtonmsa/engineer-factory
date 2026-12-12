import { proseLanguage } from './locale.mjs'
import { execFile } from 'node:child_process'
import { promisify, stripVTControlCharacters } from 'node:util'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { assert, digest, id, now } from './files.mjs'
import { changedReviewPaths } from './stage-contract.mjs'
import { stagePolicy } from './model-policy.mjs'
import { providerName } from './provider-policy.mjs'
import { usageBreakdown } from './usage.mjs'
import { resolveValidationExecutable, validationSandbox } from './lint-preflight.mjs'

const exec = promisify(execFile)

const MODES = ['isolated', 'integration']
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

export function redactTestOutput(text = '') {
  return String(text || '')
    .replace(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g, '[redacted-key]')
    .replace(/(?:sk-|gh[pousr]_|github_pat_|AKIA)[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .slice(0, MAX_OUTPUT_CHARS)
}

function validateSingleRecipe(mode, raw) {
  assert(MODES.includes(mode), 'Invalid focused test mode.')
  assert(raw && typeof raw === 'object' && !Array.isArray(raw), 'Invalid test recipe.')
  const command = String(raw.command || '').trim()
  assert(command && !/[\s;|&$><`"'\\]/.test(command), 'Test recipe command must be an explicit executable without shell syntax.')
  assert(Array.isArray(raw.args), 'Test recipe args must be an array of strings.')
  const args = raw.args.map(item => {
    assert(typeof item === 'string' && !item.includes('\0'), 'Invalid test recipe argument.')
    return item
  })
  const pathPattern = raw.pathPattern ? String(raw.pathPattern).trim() : ''
  if (pathPattern) {
    try { new RegExp(pathPattern) } catch { assert(false, 'Invalid pathPattern regex in test recipe.') }
  }
  const prerequisites = String(raw.prerequisites || '').trim().slice(0, 500)
  const timeoutMs = raw.timeoutMs == null ? 120_000 : Number(raw.timeoutMs)
  assert(Number.isInteger(timeoutMs) && timeoutMs >= 5_000 && timeoutMs <= 600_000, 'timeoutMs must be between 5000 and 600000.')
  return { mode, command, args, pathPattern, prerequisites, timeoutMs }
}

export function validateTestRecipes(input = {}) {
  assert(input && typeof input === 'object' && !Array.isArray(input), 'Invalid test recipes payload.')
  const recipes = {}
  for (const mode of MODES) {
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
  const tool = resolveValidationExecutable(task.cwd,recipe.command,{modules:mode === 'isolated' ? modules : [],integration:mode === 'integration'})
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
  const candidates = includePlanned ? [...new Set([...changed,...planned])] : changed.length ? changed : planned
  const matcher = recipe.pathPattern ? new RegExp(recipe.pathPattern) : null
  return matcher ? candidates.filter(path=>matcher.test(path)) : [...candidates]
}

export function previewFocusedTests(task, mode = 'isolated', prepared = null) {
  assert(MODES.includes(mode), 'Selecione o modo isolated ou integration.')
  const recipe = task?.project?.testRecipes?.[mode]
  assert(recipe, `Nenhuma receita de testes focados (${mode}) configurada para este projeto.`)
  const paths = focusedTestPaths(task,recipe)
  const resolvedArgs = expandArgs(recipe.args, paths)
  const recipeDigest = task.project.testRecipesDigest || digest(task.project.testRecipes)
  const preview = {
    taskId: task.id,
    baseline: task.baseline || task.baseSha || '',
    mode,
    scope: mode === 'isolated' ? 'touched-isolated' : 'touched-integration',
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

async function executeIsolated(cwd, command, args, timeoutMs, signal, projectRepo = null, prepared = null) {
  const nodeDir = dirname(realpathSync(process.execPath))
  const extraDeps = projectRepo && projectRepo !== cwd ? [join(projectRepo, 'node_modules')] : []
  const mounts = [...new Set(['/usr', '/bin', '/lib', '/lib64', nodeDir, cwd, ...extraDeps].filter(existsSync))]
  const bwrapArgs = prepared ? [...validationSandbox(cwd,prepared.modules),command,...args] : [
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

export async function runFocusedTests(task, input = {}, { model = null, signal = undefined, runner = null, includeFullReport = false, prepared = null } = {}) {
  const mode = input.mode || 'isolated'
  const preview = previewFocusedTests(task, mode, prepared)
  assert(input.digest === preview.digest, 'O preview de testes focados expirou. Gere um novo preview antes de executar.')
  if (mode === 'integration') {
    assert(input.confirmDependenciesReady === true, 'Confirme explicitamente que Docker, banco e serviços locais necessários estão rodando antes de executar testes de integração.')
  }

  const tool = prepared?.tools[mode]
  assert(!tool || tool.status === 'ready', 'Focused test executable is unavailable. Refresh workspace validation for details.')
  const execFn = runner || (mode === 'isolated'
    ? (cwd, cmd, args, timeout, sig) => executeIsolated(cwd, cmd, args, timeout, sig, task.project?.repository, prepared)
    : executeIntegration)
  const raw = await execFn(task.cwd || task.project.repository, runner ? preview.command : tool?.command || preview.command, preview.args, preview.timeoutMs, signal)
  const stdout = redactTestOutput(raw.stdout)
  const stderr = redactTestOutput(raw.stderr)
  const passed = raw.exitCode === 0 && !raw.failureKind
  const failure = passed ? {} : testFailure(raw, stdout, stderr)

  let triage = null
  let triageMeta = null
  if (!passed && !['not_started','environment'].includes(failure.failureKind) && input.runTriage !== false && model) {
    const overrideProvider = input.triageProvider ? providerName(input.triageProvider) : null
    const overrideReasoning = input.triageReasoning || null
    const currentPolicy = task.project.providerPolicy || { provider: 'codex', stages: {} }
    const nextStageDefaults = currentPolicy.stageDefaults ? { ...currentPolicy.stageDefaults } : undefined
    if (overrideProvider && nextStageDefaults?.['test-triage'] && nextStageDefaults['test-triage'].provider !== overrideProvider) {
      delete nextStageDefaults['test-triage']
    }
    const baseProject = overrideProvider
      ? {
          ...task.project,
          providerPolicy: {
            provider: currentPolicy.provider || 'codex',
            stages: { ...(currentPolicy.stages || {}), 'test-triage': overrideProvider },
            ...(nextStageDefaults && Object.keys(nextStageDefaults).length ? { stageDefaults: nextStageDefaults } : {}),
          },
        }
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
      `You are a read-only test failure triage stage. Write the summary and failure causes in ${proseLanguage(input.locale || task.locale)}.`,
      'Extract only failing tests and concise actionable causes from the redacted deterministic test output below.',
      'Do not invent passing or failing tests that are not present in the output.',
      '',
      `MODE: ${preview.scope}`,
      `COMMAND: ${preview.command} ${preview.args.join(' ')}`,
      `EXIT_CODE: ${raw.exitCode}`,
      `TOUCHED_PATHS: ${preview.paths.join(', ') || '(none)'}`,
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
        reasoning: projectForStage.reasoning || policy.reasoning,
        usage: response.usage || usage,
      }
    } catch (error) {
      if (signal?.aborted) throw error
      triageMeta = {
        provider: policy.provider || 'codex',
        requestedRuntime,
        status: 'triage_failed',
        reason: error.message,
        usage,
      }
    }
  }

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
    triage,
    triageMeta,
    excerpt: passed ? '' : [stderr, stdout].filter(Boolean).join('\n').slice(0, 4000),
  }
  return includeFullReport ? { ...outcome, fullReport: { stdout, stderr } } : outcome
}
