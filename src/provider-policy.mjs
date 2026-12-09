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

export function validateStageProviders(stages) {
  assert(stages && typeof stages === 'object' && !Array.isArray(stages), 'Configuração de etapas inválida.')
  for (const [stage, provider] of Object.entries(stages)) {
    assert(modelStages.includes(stage) || isSkillStage(stage), 'Etapa de provedor desconhecida.')
    providerName(provider)
  }
  return stages
}

export function providerPolicy(store, input) {
  const stages = validateStageProviders(input.stageProviders ?? {})
  return { provider: providerName(input.provider ?? factoryProvider(store)), stages }
}
