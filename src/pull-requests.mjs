import { prepareProposal, decideProposal } from './proposals.mjs'
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { assert, id, now, digest, git, workspaceDigest } from './files.mjs'

export class PullRequests {
  constructor(store, workflows, runGh = null, readRemote = git, local = null) {
    this.local = local; this.store = store; this.workflows = workflows; this.readRemote = readRemote
    this.runGh = runGh || (args => {
      const env = this.local?.githubEnvironment() || { PATH: process.env.PATH, HOME: process.env.HOME, GH_CONFIG_DIR: join(store.root, 'github'), GH_PROMPT_DISABLED: '1' }
      return execFileSync('gh', args, { env, encoding: 'utf8', timeout: 60000, maxBuffer: 2_000_000, stdio: ['ignore','pipe','pipe'] })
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
  publish(input) {
    const record=this.store.get('pull-requests',input.id), task=this.store.get('tasks',record.taskId), publication=this.store.get('publications',record.publicationId)
    assert(record.status==='pending' && input.digest===record.digest && input.note?.trim() && !this.workflows.active.has(task.id), 'Approve the exact PR before publishing.')
    const release=this.workflows.resourceLock(task.cwd)
    try {
      assert((workspaceDigest(task.cwd)===publication.baseline||task.prDraft?.savedBaseline===workspaceDigest(task.cwd)&&task.prDraft.head===publication.head), 'PR workspace changed.')
      const remoteHead=this.readRemote(task.cwd,['ls-remote','--',publication.remote,`refs/heads/${record.headBranch}`], this.local?.githubEnvironment() || { GH_CONFIG_DIR: join(this.store.root,'github') }).split(/\s/)[0]
      assert(remoteHead===record.headSha, 'Remote branch changed; review and prepare a new publication.')
      const existing=JSON.parse(this.runGh(['pr','list','--repo',record.repository,'--head',record.headBranch,'--base',record.base,'--state','open','--json','url,title,body,headRefOid']))
      if(existing.length){
        assert(existing.length===1 && existing[0].title===record.title && existing[0].body===record.body && existing[0].headRefOid===record.headSha, 'An existing PR differs from the approved request. Reconcile manually.')
        record.url=existing[0].url
      } else {
        const directory=join(this.store.root,'pr-bodies');mkdirSync(directory,{recursive:true,mode:0o700});const path=join(directory,record.id+'.md');writeFileSync(path,record.body,{mode:0o600})
        record.url=this.runGh(['pr','create','--draft','--repo',record.repository,'--base',record.base,'--head',record.headBranch,'--title',record.title,'--body-file',path]).trim()
      }
      assert(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(record.url),'Provider did not return a valid PR URL.')
      record.status='published';record.approval={at:now(),note:input.note,digest:input.digest};return this.store.put('pull-requests',record)
    } finally {release()}
  }
}
