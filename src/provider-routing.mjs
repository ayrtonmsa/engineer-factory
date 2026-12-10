import { assert, digest, now } from './files.mjs'
import { modelStages, PROVIDER_TIERS, cheapestModelForProvider, modelProviderHint } from './model-policy.mjs'
import { factoryRouting, providerName } from './provider-policy.mjs'
import { readiness, readSavedOpenAiCompatible } from '../factory/pilot.mjs'

export { PROVIDER_TIERS, cheapestModelForProvider }
export const ALL_PROVIDERS = ['codex', 'gemini', 'claude', 'openai-compatible']
export const SUBSCRIPTION_PROVIDERS = ['codex', 'gemini', 'claude']
const VALID_REASONING = new Set(['default', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

const STAGE_ROLES = {
  'test-triage': {
    role: 'triage_light',
    tier: 'fast',
    reason: 'Compact failure extraction from deterministic test logs using the lowest-cost fast model.',
  },
  'documentation-check': {
    role: 'light_delivery',
    tier: 'fast',
    reason: 'Lightweight documentation impact check routed to a fast, low-effort tier.',
  },
  documentation: {
    role: 'light_delivery',
    tier: 'fast',
    reason: 'Scoped documentation update routed to a fast, low-effort tier.',
  },
  openapi: {
    role: 'light_delivery',
    tier: 'fast',
    reason: 'OpenAPI reconciliation routed to a fast, low-effort tier.',
  },
  'draft-pr': {
    role: 'light_delivery',
    tier: 'fast',
    reason: 'PR draft generation from structured diff evidence routed to a fast, low-effort tier.',
  },
  'commit-plan': {
    role: 'light_delivery',
    tier: 'fast',
    reason: 'Commit grouping and message planning routed to a fast, low-effort tier.',
  },
  answer: {
    role: 'light_delivery',
    tier: 'fast',
    reason: 'Read-only repository Q&A routed to a fast tier.',
  },
  'backlog-triage': {
    role: 'triage_batch',
    tier: 'standard',
    reason: 'Batch card-to-codebase comparison routed to a balanced workhorse tier.',
  },
  intake: {
    role: 'implementation',
    tier: 'standard',
    reason: 'Feature discovery and scope shaping routed to the primary workhorse tier.',
  },
  execute: {
    role: 'implementation',
    tier: 'standard',
    reason: 'Approved code implementation routed to the primary workhorse tier.',
  },
  remediate: {
    role: 'implementation',
    tier: 'standard',
    reason: 'Targeted finding remediation routed to the primary workhorse tier.',
  },
  simplify: {
    role: 'implementation',
    tier: 'standard',
    reason: 'Behavior-preserving diff simplification routed to the primary workhorse tier.',
  },
  understanding: {
    role: 'implementation',
    tier: 'standard',
    reason: 'Structured delivery explanation routed to the primary workhorse tier.',
  },
  propose: {
    role: 'implementation',
    tier: 'standard',
    reason: 'Project instruction proposals routed to the primary workhorse tier.',
  },
  plan: {
    role: 'planning',
    tier: 'strong',
    reason: 'Architecture and scope planning routed to the strongest reasoning tier.',
  },
  'feature-decompose': {
    role: 'planning',
    tier: 'strong',
    reason: 'Feature decomposition routed to the strongest reasoning tier.',
  },
  'feature-split-prs': {
    role: 'planning',
    tier: 'strong',
    reason: 'PR split planning routed to the strongest reasoning tier.',
  },
  quality: {
    role: 'audit_quality',
    tier: 'standard',
    reason: 'Objective plan and policy audit routed to the standard tier, on an independent provider when available.',
  },
  review: {
    role: 'independent_review',
    tier: 'strong',
    reason: 'Independent behavioral and regression code review routed to a second provider when available.',
  },
}

function tierSpec(provider, tier, localModel = null) {
  if (provider === 'openai-compatible') {
    return { model: localModel || null, reasoning: tier === 'fast' ? 'low' : 'medium' }
  }
  const spec = PROVIDER_TIERS[provider]?.[tier] || PROVIDER_TIERS[provider].standard
  return { model: spec.model, reasoning: spec.reasoning }
}

export async function probeAvailableProviders({ root, cwd, signal, probe = null } = {}) {
  const check = probe || ((provider) => readiness(provider, cwd || root, signal, undefined, root))
  const results = await Promise.all(ALL_PROVIDERS.map(async provider => {
    try {
      const outcome = await check(provider)
      return {
        provider,
        status: outcome?.status === 'ready' ? 'ready' : 'blocked',
        ...(outcome?.version ? { version: String(outcome.version).slice(0, 100) } : {}),
        ...(outcome?.status !== 'ready' && outcome?.reason ? { reason: String(outcome.reason).slice(0, 120) } : {}),
      }
    } catch (error) {
      if (signal?.aborted) throw error
      return { provider, status: 'blocked', reason: 'probe_failed' }
    }
  }))
  return results
}

export function recommendFactoryRouting({ availableProviders = [], preferredProvider = null, localModel = null } = {}) {
  const unique = [...new Set(availableProviders.filter(item => ALL_PROVIDERS.includes(item)))]
  const subscriptions = SUBSCRIPTION_PROVIDERS.filter(item => unique.includes(item))
  const hasLocal = unique.includes('openai-compatible')

  const validPreferred = preferredProvider && ALL_PROVIDERS.includes(preferredProvider) ? preferredProvider : null
  let primary
  if (validPreferred && subscriptions.includes(validPreferred)) {
    primary = validPreferred
  } else if (subscriptions.length) {
    primary = subscriptions[0]
  } else if (hasLocal) {
    primary = 'openai-compatible'
  } else {
    primary = validPreferred || 'codex'
  }

  const otherSubscriptions = subscriptions.filter(item => item !== primary)
  // Order secondary providers to favor cross-family diversity (e.g. Claude for review when primary is Codex/Gemini).
  const preferredReviewOrder = primary === 'claude' ? ['codex', 'gemini'] : ['claude', 'gemini', 'codex']
  const orderedOthers = [...otherSubscriptions].sort(
    (a, b) => preferredReviewOrder.indexOf(a) - preferredReviewOrder.indexOf(b)
  )
  const reviewer = orderedOthers[0] || primary
  const qualityWorker = orderedOthers[1] || primary
  const triageWorker = hasLocal ? 'openai-compatible' : primary

  const stages = {}
  for (const stage of modelStages) {
    const meta = STAGE_ROLES[stage] || {
      role: 'implementation',
      tier: 'standard',
      reason: 'Routed using the default Factory tier.',
    }
    let provider = primary
    let reason = meta.reason
    if (stage === 'test-triage') {
      provider = triageWorker
      reason = hasLocal
        ? 'Local OpenAI-compatible worker handles test failure triage at zero external token cost.'
        : `Cheapest fast model on ${primary} extracts failing test causes without loading raw logs into heavy stages.`
    } else if (stage === 'review') {
      provider = reviewer
      reason = reviewer !== primary
        ? `Cross-model independent Code Review on ${reviewer} (${tierSpec(reviewer, meta.tier, localModel).model || 'default'}) against ${primary} implementation.`
        : `Single-provider Code Review on ${primary} using its strongest reasoning tier.`
    } else if (stage === 'quality' && qualityWorker !== primary) {
      provider = qualityWorker
      reason = `Independent Quality audit on ${qualityWorker} separating audit from ${primary} execution and ${reviewer} review.`
    } else if (stage === 'backlog-triage' && qualityWorker !== primary) {
      provider = qualityWorker
      reason = `Batch backlog triage balanced onto ${qualityWorker} to preserve primary quota.`
    }
    const spec = tierSpec(provider, meta.tier, localModel)
    stages[stage] = {
      provider,
      model: spec.model,
      reasoning: spec.reasoning,
      role: meta.role,
      reason,
    }
  }

  const payload = {
    mode: 'auto',
    defaultProvider: primary,
    availableProviders: unique,
    availableCount: unique.length,
    crossModelReview: reviewer !== primary,
    localTestTriage: hasLocal,
    stages,
  }
  return { ...payload, digest: digest(payload) }
}

export function validateFactoryRouting(input) {
  assert(input && typeof input === 'object' && !Array.isArray(input), 'Configuração de roteamento da Factory inválida.')
  const defaultProvider = providerName(input.defaultProvider)
  const mode = input.mode === 'manual' ? 'manual' : 'auto'
  assert(input.stages && typeof input.stages === 'object' && !Array.isArray(input.stages), 'Informe o mapa de etapas do roteamento.')
  const stages = {}
  for (const [stage, entry] of Object.entries(input.stages)) {
    assert(modelStages.includes(stage), 'Etapa desconhecida no roteamento da Factory: ' + stage)
    assert(entry && typeof entry === 'object' && !Array.isArray(entry), 'Configuração inválida para a etapa ' + stage)
    const provider = providerName(entry.provider)
    const model = entry.model === null || entry.model === undefined || entry.model === '' ? null : String(entry.model).trim()
    assert(model === null || /^[a-zA-Z0-9._:/-]{1,120}$/.test(model), 'Modelo inválido para a etapa ' + stage)
    const hint = modelProviderHint(model)
    assert(!hint || provider === 'openai-compatible' || hint === provider, 'O modelo ' + model + ' não pertence ao provider ' + provider + ' na etapa ' + stage)
    const reasoning = entry.reasoning ? String(entry.reasoning).trim() : 'default'
    assert(VALID_REASONING.has(reasoning), 'Effort inválido para a etapa ' + stage)
    stages[stage] = {
      provider,
      model,
      reasoning,
      ...(entry.role ? { role: String(entry.role).slice(0, 60) } : {}),
      ...(entry.reason ? { reason: String(entry.reason).slice(0, 300) } : {}),
    }
  }
  const availableProviders = Array.isArray(input.availableProviders)
    ? [...new Set(input.availableProviders.filter(item => ALL_PROVIDERS.includes(item)))]
    : []
  return {
    mode,
    defaultProvider,
    availableProviders,
    stages,
  }
}

export function readFactoryRouting(store) {
  return factoryRouting(store)
}

export function saveFactoryRouting(store, input) {
  const validated = validateFactoryRouting(input)
  const record = {
    id: 'routing',
    ...validated,
    updatedAt: now(),
  }
  store.put('settings', { id: 'provider', provider: validated.defaultProvider })
  return store.put('settings', record)
}

export function clearFactoryRouting(store) {
  const record = { id: 'routing', mode: 'manual', defaultProvider: null, availableProviders: [], stages: {}, updatedAt: now() }
  store.put('settings', record)
  return null
}

export async function previewFactoryRouting(store, root, input = {}, { cwd, signal, probe = null } = {}) {
  const detected = Array.isArray(input.providers)
    ? ALL_PROVIDERS.map(provider => ({
        provider,
        status: input.providers.includes(provider) ? 'ready' : 'blocked',
        ...(input.providers.includes(provider) ? {} : { reason: 'excluded_in_preview' }),
      }))
    : await probeAvailableProviders({ root, cwd, signal, probe })
  const ready = detected.filter(item => item.status === 'ready').map(item => item.provider)
  const savedLocal = readSavedOpenAiCompatible(root)
  let currentProvider = null
  try { currentProvider = store.get('settings', 'provider').provider } catch {}
  const preferredProvider = input.preferredProvider || currentProvider || null
  const plan = recommendFactoryRouting({
    availableProviders: ready,
    preferredProvider,
    localModel: savedLocal?.model || process.env.ENGINEER_FACTORY_OPENAI_MODEL || null,
  })
  return {
    detected,
    ...plan,
    analyzedAt: now(),
  }
}
