import { existsSync, realpathSync } from 'node:fs'
import { isSkillPathFor } from './skill-paths.mjs'
import { assert, git, workspaceDigest } from './files.mjs'
import { skillCatalog } from './inputs.mjs'
import { canPlanDuringReview } from './commit-preparation.mjs'
import { profile as activityProfile } from './profiles.mjs'
import { stagePolicy } from './model-policy.mjs'
import { providerPolicy } from './provider-policy.mjs'
import { defaultStageSkills, snapshot } from './projects.mjs'

const profileStages = {
  intake: 'discovery', 'feature-decompose': 'feature-decompose', 'feature-split-prs': 'feature-split-prs',
  simplify: 'simplify', understanding: 'understanding', 'draft-pr': 'pr-draft', answer: 'question',
  plan: 'workspace', quality: 'audit', review: 'code-review', propose: 'improvement'
}

export function resolveSkill(store, projects, input) {
  const skill = String(input.skill || '').replace(/^\$/, '')
  assert(/^[a-z0-9][a-z0-9-]{0,79}$/.test(skill), 'Provide one exact project skill name.')
  const cwd = realpathSync(input.cwd)
  const workspaces = store.list('workspaces').filter(item => item.path === cwd)
  assert(workspaces.length <= 1, 'Multiple workspaces match this checkout.')
  const workspace = workspaces[0]
  const project = workspace ? store.get('projects', workspace.projectId) : store.list('projects').find(item => item.repository === cwd)
  if (!project) {
    const owner = store.list('projects').find(item => existsSync(item.repository) && git(item.repository,['worktree','list','--porcelain','-z']).split('\0').includes('worktree '+cwd))
    return owner ? {status:'register_workspace',skill,projectId:owner.id,cwd} : {status:'unregistered',skill}
  }
  if (workspace) projects.assertWorkspace(project.id, workspace.id)
  const target = {projectId:project.id, ...(workspace && {workspaceId:workspace.id})}
  const stagesFor = settings => Object.entries({...defaultStageSkills,...settings.skills})
    .filter(([,value]) => isSkillPathFor(value, skill)).map(([stage]) => stage)
  const stages = stagesFor(project)
  const stage = stages[0]
  const delivery = ['commit-plan','draft-pr'].includes(stage)
  if (delivery && workspace) {
    const reviewed = store.tasksWhere(row => row.workspaceId === workspace.id).filter(task => task.target === 'workspace' &&
      (task.status === 'ready_for_manual_review' || stage === 'commit-plan' && canPlanDuringReview(task)) && !['closed','archived'].includes(task.organization?.state))
    const baseline = reviewed.length && workspaceDigest(cwd)
    const matches = reviewed.filter(task => (canPlanDuringReview(task) ? task.baseline : task.finalDigest) === baseline && stagesFor(task.project).includes(stage) &&
      store.get('snapshots',task.snapshotId).files.some(file => isSkillPathFor(file.path, skill)))
    if (matches.length > 1) return {status:'select_activity',skill,...target,taskIds:matches.map(task=>task.id)}
    if (matches.length) {
      const task = matches[0]
      const {project:_, ...runtime} = stagePolicy(task.project,stage,task.risk,{},task)
      return {status:'resolved',skill,command:stage === 'commit-plan'?'git.suggest':'pr.draft',input:{taskId:task.id},...target,runtime}
    }
  }
  const frozen = snapshot(project)
  const entry = skillCatalog(frozen).find(item => item.name === skill)
  if (!entry) return {status:'missing_skill',skill,...target}
  const matchedCustom = (project.customActivities || []).find(item => item.steps.length === 1 && item.steps[0].stage === 'skill:' + skill) || (project.customActivities || []).find(item => item.steps.some(step => step.stage === 'skill:' + skill))
  if (matchedCustom && !stage) {
    const effectiveProject = { ...project, providerPolicy: providerPolicy(store, {}) }
    const runtimePreview = matchedCustom.steps.map((step, index) => {
      const { project: _, ...runtime } = stagePolicy(effectiveProject, step.stage, 'yellow', {}, { stageIndex: index, customSteps: matchedCustom.steps })
      return runtime
    })
    return { status: 'prepare_activity', skill, runtimePreview, command: 'task.create', input: { ...target, profile: 'custom', customActivityId: matchedCustom.id }, requiredInputs: [], requiresGoal: true }
  }
  if (entry.contextBuilder && !stage) return {status:'resolved',skill,command:'skill.context-build',input:{...target,digest:entry.contextBuilder.digest}}
  const calculator = !stage && entry.calculator
  if (calculator) return {status:'resolved',skill,command:'skill.calculate',input:{...target,skill,digest:calculator.digest},sourceFields:calculator.sourceFields,requiresInputs:true}
  if (stage === 'commit-plan') return {status:'review_required',skill,...target}
  if (['plan','execute','remediate','openapi','documentation','documentation-check'].includes(stage)) {
    const activities = workspace ? store.tasksWhere(row => row.workspaceId === workspace.id).filter(task =>
      stages.includes(task.stage) &&
      !['closed','archived'].includes(task.organization?.state) && stagesFor(task.project).includes(task.stage)
    ).map(({id,status,stage})=>({id,status,stage})) : []
    return {status:'activity_stage_required',skill,stages,activities,...target}
  }
  const profile = profileStages[stage] || (entry.executable?'workspace':entry.access === 'read-only'?'question':null)
  if (!profile) return {status:'unsupported',skill,...target}
  const selected = !profileStages[stage]
  const effectiveProject = { ...project, providerPolicy: providerPolicy(store, {}) }
  const runtimePreview=activityProfile(profile).stages.map(stage=>{
    const {project:_,...runtime}=stagePolicy(effectiveProject,stage)
    return runtime
  })
  return {status:'prepare_activity',skill,runtimePreview,command:'task.create',input:{...target,profile,...(selected && {executionSkill:skill})},
    requiredInputs:selected?entry.fields:[], requiresGoal:true}
}
