import { assert } from './files.mjs'

export const analysisSkills = { 'feature-decompose': 'repo-feature-decompose', 'feature-split-prs': 'repo-feature-split-prs' }
const string = { type: 'string' }
const strings = { type: 'array', items: string }
const object = properties => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties) })
export const featureAnalysisSchema = object({
  decision: { type: 'string', enum: ['keep_together', 'split', 'needs_decision'] },
  reason: string, baseRole: string, evidence: strings,
  slices: { type: 'array', items: object({ id: string, parentFeature: string, title: string, paths: strings, dependsOn: strings, branch: string, startRef: string, worktree: string, prTarget: string, acceptanceCriteria: strings, validation: strings, edits:{type:'array',items:object({path:string,before:{type:['string','null']},after:{type:['string','null']}})} }) },
  waves: { type: 'array', items: strings }, integrationOrder: strings, risks: strings, openQuestions: strings,
})

export function validateFeatureAnalysis(value) {
  assert(value && ['keep_together', 'split', 'needs_decision'].includes(value.decision), 'Invalid feature analysis decision.')
  for (const key of ['reason', 'baseRole']) assert(typeof value[key] === 'string' && value[key].trim(), 'Missing analysis ' + key)
  for (const key of ['evidence', 'integrationOrder', 'risks', 'openQuestions']) assert(Array.isArray(value[key]) && value[key].every(item => typeof item === 'string' && item.trim()), 'Invalid analysis ' + key)
  assert(value.evidence.length > 0 && Array.isArray(value.slices) && Array.isArray(value.waves), 'Analysis requires evidence and a dependency graph.')
  const ids = new Set()
  for (const slice of value.slices) {
    for (const key of ['id','parentFeature','title','branch','startRef','worktree','prTarget']) assert(typeof slice[key] === 'string' && slice[key].trim(), 'Missing slice ' + key)
    for (const key of ['paths','dependsOn','acceptanceCriteria','validation']) assert(Array.isArray(slice[key]) && slice[key].every(item => typeof item === 'string' && item.trim()), 'Invalid slice ' + key)
    assert(!ids.has(slice.id), 'Duplicate analysis slice.'); ids.add(slice.id)
    assert(slice.acceptanceCriteria.length && slice.validation.length, 'Slices require acceptance and validation evidence.')
  }
  const ordered = value.integrationOrder
  assert(ordered.length === ids.size && new Set(ordered).size === ids.size && ordered.every(id => ids.has(id)), 'Integration order must include each slice once.')
  const waves = value.waves.flat()
  assert(value.waves.every(wave => Array.isArray(wave) && wave.length) && waves.length === ids.size && new Set(waves).size === ids.size && waves.every(id => ids.has(id)), 'Waves must include each slice once.')
  for (const slice of value.slices) for (const dependency of slice.dependsOn) {
    assert(ids.has(dependency) && ordered.indexOf(dependency) < ordered.indexOf(slice.id), 'Unknown or cyclic slice dependency.')
    assert(value.waves.findIndex(wave => wave.includes(dependency)) < value.waves.findIndex(wave => wave.includes(slice.id)), 'Dependent slices cannot share a parallel wave.')
  }
  if (value.decision === 'split') assert(ids.size >= 2, 'A split requires at least two coherent slices.')
  if (value.decision === 'keep_together') assert(ids.size === 0, 'Keep-together decisions must not create slices.')
  if (value.decision === 'needs_decision') assert(value.openQuestions.length > 0, 'State the unresolved decision.')
  return value
}

export const featureAnalysisInstructions = 'Return featureAnalysis with decision keep_together, split, or needs_decision; reason, baseRole, source evidence, slices, parallel waves, integrationOrder, risks and openQuestions. Each slice has id, parentFeature, title, paths, dependsOn (slice IDs), branch, startRef, worktree, prTarget, acceptanceCriteria, validation and edits. For decomposition edits=[]; for existing-diff extraction unique whole files can use edits=[] and the host copies the frozen source content. Shared files require dependency-ordered exact before/after text edits per owning slice; the combined result must reproduce the intended source. Never split binaries or mode changes without an explicit supported extraction method. Use the task baseBranch as the root PR target; a dependent PR can target its direct predecessor branch (stacked) or the task baseBranch with an explicit warning that inherited changes remain in its diff. For multiple prerequisites target the task baseBranch and explain inherited cumulative changes; the host creates a reviewed integration base before starting the consumer. Do not propose an empty integration-only PR target. Distinguish the product parent from Git ancestry and PR target. Include a foundation slice when needed. Dependencies must precede consumers in both waves and integrationOrder. For keep_together return empty slices, waves and integrationOrder. Mark future refs as proposed. Do not create worktrees, branches, commits, PRs, file proposals or implementation tasks. No automatic approvals. Missing facts remain explicit. A split into child PRs does not automatically reduce the final base PR diff.'

export function splitCandidate(task,result,stage){
  const assessment=result.splitAssessment
  if(!assessment?.recommended||!assessment.reason?.trim()||!assessment.evidence?.length)return null
  return splitStage(task,stage)
}
export function splitStage(task,stage){
  if(!task.splitPolicy||task.splitParentId||task.profile==='hotfix')return null
  if(stage==='plan'&&['feature','workspace','review-fix','fix-code-review'].includes(task.profile))return 'feature-decompose'
  if(stage==='review'&&task.target==='workspace'&&['feature','workspace','review-fix','fix-code-review','simplify'].includes(task.profile)&&task.plan?.approval)return 'feature-split-prs'
  return null
}
