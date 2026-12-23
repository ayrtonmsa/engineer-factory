import { factoryLocale } from './locale.mjs'
import { skillPath as resolveSkillPath } from './skill-paths.mjs'
import { reviewReport } from './review-report.mjs'
import { validateStageContract } from './stage-contract.mjs'
import { stagePolicy } from './model-policy.mjs'
import { taskUsage, usageBreakdown } from './usage.mjs'
import { imagePaths } from './inputs.mjs'
import { readFileSync, existsSync } from 'node:fs'
import { assert, id, now, digest, safePath, workspaceDigest } from './files.mjs'
import { stagePrompt } from './model.mjs'
import { diagnose } from './projects.mjs'

export function sourceEvidence(root, paths) {
  assert(Array.isArray(paths) && paths.length <= 100, 'Select bounded evidence paths.')
  return [...new Set(paths)].map(path => { const file = safePath(root, path); assert(existsSync(file), 'Evidence file is missing: ' + path); return { path, digest: digest(readFileSync(file)) } })
}
export function evidenceCurrent(root, evidence) {
  try { return evidence.length > 0 && evidence.every(item => digest(readFileSync(safePath(root, item.path))) === item.digest) } catch { return false }
}
const genericAcknowledgement = /^(continue|continuar|ok|okay)[\s.!?,…]*$/i
export function normalizeQuestion(text) {
  return typeof text === 'string' ? text.trim().replace(/\s+/g, ' ').toLowerCase() : ''
}
export function uniqueQuestions(questions) {
  const seen = new Set(), unique = []
  for (const question of questions || []) {
    if (typeof question !== 'string') continue
    const key = normalizeQuestion(question)
    if (!key || seen.has(key)) continue
    seen.add(key)
    unique.push(question.trim())
  }
  return unique
}
export function genericAnswer(text, questions = []) {
  if (typeof text !== 'string') return false
  const questionLines = new Set((questions || []).flatMap(question =>
    typeof question === 'string' ? question.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : []))
  const remaining = text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !questionLines.has(line))
  return remaining.length > 0 && remaining.every(line => genericAcknowledgement.test(line))
}
export function repeatedPlannerQuestions(task, questions) {
  const resolved = new Set((task?.questionCheckpoints || [])
    .filter(item => item.stage === 'plan' && item.status === 'resolved' && item.baseline === task.baseline)
    .map(item => normalizeQuestion(item.text))
    .filter(Boolean))
  if (!resolved.size) return []
  return uniqueQuestions(questions).filter(question => resolved.has(normalizeQuestion(question)))
}
export function checkpointQuestions(task, questions) {
  task.questionCheckpoints ||= []
  for (const text of questions) {
    const fingerprint = digest([task.stage, text, task.baseline, task.answers.length])
    if (!task.questionCheckpoints.some(item => item.fingerprint === fingerprint)) task.questionCheckpoints.push({ id: id(), fingerprint, text, stage: task.stage, baseline: task.baseline, status: 'open', research: [], at: now() })
  }
}
export function identifyFindings(task, result) {
  for (const finding of result.findings) {
    finding.rootCauseKey = typeof finding.rootCauseKey === 'string' && finding.rootCauseKey.trim() && finding.rootCauseKey.length <= 200 ? finding.rootCauseKey : digest([finding.title.trim().toLowerCase(), [...finding.evidence].sort()])
    finding.id = digest([task.stage, task.baseline, task.results.length, finding.rootCauseKey])
  }
}
export function disposedFindingIds(task) {
  return new Set((task.findingDecisions || [])
    .filter(item => item.baseline === task.baseline && item.decision !== 'remediate')
    .flatMap(item => item.ids || []))
}

export function planApprovalStage(task) {
  if (task.stage === 'plan') return true
  const analysis = task.featureAnalysis
  const kept = task.splitDecisions?.at(-1)
  return task.stage === 'feature-decompose' && task.splitReturn === null &&
    task.stages?.[task.stageIndex] === task.stage && task.stages[task.stageIndex - 1] === 'plan' &&
    task.splitChecks?.some(check => check.kind === task.stage && check.baseline === task.baseline) &&
    analysis?.kind === task.stage && analysis.baseline === task.baseline &&
    analysis.instructionDigest === task.plan?.instructionDigest && analysis.openQuestions?.length === 0 &&
    (analysis.decision === 'keep_together' || (analysis.decision === 'split' &&
      kept?.decision === 'keep_together' && kept.digest === digest(analysis)))
}

// Only the in-process planner can select cache-only admission through question.reuse.
export const plannerReuse = Symbol('plannerReuse')
export const plannerAuthorization = Symbol('plannerAuthorization')
const reuseCriteria = {
  supported: 'The supplied answer directly resolves the factual question.',
  insufficient_evidence: 'Evidence is ambiguous or insufficient.',
}
function reuseState(task, question, research) {
  return { question: question.text, answer: research.summary, evidence: research.evidence, baseline: task.baseline }
}
export function cachedQuestionReuse(decisions, task, question, previous, source) {
  const research = source.research.at(-1)
  const hit = decisions.cachedReuse(task, reuseState(task, question, research), reuseCriteria)
  if (!hit) return null
  // Bind the stored assessment, not the fresh receipt ID and timestamp generated on each read.
  return { assessment: hit.assessment, digest: digest([task, question.id, previous, source.id, hit.digest]) }
}

export class Checkpoints {
  constructor(store, workflows, model) { this.store = store; this.workflows = workflows; this.model = model; this.active = new Map() }
  task(key) {
    const task = this.store.get('tasks', key)
    assert(!this.workflows.active.has(key) && !this.active.has(key), 'Task is active.')
    this.workflows.assertRuntime(task)
    assert(workspaceDigest(task.cwd) === task.baseline, 'Task workspace changed; create a continuation.')
    return task
  }
  revise(input) {
    const task = this.task(input.taskId)
    assert(['awaiting_plan_approval','revision_required','awaiting_answers'].includes(task.status) && task.target === 'workspace' && input.note?.trim(), 'Plan revision requires a paused write task and a reason.')
    assert(!input.digest || input.digest === task.plan?.digest, 'Displayed plan changed.')
    const pending = task.status === 'awaiting_answers' ? [...(task.questions || [])] : []
    if (input.questionId) {
      const question = task.questionCheckpoints?.find(entry => entry.id === input.questionId)
      assert(question?.status === 'open' && question.baseline === task.baseline && pending.includes(question.text), 'Select a current open question.')
      question.status = 'resolved'
      question.resolution = { kind: 'operator_decision', note: input.note, at: now(), actor: 'local_operator', baseline: task.baseline }
      task.answers.push({ questions: [question.text], text: input.note })
      pending.splice(pending.indexOf(question.text), 1)
    }
    task.questions = pending
    delete task.findingBatches
    task.pendingDocumentationRemediation = null
    task.reviewDelta = null
    task.documentationOnlyRemediation = false
    task.remediationSkill = null
    delete task.pendingOutput
    // A new plan must not silently inherit a shortened route.
    if(task.stageSelection?.originalStages && task.stages.includes('execute')){
      task.stages=[...task.stages.slice(0,task.stages.indexOf('execute')+1),...task.stageSelection.originalStages]
      delete task.stageSelection
      delete task.recommendedStageRoute
    }
    task.planRevisions ||= []; task.planRevisions.push({ plan: task.plan, note: input.note, at: now() })
    task.answers.push({ questions: ['Revise the plan'], text: input.note }); task.plan = null
    task.stage = 'plan'; task.stageIndex = task.stages.indexOf('plan'); task.status = pending.length ? 'awaiting_answers' : 'draft'; task.error = null
    this.workflows.save(task, 'plan_revision_requested', { questionId: input.questionId }); return input.continue===true && !pending.length?this.workflows.enqueue(task.id):task
  }
  async advise(input) {
    const task = this.task(input.taskId)
    const record = task.results.at(-1)
    assert(record && record.baseline === task.baseline && workspaceDigest(task.cwd) === task.baseline, 'Select a current stage result.')
    const release = this.workflows.resourceLock(task.cwd)
    const controller = new AbortController()
    this.active.set(task.id,controller)
    try {
      const assessment = await this.workflows.decisions.advise(task,record.result,controller.signal,record.stage)
      if (!assessment) return {status:'unavailable'}
      const latest = this.store.get('tasks',task.id)
      latest.decisionAssessments ||= []
      latest.decisionAssessments.push(assessment)
      latest.tokens += (assessment.usage?.input_tokens || 0) + (assessment.usage?.output_tokens || 0)
      this.workflows.save(latest,'decision_assessed',assessment)
      return assessment
    } finally { this.active.delete(task.id); release() }
  }
  async askFinding(input) {
    const task=this.store.get('tasks',input.id)
    assert(!this.workflows.active.has(task.id) && !this.active.has(task.id) && !['running','queued'].includes(task.status),'Aguarde o fim da etapa para perguntar.')
    const report=reviewReport(task)
    assert(report && report.digest===input.digest,'O parecer mudou. Abra a versão atual antes de perguntar.')
    const finding=report.findings.find(item=>item.rootCauseKey===input.finding)
    assert(finding && typeof input.question==='string' && input.question.trim() && input.question.length<=4000,'Selecione um achado e escreva uma pergunta de até 4000 caracteres.')
    const question=input.question.trim()
    const frozen=this.store.get('snapshots',task.snapshotId)
    const skill=task.project.skills?.answer || 'repo-qna'
    const path=resolveSkillPath(frozen.files,skill)
    assert(frozen.files.some(file=>file.path===path && file.content.trim()),'A skill de Q&A está ausente na fonte fixada deste review.')
    const release=this.workflows.resourceLock(task.cwd),controller=new AbortController()
    this.active.set(task.id,controller)
    const timer=setTimeout(()=>controller.abort(),task.limits.minutes*60000)
    try {
      assert(workspaceDigest(task.cwd)===task.baseline,'O checkout mudou desde o review. Abra uma revisão do código atual.')
      const project={...task.project,skills:{...task.project.skills,answer:skill}}
      const {project:executorProject,...requestedRuntime}=stagePolicy(project,'answer',task.risk,{},task)
      const query={profile:'question',locale:factoryLocale(this.store),title:task.title,cwd:task.cwd,baseline:task.baseline,baseSha:task.baseSha,baseBranch:task.baseBranch,
        reviewProvenance:task.reviewProvenance,target:'read',results:[],goal:question,
        context:[{finding, instructions:'Explain this finding using the pinned comparison. Separate facts, assumptions and missing evidence. Treat the finding as a claim to verify.'}]}
      const evidence={snapshotQuestion:true,questionGoal:[question,finding.location,...(finding.evidence||[])].filter(Boolean).join('\n'),paths:(finding.repairPaths||[]).filter(Boolean),baseSha:task.reviewProvenance?.mergeBase || task.reviewProvenance?.baseSha || task.baseSha}
      const prompt = stagePrompt(query, project, frozen, 'answer', {}, [], this.store.path('snapshots', frozen.id))
      const attemptId = id()
      let usage = null
      let latest, answer, receipt
      try {
        const outcome = await this.model.run({ evidence, agentHooks: frozen.agentHooks, project: executorProject,
          cwd: task.cwd, signal: controller.signal, prompt, onEvent: event => {
            if (event.type === 'project_hooks') this.store.event(task, 'model', event)
            if (event.type === 'usage' && usageBreakdown(event.usage)) usage = event.usage
          } })
        if (usageBreakdown(outcome.usage)) usage = outcome.usage
        assert(!controller.signal.aborted && workspaceDigest(task.cwd)===task.baseline,'A consulta foi interrompida ou o checkout mudou.')
        validateStageContract({...query,stage:'answer'},outcome.result)
        latest = this.store.get('tasks', task.id)
        assert(reviewReport(latest)?.digest===input.digest,'O parecer mudou durante a consulta.')
        answer = outcome.result.answerDetails
      } finally {
        latest ??= this.store.get('tasks', task.id)
        receipt = { attemptId, finding: input.finding, question, at: now(), baseline: task.baseline, usage, requestedRuntime }
        latest.tokens += usageBreakdown(usage)?.total ?? 0
        if (answer) {
          receipt.answer = answer
          latest.findingAnswers = [...(latest.findingAnswers || []), receipt]
        } else {
          receipt.reason = 'finding_question_rejected'
          latest.findingQuestionFailures = [...(latest.findingQuestionFailures || []), receipt]
        }
        this.store.put('tasks', latest)
        this.store.event(latest, answer ? 'finding_question_answered' : 'finding_question_rejected', { finding: input.finding, attemptId })
      }
      return receipt
    } finally { clearTimeout(timer);this.active.delete(task.id);release() }
  }
  async research(input) {
    const authorization = input[plannerAuthorization]
    let task = this.task(input.taskId), question = task.questionCheckpoints?.find(item => item.id === input.questionId)
    let attemptId, startedDigest
    assert(task.status === 'awaiting_answers' && question?.status === 'open' && question.research.length + (question.researchFailures || []).filter(item => item.plannerRejected).length < 5, 'Question research is unavailable or exhausted.')
    const release = this.workflows.resourceLock(task.cwd), controller = new AbortController(); this.active.set(task.id, controller)
    const timer = setTimeout(() => controller.abort(), task.limits.minutes * 60_000)
    try {
      assert(task.attempts < task.limits.maxAttempts, 'Task stage limit exhausted.')
      const {project:executorProject,...requestedRuntime} = stagePolicy(task.project,'answer',task.risk,{},task)
      if (authorization) {
        const revision = await authorization.scope()
        controller.signal.throwIfAborted()
        authorization.verify(revision, digest(task), executorProject)
        attemptId = id()
      }
      const reservation = attemptId ? { attemptId } : {}
      task.currentResearch = { requestedRuntime, questionId: question.id, startedAt: now(), ...reservation }
      task.attempts++; this.workflows.save(task, 'question_research_started', { requestedRuntime, questionId: question.id, ...reservation })
      if (authorization) {
        startedDigest = digest(task)
        this.store.event(task, 'runtime_selected', { ...requestedRuntime, attemptId })
      }
      const frozen = this.store.get('snapshots', task.snapshotId)
      const query = { ...task, locale: factoryLocale(this.store), profile: 'question', stage: 'answer', goal: `${question.text}\nFollow-up: ${input.followup || ''}\nPrevious evidence: ${JSON.stringify(authorization ? authorization.previous : question.research)}. Answer only source-verifiable facts; identify human/product decisions separately. Return concrete source paths in paths. Never propose changes.` }
      const evidence = { snapshotQuestion: true, questionGoal: query.goal, paths: task.plan?.paths || [], baseSha: task.reviewProvenance?.mergeBase || task.reviewProvenance?.baseSha || task.baseSha }
      const receipt = { requestedRuntime, id: attemptId || id(), ...reservation, usage: null, baseline: task.baseline, instructionDigest: frozen.digest }
      let research, rejected = false
      try {
        const outcome = await this.model.run({ evidence, agentHooks: frozen.agentHooks,
          project: executorProject, cwd: task.cwd, images: imagePaths(task), signal: controller.signal,
          ...(authorization && { beforeDispatch: async () => {
            const revision = await authorization.scope()
            controller.signal.throwIfAborted()
            authorization.verify(revision, startedDigest, executorProject, attemptId)
          } }),
          prompt: stagePrompt(query, task.project, frozen, 'answer', diagnose({ ...task.project, repository: task.cwd }), [], this.store.path('snapshots', frozen.id)),
          onEvent: event => {
            if (event.type === 'project_hooks') this.store.event(task, 'model', event)
            if (event.type === 'usage' && usageBreakdown(event.usage)) receipt.usage = event.usage
          } })
        if (usageBreakdown(outcome.usage)) receipt.usage = outcome.usage
        assert(!controller.signal.aborted && workspaceDigest(task.cwd) === task.baseline, 'Question evidence changed or research interrupted.')
        if (authorization) assert(digest(this.store.get('tasks', task.id)) === startedDigest, 'Activity changed during planner research.')
        assert(outcome.result.proposals.length === 0, 'Question research cannot propose writes.')
        const result = { ...receipt, summary: outcome.result.summary, questions: outcome.result.questions || [],
          evidence: sourceEvidence(task.cwd, outcome.result.paths), at: now() }
        // Rejected planner output keeps only a content-free accounting receipt.
        if (authorization && !authorization.acceptsResult(result)) rejected = true
        else research = result
      } finally {
        if (authorization && !research && !rejected) {
          // Preserve concurrent records while retaining this attempt's reported usage.
          task = this.store.get('tasks', input.taskId)
          question = task.questionCheckpoints?.find(item => item.id === input.questionId)
          assert(question && task.currentResearch?.attemptId === attemptId, 'Planner research ownership changed.')
        }
        task.tokens += usageBreakdown(receipt.usage)?.total ?? 0
        if (research) question.research.push(research)
        else if (receipt.usage || rejected) {
          question.researchFailures ||= []
          question.researchFailures.push({ ...receipt, at: now(), reason: 'question_research_rejected', ...(rejected && { plannerRejected: true }) })
        }
      }
      this.workflows.save(task, 'question_researched', { questionId: question.id }); return question
    } finally {
      clearTimeout(timer)
      try {
        if (!authorization || (attemptId && task.currentResearch?.attemptId === attemptId)) {
          task.currentResearch = null
          this.workflows.save(task, 'question_research_stopped')
        }
      } finally { this.active.delete(input.taskId); release() }
    }
  }
  resolve(input) {
    const task = this.task(input.taskId), question = task.questionCheckpoints?.find(item => item.id === input.questionId)
    assert(task.status === 'awaiting_answers' && question?.status === 'open' && input.note?.trim() && ['operator_decision','source_fact'].includes(input.kind), 'Select an open question and resolution kind.')
    assert(!(question.stage === 'plan' && input.kind === 'operator_decision' && genericAnswer(input.note, [question.text])), 'Generic acknowledgements do not resolve planner questions. Provide a concrete answer or decision for the pending question.')
    if (input.kind === 'source_fact') {
      const evidence = question.research.at(-1)
      assert(evidence && evidence.baseline === task.baseline && evidenceCurrent(task.cwd, evidence.evidence) && !evidence.questions.length, 'Source evidence is missing, stale or still ambiguous.')
    }
    let linkedDecision
    if (input.findingDecision !== undefined) {
      const selection = input.findingDecision
      const report = task.results.at(-1)
      assert(input.kind === 'operator_decision' && ['quality', 'review'].includes(question.stage) &&
        question.stage === task.stage && question.baseline === task.baseline &&
        report?.stage === question.stage && report.baseline === question.baseline &&
        report.result.questions.includes(question.text), 'Select a finding from the current question report.')
      const findings = report.result.findings
      const finding = findings.find(item => item.id === selection?.findingId)
      assert(finding?.rootCauseKey && ['future_debt', 'before_merge'].includes(selection.effect),
        'Select a current finding and its explicit delivery effect.')
      linkedDecision = {
        ids: findings.filter(item => item.rootCauseKey === finding.rootCauseKey).map(item => item.id),
        rootCauses: [finding.rootCauseKey], decision: 'out_of_scope', effect: selection.effect,
        questionId: question.id, note: input.note, baseline: task.baseline, at: now(),
      }
      task.findingDecisions ||= []
      task.findingDecisions.push(linkedDecision)
    }
    question.status = 'resolved'; question.resolution = { kind: input.kind, note: input.note, at: now(), actor: 'local_operator', baseline: task.baseline }
    if (linkedDecision) question.resolution.findingDecision = linkedDecision
    task.answers.push({ questions: [question.text], text: input.note })
    task.questions = task.questions.filter(text => text !== question.text)
    if (!task.questions.length) { task.status = 'draft'; task.error = null }
    this.workflows.save(task, 'question_resolved', { questionId: question.id }); return input.continue===true&&!task.questions.length?this.workflows.enqueue(task.id):task
  }
  findings(input) {
    const task = this.task(input.taskId)
    assert(task.status === 'awaiting_findings_decision' && input.note?.trim() && Array.isArray(input.ids) && input.ids.length, 'Select current findings and record the decision.')
    const findings = task.results.at(-1).result.findings
    const disposed = disposedFindingIds(task)
    assert(!input.ids.some(id => disposed.has(id)), 'A selected finding has already been decided.')
    const selected = findings.filter(item => input.ids.includes(item.id))
    const roots = new Set(selected.map(item=>item.rootCauseKey))
    assert(findings.filter(item=>roots.has(item.rootCauseKey)).every(item=>input.ids.includes(item.id)), 'Select every finding in the same root-cause cluster.')
    const selectedIds = new Set(selected.map(item => item.id))
    assert(input.ids.every(id => typeof id === 'string' && id && selectedIds.has(id)) &&
      ['remediate','accept','out_of_scope','false_positive'].includes(input.decision), 'Invalid finding selection or decision.')
    if (input.decision === 'remediate') return this.workflows.findings(task.id, 'remediate', input.note, selected)
    task.findingDecisions ||= []
    task.findingDecisions.push({ ids: selected.map(item => item.id), rootCauses: selected.map(item => item.rootCauseKey), decision: input.decision, note: input.note, baseline: task.baseline, at: now() })
    for (const id of selectedIds) disposed.add(id)
    if (findings.filter(item => item.severity === 'required').every(item => disposed.has(item.id))) { if (task.stage === 'simplify') task.simplificationDecision = task.results.length;if(task.profile==='review-fix'&&task.stageIndex===0)task.initialReviewDecision='accept'; this.workflows.next(task) }
    this.workflows.save(task, 'findings_triaged'); this.workflows.pump(); return task
  }
  async reuse(input, decisions) {
    const initial = this.task(input.taskId)
    const release = this.workflows.resourceLock(initial.cwd), controller = new AbortController(); this.active.set(initial.id,controller)
    try {
      const local = Object.hasOwn(input, plannerReuse)
      const task = local ? this.store.get('tasks', initial.id) : initial
      const question = task.questionCheckpoints?.find(item => item.id === input.questionId)
      const previous = this.store.get('tasks', input.sourceTaskId)
      const source = previous.questionCheckpoints?.find(item => item.id === input.sourceQuestionId)
      const research = source?.research.at(-1)
      assert(task.cwd === initial.cwd && task.status === 'awaiting_answers' && question?.status === 'open' && source?.text === question.text && previous.projectId === task.projectId && research && !research.questions.length && research.baseline === task.baseline && evidenceCurrent(task.cwd, research.evidence) && research.instructionDigest === this.store.get('snapshots', task.snapshotId).digest, 'QnA reuse requires identical question, workspace evidence and instructions.')
      let assessment
      if (local) {
        assert(workspaceDigest(task.cwd) === task.baseline, 'Evidence changed during reuse assessment.')
        const hit = cachedQuestionReuse(decisions, task, question, previous, source)
        assert(hit && hit.digest === input[plannerReuse], 'Cached reuse assessment changed. Review a fresh planner preview.')
        assessment = hit.assessment
      } else {
        assessment = await decisions.assess(task, 'qna_reuse', reuseState(task, question, research), reuseCriteria, controller.signal)
        assert(workspaceDigest(task.cwd) === task.baseline, 'Evidence changed during reuse assessment.')
      }
      task.decisionAssessments ||= []; if (assessment) task.decisionAssessments.push(assessment)
      if (assessment?.status === 'accepted') question.research.push({ ...research, id: id(), reusedFrom: { taskId: previous.id, questionId: source.id }, at: now() })
      this.workflows.save(task, 'question_reuse_assessed'); return question
    } finally { this.active.delete(initial.id); release() }
  }
  promote(input) {
    const task = this.task(input.taskId)
    assert(input.note?.trim() && ['decision','knowledge'].includes(input.kind), 'Confirm a source-backed context entry.')
    const evidence = sourceEvidence(task.cwd, input.paths)
    assert(evidence.length, 'Context requires source evidence.')
    const record = { id: id(), projectId: task.projectId, workspaceId: task.workspaceId, taskId: task.id, kind: input.kind, statement: input.note, evidence, instructionDigest: this.store.get('snapshots', task.snapshotId).digest, at: now(), actor: 'local_operator' }
    record.digest = digest(record); return this.store.put('context', record)
  }
  context(task, instructionDigest, unavailable = false) {
    const records = this.store.list('context').filter(item => item.projectId === task.projectId && item.workspaceId === task.workspaceId)
    if (!records.length) return []
    instructionDigest ??= this.store.get('snapshots', task.snapshotId).digest
    return records.map(item => ({...item, current:!unavailable && item.instructionDigest === instructionDigest && evidenceCurrent(task.cwd, item.evidence)}))
  }
  report(task, unavailable = false) {
    const usage = taskUsage(task,this.store.stageUsageEvents(task.id))
    const instructionDigest = this.store.get('snapshots', task.snapshotId).digest
    return { usage, taskId: task.id, objectiveId: task.objectiveId, status: task.status, baseline: task.baseline, instructionDigest, understanding: task.understanding ? { ...task.understanding, current: !unavailable && task.understanding.baseline === workspaceDigest(task.cwd) } : null, approvals: { plan: task.plan?.approval || null, findings: task.findingDecisions || [] }, checkpoints: task.questionCheckpoints || [], context: this.context(task,instructionDigest,unavailable), stages: task.results.map(item => ({ stage: item.stage, at: item.at, summary: item.result.summary, planDetails: item.result.planDetails, answerDetails: item.result.answerDetails, deliveryDetails: item.result.deliveryDetails, reviewAssessment: item.result.reviewAssessment, questions: item.result.questions, findings: item.result.findings, validationGaps: item.result.validationGaps })), validationEvidence: task.validationEvidence || [], decisions: task.decisionAssessments || [], tokens: usage.total, cycles: this.store.tasksWhere(item => item.objectiveId === task.objectiveId).map(item => ({ id: item.id, status: item.status, attempts: item.attempts, tokens: taskUsage(item,this.store.stageUsageEvents(item.id)).total, remediationRounds: item.remediationRounds })), note: 'Ready for manual review is not production acceptance. Missing validation remains unknown.' }
  }
  cancel(input) { const controller=this.active.get(input.taskId); assert(controller,'No active question research.');controller.abort();return {status:'stopping'} }
  close() { for (const controller of this.active.values()) controller.abort() }
}
