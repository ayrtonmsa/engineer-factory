import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application } from '../src/application.mjs'
import { git, digest } from '../src/files.mjs'
import { checkAppliedDiffEscalation, recommendStageRoute } from '../src/stage-routing.mjs'
import { reviewGates } from '../src/stage-contract.mjs'

function makeSut(t, modelRun) {
  const root = mkdtempSync(join(tmpdir(), 'ef-stage-routing-'))
  const repo = join(root, 'repo')
  mkdirSync(repo)
  mkdirSync(join(repo, 'tests'))
  mkdirSync(join(repo, '.codex/skills/repo-simplify'), { recursive: true })
  mkdirSync(join(repo, '.codex/skills/repo-delivery-understanding'), { recursive: true })
  git(repo, ['init', '-b', 'main'])
  writeFileSync(join(repo, 'AGENTS.md'), 'Fixture rules\n')
  writeFileSync(join(repo, '.codex/skills/repo-simplify/SKILL.md'), 'Simplify safely\n')
  writeFileSync(join(repo, '.codex/skills/repo-delivery-understanding/SKILL.md'), 'Explain delivery\n')
  writeFileSync(join(repo, 'app.js'), 'export const add = (a, b) => a + b\n')
  writeFileSync(join(repo, 'tests/add.test.mjs'), 'import assert from "node:assert/strict"\nassert.equal(1 + 1, 2)\n')
  git(repo, ['add', '.'])
  git(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Base'])

  const calls = []
  const app = application({
    root: join(root, 'data'),
    origin: 'http://127.0.0.1:4328',
    model: {
      async run(input) {
        calls.push(input)
        return modelRun(input, calls)
      },
    },
  })
  t.after(() => { app.close(); rmSync(root, { recursive: true, force: true }) })
  const project = app.projects.save({ name: 'fixture', repository: repo, instructionsRoot: repo, baseBranch: 'main' })
  return { app, project, repo, calls }
}

async function waitFor(app, taskId, statuses) {
  for (let i = 0; i < 200; i++) {
    const task = app.store.get('tasks', taskId)
    if (statuses.includes(task.status)) return task
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  return app.store.get('tasks', taskId)
}

test('test-only feature plan recommends lean post-execute route and runs only plan -> execute -> review when approved', async t => {
  const { app, project, calls } = makeSut(t, async (_input, allCalls) => {
    const turn = allCalls.length
    if (turn === 1) {
      return {
        result: {
          summary: 'Add one regression assertion to tests/add.test.mjs.',
          paths: ['tests/add.test.mjs'],
          proposals: [],
          findings: [],
          questions: [],
          uncertainties: [],
          externalArtifacts: [],
          documentation: {
            openApi: { status: 'not_applicable', reason: 'Test file only.', paths: [], targets: [], evidence: ['tests/add.test.mjs'] },
            other: { status: 'not_applicable', reason: 'Test file only.', paths: [], targets: [], evidence: ['tests/add.test.mjs'] },
          },
          planDetails: {
            deletionPaths: [],
            reuseParentDocumentation: false,
            acceptanceCriteria: ['New assertion added to tests/add.test.mjs'],
            steps: [{ description: 'Add assertion', paths: ['tests/add.test.mjs'], validation: 'Run unit test' }],
            risks: ['Minimal'],
            stopConditions: ['Stop if file differs'],
            assumptions: ['Existing test suite works'],
            exclusions: ['No production edits'],
            rollbackPlan: 'Revert test assertion',
            evidence: ['tests/add.test.mjs'],
            patternChecks: [{ path: 'tests/add.test.mjs', precedentPath: 'tests/add.test.mjs', classification: 'existing_pattern', reason: 'Existing test file', evidence: ['tests/add.test.mjs'] }],
          },
        },
        usage: { input_tokens: 20, output_tokens: 20 },
      }
    }
    if (turn === 2) {
      const before = 'import assert from "node:assert/strict"\nassert.equal(1 + 1, 2)\n'
      return {
        result: {
          summary: 'Added regression assertion.',
          paths: ['tests/add.test.mjs'],
          proposals: [{
            title: 'Add regression assertion',
            reason: 'Cover edge case',
            cause: 'Requested test',
            evidence: ['tests/add.test.mjs'],
            changes: [{ path: 'tests/add.test.mjs', baseSha256: digest(before), edits: [{ startLine: null, search: 'assert.equal(1 + 1, 2)', replacement: 'assert.equal(1 + 1, 2)\nassert.equal(2 + 2, 4)' }] }],
          }],
          findings: [],
          questions: [],
          deliveryDetails: {
            inspectedPaths: ['tests/add.test.mjs'],
            completedItems: ['Proposed assertion in tests/add.test.mjs'],
            deviations: ['None'],
            remainingWork: [],
            missingOutputPaths: [],
          },
        },
        usage: { input_tokens: 20, output_tokens: 20 },
      }
    }
    if (turn === 3) {
      const latest = app.store.list('tasks')[0]
      return {
        result: {
          summary: 'Test assertion reviewed and approved.',
          paths: ['tests/add.test.mjs'],
          proposals: [],
          findings: [],
          questions: [],
          validationGaps: [],
          reviewAssessment: {
            reviewedBaseline: latest.baseline,
            verdict: 'approved',
            objectiveGate: 'pass',
            remainingChecks: [],
            gates: reviewGates.map(name => ({ name, status: name === 'tests' ? 'pass' : 'not_applicable', reason: 'Checked', evidence: ['tests/add.test.mjs'] })),
            coverage: [{ path: 'tests/add.test.mjs', behavior: 'Added assertion', evidence: ['tests/add.test.mjs'], gaps: [] }],
            priorFindings: [],
          },
        },
        usage: { input_tokens: 20, output_tokens: 20 },
      }
    }
    throw new Error('Unexpected extra model turn: ' + turn)
  })

  const task = await app.command('task.create', {
    projectId: project.id,
    profile: 'feature',
    createWorkspace: true,
    revision: 'main',
    lintBeforeReview: false,
    autoConduct: true,
    goal: 'Add one test assertion in tests/add.test.mjs',
  })

  await app.command('task.start', { id: task.id })
  const atPlan = await waitFor(app, task.id, ['awaiting_plan_approval', 'failed'])
  assert.equal(atPlan.status, 'awaiting_plan_approval', atPlan.error)
  assert.equal(atPlan.recommendedStageRoute.classification, 'test_only')
  assert.deepEqual(atPlan.recommendedStageRoute.recommendedStages, ['review'])
  assert.deepEqual(atPlan.recommendedStageRoute.skippedStages, ['simplify', 'documentation-check', 'quality', 'understanding'])

  // Approve plan using the recommended lean route; autoConduct applies proposal & finishes review automatically
  await app.command('task.approve-plan', { id: task.id, digest: atPlan.plan.digest, note: 'Use lean test-only route', useRecommended: true })
  const finished = await waitFor(app, task.id, ['ready_for_manual_review', 'failed'])
  assert.equal(finished.status, 'ready_for_manual_review', finished.error)
  assert.equal(calls.length, 3)
  assert.deepEqual(finished.results.map(r => r.stage), ['plan', 'execute', 'review'])
  const skippedEvents = app.store.events(task.id).filter(e => e.type === 'stage_skipped')
  assert.deepEqual(skippedEvents.map(e => e.data.stage), ['simplify', 'documentation-check', 'quality', 'understanding'])
})

test('recommendStageRoute classifies docs-only vs production scopes (preserving full rigor on green production edits) and escalates on diff mismatch', () => {
  const baseTask = {
    target: 'workspace',
    profile: 'feature',
    risk: 'yellow',
    lintBeforeReview: true,
    stages: ['plan', 'execute', 'simplify', 'documentation-check', 'quality', 'review', 'understanding'],
  }

  const docsRoute = recommendStageRoute(baseTask, {
    paths: ['docs/GUIDE.md'],
    documentation: { openApi: { status: 'not_applicable' }, other: { status: 'required' } },
    externalArtifacts: [],
  })
  assert.equal(docsRoute.classification, 'docs_only')
  assert.deepEqual(docsRoute.recommendedStages, ['review'])
  assert.equal(docsRoute.lintBeforeReview, false)

  // Production code (even green risk, 1 file) keeps the full pipeline recommended by default
  const greenProdRoute = recommendStageRoute({ ...baseTask, risk: 'green' }, {
    paths: ['src/helper.js'],
    documentation: { openApi: { status: 'not_applicable' }, other: { status: 'not_applicable' } },
    externalArtifacts: [],
  })
  assert.equal(greenProdRoute.classification, 'standard')
  assert.deepEqual(greenProdRoute.recommendedStages, ['simplify', 'documentation-check', 'quality', 'review', 'understanding'])

  const standardRoute = recommendStageRoute(baseTask, {
    paths: ['src/auth.js', 'src/routes.js', 'tests/auth.test.mjs'],
    documentation: { openApi: { status: 'not_applicable' }, other: { status: 'not_applicable' } },
    externalArtifacts: [],
  })
  assert.equal(standardRoute.classification, 'standard')
  assert.deepEqual(standardRoute.recommendedStages, ['simplify', 'documentation-check', 'quality', 'review', 'understanding'])

  // Escalation safety check: if a test_only task applies a production file, restore documentation-check & quality
  const escalatedTask = {
    ...baseTask,
    stages: ['plan', 'execute', 'review'],
    stageSelection: {
      classification: 'test_only',
      originalStages: ['simplify', 'documentation-check', 'quality', 'review', 'understanding'],
      selectedStages: ['review'],
      skippedStages: ['simplify', 'documentation-check', 'quality', 'understanding'],
      escalated: false,
    },
  }
  const outcome = checkAppliedDiffEscalation(escalatedTask, ['tests/add.test.mjs', 'src/app.js'])
  assert.equal(outcome.escalated, true)
  assert.deepEqual(outcome.unexpectedPaths, ['src/app.js'])
  assert.deepEqual(outcome.restoredStages, ['documentation-check', 'quality'])
  assert.deepEqual(escalatedTask.stages, ['plan', 'execute', 'documentation-check', 'quality', 'review'])
})
