import {assert,id} from '../src/files.mjs'
import {Closed} from './local-dialog.mjs'

export async function reviewBatch({command,approve},{projectId,urls,goal,provider,maxCallsPerProvider,maxAttempts,tokens}) {
  const sources=urls.map(raw=>{
    assert(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*\/?$/.test(raw),'Invalid PR URL.')
    return raw.replace(/\/$/,'')
  })
  assert(new Set(sources.map(value=>value.toLowerCase())).size===sources.length,'Duplicate PR.')
  const overrides=Object.fromEntries(Object.entries({maxCallsPerProvider,maxAttempts,tokens}).filter(([,value])=>value!==undefined))
  const {limits,origins,digest:limitDigest}=await command('task.limits-preview',{projectId,profile:'code-review',overrides})
  const limitSelection={overrides,digest:limitDigest}
  const batchId=id()
  const rows=sources.map(url=>({url,status:'not_attempted'}))
  const prepared=[]
  const result=()=>({batchId,rows})
  try {
    await approve('Ler os PRs e preparar referências Git sem abrir cards','Read PRs and prepare Git refs without opening linked cards',{projectId,sources,goal})
    for(const row of rows){
      row.status='import_failed'
      const source=await command('source.import',{projectId,links:[row.url],followRelated:false})
      if(source.errors.length || !source.items.length){
        row.reason=source.errors[0]?.reason || 'import_failed'
        row.nextAction='configure_connection'
        return result()
      }
      row.status='snapshot_failed'
      const snapshot=await command('git.prepare-imported-pr',{projectId,sourceImportId:source.id,url:row.url})
      const {baseSha,headSha,baseBranch,headBranch,digest}=snapshot
      const existing=await command('factory.match-pr',{projectId,url:row.url,headSha,profile:'code-review'})
      if(existing){Object.assign(row,existing,{status:'existing_activity'});continue}
      row.status='prepared'
      prepared.push({row,sourceImportId:source.id,gitSnapshotId:snapshot.id,gitSnapshotDigest:digest,baseSha,headSha,baseBranch,headBranch})
    }
    if(!prepared.length)return result()
    await approve('Criar rascunhos em cópias isoladas','Create isolated review drafts',{goal,provider,limits,origins,prepared})
    const starts=[]
    for(const item of prepared){
      const {row,gitSnapshotId,gitSnapshotDigest,sourceImportId,headSha}=item
      const existing=await command('factory.match-pr',{projectId,url:row.url,headSha,profile:'code-review'})
      if(existing){Object.assign(row,existing,{status:'existing_activity'});continue}
      row.status='check_activities'
      const draft=await command('task.create',{projectId,profile:'code-review',goal,provider,limits,limitSelection,sourceImportId,
        gitSnapshotId,gitSnapshotDigest,uniquePull:true,isolatedPullReview:true,batchId,title:'PR #'+row.url.split('/').at(-1)})
      row.id=draft.id
      row.status='draft_created'
      const preview=await command('task.start-preview',{id:row.id,projectId,reviewDelegation:true})
      if(preview.blocked.length){row.status='start_blocked';row.reason=preview.blocked[0].reason;continue}
      starts.push({row,preview,...(preview.projection?.warning && {warning:'Projected usage may exceed the activity limits.'})})
    }
    if(!starts.length)return result()
    await approve('Iniciar e enviar o contexto dos itens exibidos aos provedores','Start and send the displayed contexts to the selected providers',starts)
    for(const {row,preview} of starts){
      row.status='check_activities'
      try {
        await command('task.start',{id:row.id,projectId,reviewDelegation:true,startDigest:preview.startDigest})
        row.status='started'
      } catch(error) {
        if(!/selection changed/i.test(error.message))throw error
        row.status='stale_preview'
      }
    }
    return result()
  }catch(error){
    return {...result(),status:error instanceof Closed?'cancelled':'check_activities'}
  }
}
