import { assert, digest, id, now, git, workspaceDigest } from './files.mjs'
import { skillPath as resolveSkillPath } from './skill-paths.mjs'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { canPlanDuringReview, hookInspectionEvidence, hookInspectionKey, hookToolVersions } from './commit-preparation.mjs'
import { changeEvidence } from './change-evidence.mjs'
import { hookEvidence } from './git-hooks.mjs'
import { stagePrompt } from './model.mjs'
import { stagePolicy } from './model-policy.mjs'
import { recordDeliveryUsage, usageBreakdown } from './usage.mjs'

const text={type:'string'}, texts={type:'array',items:text}
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
export const commitPlanSchema=object({hookInspection:object({reusable:{type:"boolean"},summary:text}),summary:text,questions:texts,groups:{type:'array',items:object({message:text,paths:texts,reason:text})},excluded:{type:'array',items:object({path:text,reason:text})}})

// Only an exact, approval-only question is a host decision, never a scope ambiguity.
export function commitScopeQuestions(questions){
  return questions.filter(question=>!/^aprovar plano de commits\s*:\s*yes\s*\/\s*no[?.]?$/i.test(question.trim()))
}

// Delivery preparation is read-only. Only the separate approved host commands write Git.
export class DeliveryPlanning {
  constructor(store,workflows,model,gitDelivery){Object.assign(this,{store,workflows,model,gitDelivery});this.planners=new Map()}
  draft(id){
    return existsSync(this.store.path('commit-drafts',id)) ? this.store.get('commit-drafts',id) : null
  }
  status(task) {
    if (this.planners.has(task.cwd)) return 'running'
    const draft = this.draft(task.id)
    if (draft?.status === 'waiting' && draft.baseline !== task.baseline) return 'discarded'
    return draft?.status
  }
  finishDraft(task){
    const draft=this.draft(task.id)
    if (['closed','archived'].includes(task.organization?.state)) return
    if (!draft || draft.status!=='waiting' || task.status!=='ready_for_manual_review') return
    try {
      assert(task.finalDigest===draft.baseline && task.baseline===workspaceDigest(task.cwd) &&
        draft.instructionDigest===this.store.get('snapshots',task.snapshotId).digest &&
        draft.hookKey===hookInspectionKey(task,draft.instructionDigest),'Early commit evidence changed.')
      task.commitPlanning=this.commitPlan(task,draft.value,draft.instructionDigest,draft.hookKey,draft.deliveryKey,draft.notes||'')
      task.deliveryUsage ||= []
      if (!task.deliveryUsage.some(item => item.draftId===draft.deliveryKey)) {
        task.deliveryUsage.push({...draft.usage,draftId:draft.deliveryKey})
        task.tokens+=(draft.usage.usage?.input_tokens||0)+(draft.usage.usage?.output_tokens||0)
      }
      this.store.put('tasks',task)
      draft.status='completed'
    } catch(error) { draft.status='discarded';draft.error=error.message }
    this.store.put('commit-drafts',draft)
    this.store.event(task,'early_commit_plan_'+draft.status,{baseline:draft.baseline})
  }
  commitPlan(task,value,instructionDigest,hookKey,draftId,notes=''){
    assert(Array.isArray(value.questions)&&value.questions.every(question=>typeof question==='string'),'Invalid commit questions.')
    const questions=commitScopeQuestions(value.questions)
    const plan={...value,questions,approvalRequests:value.questions.filter(question=>!questions.includes(question)),baseline:task.finalDigest,instructionDigest,hookKey,notes,at:now()}
    if (!questions.length) plan.deliveryId=this.gitDelivery.plan({taskId:task.id,groups:value.groups,excluded:value.excluded,summary:value.summary},{instructionDigest,hookKey,draftId}).id
    return plan
  }
  retainedPreview(input){
    const task=this.store.get('tasks',input.taskId),plan=task.commitPlanning
    assert(task.status==='ready_for_manual_review'&&!this.workflows.active.has(task.id)&&!this.workflows.reserved.has(task.cwd),'Select an idle reviewed activity.')
    this.workflows.projects.assertWorkspace(task.projectId,task.workspaceId)
    assert(plan&&!plan.deliveryId&&plan.baseline===workspaceDigest(task.cwd)&&plan.baseline===task.finalDigest,'Retained commit plan or workspace changed.')
    assert(plan.instructionDigest===this.store.get('snapshots',task.snapshotId).digest,'Commit instructions changed.')
    assert(Array.isArray(plan.questions)&&commitScopeQuestions(plan.questions).length===0,'Resolve commit scope questions before preparing approval.')
    return {taskId:task.id,plan,digest:digest([task.id,plan,task.finalDigest])}
  }
  prepareRetained(input){
    const preview=this.retainedPreview(input)
    assert(input.digest===preview.digest,'Retained commit plan changed.')
    const task=this.store.get('tasks',input.taskId),plan=task.commitPlanning
    const record=this.gitDelivery.plan({taskId:task.id,groups:plan.groups,excluded:plan.excluded,summary:plan.summary})
    plan.approvalRequests=plan.questions;plan.questions=[];plan.deliveryId=record.id
    this.workflows.save(task,'retained_commit_plan_prepared',{digest:input.digest,deliveryId:record.id});return task
  }
  async run(input,kind){
    const task=this.store.get('tasks',input.taskId)
    const early=kind==='commits' && canPlanDuringReview(task)
    assert(!this.planners.has(task.cwd),'Commit preparation is already running.')
    assert(task.target==='workspace'&&(early || task.status==='ready_for_manual_review'),'Finish the activity review before preparing delivery.')
    assert(early || !this.workflows.active.has(task.id)&&!this.workflows.reserved.has(task.cwd),'The workspace is active.')
    this.workflows.projects.assertWorkspace(task.projectId,task.workspaceId)
    const baseline=early ? task.baseline : task.finalDigest
    assert(workspaceDigest(task.cwd)===baseline,'Reviewed workspace changed.')
    if(kind==='pr')assert(git(task.cwd,['rev-list',task.baseSha+'..HEAD']).trim(),'Create the reviewed branch commits before drafting its PR.')
    const frozen=this.store.get('snapshots',task.snapshotId),name=kind==='commits'?(task.project.skills?.['commit-plan']||'repo-commit'):task.project.skills?.['draft-pr']||'repo-pr-write'
    const path=resolveSkillPath(frozen.files,name)
    assert(frozen.files.some(file=>file.path===path),'Delivery skill missing from the frozen source: '+name)
    const hooks = kind === 'commits' ? hookEvidence(task.project.repository) : null
    const hookKey=hooks ? hookInspectionKey(task,frozen.digest,undefined,hooks) : null
    const notes=input.notes||''
    const draft=kind==='commits' && this.draft(task.id)
    if (draft?.status==='completed' && draft.baseline===baseline && draft.notes===notes && draft.hookKey===hookKey &&
        task.commitPlanning?.deliveryId===draft.deliveryKey) return task
    if (draft?.status==='waiting' && draft.baseline===baseline && draft.notes===notes && draft.hookKey===hookKey) {
      this.finishDraft(task)
      if (early || this.draft(task.id).status==='completed') return {...task,earlyCommitStatus:this.draft(task.id).status}
    }
    // An unchanged, still pending commit plan is reused instead of paying another model turn.
    const retained=task.commitPlanning
    if (kind==='commits' && !early && input.refresh!==true && retained?.deliveryId && retained.baseline===baseline &&
        retained.instructionDigest===frozen.digest && retained.hookKey===hookKey && (retained.notes||'')===notes &&
        !commitScopeQuestions(retained.questions||[]).length && existsSync(this.store.path('deliveries',retained.deliveryId)) &&
        this.store.get('deliveries',retained.deliveryId).status==='pending') {
      this.store.event(task,'delivery_preparation_reused',{kind,deliveryId:retained.deliveryId})
      return task
    }
    const cached=hookKey && existsSync(this.store.path('hook-inspections',hookKey)) && this.store.get('hook-inspections',hookKey)
    const controller=new AbortController(),release=early ? null : this.workflows.resourceLock(task.cwd)
    if (early) this.planners.set(task.cwd,controller)
    else {this.workflows.active.set(task.id,controller);this.workflows.reserved.add(task.cwd)}
    const timer=setTimeout(()=>controller.abort(),task.limits.minutes*60000)
    let receipt
    try{
      const stage=kind==='commits'?'commit-plan':'draft-pr'
      const project={...task.project,skills:{...task.project.skills,[stage]:name}}
      const commits = kind === 'pr' ? git(task.cwd,['log','--format=%h %s',task.baseSha+'..HEAD']) : null
      const query={...task,stage,...(kind==='pr' && {commits,changeEvidence:changeEvidence(this.store,task,frozen).summary})}
      const {project:executorProject,...requestedRuntime}=stagePolicy(task.project,stage,task.risk,{},task)
      const head = git(task.cwd,['rev-parse','HEAD'])
      const changed = kind === 'commits'
        ? [...new Set([...git(task.cwd,['diff','--name-only','-z','HEAD']).split('\0'),...git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0')].filter(Boolean))].sort()
        : git(task.cwd,['diff','--name-only','-z',task.baseSha+'..HEAD']).split('\0').filter(Boolean).sort()
      const changedSet = new Set(changed)
      const reviewedWorkspaceActivities = kind === 'commits' && task.workspaceId
        ? this.store.list('tasks')
            .filter(other => other.workspaceId === task.workspaceId && other.target === 'workspace' &&
              other.status === 'ready_for_manual_review' && !['closed','archived'].includes(other.organization?.state) &&
              other.plan?.approval && (!other.baseSha || other.baseSha === head))
            .sort((a,b) => (a.updatedAt || a.createdAt || '').localeCompare(b.updatedAt || b.createdAt || ''))
            .map(other => ({ id: other.id, title: other.title, paths: (other.plan?.paths || []).filter(file => changedSet.has(file)) }))
            .filter(entry => entry.paths.length)
        : []
      const reviewedWorkspacePaths = [...new Set(reviewedWorkspaceActivities.flatMap(entry => entry.paths))].sort()
      const toolless = Boolean(executorProject.provider && executorProject.provider !== 'codex')
      const inventory = {
        status:git(task.cwd,['status','--porcelain=v1','-z','--untracked-files=all']).split('\0').filter(Boolean),
        ...(kind === 'commits' ? {hooks,toolVersions:hookToolVersions(task.project.repository),...(toolless ? {hookEvidence:hookInspectionEvidence(task.project.repository,task.cwd,hooks)} : {})} :
          {commits:git(task.cwd,['log','--format=%h %s',task.baseSha+'..HEAD']),understanding:task.understanding}),
      }
      const scope={inventory,stage,title:task.title,goal:task.goal,branch:task.branch,hookSource:task.project.repository,baseSha:task.baseSha,approvedSummary:task.plan?.summary,approvedPaths:task.plan?.paths,...(reviewedWorkspacePaths.length ? {reviewedWorkspacePaths,reviewedWorkspaceActivities} : {}),lintEvidence:task.lintEvidence?.baseline===baseline?task.lintEvidence:undefined,answers:task.answers}
      const skillDir = dirname(path)
      const commitSkillFiles = frozen.files.filter(file=>file.path===path||file.path.endsWith('/_shared/REPO_GUARDRAILS.md')||(file.path.startsWith(skillDir+'/references/')&&file.path.endsWith('.md')))
      const prompt=(kind==='commits'?`$${name}\nFollow the frozen project skill for a read-only planning turn. Do not load live instructions. Additional references exist only in files[] of ${this.store.path('snapshots',frozen.id)}.\nFROZEN INSTRUCTIONS ${frozen.digest}\n${commitSkillFiles.map(file=>`SOURCE ${file.path}\n${file.content}`).join('\n\n')}\n\nTASK\n${JSON.stringify(scope)}\n\nDIAGNOSIS\n{}`:stagePrompt(query,project,frozen,stage,{},[],this.store.path('snapshots',frozen.id)))+'\n\n'+(kind==='commits'?
        'Read-only commit planning. Inspect the entire worktree diff. Git runs hooks and their installed tools from the registered principal repository with the target worktree as cwd. Use the supplied hook inspection and TASK.inventory.hookEvidence when available. Use TASK.inventory for detected hooks, tool versions and worktree status. Inspect only unresolved script behavior and effective configuration for staged paths. Return hookInspection with a concise summary. Mark reusable only if all inputs are covered by the tracked hook scripts under .husky, selected hook files, package manifests, lockfiles, installed tool versions and lint-staged/commitlint configs. Mark dynamic or external dependencies non-reusable. Record unverified hook behavior as pending. Classify scope using the approved task, TASK.reviewedWorkspacePaths (paths approved and reviewed across open activities on this worktree at the same HEAD) and operator notes. Propose ordered prefix-only Conventional Commit subjects grouped into cohesive, semantically indivisible functional units (unless the frozen project commit skill explicitly requires another granularity), whole-file paths, ordering reasons and explicit excluded files with reasons. Every changed file must appear exactly once in groups or excluded. Mutating-hook files are atomic. Return concrete questions if scope is ambiguous, never stage, commit, run hooks or validations. The host will show this exact plan for approval. The host approval button satisfies the skill approval requirement. Never put approval requests such as yes/no into questions; questions are only unresolved scope or ownership decisions. A complete plan awaiting approval must have questions=[].':
        'Draft from the committed branch range, current diff and recorded validation. Do not publish or write files. Return pullRequest title/body; the host provides a separate explicit Markdown save action.')+'\nOperator notes: '+notes+(kind==='pr'?'\nCommitted evidence: '+JSON.stringify(inventory):'')+(cached?'\nVerified hook inspection for these paths and configuration: '+cached.summary:'')
      const prInputs = kind === 'pr' ? digest([baseline,prompt]) : null
      if (prInputs && task.prDraft?.inputDigest === prInputs) return task
      if (!early) {task.deliveryPreparation={kind,status:'running',at:now(),requestedRuntime};this.workflows.save(task,'delivery_preparation_started',{kind,requestedRuntime})}
      else this.store.event(task,'early_commit_plan_started',{baseline,requestedRuntime})
      const evidence = { snapshotValidation: true, diffOnly: true, paths: changed, baseSha: kind === 'commits' ? head : task.baseSha }
      receipt = { callId: id(), stage, requestedRuntime, usage: null, at: now() }
      const outcome = await this.model.run({ evidence, agentHooks: frozen.agentHooks,
        project: executorProject, cwd: task.cwd, signal: controller.signal, prompt,
        ...(kind === 'commits' && { schema: commitPlanSchema }),
        onEvent: event => {
          if (event.type === 'project_hooks') this.store.event(task, 'model', event)
          if (event.type === 'usage' && usageBreakdown(event.usage)) receipt.usage = event.usage
        } })
      if (usageBreakdown(outcome.usage)) receipt.usage = outcome.usage
      assert(!controller.signal.aborted && workspaceDigest(task.cwd)===baseline,'Delivery evidence changed or preparation interrupted.')
      if (hookKey) {
        assert(hookInspectionKey(task,frozen.digest)===hookKey,'Hook inputs changed during preparation.')
        const inspection=outcome.result.hookInspection
        if (!hookKey.startsWith('uncached-') && inspection?.reusable && inspection.summary?.trim()) this.store.put('hook-inspections',{id:hookKey,summary:inspection.summary})
      }
      if (early) {
        const latest=this.store.get('tasks',task.id)
        assert(latest.baseline===baseline,'Delivery evidence changed or preparation interrupted.')
        const deliveryKey = digest([task.id,baseline,hookKey,notes,outcome.result])
        receipt.draftId = deliveryKey
        recordDeliveryUsage(latest, receipt)
        this.store.put('tasks', latest)
        this.store.put('commit-drafts',{id:task.id,status:'waiting',notes,hookKey,baseline,instructionDigest:frozen.digest,value:outcome.result,
          deliveryKey,usage:receipt})
        this.finishDraft(latest)
        return {...latest,earlyCommitStatus:this.draft(task.id).status}
      }
      const value=outcome.result
      if(kind==='commits'){
        task.commitPlanning=this.commitPlan(task,value,frozen.digest,hookKey,undefined,notes)
      }else{
        assert(!value.proposals?.length&&value.pullRequest?.title?.trim()&&value.pullRequest.body?.trim(),'Return a read-only PR draft.')
        task.prDraft={...value.pullRequest,inputDigest:prInputs,baseline:task.finalDigest,head:git(task.cwd,['rev-parse','HEAD']),instructionDigest:frozen.digest,at:now()}
        task.prDraft.digest=digest(task.prDraft)
      }
      recordDeliveryUsage(task, receipt)
      task.deliveryPreparation.status='completed';this.workflows.save(task,'delivery_prepared',{kind,runtime:this.workflows.runtime});return task
    } catch (error) {
      if (early) {
        const latest = this.store.get('tasks', task.id)
        if (receipt?.usage) {
          recordDeliveryUsage(latest, receipt)
          this.store.put('tasks', latest)
        }
        this.store.event(latest,'early_commit_plan_failed',{error:error.message})
      } else {
        if (receipt?.usage) recordDeliveryUsage(task, receipt)
        task.deliveryPreparation={...task.deliveryPreparation,kind,status:'failed',error:error.message,at:now()}
        this.workflows.save(task,'delivery_preparation_failed',{kind,error:error.message})
      }
      throw error
    } finally {
      clearTimeout(timer)
      if (early) this.planners.delete(task.cwd)
      else {
        this.workflows.active.delete(task.id)
        this.workflows.reserved.delete(task.cwd)
        release()
        this.workflows.pump()
      }
    }
  }
}
