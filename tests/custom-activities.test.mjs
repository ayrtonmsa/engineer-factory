import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application } from '../src/application.mjs'
import { git, digest } from '../src/files.mjs'
import { withContract } from './contract-fixture.mjs'

function makeSut(t, modelRun) {
  const root = mkdtempSync(join(tmpdir(), 'ef-custom-activities-'))
  const repo = join(root, 'repo')
  const source = join(root, 'instructions')
  mkdirSync(repo)
  mkdirSync(source)
  git(repo, ['init', '-b', 'main'])
  writeFileSync(join(repo, 'app.js'), 'export const value = 1\n')
  git(repo, ['add', '.'])
  git(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Initial fixture'])

  writeFileSync(join(source, 'AGENTS.md'), 'Fixture project rules.\n')
  const writeSkill = (relPath, content) => {
    const full = join(source, relPath)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }

  writeSkill('.codex/skills/repo-plan/SKILL.md', '---\nname: repo-plan\ndescription: Standard planning skill\n---\nPlan safely.')
  writeSkill('.claude/skills/security-audit/SKILL.md', '---\nname: security-audit\ndescription: Audit auth and input boundaries\naccess: read-only\n---\nFROZEN_CLAUDE_SECURITY_AUDIT_RULE')
  writeSkill('skills/security-audit/SKILL.md', '---\nname: security-audit\ndescription: Duplicate lower-priority audit\n---\nLOWER_PRIORITY_DUPLICATE')
  writeSkill('.agents/skills/domain-check/SKILL.md', '---\nname: domain-check\ndescription: Verify domain invariants\n---\nFROZEN_AGENTS_DOMAIN_CHECK_RULE')
  writeSkill('.gemini/skills/doc-lint/SKILL.md', '---\nname: doc-lint\ndescription: Check markdown docs\n---\nFROZEN_GEMINI_DOC_LINT_RULE')
  writeSkill('skills/migration-helper/SKILL.md', '---\nname: migration-helper\ndescription: Propose safe migration edits\naccess: workspace-write\n---\nFROZEN_MIGRATION_HELPER_RULE')

  const calls = []
  const app = application({
    root: join(root, 'data'),
    origin: 'http://127.0.0.1:4328',
    model: {
      async run(input) {
        calls.push(input)
        return modelRun ? modelRun(input, calls) : { result: { summary: 'Done', paths: [], proposals: [], findings: [], questions: [] }, usage: { input_tokens: 10, output_tokens: 10 } }
      },
    },
  })
  t.after(() => { app.close(); rmSync(root, { recursive: true, force: true }) })
  const project = app.projects.save({ name: 'fixture', repository: repo, instructionsRoot: source, baseBranch: 'main' })
  return { app, project, repo, source, calls }
}

async function waitForStatus(app, taskId, statuses) {
  for (let i = 0; i < 200; i++) {
    const task = app.store.get('tasks', taskId)
    if (statuses.includes(task.status)) return task
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  return app.store.get('tasks', taskId)
}

test('discovers project skills across .codex, .claude, .agents, .gemini and skills/ with priority and promotes them to custom activities or stage bindings', async t => {
  const { app, project } = makeSut(t)

  const info = await app.command('project.custom-activities', { id: project.id, action: 'list' })
  const names = info.skills.map(s => s.name).sort()
  assert.deepEqual(names, ['doc-lint', 'domain-check', 'migration-helper', 'repo-plan', 'security-audit'])

  const sec = info.skills.find(s => s.name === 'security-audit')
  assert.equal(sec.source, 'claude')
  assert.equal(sec.path, '.claude/skills/security-audit/SKILL.md')
  assert.deepEqual(sec.alternatePaths, ['skills/security-audit/SKILL.md'])
  assert.equal(sec.access, 'read-only')

  const mig = info.skills.find(s => s.name === 'migration-helper')
  assert.equal(mig.source, 'skills')
  assert.equal(mig.access, 'workspace-write')

  // 1-click read-only skill -> custom activity
  const readAct = await app.command('project.custom-activities', { id: project.id, action: 'from-skill', skillName: 'security-audit' })
  assert.equal(readAct.activity.target, 'read')
  assert.deepEqual(readAct.activity.steps.map(s => s.stage), ['skill:security-audit'])

  // 1-click workspace-write skill -> custom activity with plan + skill + review
  const writeAct = await app.command('project.custom-activities', { id: project.id, action: 'from-skill', skillName: 'migration-helper' })
  assert.equal(writeAct.activity.target, 'workspace')
  assert.deepEqual(writeAct.activity.steps.map(s => s.stage), ['plan', 'skill:migration-helper', 'review'])

  // Bind a .claude/skills skill directly to a built-in stage
  const bound = await app.command('project.bind-skill', { id: project.id, stage: 'review', skill: '.claude/skills/security-audit/SKILL.md' })
  assert.equal(bound.skills.review, '.claude/skills/security-audit/SKILL.md')

  // Re-saving project preserves customActivities
  const resaved = await app.command('project.save', {
    id: project.id,
    name: 'fixture-renamed',
    repository: project.repository,
    instructionsRoot: project.instructionsRoot,
    baseBranch: 'main',
  })
  assert.equal(resaved.customActivities.length, 2)
})

test('custom read-only activity chains multi-directory skills, honors per-step model override, freezes instructions and blocks file proposals', async t => {
  let attempt = 0
  const { app, project, source, calls } = makeSut(t, async input => {
    attempt++
    if (attempt === 1) {
      return {
        result: {
          summary: 'Security audit completed cleanly.',
          paths: ['app.js'],
          proposals: [],
          findings: [],
          questions: [],
        },
        usage: { input_tokens: 15, output_tokens: 10 },
      }
    }
    return {
      result: {
        summary: 'Domain check verified after security audit.',
        paths: ['app.js'],
        proposals: [],
        findings: [],
        questions: [],
      },
      usage: { input_tokens: 12, output_tokens: 8 },
    }
  })

  const saved = await app.command('project.custom-activities', {
    id: project.id,
    action: 'upsert',
    activity: {
      id: 'audit-chain',
      label: 'Security + Domain Audit',
      description: 'Chain two read-only project skills',
      target: 'read',
      steps: [
        { stage: 'skill:security-audit', mode: 'read' },
        { stage: 'skill:domain-check', mode: 'read', model: 'gpt-6.2-sol', reasoning: 'low' },
      ],
    },
  })
  assert.equal(saved.activity.id, 'audit-chain')

  const task = await app.command('task.create', {
    projectId: project.id,
    profile: 'custom:audit-chain',
    goal: 'Audit app.js for security and domain invariants.',
  })
  assert.equal(task.profile, 'custom')
  assert.equal(task.target, 'read')
  assert.deepEqual(task.stages, ['skill:security-audit', 'skill:domain-check'])

  // Mutate the skill in instructionsRoot AFTER task creation: frozen snapshot must remain unchanged
  writeFileSync(join(source, '.claude/skills/security-audit/SKILL.md'), '---\nname: security-audit\n---\nLIVE_MUTATED_FALLBACK')

  await app.command('task.start', { id: task.id })
  const finished = await waitForStatus(app, task.id, ['completed', 'failed'])
  assert.equal(finished.status, 'completed', finished.error)
  assert.equal(calls.length, 2)
  assert.match(calls[0].prompt, /FROZEN_CLAUDE_SECURITY_AUDIT_RULE/)
  assert.doesNotMatch(calls[0].prompt, /LIVE_MUTATED_FALLBACK/)
  assert.match(calls[1].prompt, /FROZEN_AGENTS_DOMAIN_CHECK_RULE/)
  assert.equal(calls[1].project.model, 'gpt-6.2-sol')
  assert.equal(calls[1].project.reasoning, 'low')
})

test('custom workspace activity enforces plan before write skills and routes write skill output through digest-bound human approval', async t => {
  const { app, project, calls } = makeSut(t, async (input, allCalls) => {
    const turn = allCalls.length
    if (turn === 1) {
      return {
        result: { summary: 'Domain context gathered.', paths: ['app.js'], proposals: [], findings: [], questions: [] },
        usage: { input_tokens: 10, output_tokens: 10 },
      }
    }
    if (turn === 2) {
      return {
        result: {
          summary: 'Update app.js value from 1 to 2.',
          paths: ['app.js'],
          proposals: [],
          findings: [],
          questions: [],
          uncertainties: [],
          externalArtifacts: [],
          documentation: {
            openApi: { status: 'not_applicable', reason: 'No HTTP routes.', paths: [], targets: [], evidence: ['app.js'] },
            other: { status: 'not_applicable', reason: 'No doc impact.', paths: [], targets: [], evidence: ['app.js'] },
          },
          planDetails: {
            deletionPaths: [],
            reuseParentDocumentation: false,
            acceptanceCriteria: ['app.js exports value = 2'],
            steps: [{ description: 'Update export value', paths: ['app.js'], validation: 'Inspect app.js' }],
            risks: ['Minimal change'],
            stopConditions: ['Stop if file changed'],
            assumptions: ['app.js is standalone'],
            exclusions: ['No other files'],
            rollbackPlan: 'Revert value to 1',
            evidence: ['app.js'],
            patternChecks: [{ path: 'app.js', precedentPath: 'app.js', classification: 'existing_pattern', reason: 'Same file', evidence: ['app.js'] }],
          },
        },
        usage: { input_tokens: 20, output_tokens: 20 },
      }
    }
    if (turn === 3) {
      const baseSha256 = digest('export const value = 1\n')
      return {
        result: {
          summary: 'Proposed value update via migration-helper skill.',
          paths: ['app.js'],
          proposals: [{
            title: 'Update app.js value',
            reason: 'Follow approved plan',
            cause: 'Requested update',
            evidence: ['app.js'],
            changes: [{ path: 'app.js', baseSha256, edits: [{ startLine: null, search: 'export const value = 1', replacement: 'export const value = 2' }] }],
          }],
          findings: [],
          questions: [],
          deliveryDetails: {
            inspectedPaths: ['app.js'],
            completedItems: ['Proposed edit to app.js'],
            deviations: ['None'],
            remainingWork: [],
            missingOutputPaths: [],
          },
        },
        usage: { input_tokens: 25, output_tokens: 25 },
      }
    }
    if (turn === 4) {
      return {
        result: { summary: 'Post-change security audit passed.', paths: ['app.js'], proposals: [], findings: [], questions: [] },
        usage: { input_tokens: 15, output_tokens: 15 },
      }
    }
    throw new Error('Unexpected turn: ' + turn)
  })

  // Guardrail: write skill before plan must be rejected
  await assert.rejects(() => app.command('project.custom-activities', {
    id: project.id,
    action: 'upsert',
    activity: {
      id: 'unsafe-write',
      label: 'Unsafe Write Without Plan',
      target: 'workspace',
      steps: [{ stage: 'skill:migration-helper', mode: 'write' }],
    },
  }), /plan/)

  // Valid custom workspace flow: read skill -> plan -> write skill -> post-write read audit
  await app.command('project.custom-activities', {
    id: project.id,
    action: 'upsert',
    activity: {
      id: 'guided-migration',
      label: 'Guided Migration',
      description: 'Domain check, plan, migration skill and security audit',
      target: 'workspace',
      steps: [
        { stage: 'skill:domain-check', mode: 'read' },
        { stage: 'plan' },
        { stage: 'skill:migration-helper', mode: 'write' },
        { stage: 'skill:security-audit', mode: 'read' },
      ],
    },
  })

  const task = await app.command('task.create', {
    projectId: project.id,
    profile: 'custom',
    customActivityId: 'guided-migration',
    createWorkspace: true,
    revision: 'main',
    goal: 'Migrate value in app.js from 1 to 2.',
  })

  await app.command('task.start', { id: task.id })
  const atPlan = await waitForStatus(app, task.id, ['awaiting_plan_approval', 'failed'])
  assert.equal(atPlan.status, 'awaiting_plan_approval', atPlan.error)
  assert.equal(readFileSync(join(atPlan.cwd, 'app.js'), 'utf8'), 'export const value = 1\n')

  // Approve plan with exact digest -> runs skill:migration-helper -> pauses for human change approval
  await app.command('task.approve-plan', { id: task.id, digest: atPlan.plan.digest, note: 'Approved' })
  const atChanges = await waitForStatus(app, task.id, ['awaiting_changes_approval', 'failed'])
  assert.equal(atChanges.status, 'awaiting_changes_approval', atChanges.error)
  assert.equal(atChanges.proposalIds.length, 1)
  // Still unmodified before human approves proposal
  assert.equal(readFileSync(join(atChanges.cwd, 'app.js'), 'utf8'), 'export const value = 1\n')

  const proposal = app.store.get('proposals', atChanges.proposalIds[0])
  await app.command('proposal.decide', { id: proposal.id, decision: 'approve', digest: proposal.digest, note: 'Apply migration' })

  const finished = await waitForStatus(app, task.id, ['ready_for_manual_review', 'completed', 'failed'])
  assert.ok(['ready_for_manual_review', 'completed'].includes(finished.status), finished.error)
  assert.equal(readFileSync(join(finished.cwd, 'app.js'), 'utf8'), 'export const value = 2\n')
  assert.deepEqual(finished.results.map(r => r.stage), ['skill:domain-check', 'plan', 'skill:migration-helper', 'skill:security-audit'])
  assert.match(calls[2].prompt, /FROZEN_MIGRATION_HELPER_RULE/)
  assert.match(calls[3].prompt, /FROZEN_CLAUDE_SECURITY_AUDIT_RULE/)
})

test('custom workspace flow records prevention only when Execute and both reviews finish', async t => {
  for (const includeReview of [true, false]) {
    await t.test(includeReview ? 'complete route' : 'Code Review omitted', async t => {
      const { app, project, calls } = makeSut(t, async input => {
        const {stage}=JSON.parse(input.prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0])
        const none={status:'not_applicable',reason:'Fixture has no public API',paths:[],targets:[],evidence:['app.js']}
        const result=withContract(input,{summary:'Synthetic custom activity',paths:['app.js'],questions:[],findings:[],
          documentation:{openApi:none,other:none},proposals: stage === 'execute' ? [
            {title:'Set value',reason:'Update fixture',cause:'Fixture',evidence:['app.js'],changes:[{path:'app.js',content:'export const value = 2\n'}]},
          ] : []})
        if(result.planDetails) {
          result.planDetails.evidence=['app.js']
          result.planDetails.patternChecks[0].precedentPath='app.js'
          result.planDetails.patternChecks[0].evidence=['app.js']
        }
        return {result,usage:{input_tokens:1,output_tokens:1}}
      })
      const stages=['plan','execute','quality',...(includeReview ? ['review'] : [])]
      await app.command('project.custom-activities',{id:project.id,action:'upsert',
        activity:{id:'prevention',label:'Prevention fixture',target:'workspace',steps:stages.map(stage=>({stage}))}})
      const task=await app.command('task.create',{projectId:project.id,profile:'custom:prevention',
        createWorkspace:true,revision:'main',goal:'Exercise the custom worktree',lintBeforeReview:false})
      await app.command('task.start',{id:task.id})
      const plan=await waitForStatus(app,task.id,['awaiting_plan_approval','failed'])
      assert.equal(plan.status,'awaiting_plan_approval',plan.error)
      await app.command('task.approve-plan',{id:task.id,digest:plan.plan.digest,note:'Confirm custom plan'})
      const pending=await waitForStatus(app,task.id,['awaiting_changes_approval','failed'])
      assert.equal(pending.status,'awaiting_changes_approval',pending.error)
      const proposal=app.store.get('proposals',pending.proposalIds[0])
      await app.command('proposal.decide',{id:proposal.id,digest:proposal.digest,decision:'approve',note:'Approve fixture change'})
      const finished=await waitForStatus(app,task.id,['ready_for_manual_review','failed'])
      assert.equal(finished.status,'ready_for_manual_review',finished.error)
      assert.deepEqual(finished.results.map(record=>record.stage),stages)
      assert.equal(calls.length,stages.length)
      const {report}=await app.command('task.prevention-report',{projectId:project.id,id:task.id})
      assert.equal(Boolean(report),includeReview)
      assert.equal(app.store.events(task.id).filter(event=>event.type==='review_prevention_recorded').length,Number(includeReview))
    })
  }
})

test('read-only custom skill stage rejects any file write proposals', async t => {
  const { app, project } = makeSut(t, async () => ({
    result: {
      summary: 'Attempted unauthorized write from read-only skill.',
      paths: ['app.js'],
      proposals: [{ title: 'Bad write', reason: 'Should fail', cause: 'Test', evidence: ['app.js'], changes: [{ path: 'app.js', content: 'bad' }] }],
      findings: [],
      questions: [],
    },
    usage: { input_tokens: 10, output_tokens: 10 },
  }))

  await app.command('project.custom-activities', { id: project.id, action: 'from-skill', skillName: 'security-audit' })
  const task = await app.command('task.create', { projectId: project.id, profile: 'custom:skill-security-audit', goal: 'Check security' })
  await app.command('task.start', { id: task.id })
  const failed = await waitForStatus(app, task.id, ['failed', 'completed'])
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /read-only stage cannot propose file writes/i)
})
