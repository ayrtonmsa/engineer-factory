import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { normalizeLocale } from './locale.mjs'

const notifiedStates = new Set([
  'completed','ready_for_manual_review','awaiting_plan_approval','awaiting_changes_approval','awaiting_answers',
  'awaiting_findings_decision','awaiting_split_decision','awaiting_parts','awaiting_artifacts',
  'awaiting_artifact_approval','revision_required','incomplete','blocked','interrupted','failed','recovery_required',
])

export function activityAlert(previous, task, origin, locale = 'pt-BR') {
  const lang = normalizeLocale(locale)
  if (!notifiedStates.has(task.status) || ['closed','archived'].includes(task.organization?.state)) return null
  if (previous?.status === task.status && previous.stage === task.stage && previous.attempts === task.attempts) return null
  return {title:'Engineer Factory',url:new URL('/?activity='+encodeURIComponent(task.id)+'#tasks',origin).href,
    body:lang==='en'?'Open the app to check updates.':'Abra o aplicativo para conferir as atualizações.',locale:lang}
}

export async function sendDesktopAlert({title,body,url,locale='pt-BR'}, run = promisify(execFile)) {
  const escaped = body.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  const linkLabel = normalizeLocale(locale) === 'en' ? 'Open activity' : 'Abrir atividade'
  await run('notify-send',['--app-name=Engineer Factory','--',title,url ? escaped+'\n<a href="'+url+'">'+linkLabel+'</a>' : escaped],{timeout:5000})
}
