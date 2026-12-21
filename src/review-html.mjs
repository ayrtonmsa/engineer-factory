import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, id } from './files.mjs'
import { normalizeLocale } from './locale.mjs'
import { findingDetails, reviewReport } from './review-report.mjs'

const dict = {
  'pt-BR': {
    labels: {
      quality:'Qualidade', review:'Code review', high:'Alta', medium:'Média', low:'Baixa',
      must_fix_in_scope:'Correção necessária', requires_human_decision:'Decisão humana', optional:'Opcional',
      external_evidence:'Evidência externa', required:'Obrigatório', validation_gap:'Lacuna de validação',
      pass:'Atendido', fail:'Reprovado', pending:'Pendente', not_applicable:'Não aplicável',
      scope:'Escopo', architecture:'Arquitetura', security:'Segurança', reliability:'Confiabilidade',
      contracts:'Contratos', tests:'Testes', design:'Design', blocked:'Bloquear o merge',
      approved:'Aprovado pela etapa', approved_with_conditions:'Aprovado com condições', partial:'Parcial',
    },
    notRecorded: 'Não registrado',
    evaluation: 'Avaliação',
    recommendation: 'Recomendação',
    revisionLabel: 'Revisão',
    askSummary: 'Perguntar sobre este achado',
    yourQuestion: 'Sua pergunta',
    askBtn: 'Consultar Q&amp;A',
    copyBtn: 'Copiar pergunta com contexto',
    openLocal: 'Abrir pergunta no Engineer Factory',
    priority: 'Prioridade',
    divergence: 'Divergência entre etapas',
    location: 'Local',
    reason: 'Motivo',
    reproduction: 'Como reproduzir',
    resolution: 'Como resolver',
    prComment: 'Comentário sugerido no PR',
    attribution: 'Atribuição',
    changeRelation: 'Relação com a mudança',
    stageEvidence: 'Evidências e avaliação por etapa',
    noStageResult: 'Etapa ainda sem resultado nesta revisão.',
    stageVerdict: 'Parecer da etapa',
    evaluatedGates: 'Critérios avaliados',
    detailedCoverage: 'Cobertura detalhada',
    records: 'registros',
    gaps: 'Lacunas',
    pendingChecks: 'Inspeções pendentes',
    priorFinding: 'Apontamento anterior',
    navFindings: 'Apontamentos',
    navQuestions: 'Perguntas para o autor',
    navValidations: 'Validações pendentes',
    navStages: 'Análise por etapa',
    consolidatedVerdict: 'PARECER CONSOLIDADO',
    partialVerdict: 'PARECER PARCIAL',
    consolidatedFindings: 'Apontamentos consolidados',
    expandFindings: 'Expandir apontamentos',
    collapseFindings: 'Recolher apontamentos',
    noFindings: 'Nenhum apontamento registrado.',
    questionsTitle: 'Perguntas para o autor',
    noQuestions: 'Nenhuma pergunta registrada.',
    recordedResponses: 'Respostas registradas',
    response: 'Resposta',
    source: 'Fonte',
    pendingValidations: 'Validações pendentes',
    noGaps: 'Nenhuma lacuna registrada.',
    stageAnalysis: 'Análise por etapa',
  },
  en: {
    labels: {
      quality:'Quality', review:'Code review', high:'High', medium:'Medium', low:'Low',
      must_fix_in_scope:'Must fix in scope', requires_human_decision:'Human decision', optional:'Optional',
      external_evidence:'External evidence', required:'Required', validation_gap:'Validation gap',
      pass:'Pass', fail:'Fail', pending:'Pending', not_applicable:'Not applicable',
      scope:'Scope', architecture:'Architecture', security:'Security', reliability:'Reliability',
      contracts:'Contracts', tests:'Tests', design:'Design', blocked:'Block merge',
      approved:'Stage approved', approved_with_conditions:'Approved with conditions', partial:'Partial',
    },
    notRecorded: 'Not recorded',
    evaluation: 'Assessment',
    recommendation: 'Recommendation',
    revisionLabel: 'Revision',
    askSummary: 'Ask about this finding',
    yourQuestion: 'Your question',
    askBtn: 'Ask Q&amp;A',
    copyBtn: 'Copy question with context',
    openLocal: 'Open question in Engineer Factory',
    priority: 'Priority',
    divergence: 'Divergence between stages',
    location: 'Location',
    reason: 'Reason',
    reproduction: 'How to reproduce',
    resolution: 'How to fix',
    prComment: 'Suggested PR comment',
    attribution: 'Attribution',
    changeRelation: 'Relation to the change',
    stageEvidence: 'Evidence and per-stage evaluation',
    noStageResult: 'Stage has no result yet in this review.',
    stageVerdict: 'Stage verdict',
    evaluatedGates: 'Evaluated gates',
    detailedCoverage: 'Detailed coverage',
    records: 'records',
    gaps: 'Gaps',
    pendingChecks: 'Pending checks',
    priorFinding: 'Prior finding',
    navFindings: 'Findings',
    navQuestions: 'Questions for author',
    navValidations: 'Pending validations',
    navStages: 'Stage breakdown',
    consolidatedVerdict: 'CONSOLIDATED VERDICT',
    partialVerdict: 'PARTIAL VERDICT',
    consolidatedFindings: 'Consolidated findings',
    expandFindings: 'Expand findings',
    collapseFindings: 'Collapse findings',
    noFindings: 'No findings recorded.',
    questionsTitle: 'Questions for author',
    noQuestions: 'No questions recorded.',
    recordedResponses: 'Recorded responses',
    response: 'Response',
    source: 'Source',
    pendingValidations: 'Pending validations',
    noGaps: 'No gaps recorded.',
    stageAnalysis: 'Stage breakdown',
  },
}

function escape(value) {
  return String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
}
const format = value => escape(value).replace(/`([^`\n]+)`/g,'<code>$1</code>').replaceAll('\n','<br>')
const list = values => values?.length ? '<ul>'+values.map(value=>'<li>'+format(value)+'</li>').join('')+'</ul>' : ''
const field = (name,value) => value ? '<div class="field"><h4>'+name+'</h4><p>'+format(value)+'</p></div>' : ''
const details = (title,body) => '<details><summary>'+title+'</summary>'+body+'</details>'

function findingCard(finding,index,task,report,canonicalDigest,origin,t,locale) {
  const label = value => escape(t.labels[value] || value || t.notRecorded)
  const info = findingDetails(finding, locale)
  const priority = ['high','medium','low'].includes(finding.priority) ? finding.priority : 'low'
  const origins = finding.occurrences.map(item =>
    '<h4>'+label(item.stage)+' · '+label(item.priority)+' · '+label(item.disposition || item.severity)+'</h4>'+
    field(t.evaluation,item.reason)+field(t.recommendation,item.recommendation)+list(item.evidence))
  const url=new URL('/',origin)
  url.searchParams.set('activity',task.id)
  url.searchParams.set('finding',finding.rootCauseKey)
  url.searchParams.set('report',canonicalDigest)
  const reference=[task.title,'Base: '+(task.reviewProvenance?.mergeBase || task.baseSha),t.revisionLabel+': '+(task.reviewProvenance?.headSha || task.baseSha),
    finding.title,info.location,info.reason,info.resolution,...finding.evidence,...finding.occurrences.map(o=>o.attribution?.explanation).filter(Boolean)].join('\n')
  const qa=`<details class="finding-qa" data-id="${escape(task.id)}" data-finding="${escape(finding.rootCauseKey)}" data-digest="${escape(canonicalDigest)}" data-origin="${escape(origin)}">
    <summary>${t.askSummary}</summary><label>${t.yourQuestion}<textarea maxlength="4000" rows="3"></textarea></label>
    <div class="tools"><button type="button" data-ask>${t.askBtn}</button><button type="button" data-copy>${t.copyBtn}</button></div>
    <a data-local href="${escape(url.href)}" target="_blank" rel="noopener noreferrer" hidden>${t.openLocal}</a>
    <div data-answer role="status"></div><textarea data-context readonly hidden>${escape(reference)}</textarea></details>`
  return `<details class="finding ${priority}" ${index===0?'open':''}><summary>
    <span class="flags"><b>${t.priority} ${label(finding.priority)}</b> · ${finding.conflict?t.divergence:label(finding.disposition || finding.severity)}</span>
    <strong>${format(finding.title)}</strong><small>${finding.stages.map(label).join(' + ')}</small></summary>
    <div class="body">${field(t.location,info.location)}${field(t.reason,info.reason)}${field(t.reproduction,info.reproduction)}${field(t.resolution,info.resolution)}
    <blockquote><h4>${t.prComment}</h4>${format(info.prComment)}</blockquote>
    ${finding.occurrences.map(o=>o.attribution?field(t.attribution,report.attributionLabels[o.attribution.kind])+field('Base · '+label(o.stage),o.attribution.baseEvidence)+field('Head',o.attribution.headEvidence)+field(t.changeRelation,o.attribution.explanation):'').join('')}${qa}${details(t.stageEvidence,origins.join(''))}</div></details>`
}

function stageSection({stage,result}, t) {
  const label = value => escape(t.labels[value] || value || t.notRecorded)
  const a=result?.reviewAssessment
  let body='<h3>'+label(stage)+'</h3><p>'+format(result?.summary || t.noStageResult)+'</p>'
  if(a) {
    body+=field(t.stageVerdict,t.labels[a.verdict] || a.verdict)
    body+=details(t.evaluatedGates+' ('+a.gates.length+')',a.gates.map(g=>
      '<h4>'+label(g.name)+' · '+label(g.status)+'</h4><p>'+format(g.reason)+'</p>'+list(g.evidence)).join(''))
    body+=details(t.detailedCoverage+' ('+a.coverage.length+' '+t.records+')',a.coverage.map(c=>
      '<h4><code>'+escape(c.path)+'</code></h4><p>'+format(c.behavior)+'</p>'+list(c.evidence)+field(t.gaps,c.gaps.join('\n'))).join(''))
    body+=field(t.pendingChecks,a.remainingChecks.join('\n'))
    for(const prior of a.priorFindings) body+=field(t.priorFinding,[prior.rootCauseKey,prior.status,prior.reason,...prior.evidence].join('\n'))
  }
  return '<article class="stage">'+body+'</article>'
}

export function exportReviewHtml(store,task,includeHtml=false,locale='pt-BR') {
  const lang = normalizeLocale(locale)
  const t = dict[lang]
  const label = value => escape(t.labels[value] || value || t.notRecorded)
  const canonicalReport = reviewReport(task)
  assert(canonicalReport?.stages.some(stage=>stage.result),'A atividade ainda não tem resultado de revisão para exportar.')
  const report = lang === 'en' ? reviewReport(task, 'en') : canonicalReport
  const priority={high:0,medium:1,low:2}
  const findings=[...report.findings].sort((a,b)=>(priority[a.priority]??3)-(priority[b.priority]??3))
  const questions=report.questions.map((q,i)=>`<article class="question"><span>${String(i+1).padStart(2,'0')}</span><div><small>${report.stages.filter(s=>s.result?.questions?.includes(q)).map(s=>label(s.stage)).join(' + ')}</small><p>${format(q)}</p></div></article>`)
  const responses=report.responses.map(r=>field(t.response,r.subject+'\n'+r.text+'\n'+t.source+': '+r.source+' · '+r.baseline)).join('')
  const ref=task.reviewProvenance
  const styles=readFileSync(new URL('../public/review-report.css',import.meta.url),'utf8')
  const script=readFileSync(new URL('../public/review-report.js',import.meta.url),'utf8')
  const html=`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${escape(task.title)}</title><style>${styles}</style></head><body><header><div><small>ENGINEER FACTORY · CODE REVIEW</small>
    <h1>${format(task.title)}</h1><p>${escape(ref?.headBranch || task.branch || '')} → ${escape(ref?.baseBranch || task.baseBranch || 'base')} · <code>${escape(ref?.headSha || task.baseSha)}</code></p></div></header>
    <nav><div><a href="#achados">${t.navFindings}</a><a href="#perguntas">${t.navQuestions}</a><a href="#validacoes">${t.navValidations}</a><a href="#etapas">${t.navStages}</a></div></nav>
    <main><section class="verdict"><small>${report.complete?t.consolidatedVerdict:t.partialVerdict}</small><h2>${escape(report.verdict)}</h2>
    ${report.stages.map(s=>'<p>'+label(s.stage)+' · '+label(s.result?.reviewAssessment?.verdict)+'</p>').join('')}</section>
    <section id="achados"><h2>${t.consolidatedFindings} <span class="count">/ ${findings.length}</span></h2>
    ${findings.length?`<div class="tools"><button id="expand">${t.expandFindings}</button><button id="collapse">${t.collapseFindings}</button></div>`:''}
    ${Object.entries(report.findingGroups).map(([key,title])=>{
      const items=findings.filter(item=>item.group===key)
      return items.length?'<h3>'+title+' · '+items.length+'</h3>'+items.map((item,index)=>findingCard(item,index,task,report,canonicalReport.digest,store.origin || 'http://127.0.0.1:4328',t,lang)).join(''):''
    }).join('') || `<p>${t.noFindings}</p>`}</section>
    <section id="perguntas"><h2>${t.questionsTitle} <span class="count">/ ${questions.length}</span></h2>${questions.join('') || `<p>${t.noQuestions}</p>`}
    ${responses?`<h3>${t.recordedResponses}</h3>`+responses:''}</section>
    <section id="validacoes"><h2>${t.pendingValidations} <span class="count">/ ${report.validationGaps.length}</span></h2>${list(report.validationGaps) || `<p>${t.noGaps}</p>`}</section>
    <section id="etapas"><h2>${t.stageAnalysis}</h2>${report.stages.map(stage=>stageSection(stage,t)).join('')}</section></main>
    <script>${script}</script></body></html>`
  const directory=join(store.root,'reports')
  mkdirSync(directory,{recursive:true,mode:0o700})
  const filename='review-'+task.id+'.html'
  const path=join(directory,filename),temporary=path+'.'+id()+'.tmp'
  writeFileSync(temporary,html,{flag:'wx',mode:0o600})
  renameSync(temporary,path)
  return {path,filename,locale:lang,...(includeHtml?{html}:{})}
}
