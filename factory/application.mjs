import {createHookCache} from './hooks.mjs'
import {StaticPreviews} from './previews.mjs'
import {templateRevision} from './templates.mjs'
import {application} from '../src/application.mjs'
import {assert,digest,now} from '../src/files.mjs'
import {preview,executeReview} from './review.mjs'
import {cases} from './fixtures.mjs'
import {reviewCase} from './pilot.mjs'
export function factoryApplication(options){
  const startingPreviews=new Map()
  const app=application({...options,activePreviews:()=>[...startingPreviews.keys(),...previews.list().map(view=>view.workspaceId)]})
  const previews=new StaticPreviews(app.store)
  const collectHooks=createHookCache()
  const jobs=new Map()
  for(const item of app.store.list('factory-reviews')){
    if(item.status==='running')app.store.put('factory-reviews',{...item,status:'interrupted',finishedAt:now()})
  }
  return {...app,isIdle:()=>!jobs.size&&app.isIdle(),close(){previews.close();for(const c of jobs.values())c.abort();app.close()},
    async command(name,input={}){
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
      if(name==='factory.template'){
        const revision=templateRevision(input)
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
      if(name==='factory.cancel'){const controller=jobs.get(input.id);assert(controller,'Execução indisponível.');controller.abort();return {id:input.id}}
      if(name==='factory.acknowledge'){
        const run=app.store.get('factory-reviews',input.id)
        assert(run.status==='awaiting_human_review'&&input.digest===digest(run.results),'O relatório mudou.')
        run.status='completed';run.decision={digest:input.digest,at:now()};return app.store.put('factory-reviews',run)
      }
      return app.command(name,input)
    }}
}
