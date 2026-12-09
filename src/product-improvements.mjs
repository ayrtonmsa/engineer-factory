import { deliveryCycleMetrics } from './activity-progress.mjs'

// Operational observations only: never turn target-project findings into product rules.
const signals = [
  { id: 'execution-failure', events: ['failed'], title: 'Falhas de execução', suggestion: 'Investigar as etapas que falham e melhorar o diagnóstico e a retomada na mesma atividade.', validation: 'Reproduzir a falha e verificar se a retomada preserva plano, branch e decisões.' },
  { id: 'restart', events: ['interrupted_on_restart', 'question_research_interrupted_on_restart'], title: 'Execuções interrompidas por reinício', suggestion: 'Avaliar a recuperação após reinício e deixar a ação de retomada explícita.', validation: 'Reiniciar durante uma execução controlada e verificar a recuperação sem repetir alterações.' },
  { id: 'output-contract', events: ['invalid_documentation_output'], title: 'Respostas de documentação incompatíveis', suggestion: 'Revisar o contrato de resposta e as instruções da etapa de documentação para reduzir tentativas de correção.', validation: 'Reproduzir a resposta incompatível e verificar diagnóstico e recuperação mantendo as aprovações.' },
  { id: 'documentation-recovery', events: ['documentation_omission_accepted', 'documentation_retry_authorized'], title: 'Intervenções para continuar após documentação', suggestion: 'Avaliar se a documentação está sendo proposta quando necessária e se rejeitar ou revisar permite continuar com clareza.', validation: 'Verificar os caminhos de omissão e revisão na mesma atividade, sem reaplicar propostas rejeitadas.' },
  { id: 'question-rounds', events: [], title: 'Várias rodadas de esclarecimento', suggestion: 'Investigar se as respostas anteriores estão sendo aproveitadas e se perguntas relacionadas podem ser agrupadas.', validation: 'Conferir se cada nova rodada pede informação nova; múltiplas rodadas podem ser legítimas.' },
]

export function productImprovements(store) {
  const tasks = store.list('tasks')
  const groups = signals.map(signal => ({ ...signal, occurrences: 0, activities: [] }))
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
    if (events.length) activitiesWithHistory++
    for (const group of groups) {
      // Count extra rounds, not individual questions or their potentially sensitive text.
      const occurrences = group.id === 'question-rounds'
        ? Math.max(0, events.filter(event => event.type === 'questions_requested').length - 1)
        : events.filter(event => group.events.includes(event.type)).length
      if (!occurrences) continue
      group.occurrences += occurrences
      group.activities.push({ taskId: task.id, occurrences })
    }
  }
  const observations = groups.filter(group => group.occurrences).map(({ events, ...group }) => ({ ...group, affectedActivities: group.activities.length }))
    .sort((a, b) => b.affectedActivities - a.affectedActivities || b.occurrences - a.occurrences || a.id.localeCompare(b.id))
  return { scope: 'engineer-factory', totalActivities: tasks.length, activitiesWithHistory,
    affectedActivities: new Set(observations.flatMap(group => group.activities.map(item => item.taskId))).size,
    observations, delivery,
    limitation: 'Análise por regras do histórico local de eventos. Recorrência indica onde investigar, não comprova causa nem defeito. Falhas podem vir do provedor ou do ambiente. Aprovações, achados de Quality/Code Review e conteúdo dos projetos não entram nas sugestões. Atividades sem eventos não permitem avaliar recorrência.' }
}
