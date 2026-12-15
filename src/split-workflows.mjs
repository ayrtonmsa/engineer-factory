import {aggregateEvidence} from '../factory/independent-checks.mjs'
import { lstatSync, existsSync, readFileSync } from 'node:fs'
import { assert, digest, git, workspaceDigest, safePath, textFile, now } from './files.mjs'
import { validateFeatureAnalysis } from './feature-analysis.mjs'
import { assertProposalPath, prepareProposal, decideProposal } from './proposals.mjs'

const changed=(root,base)=>[...new Set((git(root,['diff','--no-renames','--name-only','-z',base,'--'])+'\0'+git(root,['ls-files','--others','--exclude-standard','-z'])).split('\0').filter(Boolean))].sort()
const none=()=>({status:'not_applicable',reason:'Reviewed inherited integration; reassessed by reviewers',paths:[],targets:[],evidence:['Approved split']})
const read=(root,path)=>{const file=safePath(root,path);if(!existsSync(file))return null;assert(lstatSync(file).isFile()&&!lstatSync(file).isSymbolicLink(),'Extraction requires regular files.');const bytes=readFileSync(file);assert(!bytes.includes(0),'Binary extraction needs a supported explicit procedure.');const value=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);return value}
// git() trims output; use blob contents when comparing full file bytes.
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
const blob=(root,sha,path)=>{try{const bytes=execFileSync('git',['-C',root,'show',sha+':'+path],{maxBuffer:20*1024*1024,stdio:['ignore','pipe','pipe']});assert(!bytes.includes(0),'Binary extraction is unsupported.');return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)}catch(error){try{git(root,['cat-file','-e',sha+':'+path])}catch{return null}throw error}}

export class SplitWorkflows{
  constructor(store,workflows,projects){Object.assign(this,{store,workflows,projects})}
  task(key){const task=this.store.get('tasks',key);assert(!this.workflows.active.has(key)&&!this.workflows.reserved.has(task.cwd),'Wait for the active workspace operation.');assert(!['closed','archived'].includes(task.organization?.state),'Reopen the activity first.');return task}
  sourceBase(task,kind){
    if(kind==='feature-decompose')return git(task.cwd,['rev-parse','HEAD'])
    if(task.plan)return task.reviewProvenance?.mergeBase||task.baseSha
    const project=this.store.get('projects',task.projectId)
    let target
    for(const ref of ['origin/'+task.baseBranch,task.baseBranch])try{target=git(project.repository,['rev-parse','--verify',ref+'^{commit}']);break}catch{}
    assert(target,'Select a resolvable target branch before extraction.')
    return git(task.cwd,['merge-base','HEAD',target])
  }
  preview(input){
    const task=this.task(input.taskId),analysis=task.featureAnalysis
    assert(['awaiting_split_decision','completed','ready_for_manual_review'].includes(task.status)&&analysis?.decision==='split','Select a completed split recommendation.')
    validateFeatureAnalysis(analysis)
    assert(analysis.slices.length<=20,'Use at most 20 bounded slices per feature.')
    assert(!analysis.openQuestions.length,'Resolve the split decisions before creating destinations.')
    const fingerprint=workspaceDigest(task.cwd),frozen=this.store.get('snapshots',task.snapshotId)
    assert(analysis.baseline===fingerprint&&analysis.instructionDigest===frozen.digest,'Split source or instructions changed; reassess the split.')
    const kind=analysis.kind||task.profile,baseSha=this.sourceBase(task,kind),head=git(task.cwd,['rev-parse','HEAD'])
    assert(['feature-decompose','feature-split-prs'].includes(kind),'Unknown split procedure.')
    if(kind==='feature-decompose')assert(!git(task.cwd,['status','--porcelain']),'Use existing-diff extraction for an already modified worktree.')
    const project=this.store.get('projects',task.projectId),branches=new Set(),owners=new Map()
    const ancestors=id=>{const node=analysis.slices.find(item=>item.id===id);return new Set(node.dependsOn.flatMap(parent=>[parent,...ancestors(parent)]))}
    for(const slice of analysis.slices){
      assert(slice.paths.length&&new Set(slice.paths).size===slice.paths.length,'Every executable slice needs exact file ownership.')
      git(project.repository,['check-ref-format','--branch',slice.branch]);assert(!branches.has(slice.branch),'Duplicate split branch.')
      assert(![...branches].some(branch=>branch.startsWith(slice.branch+'/')||slice.branch.startsWith(branch+'/')||branch.replaceAll('/','-')===slice.branch.replaceAll('/','-')),'Split branch names collide.')
      assert(!git(project.repository,['for-each-ref','--format=%(refname)','refs/heads/'+slice.branch,'refs/remotes/origin/'+slice.branch]),'A split destination branch already exists.')
      assert(!this.store.list('workspaces').some(item=>item.projectId===project.id&&item.branch===slice.branch),'A split destination is already registered.')
      branches.add(slice.branch)
      if(project.worktree)assert(!existsSync(safePath(project.repository,'.worktrees/'+slice.branch.replaceAll('/','-'))),'A destination worktree path is occupied.')
      for(const path of slice.paths){assert(!/[?*]/.test(path)&&path.split('/').every(part=>part&&part!=='.'&&part!=='..'),'Split ownership requires exact paths.');assertProposalPath(project,'workspace',path,slice.paths);safePath(task.cwd,path);for(const other of owners.get(path)||[])assert(ancestors(slice.id).has(other)||ancestors(other).has(slice.id),'Shared file ownership needs a dependency order.');owners.set(path,[...(owners.get(path)||[]),slice.id])}
    }
    const integrationBranch=input.integrationBranch||'feature/EL-'+task.id.slice(0,8)+'-integration'
    git(project.repository,['check-ref-format','--branch',integrationBranch]);assert(![...branches].some(branch=>branch.replaceAll('/','-')===integrationBranch.replaceAll('/','-')||branch.startsWith(integrationBranch+'/')||integrationBranch.startsWith(branch+'/')),'Integration and child branches must differ.')
    assert(!git(project.repository,['for-each-ref','--format=%(refname)','refs/heads/'+integrationBranch,'refs/remotes/origin/'+integrationBranch]),'Integration branch already exists.')
    for(const slice of analysis.slices)assert([task.baseBranch,...(slice.dependsOn.length===1?slice.dependsOn:[]).map(key=>analysis.slices.find(item=>item.id===key).branch)].includes(slice.prTarget),'PR target must be the base or a declared dependency.')
    const nodes=analysis.integrationOrder.map(key=>{const slice=analysis.slices.find(item=>item.id===key);return {...slice,worktree:project.worktree?join(project.repository,'.worktrees',slice.branch.replaceAll('/','-')):'New private isolated clone',edits:[],state:'waiting',taskId:null,workspaceId:null}})
    let sourceFiles=[]
    if(kind==='feature-split-prs'){
      const paths=changed(task.cwd,baseSha)
      assert(JSON.stringify([...owners.keys()].sort())===JSON.stringify(paths),'Account for every source change exactly; reassess missing or extra ownership.')
      assert(!git(task.cwd,['diff','--summary',baseSha]).match(/mode change|(?:create|delete) mode (?!100644)/),'Mode changes and symbolic links need a supported extraction procedure.')
      const state=new Map(paths.map(path=>[path,blob(task.cwd,baseSha,path)]))
      sourceFiles=paths.map(path=>{const content=read(task.cwd,path);assert(content===null||Buffer.byteLength(content)<=1024*1024,'Extraction files must fit the 1 MB proposal boundary.');if(content!==null&&state.get(path)===null)assert(!(lstatSync(safePath(task.cwd,path)).mode&0o111),'New executable files require mode-aware extraction.');return {path,content}})
      assert(sourceFiles.reduce((size,item)=>size+Buffer.byteLength(item.content||''),0)<20*1024*1024,'Split source is too large for text extraction.')
      for(const node of nodes){const supplied=analysis.slices.find(item=>item.id===node.id).edits||[];assert(new Set(supplied.map(item=>item.path)).size===supplied.length,'Duplicate extraction edits.')
        for(const path of node.paths){const edit=supplied.find(item=>item.path===path);assert(owners.get(path).length===1||edit,'Shared files require exact semantic extraction edits.');const before=state.get(path),after=edit?edit.after:sourceFiles.find(item=>item.path===path).content
          assert(!edit||edit.before===before,'Semantic extraction before-content differs from its prerequisite.');assert(after===null||typeof after==='string','Invalid extraction content.');assert(before!==after,'Slice contains a no-op extraction.');node.edits.push({path,before,after});state.set(path,after)
        }
        assert(supplied.every(edit=>node.paths.includes(edit.path)),'Extraction edit exceeds slice ownership.')
      }
      assert(sourceFiles.every(item=>state.get(item.path)===item.content),'Reconstructed extraction does not preserve the intended source content.')
    }
    const maxParallel=input.maxParallel ?? 2
    assert(Number.isInteger(maxParallel) && maxParallel>=1 && maxParallel<=20,'Choose a split concurrency between 1 and 20.')
    const packet={taskId:task.id,projectId:project.id,kind,maxParallel,childLimits:task.limits,source:task.cwd,sourceFingerprint:fingerprint,head,baseSha,baseBranch:task.baseBranch,instructionDigest:frozen.digest,snapshotId:task.snapshotId,projectDigest:digest(project),integrationBranch,nodes,sourceFiles,
      baseFreshness:task.reviewProvenance?'Recorded Git snapshot; no new remote refresh':'Pinned local ref; remote freshness unverified'}
    packet.digest=digest(packet);return packet
  }
  approve(input){
    const packet=this.preview(input)
    assert(input.digest===packet.digest&&input.note?.trim(),'Approve the exact split destinations and extraction.')
    const task=this.task(input.taskId),release=this.workflows.resourceLock(task.cwd)
    try{
      const record={...packet,id:task.id,approval:{digest:input.digest,note:input.note,at:now()},state:'active',createdAt:now(),integration:null,joins:[]}
      assert(!this.store.list('splits').some(item=>item.id===record.id),'This activity already has an applied split.')
      this.store.put('splits',record);task.splitId=record.id;task.status='awaiting_parts';this.workflows.save(task,'split_approved',{digest:input.digest})
      // Ready roots use the exact approved source/base. Dependents are prepared only after committed prerequisites.
      for(const node of record.nodes.filter(item=>!item.dependsOn.length))this.materialize(record,node,record.baseSha,task.cwd,input.note)
      return this.store.get('splits',record.id)
    }finally{release();this.workflows.pump()}
  }
  materialize(record,node,sha,source,note){
    const parent=this.store.get('tasks',record.taskId),project=this.store.get('projects',record.projectId)
    assert(digest(project)===record.projectDigest,'Project configuration changed; reconcile before preparing destinations.')
    try{
      if(!node.workspaceId){const workspace=this.projects.workspace(record.projectId,sha,project.worktree?null:source,node.branch);node.workspaceId=workspace.id;node.startSha=sha;this.store.put('splits',record)}
      const workspace=this.projects.assertWorkspace(record.projectId,node.workspaceId)
      if(!node.taskId){const task=this.workflows.create({projectId:record.projectId,workspaceId:workspace.id,profile:'feature',goal:`${node.title}\nParent objective: ${parent.goal}\nAcceptance: ${node.acceptanceCriteria.join('; ')}\nApproved ownership: ${node.paths.join(', ')}\n${record.kind==='feature-split-prs'?'Review the extracted implementation; do not reimplement it.':''}`,title:node.title,risk:parent.risk,autoConduct:false,limits:record.childLimits,splitPolicy:false,splitParentId:parent.id,parentTaskId:parent.id})
        if(node.aggregate)task.splitAggregate=true
        task.splitMaxParallel=record.maxParallel ?? 2
        task.stages=task.stages.filter(stage=>stage!=='intake');task.stageIndex=0;task.stage=task.stages[0];task.snapshotId=parent.snapshotId;task.project=parent.project;task.baseBranch=node.prTarget;task.splitOwnedPaths=node.paths;task.splitSliceId=node.id;task.splitTopology={startSha:sha,prTarget:node.prTarget,targetSha:node.prTarget===record.baseBranch?record.baseSha:sha,includesPrerequisites:node.dependsOn.length>0&&node.prTarget===record.baseBranch}
        this.store.put('tasks',task);node.taskId=task.id;node.state='prepared';this.store.put('splits',record)
      }
      let task=this.store.get('tasks',node.taskId)
      if((record.kind==='feature-split-prs'||node.aggregate)&&!node.applied){
        assert(node.edits.every(edit=>textFile(safePath(task.cwd,edit.path))===edit.before||textFile(safePath(task.cwd,edit.path))===edit.after),'Destination does not match approved extraction prerequisites.')
        for(let index=0;index<node.edits.length;index+=50){
          const changes=node.edits.slice(index,index+50)
            .filter(edit=>textFile(safePath(task.cwd,edit.path))!==edit.after)
            .map(edit=>({path:edit.path,content:edit.after}))
          if(!changes.length)continue
          const proposal=prepareProposal(this.store,task,task.project,task.cwd,
            {title:'Approved split extraction',reason:note,evidence:[record.sourceFingerprint],changes},node.paths)
          const applied=decideProposal(this.store,proposal,'approve',proposal.digest,note)
          task.proposalIds.push(proposal.id)
          this.workflows.save(task,'proposal_decided',{proposalId:proposal.id,decision:applied.decision})
        }
        node.applied=true;this.reviewTask(task,node.paths,node.approval || record.approval)
      }
      node.state='created';node.error=null;this.store.put('splits',record)
      if(task.status==='draft')this.workflows.enqueue(task.id)
    }catch(error){if(!node.workspaceId){const partial=this.store.list('workspaces').find(item=>item.projectId===record.projectId&&item.branch===node.branch&&item.createdAt>=record.createdAt);if(partial){node.workspaceId=partial.id;node.startSha=sha}}node.state='blocked';node.error=error.message;this.store.put('splits',record);throw error}
  }
  reviewTask(task,paths,approval){
    task.baseline=workspaceDigest(task.cwd);task.stages=['simplify','documentation-check','quality','review','understanding'];task.stageIndex=2;task.stage='quality';task.status='draft'
    task.plan={paths,summary:'Review exact approved split content',documentation:{openApi:none(),other:none()},externalArtifacts:[],baseline:task.baseline,instructionDigest:this.store.get('snapshots',task.snapshotId).digest}
    task.plan.digest=digest(task.plan);task.plan.approval={...approval,digest:task.plan.digest,sourceSplitDigest:approval.digest}
    this.workflows.save(task,'split_content_applied')
  }
  reviewed(node){
    if(!node?.taskId)return null
    const task=this.store.get('tasks',node.taskId)
    if(this.workflows.active.has(task.id)||this.workflows.reserved.has(task.cwd)||task.organization?.state==='archived')return null
    // A successful human-approved delivery closes the child. Ordinary closure
    // carries no commit receipt and cannot satisfy a dependency.
    if(task.organization?.state==='closed'){
      if(!task.organization.deliveryId)return null
      const receipt=this.store.get('deliveries',task.organization.deliveryId)
      if(receipt.taskId!==task.id || receipt.status!=='completed' || !receipt.approval?.digest ||
        receipt.approval.digest!==receipt.digest || receipt.completed?.at(-1)?.sha!==git(task.cwd,['rev-parse','HEAD']))return null
    }
    if(task.status!=='ready_for_manual_review'||git(task.cwd,['status','--porcelain']))return null
    assert(task.finalDigest===workspaceDigest(task.cwd),'Reviewed child changed.')
    const head=git(task.cwd,['rev-parse','HEAD'])
    if(head===node.startSha)return null
    const evidence=aggregateEvidence(this.store,task)
    return {taskId:task.id,head,cwd:task.cwd,baseline:task.finalDigest,...(evidence && {evidence})}
  }
  closure(record,keys){const wanted=new Set();const visit=key=>{if(wanted.has(key))return;const node=record.nodes.find(item=>item.id===key);node.dependsOn.forEach(visit);wanted.add(key)};keys.forEach(visit);return record.nodes.filter(node=>wanted.has(node.id))}
  compose(record,nodes,predecessors){
    const state=new Map(),initial=new Map()
    for(const node of nodes){const part=predecessors[node.id];assert(part,'Review and commit every prerequisite first.')
      const paths=changed(part.cwd,node.startSha)
      assert(paths.every(path=>node.paths.includes(path)),'Committed part exceeds its approved ownership.')
      assert(!git(part.cwd,['diff','--summary',node.startSha,part.head]).match(/mode change|(?:create|delete) mode (?!100644)/),'Unsupported file modes in integration.')
      for(const path of paths){if(!state.has(path)){const value=blob(record.source,record.baseSha,path);state.set(path,value);initial.set(path,value)}
        assert(state.get(path)===blob(part.cwd,node.startSha,path),'Conflicting prerequisite content; resolve the shared ownership before integrating.')
        const after=read(part.cwd,path);if(after!==null&&state.get(path)===null)assert(!(lstatSync(safePath(part.cwd,path)).mode&0o111),'New executable files require mode-aware integration.');state.set(path,after)
      }
    }
    return [...state].filter(([path,after])=>after!==initial.get(path)).map(([path,after])=>({path,before:initial.get(path),after}))
  }
  advancePreview(input){
    const record=this.store.get('splits',input.taskId),parent=this.task(record.taskId)
    assert(record.state==='active','Split is already complete.')
    assert(workspaceDigest(parent.cwd)===record.sourceFingerprint,'Original split source changed; stop and reconcile it.')
    assert(digest(this.store.get('projects',record.projectId))===record.projectDigest,'Project configuration changed.')
    const predecessors={},waiting=[]
    for(const node of record.nodes){const value=this.reviewed(node);if(value)predecessors[node.id]=value;else waiting.push({id:node.id,taskId:node.taskId,reason:node.error||'Concluir revisão e aprovar os commits da parte.'})}
    for(const node of [...record.nodes,...record.joins,record.integration].filter(Boolean))for(const [key,head] of Object.entries(node.heads||{}))assert(predecessors[key]?.head===head,'A prerequisite changed after its dependent was prepared; reconcile the affected parts.')
    const ready=[],aggregates=[]
    for(const node of record.nodes.filter(item=>!item.taskId||item.state==='blocked')){
      if(!node.dependsOn.every(key=>predecessors[key]))continue
      const deps=node.dependsOn.map(key=>predecessors[key]);let source=parent.cwd,sha=record.baseSha
      if(deps.length){const candidate=deps.find(dep=>deps.every(other=>{try{return git(dep.cwd,['merge-base',dep.head,other.head])===other.head}catch{return false}}))
        if(candidate){sha=candidate.head;source=candidate.cwd}
        else {const join=record.joins.find(item=>item.forSlice===node.id),value=this.reviewed(join)
          if(value){sha=value.head;source=value.cwd}
          else {if(!join)aggregates.push(this.aggregate(record,node.id,this.closure(record,node.dependsOn),predecessors));continue}
        }
      }
      ready.push({id:node.id,sha,source,heads:Object.fromEntries(this.closure(record,node.dependsOn).map(dep=>[dep.id,predecessors[dep.id].head]))})
    }
    const allCommitted=Object.keys(predecessors).length===record.nodes.length
    if(allCommitted&&!record.integration)aggregates.push(this.aggregate(record,null,record.nodes,predecessors))
    const integration=record.integration?this.reviewed(record.integration):null
    const retries=[...record.joins,record.integration].filter(item=>item?.state==='blocked')
    const packet={taskId:record.taskId,retries,recordDigest:digest(record),predecessors,ready,aggregates,waiting,allCommitted,integration}
    packet.digest=digest(packet);return packet
  }
  aggregate(record,forSlice,nodes,predecessors){
    const edits=this.compose(record,nodes,predecessors),branch=forSlice?record.integrationBranch+'-'+digest(forSlice).slice(0,8):record.integrationBranch
    if(!forSlice&&record.kind==='feature-split-prs'){
      assert(record.sourceFiles.every(file=>(edits.some(edit=>edit.path===file.path)?edits.find(edit=>edit.path===file.path).after:blob(record.source,record.baseSha,file.path))===file.content)&&edits.every(edit=>record.sourceFiles.some(file=>file.path===edit.path)),'Reconstruction differs from the original source; reconcile before final integration.')
    }
    assert(edits.length,'Integration contains no changes.')
    return {id:forSlice?'join-'+forSlice:'integration',forSlice,aggregate:true,branch,title:forSlice?'Integrar dependências: '+forSlice:'Conferir integração da feature',paths:edits.map(edit=>edit.path),edits,dependsOn:nodes.map(node=>node.id),prTarget:record.baseBranch,acceptanceCriteria:['Preserve approved parts and verify their combined behavior'],validation:['Review aggregate content and project-specific evidence'],taskId:null,workspaceId:null,state:'waiting',heads:Object.fromEntries(nodes.map(node=>[node.id,predecessors[node.id].head]))}
  }
  verifyAggregate(record,integration){
    const expected=record.integration.edits,paths=changed(integration.cwd,record.baseSha)
    assert(JSON.stringify(paths)===JSON.stringify(expected.map(edit=>edit.path).sort())&&expected.every(edit=>read(integration.cwd,edit.path)===edit.after),'Reviewed aggregate differs from approved reconstruction; reconcile before completion.')
    assert(!git(integration.cwd,['diff','--summary',record.baseSha]).match(/mode change|(?:create|delete) mode (?!100644)/),'Aggregate file modes differ from supported reconstruction.')
  }
  advance(input){
    const packet=this.advancePreview(input);assert(packet.digest===input.digest&&input.note?.trim(),'Approve the current predecessor SHAs and integration content.')
    const record=this.store.get('splits',input.taskId),release=this.workflows.resourceLock(record.source)
    try{
      const owner=this.store.get('tasks',record.taskId);if(owner.splitId!==record.id){owner.splitId=record.id;owner.status='awaiting_parts';this.workflows.save(owner,'split_ownership_recovered')}
      for(const item of packet.aggregates){item.approval={digest:packet.digest,note:input.note,at:now()};if(item.forSlice)record.joins.push(item);else record.integration=item;this.store.put('splits',record);this.materialize(record,item,record.baseSha,record.source,input.note)}
      for(const item of [...record.joins,record.integration].filter(item=>item?.state==='blocked'))this.materialize(record,item,record.baseSha,record.source,input.note)
      for(const item of packet.ready){const node=record.nodes.find(node=>node.id===item.id);node.heads=item.heads;this.materialize(record,node,item.sha,item.source,input.note)}
      if(packet.integration){this.verifyAggregate(record,packet.integration);assert(Object.entries(record.integration.heads).every(([key,head])=>packet.predecessors[key]?.head===head),'A part changed after integration; reconcile the aggregate.')
        record.state='completed';record.completedAt=now();this.store.put('splits',record)
        const parent=this.store.get('tasks',record.taskId);parent.status='completed';parent.stage='done';parent.splitDelivery={taskId:packet.integration.taskId,head:packet.integration.head};this.workflows.save(parent,'split_completed',parent.splitDelivery)
      }
      return this.store.get('splits',input.taskId)
    }finally{release();this.workflows.pump()}
  }
  answer(input){
    const task=this.task(input.taskId)
    this.workflows.assertRuntime(task)
    assert(task.status==='completed'&&['feature-decompose','feature-split-prs'].includes(task.profile)&&task.featureAnalysis?.openQuestions.length&&input.digest===digest(task.featureAnalysis)&&input.text?.trim(),'Responda às dúvidas da análise exibida.')
    assert(task.featureAnalysis.baseline===workspaceDigest(task.cwd),'A origem mudou; reavalie a divisão antes de continuar.')
    task.answers.push({questions:task.featureAnalysis.openQuestions,text:input.text,at:now()});task.stage=task.featureAnalysis.kind||task.profile;task.stageIndex=task.stages.lastIndexOf(task.stage);assert(task.stageIndex>=0,'Etapa da análise indisponível.');task.finalDigest=null;task.status='queued';this.workflows.save(task,'split_answered');this.workflows.pump();return task
  }
  keep(input){const task=this.task(input.taskId);assert(task.status==='awaiting_split_decision'&&input.digest===digest(task.featureAnalysis)&&input.note?.trim(),'Confirm the displayed split decision.');task.splitDecisions ||= [];task.splitDecisions.push({decision:'keep_together',digest:input.digest,note:input.note,at:now()});const resume=task.splitReturn;task.splitReturn=null;if(resume==='plan')task.status='awaiting_plan_approval';else this.workflows.next(task);this.workflows.save(task,'split_declined');this.workflows.pump();return task}
}
