import {constants,closeSync,fstatSync,lstatSync,mkdirSync,mkdtempSync,openSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {assert,digest,git,id,now,safePath,workspaceDigest} from '../src/files.mjs'
import {previewValidationRecipe,executeIsolated,validateTestRecipes} from '../src/focused-tests.mjs'
import {changedReviewPaths} from '../src/stage-contract.mjs'
import {dependencyInventory,workspaceModules,resolveValidationExecutable} from '../src/lint-preflight.mjs'
import {recordedReviewBaseline} from '../src/merge-validation.mjs'
import {secret} from '../src/workspace-context.mjs'

import {createHash} from 'node:crypto'

export function verifyCommitTree(cwd,sha,preview) {
  assert(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) && preview.gitContent,'Missing verified Git content.')
  const read=args=>git(cwd,['--no-replace-objects',...args])
  assert(read(['rev-list','--parents','-n','1',sha])===sha+' '+preview.revision,'Unexpected commit ancestry.')
  const entries=read(['ls-tree','-rz','--full-tree',sha]).split('\0').filter(Boolean).map(line=>{
    const parts=/^(100644|100755) blob ([0-9a-f]+)\t([\s\S]+)$/.exec(line)
    assert(parts,'Unsupported committed entry.')
    return [parts[3],parts[1],parts[2]]
  }).sort(([a],[b])=>a<b?-1:a>b?1:0)
  assert(digest(entries)===preview.gitContent,'Commit differs from the verified content. Review and verify again.')
}

const modes=['isolated','typecheck','openapi','full']
const protectedFile=/(^|\/)(?:\.git|\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|\.aws|node_modules|auth\.json|credentials(?:\..*)?)(?:\/|$)|\.(?:key|pem|p12)$/i

// Copy exact current bytes, including untracked additions. Refuse special files and
// credential candidates rather than reporting a pass on a silently reduced tree.
function manifest(cwd,destination){
  const paths=git(cwd,['ls-files','--cached','--others','--exclude-standard','-z']).split('\0').filter(Boolean)
  return snapshotFiles(cwd,paths,git(cwd,['rev-parse','--show-object-format']),destination)
}

export function snapshotFiles(cwd,paths,format,destination) {
  const files=[],blobs=[]
  assert(['sha1','sha256'].includes(format),'Unsupported Git object format.')
  let bytes=0
  for(const name of [...new Set(paths)].sort()) {
    assert(!protectedFile.test(name),'Verification refused a protected path.')
    const path=safePath(cwd,name)
    let fd
    try {
      assert(lstatSync(path).isFile(),'Unsupported verification file.')
      fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    } catch(error) {
      if(error.code==='ENOENT') continue
      throw error
    }
    try {
      const stat=fstatSync(fd)
      assert(stat.isFile() && stat.size<=32*1024*1024 && (bytes+=stat.size)<=256*1024*1024,'Unsupported verification snapshot.')
      const content=readFileSync(fd)
      assert(content.length===stat.size && !secret.test(content.toString('utf8')),'Unsafe verification snapshot.')
      const mode=stat.mode & 0o111 ? 0o700 : 0o600
      if(destination) {
        const target=join(destination,name)
        mkdirSync(dirname(target),{recursive:true,mode:0o700})
        writeFileSync(target,content,{flag:'wx',mode})
      }
      files.push([name,mode,digest(content)])
      const oid=createHash(format).update('blob '+content.length+'\0').update(content).digest('hex')
      blobs.push([name,mode===0o700?'100755':'100644',oid])
    } finally {closeSync(fd)}
  }
  return {files:files.length,bytes,contentDigest:digest(files),gitContent:digest(blobs)}
}

function prepareVerification(app,input,destination) {
  const task=app.store.get('tasks',input.id)
  assert(task.projectId===input.projectId && task.status==='ready_for_manual_review' &&
    task.target==='workspace' && recordedReviewBaseline(task)===task.baseline &&
    task.finalDigest===task.baseline,'Select a finished implementation with a matching review.')
  assert(app.projects.assertWorkspace(task.projectId,task.workspaceId).path===task.cwd,'Workspace mismatch.')
  const project=app.store.get('projects',task.projectId)
  const {recipes,digest:recipeDigest}=validateTestRecipes(project.testRecipes || {})
  const checks=modes.filter(mode=>recipes[mode]).map(mode=>
    previewValidationRecipe({...task,project:{...project,testRecipes:recipes,testRecipesDigest:recipeDigest}},mode))
  const tree=manifest(task.cwd,destination)
  assert(workspaceDigest(task.cwd)===task.baseline,'The reviewed files changed.')
  const inventory=dependencyInventory(task.cwd)
  const prepared=app.workflows.workspaceDependencies.verificationDependencies(task,inventory)
  const modules=prepared && destination ? workspaceModules(destination,prepared.root,inventory.members) : []
  if(prepared && destination)assert(dependencyInventory(destination).key===inventory.key,'Dependency files missing from the reviewed copy.')
  // The private copy can have empty mount points before it is bound read-only.
  // Stock Ubuntu 24.04 Bubblewrap lacks temporary overlay support.
  for(const {target,source} of modules){
    if(lstatSync(source,{throwIfNoEntry:false})?.isDirectory())mkdirSync(target,{recursive:true})
  }
  const hasLint=inventory.pkg?.devDependencies?.eslint || inventory.pkg?.dependencies?.eslint
  if(hasLint){
    const paths=changedReviewPaths(task).filter(path=>/\.[cm]?[jt]sx?$/.test(path) &&
      lstatSync(safePath(task.cwd,path),{throwIfNoEntry:false})?.isFile())
    checks.unshift({mode:'eslint',command:'./node_modules/.bin/eslint',args:['--no-fix','--',...paths],
      scope:'changed',paths,timeoutMs:120000})
  }
  const dependencies=prepared ? {origin:'private_cache',lockfileDigest:inventory.lock.sha256,
    inventory:inventory.key,artifacts:prepared.artifacts} : 'none'
  const packet={id:task.id,projectId:task.projectId,revision:git(task.cwd,['rev-parse','HEAD']),baseline:task.baseline,
    ...tree,checks,recipeDigest,network:false,dependencies,notRun:[...(hasLint?[]:['eslint']),'integration',...modes.filter(mode=>mode!=='full' && !recipes[mode])]}
  return {preview:{...packet,digest:digest(packet)},modules}
}

export function verificationPreview(app,input) {
  return prepareVerification(app,input).preview
}

export async function verifyIndependently(app,input,signal) {
  const directory=mkdtempSync(join(tmpdir(),'factory-verifier-'))
  try {
    const {preview,modules}=prepareVerification(app,input,directory)
    assert(input.digest===preview.digest && input.confirm===true,'Confirm the exact verification preview.')
    const results=[]
    for(const check of preview.checks){
      signal.throwIfAborted()
      const {mode,args,timeoutMs}=check
      if(check.scope!=='project' && !check.paths.length) {
        results.push({mode,status:'not_run',reason:'no_matching_paths'})
        continue
      }
      const tool=resolveValidationExecutable(directory,check.command,{modules})
      if(!tool.command) {
        results.push({mode,status:'not_run',reason:'executable_unavailable'})
        continue
      }
      const outcome=await executeIsolated(directory,tool.command,args,timeoutMs,signal,null,{modules,precreatedMounts:true})
      const {exitCode,durationMs,failureKind}=outcome
      results.push({mode,exitCode,durationMs,status:failureKind==='not_started'?'not_run':exitCode===0?'passed':'failed',
        ...(failureKind && {reason:outcome.reason || failureKind})})
    }
    signal.throwIfAborted()
    assert(verificationPreview(app,input).digest===preview.digest,'Inputs changed while verifying.')
    return app.store.put('independent-reports',{id:id(),taskId:input.id,at:now(),preview,results})
  } finally {rmSync(directory,{recursive:true,force:true})}
}

// A commit changes the workspace fingerprint. Match the reviewed bytes and
// recipe revision again before accepting a committed aggregate.
export function aggregateEvidence(store,task) {
  const project=store.get('projects',task.projectId)
  if(!task.splitAggregate && !project.testRecipes?.full)return null
  const required=modes.filter(mode=>project.testRecipes?.[mode] && (task.splitAggregate || mode==='full'))
  if(!required.length)return null
  const report=store.forTasks('independent-reports',new Set([task.id])).sort((a,b)=>b.at.localeCompare(a.at))[0]
  assert(report && report.preview.projectId===task.projectId && report.preview.id===task.id &&
    report.preview.recipeDigest===validateTestRecipes(project.testRecipes).digest &&
    report.preview.network===false && report.preview.contentDigest===manifest(task.cwd).contentDigest,
    task.splitAggregate?'Run independent verification on the exact aggregate before committing.':'Run independent verification including the full suite on the reviewed files before committing.')
  for(const mode of required){
    const results=report.results.filter(result=>result.mode===mode)
    assert(results.length===1 && results[0].status==='passed' && results[0].exitCode===0,
      'Aggregate verification did not pass: '+mode)
  }
  assert(report.results.every(result=>result.status==='passed' || result.reason==='no_matching_paths'),
    'Resolve outstanding aggregate checks.')
  return {reportId:report.id,digest:digest(report)}
}
