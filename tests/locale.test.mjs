import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application } from '../src/application.mjs'
import { git } from '../src/files.mjs'
import { activityAlert, sendDesktopAlert } from '../src/desktop-notifications.mjs'
import { reviewReport } from '../src/review-report.mjs'
import { exportReviewHtml } from '../src/review-html.mjs'
import { triagePrompt } from '../src/backlog-triage.mjs'
import { replayPrompt } from '../src/replay-prompt.mjs'

function makeSut(t, modelRun) {
  const root = mkdtempSync(join(tmpdir(), 'ef-locale-'))
  const repo = join(root, 'repo')
  mkdirSync(repo)
  git(repo, ['init', '-b', 'main'])
  writeFileSync(join(repo, 'AGENTS.md'), 'Fixture rules\n')
  writeFileSync(join(repo, 'index.js'), 'export const ok = true\n')
  git(repo, ['add', '.'])
  git(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Base'])
  const calls = []
  const app = application({
    root: join(root, 'data'),
    origin: 'http://127.0.0.1:4328',
    model: {
      async run(input) {
        calls.push(input)
        return modelRun ? modelRun(input) : {
          result: {
            summary: 'Checked index.js.',
            paths: ['index.js'],
            proposals: [],
            findings: [],
            questions: [],
            answerDetails: { shortAnswer: 'All good', evidence: ['index.js'], assumptions: [], unverified: [], recommendation: 'None' },
          },
          usage: { input_tokens: 10, output_tokens: 10 },
        }
      },
    },
  })
  t.after(() => { app.close(); rmSync(root, { recursive: true, force: true }) })
  const project = app.projects.save({ name: 'fixture', repository: repo, instructionsRoot: repo, baseBranch: 'main' })
  return { app, project, repo, calls }
}

test('factory.locale and settings.save persist PT-BR/EN and drive model prompts, triage and desktop notifications', async t => {
  const { app, project, calls } = makeSut(t)

  const initial = await app.command('overview', {})
  assert.equal(initial.settings.locale, 'pt-BR')

  await assert.rejects(() => app.command('factory.locale', { locale: 'es-ES' }), /pt-BR ou en/)

  const updated = await app.command('factory.locale', { locale: 'en' })
  assert.equal(updated.locale, 'en')
  assert.equal((await app.command('overview', {})).settings.locale, 'en')

  // Model prompt switches to English prose while keeping source files in English
  const task = await app.command('task.create', { projectId: project.id, profile: 'question', goal: 'Explain index.js' })
  await app.command('task.start', { id: task.id })
  for (let i = 0; i < 100 && !['completed', 'failed'].includes(app.store.get('tasks', task.id).status); i++) {
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  assert.equal(app.store.get('tasks', task.id).status, 'completed')
  assert.match(calls[0].prompt, /Output user-facing prose in English and source files in English\./)

  // Triage prompt respects locale
  const triageEn = triagePrompt({ baseBranch: 'main', baseSha: 'abc', goal: 'Check', locale: 'en', source: { items: [] } }, { digest: 'd', files: [] })
  assert.match(triageEn, /backlog triage in English/)

  // Replay prompt respects locale
  const replayEn = replayPrompt(
    { stage: 'review', goal: 'Check', baseline: 'b', baseSha: 'HEAD', cwd: project.repository, locale: 'en', project, results: [] },
    { digest: 'd', files: [{ path: 'AGENTS.md', content: 'Rule' }, { path: '.codex/skills/repo-code-review/SKILL.md', content: 'Review' }] },
    [],
  )
  assert.match(replayEn, /Respond in English\./)

  // Desktop notifications respect locale
  const alertEn = activityAlert({ status: 'running', stage: 'plan', attempts: 1 }, { id: 't1', status: 'awaiting_plan_approval', stage: 'plan', attempts: 1, title: 'Feature A', project: { name: 'Demo' } }, 'http://127.0.0.1:4328', 'en')
  assert.equal(alertEn.title, 'Engineer Factory')
  assert.equal(alertEn.body,'Open the app to check updates.')
  const captured = []
  await sendDesktopAlert(alertEn, async (cmd, args) => { captured.push({ cmd, args }) })
  assert.match(captured[0].args.at(-1), /Open activity/)
})

test('exportReviewHtml localizes report chrome in EN and PT-BR while preserving canonical digest for Q&A', async t => {
  const { app, project } = makeSut(t)
  const task = {
    id: 'rev-1',
    projectId: project.id,
    title: 'Review auth flow',
    profile: 'code-review',
    target: 'read',
    status: 'completed',
    stages: ['quality', 'review'],
    baseline: 'base-digest-1',
    baseSha: '1234567',
    baseBranch: 'main',
    branch: 'feat/auth',
    results: [
      {
        stage: 'quality',
        baseline: 'base-digest-1',
        result: {
          summary: 'Found one input check issue.',
          findings: [{
            id: 'f1',
            rootCauseKey: 'missing-auth-check',
            title: 'Missing token check',
            priority: 'high',
            severity: 'required',
            disposition: 'must_fix_in_scope',
            location: 'index.js:1',
            reason: 'Unauthenticated call allowed',
            reproduction: 'Send request without token',
            recommendation: 'Verify token before handling',
            prComment: 'Please verify token before handling.',
            evidence: ['index.js'],
            attribution: { kind: 'introduced', baseEvidence: 'N/A', headEvidence: 'index.js:1', explanation: 'Added in this PR' },
          }],
          questions: ['Should guest access stay disabled?'],
          validationGaps: ['Integration suite not run'],
          reviewAssessment: {
            reviewedBaseline: 'base-digest-1',
            verdict: 'blocked',
            objectiveGate: 'fail',
            remainingChecks: [],
            gates: [{ name: 'security', status: 'fail', reason: 'Missing token check', evidence: ['index.js'] }],
            coverage: [{ path: 'index.js', behavior: 'Entry point', evidence: ['index.js'], gaps: [] }],
            priorFindings: [],
          },
        },
      },
    ],
  }
  const canonical = reviewReport(task)
  const enExport = exportReviewHtml(app.store, task, true, 'en')
  assert.equal(enExport.locale, 'en')
  assert.match(enExport.html, /<html lang="en">/)
  assert.match(enExport.html, /PARTIAL VERDICT/)
  assert.match(enExport.html, /Consolidated findings/)
  assert.match(enExport.html, /Questions for author/)
  assert.match(enExport.html, /Suggested PR comment/)
  assert.match(enExport.html, /Ask about this finding/)
  assert.match(enExport.html, new RegExp(`data-digest="${canonical.digest}"`))

  const ptExport = exportReviewHtml(app.store, task, true, 'pt-BR')
  assert.equal(ptExport.locale, 'pt-BR')
  assert.match(ptExport.html, /<html lang="pt-BR">/)
  assert.match(ptExport.html, /Apontamentos consolidados/)
  assert.match(ptExport.html, /Comentário sugerido no PR/)
  assert.match(ptExport.html, new RegExp(`data-digest="${canonical.digest}"`))
})
