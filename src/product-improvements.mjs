import { deliveryCycleMetrics } from './activity-progress.mjs'
import { taskUsage } from './usage.mjs'

// Operational observations only: never turn target-project findings into product rules.
const signals = [
  { id: 'execution-failure', events: ['failed'], title: 'Falhas de execução', suggestion: 'Investigar as etapas que falham e melhorar o diagnóstico e a retomada na mesma atividade.', validation: 'Reproduzir a falha e verificar se a retomada preserva plano, branch e decisões.' },
  { id: 'restart', events: ['interrupted_on_restart', 'question_research_interrupted_on_restart'], title: 'Execuções interrompidas por reinício', suggestion: 'Avaliar a recuperação após reinício e deixar a ação de retomada explícita.', validation: 'Reiniciar durante uma execução controlada e verificar a recuperação sem repetir alterações.' },
  { id: 'output-contract', events: ['invalid_documentation_output'], title: 'Respostas de documentação incompatíveis', suggestion: 'Revisar o contrato de resposta e as instruções da etapa de documentação para reduzir tentativas de correção.', validation: 'Reproduzir a resposta incompatível e verificar diagnóstico e recuperação mantendo as aprovações.' },
  { id: 'documentation-recovery', events: ['documentation_omission_accepted', 'documentation_retry_authorized'], title: 'Intervenções para continuar após documentação', suggestion: 'Avaliar se a documentação está sendo proposta quando necessária e se rejeitar ou revisar permite continuar com clareza.', validation: 'Verificar os caminhos de omissão e revisão na mesma atividade, sem reaplicar propostas rejeitadas.' },
  { id: 'question-rounds', events: [], title: 'Várias rodadas de esclarecimento', suggestion: 'Investigar se as respostas anteriores estão sendo aproveitadas e se perguntas relacionadas podem ser agrupadas.', validation: 'Conferir se cada nova rodada pede informação nova; múltiplas rodadas podem ser legítimas.' },
]

const additionalSignals = [
  ['repeated-stages',[],['Etapas repetidas','Repeated stages'],['Investigar quais verificações podem reaproveitar evidência atual.','Investigate which checks can reuse current evidence.'],['Comparar chamadas por etapa preservando os mesmos controles.','Compare calls per stage while preserving the same checks.']],
  ['replanning',['plan_revision_requested'],['Revisões de plano','Plan revisions'],['Reunir decisões de escopo antes da aprovação.','Collect scope decisions before approval.'],['Comparar revisões por atividade equivalente.','Compare revisions per equivalent activity.']],
  ['automatic-holds',['automatic_action_held'],['Retenções automáticas','Automatic holds'],['Investigar a propriedade dos arquivos e as decisões pendentes.','Investigate file ownership and pending decisions.'],['Confirmar que somente a retenção correspondente desaparece após a decisão.','Verify that only the matching hold clears after a decision.']],
  ['budget-pauses',['budget_paused'],['Pausas de orçamento','Budget pauses'],['Comparar a rota prevista com as reservas e o consumo observado.','Compare the projected route with reservations and measured usage.'],['Medir interrupções sem aumentar limites automaticamente.','Measure interruptions without automatically raising limits.']],
  ['long-activity',[],['Atividades de longa duração','Long activities'],['Separar o tempo observado nas chamadas das esperas por decisões.','Separate observed call time from decision waits.'],['Comparar atividades com pelo menos uma hora entre o primeiro e o último evento.','Compare activities spanning at least one hour between the first and last event.']],
  ['high-volume',[],['Alto volume contabilizado','High counted volume'],['Examinar repetições e cobertura antes de reduzir contexto.','Inspect repetition and coverage before reducing context.'],['Comparar atividades com pelo menos um milhão de tokens contabilizados e a mesma cobertura.','Compare activities with at least one million counted tokens and equivalent coverage.']],
]

const english = {
  'execution-failure':['Execution failures','Investigate failing stages and recovery within the activity.','Reproduce a failure and verify preservation of the plan, branch and decisions.'],
  restart:['Interrupted by restart','Review restart recovery and the next action.','Restart a controlled run and verify that changes are not repeated.'],
  'output-contract':['Invalid documentation responses','Review the documentation response contract and stage instructions.','Reproduce the invalid response and verify recovery with approvals intact.'],
  'documentation-recovery':['Documentation recovery','Check when documentation is required and how decisions resume the activity.','Verify omission and revision without reapplying rejected proposals.'],
  'question-rounds':['Repeated clarification rounds','Check whether prior answers are reused and related questions can be grouped.','Verify that each new round requests new information.'],
}

function operationalEvidence(task,events) {
  const counts = new Map(), attempts = new Set(), stages = new Map()
  let first = Infinity, last = -Infinity
  for (const event of events) {
    counts.set(event.type,(counts.get(event.type) || 0)+1)
    const at = Date.parse(event.at)
    if (Number.isFinite(at)) { first=Math.min(first,at); last=Math.max(last,at) }
    if (event.type !== 'runtime_selected' || !event.data?.attemptId || attempts.has(event.data.attemptId)) continue
    attempts.add(event.data.attemptId)
    if (typeof event.data.stage === 'string') stages.set(event.data.stage,(stages.get(event.data.stage) || 0)+1)
  }
  const usage = taskUsage(task,events)
  const seconds = last > first ? Math.round((last-first)/1000) : null
  const counted = usage.total > 0 ? usage.budgetTokens : null
  const occurrences = {
    'question-rounds':Math.max(0,(counts.get('questions_requested') || 0)-1),
    'repeated-stages':[...stages.values()].reduce((sum,count)=>sum+count-1,0),
    'long-activity':Number(seconds >= 3600), 'high-volume':Number(counted >= 1000000),
  }
  return {counts,occurrences,seconds,counted,calls:attempts.size}
}

export function productImprovements(store,locale='pt-BR') {
  const tasks = store.list('tasks')
  const language = Number(locale === 'en')
  const catalog = [...signals.map(signal => {
    if (!language) return signal
    const [title,suggestion,validation] = english[signal.id]
    return {...signal,title,suggestion,validation}
  }), ...additionalSignals.map(([id,events,title,suggestion,validation]) => ({id,events,title:title[language],suggestion:suggestion[language],validation:validation[language]}))]
  const groups = catalog.map(signal => ({ ...signal, occurrences:0, activities:[],
    evidence:{calls:0,elapsedSeconds:0,timedActivities:0,countedTokens:0,measuredActivities:0} }))
  const delivery = {handoffs:0,firstPassHandoffs:0,reworkCauses:{},operations:{}}
  let activitiesWithHistory = 0
  for (const task of tasks) {
    const events = store.events(task.id)
    if (task.target === 'workspace') {
      const cycle = deliveryCycleMetrics(events)
      if (cycle.firstPassHandoff !== null) delivery.handoffs++
      if (cycle.firstPassHandoff) delivery.firstPassHandoffs++
      for (const [cause,count] of Object.entries(cycle.reworkCauses)) {
        delivery.reworkCauses[cause] = (delivery.reworkCauses[cause] || 0) + count
      }
      for (const check of cycle.deliveryChecks) {
        const total = delivery.operations[check.operation] ||= {runs:0,durationMs:0}
        total.runs++
        total.durationMs += check.durationMs
      }
    }
    if (!events.length) continue
    activitiesWithHistory++
    const observed = operationalEvidence(task,events)
    for (const group of groups) {
      const occurrences = observed.occurrences[group.id] ?? group.events.reduce((sum,type)=>sum+(observed.counts.get(type) || 0),0)
      if (!occurrences) continue
      group.occurrences += occurrences
      group.evidence.calls += observed.calls
      if (observed.seconds !== null) {
        group.evidence.elapsedSeconds += observed.seconds
        group.evidence.timedActivities++
      }
      if (observed.counted !== null) {
        group.evidence.countedTokens += observed.counted
        group.evidence.measuredActivities++
      }
      group.activities.push({ taskId: task.id, occurrences })
    }
  }
  const observations = groups.filter(group => group.occurrences).map(({ events, ...group }) => ({ ...group, affectedActivities: group.activities.length }))
    .sort((a,b) => b.affectedActivities-a.affectedActivities || b.occurrences-a.occurrences ||
      b.evidence.calls-a.evidence.calls || b.evidence.countedTokens-a.evidence.countedTokens ||
      b.evidence.elapsedSeconds-a.evidence.elapsedSeconds || a.id.localeCompare(b.id))
  return { scope: 'engineer-factory', totalActivities: tasks.length, activitiesWithHistory,
    affectedActivities: new Set(observations.flatMap(group => group.activities.map(item => item.taskId))).size,
    observations, delivery,
    limitation: language ? 'Local observations do not establish cause. Elapsed time includes waits. Calls count distinct recorded reservations. Token totals use each activity accounting basis and are not monetary costs. Groups can overlap and incomplete histories can undercount usage. Suggestions exclude project content and review findings.' : 'Os sinais locais não comprovam causa. O tempo inclui esperas. Chamadas contam reservas distintas registradas. Tokens seguem a base de cada atividade e não representam custo monetário. Grupos podem se sobrepor e históricos incompletos podem subestimar o consumo. Sugestões excluem conteúdo dos projetos e achados de revisão.' }
}
