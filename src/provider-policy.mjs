import { assert } from './files.mjs'
import { isSkillStage } from './custom-activities.mjs'
import { modelStages } from './model-policy.mjs'

export function providerName(value) {
  assert(['codex', 'claude', 'gemini', 'openai-compatible'].includes(value), 'Selecione Codex, Claude, Gemini ou OpenAI-compatible.')
  return value
}

export function factoryProvider(store) {
  try { return providerName(store.get('settings', 'provider').provider) }
  catch (error) { if (error.code !== 'ENOENT') throw error; return 'codex' }
}

export function factoryRouting(store) {
  try {
    const saved = store.get('settings', 'routing')
    if (!saved || !saved.stages || !Object.keys(saved.stages).length) return null
    return saved
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

export function validateStageProviders(stages) {
  assert(stages && typeof stages === 'object' && !Array.isArray(stages), 'Configuração de etapas inválida.')
  for (const [stage, provider] of Object.entries(stages)) {
    assert(modelStages.includes(stage) || isSkillStage(stage), 'Etapa de provedor desconhecida.')
    providerName(provider)
  }
  return stages
}

export function providerPolicy(store, input = {}) {
  const routing = store ? factoryRouting(store) : null
  const explicitProvider = input.provider !== undefined && input.provider !== null
  const explicitStages = input.stageProviders !== undefined && input.stageProviders !== null
  const inheritRouting = Boolean(routing && (!explicitProvider || input.useFactoryRouting === true))
  const routedStageProviders = inheritRouting
    ? Object.fromEntries(Object.entries(routing.stages).map(([stage, spec]) => [stage, providerName(spec.provider)]))
    : {}
  const stageDefaults = inheritRouting
    ? Object.fromEntries(Object.entries(routing.stages).map(([stage, spec]) => [stage, {
        provider: providerName(spec.provider),
        model: spec.model ?? null,
        reasoning: spec.reasoning || 'default',
      }]))
    : {}
  const overrides = explicitStages ? validateStageProviders(input.stageProviders) : {}
  const stages = validateStageProviders({ ...routedStageProviders, ...overrides })
  // If an explicit stage provider override replaces a routed stage with a different provider, drop its stale routed model.
  for (const [stage, provider] of Object.entries(overrides)) {
    if (stageDefaults[stage] && stageDefaults[stage].provider !== provider) delete stageDefaults[stage]
  }
  const provider = providerName(input.provider ?? (inheritRouting ? routing.defaultProvider : null) ?? factoryProvider(store))
  return {
    provider,
    stages,
    ...(Object.keys(stageDefaults).length ? { stageDefaults } : {}),
  }
}
