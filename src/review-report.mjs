import { assert, digest, now, workspaceDigest } from './files.mjs'
import { normalizeLocale } from './locale.mjs'
import { focusedTestRecipeDigest, hasMatchingRecipeFiles, matchesAttemptTarget, matchesRecipeDigest, mergeOnlyRecipe, recipeModes, validationScope } from './focused-tests.mjs'

export const isReadOnlyReview = task => task.target === 'read' && ['code-review', 'audit'].includes(task.profile)

export function findingDetails(finding, locale = 'pt-BR') {
  const en = normalizeLocale(locale) === 'en'
  return {
    location: finding.location?.trim() || (en ? 'Location not recorded in this format. Check the evidence below.' : 'Local não registrado neste formato. Consulte as evidências abaixo.'),
    reason: finding.reason?.trim() || (en ? 'Detailed reason not recorded in this format. Check the stage summary and evidence.' : 'Motivo detalhado não registrado neste formato. Consulte o resumo da etapa e as evidências.'),
    reproduction: finding.reproduction?.trim() || (en ? 'Reproduction procedure not recorded. No runtime execution is evidenced for this finding.' : 'Procedimento de reprodução não registrado. Não há comprovação de execução neste apontamento.'),
    resolution: finding.recommendation,
    prComment: finding.prComment?.trim() || `${finding.title}\n\n${finding.recommendation}`,
  }
}

export const attributionLabels = { introduced: 'Introduzido pelo PR', amplified: 'Impacto agravado pelo PR', preexisting: 'Preexistente', uncertain: 'A confirmar' }
export const attributionLabelsEn = { introduced: 'Introduced by PR', amplified: 'Amplified by PR', preexisting: 'Pre-existing', uncertain: 'Needs confirmation' }

export const findingGroups = {
  pr: 'Problemas introduzidos ou agravados pelo PR', debt: 'Pendências para débito técnico',
  uncertain: 'Relação com o PR a confirmar', historical: 'Apontamentos sem comparação registrada',
}
export const findingGroupsEn = {
  pr: 'Issues introduced or amplified by this PR', debt: 'Pre-existing technical debt',
  uncertain: 'PR relation needs confirmation', historical: 'Findings without base comparison',
}

function groupFor(kind) {
  if (kind === 'introduced' || kind === 'amplified') return 'pr'
  if (kind === 'preexisting') return 'debt'
  return kind === 'uncertain' ? 'uncertain' : 'historical'
}

export function consolidatedFindings(stages) {
  const groups = new Map()
  for (const { stage, result } of stages) for (const finding of result?.findings || []) {
    const key = finding.rootCauseKey || finding.id || stage + ':' + groups.size
    const previous = groups.get(key)
    const occurrence = { ...finding, stage }
    if (!previous) groups.set(key, { ...finding, rootCauseKey: key, stages: [stage], occurrences: [occurrence], evidence: [...(finding.evidence || [])] })
    else {
      previous.stages = [...new Set([...previous.stages, stage])]
      previous.occurrences.push(occurrence)
      previous.evidence = [...new Set([...previous.evidence, ...(finding.evidence || [])])]
      if (previous.disposition !== finding.disposition || previous.severity !== finding.severity) previous.conflict = true
    }
  }
  return [...groups.values()].map(finding => {
    const classifications = new Set(finding.occurrences.map(item => groupFor(item.attribution?.kind)))
    return {
      ...finding, group: classifications.size === 1 ? [...classifications][0] : 'uncertain',
      ...(classifications.size > 1 ? { conflict: true } : {}),
    }
  })
}

export function reviewReport(task, locale = 'pt-BR') {
  const en = normalizeLocale(locale) === 'en'
  const groupsMap = en ? findingGroupsEn : findingGroups
  const attrMap = en ? attributionLabelsEn : attributionLabels
  const sequence = task.stages || ['quality', 'review']
  const requested = sequence.filter((stage, index) => ['quality', 'review'].includes(stage) && sequence.lastIndexOf(stage) === index)
  if (task.target === 'workspace' && !task.results.some(item => requested.includes(item.stage))) return null
  if (!requested.length || (!isReadOnlyReview(task) && task.target !== 'workspace')) return null
  const stages = requested.map(stage => {
    const record = task.results.filter(item => item.stage === stage && item.baseline === task.baseline).at(-1)
    return { stage, result: record?.result || null }
  })
  const inspected = stages.every(item => item.result)
  const structured = stages.every(item => item.result?.reviewAssessment)
  const partial = stages.some(item => item.result?.reviewAssessment?.objectiveGate === 'partial')
  const complete = inspected && !partial && !['failed', 'interrupted', 'running', 'queued'].includes(task.status)
  const questions = [...new Set(stages.flatMap(item => item.result?.questions || []))]
  const gaps = [...new Set(stages.flatMap(item => item.result?.validationGaps || []))]
  const findings = consolidatedFindings(stages)
  const required = findings.some(item => item.disposition === 'must_fix_in_scope' || !item.disposition && item.severity === 'required')
  const decisions = questions.length || findings.some(item => item.disposition === 'requires_human_decision')
  const pending = stages.some(item => item.result?.reviewAssessment?.priorFindings.some(finding => finding.status === 'not_verified')) || gaps.length || findings.some(item => item.severity === 'validation_gap') || stages.some(item => item.result?.reviewAssessment?.gates.some(gate => gate.status === 'pending'))
  const blocked = stages.some(item => item.result?.reviewAssessment?.verdict === 'blocked')
  const verdict = en
    ? (!complete ? 'Incomplete review' : findings.some(item => item.conflict) ? 'Divergence between reviewers' : required ? 'Fixes required' : decisions ? 'Clarifications pending' : blocked ? 'Recommendation blocked' : pending ? 'Validation pending' : !structured ? 'Gates not recorded in history' : 'No required findings')
    : (!complete ? 'Revisão incompleta' : findings.some(item => item.conflict) ? 'Divergência entre revisores' : required ? 'Ajustes necessários' : decisions ? 'Esclarecimentos pendentes' : blocked ? 'Recomendação bloqueada' : pending ? 'Validação pendente' : !structured ? 'Gates não registrados no histórico' : 'Sem apontamentos obrigatórios')
  const lines = en
    ? [`# ${task.title}`, '', `Verdict: ${verdict}`, `Revision: ${task.reviewProvenance?.headSha || task.baseSha}`, '', 'Completing static analysis is not PR approval or test execution.']
    : [`# ${task.title}`, '', `Parecer: ${verdict}`, `Revisão: ${task.reviewProvenance?.headSha || task.baseSha}`, '', 'Conclusão da análise não equivale à aprovação do PR ou à execução de testes.']
  for (const { stage, result } of stages) {
    lines.push('', `## ${stage === 'quality' ? 'Quality / QA' : 'Code review'}`, result?.summary || (en ? 'Stage not finished yet.' : 'Etapa ainda não concluída.'))
    if (result?.reviewAssessment) {
      lines.push(en
        ? `Stage verdict: ${result.reviewAssessment.verdict}; coverage: ${result.reviewAssessment.objectiveGate}`
        : `Veredito da etapa: ${result.reviewAssessment.verdict}; cobertura: ${result.reviewAssessment.objectiveGate}`)
      for (const gate of result.reviewAssessment.gates) lines.push(`- Gate ${gate.name}: ${gate.status} — ${gate.reason}`, ...gate.evidence.map(item => `  ${en ? 'Evidence' : 'Evidência'}: ${item}`))
      for (const check of result.reviewAssessment.remainingChecks) lines.push(`- ${en ? 'Pending check' : 'Inspeção pendente'}: ${check}`)
      for (const item of result.reviewAssessment.coverage) lines.push(`- ${en ? 'Coverage' : 'Cobertura'} ${item.path}: ${item.behavior}`, ...item.evidence.map(value => `  ${en ? 'Evidence' : 'Evidência'}: ${value}`), ...item.gaps.map(value => `  ${en ? 'Gap' : 'Lacuna'}: ${value}`))
      for (const item of result.reviewAssessment.priorFindings) lines.push(`- ${en ? 'Prior finding' : 'Apontamento anterior'} ${item.rootCauseKey}: ${item.status} — ${item.reason}`, ...item.evidence.map(value => `  ${en ? 'Current evidence' : 'Evidência atual'}: ${value}`))
    } else lines.push(en ? 'Structured gates were not recorded in this historical run.' : 'Gates estruturados não registrados nesta execução histórica.')
  }
  lines.push('', en ? '## Consolidated findings' : '## Apontamentos consolidados')
  for (const [group, title] of Object.entries(groupsMap)) {
    const items = findings.filter(f => f.group === group)
    if (items.length) lines.push('', '## ' + title)
    for (const finding of items) {
      const details = findingDetails(finding, locale)
      if (en) {
        lines.push('', `### ${finding.title}`, `Origin: ${finding.stages.map(stage => stage === 'quality' ? 'Quality' : 'Code Review').join(' + ')}`, `Classification: ${finding.priority || 'priority not recorded'} · ${finding.disposition || finding.severity}`, `- Location: ${details.location}`, `- Reason: ${details.reason}`, `- How to reproduce: ${details.reproduction}`, `- How to fix: ${details.resolution}`, '- PR comment:', '', details.prComment, '', ...(finding.evidence || []).map(value => `- Evidence: ${value}`))
      } else {
        lines.push('', `### ${finding.title}`, `Origem: ${finding.stages.map(stage => stage === 'quality' ? 'Quality' : 'Code Review').join(' + ')}`, `Classificação: ${finding.priority || 'gravidade não registrada'} · ${finding.disposition || finding.severity}`, `- Local: ${details.location}`, `- Motivo: ${details.reason}`, `- Como reproduzir: ${details.reproduction}`, `- Como resolver: ${details.resolution}`, '- Comentário no PR:', '', details.prComment, '', ...(finding.evidence || []).map(value => `- Evidência: ${value}`))
      }
      const alternatives = [...new Set(finding.occurrences.map(item => item.recommendation))].filter(value => value !== finding.recommendation)
      for (const value of alternatives) lines.push(`- ${en ? 'Additional note from other stage' : 'Complemento da outra etapa'}: ${value}`)
      for (const item of finding.occurrences) {
        const a = item.attribution
        if (a) lines.push((en ? 'Attribution: ' : 'Atribuição: ') + attrMap[a.kind], 'Base: ' + a.baseEvidence, 'Head: ' + a.headEvidence, (en ? 'Causal relation: ' : 'Relação causal: ') + a.explanation)
      }
      if (finding.conflict) lines.push(en ? '- Stages disagree on classification. Review both before acting.' : '- As etapas discordam da classificação. Confira ambas antes de encaminhar.')
    }
  }
  lines.push('', en ? '## Questions for author' : '## Perguntas para o autor', ...(questions.length ? questions.map(value => `- ${value}`) : [en ? 'No questions recorded.' : 'Nenhuma pergunta registrada.']), '', en ? '## Pending validations' : '## Validações pendentes', ...(gaps.length ? gaps.map(value => `- ${value}`) : [en ? 'No gaps recorded.' : 'Nenhuma lacuna registrada.']))
  const responses = task.reviewResponses || []
  if (responses.length) lines.push('', en ? '## Recorded responses (do not auto-approve or auto-resolve)' : '## Respostas registradas (não aprovam nem resolvem automaticamente)', ...responses.flatMap(item => [`- ${item.subject}: ${item.text}`, `  ${en ? 'Source' : 'Fonte'}: ${item.source}; ${en ? 'revision' : 'revisão'}: ${item.baseline}`]))
  const report = { findingGroups: groupsMap, attributionLabels: attrMap, complete, structured, verdict, stages, questions, findings, responses, validationGaps: gaps, baseline: task.baseline, markdown: lines.join('\n') }
  report.digest = digest(report)
  return report
}

export function recordReviewResponse(store, workflows, input) {
  const task = store.get('tasks', input.id)
  assert(!workflows.active.has(task.id) && !['running', 'queued'].includes(task.status), 'Aguarde o fim da execução antes de registrar respostas.')
  const report = reviewReport(task)
  assert(report && input.digest === report.digest, 'O parecer mudou. Atualize antes de responder.')
  assert(workspaceDigest(task.cwd) === task.baseline, 'O código mudou. Crie uma revisão da nova versão.')
  assert(report.questions.includes(input.subject) || report.findings.some(item => item.rootCauseKey === input.subject), 'Selecione uma pergunta ou apontamento do parecer.')
  assert(typeof input.text === 'string' && input.text.trim() && input.text.length <= 10000 && typeof input.source === 'string' && input.source.trim() && input.source.length <= 1000, 'Informe a resposta e sua fonte.')
  task.reviewResponses ||= []
  task.reviewResponses.push({ subject: input.subject, text: input.text.trim(), source: input.source.trim(), baseline: task.baseline, at: now() })
  store.put('tasks', task); store.event(task, 'review_response_recorded', { subject: input.subject, baseline: task.baseline })
  return task
}

function validationConditions(records, baseline) {
  const sourcesByText = new Map()
  for (const [stage, result] of records) {
    const assessment = result.reviewAssessment
    const staticReviewComplete = assessment?.reviewedBaseline === baseline &&
      assessment.objectiveGate === 'pass' && !assessment.remainingChecks?.length
    const entries = [
      ...(result.validationGaps || []).map(text => [text, 'validation_gap']),
      ...(assessment?.gates || []).filter(gate => gate.status === 'pending' && (gate.name === 'tests' || staticReviewComplete))
        .map(gate => [gate.reason, gate.name === 'tests' ? 'tests_gate' : 'review_gate', gate.name]),
      ...(result.findings || []).filter(finding => finding.disposition === 'external_evidence' ||
        (!finding.disposition && finding.severity === 'validation_gap')).map(finding => [finding.title, 'external_finding']),
    ]
    for (const [rawText, kind, gate] of entries) {
      const text = rawText?.trim()
      if (!text) continue
      if (!sourcesByText.has(text)) sourcesByText.set(text, [])
      const sources = sourcesByText.get(text)
      if (!sources.some(source => source.stage === stage && source.kind === kind && source.gate === gate)) {
        sources.push(gate ? {stage, kind, gate} : {stage, kind})
      }
    }
  }
  return [...sourcesByText].flatMap(([text, sources]) => {
    const key = ['review-condition', baseline, text]
    const gates = new Set(sources.map(source => source.gate).filter(Boolean))
    if (gates.size < 2) return [{id:digest(key), text, sources}]

    // The text-only ID cannot identify a gate when several share the same reason.
    return [...gates].map(gate => ({
      id:digest([...key, gate]), text, sources:sources.filter(source => !source.gate || source.gate === gate),
    }))
  })
}

function localResult(evidence) {
  const reason = evidence.reason || evidence.triageMeta?.reason
  if (['passed','warnings'].includes(evidence.status)) return {status:'passed', reason}
  if (evidence.status === 'errors' || evidence.failureKind === 'code') return {status:'failed_code', reason}
  if (['not_declared','no_matching_files','skipped_no_paths'].includes(evidence.status)) {
    return {status:'not_applicable', reason:reason || evidence.status}
  }
  if (evidence.failureKind === 'environment') return {status:'pending', reason:reason || 'process_interrupted'}
  if (evidence.failureKind === 'not_started' || ['missing_binary','config_resolution_failed','no_verified_installation'].includes(evidence.status) ||
      (evidence.status === 'failed' && evidence.triageMeta?.status === 'validation_unavailable')) {
    return {status:'did_not_start', reason:reason || evidence.status}
  }
  return {status:'unknown', reason:reason || 'cause_not_recorded'}
}

function operatorResult(evidence) {
  const status = evidence.status === 'failed'
    ? ({code:'failed_code', environment:'pending', not_started:'did_not_start'}[evidence.failureKind] || 'unknown')
    : evidence.status
  let reason = null
  if (status === 'did_not_start') {
    reason = evidence.note || 'external_start_reason_not_recorded'
  } else if (status === 'pending') {
    reason = evidence.failureKind === 'environment'
      ? evidence.note || 'process_interrupted'
      : 'awaiting_external_result'
  }
  return {status, source:'operator', reason,
    evidence:{id:evidence.id, status:evidence.status, at:evidence.at, actor:evidence.actor,
      category:evidence.category, baseline:evidence.digest, validationItemId:evidence.validationItemId,
      reference:evidence.id ? evidence.reference : undefined, suite:evidence.id ? evidence.suite : undefined,
      environment:evidence.id ? evidence.environment : undefined, revision:evidence.revision, failureKind:evidence.failureKind,
      ...(evidence.recipeDigest && {recipeDigest:evidence.recipeDigest})}}
}

function mergeChecks(task, baseline, conditions, lint, tests, {historical, testRecipesAtDelivery, observeWorkspace}) {
  const allowMissingDigest = !historical && !task.project?.testRecipesDigest
  const recipes = historical ? null : task.project?.testRecipes
  const recipeDigests = new Map(recipeModes.map(mode => [
    mode, historical ? testRecipesAtDelivery?.[mode]?.recipeDigest : recipes?.[mode] && focusedTestRecipeDigest(recipes[mode]),
  ]))
  const linkedEvidence = new Map()
  const unlinked = new Map()
  for (const item of task.validationEvidence || []) {
    if (item.digest !== baseline) continue
    if (item.validationItemId) {
      const itemId = item.validationItemId
      const matchesLinkedRecipe = !recipeDigests.has(itemId) ||
        (item.recipeDigest && item.recipeDigest === recipeDigests.get(itemId))
      if (item.coversItem === true && matchesLinkedRecipe) linkedEvidence.set(itemId, item)
      continue
    }
    const id = digest(['external-run', baseline, item.category, item.suite, item.environment, item.reference])
    unlinked.set(id, {id, kind:'external', scope:'external-run', baseline, ...operatorResult(item)})
  }
  const readiness = task.workspaceValidation?.baseline === baseline ? task.workspaceValidation : null
  let verifiedWorkspace
  const matchesReviewedContent = () => {
    if (historical) return false
    if (verifiedWorkspace === undefined) {
      try { verifiedWorkspace = Boolean(task.cwd && observeWorkspace(task.cwd) === baseline) }
      catch { verifiedWorkspace = false }
    }
    return verifiedWorkspace
  }
  const checks = []
  for (const name of ['eslint', ...recipeModes]) {
    const evidence = name === 'eslint' ? lint : name === 'isolated' ? tests : null
    const isLint = name === 'eslint'
    if (isLint && task.lintBeforeReview === false) {
      checks.push({id:name,kind:'local',scope:'changed-files',baseline,source:'none',status:'not_applicable'})
      continue
    }

    const recipe = isLint ? null : recipes?.[name]
    const recipeDigest = recipeDigests.get(name)
    // Optional project checks must not add pending work to legacy activities or receipts.
    if (mergeOnlyRecipe(name) && !recipeDigest) continue
    const attempt = isLint ? null : (task.focusedTests || []).findLast(item =>
      matchesAttemptTarget(item, name, baseline) && matchesRecipeDigest(item, recipeDigest, allowMissingDigest))
    const recorded = evidence && (isLint || matchesRecipeDigest(evidence, recipeDigest, allowMissingDigest)) ? evidence : null
    const latest = attempt && (!recorded || (attempt.ranAt || '') >= (recorded.ranAt || '')) ? attempt : recorded
    const configured = isLint ? task.lintBeforeReview : Boolean(recipeDigest)
    const useReadiness = isLint || (!historical && !recipe) || (recipeDigest && readiness?.recipeDigests?.[name] === recipeDigest)
    const tool = useReadiness ? readiness?.checks?.[name] : null
    const explicitlyUnconfigured = !isLint &&
      (historical ? testRecipesAtDelivery?.[name] === null : Boolean(recipes))
    const notApplicable = tool?.status === 'not_declared' || explicitlyUnconfigured
    const scope = isLint ? 'changed-files' : historical
      ? testRecipesAtDelivery?.[name]?.scope || 'touched-' + name
      : validationScope(name, recipe)
    let row = {id:name, kind:'local', scope, baseline, source:'none',
      ...(recipeDigest && {recipeDigest}),
      status:configured ? 'pending' : notApplicable ? 'not_applicable' : 'unknown'}
    if (latest) {
      row = {...row, ...localResult(latest), source:'factory', paths:latest.paths,
        evidence:{status:latest.status, reportId:latest.reportId, attemptReportId:latest.attemptReportId,
          baseline:latest.baseline, validationItemId:latest.validationItemId, approvalId:latest.approvalId,
          executionDigest:latest.executionDigest, failureKind:latest.failureKind,
          validationIdentity:latest.validationIdentity, ...(latest.recipeDigest && {recipeDigest:latest.recipeDigest}),
          at:latest.ranAt, exitCode:latest.exitCode, warnings:latest.warnings}}
    } else if (configured) {
      const hasMatchingFiles = historical ? testRecipesAtDelivery?.[name]?.hasMatchingFiles
        : recipe && matchesReviewedContent() ? hasMatchingRecipeFiles(task, recipe, scope) : null
      if (!isLint && hasMatchingFiles == null) {
        row = {...row, status:'unknown'}
      } else if (hasMatchingFiles === false) {
        row = {...row, status:'not_applicable', reason:'no_matching_files', paths:[]}
      } else if (tool && !['ready','inconclusive'].includes(tool.status)) {
        row = {...row, source:'readiness', status:tool.status === 'not_declared' ? 'not_applicable' : 'did_not_start', reason:tool.reason}
      }
    }
    const supplied = linkedEvidence.get(name)
    if (supplied && (!latest || supplied.at >= (latest.ranAt || ''))) {
      row = {...row, ...operatorResult(supplied)}
    }
    checks.push(row)
  }
  for (const condition of conditions) {
    const row = {id:condition.id, kind:'condition', text:condition.text, scope:'review-condition', baseline,
      source:'review', status:'pending', reason:'awaiting_external_result'}
    const supplied = linkedEvidence.get(condition.id)
    checks.push(supplied ? {...row, ...operatorResult(supplied)} : row)
  }
  checks.push(...unlinked.values())
  const pendingCount = checks.filter(item => !['passed','not_applicable'].includes(item.status)).length
  const status = ['failed_code','did_not_start','pending','unknown','passed'].find(value => checks.some(item => item.status === value)) || 'not_applicable'
  return {baseline, status, pendingCount, checks}
}

// Keep mutable validation evidence outside the review report and its digest.
export function handoffSummary(task, {reviewedBaseline, testRecipesAtDelivery, observeWorkspace = workspaceDigest} = {}) {
  if (task.target !== 'workspace' || !['ready_for_manual_review','completed','awaiting_findings_decision'].includes(task.status)) return null
  const baseline = reviewedBaseline || task.finalDigest || task.baseline
  if (!baseline || (!task.finalDigest && task.status !== 'ready_for_manual_review')) return null
  const entries = ['quality', 'review'].flatMap(stage => {
    const record = (task.results || []).findLast(item => item.stage === stage && item.baseline === baseline)
    return record?.result ? [[stage, record.result]] : []
  })
  const assessments = Object.fromEntries(entries.flatMap(([stage, result]) => {
    const assessment = result.reviewAssessment
    return assessment?.reviewedBaseline === baseline ? [[stage, assessment]] : []
  }))
  const conditions = validationConditions(entries, baseline)
  const reviewStatus = {baseline, verdict:assessments.review?.verdict || 'unknown',
    objectiveGate:assessments.review?.objectiveGate || null, remainingChecks:assessments.review?.remainingChecks || [],
    quality:assessments.quality ? {verdict:assessments.quality.verdict, objectiveGate:assessments.quality.objectiveGate,
      remainingChecks:assessments.quality.remainingChecks} : null, conditions}
  const lint = task.lintEvidence?.baseline === baseline ? task.lintEvidence : null
  const tests = task.testEvidence?.baseline === baseline ? task.testEvidence : null
  const mergeValidation = mergeChecks(task, baseline, conditions, lint, tests, {
    historical:Boolean(reviewedBaseline), testRecipesAtDelivery, observeWorkspace,
  })
  const records = entries.map(([, result]) => result)
  const pending = new Set()
  for (const result of records) {
    for (const gap of [...(result.validationGaps || []), ...(result.reviewAssessment?.remainingChecks || [])]) pending.add(gap)
    for (const gate of result.reviewAssessment?.gates || []) if (['pending', 'fail'].includes(gate.status)) pending.add(gate.reason)
    for (const finding of result.findings || []) if (finding.severity !== 'optional') pending.add(finding.title)
  }
  return {
    baseline, reviewStatus, mergeValidation, lint: lint ? {
      status: lint.status, onChangedLines: lint.onChangedLines,
      errorsOnChangedLines: lint.diagnostics?.length >= lint.errors + lint.warnings ? lint.diagnostics.filter(item => item.changed && item.severity === 2).length : null,
    } : null,
    tests: tests ? {
      status: tests.status,
      mode: tests.mode,
      exitCode: tests.exitCode,
      durationMs: tests.durationMs,
      pathsCount: tests.paths?.length || 0,
      triageSummary: tests.triage?.summary || null,
      failureCount: tests.triage?.failures?.length || 0,
      triageProvider: tests.triageMeta?.provider || null,
      triageModel: tests.triageMeta?.model || null,
    } : null,
    pending: [...pending], reviews: records.map(result => result.reviewAssessment?.verdict).filter(Boolean),
  }
}
