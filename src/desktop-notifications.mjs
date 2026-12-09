import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { normalizeLocale } from './locale.mjs'

const actionsByLocale = {
  'pt-BR': {
    completed:'Atividade concluída', ready_for_manual_review:'Entrega pronta para revisão humana',
    awaiting_plan_approval:'Aprove o plano', awaiting_changes_approval:'Revise as alterações',
    awaiting_answers:'Responda às perguntas', awaiting_findings_decision:'Decida os apontamentos',
    awaiting_split_decision:'Decida a divisão da atividade', awaiting_parts:'Confira as partes e a integração',
    awaiting_artifacts:'Gere ou importe os artefatos', awaiting_artifact_approval:'Aprove a importação do artefato',
    revision_required:'Revise a pendência para continuar', incomplete:'Confira a inspeção incompleta',
    blocked:'Confira o bloqueio', interrupted:'Confira a execução interrompida', failed:'Confira a falha',
    recovery_required:'Confira a recuperação pendente',
  },
  en: {
    completed:'Activity completed', ready_for_manual_review:'Delivery ready for human review',
    awaiting_plan_approval:'Approve the plan', awaiting_changes_approval:'Review proposed changes',
    awaiting_answers:'Answer blocking questions', awaiting_findings_decision:'Decide review findings',
    awaiting_split_decision:'Decide activity split', awaiting_parts:'Check split parts and integration',
    awaiting_artifacts:'Generate or import artifacts', awaiting_artifact_approval:'Approve artifact import',
    revision_required:'Review scope hold to continue', incomplete:'Check incomplete inspection',
    blocked:'Check blocked activity', interrupted:'Check interrupted execution', failed:'Check failed activity',
    recovery_required:'Check pending recovery',
  },
}

export function activityAlert(previous, task, origin, locale = 'pt-BR') {
  const lang = normalizeLocale(locale)
  const action = actionsByLocale[lang][task.status]
  if (!action || ['closed','archived'].includes(task.organization?.state)) return null
  if (previous?.status === task.status && previous.stage === task.stage && previous.attempts === task.attempts) return null
  return { title: action, url:new URL('/?activity='+encodeURIComponent(task.id)+'#tasks',origin).href, body: [task.project?.name, task.title].filter(Boolean).join(' · '), locale: lang }
}

export async function sendDesktopAlert({title,body,url,locale='pt-BR'}, run = promisify(execFile)) {
  const escaped = body.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  const linkLabel = normalizeLocale(locale) === 'en' ? 'Open activity' : 'Abrir atividade'
  await run('notify-send',['--app-name=Engineer Factory','--',title,url ? escaped+'\n<a href="'+url+'">'+linkLabel+'</a>' : escaped],{timeout:5000})
}
