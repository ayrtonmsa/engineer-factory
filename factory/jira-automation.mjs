import {existsSync} from 'node:fs'
import {assert,digest,git,id,now,workspaceDigest} from '../src/files.mjs'
import {snapshot} from '../src/projects.mjs'
import {proposalDigest} from '../src/proposals.mjs'
import {hookEvidence} from '../src/git-hooks.mjs'
import {verificationPreview,verifyIndependently,verifyCommitTree} from './independent-checks.mjs'

const policies='jira-policies', executions='jira-executions'
const eligiblePath=path=>typeof path==='string' && /^[a-zA-Z0-9_@-][a-zA-Z0-9_@./-]*$/.test(path) &&
  !path.split('/').some(part=>!part||part.startsWith('.')||['node_modules','credentials','auth.json'].includes(part))
const fields=['assignee','status','updated','summary','description']
function issueData(result){
  if(result?.structuredContent)return result.structuredContent
  return JSON.parse(result?.content?.find(item=>item.type==='text')?.text||'null')
}
function eligible(rule,issue){
  return new RegExp('^'+rule.key+'-[1-9][0-9]*$').test(issue?.key) &&
    issue.fields?.assignee?.accountId===rule.assignee && issue.fields.status?.statusCategory?.key==='new' &&
    typeof issue.fields.updated==='string' && !!issue.fields.updated
}
function allowed(rule,path){
  return eligiblePath(path) && rule.paths.some(value=>value.endsWith('/')?path.startsWith(value):path===value)
}
function policyPacket(app,input,publisher){
  const {projectId,connectorId,key,assignee,mode,provider,paths,repository=null,url=null,maxIssues=1}=input
  const {store}=app
  const project=store.get('projects',projectId), connector=store.get('connectors',connectorId)
  const site=connector.jiraSite?.url
  assert(connector.kind==='jira' && connector.jiraSite?.id && /^https:\/\/[a-z0-9-]+\.atlassian\.net$/.test(site) &&
    connector.taskTool==='getJiraIssue' && connector.readTools.includes('getJiraIssue'),'Select a connected Jira Cloud site.')
  assert(typeof key==='string' && /^[A-Z][A-Z0-9]{1,19}$/.test(key) && typeof assignee==='string' && /^[a-zA-Z0-9:_-]{1,128}$/.test(assignee),'Check Jira project key and account ID.')
  assert(['human_review','draft_pr'].includes(mode) && ['codex','claude','gemini'].includes(provider),'Choose an endpoint and a subscription provider.')
  assert(Array.isArray(paths) && paths.length>0 && paths.length<=50 && paths.every(path=>typeof path==='string' && eligiblePath(path.replace(/\/$/,''))),'Use specific files or directory prefixes ending in /.')
  assert(Number.isInteger(maxIssues) && maxIssues>=1 && maxIssues<=10,'Choose 1 to 10 issues.')
  if(url!==null)assert(typeof url==='string' && url.startsWith(site+'/browse/') && new RegExp('^'+key+'-[1-9][0-9]*$').test(url.slice(site.length+8)) && maxIssues===1,'Select one exact issue URL.')
  else assert(connector.readTools.includes('searchJiraIssuesUsingJql'),'Enable Jira JQL search on this connection.')
  const branch=project.baseBranch||'develop'
  const sha=git(project.repository,['rev-parse','--verify','refs/heads/'+branch+'^{commit}'])
  const destination=mode==='draft_pr'
  let origin
  if(destination){
    assert(typeof repository==='string' && /^[\w-]+\/[\w.-]+$/.test(repository) && !repository.includes('..'),'Select owner/repository.')
    origin=git(project.repository,['remote','get-url','--push','--all','origin'])
    assert(['https://github.com/'+repository,'git@github.com:'+repository].some(value=>origin===value||origin===value+'.git'),'GitHub destination must match origin.')
    assert(project.testRecipes?.isolated,'Configure an offline test recipe for draft PR delivery.')
    assert(!project.testRecipes.integration,'Use human review for projects requiring networked integration checks.')
  }else assert(repository===null,'Human review does not publish.')
  const rule={projectId,connectorId,key,assignee,mode,provider,paths,repository,url,maxIssues}
  const packet={rule,site,branch,sha,projectDigest:digest(project),connectorDigest:digest(connector),
    instructions:snapshot(project).digest,runtime:app.workflows.runtime.digest,
    ...(destination && {publisher,remote:'https://github.com/'+repository+'.git',
      origin,hooks:[hookEvidence(project.repository),hookEvidence(project.repository,'push')]}),
    durationHours:24,limits:{maxAttempts:12,maxCallsPerProvider:12,minutes:30,tokens:1000000,tokenBasis:'uncached_output',autoRepair:false,tokenPolicy:'pause_before_call'},
    destination:destination?'feature/<issue>-<run> to draft PR only':'human review only'}
  return {...packet,digest:digest(packet)}
}

export function jiraAutomation(app){
  const {store}=app
  const locks=new Set()
  let closing=false
  const list=()=>store.list(policies)
  function check(policy){
    const saved=store.get(policies,policy.id)
    assert(!closing && saved.enabled && saved.digest===policy.digest && Date.now()<Date.parse(saved.expiresAt),'Automation disabled or expired.')
    const packet=policyPacket(app,policy.rule,policy.publisher)
    assert(packet.digest===policy.digest && Object.keys(packet).every(key=>digest(policy[key])===digest(packet[key])),
      'Policy inputs changed. Review a fresh policy.')
  }
  async function confirmPublisher(policy){
    if(policy.rule.mode!=='draft_pr')return
    const current=await app.publisher(policy.rule.repository)
    check(policy)
    assert(current?.userId && current.repositoryId && digest(current)===digest(policy.publisher),'GitHub publisher or repository changed.')
  }
  async function find(policy){
    const r=policy.rule
    if(r.url)return [r.url]
    const jql='project = "'+r.key+'" AND statusCategory = "To Do" AND assignee = "'+r.assignee+'" ORDER BY created ASC'
    const result=await app.connectors.read(r.connectorId,{tool:'searchJiraIssuesUsingJql',
      arguments:{cloudId:store.get('connectors',r.connectorId).jiraSite.id,jql,fields,maxResults:50}})
    const data=issueData(result.result)
    assert(Array.isArray(data?.issues),'Jira search unavailable.')
    return data.issues.filter(row=>eligible(r,row)).map(row=>policy.site+'/browse/'+row.key)
  }
  function validateIssue(policy,item,url){
    const data=issueData(item?.result)
    const issue=data?.issue||data?.data||data
    assert(item?.url===url && eligible(policy.rule,issue) && url===policy.site+'/browse/'+issue.key,'Issue scope, status or assignee changed.')
    return issue.fields.updated
  }
  async function fresh(policy,run){
    check(policy)
    const item=await app.connectors.resolve(policy.rule.connectorId,run.url)
    assert(validateIssue(policy,item,run.url)===run.updated,'Jira issue changed.')
    check(policy)
  }
  async function start(policy,url,runId){
    const {projectId,provider,connectorId}=policy.rule
    check(policy)
    await confirmPublisher(policy)
    const source=await app.command('source.import',{projectId,links:[{url,connectorId}],followRelated:false})
    assert(!source.errors.length && source.items.length===1,'Jira import incomplete.')
    const item=source.items[0]
    const updated=validateIssue(policy,item,url)
    const key=item.card.key
    assert(url===policy.site+'/browse/'+key,'Imported key does not match the selected link.')
    const branch='feature/'+key+'-'+runId.slice(0,10)
    const input={projectId,provider,profile:'feature',sourceImportId:source.id,cardUrl:url,
      goal:'Implement '+key+' within these authorized paths only: '+policy.rule.paths.join(', '),
      baseOrigin:'local',revision:policy.branch,workspaceBranch:branch,autoConduct:false,splitPolicy:false,
      lintBeforeReview:true,limits:policy.limits}
    const base=await app.command('task.base-preview',input)
    assert(!base.conflicts.length && base.headSha===policy.sha,'Unexpected starting branch.')
    check(policy)
    assert(!existsSync(store.path(executions,runId)),'Already reserved.')
    const run={id:runId,policyId:policy.id,policyDigest:policy.digest,url,updated,key,branch,state:'starting',at:now()}
    store.put(executions,run)
    const task=await app.command('task.create',{...input,baseChoiceDigest:base.digest})
    run.taskId=task.id
    store.put(executions,run)
    await app.command('task.validation-check',{id:task.id})
    const preview=await app.command('task.start-preview',{projectId,id:task.id})
    assert(!preview.blocked.length && preview.selection.stages.every(s=>s.provider===provider) &&
      preview.selection.revision===policy.sha,'Check provider, revision and subscription availability.')
    check(policy)
    run.routing=digest([task.project.providerPolicy,task.project.activityModel,task.limits,task.goal,task.source])
    run.state='active'
    store.put(executions,run)
    await app.command('task.start',{projectId,id:task.id,startDigest:preview.startDigest})
    return run
  }
  async function advance(policy,run){
    const task=store.get('tasks',run.taskId)
    if(['running','queued'].includes(task.status)||app.workflows.active.has(task.id))return run
    assert(app.store.journal(task.id,true).integrity?.intact===true && run.policyDigest===policy.digest &&
      !task.organization?.deliveryId && !['closed','archived'].includes(task.organization?.state),'Activity history or ownership changed.')
    const {rule}=policy
    const note='Delegated by Jira policy '+policy.digest
    assert(run.routing===digest([task.project.providerPolicy,task.project.activityModel,task.limits,task.goal,task.source]),
      'Activity routing, limits or input changed.')
    assert(task.projectId===rule.projectId && task.source?.items?.length===1 && task.source.items[0].url===run.url && task.card?.key===run.key && task.baseSha===policy.sha &&
      task.branch===run.branch && !task.autoConduct && !task.delegateProposals && task.lintBeforeReview &&
      !task.questions?.length && !task.error && !task.automaticHold && !app.workflows.instructionStatus(task).changed,
      'Activity requires operator review.')
    const {approval,digest:planDigest,...plan}=task.plan||{}
    assert(planDigest && digest(plan)===planDigest && plan.paths.length && plan.paths.every(path=>allowed(rule,path)) &&
      !plan.externalArtifacts?.length && !task.externalArtifacts?.length,'Plan outside the authorized scope.')
    await fresh(policy,run)
    assert(digest(store.get('tasks',task.id))===digest(task) && workspaceDigest(task.cwd)===task.baseline,'Activity changed.')
    if(task.status==='awaiting_plan_approval'){
      assert(!approval && !run.planDigest && !task.proposalIds.length,'Plan already decided.')
      run.planDigest=planDigest
      store.put(executions,run)
      await app.command('task.approve-plan',{id:task.id,digest:planDigest,note},policy.digest)
      return run
    }
    assert(run.planDigest===planDigest && approval?.digest===planDigest && approval.policyDigest===policy.digest,'Different plan approval.')
    const proposals=task.proposalIds.map(key=>store.get('proposals',key))
    assert(proposals.every(p=>p.taskId===task.id && p.root===task.cwd && p.target==='workspace' &&
      ['pending','applied'].includes(p.status) && p.digest===proposalDigest(p) &&
      p.changes.every(c=>c.after!==null && plan.paths.includes(c.path) && allowed(rule,c.path))),'Proposal outside policy or deletion requested.')
    if(task.status==='awaiting_findings_decision'){
      const findings=task.results.at(-1)?.result?.findings||[]
      assert(findings.length && findings.every(finding=>finding.severity==='required' &&
        finding.disposition==='must_fix_in_scope' && finding.repairPaths?.length &&
        finding.repairPaths.every(path=>plan.paths.includes(path) && allowed(rule,path))),
        'Review findings require a human decision.')
      await app.command('task.findings',{id:task.id,decision:'remediate',note})
      return run
    }
    if(task.status==='awaiting_changes_approval'){
      const pending=proposals.filter(p=>p.status==='pending')
      assert(pending.length,'No pending proposal.')
      for(const proposal of pending){
        check(policy)
        await app.command('proposal.decide',{id:proposal.id,decision:'approve',digest:proposal.digest,note},policy.digest)
      }
      return run
    }
    assert(task.status==='ready_for_manual_review' && task.finalDigest===task.baseline,'Resolve the current activity checkpoint manually.')
    if(rule.mode==='human_review')return store.put(executions,{...run,state:'human_review'})
    return deliver(policy,run,task,note)
  }
  async function deliver(policy,run,task,note){
    const {projectId,repository}=policy.rule
    const input={id:task.id,projectId}
    for(const stage of ['quality','review']){
      const row=task.results.findLast(result=>result.stage===stage)
      assert(row?.baseline===task.baseline && row.result && !row.result.validationGaps?.length &&
        !row.result.findings?.some(f=>f.severity==='required'),'Incomplete review or unresolved finding.')
    }
    const preview=verificationPreview(app,input)
    assert(preview.checks.some(check=>check.mode==='isolated'),'Independent tests required.')
    const report=await verifyIndependently(app,{...input,digest:preview.digest,confirm:true},AbortSignal.timeout(1800000))
    assert(report.results.length && report.results.every(result=>result.status==='passed'),'Independent checks failed or did not run.')
    await fresh(policy,run)
    assert(verificationPreview(app,input).digest===preview.digest && git(task.cwd,['rev-parse','HEAD'])===policy.sha,'Verification changed.')
    const paths=[...new Set([...git(task.cwd,['diff','--name-only','--no-renames','-z','HEAD']).split('\0'),
      ...git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0')].filter(Boolean))]
    assert(paths.length && paths.every(path=>task.plan.paths.includes(path)&&allowed(policy.rule,path)) &&
      !git(task.cwd,['diff','--diff-filter=D','--name-only','HEAD']),'Unexpected delivery paths.')
    const title=run.key+' implementation'
    const plan=await app.command('git.plan',{taskId:task.id,groups:[{message:title,paths}]})
    check(policy)
    // Any interruption after this point needs manual reconciliation. Never repeat a push.
    run.state='delivering'
    run.reportId=report.id
    run.deliveryId=plan.id
    store.put(executions,run)
    const commit=await app.command('git.commit',{id:plan.id,digest:plan.digest,note,hooksAuthorized:true})
    assert(commit.status==='completed','Local commit blocked.')
    const remote=policy.remote
    const head=commit.completed.at(-1).sha
    verifyCommitTree(task.cwd,head,report.preview)
    const verified={remote,branch:run.branch,origin:policy.origin,reportId:report.id,reportDigest:digest(report),publisher:policy.publisher,base:policy.branch,baseSha:policy.sha}
    const publication=await app.command('git.publish-plan',{deliveryId:commit.id,branch:run.branch,remote,verified})
    assert(publication.head===commit.completed.at(-1).sha && publication.branch===run.branch && publication.remote===remote && digest(publication.verified)===digest(verified),'Publication destination changed.')
    run.publicationId=publication.id
    store.put(executions,run)
    await fresh(policy,run)
    await confirmPublisher(policy)
    verifyCommitTree(task.cwd,publication.head,report.preview)
    const published=await app.command('git.publish',{id:publication.id,digest:publication.digest,note})
    assert(published.status==='published','Publication incomplete.')
    const pr=await app.command('pr.plan',{publicationId:publication.id,baseBranch:policy.branch,title,
      body:'Implements '+run.url+'\n\nIndependent checks passed: '+report.results.map(r=>r.mode).join(', ')+'.'})
    assert(pr.repository===repository && pr.headSha===publication.head && pr.headBranch===run.branch && pr.base===policy.branch,'PR target changed.')
    run.pullRequestId=pr.id
    store.put(executions,run)
    check(policy)
    await fresh(policy,run)
    await confirmPublisher(policy)
    const result=await app.command('pr.publish',{id:pr.id,digest:pr.digest,note})
    assert(result.status==='published' && result.id===pr.id && result.digest===pr.digest &&
      result.isDraft===true && result.verifiedAt && result.url,'Draft PR verification incomplete.')
    return store.put(executions,{...run,state:'draft_pr',pullRequest:result.url,verifiedAt:result.verifiedAt})
  }
  async function tick(key){
    if(locks.has(key)||closing)return {state:'busy'}
    locks.add(key)
    try{
      const policy=store.get(policies,key)
      if(!policy.enabled)return policy
      const runs=store.list(executions).filter(run=>run.policyId===key)
      const pending=runs.find(run=>run.state==='active')
      if(!pending && Date.now()<Date.parse(policy.nextPoll) && runs.every(r=>['human_review','draft_pr'].includes(r.state)))return {state:'waiting'}
      check(policy)
      if(pending){
        const result=await advance(policy,pending)
        if(['human_review','draft_pr'].includes(result.state) && runs.length>=policy.rule.maxIssues)
          store.put(policies,{...policy,enabled:false,reason:'completed'})
        return result
      }
      assert(runs.every(run=>['human_review','draft_pr'].includes(run.state)),'Inspect interrupted automation before continuing.')
      if(runs.length>=policy.rule.maxIssues){
        return store.put(policies,{...policy,enabled:false,reason:'completed'})
      }
      store.put(policies,{...policy,nextPoll:new Date(Date.now()+300000).toISOString()})
      for(const url of await find(policy)){
        const runId=digest([policy.rule.projectId,url])
        if(!existsSync(store.path(executions,runId)))return await start(policy,url,runId)
      }
      if(policy.rule.url)return store.put(policies,{...policy,enabled:false,reason:'already_reserved'})
      return {state:'waiting'}
    }catch(error){
      if(existsSync(store.path(policies,key))){
        const policy=store.get(policies,key)
        if(policy.enabled)store.put(policies,{...policy,enabled:false,reason:'manual_review_required',stoppedAt:now()})
      }
      throw error
    }finally{locks.delete(key)}
  }
  return {
    busy:()=>locks.size>0,
    close(){closing=true},
    async poll(){
      for(const policy of list())if(policy.enabled)await tick(policy.id).catch(()=>{})
    },
    async command(name,input){
      if(name==='automation.sites'){
        return store.list('connectors').filter(c=>c.kind==='jira' && c.jiraSite && c.taskTool==='getJiraIssue')
          .map(c=>({id:c.id,site:c.jiraSite.url,search:c.readTools.includes('searchJiraIssuesUsingJql')}))
      }
      if(name==='automation.reconcile'){
        const run=store.get(executions,input.id),policy=store.get(policies,run.policyId)
        assert(policy.rule.projectId===input.projectId && !policy.enabled && !locks.has(policy.id) &&
          run.state==='delivering' && run.pullRequestId,'Select an interrupted draft.')
        const pr=store.get('pull-requests',run.pullRequestId)
        assert(pr.taskId===run.taskId && pr.publicationId===run.publicationId && pr.repository===policy.rule.repository &&
          pr.headBranch===run.branch && pr.base===policy.branch,'Draft destination changed.')
        const result=pr.status==='published' && pr.isDraft && pr.verifiedAt?pr:await app.command('pr.reconcile',{id:pr.id})
        return store.put(executions,{...run,state:'draft_pr',pullRequest:result.url,verifiedAt:result.verifiedAt})
      }
      if(name==='automation.status'){
        const rows=list().filter(p=>p.rule.projectId===input.projectId)
        return rows.map(policy=>({...policy,runs:store.list(executions).filter(run=>run.policyId===policy.id)}))
      }
      if(name==='automation.disable'){
        const policy=store.get(policies,input.id)
        assert(policy.rule.projectId===input.projectId && policy.digest===input.digest,'Select the current Jira policy.')
        return store.put(policies,{...policy,enabled:false,reason:'disabled'})
      }
      if(name==='automation.preview'||name==='automation.enable'){
        const initial=policyPacket(app,input)
        const packet=initial.rule.mode==='draft_pr'?policyPacket(app,input,await app.publisher(initial.rule.repository)):initial
        if(packet.rule.mode==='draft_pr')assert(packet.publisher?.userId && packet.publisher.repositoryId,'Check the GitHub publisher.')
        if(name==='automation.preview')return packet
        assert(input.confirm===true && input.digest===packet.digest && !list().some(row=>(row.enabled||locks.has(row.id)) && row.rule.projectId===input.projectId),'Confirm the current policy and disable previous automation.')
        return store.put(policies,{...packet,id:id(),enabled:true,createdAt:now(),expiresAt:new Date(Date.now()+86400000).toISOString()})
      }
      if(name==='automation.tick')return tick(input.id)
      throw Error('Unsupported automation command.')
    },
  }
}
