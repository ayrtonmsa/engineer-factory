import { prepareProposal, decideProposal } from './proposals.mjs'
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { assert, id, now, digest, git, workspaceDigest } from './files.mjs'

const draftFields='url,title,body,headRefOid,headRefName,baseRefName,isDraft,state,isCrossRepository'

function pullNumber(url, repository) {
  const match=typeof url==='string' && url.match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/([1-9][0-9]*)$/)
  assert(match && match[1].toLowerCase()===repository.toLowerCase(),'Unexpected GitHub PR destination. Reconcile manually.')
  return match[2]
}

function verifyDraft(pr, record) {
  assert(pr?.state==='OPEN' && pr.isDraft===true && pr.isCrossRepository===false &&
    pr.headRefName===record.headBranch && pr.baseRefName===record.base && pr.headRefOid===record.headSha &&
    pr.title===record.title && pr.body===record.body && pr.url===record.url,
    'GitHub did not confirm the approved open draft. Reconcile manually.')
}

export class PullRequests {
  constructor(store, workflows, runGh = null, readRemote = git, local = null) {
    this.local = local; this.store = store; this.workflows = workflows; this.readRemote = readRemote
    this.runGh = runGh || (args => {
      const env = this.local?.githubEnvironment() || { PATH: process.env.PATH, HOME: process.env.HOME, GH_CONFIG_DIR: join(store.root, 'github'), GH_PROMPT_DISABLED: '1' }
      env.GH_HOST='github.com'
      return execFileSync(process.platform==='linux' && process.execPath==='/opt/engineer-factory/bin/node'?'/usr/bin/gh':'gh', args, { env, encoding: 'utf8', timeout: 60000, maxBuffer: 2_000_000, stdio: ['ignore','pipe','pipe'] })
    })
  }
  filePreview(input){
    const task=this.store.get('tasks',input.taskId)
    assert(task.status==='ready_for_manual_review'&&!this.workflows.active.has(task.id)&&task.prDraft?.baseline===workspaceDigest(task.cwd),'Review a current PR draft before saving it.')
    this.workflows.projects.assertWorkspace(task.projectId,task.workspaceId)
    const proposal=prepareProposal(this.store,task,task.project,task.cwd,{title:'Save PR draft',reason:'Explicit local Markdown export of the reviewed PR draft',changes:[{path:'pr-description.md',content:task.prDraft.title+'\n\n'+task.prDraft.body+'\n'}]},['pr-description.md'])
    task.prDraft.fileProposalId=proposal.id;this.workflows.save(task,'pr_file_proposed');return proposal
  }
  saveDraft(input){
    const task=this.store.get('tasks',input.taskId)
    assert(task.status==='ready_for_manual_review'&&!this.workflows.active.has(task.id)&&task.prDraft?.baseline===workspaceDigest(task.cwd),'PR draft or workspace changed.')
    this.workflows.projects.assertWorkspace(task.projectId,task.workspaceId)
    const proposal=this.store.get('proposals',task.prDraft.fileProposalId)
    const release=this.workflows.resourceLock(task.cwd)
    try{
      decideProposal(this.store,proposal,'approve',input.digest,input.note)
      task.prDraft.savedBaseline=workspaceDigest(task.cwd);task.prDraft.baseline=task.prDraft.savedBaseline
      task.baseline=task.finalDigest=task.prDraft.savedBaseline
      this.workflows.save(task,'pr_file_saved',{proposalId:proposal.id});return task
    }finally{release()}
  }
  plan(input) {
    const publication = this.store.get('publications',input.publicationId), task = this.store.get('tasks',publication.taskId)
    assert(publication.status === 'published' && (workspaceDigest(task.cwd) === publication.baseline || task.prDraft?.savedBaseline===workspaceDigest(task.cwd)&&task.prDraft.head===publication.head), 'Publish the reviewed commit before preparing a PR.')
    const match = publication.remote.match(/^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/)
    assert(match && typeof input.title === 'string' && input.title.trim() && input.title.length <= 250 && typeof input.body === 'string' && input.body.trim() && input.body.length < 100000 && /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(input.baseBranch) && !input.baseBranch.includes('..'), 'Provide a GitHub destination, PR title, body and base branch.')
    const record = { id:id(), taskId:task.id, publicationId:publication.id, repository:match[1], base:input.baseBranch, headBranch:publication.branch, headSha:publication.head, title:input.title, body:input.body, status:'pending', at:now() }
    record.digest = digest(record); return this.store.put('pull-requests',record)
  }
  reconcile(input) {
    const record=this.store.get('pull-requests',input.id)
    const {url,approval,digest:approved,...original}=record
    assert(record.status==='created_unverified' && approval.digest===approved && digest({...original,status:'pending'})===approved,
      'Select an unconfirmed draft with an intact approval.')
    const number=pullNumber(url,record.repository)
    const draft=JSON.parse(this.runGh(['pr','view',number,'--repo',record.repository,'--json',draftFields]))
    verifyDraft(draft,record)
    return this.store.put('pull-requests',{...record,status:'published',isDraft:true,verifiedAt:now()})
  }
  publish(input) {
    const record=this.store.get('pull-requests',input.id), task=this.store.get('tasks',record.taskId), publication=this.store.get('publications',record.publicationId)
    assert(record.status==='pending' && input.digest===record.digest && digest({...record,digest:undefined})===record.digest && input.note?.trim() && !this.workflows.active.has(task.id), 'Approve the exact PR before publishing.')
    const target=publication.remote.match(/^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/)
    assert(publication.status==='published' && publication.taskId===task.id && target?.[1]===record.repository &&
      publication.branch===record.headBranch && publication.head===record.headSha,'PR publication changed.')
    const release=this.workflows.resourceLock(task.cwd)
    try {
      assert((workspaceDigest(task.cwd)===publication.baseline||task.prDraft?.savedBaseline===workspaceDigest(task.cwd)&&task.prDraft.head===publication.head), 'PR workspace changed.')
      const config=publication.verified?['-c','credential.helper=','-c','credential.helper=!/usr/bin/gh auth git-credential','-c','http.followRedirects=false']:[]
      const remoteHead=this.readRemote(task.cwd,[...config,'ls-remote','--',publication.remote,`refs/heads/${record.headBranch}`], this.local?.githubEnvironment() || { GH_CONFIG_DIR: join(this.store.root,'github') }).split(/\s/)[0]
      assert(remoteHead===record.headSha, 'Remote branch changed; review and prepare a new publication.')
      if(publication.verified){
        const base='refs/heads/'+record.base
        assert(record.base===publication.verified.base && this.readRemote(task.cwd,[...config,'ls-remote','--refs','--',publication.remote,base],
          this.local?.githubEnvironment() || {}).split(/\s/)[0]===publication.verified.baseSha,'Remote base changed.')
      }
      const existing=JSON.parse(this.runGh(['pr','list','--repo',record.repository,'--head',record.headBranch,'--base',record.base,'--state','open','--json',draftFields]))
      assert(Array.isArray(existing) && existing.length<=1,'Ambiguous GitHub PR lookup. Reconcile manually.')
      let draft=existing[0]
      if(existing.length){
        record.url=draft?.url
        pullNumber(record.url,record.repository)
      } else {
        const directory=join(this.store.root,'pr-bodies');mkdirSync(directory,{recursive:true,mode:0o700});const path=join(directory,record.id+'.md');writeFileSync(path,record.body,{mode:0o600})
        record.url=this.runGh(['pr','create','--draft','--repo',record.repository,'--base',record.base,'--head',record.headBranch,'--title',record.title,'--body-file',path]).trim()
        pullNumber(record.url,record.repository)
        this.store.put('pull-requests',{...record,status:'created_unverified',approval:{at:now(),note:input.note,digest:input.digest}})
        return this.reconcile(input)
      }
      verifyDraft(draft,record)
      record.isDraft=true
      record.verifiedAt=now()
      record.status='published';record.approval={at:now(),note:input.note,digest:input.digest};return this.store.put('pull-requests',record)
    } finally {release()}
  }
}
