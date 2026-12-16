import { checkoutReference, instructionRevision } from './projects.mjs'
import { projectReadiness } from './project-readiness.mjs'
import { digest } from './files.mjs'

// Display data only. Approval, snapshot and delivery paths always inspect current inputs.
export class DashboardCache {
  constructor(clock = Date.now) {
    this.clock = clock
    this.checkouts = new Map()
    this.projects = new Map()
    this.activities = new WeakMap()
  }
  clear() {
    this.checkouts.clear()
    this.projects.clear()
    this.activities = new WeakMap()
  }
  // Saves replace the row. Model events can advance without a task save.
  activity(row, eventId, unavailable, build, baselineExpiry) {
    let entry = this.activities.get(row)
    if (!entry || entry.eventId !== eventId || entry.unavailable !== unavailable || this.clock() >= entry.expires) {
      const value = build()
      entry = {value, eventId, unavailable, expires:value.handoff ? baselineExpiry() ?? Infinity : Infinity}
      this.activities.set(row, entry)
    }
    return structuredClone(entry.value)
  }
  checkout(path) {
    const cached = this.checkouts.get(path)
    if (cached && this.clock() < cached.expires) return cached.value
    const value = checkoutReference(path)
    this.checkouts.set(path,{value,expires:this.clock()+15000})
    return value
  }
  readiness(project, checkout) {
    let revision = null
    if (project.instructionsRef) {
      try { revision = instructionRevision(project) }
      catch { return projectReadiness(project,false,checkout) }
    }
    const key = digest([project,revision,Boolean(checkout)])
    const cached = this.projects.get(project.id)
    if (cached?.key === key && (revision || this.clock() < cached.expires)) return cached.value
    const value = projectReadiness(project,false,checkout)
    if (!value.sourceError && (!revision || value.revision === revision))
      this.projects.set(project.id,{value,key,expires:this.clock()+15000})
    return value
  }
}

export function dashboardTask(task) {
  const { id, projectId, workspaceId, title, status, profile, stage, stages, customActivity, customSteps, branch, baseBranch, createdAt, updatedAt,
    attempts, tokens, parentTaskId, objectiveId, organization, codeReference, reviewProvenance, prDraft } = task
  return { id, projectId, workspaceId, title, status, profile, stage, ...(customActivity ? { stages, customActivity, customSteps } : {}), branch, baseBranch, createdAt, updatedAt,
    attempts, tokens, parentTaskId, objectiveId, organization, codeReference, prDraft,
    reviewProvenance: reviewProvenance && {headBranch:reviewProvenance.headBranch,baseBranch:reviewProvenance.baseBranch},
    decisionAssessments:(task.decisionAssessments || []).filter(item=>item.choice).map(({id,operation,choice})=>({id,operation,choice})) }
}
