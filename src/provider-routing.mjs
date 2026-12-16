import { assert, digest, now } from './files.mjs'
import { modelStages, PROVIDER_TIERS, cheapestModelForProvider, modelProviderHint, stagePolicy, nativeEffort, reasoningEfforts } from './model-policy.mjs'
import { factoryProvider, factoryRouting, providerName, providerPolicy } from './provider-policy.mjs'
import { readiness, openaiCompatibleTarget } from '../factory/pilot.mjs'

export { PROVIDER_TIERS, cheapestModelForProvider }
export const ALL_PROVIDERS = ['codex', 'gemini', 'claude', 'openai-compatible']
export const SUBSCRIPTION_PROVIDERS = ['codex', 'gemini', 'claude']
const VALID_REASONING = new Set(['auto', 'default', ...reasoningEfforts])

const STAGE_ROLES = {
  'test-triage': {
    role: 'triage_light',
    tier: 'fast',
    reason: 'Compact failure extraction from deterministic test logs using low effort.',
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

export async function probeAvailableProviders({ root, cwd, signal, probe = null, local, required = ALL_PROVIDERS } = {}) {
  const check = probe || ((provider, connection) => readiness(provider, cwd || root, signal, undefined, root, connection))
  const results = await Promise.all(ALL_PROVIDERS.filter(provider => required.includes(provider)).map(async provider => {
    let session
    try {
      let connection
      if (provider === 'codex' && local) {
        session = local.prepareCodex()
        connection = { env: session.env, fileAuth: local.settings().codex.mode === 'local' }
      }
      const outcome = await check(provider, connection)
      return {
        provider,
        status: outcome?.status === 'ready' ? 'ready' : 'blocked',
        ...(outcome?.status==='blocked' && Number.isFinite(Date.parse(outcome.resetsAt)) ? {resetsAt:new Date(outcome.resetsAt).toISOString()} : {}),
        ...(outcome?.version ? { version: String(outcome.version).slice(0, 100) } : {}),
        ...(outcome?.status !== 'ready' && outcome?.reason ? { reason: String(outcome.reason).slice(0, 120) } : {}),
      }
    } catch (error) {
      if (signal?.aborted) throw error
      return { provider, status: 'blocked', reason: 'probe_failed' }
    } finally {
      session?.cleanup()
    }
  }))
  return results
}

export function recommendFactoryRouting({ availableProviders = [], preferredProvider = null, localModel = null } = {}) {
  const unique = [...new Set(availableProviders.filter(item => ALL_PROVIDERS.includes(item)))]
  const subscriptions = SUBSCRIPTION_PROVIDERS.filter(item => unique.includes(item))
  const hasLocal = unique.includes('openai-compatible')

  const primary = preferredProvider == null
    ? subscriptions[0] || (hasLocal ? 'openai-compatible' : 'codex')
    : providerName(preferredProvider)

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
        ? 'The configured compatible endpoint handles test failure triage.'
        : `Low-effort triage on ${primary} extracts failure causes from compact evidence.`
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

function routingModel(value, provider) {
  if (value == null || value === '') return null
  assert(typeof value === 'string' && /^[a-zA-Z0-9._:/-]{1,120}$/.test(value.trim()), 'Invalid routing model ID.')
  const model = value.trim()
  const hint = modelProviderHint(model)
  assert(!hint || provider === 'openai-compatible' || hint === provider, 'Model does not belong to provider ' + provider)
  return model
}

export function validateFactoryRouting(input) {
  assert(input && typeof input === 'object' && !Array.isArray(input), 'Configuração de roteamento da Factory inválida.')
  const defaultProvider = providerName(input.defaultProvider)
  const mode = input.mode ?? 'manual'
  assert(['primary', 'mixed', 'manual', 'auto'].includes(mode), 'Invalid routing mode.')
  const managed = mode === 'primary' || mode === 'mixed'
  const defaultModel = routingModel(input.defaultModel, defaultProvider)
  assert(managed || !defaultModel, 'A primary model requires primary or mixed routing.')
  const entries = input.stages === undefined && managed ? {} : input.stages
  assert(entries && typeof entries === 'object' && !Array.isArray(entries), 'Invalid routing stages.')
  const stages = {}
  for (const [stage, entry] of Object.entries(entries)) {
    assert(modelStages.includes(stage), 'Etapa desconhecida no roteamento da Factory: ' + stage)
    assert(entry && typeof entry === 'object' && !Array.isArray(entry), 'Configuração inválida para a etapa ' + stage)
    const provider = providerName(entry.provider ?? (managed ? defaultProvider : undefined))
    const model = routingModel(entry.model, provider)
    assert(mode !== 'primary' || (provider === defaultProvider && !model), 'Primary routing only accepts effort overrides.')
    const reasoning = entry.reasoning ?? (managed ? 'auto' : 'default')
    assert(VALID_REASONING.has(reasoning), 'Effort inválido para a etapa ' + stage)
    stages[stage] = {
      provider,
      model,
      ...(!managed || entry.reasoning != null ? { reasoning } : {}),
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
    ...(managed ? { defaultModel } : {}),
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
  return saveFactoryProvider(store, validated.defaultProvider, record)
}

export function saveFactoryProvider(store, value, routing = null) {
  const provider = providerName(value)
  const previous = factoryProvider(store)
  const saved = store.put('settings', { id: 'provider', provider })
  try {
    if (routing) return store.put('settings', routing)
    clearFactoryRouting(store)
    return saved
  } catch (error) {
    store.put('settings', { id: 'provider', provider: previous })
    throw error
  }
}

export function clearFactoryRouting(store) {
  const record = { id: 'routing', mode: 'manual', defaultProvider: null, availableProviders: [], stages: {}, updatedAt: now() }
  store.put('settings', record)
  return null
}

export async function previewFactoryRouting(store, root, input = {}, { cwd, signal, probe = null, local } = {}) {
  const detected = Array.isArray(input.providers)
    ? ALL_PROVIDERS.map(provider => ({
        provider,
        status: input.providers.includes(provider) ? 'ready' : 'blocked',
        ...(input.providers.includes(provider) ? {} : { reason: 'excluded_in_preview' }),
      }))
    : await probeAvailableProviders({ root, cwd, signal, probe, local })
  const ready = detected.filter(item => item.status === 'ready').map(item => item.provider)
  const current = factoryRouting(store)
  const defaultProvider = providerName(input.defaultProvider ?? input.preferredProvider ?? current?.defaultProvider ?? factoryProvider(store))
  const mode = input.mode ?? 'primary'
  assert(input.defaultProvider == null || input.preferredProvider == null || input.defaultProvider === input.preferredProvider, 'Conflicting primary providers.')
  assert(mode !== 'auto' || (input.stages === undefined && input.defaultModel === undefined), 'Automatic suggestions do not accept stage overrides.')
  const suggestion = mode === 'auto' ? recommendFactoryRouting({
    availableProviders: ready, preferredProvider: defaultProvider, localModel: openaiCompatibleTarget(root)?.model,
  }) : null
  const plan = validateFactoryRouting(suggestion || {
    mode, defaultProvider, defaultModel: input.defaultModel, stages: input.stages, availableProviders: ready,
  })
  const policy = providerPolicy(store, {}, plan)
  const effectiveStages = Object.fromEntries(modelStages.map(stage => {
    const { provider, model, reasoning, source } = stagePolicy({ providerPolicy: policy, automaticRouting: true, reasoning: 'auto' }, stage)
    return [stage, { provider, model, reasoning, source, appliedReasoning: nativeEffort(provider, reasoning), available: ready.includes(provider) }]
  }))
  const payload = {
    ...plan, detected, availableCount: ready.length, effectiveStages,
    crossModelReview: effectiveStages.review.provider !== defaultProvider,
    localTestTriage: effectiveStages['test-triage'].provider === 'openai-compatible',
  }
  return { ...payload, analyzedAt: now(), digest: digest(payload) }
}
