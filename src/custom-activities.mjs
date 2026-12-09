import { assert } from './files.mjs'
import { skillCatalog } from './inputs.mjs'

export const skillDirectories = ['.codex/skills', '.claude/skills', '.agents/skills', '.gemini/skills', 'skills']

export const builtInCustomStages = [
  { id: 'intake', label: 'Descoberta', mode: 'read', description: 'Explorar escopo, restrições e perguntas antes de planejar.' },
  { id: 'plan', label: 'Planejamento', mode: 'plan', description: 'Definir arquivos, critérios e pedir aprovação humana antes de alterar código.' },
  { id: 'execute', label: 'Implementação', mode: 'write', description: 'Propor alterações de código dentro do plano aprovado.' },
  { id: 'simplify', label: 'Simplificação', mode: 'write', description: 'Propor simplificações preservando comportamento no diff aprovado.' },
  { id: 'documentation-check', label: 'Impacto documental', mode: 'read', description: 'Verificar se o diff exige atualização de OpenAPI ou documentação.' },
  { id: 'openapi', label: 'OpenAPI', mode: 'write', description: 'Propor reconciliação de contratos OpenAPI aprovados.' },
  { id: 'documentation', label: 'Documentação complementar', mode: 'write', description: 'Propor atualização de documentação complementar aprovada.' },
  { id: 'quality', label: 'Qualidade', mode: 'read', description: 'Auditoria objetiva de aderência ao plano e políticas do projeto.' },
  { id: 'review', label: 'Code review', mode: 'read', description: 'Revisão comportamental, regressões e impacto em consumidores.' },
  { id: 'understanding', label: 'Entendimento da entrega', mode: 'read', description: 'Explicar mudanças, decisões, fluxo e validação com evidências.' },
  { id: 'answer', label: 'Investigação', mode: 'read', description: 'Investigar e responder com evidências do código, sem modificar arquivos.' },
  { id: 'draft-pr', label: 'Rascunho de PR', mode: 'read', description: 'Redigir título e descrição de PR sem publicar.' },
  { id: 'feature-decompose', label: 'Divisão da feature', mode: 'read', description: 'Avaliar sub-features e dependências sem alterar código.' },
  { id: 'feature-split-prs', label: 'Divisão em PRs', mode: 'read', description: 'Planejar divisão de um diff existente em PRs menores.' },
]

const builtInById = new Map(builtInCustomStages.map(item => [item.id, item]))
const allowedProviders = new Set(['codex', 'claude', 'gemini', 'openai-compatible'])
const allowedReasonings = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

export function isSkillStage(stage) {
  return typeof stage === 'string' && /^skill:[a-z0-9][a-z0-9-]{0,79}$/.test(stage)
}

export function skillStageName(stage) {
  return isSkillStage(stage) ? stage.slice('skill:'.length) : null
}

export function slugifyActivityId(value) {
  const slug = String(value || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return slug || 'custom-activity'
}

export function resolveCatalogSkill(frozen, nameOrPath) {
  if (!frozen || !nameOrPath) return null
  const catalog = skillCatalog(frozen)
  return catalog.find(item => item.path === nameOrPath || item.name === nameOrPath) || null
}

export function currentCustomStep(task, stage = task?.stage) {
  const steps = task?.customSteps
  if (!Array.isArray(steps) || !steps.length) return null
  const byIndex = steps[task.stageIndex]
  if (byIndex && (!stage || byIndex.stage === stage)) return byIndex
  return steps.find(step => step.stage === stage) || null
}

export function isCustomWriteStage(task, stage = task?.stage) {
  return Boolean(isSkillStage(stage) && currentCustomStep(task, stage)?.mode === 'write')
}

export function isCustomReadStage(task, stage = task?.stage) {
  return Boolean(isSkillStage(stage) && !isCustomWriteStage(task, stage))
}

export function validateCustomActivity(raw, catalog = null) {
  assert(raw && typeof raw === 'object' && !Array.isArray(raw), 'Definição de atividade customizada inválida.')
  const label = String(raw.label || '').trim()
  assert(label && label.length <= 80, 'Informe um nome (até 80 caracteres) para a atividade customizada.')
  const id = raw.id ? String(raw.id).trim() : slugifyActivityId(label)
  assert(/^[a-z0-9][a-z0-9-]{0,63}$/.test(id), 'ID inválido para atividade customizada. Use letras minúsculas, números e hífen.')
  const description = String(raw.description || '').trim().slice(0, 300)
  assert(Array.isArray(raw.steps) && raw.steps.length >= 1 && raw.steps.length <= 15, 'A atividade customizada precisa ter entre 1 e 15 etapas.')

  const byName = Array.isArray(catalog) ? new Map(catalog.map(item => [item.name, item])) : null
  const steps = raw.steps.map(entry => {
    const step = typeof entry === 'string' ? { stage: entry } : entry
    assert(step && typeof step === 'object', 'Etapa inválida na atividade customizada.')
    const stage = String(step.stage || '').trim()
    const provider = step.provider ? String(step.provider).trim() : null
    assert(!provider || allowedProviders.has(provider), 'Provedor inválido na etapa: ' + provider)
    const model = step.model ? String(step.model).trim() : null
    assert(!model || /^[a-zA-Z0-9._:/-]{1,100}$/.test(model), 'Modelo inválido na etapa: ' + model)
    const reasoning = step.reasoning ? String(step.reasoning).trim() : null
    assert(!reasoning || allowedReasonings.has(reasoning), 'Nível de esforço inválido na etapa: ' + reasoning)
    const runtime = {
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(reasoning ? { reasoning } : {}),
    }

    if (builtInById.has(stage)) {
      const builtIn = builtInById.get(stage)
      return {
        stage,
        label: String(step.label || builtIn.label).trim().slice(0, 80) || builtIn.label,
        mode: builtIn.mode,
        ...runtime,
      }
    }

    assert(isSkillStage(stage), 'Etapa desconhecida na atividade customizada: ' + stage)
    const skillName = skillStageName(stage)
    const found = byName?.get(skillName) || null
    const mode = step.mode ? String(step.mode).trim() : (found?.access === 'workspace-write' ? 'write' : 'read')
    assert(['read', 'write'].includes(mode), 'Modo da etapa de skill deve ser read ou write.')
    const skillPath = step.skillPath ? String(step.skillPath).trim() : (found?.path || null)
    if (skillPath) {
      assert(/^(?:\.(?:codex|claude|agents|gemini)\/skills|skills)\/[a-z0-9][a-z0-9-]*\/SKILL\.md$/.test(skillPath), 'Caminho de skill inválido: ' + skillPath)
    }
    return {
      stage,
      label: String(step.label || found?.label || skillName).trim().slice(0, 80) || skillName,
      mode,
      skillName,
      ...(skillPath ? { skillPath } : {}),
      ...runtime,
    }
  })

  const hasPlan = steps.some(step => step.stage === 'plan')
  const hasWrite = steps.some(step => step.mode === 'write')
  const target = raw.target ? String(raw.target).trim() : (hasPlan || hasWrite ? 'workspace' : 'read')
  assert(['read', 'workspace'].includes(target), 'Destino da atividade customizada deve ser read ou workspace.')

  if (target === 'read') {
    assert(!hasPlan && !hasWrite && !steps.some(step => step.stage === 'documentation-check'),
      'Atividades somente leitura não podem incluir plan, documentation-check ou etapas de escrita.')
  } else {
    let seenPlan = false
    for (const step of steps) {
      if (step.stage === 'plan') seenPlan = true
      if (step.mode === 'write' || step.stage === 'documentation-check') {
        assert(seenPlan, 'Atividades com etapas de escrita precisam incluir a etapa plan (com aprovação humana) antes da primeira alteração.')
      }
    }
  }

  return { id, label, description, target, steps }
}

export function validateCustomActivities(list, catalog = null) {
  if (list === undefined || list === null) return []
  assert(Array.isArray(list) && list.length <= 40, 'O projeto suporta até 40 atividades customizadas.')
  const seen = new Set()
  return list.map(item => {
    const valid = validateCustomActivity(item, catalog)
    assert(!seen.has(valid.id), 'Já existe uma atividade customizada com o ID: ' + valid.id)
    seen.add(valid.id)
    return valid
  })
}

export function customActivityFromSkill(skillEntry, options = {}) {
  assert(skillEntry && typeof skillEntry.name === 'string' && skillEntry.path, 'Selecione uma skill válida do projeto.')
  const mode = options.mode === 'write' || options.mode === 'read'
    ? options.mode
    : (skillEntry.access === 'workspace-write' ? 'write' : 'read')
  const id = options.id || slugifyActivityId('skill-' + skillEntry.name)
  const label = String(options.label || skillEntry.label || skillEntry.name).trim().slice(0, 80)
  const description = String(options.description || skillEntry.description || (
    mode === 'write'
      ? `Planejar, aplicar propostas da skill ${skillEntry.name} com aprovação humana e revisar.`
      : `Executar a skill ${skillEntry.name} em modo somente leitura.`
  )).trim().slice(0, 300)
  const skillStep = {
    stage: 'skill:' + skillEntry.name,
    label,
    mode,
    skillName: skillEntry.name,
    skillPath: skillEntry.path,
  }
  const steps = mode === 'write'
    ? [
        { stage: 'plan', label: 'Planejamento', mode: 'plan' },
        skillStep,
        ...(options.includeReview !== false ? [{ stage: 'review', label: 'Code review', mode: 'read' }] : []),
      ]
    : [skillStep]
  return validateCustomActivity({ id, label, description, target: mode === 'write' ? 'workspace' : 'read', steps }, [skillEntry])
}
