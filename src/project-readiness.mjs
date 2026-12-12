import { isSkillStage } from './custom-activities.mjs'
import { skillPath as resolveSkillPath } from './skill-paths.mjs'
import { skillCatalog } from './inputs.mjs'
import { contextRecipe } from './agent-context.mjs'
import { selectedPrTemplate } from './pr-template.mjs'
import { snapshot, checkoutReference, defaultStageSkills, instructionPathKey } from './projects.mjs'
import { preparationInventory } from './preparation-inventory.mjs'
import { profiles } from './profiles.mjs'

// Checks availability in the configured source, not provider execution or project CI.
export function projectReadiness(project, includeInventory = false, repository = checkoutReference(project.repository)) {
  let frozen, sourceError = null
  try { frozen = snapshot(project, true) } catch { sourceError = 'Não foi possível ler a fonte de instruções. Confira a pasta, a referência e os arquivos selecionados.' }
  const files = new Set((frozen?.files || []).filter(file => file.content.trim()).map(file => file.path))
  const missingInstructions = [...new Set([project.entryInstruction, ...(project.requiredInstructionPaths || [])])]
    .filter(path => path && !files.has(instructionPathKey(project, path)))
  const prBinding = project.skills?.['draft-pr'] || 'repo-pr-write'
  const prPath = frozen && resolveSkillPath(frozen.files, prBinding)
  const prSkill = frozen?.files.find(file => file.path === prPath)
  let prTemplate = null, prTemplateError = null
  if (prSkill) {
    try { prTemplate = selectedPrTemplate(frozen,prSkill)?.path || null }
    catch (error) { prTemplateError = error.message }
  }
  const activities = profiles.map(profile => {
    const stages = [...profile.stages]
    if (profile.target === 'workspace') stages.push('simplify', 'understanding')
    if (profile.id === 'feature' && files.has(resolveSkillPath(files,'repo-feature-brainstorm'))) stages.push('intake')
    const missing = []
    for (const stage of new Set(stages)) {
      if (['onboarding','backlog-triage'].includes(profile.id)) continue
      const skill = profile.id === 'simplify' && stage === 'execute' ? project.skills?.simplify || defaultStageSkills.simplify : project.skills?.[stage] || defaultStageSkills[stage]
      if (!skill) { missing.push({ stage, skill:null, message:`Configure a skill da etapa ${stage} em Skills por etapa.` }); continue }
      const path = resolveSkillPath(files, skill)
      if (!files.has(path)) missing.push({ stage, skill, path, message:`Falta ${skill} na fonte selecionada.` })
    }
    const configuration = [...(sourceError ? [sourceError] : []), ...(!repository ? ['Confira a pasta do repositório Git.'] : []), ...(profile.id === 'onboarding' ? [] : missingInstructions.map(path => 'Falta o arquivo de instruções '+path))]
    if (profile.id==='pr-draft' && prTemplateError) configuration.push(prTemplateError)
    return { id:profile.id, label:profile.label, available:!missing.length&&!configuration.length, missing, configuration }
  })
  const catalog = frozen ? skillCatalog(frozen) : []
  const customActivities = (project.customActivities || []).map(activity => {
    const missing = []
    for (const step of activity.steps) {
      if (isSkillStage(step.stage)) {
        const match = (step.skillPath && catalog.find(item => item.path === step.skillPath)) || catalog.find(item => item.name === step.skillName)
        if (!match || !files.has(match.path)) missing.push({ stage: step.stage, skill: step.skillName, path: step.skillPath || null, message: `Falta a skill ${step.skillName} na fonte selecionada.` })
      } else {
        const skill = project.skills?.[step.stage] || defaultStageSkills[step.stage]
        if (!skill) continue
        const path = resolveSkillPath(files, skill)
        if (!files.has(path)) missing.push({ stage: step.stage, skill, path, message: `Falta ${skill} na fonte selecionada.` })
      }
    }
    const configuration = [...(sourceError ? [sourceError] : []), ...(!repository ? ['Confira a pasta do repositório Git.'] : []), ...missingInstructions.map(path => 'Falta o arquivo de instruções ' + path)]
    return { id: activity.id, label: activity.label, target: activity.target, steps: activity.steps, available: !missing.length && !configuration.length, missing, configuration }
  })
  const contextBuilder = includeInventory && frozen && contextRecipe(frozen)
  return { ...(contextBuilder && {contextBuilder:{digest:contextBuilder.digest}}), source:project.instructionsRoot, ref:project.instructionsRef||null, revision:frozen?.revision||null, sourceError, activities, customActivities, ...(includeInventory && prSkill && {prTemplate,prTemplateError}),
    ...(includeInventory && frozen ? { inventory: preparationInventory(project, frozen) } : {}),
    note:'Conferência local da fonte selecionada. Conexões usam o último estado conhecido; autenticação, execução real e validações do projeto precisam de evidência própria.' }
}
