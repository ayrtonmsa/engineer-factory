import { isStageUsageEvent } from './usage.mjs'
import { join } from 'node:path'
import { mkdirSync, appendFileSync, openSync, closeSync, unlinkSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { writeJson, readJson, listJson, assert, now, id } from './files.mjs'

import { timingTransition } from './activity-progress.mjs'

export class Store {
  constructor(root) {
    this.usageEvents = new Map()
    this.transitions = new Map()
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
    const previous = observe && existsSync(path) ? readJson(path) : null
    writeJson(path, value)
    this.onRecordSaved?.(collection,value)
    if (observe) observe(previous, value)
    return value
  }
  list(collection) { return listJson(join(this.root, collection)) }
  event(task, type, data = {}) {
    const record = { id: id(), at: now(), taskId: task.id, type, data }
    if (type !== 'model' && task.status) {
      record.status = task.status
      record.organization = task.organization?.state
    }
    mkdirSync(join(this.root, 'events'), { recursive: true, mode: 0o700 })
    appendFileSync(join(this.root, 'events', task.id + '.jsonl'), JSON.stringify(record) + '\n', { mode: 0o600 })
    if (isStageUsageEvent(record)) this.usageEvents.get(task.id)?.push(record)
    if (this.transitions.has(task.id)) {
      const transition = timingTransition(record)
      if (transition) this.transitions.get(task.id).push(transition)
    }
    return record
  }
  events(key) {
    this.path('tasks', key)
    try { return readFileSync(join(this.root, 'events', key + '.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) }
    catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }
  stageUsageEvents(key) {
    if (!this.usageEvents.has(key)) {
      const events = this.events(key)
      this.usageEvents.set(key, events.filter(isStageUsageEvent))
      this.transitions.set(key, events.map(timingTransition).filter(Boolean))
    }
    return this.usageEvents.get(key)
  }
  timingEvents(key) {
    this.stageUsageEvents(key)
    return this.transitions.get(key)
  }
  lock(key) {
    const path = this.path('locks', key)
    mkdirSync(join(this.root, 'locks'), { recursive: true, mode: 0o700 })
    const handle = openSync(path, 'wx', 0o600)
    closeSync(handle)
    return () => unlinkSync(path)
  }
}
