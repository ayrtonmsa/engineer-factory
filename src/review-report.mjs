import { assert, digest, now, workspaceDigest } from './files.mjs'
import { normalizeLocale } from './locale.mjs'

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

// Summarize evidence recorded for the final baseline, including older activities.
export function handoffSummary(task) {
  if (task.status !== 'ready_for_manual_review' || !task.finalDigest) return null
  const records = ['quality', 'review'].map(stage =>
    task.results.findLast(record => record.stage === stage && record.baseline === task.finalDigest)?.result).filter(Boolean)
  const lint = task.lintEvidence?.baseline === task.finalDigest ? task.lintEvidence : null
  const tests = task.testEvidence?.baseline === task.finalDigest ? task.testEvidence : null
  const pending = new Set()
  for (const result of records) {
    for (const gap of [...(result.validationGaps || []), ...(result.reviewAssessment?.remainingChecks || [])]) pending.add(gap)
    for (const gate of result.reviewAssessment?.gates || []) if (['pending', 'fail'].includes(gate.status)) pending.add(gate.reason)
    for (const finding of result.findings || []) if (finding.severity !== 'optional') pending.add(finding.title)
  }
  return {
    baseline: task.finalDigest, lint: lint ? {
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
