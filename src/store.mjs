import {activityFrame,journalLink} from './activity-replay.mjs'
import { isStageUsageEvent } from './usage.mjs'
import { join } from 'node:path'
import { lstatSync, linkSync, mkdirSync, appendFileSync, openSync, closeSync, unlinkSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { digest, writeJson, readJson, listJson, assert, now, id } from './files.mjs'

import { timingTransition, progressTransition } from './activity-progress.mjs'

// Only the server owning the data directory writes these collections. Index scalar
// fields for selection. Always load selected records before executing an action.
function taskRow(task) {
  const { id, projectId, workspaceId, objectiveId, repeatedReviewId, parentTaskId, status, title, cwd, updatedAt } = task
  return Object.freeze({ stage:task.stage, attempts:task.attempts, organization:task.organization?.state, id, projectId, workspaceId, objectiveId, repeatedReviewId, parentTaskId, status, title, cwd, updatedAt,
    resource:task.target === 'instructions' ? task.project?.instructionsRoot : cwd,
    goal:typeof task.goal === 'string' ? task.goal.toLowerCase() : null,
    research:Boolean(task.currentResearch), installing:task.workspaceInstall?.status === 'running' || task.verificationPreparation?.status === 'running',
    autoConduct:task.autoConduct, assistedConduct:task.assistedConduct, runtimeDigest:task.runtime?.digest })
}

function appendSummary(summary, event, integrity=journalLink(summary.integrity,event)) {
  summary.integrity=integrity
  // Keep one bounded observation over an uninterrupted sequence of budget updates.
  // Recompute from the existing journal on cold reads. Never issue authority here.
  if (event.type === 'resolution_verification_incomplete') {
    const {taskId, status, anchored, at, data} = event
    summary.incompleteTest = {taskId, status, anchored, at, data:{stage:data?.stage, baseline:data?.baseline}}
  } else if (summary.incompleteTest) {
    const prior = summary.last
    if (event.type !== 'budget_increased' || !event.frame || !event.anchored ||
        event.taskId !== summary.incompleteTest.taskId || event.status !== summary.incompleteTest.status ||
        event.frame.status !== 'awaiting_findings_decision' || event.frame.stage !== 'simplify' ||
        event.frame.baseline !== summary.incompleteTest.data.baseline ||
        (prior.type === 'budget_increased' && (digest(event.frame) !== digest(prior.frame) ||
          digest(event.data.before) !== digest(prior.data.after)))) delete summary.incompleteTest
  }
  summary.last = event
  if (isStageUsageEvent(event)) summary.usage.push(event)
  const transition = timingTransition(event)
  if (transition) summary.timing.push(transition)
  summary.progress = progressTransition(summary.progress, event)
}

export class Store {
  constructor(root) {
    this.journals = new Map()
    this.owners = new Map()
    this.queued = new Map()
    this.root = root; mkdirSync(root, { recursive: true, mode: 0o700 })
    const marker = join(root, 'engineer-factory-data.json')
    const previousMarker = join(root, 'engineer-loop-data.json')
    if (existsSync(previousMarker)) assert(readJson(previousMarker).format === 'engineer-loop-independent-v1', 'Incompatible application data directory.')
    else if (existsSync(marker)) assert(readJson(marker).format === 'engineer-factory-v1', 'Incompatible application data directory.')
    else {
      assert(readdirSync(root).every(name => name === 'server.lock'), 'Refusing to adopt a nonempty legacy or unknown data directory.')
      writeJson(marker, { format: 'engineer-factory-v1', createdAt: now() })
    }
  }
  path(collection, key) {
    assert(/^[a-z-]+$/.test(collection) && /^[a-zA-Z0-9_-]+$/.test(key), 'Invalid record identifier.')
    return join(this.root, collection, key + '.json')
  }
  get(collection, key) { return readJson(this.path(collection, key)) }
  put(collection, value) {
    const path = this.path(collection, value.id)
    const observe = collection === 'tasks' && this.onTaskSaved
    const previousRow = collection === 'tasks' ? this.rows?.get(value.id) : undefined
    const previous = observe && existsSync(path) ? readJson(path) : null
    // Any later write invalidates the last restorable state, even if no
    // corresponding journal event was emitted. Task records use atomic rename.
    if (collection==='tasks') for (const name of ['task-archives','task-checkpoints']) {
      const backup=this.path(name,value.id)
      if (lstatSync(backup,{throwIfNoEntry:false})) unlinkSync(backup)
    }
    writeJson(path, value)
    if (collection === 'tasks') {
      const row = taskRow(value)
      this.rows?.set(value.id, row)
      if (row.status === 'queued') this.queued.set(row.id, row)
      else this.queued.delete(row.id)
    }
    this.owners.get(collection)?.set(value.id, value.taskId)
    this.onRecordSaved?.(collection,value,previousRow)
    if (observe) observe(previous, value)
    return value
  }
  list(collection) {
    const records = listJson(join(this.root, collection))
    // Startup recovery already reads all proposals. Remember owners, never patch bodies.
    if (collection === 'proposals') this.owners.set(collection, new Map(records.map(item => [item.id,item.taskId])))
    return records
  }
  taskRows() {
    if (!this.rows) {
      const rows = new Map()
      for (const key of this.keys('tasks')) {
        const row = taskRow(this.get('tasks', key))
        rows.set(key, row)
        if (row.status === 'queued') this.queued.set(key, row)
      }
      this.rows = rows
    }
    return [...this.rows.keys()].sort().map(key => this.rows.get(key))
  }
  tasksWhere(matches) {
    return this.taskRows().filter(matches).map(row => this.get('tasks', row.id))
  }
  keys(collection) {
    const directory = join(this.root, collection)
    if (!existsSync(directory)) return []
    return readdirSync(directory).filter(name => name.endsWith('.json')).sort().map(name => name.slice(0,-5))
  }
  // Enumerate keys to account for files removed by proposal rollback.
  forTasks(collection, ids) {
    if (!this.owners.has(collection)) this.owners.set(collection, new Map())
    const owners = this.owners.get(collection)
    const result = []
    for (const key of this.keys(collection)) {
      if (owners.has(key) && !ids.has(owners.get(key))) continue
      const record = this.get(collection, key)
      owners.set(key, record.taskId)
      if (ids.has(record.taskId)) result.push(record)
    }
    return result
  }
  event(task, type, data = {}, checkpoint = false) {
    const record = { id: id(), at: now(), taskId: task.id, type, data, anchored:true }
    if (checkpoint) record.frame=activityFrame(task)
    if (checkpoint && ['interrupted','completed','ready_for_manual_review'].includes(task.status) &&
        !task.autoConduct && !task.delegateProposals && !task.delegateLintFixes && !task.currentResearch) {
      const source=this.path('tasks',task.id)
      const backup=this.path('task-checkpoints',task.id)
      if (existsSync(source) && !existsSync(backup) && digest(this.get('tasks',task.id))===digest(task)) {
        mkdirSync(join(this.root,'task-checkpoints'),{recursive:true,mode:0o700})
        try {
          linkSync(source,backup)
        } catch(error) {
          // Unsupported links must not prevent the primary workflow from saving.
          if (!['EPERM','ENOTSUP','EOPNOTSUPP','EXDEV','EMLINK'].includes(error.code)) throw error
        }
        // An independent inode survives loss of both names of the original file.
        writeJson(this.path('task-archives',task.id),task)
        record.checkpointDigest=digest(task)
      }
    }
    if (type !== 'model' && task.status) {
      record.status = task.status
      record.organization = task.organization?.state
    }
    mkdirSync(join(this.root, 'events'), { recursive: true, mode: 0o700 })
    const summary=this.journal(task.id)
    const integrity=journalLink(summary.integrity,record,true)
    record.chain={sequence:integrity.sequence,hash:integrity.hash}
    const line = JSON.stringify(record)
    appendFileSync(join(this.root, 'events', task.id + '.jsonl'), line + '\n', { mode: 0o600 })
    appendSummary(summary, JSON.parse(line),integrity)
    // Keep the last sequence outside the stream so a lost suffix is detectable.
    // Never move the anchor past a known inconsistency.
    if (integrity.intact) writeJson(this.path('journal-heads',task.id),record.chain)
    return record
  }
  events(key) {
    this.path('tasks', key)
    try { return readFileSync(join(this.root, 'events', key + '.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) }
    catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }
  checkpoint(key) {
    // Prefer the independent snapshot. Never silently fall back on corruption.
    const archive=this.path('task-archives',key)
    const path=lstatSync(archive,{throwIfNoEntry:false}) ? archive : this.path('task-checkpoints',key)
    assert(lstatSync(path,{throwIfNoEntry:false})?.isFile(),'Invalid checkpoint.')
    return readJson(path)
  }
  restoreCheckpoint(task) {
    // Exclusive creation. A concurrent writer always wins over recovery.
    mkdirSync(join(this.root,'tasks'),{recursive:true,mode:0o700})
    const destination=this.path('tasks',task.id)
    const temporary=destination+'.'+id()+'.restore'
    writeJson(temporary,task)
    try {linkSync(temporary,destination)} finally {unlinkSync(temporary)}
    this.rows?.set(task.id,taskRow(task))
    this.journals.delete(task.id)
    this.onRecordSaved?.('tasks',task)
  }
  matchesJournalHead(key, integrity, anchored) {
    const path=this.path('journal-heads',key)
    if (!existsSync(path)) return !anchored
    try {
      const head=readJson(path)
      return head.sequence===integrity?.sequence && head.hash===integrity?.hash && Boolean(integrity)
    } catch { return false }
  }
  journal(key, refresh=false) {
    if (refresh || !this.journals.has(key)) {
      const summary = {last:null, progress:null, usage:[], timing:[]}
      for (const event of this.events(key)) appendSummary(summary, event)
      if (!this.matchesJournalHead(key,summary.integrity,summary.last?.anchored)) {
        summary.integrity={...summary.integrity,intact:false}
      }
      this.journals.set(key, summary)
    }
    return this.journals.get(key)
  }
  stageUsageEvents(key) { return this.journal(key).usage }
  timingEvents(key) { return this.journal(key).timing }
  currentProgress(task) {
    const progress = this.journal(task.id).progress
    if (task.status !== 'running' || !progress || progress.stage !== task.stage) return null
    const {stage, ...details} = progress
    return {...details, lastAction:{...details.lastAction}, limitMinutes:task.limits?.minutes}
  }
  lock(key) {
    const path = this.path('locks', key)
    mkdirSync(join(this.root, 'locks'), { recursive: true, mode: 0o700 })
    const handle = openSync(path, 'wx', 0o600)
    closeSync(handle)
    return () => unlinkSync(path)
  }
}
