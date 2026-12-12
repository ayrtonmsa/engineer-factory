import { assert } from './files.mjs'
import { isSkillStage } from './custom-activities.mjs'
import { modelStages } from './model-policy.mjs'
import { openaiCompatibleTarget } from '../factory/pilot.mjs'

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
    if (!saved?.stages || (!Object.keys(saved.stages).length && !['primary', 'mixed'].includes(saved.mode))) return null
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

export function withStageProviders(policy, overrides) {
  const stages = validateStageProviders({ ...policy.stages, ...validateStageProviders(overrides) })
  const { stageDefaults: defaults, ...base } = policy
  const stageDefaults = Object.fromEntries(Object.entries(defaults || {}).filter(([stage, spec]) =>
    !overrides[stage] || overrides[stage] === spec.provider))
  return { ...base, stages, ...(Object.keys(stageDefaults).length ? { stageDefaults } : {}) }
}

export function providerPolicy(store, input = {}, routing = store ? factoryRouting(store) : null) {
  const explicitProvider = input.provider !== undefined && input.provider !== null
  const explicitStages = input.stageProviders !== undefined && input.stageProviders !== null
  const inheritRouting = Boolean(routing && (!explicitProvider || input.useFactoryRouting === true))
  const provider = providerName(input.provider ?? (inheritRouting ? routing.defaultProvider : null) ?? factoryProvider(store))
  const managed = inheritRouting && ['primary', 'mixed'].includes(routing.mode)
  const stages = {}
  const stageDefaults = {}
  if (inheritRouting) {
    for (const stage of managed ? modelStages : Object.keys(routing.stages)) {
      const spec = routing.stages[stage]
      const selected = providerName(spec?.provider ?? routing.defaultProvider)
      if (!managed || selected !== routing.defaultProvider) stages[stage] = selected
      stageDefaults[stage] = {
        provider: selected,
        model: spec?.model || (managed && selected === routing.defaultProvider ? routing.defaultModel || null : null),
        reasoning: spec?.reasoning ?? (managed ? null : 'default'),
      }
    }
  }
  const localModel = openaiCompatibleTarget(store?.root)?.model || null
  return withStageProviders({
    provider, stages, stageDefaults,
    ...(managed ? { primary: { provider: routing.defaultProvider, model: routing.defaultModel || null, reasoning: null } } : {}),
    ...(localModel ? { localModel } : {}),
  }, explicitStages ? input.stageProviders : {})
}
