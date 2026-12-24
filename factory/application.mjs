import {jiraAutomation} from './jira-automation.mjs'
import {plannerResearch} from './planner-research.mjs'
import {selfProject} from './self-project.mjs'
import {editSkill} from './skill-editor.mjs'
import {probeFocusedSandbox} from '../src/focused-tests.mjs'
import {verificationPreview,verifyIndependently} from './independent-checks.mjs'
import {createExample,examplePreview} from './example-project.mjs'
import {createHookCache} from './hooks.mjs'
import {StaticPreviews} from './previews.mjs'
import {templateRevision} from './templates.mjs'
import {application} from '../src/application.mjs'
import {secret} from '../src/workspace-context.mjs'
import {importedCard} from '../src/imported-card.mjs'
import {assert,digest,now,id as newId,workspaceDigest} from '../src/files.mjs'
import {preview,executeReview} from './review.mjs'
import {cases} from './fixtures.mjs'
import {reviewCase} from './pilot.mjs'
export function factoryApplication(options){
  const startingPreviews=new Map()
  const app=application({...options,activePreviews:()=>[...startingPreviews.keys(),...previews.list().map(view=>view.workspaceId)]})
  const previews=new StaticPreviews(app.store)
  const collectHooks=createHookCache()
  const jobs=new Map()
  const automation=jiraAutomation(app)
  const planner=plannerResearch(app)
  let registering
  for(const item of app.store.list('factory-reviews')){
    if(item.status==='running')app.store.put('factory-reviews',{...item,status:'interrupted',finishedAt:now()})
  }
  return {...app,pollAutomation:automation.poll,isIdle:()=>!automation.busy()&&!jobs.size&&app.isIdle(),close(){automation.close();previews.close();for(const c of jobs.values())c.abort();app.close()},
    async command(name,input={},requestSignal){
      if(Object.hasOwn(input ?? {},'mobileDecision') &&
        ['task.intake-resolve','task.intake-plan-prepare','verification.run'].includes(name)){
        assert(input.mobileDecision && typeof input.mobileDecision==='object','Invalid mobile authorization.')
        app.verifyMobile(name,input,input.mobileDecision)
        input={...input}
        delete input.mobileDecision
      }
      if(['automation.sites','automation.reconcile','automation.preview','automation.enable','automation.disable','automation.status','automation.tick'].includes(name))return automation.command(name,input)
      if(['planner.research-preview','planner.research','planner.resolve-preview','planner.resolve'].includes(name))return planner.command(name,input)
      if(name==='factory.upgrade-status')return {idle:!automation.busy() && !jobs.size && app.isIdle() &&
        !app.store.list('jira-policies').some(row=>row.enabled)}
      if(name==='factory.jira-accounts')return app.store.list('connectors')
        .filter(c=>c.kind==='jira' && c.endpoint==='https://mcp.atlassian.com/v2/mcp' && !c.tokenEnv)
        .map(c=>({id:c.id,name:c.name,site:c.jiraSite?.url}))
      if(name==='factory.self-status')return selfProject(app)
      if(name==='factory.self-register'){
        registering??=selfProject(app,true).finally(()=>{registering=null})
        return registering
      }
      if(name==='task.intake-resolve'){
        const task=app.store.get('tasks',input.id)
        assert(task.projectId===input.projectId && task.profile==='feature' && task.stage==='intake' &&
          !task.autoConduct && !task.delegateProposals && !task.delegateLintFixes &&
          !app.workflows.instructionStatus(task).changed && digest(task)===input.operatorDigest &&
          input.confirm===true && typeof input.note==='string' && input.note.trim() &&
          task.questionCheckpoints?.some(q=>q.id===input.questionId && q.stage==='intake' &&
            q.baseline===task.baseline && task.questions.includes(q.text)),'Confirm the current discovery decision.')
        const updated=await app.command('question.resolve',{taskId:task.id,questionId:input.questionId,
          kind:'operator_decision',note:input.note,continue:false})
        return {id:task.id,status:updated.status,stage:updated.stage}
      }
      if(name==='task.intake-plan-preview' || name==='task.intake-plan-prepare'){
        const task=app.store.get('tasks',input.id)
        const last=task.results.at(-1)
        assert(task.projectId===input.projectId && task.profile==='feature' && task.target==='workspace' &&
          task.status==='draft' && task.stage==='intake' && task.stageIndex===0 && task.stages[1]==='plan' &&
          !task.plan && !task.proposalIds.length && !task.autoConduct && !task.delegateProposals && !task.delegateLintFixes &&
          !['closed','archived'].includes(task.organization?.state) && !task.currentResearch && !app.workflows.active.has(task.id),
          'Select a paused feature after resolving discovery questions.')
        app.workflows.assertRuntime(task)
        assert(last?.stage==='intake' && last.baseline===task.baseline && last.result.questions.length &&
          !task.questions.length && last.result.questions.every(text=>task.questionCheckpoints?.some(q=>
            q.text===text && q.stage==='intake' && q.baseline===task.baseline && q.status==='resolved' &&
            q.resolution?.baseline===task.baseline && task.answers.some(a=>a.questions.includes(text) && a.text===q.resolution.note))),
          'Resolve every discovery question before planning.')
        assert(app.projects.assertWorkspace(task.projectId,task.workspaceId).path===task.cwd &&
          !app.workflows.instructionStatus(task).changed && workspaceDigest(task.cwd)===task.baseline &&
          app.store.journal(task.id,true).integrity?.intact===true,'Discovery evidence changed.')
        const packet={id:task.id,projectId:task.projectId,baseline:task.baseline,questions:last.result.questions,
          answers:task.answers,stage:'plan',digest:digest(task)}
        if(name==='task.intake-plan-preview')return packet
        assert(input.confirm===true && input.digest===packet.digest,'Confirm the exact discovery decisions.')
        app.workflows.next(task)
        assert(task.stage==='plan','Unexpected next stage.')
        task.status='draft'
        app.workflows.save(task,'intake_resolved',{digest:packet.digest})
        return {id:task.id,status:task.status,stage:task.stage}
      }
      // A private instance can receive one operator-supplied issue without
      // inheriting the connector, OAuth session, comments or raw tool response.
      if(name==='source.card-snapshot'){
        const {projectId,url,key,title,body,fetchedAt,sourceId}=input
        app.store.get('projects',projectId)
        assert(Object.keys(input).every(field=>['projectId','url','key','title','body','fetchedAt','sourceId'].includes(field)),
          'Unexpected card snapshot fields.')
        assert([url,key,title,body,fetchedAt,sourceId].every(value=>typeof value==='string' && value.trim()) &&
          /^[a-zA-Z0-9_-]{1,128}$/.test(sourceId) && Number.isFinite(Date.parse(fetchedAt)) &&
          title.length<=500 && body.length<=100000 && !secret.test(title+'\n'+body),'Invalid card snapshot.')
        const match=/^https:\/\/[a-z0-9-]+\.atlassian\.net\/browse\/([A-Z][A-Z0-9]*-[0-9]+)$/.exec(url)
        assert(match && match[1]===key,'Card URL and key must match.')
        const item={provider:'operator-snapshot',url,key,title,body,fetchedAt}
        const receipt={sourceId,digest:digest(item),verifiedByConnector:false}
        return app.store.put('source-imports',{id:newId(),projectId,links:[url],errors:[],followRelated:false,
          fetchedAt,items:[{...item,card:importedCard(item),receipt}]})
      }
      if(name==='skill.edit-list')return editSkill(app,'list',input)
      if(name==='skill.edit-read')return editSkill(app,'read',input)
      if(name==='skill.edit-preview')return editSkill(app,'preview',input)
      if(name==='skill.edit-apply')return editSkill(app,'apply',input)
      if(name==='verification.status'){
        const available=await probeFocusedSandbox({cwd:import.meta.dirname},[])
        return {available,reason:available ? null : 'sandbox_unavailable'}
      }
      if(name==='verification.preview')return verificationPreview(app,input)
      if(name==='verification.run'){
        const key='verification:'+input.id
        assert(!jobs.has(key),'Verification already active.')
        const controller=new AbortController()
        jobs.set(key,controller)
        try{return await verifyIndependently(app,input,controller.signal)}finally{jobs.delete(key)}
      }
      if(name==='verification.report'){
        const task=app.store.get('tasks',input.id)
        assert(task.projectId===input.projectId,'Select the matching project.')
        return app.store.forTasks('independent-reports',new Set([task.id])).sort((a,b)=>b.at.localeCompare(a.at))[0] || null
      }
      if(name==='project.example-preview')return examplePreview()
      if(name==='project.example-create')return createExample(app,input)
      if(name==='factory.preview-start'){
        const key=input.workspaceId
        const workspace=app.store.get('workspaces',key)
        if(workspace.kind==='project-worktree')app.projects.assertWorkspace(workspace.projectId,key)
        startingPreviews.set(key,(startingPreviews.get(key)||0)+1)
        try{return await previews.start(input)}finally{
          const count=startingPreviews.get(key)-1
          if(count)startingPreviews.set(key,count)
          else startingPreviews.delete(key)
        }
      }
      if(name==='factory.preview-list')return previews.list()
      if(name==='factory.preview-stop')return previews.stop(input.id)
      if(name==='factory.templates')return app.store.list('factory-templates').map(t=>templateRevision(t))
      if(name==='factory.template-preview')return templateRevision(input)
      if(name==='factory.template'){
        const revision=templateRevision(input)
        if(input.expectedRevision!==undefined)assert(input.expectedRevision===revision.id,'Flow changed. Confirm the new revision.')
        app.store.put('factory-templates',{...revision.value,id:revision.id});return revision
      }
      if(name==='task.create' && input.factoryTemplateId){
        const revision=templateRevision(app.store.get('factory-templates',input.factoryTemplateId))
        assert(revision.id===input.factoryTemplateId&&revision.value.profile===input.profile,'O modelo ou perfil mudou.')
        return app.command(name,{...input,provider:input.provider ?? revision.value.provider,stageProviders:{...revision.value.stageProviders,...input.stageProviders},stages:revision.value.stages,goal:input.goal+'\n\nFactory template revision: '+revision.id})
      }
      if(name==='factory.overview'){
        const reviews=app.store.list('factory-reviews').map(({id,status,packet,createdAt})=>({id,status,projectId:packet.projectId,createdAt,stages:packet.stages}))
        return {cases:cases.map(({id})=>id),pilot:app.store.list('factory-pilot').sort((a,b)=>b.startedAt.localeCompare(a.startedAt)).slice(0,36),reviews:reviews.sort((a,b)=>b.createdAt.localeCompare(a.createdAt))}
      }
      if(name==='factory.pilot'){
        assert(['codex','gemini','claude'].includes(input.provider)&&cases.some(c=>c.id===input.case),'Caso ou executor inválido.')
        const key='pilot:'+input.provider+':'+input.case
        assert(!jobs.has(key),'Este caso já está em execução.')
        const controller=new AbortController();jobs.set(key,controller)
        try{return await reviewCase(input.provider,input.case,options.root,controller.signal)}finally{jobs.delete(key)}
      }
      if(name==='factory.preview')return preview(app.store,input,collectHooks)
      if(name==='factory.inspect'){const run=app.store.get('factory-reviews',input.id);return {...run,reportDigest:digest(run.results)}}
      if(name==='factory.start'){
        const run=app.store.get('factory-reviews',input.id)
        assert(run.status==='preview'&&input.authorize===true&&input.digest===run.digest&&digest(run.packet)===run.digest,'Confirme os destinatários e o digest apresentado.')
        const controller=new AbortController()
        run.status='running';app.store.put('factory-reviews',run);jobs.set(run.id,controller)
        void executeReview(app.store,run,controller.signal).finally(()=>jobs.delete(run.id))
        return {id:run.id,status:'running'}
      }
      if(name==='factory.cancel'){const controller=typeof input.id==='string'&&!input.id.startsWith('verification:')&&jobs.get(input.id);assert(controller,'Execução indisponível.');controller.abort();return {id:input.id}}
      if(name==='factory.acknowledge'){
        const run=app.store.get('factory-reviews',input.id)
        assert(run.status==='awaiting_human_review'&&input.digest===digest(run.results),'O relatório mudou.')
        run.status='completed';run.decision={digest:input.digest,at:now()};return app.store.put('factory-reviews',run)
      }
      return app.command(name,input,undefined,requestSignal)
    }}
}
