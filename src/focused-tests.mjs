import { proseLanguage } from './locale.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { assert, digest, now } from './files.mjs'
import { changedReviewPaths } from './stage-contract.mjs'
import { stagePolicy } from './model-policy.mjs'
import { providerName } from './provider-policy.mjs'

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

export function previewFocusedTests(task, mode = 'isolated') {
  assert(MODES.includes(mode), 'Selecione o modo isolated ou integration.')
  const recipe = task?.project?.testRecipes?.[mode]
  assert(recipe, `Nenhuma receita de testes focados (${mode}) configurada para este projeto.`)
  const rawPaths = (() => {
    try { return changedReviewPaths(task) } catch { return [] }
  })()
  const fallbackPaths = rawPaths.length ? rawPaths : (task.plan?.paths || [])
  const matcher = recipe.pathPattern ? new RegExp(recipe.pathPattern) : null
  const paths = matcher ? fallbackPaths.filter(item => matcher.test(item)) : [...fallbackPaths]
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

async function executeIsolated(cwd, command, args, timeoutMs, signal, projectRepo = null) {
  const nodeDir = dirname(realpathSync(process.execPath))
  const extraDeps = projectRepo && projectRepo !== cwd ? [join(projectRepo, 'node_modules')] : []
  const mounts = [...new Set(['/usr', '/bin', '/lib', '/lib64', nodeDir, cwd, ...extraDeps].filter(existsSync))]
  const bwrapArgs = [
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
    const exitCode = Number.isInteger(error.code) ? error.code : 1
    return {
      exitCode,
      durationMs: Date.now() - start,
      stdout: error.stdout || '',
      stderr: error.stderr || error.message || '',
    }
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
    const exitCode = Number.isInteger(error.code) ? error.code : 1
    return {
      exitCode,
      durationMs: Date.now() - start,
      stdout: error.stdout || '',
      stderr: error.stderr || error.message || '',
    }
  }
}

export function compactTestEvidence(result, baseline, reportId = null) {
  const hasTriage = Boolean(result.triage && (result.triage.summary || result.triage.failures?.length))
  return {
    baseline,
    ...(reportId ? { reportId } : {}),
    mode: result.mode,
    scope: result.scope,
    status: result.status,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    paths: result.paths || [],
    ranAt: result.ranAt,
    triage: result.triage || null,
    triageMeta: result.triageMeta || null,
    ...(result.status === 'failed' && !hasTriage && result.excerpt ? { excerpt: result.excerpt.slice(0, 2000) } : {}),
  }
}

export async function runFocusedTests(task, input = {}, { model = null, signal = undefined, runner = null, includeFullReport = false } = {}) {
  const mode = input.mode || 'isolated'
  const preview = previewFocusedTests(task, mode)
  assert(input.digest === preview.digest, 'O preview de testes focados expirou. Gere um novo preview antes de executar.')
  if (mode === 'integration') {
    assert(input.confirmDependenciesReady === true, 'Confirme explicitamente que Docker, banco e serviços locais necessários estão rodando antes de executar testes de integração.')
  }

  const execFn = runner || (mode === 'isolated'
    ? (cwd, cmd, args, timeout, sig) => executeIsolated(cwd, cmd, args, timeout, sig, task.project?.repository)
    : executeIntegration)
  const raw = await execFn(task.cwd || task.project.repository, preview.command, preview.args, preview.timeoutMs, signal)
  const stdout = redactTestOutput(raw.stdout)
  const stderr = redactTestOutput(raw.stderr)
  const passed = raw.exitCode === 0

  let triage = null
  let triageMeta = null
  if (!passed && input.runTriage !== false && model) {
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
    try {
      const response = await model.run({
        project: projectForStage,
        evidence: { testTriage: true },
        cwd: task.cwd || task.project.repository,
        prompt,
        schema: testTriageSchema,
        signal,
      })
      triage = response.result
      triageMeta = {
        provider: policy.provider || 'codex',
        model: response.reportedModel || response.requestedModel || policy.model || 'default',
        reasoning: projectForStage.reasoning || policy.reasoning,
        usage: response.usage || null,
      }
    } catch (error) {
      if (signal?.aborted) throw error
      triageMeta = {
        provider: policy.provider || 'codex',
        status: 'triage_failed',
        reason: error.message,
      }
    }
  }

  const outcome = {
    status: passed ? 'passed' : 'failed',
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
