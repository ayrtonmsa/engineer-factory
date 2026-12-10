import { assert, now } from './files.mjs'
import { isTestPath } from './documentation.mjs'

export function isDocPath(path) {
  return /(?:^|\/)(?:README|CHANGELOG|CONTRIBUTING|LICENSE)(?:\.[^/]+)?$/i.test(path) || /\.(?:md|mdx|txt|rst)$/i.test(path)
}

const stageReasons = {
  test_only: {
    simplify: { recommended: false, reason: 'Apenas arquivos de teste no plano.', reasonEn: 'Plan only edits test files.' },
    'documentation-check': { recommended: false, reason: 'Nenhum arquivo de produção ou contrato alterado; documentação não aplicável.', reasonEn: 'No production or contract files changed; documentation not applicable.' },
    quality: { recommended: false, reason: 'Em mudanças só de testes, o Code review já valida asserções e cobertura sem duplicar etapa.', reasonEn: 'For test-only changes, Code review covers assertions and regressions without duplicating stages.' },
    review: { recommended: true, reason: 'Valida qualidade das asserções e regressões nos testes.', reasonEn: 'Validates test assertions and regression coverage.' },
    understanding: { recommended: false, reason: 'Sem alteração de fluxo de produção para documentar no resumo final.', reasonEn: 'No production flow changed to document in the final summary.' },
  },
  docs_only: {
    simplify: { recommended: false, reason: 'Apenas arquivos de documentação/Markdown.', reasonEn: 'Documentation/Markdown files only.' },
    'documentation-check': { recommended: false, reason: 'Alteração já restrita à documentação sem impacto em OpenAPI.', reasonEn: 'Change is already documentation-only with no OpenAPI impact.' },
    quality: { recommended: false, reason: 'Uma revisão única é suficiente para alteração puramente documental.', reasonEn: 'A single review pass is sufficient for documentation-only changes.' },
    review: { recommended: true, reason: 'Confere precisão, consistência e referências da documentação.', reasonEn: 'Checks documentation accuracy, consistency and references.' },
    understanding: { recommended: false, reason: 'Sem alteração de código de produção.', reasonEn: 'No production code changed.' },
  },
  standard: {
    simplify: { recommended: true, reason: 'Avalia simplificações preservando comportamento no diff aprovado.', reasonEn: 'Assesses behavior-preserving simplifications on the approved diff.' },
    'documentation-check': { recommended: true, reason: 'Verifica impacto em OpenAPI e documentação operacional.', reasonEn: 'Checks OpenAPI and operational documentation impact.' },
    quality: { recommended: true, reason: 'Auditoria objetiva de aderência ao plano e políticas do projeto.', reasonEn: 'Objective audit of plan and project-policy adherence.' },
    review: { recommended: true, reason: 'Revisão independente de comportamento, regressões e consumidores.', reasonEn: 'Independent behavioral, regression and consumer review.' },
    understanding: { recommended: true, reason: 'Gera explicação estruturada da entrega para manutenção.', reasonEn: 'Produces a structured delivery explanation for maintenance.' },
  },
}

const classificationLabels = {
  test_only: { pt: 'Somente testes', en: 'Test-only change' },
  docs_only: { pt: 'Somente documentação', en: 'Documentation-only change' },
  standard: { pt: 'Fluxo completo de produção', en: 'Full production pipeline' },
}

export function recommendStageRoute(task, plan = task?.plan) {
  if (!task || task.target !== 'workspace' || task.profile === 'custom' || !plan || !Array.isArray(task.stages)) return null
  const execIndex = task.stages.indexOf('execute')
  if (execIndex < 0) return null
  const originalStages = task.stages.slice(execIndex + 1)
  if (!originalStages.length) return null

  const paths = plan.paths || []
  const doc = plan.documentation
  const external = plan.externalArtifacts || []
  const risk = task.risk || 'yellow'

  const testOnly = paths.length > 0 && paths.every(isTestPath) &&
    doc?.openApi?.status === 'not_applicable' && doc?.other?.status === 'not_applicable' && !external.length
  const docsOnly = !testOnly && paths.length > 0 && paths.every(isDocPath) &&
    doc?.openApi?.status !== 'required' && !external.length

  const classification = testOnly ? 'test_only' : docsOnly ? 'docs_only' : 'standard'
  const rules = stageReasons[classification]
  const details = originalStages.map(stage => {
    const info = rules[stage] || { recommended: true, reason: 'Etapa prevista pelo perfil.', reasonEn: 'Stage included by profile.' }
    const recommended = classification === 'test_only' && stage === 'quality' && risk === 'red' ? true : info.recommended
    return { stage, recommended, reason: info.reason, reasonEn: info.reasonEn }
  })

  // Guarantee at least one review/verification stage is recommended when available
  if (!details.some(item => item.recommended)) {
    const fallback = details.find(item => ['review', 'quality'].includes(item.stage)) || details[0]
    if (fallback) fallback.recommended = true
  }

  const lintBeforeReview = classification === 'docs_only' ? false : task.lintBeforeReview !== false
  const hasIsolatedTests = Boolean(task.project?.testRecipes?.isolated)
  const testBeforeReview = classification === 'docs_only' ? false : hasIsolatedTests && task.testBeforeReview !== false
  return {
    classification,
    label: classificationLabels[classification].pt,
    labelEn: classificationLabels[classification].en,
    originalStages,
    recommendedStages: details.filter(item => item.recommended).map(item => item.stage),
    skippedStages: details.filter(item => !item.recommended).map(item => item.stage),
    lintBeforeReview,
    testBeforeReview,
    details,
  }
}

export function applyApprovedStageSelection(task, selection) {
  if (!selection || typeof selection !== 'object') return null
  const hasStages = selection.useRecommended === true || Array.isArray(selection.selectedStages)
  const hasLint = typeof selection.lintBeforeReview === 'boolean'
  const hasTests = typeof selection.testBeforeReview === 'boolean'
  if (!hasStages && !hasLint && !hasTests) return null

  const route = task.recommendedStageRoute || recommendStageRoute(task)
  if (!route) return null

  const execIndex = task.stages.indexOf('execute')
  const prefix = task.stages.slice(0, execIndex + 1)
  const allowed = route.originalStages
  const requested = selection.useRecommended === true
    ? route.recommendedStages
    : Array.isArray(selection.selectedStages)
      ? selection.selectedStages
      : allowed

  assert(Array.isArray(requested), 'Seleção de etapas inválida.')
  for (const stage of requested) {
    assert(allowed.includes(stage), 'Etapa não permitida após a implementação neste perfil: ' + stage)
  }
  const ordered = allowed.filter(stage => requested.includes(stage))
  assert(ordered.length >= 1, 'Selecione ao menos uma etapa de verificação após a implementação.')

  task.stages = [...prefix, ...ordered]
  if (hasLint) task.lintBeforeReview = selection.lintBeforeReview
  else if (selection.useRecommended === true) task.lintBeforeReview = route.lintBeforeReview
  if (hasTests) task.testBeforeReview = selection.testBeforeReview && Boolean(task.project?.testRecipes?.isolated)
  else if (selection.useRecommended === true) task.testBeforeReview = route.testBeforeReview

  const skippedStages = allowed.filter(stage => !ordered.includes(stage))
  task.stageSelection = {
    classification: route.classification,
    originalStages: allowed,
    selectedStages: ordered,
    skippedStages,
    lintBeforeReview: task.lintBeforeReview !== false,
    testBeforeReview: Boolean(task.testBeforeReview && task.project?.testRecipes?.isolated),
    escalated: false,
    decidedAt: now(),
  }
  return task.stageSelection
}

export function checkAppliedDiffEscalation(task, appliedPaths = []) {
  const selection = task.stageSelection
  if (!selection || selection.escalated || !appliedPaths.length) return null
  if (!['test_only', 'docs_only'].includes(selection.classification)) {
    return selection.skippedStages.length ? { escalated: false, skippedStages: selection.skippedStages } : null
  }

  const unexpectedPaths = selection.classification === 'test_only'
    ? appliedPaths.filter(path => !isTestPath(path))
    : appliedPaths.filter(path => !isDocPath(path))

  if (!unexpectedPaths.length) {
    return selection.skippedStages.length ? { escalated: false, skippedStages: selection.skippedStages } : null
  }

  const execIndex = task.stages.indexOf('execute')
  const prefix = task.stages.slice(0, execIndex + 1)
  const currentPost = new Set(task.stages.slice(execIndex + 1))
  const mustRestore = ['documentation-check', 'quality', 'review'].filter(
    stage => selection.originalStages.includes(stage) && !currentPost.has(stage)
  )
  const nextPost = selection.originalStages.filter(stage => currentPost.has(stage) || mustRestore.includes(stage))
  task.stages = [...prefix, ...nextPost]
  selection.escalated = true
  selection.unexpectedPaths = unexpectedPaths
  selection.restoredStages = mustRestore
  selection.selectedStages = nextPost
  selection.skippedStages = selection.originalStages.filter(stage => !nextPost.includes(stage))
  if (selection.classification === 'docs_only') {
    task.lintBeforeReview = true
    if (task.project?.testRecipes?.isolated) task.testBeforeReview = true
  }

  return {
    escalated: true,
    classification: selection.classification,
    unexpectedPaths,
    restoredStages: mustRestore,
  }
}
