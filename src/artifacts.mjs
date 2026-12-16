import { readFileSync, statSync } from 'node:fs'
import { assert, id, now, digest, safePath, textFile, workspaceDigest, git } from './files.mjs'
import { prepareProposal, decideProposal } from './proposals.mjs'
import { validationReference, validationText } from './merge-validation.mjs'
import { externalFailureBatches } from './task-recovery.mjs'

export class Artifacts {
  constructor(store, workflows, projects) { this.store = store; this.workflows = workflows; this.projects = projects }
  task(key) {
    const task = this.store.get('tasks', key)
    assert(task.target === 'workspace' && !this.workflows.active.has(key), 'Select an idle implementation task.')
    this.workflows.assertRuntime(task); this.projects.assertWorkspace(task.projectId, task.workspaceId)
    assert(workspaceDigest(task.cwd) === task.baseline, 'Workspace changed; create a continuation.')
    return task
  }
  integrate(input) {
    const task = this.task(input.taskId)
    assert(task.status === 'draft' && task.dependencies.length && !task.plan, 'Prepare dependency integration before planning.')
    const changes = new Map(), predecessors = {}
    for (const key of task.dependencies) {
      const source = this.store.get('tasks',key)
      assert(source.projectId === task.projectId && ['ready_for_manual_review','completed'].includes(source.status) && source.finalDigest === workspaceDigest(source.cwd), 'Dependency lacks fresh reviewed evidence.')
      predecessors[key] = source.finalDigest
      const paths = [...new Set([...git(source.cwd,['diff','--name-only',source.baseSha]).split('\n'),...git(source.cwd,['ls-files','--others','--exclude-standard']).split('\n')].filter(Boolean))]
      for (const path of paths) {
        const content = textFile(safePath(source.cwd,path)), current = textFile(safePath(task.cwd,path))
        const baseObject = (()=>{try{return git(source.cwd,['rev-parse',`${source.baseSha}:${path}`])}catch{return null}})()
        const currentObject = current === null ? null : git(task.cwd,['hash-object','--',path])
        assert(current === content || currentObject === baseObject, 'Dependency integration conflict at ' + path + '. Resolve in an isolated checkout and record integration evidence.')
        if (changes.has(path)) assert(changes.get(path) === content, 'Dependencies propose conflicting changes: ' + path)
        if (current !== content) changes.set(path,content)
      }
    }
    const value = { id:id(),taskId:task.id,baseline:task.baseline,predecessors,changes:[...changes].map(([path,content])=>({path,content})),status:'pending',at:now() }
    value.digest=digest(value)
    return this.store.put('integrations',value)
  }
  approveIntegration(input) {
    const record=this.store.get('integrations',input.id),task=this.task(record.taskId)
    assert(task.status==='draft' && !task.plan && record.status==='pending' && input.digest===record.digest && input.note?.trim() && task.baseline===record.baseline,'Approve the exact dependency integration before planning.')
    for(const [key,hash] of Object.entries(record.predecessors)){const source=this.store.get('tasks',key);assert(source.finalDigest===hash && workspaceDigest(source.cwd)===hash,'Dependency changed after integration preview.')}
    const release=this.workflows.resourceLock(task.cwd)
    try {
      if(record.changes.length){
        const proposal=prepareProposal(this.store,task,task.project,task.cwd,{title:'Integrate reviewed dependencies',reason:input.note,cause:'dependency_integration',evidence:Object.keys(record.predecessors),changes:record.changes},record.changes.map(item=>item.path))
        decideProposal(this.store,proposal,'approve',proposal.digest,input.note)
      }
      task.baseline=workspaceDigest(task.cwd);task.integration={note:input.note,predecessors:record.predecessors,workspaceDigest:task.baseline,head:git(task.cwd,['rev-parse','HEAD']),at:now()}
      record.status='applied';this.store.put('integrations',record);this.workflows.save(task,'dependencies_integrated',{integrationId:record.id});return task
    }finally{release()}
  }
  import(input) {
    const task = this.task(input.taskId)
    assert(['awaiting_changes_approval','awaiting_artifact_approval','running','queued'].includes(task.status) === false && task.plan?.approval, 'Approve the artifact path in a plan first.')
    assert(task.plan.paths.includes(input.path) && input.provenance?.trim() && input.reference?.trim(), 'Artifact needs an approved path, generator/operator provenance and evidence reference.')
    assert(typeof input.source === 'string' && !/(^|\/)(\.env[^/]*|credentials|auth\.json|\.ssh)(\/|$)/i.test(input.source), 'Protected artifact source.')
    assert(statSync(input.source).isFile() && statSync(input.source).size <= 1024 * 1024, 'Artifact must be a bounded text file.')
    const content = readFileSync(input.source, 'utf8')
    assert(!content.includes('\0') && !/-----BEGIN .*PRIVATE KEY-----|sk-[A-Za-z0-9_-]{16,}/.test(content), 'Binary or secret artifact is unsupported.')
    const proposal = textFile(safePath(task.cwd,input.path)) === content ? null : prepareProposal(this.store, task, task.project, task.cwd, { title: 'Import external artifact: ' + input.path, reason: input.provenance, cause: 'external_artifact', evidence: [input.reference, digest(content)], changes: [{ path: input.path, content }] }, task.plan.paths)
    const record = { id: id(), taskId: task.id, path: input.path, sourceDigest: digest(content), currentDigest: digest(content), proposalId: proposal?.id || null, provenance: input.provenance, reference: input.reference, baseline: task.baseline, status: 'pending', at: now() }
    record.digest = digest(record); this.store.put('artifacts', record)
    task.pendingArtifact = record.id; task.status = 'awaiting_artifact_approval'; this.workflows.save(task, 'artifact_proposed', { artifactId: record.id }); return { artifact: record, proposal }
  }
  approve(input) {
    const record = this.store.get('artifacts', input.id), task = this.task(record.taskId)
    assert(record.status === 'pending' && task.pendingArtifact === record.id && input.digest === record.digest && input.note?.trim(), 'Artifact approval changed or is missing.')
    const release = this.workflows.resourceLock(task.cwd)
    try {
      if (record.proposalId) {
        const proposal = this.store.get('proposals', record.proposalId)
        decideProposal(this.store, proposal, 'approve', input.proposalDigest, input.note)
      } else assert(digest(textFile(safePath(task.cwd,record.path))) === record.sourceDigest, 'Existing artifact changed before provenance approval.')
      record.status = 'applied'; record.approval = { note: input.note, at: now(), digest: input.digest }; this.store.put('artifacts', record)
      task.externalArtifacts ||= []; task.externalArtifacts = task.externalArtifacts.filter(item=>item.path!==record.path); task.externalArtifacts.push(record); task.pendingArtifact = null
      task.baseline = workspaceDigest(task.cwd); task.status = 'draft'; task.stageIndex = task.stages.indexOf('documentation-check'); task.stage = 'documentation-check'
      if ((task.plan.externalArtifacts || []).some(item=>!task.externalArtifacts.some(record=>record.path===item.path&&record.status==='applied'))) task.status = 'awaiting_artifacts'
      assert(task.stageIndex >= 0, 'Artifact review requires a documentation gate.')
      this.workflows.save(task, 'artifact_imported', { artifactId: record.id }); return task
    } finally { release() }
  }
  validationFailure(input) {
    const task = this.task(input.taskId)
    assert(input.digest === task.baseline && Array.isArray(input.failures) && input.failures.length && input.failures.length <= 100, 'Provide current CI/operator failure evidence.')
    const reference = validationReference(input.reference)
    const findings = input.failures.map(item => {
      const title = validationText(item.title,1000)
      const recommendation = validationText(item.recommendation)
      assert(title && recommendation && Array.isArray(item.paths) && item.paths.every(path => task.plan.paths.includes(path)), 'Failure correction must be inside the approved scope.')
      return { id: id(), rootCauseKey: digest([item.title,item.paths]), title, recommendation,
        ...(item.paths.length ? {repairPaths:[...new Set(item.paths)]} : {}), evidence: [reference,...item.paths], severity: 'required' }
    })
    externalFailureBatches(task,findings,this.store.get('snapshots',task.snapshotId))
    // External evidence must not replace the independent Quality assessment.
    task.results.push({ stage: 'validation.failure', baseline:task.baseline, at: now(), result: { summary: 'External validation failures', findings, proposals: [], paths: [], questions: [], validationGaps: [] } })
    task.validationEvidence ||= []; task.validationEvidence.push({id:id(), status:'failed', category:'external', reference,
      digest:input.digest, at:now(), actor:'local_operator'})
    task.status = 'awaiting_findings_decision'; this.workflows.save(task, 'validation_failed'); return task
  }
  reverse(input) {
    const previous = this.store.get('proposals', input.id), task = this.task(previous.taskId)
    assert(task.plan?.approval && previous.status === 'applied' && previous.target === 'workspace' && input.note?.trim() && !['awaiting_changes_approval','awaiting_artifact_approval'].includes(task.status), 'Select an applied implementation proposal in a paused task.')
    for (const change of previous.changes) assert(textFile(safePath(task.cwd, change.path)) === change.after, 'Applied file changed; plan a new reconciliation.')
    const proposal = prepareProposal(this.store, task, task.project, task.cwd, { title: 'Reverse: ' + previous.title, reason: input.note, cause: 'operator_reversal', evidence: [previous.id], changes: previous.changes.map(item => ({ path: item.path, content: item.before })) }, task.plan.paths)
    task.stage = 'remediate'; task.status = 'awaiting_changes_approval'; task.proposalIds.push(proposal.id)
    this.workflows.save(task, 'reversal_proposed', { proposalId: proposal.id }); return proposal
  }
  recover(input) {
    const proposal = this.store.get('proposals', input.id), task = this.store.get('tasks', proposal.taskId)
    assert(['recovery_required','applying'].includes(proposal.status) && proposal.target === 'workspace' && !this.workflows.active.has(task.id), 'Select an interrupted implementation proposal.')
    this.projects.assertWorkspace(task.projectId, task.workspaceId)
    const states = proposal.changes.map(item => ({ path: item.path, current: textFile(safePath(proposal.root, item.path)), before: item.before, after: item.after }))
    assert(states.every(item => item.current === item.before || item.current === item.after), 'Recovery found external file changes; manual reconciliation is required.')
    const view = { proposalId: proposal.id, states, baseline: workspaceDigest(task.cwd) }; view.digest = digest(view)
    if (!input.digest) return view
    assert(input.digest === view.digest && input.note?.trim() && ['finish','rollback'].includes(input.action), 'Approve the displayed recovery diff.')
    const changes = states.map(item => ({ path: item.path, content: input.action === 'finish' ? item.after : item.before })).filter(item => item.content !== states.find(state => state.path === item.path).current)
    const release = this.workflows.resourceLock(task.cwd)
    try {
      if (changes.length) {
        const replacement = prepareProposal(this.store, task, task.project, proposal.root, { title: 'Recover interrupted application', reason: input.note, cause: 'recovery', evidence: [proposal.id, view.digest], changes }, task.plan?.paths || proposal.changes.map(item=>item.path))
        decideProposal(this.store, replacement, 'approve', replacement.digest, input.note)
      }
      proposal.status = input.action === 'finish' ? 'applied' : 'rolled_back'; this.store.put('proposals', proposal)
      task.baseline = workspaceDigest(task.cwd); task.stage = 'documentation-check'; task.stageIndex = task.stages.indexOf(task.stage); task.status = 'revision_required'
      task.error = 'Recovery completed. Create a continuation to re-establish scope and review the recovered workspace.'
      if (task.pendingArtifact) { const artifact = this.store.get('artifacts',task.pendingArtifact); artifact.status = input.action === 'finish' ? 'applied' : 'rolled_back'; this.store.put('artifacts',artifact); task.externalArtifacts ||= []; if (input.action === 'finish') task.externalArtifacts.push(artifact) }
      task.pendingArtifact = null
      this.workflows.save(task, 'proposal_recovered', { proposalId: proposal.id, action: input.action, digest: view.digest }); return task
    } finally { release() }
  }
}
