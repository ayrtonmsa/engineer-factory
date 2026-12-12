import { activityProgress, watchTask } from './activity-progress.mjs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

const root = resolve(process.env.ENGINEER_FACTORY_DATA || process.env.ENGINEER_LOOP_DATA || join(dirname(fileURLToPath(import.meta.url)), '..', '.data'))
const [command, file, cwd] = process.argv.slice(2)
if (!command || command === '--help') {
  process.stdout.write('Engineer Factory CLI\nUse: node src/cli.mjs <command> [input.json]\nThe local server must be running. CLI and browser use the same authorization and state transitions.\nSkill lookup: node src/cli.mjs skill.resolve repo-name /absolute/checkout\nGoal search: task.search-goals takes {projectId,query} and returns {ids} for literal case-insensitive goal matches in one registered project. Query limit: 200 UTF-16 code units.\nRuntime diagnostics: factory.runtimes takes {} and returns local versions, restart requirements and manual update guidance. Run it again after updating.\nCommands: factory.runtimes, factory.provider, factory.openai-compatible, factory.routing.preview, factory.routing.apply, factory.routing.clear, settings.notifications, source.import, lint.preflight, skill.resolve, skill.context-build, skill.calculate, overview, project.hooks-preview, project.hooks-enable, project.hooks-disable, project.prepare, project.setup-preview, project.setup, project.save, project.worktree.configure, project.test-recipes, project.diagnose, project.readiness, workspace.create, workspace.existing, workspace.register, workspace.cleanup-preview, workspace.cleanup-apply, proposal.transfer-preview, proposal.transfer, workspace.recover, task.base-preview, task.create, task.triage-promote-preview, task.triage-promote, split.preview, split.approve, split.keep, split.answer, split.advance-preview, split.advance, task.organize, task.review-response, task.start, task.resume-output, task.retry-rejected, task.continue-plan, task.model, task.inspect, task.progress, task.search-goals, task.watch, task.stop, task.approve-plan, task.findings, task.integrate, proposal.hunks, proposal.revise, proposal.decide, task.reconcile-instructions, feedback.save, history.import, connector.save, connector.connect, connector.read, decisions.status, decisions.configure, decisions.key, decisions.verify, decisions.calibrate, decisions.advise, project.skills, git.prepare, git.prepare-progress, git.prepare-imported-pr, git.checkout, task.scope-preview, task.scope-amend, task.delegation, task.triage-effort, task.lint-report, task.test-report, task.tests.preview, task.tests.run, task.merge-validation-preview, task.merge-validation-run, task.evidence, task.revise-plan, task.documentation-omit-preview, task.omit-documentation, task.documentation-retry-preview, task.retry-documentation, task.recovery-preview, task.recover-delivery, task.budget, question.research, question.resolve, question.cancel, question.reuse, findings.select, dependencies.prepare, dependencies.approve, findings.scope-preview, findings.scope-approve, artifact.path-preview, artifact.path-approve, artifact.import, artifact.approve, validation.failure, proposal.reverse, proposal.recover, context.promote, review.ask-finding, task.review-html, task.report, git.suggest, git.replan-preview, git.replan, git.correct-hook, pr.draft, pr.draft-file-preview, pr.save-draft, git.plan, git.commit, git.publish-plan, git.publish, pr.plan, pr.publish, agent.ask, agent.materialize.\n')
  process.stdout.write('New implementation (JSON files): git.prepare git.json → task.base-preview base.json → task.create activity.json → task.inspect inspect.json → task.start start.json.\nFor the default remote flow, use gitSnapshotId and gitSnapshotDigest from git.prepare in both base.json and activity.json. Review the remote name, full commits, and working branch in the preview. Copy its digest to baseChoiceDigest. A conflict requires baseOverrideNote. Retry a failed fetch or explicitly preview baseOrigin: local with revision, then create with that selection and its digest.\nPromotion: use task.triage-promote-preview with taskId and keys or readyOnly, and the intended start flag. Confirm using the same selection and choices keyed by card, with baseOrigin, baseChoiceDigest, and the displayed Git snapshot or local revision. Add baseOverrideNote for each exception. For agent.materialize, supply choices by suggestion index from task.base-preview.\nThe operator approves the displayed plan digest. autoConduct can apply verified proposals and route required fixes within approved paths. delegateProposals permits the agent to approve in-plan proposals. delegateLintFixes covers deterministic ESLint corrections on changed lines of approved paths when enabled. Decisions require the applicable digests. Execution stops at ready_for_manual_review. Delivery has separate authorization.\n')
  process.stdout.write('Optional cleanup: workspace.cleanup-preview takes {projectId}. Review each path, branch or detached HEAD, blockers and preserve list. workspace.cleanup-apply takes {projectId,candidateIds,digest,confirm:true}. Select eligible IDs explicitly and use the exact displayed digest. Review every result and retain recoveryId and recoveryRef. Nothing is removed on activity closure.\n')
  process.stdout.write('Workspace checks: task.validation-check check.json and task.install-preview preview.json take {id}. task.inspect exposes task.workspaceValidation. To authorize the displayed command and destination, call task.install-approve approval.json with {id,digest,note}, then inspect the activity again. task.stop takes {id} and cancels this activity’s installation request.\n')
  process.stdout.write('Merge validation: task.inspect and task.report show reviewStatus and mergeValidation. Configure project.test-recipes with {id,recipes,expectedDigest?}. Each recipe uses command, args, optional pathPattern, prerequisites and timeoutMs. Call task.merge-validation-preview with {id,checkIds?}. Use a nonempty array of eligible IDs from eslint, isolated, integration, typecheck and openapi. Omission keeps the legacy selection. Typecheck and OpenAPI require explicit selection and a recorded review. Inspect the workspace, relative cwd, argument array, prerequisites, timeout and exclusions. Approve with task.merge-validation-run {id,checkIds?,digest,note,confirmDependenciesReady} using the same selection. Integration requires explicit service confirmation. Read an attempt with task.test-report {taskId,baseline,mode,attemptReportId}. For an external result, call task.evidence {id,digest,validationItemId,coversItem,category,status,reference} with the reviewed baseline as digest and coversItem set to true when the result covers the entire item. For any configured recipe, also send the selected check\'s recipeDigest from mergeValidation.checks. Use a plain run ID or an HTTPS run URL without credentials or parameters.\n')
} else {
  const session = JSON.parse(readFileSync(join(root, 'session.json'), 'utf8'))
  const input = command === 'skill.resolve' && cwd ? {skill:file,cwd:resolve(cwd)} : file ? JSON.parse(readFileSync(resolve(file), 'utf8')) : {}
  const request = (command, payload = input) => fetch(session.origin + '/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Engineer-Token': session.token }, body: JSON.stringify({ command, input:payload }) })
  if (command === 'task.watch') {
    await watchTask(async () => {
      const response = await request('task.progress')
      const view = await response.json()
      if (!response.ok) throw new Error(view.error || 'Unable to read activity progress.')
      return view
    }, state => process.stdout.write(state + '\n'), async revision => {
      if (revision) {
        const response = await request('activity.wait', {id:input.id,revision})
        await response.text()
        if (response.ok) return
      }
      await new Promise(resolve => setTimeout(resolve, 3000))
    })
  } else {
    const response = await request(command)
    let result = await response.json()
    if (response.ok && command === 'task.progress' && result.progress === undefined) {
      const inspection = await request('task.inspect')
      if (!inspection.ok) throw new Error('Unable to inspect activity progress.')
      const { task, events, proposals } = await inspection.json()
      result = {status:task.status, stage:task.stage, attempts:task.attempts, tokens:task.tokens, lastEvent:events.at(-1)||null, progress:activityProgress(task,events,proposals)}
    }
    if (!response.ok) { process.stderr.write(result.error + '\n'); process.exitCode = 1 }
    else process.stdout.write(JSON.stringify(result, null, 2) + '\n')
  }
}
