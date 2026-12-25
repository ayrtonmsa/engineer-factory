import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { profiles } from '../src/profiles.mjs'
import { defaultInstructionPaths } from '../src/projects.mjs'
import { modelPreview, stagePolicy } from '../src/model-policy.mjs'
import { providerPolicy } from '../src/provider-policy.mjs'
import { budgetView } from '../src/task-recovery.mjs'
import { makeSut as makeWorkflowSut } from './parity-fixture.mjs'
import { digest } from '../src/files.mjs'
import { recommendStageRoute } from '../src/stage-routing.mjs'

async function makeSut(t, overrides = {}) {
  const dom = new JSDOM(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), { url: overrides.url || 'http://127.0.0.1:4328/' })
  t.after(() => dom.window.close())
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new dom.window.Event('close')) }
  dom.window.prompt = () => 'Human review note'
  const project = { id: 'project', name: 'Fixture project', repository: '/fixture/repository', instructionsRoot: '/fixture/current-instructions', instructionPaths: ['AGENTS.md', 'docs'], entryInstruction: 'AGENTS.md', reasoning: 'medium' }
  const state = { projects: [project], workspaces: [], tasks: [], profiles, connectors: [], conversations: [], history: [], auth: { codex: 'login_required' }, settings: { concurrency: 2 }, ...overrides.state }
  const task = { id: 'task', projectId: project.id, project, title: 'Fixture task', goal: 'Change a bounded file', profile: 'feature', stages: ['plan','execute','quality','review'], stage: 'execute', status: 'awaiting_changes_approval', snapshotId: 'snapshot', baseline: 'baseline', objectiveId: 'task', proposalIds: ['proposal'], results: [], dependencies: [], attempts: 2, tokens: 10, cwd: '/fixture/owned-workspace' }
  const proposal = { id: 'proposal', taskId: 'task', title: 'Change file', reason: 'Accepted evidence', status: 'pending', target: 'workspace', digest: 'reviewed-digest', changes: [{ path: 'file.txt', before: 'old', after: 'new' }] }
  const calls = [], timers = []
  const commands = {
    overview: () => state,
    'workspace.create': () => ({ id: 'workspace' }),
    'git.prepare': input => ({ id: 'fixture-snapshot', digest: 'snapshot-digest', baseBranch: input.baseBranch,
      headBranch: input.headBranch, baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) }),
    'task.base-preview': input => ({ origin: input.baseOrigin, remoteName: input.baseOrigin === 'remote' ? 'origin' : undefined,
      baseRef: input.baseBranch || input.revision, headRef: input.headBranch || input.revision,
      baseSha: 'a'.repeat(40), headSha: input.gitSnapshotId === 'git-snapshot' ? 'bbb' : 'b'.repeat(40), profile: input.profile,
      expectedBranch: input.baseBranch || input.revision, workspaceBranch: input.workspaceBranch, conflicts: [], digest: 'base-choice-digest' }),
    'task.continuation-model-previews': () => ({}),
    'task.limits-preview': input => ({...input,limits:{tokens:input.overrides?.tokens??1000000},
      origins:{tokens:input.overrides?.tokens===undefined?'legacy':'activity'},revision:0,digest:'token-preview'}),
    'task.create': input => { Object.assign(task, input, { status: 'draft' }); state.tasks = [task]; return task },
    'task.inspect': () => ({ task, proposals: [proposal], events: [], instructions: { source: project.instructionsRoot, digest: 'frozen', changed: false } }),
    'proposal.decide': input => { proposal.status = input.decision === 'approve' ? 'applied' : 'rejected'; return proposal },
    'proposal.revise': () => proposal,
    'feedback.list': () => [],
    'project.metrics': () => ({ feedback: 0, proposals: 0 }),
    'project.skills': () => [],
    'connector.connect': () => ({ status: 'authorization_required', authorizationUrl: 'https://provider.example/authorize' }),
    ...overrides.commands,
  }
  const fetch = async (url, init) => {
    if (url === '/api/session') return new Response(JSON.stringify({ token: 'fixture-token' }))
    assert.equal(init.headers['X-Engineer-Token'], 'fixture-token')
    const request = JSON.parse(init.body); calls.push(request)
    assert.ok(commands[request.command], 'Unexpected command: ' + request.command)
    const result = await commands[request.command](request.input)
    return result instanceof Response ? result : new Response(JSON.stringify(result))
  }
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  await new AsyncFunction('document','window','localStorage','location','fetch','setInterval','clearInterval','setTimeout', readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'))(
    dom.window.document,dom.window,dom.window.localStorage,dom.window.location,fetch,callback=>{timers.push(callback);return timers.length},()=>{},overrides.timeout||setTimeout)
  const click = async text => {
    // Browser click events run after pending preview microtasks.
    if(['Criar atividade','Create activity'].includes(text))await new Promise(resolve=>setImmediate(resolve))
    const node = [...dom.window.document.querySelectorAll('button')].find(node => node.textContent === text || node.getAttribute('aria-label') === text)
    assert.ok(node, 'Missing button: ' + text); await node.onclick()
  }
  const navigate = async page => { dom.window.history.replaceState(null, '', '#' + page); await dom.window.onhashchange() }
  return { dom, document: dom.window.document, state, task, proposal, calls, click, navigate, timers, commands }
}

for (const locale of ['pt-BR','en']) {
  test('prevention preserves selection while history loads and confirms only the current preview in '+locale,async t=>{
    const en=locale==='en'
    const recommendation={id:'a'.repeat(64),kind:'documentation',action:'document_execution_check',selectable:true}
    const report={digest:'report-digest',recurrenceCount:1,failedAttempts:0,causes:[{id:'cause',count:2,paths:['file.txt'],
      classification:'possible_guidance_gap',occurrences:[{stage:'review',resultIndex:2,round:0,disposition:'remediate'}],
      recommendations:[recommendation]}]}
    let release
    let delayed=true, releaseHistory, historyStarted
    const historyPending=new Promise(resolve=>{historyStarted=resolve})
    const historyPage=(ids,nextOffset=null)=>({projectId:'project',activities:ids.map(id=>({id})),nextOffset})
    const packet=id=>({id,projectId:'project',reportDigest:'report-digest',digest:'draft-digest',
      base:{revision:'fixture-sha',conflicts:[]},paths:['AGENTS.md'],
      limits:{tokens:'unlimited',maxAttempts:21,maxRemediationRounds:2,maxCallsPerProvider:6}})
    const sut=await makeSut(t,{state:{settings:{locale}},commands:{
      'task.prevention-list':({offset})=>offset===50 ? historyPage(['older']) : new Promise(resolve=>{
        releaseHistory=()=>resolve(historyPage(['task','historical'],50))
        historyStarted()
      }),
      'task.prevention-report':({id})=>({id,projectId:'project',report}),
      'task.prevention-followup-preview':({id})=>delayed ? new Promise(resolve=>{release=()=>resolve(packet(id))}) : packet(id),
      'task.prevention-followup-prepare':()=>({id:'draft'}),
    }})
    Object.assign(sut.task,{status:'ready_for_manual_review',stage:'done'})
    sut.state.tasks=[sut.task]
    await sut.navigate('tasks')
    await sut.click(en?'Open activity':'Abrir atividade')
    const history=sut.click(en?'Browse prevention history':'Consultar histórico de prevenção')
    await historyPending
    const panel=sut.document.querySelector('[data-review-prevention]')
    const select=panel.querySelector('select')
    const check=(checked=true)=>{const box=panel.querySelector('input[type=checkbox]');box.checked=checked;box.onchange()}
    const preview=en?'Preview prevention draft':'Conferir rascunho de prevenção'
    check()
    assert.deepEqual([...select.options].map(option=>option.value),['task'])
    releaseHistory()
    await history
    assert.deepEqual([...select.options].map(option=>option.value),['task','historical'])
    assert.ok(panel.querySelector('input[type=checkbox]').checked)
    await sut.click(en?'More activities':'Mais atividades')
    assert.deepEqual([...select.options].map(option=>option.value),['task','historical','older'])
    assert.ok(panel.querySelector('input[type=checkbox]').checked)
    assert.deepEqual(sut.calls.filter(call=>call.command==='task.prevention-list').map(call=>call.input),
      [{projectId:'project'},{projectId:'project',offset:50}])
    const pending=sut.click(preview)
    for(let spin=0;!release && spin<40;spin++)await new Promise(resolve=>setImmediate(resolve))
    assert.equal(typeof release,'function')
    select.value='historical'
    await select.onchange()
    release()
    await pending
    assert.equal(panel.querySelector('[name=preventionNote]'),null)
    assert.equal(sut.calls.some(call=>call.command==='task.prevention-followup-prepare'),false)
    delayed=false
    check()
    await sut.click(preview)
    const confirmation=panel.querySelector('[data-prevention-confirmation]')
    assert.match(confirmation.textContent,/historical.*fixture-sha.*AGENTS.md/s)
    for(const text of en
      ? ['Activity limits','No activity token limit','Maximum stage attempts · 21','Remediation rounds · 2','Calls per provider · 6']
      : ['Limites da atividade','Sem limite de tokens da atividade','Máximo de etapas · 21','Rodadas de ajustes · 2','Chamadas por provedor · 6']){
      assert.ok(confirmation.textContent.includes(text),text)
    }

    const destination=panel.querySelector('[name=documentation]')
    destination.value='docs/alternate.md'
    destination.oninput()
    assert.equal(panel.querySelector('[name=preventionNote]'),null)
    destination.value=''
    destination.oninput()
    await sut.click(preview)
    check(false)
    assert.equal(panel.querySelector('[name=preventionNote]'),null)
    check()
    await sut.click(preview)
    await [...confirmation.querySelectorAll('button')].find(button=>button.textContent===(en?'Cancel':'Cancelar')).onclick()
    assert.equal(panel.querySelector('[name=preventionNote]'),null)
    assert.equal(sut.calls.some(call=>call.command==='task.prevention-followup-prepare'),false)
    await sut.click(preview)
    const create=en?'Create linked draft':'Criar rascunho vinculado'
    await sut.click(create)
    assert.equal(sut.calls.some(call=>call.command==='task.prevention-followup-prepare'),false)
    panel.querySelector('[name=preventionNote]').value='Confirm fixture'
    await sut.click(create)
    const prepared=sut.calls.filter(call=>call.command==='task.prevention-followup-prepare')
    assert.deepEqual(prepared.map(call=>call.input),[{id:'historical',projectId:'project',recommendationIds:[recommendation.id],
      digest:'draft-digest',confirm:true,note:'Confirm fixture'}])
    assert.ok(sut.calls.some(call=>call.command==='task.inspect' && call.input.id==='draft'))
  })

  test('prevention discards superseded history pages and pages from a closed activity in '+locale,async t=>{
    const en=locale==='en'
    const historyPage=(id,nextOffset=null)=>({projectId:'project',activities:[{id}],nextOffset})
    let initialReads=0, releasePage
    const sut=await makeSut(t,{state:{settings:{locale}},commands:{
      'task.prevention-list':({offset})=>offset
        ? new Promise(resolve=>{releasePage=id=>resolve(historyPage(id))})
        : ++initialReads===1 ? historyPage('historical',50) : historyPage('latest',100),
      'task.prevention-report':({id})=>({id,projectId:'project',report:null}),
    }})
    Object.assign(sut.task,{status:'ready_for_manual_review',stage:'done'})
    sut.state.tasks=[sut.task]
    await sut.navigate('tasks')
    await sut.click(en?'Open activity':'Abrir atividade')
    const browse=en?'Browse prevention history':'Consultar histórico de prevenção'
    const more=en?'More activities':'Mais atividades'
    await sut.click(browse)
    const select=sut.document.querySelector('[data-review-prevention] select')
    const options=()=>[...select.options].map(option=>option.value)
    const older=sut.click(more)
    const releaseOlder=releasePage
    await sut.click(browse)
    releaseOlder('superseded')
    await older
    assert.deepEqual(options(),['task','historical','latest'])

    const closing=sut.click(more)
    sut.document.querySelector('dialog').close()
    releasePage('closed')
    await closing
    assert.deepEqual(options(),['task','historical','latest'])
    assert.deepEqual(sut.calls.filter(call=>call.command==='task.prevention-list').map(call=>call.input.offset),
      [undefined,50,undefined,100])
  })

  test('client permissions isolate shared projects, mobile trust and Full Auto reads in '+locale,async t=>{
    const en=locale==='en'
    const first='engineer-factory-0123456789abcdef',second='engineer-factory-fedcba9876543210'
    const shared={id:'project',name:'Fixture project'},extra={id:'other',name:'Other project'}
    let status='disabled',removed=false,recovery='restore_and_recheck'
    const sut=await makeSut(t,{state:{projects:[shared,extra],settings:{locale,concurrency:2}},commands:{
      'factory.clients':()=>({clients:[first,second],incomplete:false}),
      'factory.mobile-preview':({client})=>({client,projects:removed?[]:client===first?[shared,extra]:[shared],
        trusted:!removed&&client===first?[shared.id]:[],digest:'private-preview'}),
      'full-auto.status':input=>({status,recovery,policy:status==='disabled'?null:{...input,mode:status==='expired'?'temporary':'persistent',
        expiresAt:status==='expired'?'2020-01-01T00:00:00.000Z':null,paths:['src/','tests/sample.mjs','/private/location','../private'],
        digest:'private-policy',routes:[{model:'private-model'}]}}),
    }})
    await sut.navigate('projects')
    const start=sut.calls.length
    await sut.click(en?'Client permissions':'Permissões dos clientes')
    const dialog=sut.document.querySelector('dialog[open]')
    const inspect=en?'Check Full Auto':'Consultar Full Auto'
    assert.deepEqual(sut.calls.slice(start),[{command:'factory.clients',input:{}}])
    await sut.click(first)
    assert.deepEqual(sut.calls.at(-1),{command:'factory.mobile-preview',input:{client:first}})
    const projectCard=project=>{
      const heading=[...dialog.querySelectorAll('section.card > h4')].find(node=>node.textContent===project.name+' · '+project.id)
      assert.ok(heading,'Missing project card: '+project.id)
      return heading.parentElement
    }
    const check=async(client,project)=>{
      const card=projectCard(project)
      const button=[...card.querySelectorAll('button')].find(node=>node.textContent===inspect)
      assert.ok(button,'Missing policy check: '+project.id)
      const before=sut.calls.length
      await button.onclick()
      assert.deepEqual(sut.calls.slice(before),[{command:'full-auto.status',input:{client,projectId:project.id}}])
      return card.querySelector(':scope > div')
    }
    const trusted=en?'Persistent mobile trust':'Confiança móvel persistente'
    const untrusted=en?'No persistent mobile trust':'Sem confiança móvel persistente'
    assert.equal(projectCard(shared).querySelector(':scope > p').textContent,trusted)
    assert.equal(projectCard(extra).querySelector(':scope > p').textContent,untrusted)
    for(const text of ['factory_capabilities {}','factory_mobile {"projectId":"project","operation":"status"}',
      'compatible','supported','enabled','persistent','elicitation.form','until','Dot','Orca Relay','factory_select',
      en?'cellular connectivity are unverified':'conectividade celular não foram verificados',
      en?'subscriptions only':'somente assinaturas',en?'human review':'revisão humana'])assert.ok(dialog.textContent.includes(text),text)
    assert.equal(sut.calls.slice(start).length,2)
    for(const [value,pt,label] of [['disabled','Desativado','Disabled'],['active','Ativo','Active'],['revoked','Revogado','Revoked'],
      ['expired','Expirado','Expired'],['stale','Autorização desatualizada','Stale authorization']]){
      status=value
      const result=await check(first,shared)
      const paragraphs=[...result.querySelectorAll(':scope > p')].map(node=>node.textContent)
      assert.equal(paragraphs[0],'Full Auto · '+(en?label:pt))
      assert.equal(result.textContent.includes('src/'),value!=='disabled')
      const persistent=en?'Persistent':'Persistente',temporary=en?'Temporary':'Temporário'
      assert.deepEqual(paragraphs.filter(text=>text===persistent||text===temporary),
        value==='disabled'?[]:[value==='expired'?temporary:persistent])
      if(value==='expired'){
        const expiration=new Date('2020-01-01T00:00:00.000Z').toLocaleString(en?'en-US':'pt-BR')
        assert.ok(paragraphs.includes((en?'Expiration · ':'Expiração · ')+expiration))
      }
      if(value==='stale'){
        assert.ok(!result.textContent.includes(en?'Full Auto · Active':'Full Auto · Ativo'))
        assert.ok(result.textContent.includes(en?'Restore the approved conditions':'Restaure as condições aprovadas'))
        recovery='new_approval'
        const invalidated=await check(first,shared)
        assert.ok(invalidated.textContent.includes(en?'A new approval is required':'É necessária uma nova aprovação'))
        assert.ok(!invalidated.textContent.includes(en?'Restore the approved conditions':'Restaure as condições aprovadas'))
        assert.ok(dialog.textContent.includes(en?'may become active again if the approved conditions are restored':'pode voltar a valer se as condições aprovadas forem restauradas'))
        assert.ok(dialog.textContent.includes(en?'Revoke the authorization to prevent reuse':'Revogue a autorização para impedir sua reutilização'))
      }
      assert.doesNotMatch(dialog.textContent,/private-|\/private|\.\.\/private/)
    }
    status='expired'
    const extraResult=await check(first,extra)
    assert.equal(extraResult.querySelector('p').textContent,en?'Full Auto · Expired':'Full Auto · Expirado')
    assert.equal(extraResult.querySelectorAll(':scope > p')[1].textContent,en?'Temporary':'Temporário')
    assert.equal(projectCard(shared).querySelector(':scope > div > p').textContent,
      en?'Full Auto · Stale authorization':'Full Auto · Autorização desatualizada')
    await sut.click(second)
    assert.ok(!dialog.textContent.includes(extra.name))
    assert.ok(!dialog.textContent.includes('src/'))
    assert.equal(projectCard(shared).querySelector(':scope > p').textContent,untrusted)
    status='disabled'
    const secondResult=await check(second,shared)
    assert.equal(secondResult.textContent,en?'Full Auto · Disabled':'Full Auto · Desativado')
    removed=true
    await sut.click(en?'Refresh permissions':'Atualizar permissões')
    await sut.click(first)
    assert.ok(dialog.textContent.includes(en?'No shared projects.':'Nenhum projeto compartilhado.'))
    assert.ok(!dialog.textContent.includes(inspect))
    removed=false
    await sut.click(second)
    await sut.click(en?'Manage Full Auto':'Gerenciar Full Auto')
    assert.equal(dialog.querySelector('input').value,second)
    assert.deepEqual(sut.calls.at(-1),{command:'full-auto.status',input:{projectId:shared.id,client:second}})
    assert.ok(sut.calls.slice(start).every(({command})=>['factory.clients','factory.mobile-preview','full-auto.status'].includes(command)))
  })

  test('Full Auto management reports initial read failures and recovers in '+locale,async t=>{
    const en=locale==='en',client='engineer-factory-0123456789abcdef'
    const shared={id:'project',name:'Fixture project'}
    let fail=true
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'factory.clients':()=>({clients:[client],incomplete:false}),
      'factory.mobile-preview':()=>({client,projects:[shared],trusted:[]}),
      'full-auto.status':()=>{
        if(fail)throw new Error('/private/policy-details')
        return {status:'disabled',policy:null}
      },
    }})
    await sut.navigate('projects')
    await sut.click(en?'Client permissions':'Permissões dos clientes')
    await sut.click(client)
    const start=sut.calls.length
    await sut.click(en?'Manage Full Auto':'Gerenciar Full Auto')
    const dialog=sut.document.querySelector('dialog[open]')
    const panel=dialog.querySelector('section')
    assert.equal(dialog.querySelector('input').value,client)
    assert.equal(panel.querySelector('.error').textContent,en?'Read unavailable. Try checking the policy again.':
      'Consulta indisponível. Tente consultar a política novamente.')
    assert.doesNotMatch(dialog.textContent,/private|policy-details/)
    const read={command:'full-auto.status',input:{projectId:shared.id,client}}
    assert.deepEqual(sut.calls.slice(start),[read])
    fail=false
    await sut.click(en?'Check policy':'Consultar política')
    assert.equal(panel.textContent,en?'Disabled':'Desativado')
    assert.equal(panel.querySelector('.error'),null)
    assert.deepEqual(sut.calls.slice(start),[read,read])
  })

  test('Full Auto management discards obsolete initial reads in '+locale,async t=>{
    const en=locale==='en',first='engineer-factory-0123456789abcdef',second='engineer-factory-fedcba9876543210'
    const shared={id:'project',name:'Fixture project'}
    let pending
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'factory.clients':()=>({clients:[first,second],incomplete:false}),
      'factory.mobile-preview':({client})=>({client,projects:[shared],trusted:[]}),
      'full-auto.status':({client})=>client===first?pending.promise:{status:'disabled',policy:null},
    }})
    await sut.navigate('projects')
    const start=sut.calls.length
    for(const scenario of ['client','revision','closed','replaced']){
      pending=Promise.withResolvers()
      await sut.click(en?'Client permissions':'Permissões dos clientes')
      await sut.click(first)
      const opening=sut.click(en?'Manage Full Auto':'Gerenciar Full Auto')
      const dialog=sut.document.querySelector('dialog[open]')
      const panel=dialog.querySelector('section')
      const client=dialog.querySelector('input')
      assert.equal(client.value,first)
      assert.deepEqual(sut.calls.at(-1),{command:'full-auto.status',input:{projectId:shared.id,client:first}})
      if(scenario==='client'){
        client.value=second
        client.dispatchEvent(new sut.dom.window.Event('input'))
        await sut.click(en?'Check policy':'Consultar política')
        assert.equal(panel.textContent,en?'Disabled':'Desativado')
      }else if(scenario==='revision'){
        const paths=dialog.querySelector('textarea')
        paths.value='src/'
        paths.dispatchEvent(new sut.dom.window.Event('input'))
      }else if(scenario==='closed')dialog.close()
      else await sut.click(en?'Client permissions':'Permissões dos clientes')
      const before=dialog.textContent
      if(scenario==='replaced')pending.resolve({status:'active',policy:{client:first,projectId:shared.id,digest:'private-result'}})
      else pending.reject(new Error('/private/late-policy'))
      await opening
      assert.equal(dialog.textContent,before)
      assert.equal(panel.textContent,scenario==='client'?(en?'Disabled':'Desativado'):'')
      assert.doesNotMatch(dialog.textContent,/private-result|late-policy/)
      if(dialog.open)dialog.close()
    }
    assert.ok(sut.calls.slice(start).every(({command})=>['factory.clients','factory.mobile-preview','full-auto.status'].includes(command)))
  })

  test('client permissions discard delayed reads and sanitize incomplete or failed responses in '+locale,async t=>{
    const en=locale==='en',first='engineer-factory-0123456789abcdef',second='engineer-factory-fedcba9876543210'
    const shared={id:'project',name:'Fixture project'}
    let inventory={clients:[],incomplete:false},release,mode='slow'
    const delayed=()=>new Promise(resolve=>{release=resolve})
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'factory.clients':()=>inventory,
      'factory.mobile-preview':({client})=>{
        if(client===first&&mode==='slow')return delayed()
        if(mode==='failure')throw new Error('/private/connection')
        return {client:mode==='mismatch'?first:client,projects:[shared],trusted:[]}
      },
      'full-auto.status':({client})=>mode==='slow'?delayed():{status:'active',policy:{client,projectId:'wrong',paths:['private-result']}},
    }})
    await sut.navigate('projects')
    await sut.click(en?'Client permissions':'Permissões dos clientes')
    const dialog=sut.document.querySelector('dialog[open]')
    const inspect=en?'Check Full Auto':'Consultar Full Auto'
    const unavailable=en?'Read unavailable':'Consulta indisponível'
    assert.ok(dialog.textContent.includes(en?'No active administrative connections.':'Nenhuma conexão administrativa ativa.'))
    inventory={clients:[first,second],incomplete:true}
    await sut.click(en?'Refresh permissions':'Atualizar permissões')
    assert.ok(dialog.textContent.includes(en?'Incomplete inventory':'Inventário incompleto'))
    const pending=sut.click(first)
    await sut.click(second)
    release({client:first,projects:[{id:'late',name:'Late project'}],trusted:[]})
    await pending
    assert.ok(!dialog.textContent.includes('Late project'))
    assert.ok(dialog.textContent.includes(shared.name))
    const policy=sut.click(inspect)
    mode='ready'
    await sut.click(first)
    release({status:'active',policy:{client:second,projectId:shared.id,paths:['private-result']}})
    await policy
    assert.ok(!dialog.textContent.includes('private-result'))
    await sut.click(inspect)
    assert.ok(dialog.textContent.includes(unavailable))
    assert.ok(!dialog.textContent.includes('private-result'))
    for(mode of ['mismatch','failure']){
      await sut.click(second)
      assert.ok(dialog.textContent.includes(unavailable))
      assert.ok(!dialog.textContent.includes(inspect))
      assert.ok(!dialog.textContent.includes('/private/connection'))
    }
  })

  test('persistent Full Auto batch displays exact scopes and discards edited or delayed previews in '+locale,async t=>{
    const en=locale==='en',client='engineer-factory-0123456789abcdef'
    const projects=[{id:'project',name:'Fixture project'},{id:'second',name:'<b>Second</b>'},{id:'future',name:'Unselected'}]
    const selection=[{projectId:'project',paths:['src/a.mjs']},{projectId:'second',paths:['tests/']}]
    const items=selection.map(({projectId,paths})=>({projectId,policy:{projectId,client,paths,mode:'persistent',
      version:2,expiresAt:null,digest:'digest-'+projectId,subscriptionOnly:true}}))
    const packet={client,items,digest:'aggregate-digest',until:Date.now()+300000}
    let release,delay=true
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'full-auto.batch-projects':input=>{assert.deepEqual(input,{client});return {client,projects}},
      'full-auto.batch-preview':input=>{
        assert.deepEqual(input,{client,projects:selection})
        return delay?new Promise(resolve=>{release=resolve}):packet
      },
      'full-auto.batch-enable':input=>{
        assert.deepEqual(input,{client,digest:packet.digest,items:items.map(({projectId,policy})=>({projectId,digest:policy.digest}))})
        return {...input,status:'enabled'}
      },
    }})
    await sut.navigate('projects');await sut.click('Full Auto')
    const dialog=sut.document.querySelector('dialog[open]')
    dialog.querySelector('input').value=client
    await sut.click(en?'Enable for multiple projects':'Ativar em vários projetos')
    const checks=[...dialog.querySelectorAll('input[type=checkbox]')],paths=[...dialog.querySelectorAll('textarea')]
    assert.equal(checks.length,3);assert.ok(checks.every(node=>!node.checked));assert.ok(paths.every(node=>node.disabled))
    assert.ok(dialog.textContent.includes('<b>Second</b>'));assert.equal(dialog.querySelector('fieldset b'),null)
    for(const [index,item] of selection.entries()){checks[index].click();paths[index].value=item.paths[0]}
    const review=en?'Preview batch':'Ver lote',authorize=en?'Confirm in desktop dialog':'Confirmar no diálogo do sistema'
    const pending=sut.click(review)
    await new Promise(resolve=>setImmediate(resolve))
    checks[1].click();release(packet);await pending
    assert.ok(!dialog.textContent.includes(packet.digest))
    checks[1].click();delay=false;await sut.click(review)
    assert.ok(dialog.textContent.includes(packet.digest));assert.ok(dialog.textContent.includes('digest-second'))
    assert.ok(dialog.textContent.includes('src/a.mjs'));assert.ok(dialog.textContent.includes('tests/'))
    assert.ok(dialog.textContent.includes(new Date(packet.until).toISOString()))
    paths[0].value='edited';paths[0].dispatchEvent(new sut.dom.window.Event('input'))
    assert.ok(!dialog.textContent.includes(packet.digest))
    assert.ok(!sut.calls.some(item=>item.command==='full-auto.batch-enable'))
    paths[0].value='src/a.mjs';await sut.click(review);await sut.click(authorize)
    assert.ok(dialog.textContent.includes(en?'Persistent policies enabled.':'Políticas persistentes ativadas.'))
    assert.equal(sut.calls.filter(item=>item.command==='full-auto.batch-enable').length,1)
    assert.ok(!sut.calls.some(item=>['full-auto.enable','full-auto.start','task.create','task.start'].includes(item.command)))
  })
  test('Full Auto requires the displayed policy and invalidates edited previews in '+locale,async t=>{
    const en=locale==='en'
    const policy={version:2,mode:'temporary',expiresAt:new Date(Date.now()+86400000).toISOString(),projectId:'project',client:'engineer-factory-0123456789abcdef',paths:['file.txt'],
      digest:'displayed-full-auto-digest',branch:'develop',sha:'a'.repeat(40),routes:[{stage:'plan',provider:'codex'}]}
    let status='disabled'
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'full-auto.status':()=>({status,policy:status==='disabled'?null:{...policy,...(status==='revoked'&&{revokedAt:'now'})}}),
      'full-auto.preview':input=>{assert.deepEqual(input.paths,['file.txt']);assert.equal(input.client,policy.client);return {...policy,mode:input.mode,expiresAt:input.mode==='persistent'?null:policy.expiresAt}},
      'full-auto.enable':input=>{assert.deepEqual(input,{projectId:'project',client:policy.client,digest:policy.digest,confirm:true});status='active';return {status,policy}},
      'full-auto.disable':input=>{assert.deepEqual(input,{projectId:'project',client:policy.client,digest:policy.digest});status='revoked';return {status,policy}},
    }})
    await sut.navigate('projects');await sut.click('Full Auto')
    const dialog=sut.document.querySelector('dialog[open]')
    const client=dialog.querySelector('input'),paths=dialog.querySelector('textarea')
    client.value=policy.client;paths.value='file.txt'
    const preview=en?'Preview policy':'Ver política'
    const authorize=en?'Authorize Full Auto':'Autorizar Full Auto'
    await sut.click(preview)
    assert.ok(dialog.textContent.includes(policy.digest))
    assert.ok(dialog.textContent.includes(policy.client))
    assert.equal([...dialog.querySelectorAll('button')].find(node=>node.textContent===authorize).disabled,true)
    paths.value='other.txt';paths.dispatchEvent(new sut.dom.window.Event('input'))
    assert.ok(!dialog.textContent.includes(policy.digest))
    assert.ok(!sut.calls.some(item=>item.command==='full-auto.enable'))
    paths.value='file.txt';await sut.click(preview)
    const mode=dialog.querySelector('select')
    assert.equal(mode.value,'temporary')
    mode.value='persistent';mode.dispatchEvent(new sut.dom.window.Event('change'))
    assert.ok(!dialog.textContent.includes(policy.digest))
    await sut.click(preview)
    assert.ok(dialog.textContent.includes('"expiresAt": null'))
    assert.equal(sut.calls.filter(item=>item.command==='full-auto.preview').at(-1).input.mode,'persistent')
    client.value='engineer-factory-fedcba9876543210';client.dispatchEvent(new sut.dom.window.Event('input'))
    assert.ok(!dialog.textContent.includes(policy.digest))
    client.value=policy.client;client.dispatchEvent(new sut.dom.window.Event('input'))
    await sut.click(preview)
    policy.mode='persistent';policy.expiresAt=null
    dialog.querySelector('input[type=checkbox]').click()
    await sut.click(authorize)
    assert.equal(status,'active')
    await sut.click(en?'Revoke Full Auto':'Revogar Full Auto')
    assert.equal(status,'revoked')
    assert.ok(dialog.textContent.includes(en?'Revoked':'Revogado'))
  })
  test('Full Auto discards delayed status and preview responses for another client in '+locale,async t=>{
    const en=locale==='en'
    const first='engineer-factory-0123456789abcdef',second='engineer-factory-fedcba9876543210'
    let release
    const delayed=()=>new Promise(resolve=>{release=resolve})
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'full-auto.status':input=>input.client===first?delayed():{status:'disabled',policy:null},
      'full-auto.preview':delayed,
    }})
    await sut.navigate('projects');await sut.click('Full Auto')
    const dialog=sut.document.querySelector('dialog[open]')
    const client=dialog.querySelector('input')
    const choose=value=>{client.value=value;client.dispatchEvent(new sut.dom.window.Event('input'))}
    const stale={projectId:'project',client:first,version:2,mode:'temporary',expiresAt:new Date(Date.now()+86400000).toISOString(),digest:'other-client-digest'}
    choose(first)
    const inspect=en?'Check policy':'Consultar política'
    const pending=sut.click(inspect)
    await new Promise(resolve=>setImmediate(resolve))
    choose(second);await sut.click(inspect)
    release({status:'active',policy:stale});await pending
    assert.ok(!dialog.textContent.includes(stale.digest))
    assert.ok(dialog.textContent.includes(en?'Disabled':'Desativado'))
    choose(first);dialog.querySelector('textarea').value='file.txt'
    const preview=sut.click(en?'Preview policy':'Ver política')
    await new Promise(resolve=>setImmediate(resolve))
    choose(second);release(stale);await preview
    assert.ok(!dialog.textContent.includes(stale.digest))
    assert.equal(dialog.querySelector('input[type=checkbox]'),null)
    assert.ok(!sut.calls.some(item=>['full-auto.enable','full-auto.disable'].includes(item.command)))
  })
  test('outside delivery is checked on demand and survives opening the activity in '+locale,async t=>{
    const en=locale==='en',checkedAt='2026-12-20T12:34:56.000Z'
    const item={id:'task',title:'<img src=x>',state:'pull_request_open',checkedAt,stale:true,eligible:false,
      reasons:['local_work_at_risk','future_reason'],changedAfterReview:true,sharedWith:['peer-activity'],
      differingPaths:['src/<img src=x>.js'],atRiskCount:2,atRisk:[{path:'work/<script>test</script>',kind:'untracked'}],
      pull:{number:17,state:'open',url:'https://github.com/example/demo/pull/17'}}
    let sut
    sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'task.inspect':()=>({task:sut.task,outsideDelivery:item,proposals:[],events:[],instructions:{source:'fixture',changed:false}}),
      'task.delivery-check':({projectId,offset})=>({projectId,offset,total:1,nextOffset:null,items:[item]}),
    }})
    Object.assign(sut.task,{status:'ready_for_manual_review',stage:'done'})
    sut.state.tasks=[{...sut.task,outsideDelivery:{state:item.state,checkedAt,stale:true}}]
    await sut.navigate('tasks');await sut.document.querySelector('#refresh').onclick()
    assert.equal(sut.calls.some(call=>call.command==='task.delivery-check'),false)
    const card=()=>sut.document.querySelector('[data-activity-id="task"] [data-outside-delivery]')
    const summary=card().textContent
    assert.ok(summary.includes(en?'Pull request still open':'Pull request ainda aberto'))
    assert.ok(summary.includes(new Date(checkedAt).toLocaleString(en?'en-US':'pt-BR')))
    assert.ok(summary.includes(en?'Stale':'Desatualizada'))
    await sut.click(en?'Open activity':'Abrir atividade')
    const dialog=sut.document.querySelector('dialog[open]')
    assert.equal(dialog.querySelector('[data-outside-delivery]').textContent,summary)
    assert.equal(card().textContent,summary)
    assert.match(dialog.textContent,/Pull request #17/)
    assert.match(dialog.textContent,/peer-activity/);assert.match(dialog.textContent,/future_reason/)
    assert.ok(dialog.textContent.includes(en?'Content changed after review.':'O conteúdo mudou após a revisão.'))
    assert.ok(dialog.textContent.includes(en?'Branch or worktree shared':'Branch ou worktree compartilhada'))
    assert.ok(dialog.textContent.includes(en?'Local work at risk (2)':'Trabalho local em risco (2)'))
    assert.ok(dialog.textContent.includes(en?'Local work has no confirmed copy.':'Há trabalho local sem uma cópia confirmada.'))
    assert.ok(dialog.textContent.includes('src/<img src=x>.js'))
    assert.ok(dialog.textContent.includes('work/<script>test</script>'))
    assert.equal(dialog.querySelector('img,script'),null)
    assert.equal(dialog.querySelector('a[href*="github.com"]').href,item.pull.url)
    assert.equal(sut.calls.some(call=>call.command==='task.delivery-check'),false)
    dialog.close();item.pull.url='https://github.com.invalid/example/demo/pull/17'
    await sut.click(en?'Open activity':'Abrir atividade')
    assert.equal(dialog.querySelector('a[href*="github.com"]'),null)
    dialog.close();await sut.click(en?'Check outside deliveries':'Verificar entregas externas')
    assert.equal(sut.calls.filter(call=>call.command==='task.delivery-check').length,1)
    assert.equal(dialog.querySelector('img,script'),null)
    dialog.close();sut.state.tasks=[{...sut.task,organization:{state:'closed'},outsideDelivery:item}]
    await sut.document.querySelector('#refresh').onclick()
    assert.equal(sut.document.querySelector('#activity-list [data-outside-delivery]'),null)
  })

  for(const outcome of ['complete','failed','dismissed','stalled','closed','replaced'])test('outside delivery paging is '+outcome+' in '+locale,async t=>{
    const en=locale==='en',second=Promise.withResolvers(),started=Promise.withResolvers()
    const items=Array.from({length:50},(_,index)=>({id:'item-'+index,title:'Fixture '+index,state:'no_changes',eligible:false,
      checkedAt:'2026-12-20T12:34:56Z',reasons:['no_reviewed_content'],atRisk:[],atRiskCount:0}))
    const last={...items[0],id:'last',state:'merged',eligible:true,preselected:true,reasons:[]}
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'task.delivery-check':({projectId,offset})=>{
        if(offset===0)return {projectId,offset,total:51,listDigest:'first',nextOffset:50,items}
        started.resolve();return second.promise
      },
      'task.delivery-close-preview':({projectId,ids})=>({projectId,digest:'batch',items:ids.map(id=>id==='last'?last:items.find(item=>item.id===id))}),
    }})
    await sut.navigate('tasks')
    const checking=sut.click(en?'Check outside deliveries':'Verificar entregas externas')
    await started.promise
    const dialog=sut.document.querySelector('dialog[open]')
    assert.match(dialog.querySelector('[role=status]').textContent,/50 \/ 51/)
    if(outcome==='dismissed')dialog.close()
    if(outcome==='failed')second.reject(new Error('Synthetic page failure'))
    else if(outcome==='closed')second.resolve({projectId:'project',offset:50,total:50,listDigest:'changed',nextOffset:null,items:[]})
    else second.resolve({projectId:'project',offset:50,total:51,listDigest:outcome==='replaced'?'changed':'first',nextOffset:outcome==='dismissed'?100:outcome==='stalled'?50:null,items:[items[0],last]})
    await checking
    assert.deepEqual(sut.calls.filter(call=>call.command==='task.delivery-check').map(call=>call.input),
      [{projectId:'project',offset:0},{projectId:'project',offset:50}])
    if(outcome==='dismissed'){assert.equal(dialog.open,false);return}
    assert.match(dialog.textContent,/Fixture 0/)
    if(outcome!=='complete'){
      if(['closed','replaced'].includes(outcome))assert.match(dialog.querySelector('[role=status]').textContent,/50 \/ 51/)
      assert.ok(dialog.textContent.includes(en?'Check incomplete':'Verificação incompleta'))
      return
    }
    assert.match(dialog.querySelector('[role=status]').textContent,/51 \/ 51/)
    assert.ok(dialog.textContent.includes(en?'Activities in later previews · 1':'Atividades nas próximas prévias · 1'))
    await sut.click((en?'Preview closure':'Conferir encerramento')+' · 1–50')
    const {ids}=sut.calls.find(call=>call.command==='task.delivery-close-preview').input
    assert.equal(ids.length,50);assert.equal(new Set(ids).size,50);assert.equal(ids[0],'last')
    assert.equal(dialog.querySelectorAll('input:checked').length,0)
    assert.equal(sut.calls.some(call=>call.command==='task.delivery-close'),false)
  })

  for(const outcome of ['partial','stale','ineligible','rejected','timeout','lost'])test('outside closure handles '+outcome+' in '+locale,async t=>{
    const en=locale==='en',check=en?'Check outside deliveries':'Verificar entregas externas'
    const previewLabel=en?'Preview closure':'Conferir encerramento',applyLabel=en?'Close selected':'Encerrar selecionadas'
    const base={state:'merged',eligible:true,preselected:true,checkedAt:'2026-12-20T12:34:56Z',reasons:[],atRisk:[],atRiskCount:0}
    const items=[{...base,id:'first',title:'First'},{...base,id:'second',title:'Second',changedAfterReview:true,sharedWith:['peer'],
      state:'pull_request_open',pull:{number:9,state:'open',url:'javascript:alert(1)'}},
      {...base,id:'risk',title:'Local work',eligible:false,atRiskCount:1,atRisk:[{path:'keep.txt',kind:'uncommitted'}]},
      {...base,id:'unknown',title:'Unknown',state:'undetermined',eligible:false,reasons:['github_timeout']}]
    const ids=items.map(item=>item.id),pending=Promise.withResolvers(),started=Promise.withResolvers()
    let previews=0
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'task.delivery-check':({projectId,offset})=>({projectId,offset,total:4,nextOffset:null,items}),
      'task.delivery-close-preview':({projectId})=>{
        previews++
        return {projectId,digest:outcome==='stale'&&previews===3?'changed':'shown',
          items:outcome==='ineligible'&&previews===3?items.map(item=>item.id==='first'?{...item,eligible:false,atRiskCount:1}:item):items}
      },
      'task.delivery-close':()=>{started.resolve();return pending.promise},
    }})
    await sut.navigate('tasks');await sut.click(check);await sut.click(previewLabel)
    const dialog=sut.document.querySelector('dialog[open]')
    const find=text=>[...dialog.querySelectorAll('button')].find(node=>node.textContent===text)
    const writes=()=>sut.calls.filter(call=>call.command==='task.delivery-close')
    await find(en?'Cancel':'Cancelar').onclick()
    assert.equal(dialog.open,false);assert.equal(writes().length,0)
    await sut.click(check);await sut.click(previewLabel)
    const [first,second,risk,unknown,confirm]=dialog.querySelectorAll('input[type=checkbox]')
    assert.equal(dialog.querySelectorAll('input:checked').length,0)
    assert.equal(risk.disabled,true);assert.equal(unknown.disabled,true)
    assert.ok(dialog.textContent.includes(en?'Eligible for closure (2)':'Elegíveis para encerramento (2)'))
    assert.ok(dialog.textContent.includes(en?'Local work at risk (1)':'Trabalho local em risco (1)'))
    assert.ok(dialog.textContent.includes(en?'Undetermined (1)':'Não confirmadas (1)'))
    assert.match(dialog.textContent,/keep.txt/);assert.match(dialog.textContent,/Pull request #9/)
    assert.equal(dialog.querySelector('a[href^="javascript:"]'),null)
    const heading=dialog.querySelector('h2')
    assert.ok(heading)
    const note=dialog.querySelector('[name=deliveryNote]'),apply=find(applyLabel)
    assert.equal(note.maxLength,1000);assert.equal(apply.disabled,true)
    first.click();confirm.click();assert.equal(apply.disabled,true)
    note.value='Verified delivery';note.oninput();assert.equal(apply.disabled,false)
    second.click();assert.equal(confirm.checked,false);assert.equal(apply.disabled,true)
    confirm.click();assert.equal(apply.disabled,false)
    const submission=apply.onclick();await apply.onclick()
    if(['stale','ineligible'].includes(outcome)){
      await submission;assert.equal(writes().length,0)
    }else{
      await started.promise
      const close=dialog.querySelector('button.close')
      assert.equal(close.disabled,true)
      assert.equal(dialog.dispatchEvent(new sut.dom.window.Event('cancel',{cancelable:true})),false)
      assert.equal(writes().length,1)
      assert.deepEqual(writes()[0].input,{projectId:'project',ids,selectedIds:['first','second'],digest:'shown',note:'Verified delivery',confirm:true})
      const unavailable=outcome==='partial'?null:t.mock.method(sut.commands,'overview',()=>{
        throw new TypeError('Overview unavailable')
      },{times:1})
      if(outcome==='partial')pending.resolve({projectId:'project',results:[{id:'first',status:'closed'},{id:'second',status:'failed',reason:'activity_changed_or_active'}]})
      else if(outcome==='rejected')pending.resolve(Response.json({error:'Preview changed'},{status:400}))
      else if(outcome==='timeout')pending.reject(Object.assign(new Error('Timeout'),{name:'TimeoutError'}))
      else pending.reject(new TypeError('Lost response'))
      await submission;assert.equal(writes().length,1);assert.equal(close.disabled,false)
      if(unavailable)assert.equal(unavailable.mock.callCount(),1)
    }
    if(outcome!=='partial'){
      assert.equal(dialog.querySelector('h2'),heading)
      assert.equal(dialog.querySelector('[data-action-error]'),null)
      assert.equal(dialog.querySelectorAll('[role=alert]').length,1)
    }
    assert.equal(dialog.querySelectorAll('input:checked').length,0)
    assert.equal(find(applyLabel),undefined)
    if(outcome==='partial'){
      const results=[...dialog.querySelectorAll('section.card')].map(panel=>
        [...panel.querySelectorAll('strong,p')].map(node=>node.textContent))
      assert.deepEqual(results,[
        ['First · first',en?'Closed':'Encerrada'],
        ['Second · second',en?'Not closed':'Não encerrada',en?'The activity changed or is active.':'A atividade mudou ou está em uso.'],
      ])
    }else if(['lost','timeout'].includes(outcome)){
      assert.ok(dialog.textContent.includes(en?'Outcome unknown':'Resultado incerto'))
      assert.equal(find(en?'Create a new preview':'Gerar nova prévia'),undefined)
    }else{
      assert.ok(dialog.textContent.includes(en?'The preview changed or was rejected':'A prévia mudou ou foi recusada'))
      await find(en?'Create a new preview':'Gerar nova prévia').onclick()
      assert.equal(dialog.querySelectorAll('input:checked').length,0)
      assert.equal(find(applyLabel).disabled,true)
      assert.equal(writes().length,outcome==='rejected'?1:0)
    }
    assert.equal(sut.calls.some(call=>['task.organize','workspace.cleanup-apply'].includes(call.command)),false)
  })

  test('optional cleanup requires a fresh selection and explicit confirmation in '+locale,async t=>{
    const en=locale==='en',title=en?'Clean up worktrees':'Limpar worktrees',apply=en?'Remove selected':'Remover selecionadas'
    const preview={projectId:'project',digest:'displayed-digest',candidates:[
      {id:'principal',path:'/fixture/repository',branch:'main',head:'base',status:'blocked',blockers:['principal'],preserve:[]},
      {id:'eligible',path:'/fixture/linked',branch:null,head:'head',status:'eligible',blockers:[],preserve:[{path:'local/settings',kind:'file',ignored:true},{path:'node_modules',kind:'directory',ignored:true}]},
    ]}
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'workspace.cleanup-preview':()=>preview,
      'workspace.cleanup-apply':()=>({results:[{id:'eligible',status:'removed',recoveryId:'private-copy',recoveryRef:'refs/engineer-factory/recovery/fixture'}]}),
    }})
    await sut.navigate('projects');await sut.click(title)
    const dialog=sut.document.querySelector('dialog[open]')
    const [blocked,eligible,confirm]=dialog.querySelectorAll('input[type=checkbox]')
    assert.equal(blocked.disabled,true);assert.equal(eligible.checked,false);assert.equal(confirm.checked,false)
    assert.match(dialog.textContent,/displayed-digest/);assert.match(dialog.textContent,/local\/settings/)
    assert.ok(dialog.textContent.includes(en?'Principal checkout':'Checkout principal'))
    assert.ok(dialog.textContent.includes(en?'node_modules · ignored · move entire directory':'node_modules · ignorado · mover diretório inteiro'))
    assert.ok(dialog.textContent.includes(en?'remain in recovery even if removal fails':'permanecerão na recuperação mesmo se a remoção falhar'))
    const remove=[...dialog.querySelectorAll('button')].find(node=>node.textContent===apply)
    assert.equal(remove.disabled,true);eligible.click();assert.equal(remove.disabled,true)
    confirm.click();assert.equal(remove.disabled,false)
    await remove.onclick()
    assert.deepEqual(sut.calls.find(call=>call.command==='workspace.cleanup-apply').input,{projectId:'project',candidateIds:['eligible'],digest:'displayed-digest',confirm:true})
    assert.equal(dialog.open,true)
    assert.match(dialog.textContent,/worktree-recovery-private-copy/);assert.equal(dialog.querySelectorAll('input:checked').length,0)
    assert.match(dialog.textContent,/refs\/engineer-factory\/recovery\/fixture/)
    await [...dialog.querySelectorAll('button')].find(node=>node.textContent===(en?'Close':'Fechar')).onclick()
    assert.equal(dialog.open,false)
  })

  for(const outcome of ['partial','expired'])test('cleanup keeps a pending '+outcome+' response visible in '+locale,async t=>{
    const en=locale==='en',title=en?'Clean up worktrees':'Limpar worktrees'
    const candidates=['first','second'].map(id=>({id,path:'/fixture/'+id,branch:id,head:'head',status:'eligible',blockers:[],preserve:[]}))
    const request=Promise.withResolvers()
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'workspace.cleanup-preview':()=>({projectId:'project',digest:'fresh',candidates}),
      'workspace.cleanup-apply':()=>request.promise,
    }})
    await sut.navigate('projects');await sut.click(title)
    const dialog=sut.document.querySelector('dialog[open]')
    const find=text=>[...dialog.querySelectorAll('button')].find(node=>node.textContent===text)
    const cancelLabel=en?'Cancel':'Cancelar'
    await find(cancelLabel).onclick()
    assert.equal(dialog.open,false)
    assert.equal(sut.calls.some(call=>call.command==='workspace.cleanup-apply'),false)
    await sut.click(title)
    const [first,second,confirm]=dialog.querySelectorAll('input[type=checkbox]')
    first.click();second.click();confirm.click()
    const remove=find(en?'Remove selected':'Remover selecionadas'),cancel=find(cancelLabel),close=dialog.querySelector('button.close')
    const applying=remove.onclick()
    assert.equal(sut.calls.filter(call=>call.command==='workspace.cleanup-apply').length,1)
    assert.equal(cancel.disabled,true);assert.equal(close.disabled,true)
    assert.ok(dialog.textContent.includes(en?'Removal in progress':'Remoção em andamento'))
    await cancel.onclick();close.click()
    const event=name=>new sut.dom.window.Event(name,{cancelable:true})
    assert.equal(dialog.dispatchEvent(event('cancel')),false)
    assert.equal(close.form.dispatchEvent(event('submit')),false)
    assert.equal(dialog.open,true)
    if(outcome==='expired')request.reject(Error('Cleanup preview expired'))
    else request.resolve({results:[{id:'first',status:'removed'},{id:'second',status:'failed',reason:'git',recoveryId:'retained'}]})
    await applying
    assert.equal(dialog.open,true);assert.equal(close.disabled,false)
    assert.equal(dialog.dispatchEvent(event('cancel')),true)
    assert.equal(close.form.dispatchEvent(event('submit')),true)
    assert.equal(dialog.querySelectorAll('input:checked').length,0)
    assert.equal(sut.calls.filter(call=>call.command==='workspace.cleanup-apply').length,1)
    assert.ok(sut.calls.some(call=>call.command==='overview'&&call.input.fresh===true))
    if(outcome==='expired'){
      assert.ok(dialog.textContent.includes(en?'This preview could not be confirmed':'Não foi possível confirmar esta prévia'))
      assert.equal(remove.disabled,true);assert.equal(cancel.disabled,false)
      await find(title).onclick()
      assert.equal(dialog.open,true)
      assert.equal(dialog.querySelectorAll('input:checked').length,0)
      assert.equal(find(en?'Remove selected':'Remover selecionadas').disabled,true)
    }else{
      assert.ok(dialog.textContent.includes(en?'Git refused removal':'O Git recusou a remoção'))
      assert.match(dialog.textContent,/worktree-recovery-retained/)
      assert.match(dialog.textContent,/\/fixture\/first/)
      assert.match(dialog.textContent,/\/fixture\/second/)
    }
  })

  test('closing and archiving only offer cleanup in '+locale,async t=>{
    const en=locale==='en'
    for(const action of ['close','archive']){
      const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
        'task.organize':()=>({}),
        'workspace.cleanup-preview':()=>({projectId:'project',digest:'offered',candidates:[]}),
      }})
      sut.state.tasks=[sut.task];await sut.navigate('tasks')
      await sut.document.querySelector('[data-card-action=organize]').onclick()
      const dialog=sut.document.querySelector('dialog[open]')
      dialog.querySelector('[name=organizationAction]').value=action
      dialog.querySelector('[name=organizationNote]').value='Fixture decision'
      await dialog.querySelector('button[type=button]').onclick()
      assert.equal(sut.calls.find(call=>call.command==='task.organize')?.input.action,action)
      assert.equal(sut.calls.some(call=>call.command.startsWith('workspace.cleanup-')),false)
      assert.equal(dialog.open,true)
      const offer=[...dialog.querySelectorAll('button')].find(node=>node.textContent===(en?'Clean up worktrees':'Limpar worktrees'))
      assert.ok(offer);await offer.onclick()
      assert.equal(dialog.open,true);assert.match(dialog.textContent,/offered/)
      assert.equal(sut.calls.some(call=>call.command==='workspace.cleanup-apply'),false)
    }
  })

  test('runtime diagnostics are explicit, copyable and refreshable in '+locale,async t=>{
    const en=locale==='en'
    let count=0
    const report=()=>({
      codexSdk:{status:'installed',version:count===1?'0.173.0':'0.177.1',pin:'0.177.1',loadedVersion:count>=3?null:'0.173.0',installRequired:count===1,restartRequired:count<4,
        installCommand:'pnpm install --frozen-lockfile',updateCommands:['pnpm add --save-optional --save-exact @openai/codex-sdk@X.Y.Z','npm install --package-lock-only --ignore-scripts --include=optional']},
      codexCli:count===1?{status:'missing',version:null}:{status:'installed',version:'0.177.1'},
      agy:{status:'installed',version:'1.2.3',installation:'native',updateCommand:'agy update'},
      claude:{status:count===1?'unavailable':'installed',version:count===1?null:'2.1.3',installation:count===1?'unknown':'managed',
        updateCommand:null,officialUrl:'https://code.claude.com/docs/en/setup'},
      guidance:{sdk:'Review both lockfiles.',restart:'If the pinned version changed since startup or the loaded SDK differs from the installed or pinned version, finish installing dependencies and restart the Factory when idle before starting new activities. Check versions again after restarting.',native:'Use the original package manager.',models:'Choose the model separately.',endpoint:'OpenAI-compatible uses an operator-supplied endpoint.'},
    })
    const sut=await makeSut(t,{state:{projects:[],settings:{concurrency:2,...(en?{locale}:{})}},commands:{
      'factory.runtimes':input=>{assert.deepEqual(input,{});count++;return report()},
    }})
    await sut.navigate('connections')
    const panel=sut.document.querySelector('[data-provider-runtimes]')
    assert.ok(panel)
    assert.equal(count,0)
    const before=sut.calls.length
    const endpoint=sut.document.querySelector('[name=openaiBaseUrl]')
    endpoint.value='http://127.0.0.1:1234/v1'
    await sut.click(en?'Check versions':'Consultar versões')
    assert.equal(count,1)
    assert.match(panel.textContent,en?/Pinned version · 0.177.1/:/Versão fixada · 0.177.1/)
    assert.match(panel.textContent,en?/On disk · 0.173.0/:/Em disco · 0.173.0/)
    assert.match(panel.textContent,en?/Loaded in process · 0.173.0/:/Carregada no processo · 0.173.0/)
    const installNotice=en?/Install dependencies to use the pinned version/:/Instale as dependências para usar a versão fixada/
    const restartNotice=en?/Restart the Factory when idle/:/Reinicie a Factory quando estiver ociosa/
    assert.match(panel.textContent,installNotice)
    assert.match(panel.textContent,restartNotice)
    assert.match(panel.textContent,en?/Codex SDK CLI · Missing/:/CLI do SDK Codex · Ausente/)
    assert.match(panel.textContent,en?/Unavailable/:/Indisponível/)
    assert.match(panel.textContent,en?/Choose the model separately/:/Escolha o modelo separadamente/)
    assert.match(panel.textContent,/OpenAI-compatible/)
    const values=[...panel.querySelectorAll('input')].map(input=>input.value)
    assert.ok(values.includes('pnpm install --frozen-lockfile'))
    assert.ok(values.includes('agy update'))
    assert.ok(!values.includes('claude update'))
    assert.ok(values.includes('https://code.claude.com/docs/en/setup'))
    const agy=[...panel.querySelectorAll('input')].find(input=>input.value==='agy update')
    assert.ok(agy.readOnly)
    await sut.click(en?'Copy Antigravity agy':'Copiar Antigravity agy')
    assert.equal(sut.document.activeElement,agy)
    assert.equal(agy.selectionEnd,agy.value.length)
    let copied
    Object.defineProperty(sut.dom.window.navigator,'clipboard',{value:{writeText:async value=>{copied=value}}})
    await sut.click(en?'Copy Antigravity agy':'Copiar Antigravity agy')
    assert.equal(copied,'agy update')
    const {updateCommands}=report().codexSdk
    assert.equal(updateCommands.length,2)
    assert.deepEqual(values.filter(value=>updateCommands.includes(value)),updateCommands)
    for(const [index,command] of updateCommands.entries()){
      await sut.click((en?'Copy SDK update ':'Copiar atualização do SDK ')+(index+1))
      assert.equal(copied,command)
    }
    await sut.click(en?'Check again':'Consultar novamente')
    assert.equal(count,2)
    assert.match(panel.textContent,en?/On disk · 0\.177\.1/:/Em disco · 0\.177\.1/)
    assert.match(panel.textContent,en?/Codex SDK CLI · Installed · 0\.177\.1/:/CLI do SDK Codex · Instalado · 0\.177\.1/)
    assert.match(panel.textContent,en?/Claude Code · Installed · 2\.1\.3/:/Claude Code · Instalado · 2\.1\.3/)
    assert.match(panel.textContent,en?/Managed installation/:/Instalação gerenciada/)
    assert.ok(![...panel.querySelectorAll('input')].some(input=>input.value==='claude update'))
    await sut.click(en?'Copy official guide for Claude Code':'Copiar guia oficial de Claude Code')
    assert.equal(copied,'https://code.claude.com/docs/en/setup')
    assert.doesNotMatch(panel.textContent,installNotice)
    assert.match(panel.textContent,restartNotice)
    await sut.click(en?'Check again':'Consultar novamente')
    assert.equal(count,3)
    assert.match(panel.textContent,en?/Pinned version · 0\.177\.1 · On disk · 0\.177\.1 · Loaded in process · Not loaded yet/:/Versão fixada · 0\.177\.1 · Em disco · 0\.177\.1 · Carregada no processo · Ainda não carregada/)
    assert.doesNotMatch(panel.textContent,installNotice)
    assert.match(panel.querySelector('.callout').textContent,en?/Restart the Factory when idle before starting new activities/:/Reinicie a Factory quando estiver ociosa, antes de iniciar novas atividades/)
    assert.match(panel.textContent,en?/pinned version changed since startup/:/versão fixada mudou desde a inicialização/)
    assert.match(panel.textContent,en?/Check versions again after restarting/:/Consulte as versões novamente após reiniciar/)
    await sut.click(en?'Check again':'Consultar novamente')
    assert.equal(count,4)
    assert.match(panel.textContent,en?/Pinned version · 0\.177\.1 · On disk · 0\.177\.1 · Loaded in process · Not loaded yet/:/Versão fixada · 0\.177\.1 · Em disco · 0\.177\.1 · Carregada no processo · Ainda não carregada/)
    assert.equal(panel.querySelector('.callout'),null)
    assert.match(panel.textContent,en?/Check versions again after restarting/:/Consulte as versões novamente após reiniciar/)
    assert.equal(endpoint.value,'http://127.0.0.1:1234/v1')
    assert.deepEqual(sut.calls.slice(before).map(call=>call.command),['factory.runtimes','factory.runtimes','factory.runtimes','factory.runtimes'])
  })
}

test('runtime failures leave a retry without exposing raw errors or changing settings',async t=>{
  let reject
  const sut=await makeSut(t,{commands:{'factory.runtimes':()=>new Promise((resolve,fail)=>{reject=fail})}})
  await sut.navigate('connections')
  const pending=sut.click('Consultar versões')
  const panel=sut.document.querySelector('[data-provider-runtimes]')
  assert.match(panel.textContent,/Consultando versões/)
  reject(Error('private-token /private/path'))
  await pending
  assert.match(panel.textContent,/Não foi possível consultar/)
  assert.match(panel.textContent,/Consultar novamente/)
  assert.doesNotMatch(panel.textContent,/private-token|private\/path/)
  assert.ok(!sut.calls.some(call=>['factory.provider','factory.routing.preview','auth.start','auth.verify'].includes(call.command)))
})

function displayedBaseDigest(panel) {
  const prefix = 'Digest · '
  const lines = [...panel.querySelectorAll('p.path')].filter(node => node.textContent.startsWith(prefix))
  assert.equal(lines.length, 1)
  return lines[0].textContent.slice(prefix.length)
}

function searchClock(sut) {
  const { window } = sut.dom
  const pending = new Map()
  let next = 0
  const schedule = window.setTimeout.bind(window), cancel = window.clearTimeout.bind(window)
  window.setTimeout = (callback, delay, ...args) => {
    if (delay !== 250) return schedule(callback, delay, ...args)
    const id = --next
    pending.set(id, callback)
    return id
  }
  window.clearTimeout = id => { if (!pending.delete(id)) cancel(id) }
  return {
    type(value) {
      const input = sut.document.querySelector('#activity-search')
      input.value = value
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      return input
    },
    run() {
      assert.equal(pending.size, 1)
      const [[id, callback]] = pending
      pending.delete(id)
      return callback()
    },
    size: () => pending.size,
  }
}

function displayedActivities(sut) {
  return [...sut.document.querySelectorAll('#activity-list [data-activity-id]')].map(node => node.dataset.activityId).sort()
}

for (const locale of ['pt-BR','en']) test('empty production floor keeps registration and accessible navigation in '+locale, async t => {
  const sut = await makeSut(t, { state: { projects: [], settings: { concurrency: 2, locale } } })
  const en = locale === 'en'
  const stations = [...sut.document.querySelectorAll('#production-floor .floor-station')]
  assert.deepEqual(stations.map(node => node.dataset.station), ['planning','implementation','review'])
  assert.ok(stations.every(node => node.disabled && node.querySelector('.bay-count').textContent === '0'))
  assert.ok(stations.every(node => node.querySelector('.bay-art svg') && node.querySelector('.bay-screen')))
  assert.match(stations[0].getAttribute('aria-label'), en ? /Planning.*No active project/ : /Planejamento.*Sem projeto ativo/)
  assert.equal(sut.document.querySelector('#view .primary-action').textContent, en ? 'Add project' : 'Adicionar projeto')
  assert.equal(sut.document.querySelectorAll('nav a svg').length, 5)
  assert.equal(sut.document.querySelector('nav [aria-current=page]').hash, '#projects')
  await sut.click(en ? 'PT-BR' : 'EN')
  assert.equal(sut.document.querySelectorAll('nav a svg').length, 5)
  assert.equal(sut.document.querySelector('nav a').textContent, en ? 'Projetos' : 'Projects')
  await sut.click(en ? 'Adicionar projeto' : 'Add project')
  assert.ok(sut.document.querySelector('dialog [name=repository]'))
  assert.equal(sut.calls.some(call => call.command.startsWith('task.')), false)
})

test('floor counts and destinations use the same open work, including custom stages and final review', async t => {
  const sut = await makeSut(t)
  const item = (id,stage,status,extra={}) => ({ ...sut.task,id,objectiveId:id,title:id,stage,status,progress:null,...extra })
  sut.state.projects.push({ ...sut.state.projects[0], id:'other', name:'Other' })
  sut.state.tasks = [
    item('plan','plan','awaiting_plan_approval'),
    item('discovery','skill:discover','queued',{stages:['skill:discover','plan'],customSteps:[{stage:'skill:discover',mode:'read'}]}),
    item('write','skill:write','running',{customSteps:[{stage:'skill:write',mode:'write'}]}),
    item('human','done','ready_for_manual_review'),item('quality','quality','awaiting_findings_decision'),
    item('closed','execute','running',{organization:{state:'closed'}}),
    item('archived','review','failed',{organization:{state:'archived'}}),
    item('finished','plan','completed'),item('unknown','future','draft'),item('foreign','execute','queued',{projectId:'other'}),
  ]
  for (const [station,ids] of [['planning',['discovery','plan']],['implementation',['write']],['review',['human','quality']]]) {
    await sut.navigate('projects')
    const control=sut.document.querySelector('#production-floor [data-station='+station+']')
    assert.equal(control.querySelector('.bay-count').textContent, String(ids.length))
    assert.match(control.getAttribute('aria-label'), /Fixture project.*Abrir atividades/)
    await control.onclick()
    assert.equal(sut.dom.window.location.hash,'#tasks')
    assert.equal(sut.document.activeElement.id,'activity-search')
    assert.deepEqual(displayedActivities(sut),ids)
    await sut.click('Limpar filtros')
    assert.ok(displayedActivities(sut).includes('unknown'))
    assert.ok(!displayedActivities(sut).includes('archived'))
  }
  await sut.navigate('projects')
  const picker=sut.document.querySelector('#project');picker.value='other';picker.onchange()
  assert.equal(sut.document.querySelector('[data-station=implementation] .bay-count').textContent,'1')
  assert.equal(sut.document.querySelector('[data-station=review] .bay-count').textContent,'0')
  assert.equal(sut.document.querySelector('.project-card.selected').dataset.projectId,'other')
  assert.ok(sut.calls.every(call=>call.command==='overview'))
})

function assertOtherProjectSelected(sut,station,select){
  assert.equal(sut.document.querySelector('#project').value,'other')
  assert.equal(sut.dom.window.localStorage.getItem('engineer-project'),'other')
  assert.equal(sut.document.querySelector('.floor-heading p').textContent,'Other')
  assert.equal(sut.document.querySelector('.project-card.selected').dataset.projectId,'other')
  assert.equal(sut.document.querySelector('[data-project-id=project] [data-select-project]').disabled,false)
  assert.equal(select.disabled,true)
  assert.equal(station.isConnected,true)
  assert.equal(station.disabled,false)
  assert.equal(station.querySelector('.bay-count').textContent,'2')
  assert.match(station.getAttribute('aria-label'),/Other.*Atividades abertas 2/)
}

for (const outcome of ['delayed','failed']) test('project card selection synchronizes stations with a '+outcome+' overview', async t => {
  let overview={projects:[],workspaces:[],tasks:[]}
  const sut=await makeSut(t,{commands:{overview:()=>overview}})
  sut.state.projects.push({...sut.state.projects[0],id:'other',name:'Other'})
  const item=(id,projectId)=>({...sut.task,id,objectiveId:id,projectId,status:'draft',progress:null})
  sut.state.tasks=[item('first','project'),item('second','other'),item('third','other')]
  overview=sut.state
  await sut.navigate('projects')
  const station=sut.document.querySelector('#production-floor [data-station=implementation]')
  const select=sut.document.querySelector('[data-project-id=other] [data-select-project]')
  assert.equal(station.querySelector('.bay-count').textContent,'1')
  assert.match(station.getAttribute('aria-label'),/Fixture project/)
  const pending=Promise.withResolvers()
  overview=pending.promise
  const previousCalls=sut.calls.length
  const selection=select.onclick()
  assert.equal(sut.calls.length,previousCalls+1)
  assert.equal(sut.calls.at(-1).command,'overview')
  assertOtherProjectSelected(sut,station,select)
  if(outcome==='failed'){
    pending.reject(new Error('Overview unavailable'))
    await selection
    assert.equal(sut.document.querySelector('#notice').hidden,false)
    assertOtherProjectSelected(sut,station,select)
  }
  await station.onclick()
  assert.equal(sut.dom.window.location.hash,'#tasks')
  assert.deepEqual(displayedActivities(sut),['second','third'])
  if(outcome==='delayed'){
    pending.resolve({...sut.state,tasks:[]})
    await selection
    assert.deepEqual(displayedActivities(sut),['second','third'])
    assert.equal(sut.document.activeElement.id,'activity-search')
    assert.equal(sut.document.querySelector('#notice').hidden,true)
  }
  assert.ok(sut.calls.every(call=>call.command==='overview'))
})

test('floor polling updates the final running activity without closing project options or moving focus', async t => {
  const sut=await makeSut(t)
  Object.assign(sut.task,{status:'running',progress:null});sut.state.tasks=[sut.task]
  await sut.navigate('projects')
  const options=sut.document.querySelector('.project-card details');assert.equal(options.open,false)
  options.open=true
  const action=options.querySelector('button');action.focus()
  const build=sut.document.querySelector('[data-station=implementation]')
  assert.equal(build.dataset.state,'running')
  Object.assign(sut.task,{status:'ready_for_manual_review',stage:'done'})
  await sut.timers[0]()
  assert.equal(build.dataset.state,'idle')
  assert.equal(sut.document.querySelector('[data-station=review] .bay-count').textContent,'1')
  assert.equal(sut.document.activeElement,action);assert.equal(options.open,true)
  assert.equal(sut.document.querySelector('#attention-status').classList.contains('visually-hidden'),true)
  assert.equal(sut.document.querySelector('#attention-summary').textContent,'1 atividade precisa de atenção')
  sut.task.status='completed';await sut.timers[0]()
  assert.equal(sut.document.querySelector('[data-station=review] .bay-count').textContent,'0')
  assert.equal(sut.document.querySelector('#attention').hidden,true)
})

test('preserved project cards open current settings and retain the recipe digest displayed at opening', async t => {
  const sut=await makeSut(t,{commands:{'project.test-recipes':input=>{
    if(input.expectedDigest!==sut.state.projects[1].testRecipesDigest)throw new Error('Recipe digest changed')
    return input
  }}})
  const other={...sut.state.projects[0],id:'other',name:'Other',baseBranch:'old',autoConduct:false,testRecipesDigest:'old-digest'}
  sut.state.projects.push(other)
  sut.state.tasks=[{...sut.task,status:'running',progress:null}]
  await sut.navigate('projects')
  const options=sut.document.querySelector('[data-project-id=other] details')
  options.open=true
  const action=label=>[...options.querySelectorAll('button')].find(node=>node.textContent===label)
  const field=name=>sut.document.querySelector('#dialog [name='+name+']')
  const configure=action('Configurar')
  configure.focus()
  sut.state.projects[1]={...other,baseBranch:'current',autoConduct:true,model:'current-model',skills:{plan:'current-plan'},
    testRecipes:{typecheck:{command:'node',args:['current.mjs']}},testRecipesDigest:'displayed-digest'}
  await sut.timers[0]()
  assert.equal(sut.document.activeElement,configure)
  assert.equal(options.open,true)
  await configure.onclick()
  assert.equal(field('baseBranch').value,'current')
  assert.equal(field('autoConduct').checked,true)
  assert.equal(field('model').value,'current-model')
  assert.deepEqual(JSON.parse(field('skills').value),{plan:'current-plan'})
  sut.document.querySelector('#dialog').close()
  await action('Receitas de validação').onclick()
  assert.equal(field('typecheckEnabled').checked,true)
  assert.equal(field('typecheckCommand').value,'node')
  assert.deepEqual(JSON.parse(field('typecheckArgs').value),['current.mjs'])
  sut.state.projects[1]={...sut.state.projects[1],testRecipesDigest:'newer-digest'}
  await sut.timers[0]()
  await sut.click('Salvar receitas')
  const saved=sut.calls.find(call=>call.command==='project.test-recipes').input
  assert.equal(saved.id,'other')
  assert.equal(saved.expectedDigest,'displayed-digest')
  assert.equal(sut.document.querySelector('#dialog').open,true)
  assert.ok(sut.document.querySelector('[data-action-error]'))
  assert.equal(sut.document.querySelector('#project').value,'project')
  assert.equal(sut.calls.some(call=>call.command==='project.save'),false)
})

test('starting and cancelling a custom flow synchronizes the floor with its owning project', async t => {
  const activity={id:'inspect',label:'Inspect',target:'read',steps:[{stage:'review',label:'Review',mode:'read'}]}
  const sut=await makeSut(t,{commands:{'project.custom-activities':input=>({
    projectId:input.id,skills:[],stageBindings:{},customActivities:[activity],builtInStages:[{id:'review',label:'Review',mode:'read'}],
  })}})
  sut.state.projects.push({...sut.state.projects[0],id:'other',name:'Other',customActivities:[activity]})
  const item=(id,projectId)=>({...sut.task,id,objectiveId:id,projectId,status:'draft',progress:null})
  sut.state.tasks=[item('first','project'),item('second','other'),item('third','other')]
  await sut.navigate('projects')
  const station=sut.document.querySelector('#production-floor [data-station=implementation]')
  assert.equal(station.querySelector('.bay-count').textContent,'1')
  const options=sut.document.querySelector('[data-project-id=other] details')
  options.open=true
  await [...options.querySelectorAll('button')].find(node=>node.textContent==='Skills e fluxos').onclick()
  await sut.click('Iniciar')
  const dialog=sut.document.querySelector('#dialog')
  assert.equal(dialog.open,true)
  assert.equal(dialog.querySelector('[name=profile]').value,'custom:inspect')
  const select=sut.document.querySelector('[data-project-id=other] [data-select-project]')
  assertOtherProjectSelected(sut,station,select)
  const goal=dialog.querySelector('[name=goal]')
  goal.value='Keep this draft'
  goal.dispatchEvent(new sut.dom.window.Event('input',{bubbles:true}))
  await sut.timers[0]()
  assert.equal(dialog.querySelector('[name=goal]'),goal)
  assert.equal(goal.value,'Keep this draft')
  assert.match(station.getAttribute('aria-label'),/Other/)
  dialog.close()
  assert.equal(options.open,true)
  assert.equal(station.isConnected,true)
  await station.onclick()
  assert.deepEqual(displayedActivities(sut),['second','third'])
  assert.ok(sut.calls.every(call=>['overview','task.limits-preview','project.custom-activities'].includes(call.command)))
})

test('search combines immediate literal titles and debounced goal IDs with status and station filters', async t => {
  const sut=await makeSut(t,{commands:{'task.search-goals':()=>({ids:['title','goal','archive','foreign','review']})}})
  const item=(id,title,extra={})=>({...sut.task,id,title,objectiveId:id,status:'draft',progress:null,...extra})
  sut.state.tasks=[item('title','<img src=x> Needle'),item('goal','Goal only',{status:'queued'}),
    item('archive','Past',{organization:{state:'archived'}}),item('review','Review',{stage:'review'}),item('foreign','Needle',{projectId:'other'})]
  await sut.navigate('projects')
  await sut.document.querySelector('[data-station=implementation]').onclick()
  const clock=searchClock(sut)
  const reset=sut.document.querySelector('#reset-activity-filters')
  reset.focus()
  assert.equal(sut.document.activeElement,reset)
  reset.dispatchEvent(new sut.dom.window.KeyboardEvent('keydown',{key:'/',bubbles:true,cancelable:true}))
  assert.equal(sut.document.activeElement.id,'activity-search')
  clock.type('n');clock.type('ne');const field=clock.type(' Needle ')
  field.setSelectionRange(2,4)
  assert.equal(field.maxLength,200)
  assert.deepEqual(displayedActivities(sut),['title'])
  assert.equal(sut.document.querySelector('#activity-list img'),null)
  assert.equal(sut.document.querySelector('#activity-list [data-activity-id="title"] h3').textContent,'<img src=x> Needle')
  assert.match(sut.document.querySelector('#search-status').textContent,/Buscando/)
  assert.equal(sut.calls.some(call=>call.command==='task.search-goals'),false)
  await clock.run()
  assert.deepEqual(displayedActivities(sut),['goal','title'])
  assert.equal(sut.document.querySelector('[data-filter=all]').textContent,'Todas (2)')
  assert.equal(sut.document.querySelector('[data-filter=running]').textContent,'Em andamento (1)')
  assert.deepEqual(sut.calls.filter(call=>call.command==='task.search-goals').map(call=>call.input),[{projectId:'project',query:'Needle'}])
  assert.equal(sut.document.activeElement,field);assert.equal(field.selectionStart,2);assert.equal(field.selectionEnd,4)
  await sut.document.querySelector('[data-filter=running]').onclick()
  assert.deepEqual(displayedActivities(sut),['goal'])
  await sut.timers[0]();assert.equal(clock.size(),0)
  await sut.document.querySelector('#station-filter').onclick()
  await sut.document.querySelector('[data-filter=archived]').onclick()
  assert.deepEqual(displayedActivities(sut),['archive'])
  field.dispatchEvent(new sut.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))
  assert.equal(field.value,'');assert.equal(sut.document.activeElement,field)
  assert.deepEqual(displayedActivities(sut),['goal','review','title'])
  assert.ok(sut.calls.every(call=>['overview','task.search-goals'].includes(call.command)))
})

for(const locale of ['pt-BR','en'])test('Kanban preserves filtered cards, history, preferences and live focus in '+locale,async t=>{
  const en=locale==='en'
  const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{'task.search-goals':()=>({ids:['queued','archive']})}})
  const item=(id,status,extra={})=>({...sut.task,id,title:'Fixture '+id,objectiveId:id,status,progress:null,...extra})
  const queued=item('queued','queued',{usage:{lastProvider:'gemini'},timing:{executionSeconds:90},tokens:1234})
  sut.state.tasks=[queued,item('current','running',{objectiveId:'previous',parentTaskId:'previous'}),
    item('previous','failed',{organization:{group:'Fixture group'}}),item('decision','awaiting_plan_approval'),
    item('review','ready_for_manual_review'),item('done','completed'),item('draft','draft'),
    item('blocked','blocked'),item('recovery','recovery_required'),item('incomplete','incomplete'),
    item('interrupted','interrupted'),item('parts','awaiting_parts'),item('unknown','new_fixture_status'),
    item('closed','failed',{organization:{state:'closed'}}),item('archive','awaiting_answers',{organization:{state:'archived'}})]
  const {document,dom}=sut
  const storage=dom.window.localStorage
  const list=()=>document.querySelector('#activity-list')
  const mode=name=>document.querySelector('[data-activity-view="'+name+'"]')
  const card=id=>list().querySelector('[data-activity-id="'+id+'"]')
  const lane=id=>card(id).closest('[data-activity-lane]').dataset.activityLane
  const filter=name=>document.querySelector('[data-filter="'+name+'"]').onclick()
  storage.setItem('engineer-factory-activity-view','invalid')
  await sut.navigate('tasks')
  assert.equal(mode('list').textContent,en?'List':'Lista')
  assert.equal(mode('list').getAttribute('aria-pressed'),'true')
  const ids=displayedActivities(sut),original=card('queued')
  assert.equal(ids.includes('archive'),false)
  assert.ok(list().querySelector('.previous-attempts'))
  const before=sut.calls.length
  await mode('kanban').onclick()
  assert.equal(sut.calls.length,before)
  assert.equal(storage.getItem('engineer-factory-activity-view'),'kanban')
  assert.equal(mode('kanban').getAttribute('aria-pressed'),'true')
  assert.deepEqual(displayedActivities(sut),ids)
  assert.equal(card('queued'),original)
  assert.equal(list().querySelector('[draggable=true]'),null)
  for(const [id,expected] of Object.entries({queued:'queued',current:'running',previous:'attention',decision:'decision',review:'review',done:'completed',draft:'draft',blocked:'attention',recovery:'attention',incomplete:'attention',interrupted:'attention',parts:'parts',unknown:'other',closed:'attention'}))assert.equal(lane(id),expected)
  assert.equal(list().querySelector('[data-activity-lane=queued] h2').textContent,en?'Queued (1)':'Na fila (1)')
  assert.match(card('queued').textContent,en?/Last recorded provider · gemini/:/Último provedor registrado · gemini/)
  assert.ok(card('queued').textContent.includes((1234).toLocaleString(locale)+' tokens'))
  assert.match(card('queued').textContent,/90 s/)
  assert.equal(card('draft').textContent.includes('gemini'),false)
  assert.match(card('previous').textContent,en?/Previous attempt/:/Tentativa anterior/)
  assert.equal(card('current').closest('[data-activity-group]').firstChild.textContent,'Fixture group')
  assert.equal(card('previous').closest('[data-activity-group]').firstChild.textContent,'Fixture group')
  assert.equal(card('queued').querySelector('[data-card-action=organize]').disabled,true)
  assert.match(card('decision').textContent,en?/Review the plan and authorize execution/:/Confira o plano e autorize a execução/)
  assert.match(card('closed').textContent,en?/Closed activity/:/Atividade encerrada/)
  const room=document.querySelector('.activity-tools > [aria-controls=activity-list]')
  await room.onclick()
  assert.equal(list().classList.contains('pixel-rooms'),false)
  assert.equal(mode('kanban').getAttribute('aria-pressed'),'true')
  await sut.navigate('projects');await sut.navigate('tasks')
  assert.equal(list().classList.contains('activity-kanban'),true)
  assert.equal(list().classList.contains('pixel-rooms'),false)
  const open=card('queued').querySelector('[data-card-action=open]')
  open.focus();await sut.timers[0]()
  assert.equal(document.activeElement,open)
  queued.status='awaiting_changes_approval';queued.progress={pendingFiles:2}
  await sut.timers[0]()
  assert.equal(lane('queued'),'decision')
  assert.equal(document.activeElement,card('queued').querySelector('[data-card-action=open]'))
  assert.equal(document.activeElement.textContent,en?'Review changes':'Revisar alterações')
  assert.match(card('queued').textContent,en?/Review proposed changes and decide/:/Confira as alterações e decida/)
  assert.equal(list().querySelector('[data-activity-lane=queued]'),null)
  assert.match(list().querySelector('[data-activity-lane=decision] h2').textContent,/\(2\)$/)
  await filter('archived');assert.deepEqual(displayedActivities(sut),['archive'])
  await filter('closed');assert.deepEqual(displayedActivities(sut),['closed','done'])
  await filter('all')
  const clock=searchClock(sut),field=clock.type('no title match')
  field.focus();assert.deepEqual(displayedActivities(sut),[])
  await clock.run();assert.deepEqual(displayedActivities(sut),['queued'])
  assert.equal(document.activeElement,field)
  assert.match(list().querySelector('[data-activity-lane=decision] h2').textContent,/\(1\)$/)
  await mode('list').onclick();assert.deepEqual(displayedActivities(sut),['queued'])
  assert.equal(card('queued').querySelector('.kanban-facts'),null)
  assert.equal(storage.getItem('engineer-factory-activity-view'),'list')
  field.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))
  assert.deepEqual(displayedActivities(sut),ids)
  assert.ok(list().querySelector('.previous-attempts'))
  assert.ok(sut.calls.every(call=>['overview','task.search-goals'].includes(call.command)))
  assert.equal(sut.calls.filter(call=>call.command==='task.search-goals').length,1)
})

test('Kanban shares station filtering and opens the existing activity dialog',async t=>{
  const sut=await makeSut(t)
  Object.assign(sut.task,{status:'draft',progress:null,proposalIds:[]})
  sut.state.tasks=[sut.task,{...sut.task,id:'review',objectiveId:'review',stage:'review'}]
  await sut.navigate('projects')
  await sut.document.querySelector('[data-station=implementation]').onclick()
  await sut.document.querySelector('[data-activity-view=kanban]').onclick()
  assert.deepEqual(displayedActivities(sut),['task'])
  await sut.document.querySelector('[data-card-action=open]').onclick()
  assert.equal(sut.document.querySelector('dialog').open,true)
  assert.deepEqual(sut.calls.filter(call=>call.command==='task.inspect').map(call=>call.input),[{id:'task'}])
  sut.document.querySelector('dialog').close()
  await sut.document.querySelector('#station-filter').onclick()
  assert.deepEqual(displayedActivities(sut),['review','task'])
})

test('activity search scans groups once and preserves their order, focus and earlier attempts', async t => {
  const sut=await makeSut(t,{commands:{'task.search-goals':()=>({ids:[]})}})
  const item=(id,title,extra={})=>({...sut.task,id,title,objectiveId:id,status:'draft',progress:null,...extra})
  sut.state.tasks=[
    item('current','Build continuation',{objectiveId:'previous',parentTaskId:'previous'}),
    item('independent','Build independently'),
    item('previous','Build earlier attempt'),
    item('unrelated','Other work'),
    item('archived','Build archived',{organization:{state:'archived'}}),
  ]
  await sut.navigate('tasks')
  const clock=searchClock(sut)
  const list=sut.document.querySelector('#activity-list')
  const [shared,independent,unrelated]=list.children
  const past=shared.querySelector('.previous-attempts')
  past.open=true
  const scans=t.mock.method(list.children,Symbol.iterator)
  const assertFilteredGroups=()=>{
    assert.ok(scans.mock.callCount()<=1,'Search should enumerate existing groups at most once per update')
    assert.equal(list.children.length,2)
    assert.equal(list.children[0],shared)
    assert.equal(list.children[1],independent)
    assert.equal(unrelated.isConnected,false)
    assert.deepEqual(displayedActivities(sut),['current','independent','previous'])
  }
  clock.type('Build')
  assertFilteredGroups()
  assert.equal(past.querySelector('[data-activity-id]').dataset.activityId,'previous')
  const open=shared.querySelector('[data-activity-id=current] [data-card-action=open]')
  open.focus()
  scans.mock.resetCalls()
  await clock.run()
  assertFilteredGroups()
  assert.equal(sut.document.activeElement,open)
  assert.equal(shared.querySelector('.previous-attempts'),past)
  assert.equal(past.open,true)
  await sut.document.querySelector('[data-filter=archived]').onclick()
  assert.deepEqual(displayedActivities(sut),['archived'])
})

test('goal-only matches retain keyboard focus during refresh and return it to search when removed', async t => {
  let ids=['first']
  const sut=await makeSut(t,{commands:{'task.search-goals':()=>({ids})}})
  const item=id=>({...sut.task,id,title:id,objectiveId:id,status:'draft',progress:null})
  sut.state.tasks=[item('first')]
  await sut.navigate('projects')
  await sut.document.querySelector('[data-station=implementation]').onclick()
  const clock=searchClock(sut)
  const input=clock.type('goal-only')
  await clock.run()
  const open=id=>sut.document.querySelector('[data-activity-id='+id+'] [data-card-action=open]')
  const first=open('first')
  first.focus()
  assert.equal(sut.document.activeElement,first)
  sut.state.tasks.push(item('second'))
  ids=['first','second']
  await sut.timers[0]()
  assert.equal(clock.size(),1)
  assert.equal(sut.document.querySelector('#activity-list').getAttribute('aria-busy'),'true')
  assert.deepEqual(displayedActivities(sut),['first'])
  assert.equal(sut.document.activeElement,first)
  await clock.run()
  assert.deepEqual(displayedActivities(sut),['first','second'])
  assert.equal(sut.document.activeElement,open('first'))
  sut.state.tasks[0].stage='review'
  await sut.timers[0]()
  assert.equal(clock.size(),0)
  assert.deepEqual(displayedActivities(sut),['second'])
  assert.equal(sut.document.activeElement,input)
  open('second').focus()
  sut.state.tasks.pop()
  ids=['first']
  await sut.timers[0]()
  assert.equal(clock.size(),1)
  assert.deepEqual(displayedActivities(sut),[])
  assert.equal(sut.document.activeElement,input)
  await clock.run()
  assert.equal(sut.document.activeElement,input)
  assert.equal(input.value,'goal-only')
  assert.ok(sut.calls.every(call=>['overview','task.search-goals'].includes(call.command)))
})

test('failed goal refresh removes previous goal matches and preserves local title results', async t => {
  let available=true
  const sut=await makeSut(t,{commands:{'task.search-goals':()=>{
    if(!available)throw new Error('Search unavailable')
    return {ids:['goal']}
  }}})
  const item=(id,title)=>({...sut.task,id,title,objectiveId:id,status:'draft',progress:null})
  sut.state.tasks=[item('goal','First'),item('title','Needle')]
  await sut.navigate('tasks')
  const clock=searchClock(sut)
  const input=clock.type('needle')
  await clock.run()
  sut.document.querySelector('[data-activity-id=goal] [data-card-action=open]').focus()
  available=false
  sut.state.tasks.push(item('new','New'))
  await sut.timers[0]()
  assert.deepEqual(displayedActivities(sut),['goal','title'])
  await clock.run()
  assert.deepEqual(displayedActivities(sut),['title'])
  assert.equal(sut.document.activeElement,input)
  assert.match(sut.document.querySelector('#search-status').textContent,/Busca por objetivo indisponível/)
  clock.type('different')
  assert.deepEqual(displayedActivities(sut),[])
})

test('goal search ignores older requests after edits, resets, navigation and project switches', async t => {
  const waiting=[]
  const sut=await makeSut(t,{commands:{'task.search-goals':()=>new Promise(resolve=>waiting.push(resolve))}})
  sut.state.projects.push({...sut.state.projects[0],id:'other',name:'Other'})
  sut.state.tasks=['first','second','third'].map(id=>({...sut.task,id,objectiveId:id,title:id,status:'draft',progress:null}))
  sut.state.tasks.push({...sut.state.tasks[0],id:'other-task',projectId:'other'})
  await sut.navigate('tasks');const clock=searchClock(sut)
  clock.type('old');const old=clock.run()
  clock.type('new');const current=clock.run()
  waiting[1]({ids:['second']});await current
  waiting[0]({ids:['first']});await old
  assert.deepEqual(displayedActivities(sut),['second'])
  clock.type('clear');const cleared=clock.run();await sut.click('Limpar filtros')
  waiting[2]({ids:['first']});await cleared
  assert.equal(displayedActivities(sut).length,3)
  clock.type('leave');const left=clock.run();await sut.navigate('projects')
  waiting[3]({ids:['first']});await left
  assert.equal(sut.document.querySelector('#activity-list'),null)
  await sut.navigate('tasks');clock.type('switch');const switched=clock.run()
  const picker=sut.document.querySelector('#project');picker.value='other';picker.onchange()
  waiting[4]({ids:['first']});await switched
  assert.deepEqual(displayedActivities(sut),['other-task'])
  assert.equal(sut.document.querySelector('#activity-search').value,'')
  assert.equal(clock.size(),0)
})

test('search discards older server progress when only the activity attempt changes',async t=>{
  const sut=await makeSut(t,{commands:{
    'task.inspect':()=>({task:sut.task,proposals:[],events:[
      {type:'stage_started',at:'2026-12-10T00:00:00Z',data:{stage:'execute'}},
      {type:'model',at:'2026-12-10T00:00:01Z',data:{type:'activity',itemType:'command_execution'}},
    ]}),
    'task.search-goals':()=>{throw new Error('Unknown application command.')},
  }})
  Object.assign(sut.task,{status:'running',updatedAt:'2026-12-10T00:00:01Z'})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  await new Promise(resolve=>setImmediate(resolve))
  const detail=()=>sut.document.querySelector('#activity-list [data-activity-id="task"] .activity-next').textContent
  assert.match(detail(),/Comando · início registrado/)
  const beforeSearch=sut.calls.length
  const clock=searchClock(sut)
  clock.type('fixture');await clock.run()
  assert.match(detail(),/Comando · início registrado/)
  sut.task.attempts++
  await sut.timers[0]()
  assert.deepEqual(displayedActivities(sut),['task'])
  assert.match(detail(),/Trabalho em andamento · nenhuma ação necessária/)
  assert.doesNotMatch(detail(),/Comando · início registrado/)
  assert.equal(sut.calls.slice(beforeSearch).some(call=>['task.inspect','task.progress'].includes(call.command)),false)
})

for (const locale of ['pt-BR','en']) test('search keeps title matches on an older server and refreshes only changed activity sets in '+locale, async t => {
  const sut=await makeSut(t,{state:{settings:{concurrency:2,locale}},commands:{'task.search-goals':()=>{throw new Error('Unknown application command.')}}})
  sut.state.tasks=[{...sut.task,status:'draft',progress:null}]
  await sut.navigate('tasks');const clock=searchClock(sut)
  const input=clock.type('fixture');await clock.run()
  assert.equal(input.labels[0].firstChild.textContent,locale==='en'?'Search by title or goal':'Buscar por título ou objetivo')
  assert.deepEqual(displayedActivities(sut),['task'])
  assert.match(sut.document.querySelector('#search-status').textContent,locale==='en'?/Goal search unavailable/:/Busca por objetivo indisponível/)
  await sut.timers[0]();assert.equal(clock.size(),0)
  sut.state.tasks[0].updatedAt='2026-12-10T00:00:00Z';await sut.timers[0]();assert.equal(clock.size(),0)
  sut.state.tasks.push({...sut.task,id:'new',title:'New',status:'running'})
  await sut.timers[0]();assert.equal(clock.size(),1);await clock.run()
  clock.type('nothing');await clock.run()
  assert.match(sut.document.querySelector('#activity-list').textContent,locale==='en'?/No results/:/Nenhum resultado/)
  clock.type('   ');assert.equal(clock.size(),0);assert.equal(displayedActivities(sut).length,2)
  assert.equal(sut.calls.some(call=>['task.inspect','task.progress'].includes(call.command)),false)
})

for(const locale of ['pt-BR','en']){
  const en=locale==='en'
  async function makeFeedbackPlanSut(t,feedback,digest,requestedConduct){
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{'task.approve-plan':input=>input}})
    Object.assign(sut.task,{status:'awaiting_plan_approval',stage:'plan',feedbackProtocol:1,requestedConduct,
      plan:{digest,paths:['result.txt'],feedback}})
    sut.state.tasks=[sut.task]
    const open=async()=>{
      sut.document.querySelector('#dialog').close()
      await sut.navigate('tasks')
      await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
      return sut.document.querySelector('#dialog [data-next-action]')
    }
    const approvals=()=>sut.calls.filter(call=>call.command==='task.approve-plan')
    return {sut,open,approvals}
  }

  test('feedback contract approval is explicit and bound to the displayed plan in '+locale,async t=>{
    const feedback={assessments:[{id:'1',kind:'comment',intent:'mixed',applicability:'applicable',observed:'before',intended:'after',
      impact:'change',explanation:'The peer defines the observable result.',coverage:'Check empty input',support:['src/peer.js:1'],contrary:[]}],
      evidence:{truncated:false}}
    const {sut,open,approvals}=await makeFeedbackPlanSut(t,feedback,'displayed')
    let panel=await open()
    assert.match(panel.textContent,en?/Changes the public contract/:/Altera o contrato público/)
    assert.match(panel.textContent,/src\/peer.js:1/)
    const check=panel.querySelector('[name=confirmPublicContract]')
    assert.equal(check.checked,false)
    await sut.click('Aprovar este plano')
    assert.equal(approvals().length,0)
    check.checked=true
    await sut.click('Aprovar este plano')
    assert.equal(approvals().length,0)
    panel.querySelector('[name=contractDecisionReason]').value='Reviewed the intended result'
    sut.task.plan={...sut.task.plan,digest:'changed'}
    await sut.click('Aprovar este plano')
    assert.equal(approvals().length,0)
    panel=await open()
    panel.querySelector('[name=confirmPublicContract]').checked=true
    panel.querySelector('[name=contractDecisionReason]').value='Reviewed the intended result'
    await sut.click('Aprovar este plano')
    assert.deepEqual(approvals()[0].input.contractDecision,{confirmed:true,digest:'changed',reason:'Reviewed the intended result'})
  })

  for(const conduct of ['assisted','automatic']){
    test('feedback plans require human application confirmation with '+conduct+' conduct in '+locale,async t=>{
      const feedback={assessments:[{id:'1',kind:'comment',intent:'coverage',applicability:'applicable',
        observed:'before',intended:'before',impact:'preserve',coverage:'Check the result',explanation:'Existing behavior',support:['src/peer.js:1'],contrary:[]}],
        evidence:{truncated:false}}
      const {sut,open,approvals}=await makeFeedbackPlanSut(t,feedback,'initial',conduct)
      const assertNotice=panel=>{
        const mode=conduct==='automatic'?(en?'Automatic':'Automática'):(en?'Assisted':'Assistida')
        assert.ok(panel.textContent.includes((en?'Conduct preference':'Preferência de condução')+' · '+mode))
        assert.match(panel.textContent,en?/confirm each proposal before application, including ESLint fixes/:/confirmar cada proposta antes da aplicação, inclusive as correções do ESLint/)
        assert.doesNotMatch(panel.textContent,en?/Approval allows|Approval preserves these permissions|Delegated proposals · yes|Automatic ESLint fixes · yes/:/A aprovação permite aplicar|A aprovação mantém estas permissões|Propostas delegadas · sim|Correções automáticas do ESLint · sim/)
      }
      assertNotice(await open())
      await sut.click('Aprovar este plano')
      assert.equal(approvals()[0].input.conduct,conduct)
      assert.equal(Object.hasOwn(approvals()[0].input,'contractDecision'),false)
      const previous={...sut.task.plan,approval:{digest:'initial',conduct}}
      Object.assign(sut.task,{planRevisions:[{plan:previous}],plan:{...sut.task.plan,digest:'revised'},
        autoConduct:conduct==='automatic',assistedConduct:conduct==='assisted',delegateProposals:true,delegateLintFixes:true,
        requestedConduct:conduct==='automatic'?'assisted':'automatic'})
      assertNotice(await open())
      await sut.click('Aprovar este plano')
      assert.equal(approvals().length,2)
      assert.equal(approvals()[1].input.digest,'revised')
      assert.equal(Object.hasOwn(approvals()[1].input,'conduct'),false)
      assert.equal(Object.hasOwn(approvals()[1].input,'contractDecision'),false)
    })
  }

  test('feedback proposal confirmation can be cancelled in '+locale,async t=>{
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}}})
    sut.task.feedbackProtocol=1
    sut.task.plan={digest:'plan',paths:['file.txt'],feedback:{assessments:[{id:'1',kind:'comment',intent:'coverage',applicability:'applicable',
      observed:'before',intended:'before',impact:'preserve',coverage:'Check the value',explanation:'Existing result',support:['src/peer.js:1'],contrary:[]}],evidence:{truncated:false}}}
    sut.state.tasks=[sut.task]
    await sut.navigate('tasks')
    await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
    const approveLabel=en?'Approve & apply':'Aprovar e aplicar'
    sut.dom.window.confirm=()=>false
    await sut.click(approveLabel)
    assert.equal(sut.calls.some(call=>call.command==='proposal.decide'),false)
    sut.dom.window.confirm=()=>true
    await sut.click(approveLabel)
    const decision=sut.calls.find(call=>call.command==='proposal.decide')
    assert.deepEqual(decision.input.feedbackMatch,{confirmed:true,planDigest:'plan',proposalDigest:'reviewed-digest'})
  })

  test('optional documentation guides start unchecked and bind the displayed plan in '+locale,async t=>{
    const {app,project,task:{id}}=makeWorkflowSut(t)
    await app.command('task.validation-check',{id})
    const initial=app.store.get('tasks',id)
    const none={status:'not_applicable',reason:'Fixture',paths:[],targets:[],evidence:['file.txt']}
    const plan={summary:'Fixture automatic plan',paths:['file.txt'],baseline:initial.baseline,
      instructionDigest:app.store.get('snapshots',initial.snapshotId).digest,externalArtifacts:[],documentation:{openApi:none,other:none},
      guideOffer:{stage:'documentation',provider:'gemini',files:[{path:'docs/HOW_TO_USE.md',sha256:'a'.repeat(64)},
        {path:'docs/OTHER.md',sha256:'b'.repeat(64)}]}}
    Object.assign(initial,{stage:'plan',stageIndex:initial.stages.indexOf('plan'),status:'awaiting_plan_approval',
      requestedConduct:'automatic',plan:{...plan,digest:digest(plan)}})
    app.store.put('tasks',initial)
    let changed=false
    const sut=await makeSut(t,{state:{projects:[project],tasks:[initial],settings:{locale,concurrency:2}},commands:{
      'task.inspect':async input=>{
        const view=await app.command('task.inspect',input)
        return changed?{...view,operatorDigest:'changed'}:view
      },
      'task.approve-plan':()=>initial,
    }})
    await sut.navigate('tasks')
    await sut.document.querySelector('[data-activity-id="'+id+'"] [data-card-action="open"]').onclick()
    const panel=sut.document.querySelector('#dialog [data-next-action]')
    assert.match(panel.textContent,en?/Optional documentation extension/:/Ampliação documental opcional/)
    assert.match(panel.textContent,/documentation · gemini/)
    const guides=[...panel.querySelectorAll('[name=approvedGuide]')]
    assert.equal(guides.length,2)
    assert(guides.every(node=>!node.checked))
    guides[0].checked=true
    changed=true
    await sut.click('Aprovar este plano')
    assert.equal(sut.calls.some(call=>call.command==='task.approve-plan'),false)
    changed=false
    await sut.click('Aprovar este plano')
    const approval=sut.calls.find(call=>call.command==='task.approve-plan')
    assert.deepEqual(approval.input.guideSelection,{digest:initial.plan.digest,paths:['docs/HOW_TO_USE.md']})
  })

  test('revised plan approval preserves current delegation and rejects stale decisions in '+locale,async t=>{
    const {app,project,task:{id}}=makeWorkflowSut(t)
    await app.command('task.validation-check',{id})
    t.mock.method(app.workflows,'pump',()=>{})
    const read=()=>app.store.get('tasks',id)
    const initial=read()
    const impact={status:'not_applicable',reason:'Fixture only',paths:[],targets:[],evidence:['file.txt']}
    const plan={summary:'Initial fixture plan',paths:['file.txt'],externalArtifacts:[],baseline:initial.baseline,
      instructionDigest:app.store.get('snapshots',initial.snapshotId).digest,documentation:{openApi:impact,other:impact}}
    Object.assign(initial,{status:'awaiting_plan_approval',stage:'plan',stageIndex:initial.stages.indexOf('plan'),
      requestedConduct:'assisted',plan:{...plan,digest:digest(plan)}})
    initial.recommendedStageRoute=recommendStageRoute(initial)
    app.store.put('tasks',initial)
    const sut=await makeSut(t,{state:{projects:[project],tasks:[initial],settings:{locale,concurrency:2}},commands:{
      'task.inspect':input=>app.command('task.inspect',input),
      'task.approve-plan':input=>app.command('task.approve-plan',input),
    }})
    const open=async()=>{
      sut.document.querySelector('#dialog').close()
      sut.state.tasks=[read()]
      await sut.navigate('tasks')
      await sut.document.querySelector('[data-activity-id="'+id+'"] [data-card-action="open"]').onclick()
      return sut.document.querySelector('#dialog [data-next-action]')
    }
    const approvals=()=>sut.calls.filter(call=>call.command==='task.approve-plan')
    await open()
    await sut.click('Aprovar este plano')
    assert.equal(approvals()[0].input.conduct,'assisted')
    assert.equal(read().plan.approval.conduct,'assisted')
    assert.equal(read().delegateProposals,true)
    const approved=read()
    app.store.put('tasks',{...approved,status:'revision_required'})
    await app.command('task.delegation',{id,planDigest:approved.plan.digest,enabled:false,lintFixes:false})
    await app.command('task.revise-plan',{taskId:id,digest:approved.plan.digest,note:'Revise the fixture plan'})
    const revised={...plan,summary:'Revised fixture plan'}
    const pending={...read(),status:'awaiting_plan_approval',plan:{...revised,digest:digest(revised)}}
    pending.recommendedStageRoute=recommendStageRoute(pending)
    app.store.put('tasks',pending)
    let panel=await open()
    assert.match(panel.textContent,en?/Current conduct · Manual/:/Condução vigente · Manual/)
    assert.match(panel.textContent,en?/Delegated proposals · no/:/Propostas delegadas · não/)
    assert.match(panel.textContent,en?/Automatic ESLint fixes · no/:/Correções automáticas do ESLint · não/)
    assert.doesNotMatch(panel.textContent,en?/Approval allows in-plan proposals/:/A aprovação permite aplicar propostas/)
    sut.document.querySelector('#dialog').close()
    assert.equal(approvals().length,1)
    await open()
    app.store.put('tasks',{...pending,delegateLintFixes:true})
    await sut.click('Aprovar este plano')
    assert.equal(approvals().length,1)
    assert.equal(read().plan.approval,undefined)
    assert.match(sut.document.querySelector('[data-action-error]').textContent,en?/Reopen the plan/:/Reabra o plano/)
    panel=await open()
    assert.match(panel.textContent,en?/Automatic ESLint fixes · yes/:/Correções automáticas do ESLint · sim/)
    panel.querySelector('[name=planApprovalNote]').value='Approve the revised fixture scope'
    const lint=panel.querySelector('[name=approvedLintBeforeReview]')
    lint.checked=false
    await sut.click('Aprovar este plano')
    assert.equal(approvals().length,2)
    const input=approvals()[1].input
    assert.equal(Object.hasOwn(input,'conduct'),false)
    assert.equal(input.digest,pending.plan.digest)
    assert.equal(input.note,'Approve the revised fixture scope')
    assert.equal(input.lintBeforeReview,false)
    assert.deepEqual(input.selectedStages,pending.recommendedStageRoute.recommendedStages)
    const saved=read()
    assert.equal(saved.plan.approval.digest,pending.plan.digest)
    assert.equal(saved.plan.approval.conduct,'manual')
    assert.equal(saved.delegateProposals,false)
    assert.equal(saved.delegateLintFixes,true)
    assert.equal(saved.lintBeforeReview,false)
    assert.equal(saved.stage,'execute')
    assert.equal(saved.status,'queued')
  })

  test('plan approval preserves distinct literal paths and the displayed digest in '+locale,async t=>{
    const paths=['Configurar','Configure']
    const sut=await makeSut(t,{state:{settings:{concurrency:2,locale}},commands:{
      'task.approve-plan':()=>({}),
    }})
    Object.assign(sut.task,{status:'awaiting_plan_approval',stage:'plan',plan:{digest:'shown-plan',paths},proposalIds:[],progress:null})
    sut.proposal.status='applied'
    sut.state.tasks=[sut.task]
    await sut.navigate('tasks')
    await sut.click(en?'Open activity':'Abrir atividade')
    assert.equal(sut.document.documentElement.lang,locale)
    const panel=sut.document.querySelector('#dialog [data-next-action]')
    assert.deepEqual([...panel.querySelectorAll(':scope > h4 + ul > li')].map(node=>node.textContent),paths)
    assert.equal(sut.calls.some(call=>call.command==='task.approve-plan'),false)
    sut.task.plan.digest='new-server-plan'
    const note=panel.querySelector('[name=planApprovalNote]')
    note.value='Approve the two displayed paths'
    await sut.click('Aprovar este plano')
    assert.deepEqual(sut.calls.filter(call=>call.command==='task.approve-plan').map(call=>call.input),[{
      id:sut.task.id,digest:'shown-plan',note:'Approve the two displayed paths',
    }])
  })

  test('commit approval preserves distinct literal paths and the displayed digest in '+locale,async t=>{
    const paths=['Configurar','Configure']
    const delivery={id:'delivery',status:'pending',digest:'shown-commits',groups:[{message:'fix: preserve paths',paths}],excluded:[]}
    const sut=await makeSut(t,{state:{settings:{concurrency:2,locale}},commands:{
      'task.inspect':()=>({task:sut.task,proposals:[],events:[],instructions:{source:'/instructions'},deliveries:[delivery]}),
      'git.commit':()=>({}),
    }})
    Object.assign(sut.task,{status:'ready_for_manual_review',stage:'done',target:'workspace',progress:null})
    sut.state.tasks=[sut.task]
    await sut.navigate('tasks')
    await sut.click(en?'Open activity':'Abrir atividade')
    assert.equal(sut.document.documentElement.lang,locale)
    const panel=sut.document.querySelector('#dialog [data-commit-plan]')
    panel.querySelector('ol > li > details').open=true
    assert.deepEqual([...panel.querySelectorAll('ul > li.path')].map(node=>node.textContent),paths)
    assert.equal(sut.calls.some(call=>call.command==='git.commit'),false)
    delivery.digest='new-server-commits'
    panel.querySelector('[name=commitApprovalNote]').value='Approve the displayed commit group'
    await sut.click(en?'Approve commits & hooks':'Aprovar commits e hooks')
    assert.deepEqual(sut.calls.filter(call=>call.command==='git.commit').map(call=>call.input),[{
      id:'delivery',digest:'shown-commits',hooksAuthorized:true,note:'Approve the displayed commit group',
    }])
  })
}

for(const locale of ['pt-BR','en'])test('proposal paths and file contents remain literal in '+locale,async t=>{
  const en=locale==='en'
  const sut=await makeSut(t,{state:{settings:{concurrency:2,locale}},commands:{
    'proposal.hunks':()=>[{path:'Configurar',hunks:[{beforeStart:0,removed:1,afterStart:0,added:1}]},
      {path:'markup.txt',wholeFile:true},{path:'empty.txt',wholeFile:true}],
  }})
  sut.proposal.changes=[
    {path:'Configurar',before:'Configure',after:'Configurar'},
    {path:'markup.txt',before:null,after:'<img src=x>\r\nDiff pronto para aprovação\n'},
    {path:'empty.txt',before:'',after:null},
  ]
  sut.task.progress={pendingFiles:3}
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  await sut.click(en?'Review changes':'Revisar alterações')
  const card=sut.document.querySelector('#dialog .proposal')
  const files=[...card.querySelectorAll('details')].filter(node=>node.querySelector('.split'))
  assert.equal(files.length,3)
  files[0].open=true
  assert.equal(files[0].querySelector('summary').textContent,'Configurar')
  assert.equal(files[0].querySelector('.before').textContent,'Configure')
  assert.equal(files[0].querySelector('.after').textContent,'Configurar')
  assert.equal(files[1].querySelector('.before').textContent,en?'(new file)':'(arquivo novo)')
  assert.equal(files[1].querySelector('.after').textContent,sut.proposal.changes[1].after)
  assert.equal(files[1].querySelector('img'),null)
  assert.equal(files[2].querySelector('.before').textContent,'')
  assert.equal(files[2].querySelector('.after').textContent,en?'(delete file)':'(excluir arquivo)')
  await sut.click(en?'Edit diff':'Editar diff')
  const editor=sut.document.querySelector('#dialog [name=content]')
  assert.equal(editor.parentElement.firstChild.textContent,'Configurar')
  assert.equal(editor.value,'Configurar')
  sut.document.querySelector('#dialog').close()
  await sut.click(en?'Review changes':'Revisar alterações')
  await sut.click(en?'Review hunks':'Revisar por trecho')
  assert.equal(sut.document.querySelector('#dialog h3.path').textContent,'Configurar')
  assert.equal(sut.document.querySelector('#dialog .diff-removed').textContent,'− Configure')
  assert.equal(sut.document.querySelector('#dialog .diff-added').textContent,'+ Configurar')
  assert.match(sut.document.querySelector('#dialog .proposal-lines').parentElement.parentElement.textContent,/Diff pronto para aprovação/)
  assert.equal(sut.calls.find(call=>call.command==='proposal.hunks').input.digest,'reviewed-digest')
  assert.equal(sut.calls.some(call=>['proposal.decide','proposal.revise'].includes(call.command)),false)
})

test('a station opens the reviewed proposal without approving it or refreshing its displayed digest',async t=>{
  const sut=await makeSut(t)
  sut.task.progress={pendingFiles:1};sut.state.tasks=[sut.task]
  await sut.navigate('projects');await sut.document.querySelector('[data-station=implementation]').onclick()
  await sut.click('Revisar alterações')
  assert.equal(sut.calls.some(call=>call.command==='proposal.decide'),false)
  sut.proposal.digest='new-server-digest'
  sut.document.querySelector('[name=proposalNote]').value='Review the displayed version'
  await sut.click('Aprovar e aplicar')
  assert.deepEqual(sut.calls.find(call=>call.command==='proposal.decide').input,{id:'proposal',decision:'approve',digest:'reviewed-digest',note:'Review the displayed version'})
})

test('project screen displays the selected instruction source without running any task', async t => {
  const sut = await makeSut(t)
  assert.match(sut.document.querySelector('#view').textContent, /current-instructions/)
  assert.equal(sut.calls.some(call => call.command.startsWith('task.')), false)
})

test('feature creation requests an owned workspace and leaves execution explicit', async t => {
  const sut = await makeSut(t)
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  sut.document.querySelector('[name=title]').value = 'New task'
  sut.document.querySelector('[name=goal]').value = 'Implement a bounded change'
  assert.equal(sut.document.querySelector('[name=baseMode]').value, 'remote')
  assert.match(sut.document.querySelector('dialog').textContent, /ready_for_manual_review/)
  await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call => call.command === 'task.create'), false)
  await sut.click('Buscar base e conferir SHAs')
  assert.match(sut.document.querySelector('dialog').textContent, /b{40}/)
  await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call => call.command === 'workspace.create'), false)
  const request = sut.calls.find(call => call.command === 'task.create').input
  assert.equal(request.gitSnapshotDigest, 'snapshot-digest')
  assert.equal(request.baseChoiceDigest, 'base-choice-digest')
  assert.equal(sut.calls.some(call => call.command === 'task.start'), false)
})

test('selecting the hotfix intent replaces the feature base and requires a fresh preview', async t => {
  const sut = await makeSut(t, { commands: {
    'task.base-preview': input => ({ origin: 'remote', remoteName: 'origin', profile: input.profile,
      baseRef: input.baseBranch, headRef: input.headBranch, expectedBranch: input.baseBranch,
      baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), conflicts: [], digest: input.profile + '-choice' }),
  } })
  Object.assign(sut.state.projects[0], { baseBranch: 'develop', hotfixBaseBranch: 'release' })
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  sut.document.querySelector('[name=goal]').value = 'Fix the retry behavior'
  await sut.click('Buscar base e conferir SHAs')
  const previews = () => sut.calls.filter(call => call.command === 'task.base-preview').map(call => call.input)
  assert.equal(previews()[0].profile, 'feature')
  assert.equal(previews()[0].headBranch, 'develop')

  await sut.click('Alterar tipo')
  const selectedProfile = sut.document.querySelector('[name=profile]')
  assert.equal(sut.document.activeElement, selectedProfile)
  selectedProfile.value = 'hotfix'; await selectedProfile.onchange()
  assert.equal(sut.document.querySelector('[name=goal]').value, 'Fix the retry behavior')
  assert.equal(sut.document.querySelector('[name=profile]').value, 'hotfix')
  for (const name of ['quickBranch', 'remoteBase', 'remoteHead']) {
    assert.equal(sut.document.querySelector(`[name=${name}]`).value, 'release')
  }
  await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call => call.command === 'task.create'), false)
  await sut.click('Usar esta branch')
  const hotfix = previews().at(-1)
  assert.equal(hotfix.profile, 'hotfix')
  assert.equal(hotfix.baseBranch, 'release')
  assert.equal(hotfix.headBranch, 'release')
  await sut.click('Criar atividade')
  const request = sut.calls.find(call => call.command === 'task.create').input
  assert.equal(request.profile, 'hotfix')
  assert.equal(request.baseOrigin, 'remote')
  assert.equal(request.baseChoiceDigest, 'hotfix-choice')
})

test('after a failed fetch the operator can explicitly review a local commit', async t => {
  const sut = await makeSut(t, { commands: { 'git.prepare': () => { throw new Error('Fixture fetch failed') } } })
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  sut.document.querySelector('[name=goal]').value = 'Use a confirmed local commit'
  await sut.click('Buscar base e conferir SHAs')
  assert.equal(sut.document.querySelector('[name=baseMode]').value, 'remote')
  await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call => call.command === 'task.create'), false)
  await sut.click('Revisão local')
  await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call => call.command === 'task.create'), false)
  await sut.click('Conferir SHA local')
  const digest = displayedBaseDigest(sut.document.querySelector('dialog'))
  assert.equal(digest, 'base-choice-digest')
  await sut.click('Criar atividade')
  const request = sut.calls.find(call => call.command === 'task.create').input
  assert.equal(request.baseOrigin, 'local')
  assert.equal(request.baseChoiceDigest, digest)
  assert.equal(request.gitSnapshotId, undefined)
})

test('promotion displays the digest for each card before submitting its choice', async t => {
  const cards = ['TEST-1', 'TEST-2'].map(key => ({ key, title: 'Implement ' + key }))
  const sut = await makeSut(t, { commands: {
    'task.triage-promote-preview': ({ keys }) => ({ cards: keys.map(key => ({
      key, title: key + ' · Implement ' + key, profile: 'feature',
      base: { origin: 'remote', remoteName: 'origin', profile: 'feature', baseRef: 'develop', headRef: 'develop',
        baseSha: 'a'.repeat(40), headSha: 'a'.repeat(40), expectedBranch: 'develop', conflicts: [],
        delegation: {}, snapshotId: 'shared', snapshotDigest: 'shared-snapshot-digest', digest: 'choice-' + key },
    })) }),
    'task.triage-promote': () => ({ created: [] }),
  } })
  const row = { status: 'pending', readiness: 'ready', effort: 'easy', paths: [] }
  Object.assign(sut.task, { profile: 'backlog-triage', status: 'completed', stage: 'done', source: { items: cards },
    results: [{ stage: 'backlog-triage', result: { findings: [], cards: Object.fromEntries(cards.map(({ key }) => [key, row])) } }] })
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks')
  await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
  const dialog = sut.document.querySelector('dialog')
  const first = dialog.querySelector('input[type=checkbox][value=TEST-1]')
  const second = dialog.querySelector('input[type=checkbox][value=TEST-2]')
  const readyKeys = cards.map(({ key }) => key)
  assert.equal(second.checked, true)
  second.click()
  assert.equal(second.checked, false)

  await sut.click('Colocar prontas na esteira (2)')
  await sut.click('Conferir promoção')
  const previews = sut.calls.filter(call => call.command === 'task.triage-promote-preview')
  assert.deepEqual(previews.map(call => call.input.keys), [readyKeys])
  const displayed = new Map()
  for (const { key, title } of cards) {
    const heading = [...sut.document.querySelectorAll('dialog h3')].find(node => node.textContent === key + ' · ' + title)
    assert.ok(heading)
    const digest = displayedBaseDigest(heading.parentElement)
    assert.equal(digest, 'choice-' + key)
    displayed.set(key, digest)
  }
  assert.equal(first.checked, true)
  first.click()
  assert.equal(first.checked, false)
  assert.equal(sut.calls.some(call => call.command === 'task.triage-promote'), false)
  await sut.click('Confirmar promoção')
  const promotions = sut.calls.filter(call => call.command === 'task.triage-promote')
  assert.equal(promotions.length, 1)
  const { keys, choices } = promotions[0].input
  assert.deepEqual(keys, readyKeys)
  for (const [key, digest] of displayed) assert.equal(choices[key].baseChoiceDigest, digest)
})

test('changing the manual promotion selection invalidates displayed and pending previews', async t => {
  const keys = ['TEST-1', 'TEST-2']
  const pendingPreview = Promise.withResolvers()
  let previewCount = 0
  let deferPreview = false
  const sut = await makeSut(t, { commands: {
    'task.triage-promote-preview': async ({ keys }) => {
      const preview = ++previewCount
      if (deferPreview) await pendingPreview.promise
      return { cards: keys.map(key => ({
        key, title: 'Implement ' + key, profile: 'feature',
        base: { origin: 'remote', remoteName: 'origin', profile: 'feature', baseRef: 'develop', headRef: 'develop',
          baseSha: 'a'.repeat(40), headSha: 'a'.repeat(40), expectedBranch: 'develop', conflicts: [],
          delegation: {}, snapshotId: 'shared', snapshotDigest: 'snapshot-digest', digest: 'choice-' + preview + '-' + key },
      })) }
    },
    'task.triage-promote': () => ({ created: [] }),
  } })
  const row = { status: 'pending', readiness: 'ready', effort: 'easy', paths: [] }
  Object.assign(sut.task, { profile: 'backlog-triage', status: 'completed', stage: 'done',
    source: { items: keys.map(key => ({ key, title: 'Implement ' + key })) },
    results: [{ stage: 'backlog-triage', result: { findings: [], cards: Object.fromEntries(keys.map(key => [key, row])) } }] })
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks')
  await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()

  const dialog = sut.document.querySelector('dialog')
  const findButton = text => [...dialog.querySelectorAll('button')].find(button => button.textContent === text)
  const calls = command => sut.calls.filter(call => call.command === command).map(call => call.input)
  const select = 'Colocar selecionadas na esteira'
  const review = 'Conferir promoção'
  const confirm = 'Confirmar promoção'
  const second = dialog.querySelector('input[type=checkbox][value=TEST-2]')
  assert.ok(second.checked)
  dialog.querySelector('[name=startPromoted]').click()
  await sut.click(select)
  await sut.click(review)
  assert.deepEqual(calls('task.triage-promote-preview').map(input => input.keys), [keys])
  const oldPreview = findButton(review)
  const oldConfirmation = findButton(confirm)
  second.click()
  assert.equal(second.checked, false)
  assert.equal(findButton(confirm), undefined)
  await oldConfirmation.onclick()
  await oldPreview.onclick()
  assert.equal(calls('task.triage-promote-preview').length, 1)
  assert.deepEqual(calls('task.triage-promote'), [])

  await sut.click(select)
  deferPreview = true
  const waiting = findButton(review).onclick()
  deferPreview = false
  assert.deepEqual(calls('task.triage-promote-preview').map(input => input.keys), [keys, ['TEST-1']])
  second.click()
  assert.ok(second.checked)
  pendingPreview.resolve()
  await waiting
  assert.equal(findButton(review), undefined)
  assert.equal(findButton(confirm), undefined)

  second.click()
  await sut.click(select)
  await sut.click(review)
  const headings = [...dialog.querySelectorAll('h3')].filter(heading => heading.textContent.startsWith('Implement TEST-'))
  assert.deepEqual(headings.map(heading => heading.textContent), ['Implement TEST-1'])
  const digest = displayedBaseDigest(headings[0].parentElement)
  assert.equal(digest, 'choice-3-TEST-1')
  await sut.click(confirm)
  assert.deepEqual(calls('task.triage-promote'), [{
    taskId: sut.task.id, keys: ['TEST-1'], start: true,
    choices: { 'TEST-1': { baseOrigin: 'remote', profile: 'feature', gitSnapshotId: 'shared',
      gitSnapshotDigest: 'snapshot-digest', baseChoiceDigest: digest } },
  }])
})

test('triage resumes only a linked draft whose start was requested', async t => {
  const sut = await makeSut(t, { commands: {
    'task.triage-promote': () => {
      sut.state.tasks.find(task => task.id === 'child-1').status = 'queued'
      return { created: [], skipped: [{ key: 'TEST-1', taskId: 'child-1' }] }
    },
  } })
  const cards = [1, 2, 3].map(index => ({ key: 'TEST-' + index, title: 'Card ' + index }))
  const children = cards.map((card, index) => ({ ...sut.task, id: 'child-' + (index + 1),
    title: card.title, status: index === 2 ? 'queued' : 'draft' }))
  const row = { status: 'pending', readiness: 'ready', effort: 'easy', paths: [] }
  Object.assign(sut.task, { profile: 'backlog-triage', status: 'completed', stage: 'done',
    source: { items: cards }, promotedCards: Object.fromEntries(cards.map((card, index) => [card.key,
      { taskId: children[index].id, status: 'draft', startRequested: index !== 1 }])),
    results: [{ stage: 'backlog-triage', result: { findings: [], cards: Object.fromEntries(cards.map(card => [card.key, row])) } }] })
  sut.state.tasks = [sut.task, ...children]
  await sut.navigate('tasks')
  await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
  const buttons = label => [...sut.document.querySelectorAll('dialog button')].filter(button => button.textContent === label)
  const resume = 'Retomar início da atividade'
  assert.equal(buttons('Abrir atividade na esteira').length, 3)
  assert.equal(buttons(resume).length, 1)
  await sut.click(resume)
  assert.deepEqual(sut.calls.filter(call => call.command === 'task.triage-promote').map(call => call.input),
    [{ taskId: sut.task.id, keys: ['TEST-1'], start: true }])
  assert.equal(buttons(resume).length, 0)
})

test('approval sends the displayed digest and explicit human note', async t => {
  const sut = await makeSut(t)
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks'); await sut.click('Revisar alterações'); sut.document.querySelector('[name=proposalNote]').value='Human review note'; await sut.click('Aprovar e aplicar')
  assert.deepEqual(sut.calls.find(call => call.command === 'proposal.decide').input, { id: 'proposal', decision: 'approve', digest: 'reviewed-digest', note: 'Human review note' })
})

test('editing a deletion can turn it into a reviewed text update', async t => {
  const sut = await makeSut(t)
  sut.proposal.changes[0].after = null; sut.state.tasks = [sut.task]
  await sut.navigate('tasks'); await sut.click('Revisar alterações'); await sut.click('Editar diff')
  sut.document.querySelector('[name=content]').value = 'keep this new text'
  sut.document.querySelector('#dialog-content input[type=checkbox]').checked = false
  sut.document.querySelector('[name=note]').value = 'Keep the file'
  await sut.click('Salvar nova proposta')
  assert.equal(sut.calls.find(call => call.command === 'proposal.revise').input.changes[0].content, 'keep this new text')
  assert.equal(sut.calls.some(call => call.command === 'proposal.decide'), false)
})

for (const [locale, saveLabel, confirmation] of [
  ['pt-BR', 'Salvar endpoint local', 'Endpoint local salvo.'],
  ['en', 'Save local endpoint', 'Local endpoint saved.'],
]) {
  test('local endpoint confirmation survives refresh in ' + locale, async t => {
    const sut = await makeSut(t, {
      state: { settings: { concurrency: 2, locale } },
      commands: { 'factory.openai-compatible': input => { sut.state.openaiCompatible = input; return input } },
    })
    await sut.navigate('connections')
    const baseUrl = sut.document.querySelector('[name=openaiBaseUrl]')
    baseUrl.value = 'http://127.0.0.1:11434/v1'
    sut.document.querySelector('[name=openaiModel]').value = 'fixture-model'
    await sut.click(saveLabel)
    const savedUrl = sut.document.querySelector('[name=openaiBaseUrl]')
    assert.notEqual(savedUrl, baseUrl)
    assert.equal(savedUrl.value, 'http://127.0.0.1:11434/v1')
    const notice = sut.document.querySelector('#notice')
    assert.equal(notice.hidden, false)
    assert.equal(notice.textContent, confirmation)
  })
}

for (const locale of ['pt-BR', 'en']) {
  test('manual connection registration and fixed CLI reads are explicit in ' + locale, async t => {
    const en = locale === 'en', label = (pt, english) => en ? english : pt
    let selected = false, disconnected = false
    const sut = await makeSut(t, { state: { settings: { locale, concurrency: 2 } }, commands: {
      'connector.profiles': () => [{ profileId: 'demo', kind: 'cli', account: 'demo-user', revision: 'profile-v1', connection: selected && !disconnected ? { id: 'local_demo', status: 'connected', revision: 'verified', readTools: [] } : null }],
      'connector.select': input => { assert.deepEqual(input, { profileId: 'demo', revision: 'profile-v1' }); selected = true; return { id: 'local_demo', status: 'not_verified', revision: 'selected', readTools: [] } },
      'connector.connect': input => { assert.deepEqual(input, { id: 'local_demo', revision: 'selected' }); return { status: 'connected', revision: 'verified', tools: [{ name: 'listIssues', parameters: [] }], readTools: [] } },
      'connector.tools': input => { assert.deepEqual(input, { id: 'local_demo', revision: 'verified', readTools: ['listIssues'] }); return { revision: 'allowed', readTools: input.readTools } },
      'connector.read': input => { assert.deepEqual(input, { id: 'local_demo', revision: 'allowed', tool: 'listIssues' }); return { text: '<img src=x> fixture issues' } },
      'connector.disconnect': input => { assert.deepEqual(input, { id: 'local_demo', revision: 'allowed' }); disconnected = true; return { status: 'not_verified' } },
    } })
    await sut.navigate('connections')
    await sut.click(label('Adicionar conexão', 'Add connection'))
    await sut.click(label('Conta CLI', 'CLI account'))
    const dialog = sut.document.querySelector('dialog')
    assert.match(dialog.textContent, /connection-profiles.json/)
    assert.match(dialog.textContent, /demo-user/)
    assert.equal(dialog.querySelector('[name=executable], [name=args], input[type=password]'), null)
    await sut.click(label('Atualizar perfis', 'Refresh profiles'))
    assert.equal(sut.calls.some(item => item.command === 'connector.connect'), false)
    await sut.click(label('Selecionar perfil', 'Select profile'))
    await sut.click(label('Testar / conectar', 'Test / connect'))
    const checkbox = dialog.querySelector('input[type=checkbox]')
    assert.equal(checkbox.checked, false)
    assert.equal(sut.calls.some(item => item.command === 'connector.read'), false)
    checkbox.checked = true
    await sut.click(label('Salvar leituras selecionadas', 'Save selected reads'))
    await sut.click(label('Executar leitura', 'Run read'))
    assert.match(dialog.textContent, /fixture issues/)
    assert.equal(dialog.querySelector('img'), null)
    await sut.click(label('Desconectar', 'Disconnect'))
    assert.equal(disconnected, true)
    assert.doesNotMatch(dialog.textContent, /fixture issues/)
  })
}

for (const locale of ['pt-BR', 'en']) {
  test('legacy MCP environment recovery is explicit and requires a fresh check in ' + locale, async t => {
    const en = locale === 'en', label = (pt, english) => en ? english : pt
    const connector = { id: 'legacy', kind: 'mcp', name: 'Legacy MCP', endpoint: 'https://mcp.example.com/mcp', tokenEnv: 'MCP_TOKEN', readTools: ['listIssues'], taskTool: 'listIssues', taskArguments: { id: '$url' }, ...(en ? { revision: 'failed-check' } : {}) }
    const tokenEnv = 'EF_CONNECTION_LEGACY_FIXTURE'
    const sut = await makeSut(t, { state: { connectors: [connector], settings: { locale, concurrency: 2 } }, commands: {
      'connector.rebind': input => {
        Object.assign(connector, { tokenEnv: input.tokenEnv, revision: 'recovered', readTools: [], connection: { status: 'not_verified' } })
        return { status: 'not_verified', revision: 'recovered', readTools: [] }
      },
      'connector.connect': () => ({ status: 'connected', revision: 'verified', tools: [], readTools: [] }),
    } })
    await sut.navigate('connections')
    const recover = label('Recuperar referência de ambiente', 'Recover environment reference')
    const replace = label('Substituir referência', 'Replace reference')
    await sut.click(recover)
    const dialog = sut.document.querySelector('dialog')
    assert.ok(dialog.textContent.includes(connector.endpoint))
    assert.equal(dialog.querySelector('[name=endpoint]'), null)
    assert.equal(dialog.querySelector('input[type=password]'), null)
    const reference = dialog.querySelector('[name=tokenEnv]')
    assert.equal(reference.value, '')
    reference.value = 'MCP_TOKEN'
    await sut.click(replace)
    assert.equal(sut.calls.some(item => item.command === 'connector.rebind'), false)
    reference.value = tokenEnv
    await sut.click(replace)
    assert.deepEqual(sut.calls.filter(item => item.command === 'connector.rebind').map(item => item.input), [{ id: 'legacy', revision: en ? 'failed-check' : null, tokenEnv }])
    assert.equal(sut.calls.some(item => ['connector.save', 'connector.connect', 'connector.tools', 'connector.read'].includes(item.command)), false)
    assert.equal(dialog.open, false)
    assert.equal([...sut.document.querySelectorAll('button')].some(node => node.textContent === recover), false)
    await sut.click(label('Verificar / autorizar', 'Verify / authorize'))
    assert.deepEqual(sut.calls.find(item => item.command === 'connector.connect').input, { id: 'legacy', revision: 'recovered' })
  })
}

test('environment recovery is unavailable for OAuth, current bindings and specialized connectors', async t => {
  const connectors = [null, 'EF_CONNECTION_DEMO', 'MCP_TOKEN'].map((tokenEnv, index) => ({ id: 'fixture-' + index, kind: index === 2 ? 'linear' : 'mcp', name: 'Fixture', endpoint: 'https://mcp.example.com/mcp', tokenEnv, readTools: [] }))
  const sut = await makeSut(t, { state: { connectors } })
  await sut.navigate('connections')
  assert.equal([...sut.document.querySelectorAll('button')].some(node => node.textContent === 'Recuperar referência de ambiente'), false)
})

test('manual remote setup keeps OAuth separate from environment references and registration', async t => {
  const sut = await makeSut(t, { commands: {
    'connector.save': input => ({ ...input, id: 'manual', revision: 'one', connection: { status: 'not_verified' } }),
    'connector.disconnect': () => ({ status: 'not_verified' }),
  } })
  await sut.navigate('connections'); await sut.click('Adicionar conexão'); await sut.click('MCP remoto · HTTPS')
  const dialog = sut.document.querySelector('dialog')
  const endpoint = dialog.querySelector('[name=endpoint]'), reference = dialog.querySelector('[name=tokenEnv]')
  assert.equal(endpoint.value, '')
  assert.equal(reference.parentElement.hidden, true)
  assert.equal(dialog.querySelector('input[type=password]'), null)
  endpoint.value = 'https://mcp.example.com/mcp'
  await sut.click('Cadastrar servidor')
  assert.equal(sut.calls.some(item => item.command === 'connector.connect'), false)
  assert.deepEqual(sut.calls.find(item => item.command === 'connector.save').input, { kind: 'mcp', name: '', endpoint: endpoint.value })
  await sut.click('Testar / conectar')
  assert.equal(dialog.querySelector('a').href, 'https://provider.example/authorize')
  await sut.click('Desconectar')
  assert.deepEqual(sut.calls.find(item => item.command === 'connector.disconnect').input, { id: 'manual' })
})

test('empty and invalid private registries offer terminal recovery without starting a client', async t => {
  let invalid = false
  const sut = await makeSut(t, { commands: { 'connector.profiles': () => { if (invalid) throw new Error('private diagnostic'); return [] } } })
  await sut.navigate('connections'); await sut.click('Perfis MCP locais')
  const dialog = sut.document.querySelector('dialog')
  assert.match(dialog.textContent, /Nenhum perfil/)
  invalid = true
  await sut.click('Atualizar perfis')
  assert.match(dialog.textContent, /Registro inválido/)
  assert.doesNotMatch(dialog.textContent, /private diagnostic/)
  assert.equal(sut.calls.some(item => item.command === 'connector.connect'), false)
})

test('connector authorization is shown as an operator link, not automatically followed', async t => {
  const sut = await makeSut(t, { state: { connectors: [{ id: 'connector', name: 'Fixture MCP', kind: 'mcp', endpoint: 'https://provider.example/mcp', readTools: [] }] } })
  await sut.navigate('connections'); await sut.click('Verificar / autorizar')
  assert.equal(sut.document.querySelector('#dialog-content a').href, 'https://provider.example/authorize')
  assert.equal(sut.document.querySelector('#dialog-content a').rel, 'noopener noreferrer')
})

test('a late task response cannot replace the task selected more recently', async t => {
  const pending = new Map()
  const sut = await makeSut(t, { commands: { 'task.inspect': input => new Promise(resolve => pending.set(input.id, resolve)) } })
  const firstTask = { ...sut.task, id: 'first', title: 'First task' }
  const secondTask = { ...sut.task, id: 'second', title: 'Second task' }
  sut.state.tasks = [secondTask, firstTask]
  await sut.navigate('tasks')
  const buttons = [...sut.document.querySelectorAll('button')].filter(node => node.textContent === 'Revisar alterações')
  const first = buttons[0].onclick()
  const second = buttons[1].onclick()
  const response = task => ({ task, proposals: [], events: [], instructions: { source: '/fixture/instructions', digest: 'frozen', changed: false } })
  pending.get('second')(response(secondTask)); await second
  assert.equal(sut.document.querySelector('#dialog-content h2').textContent, 'Second task')
  pending.get('first')(response(firstTask)); await first
  assert.equal(sut.document.querySelector('#dialog-content h2').textContent, 'Second task')
})

test('empty goal shows a Portuguese modal error, focuses the field and creates nothing', async t => {
  const sut = await makeSut(t)
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade'); await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call => ['workspace.create','task.create'].includes(call.command)), false)
  assert.match(sut.document.querySelector('#dialog-content [role=alert]').textContent, /Informe um objetivo/)
  assert.equal(sut.document.activeElement.name, 'goal')
  assert.equal(sut.document.querySelector('#notice').hidden, true)
  await sut.navigate('projects')
  assert.equal(sut.document.querySelector('#notice').hidden, true)
  assert.equal(sut.document.querySelector('[data-action-error]'), null)
  assert.equal(sut.document.querySelector('#dialog').open, false)
})

for(const locale of ['pt-BR','en'])test('activity token choices preserve independent browser limits in '+locale,async t=>{
  const en=locale==='en'
  for(const mode of ['inherit','finite','unlimited']){
    const inherited=mode==='unlimited'?2000:'unlimited'
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'task.limits-preview':input=>({...input,limits:{tokens:input.overrides.tokens??inherited},
        origins:{tokens:input.overrides.tokens===undefined?'project':'activity'},revision:3,digest:'current-tokens'})
    }})
    await sut.navigate('tasks');await sut.click(en?'New feature':'Nova funcionalidade')
    const select=sut.document.querySelector('[name=tokenMode]')
    assert.equal(select.value,'inherit')
    assert.equal(select.querySelector('[value=unlimited]').textContent,en?'No activity token limit':'Sem limite de tokens da atividade')
    const amount=sut.document.querySelector('[name=activityTokens]')
    amount.value='5000';select.value=mode;await select.onchange()
    assert.equal(amount.parentElement.hidden,mode!=='finite')
    sut.document.querySelector('[name=minutes]').value='17'
    sut.document.querySelector('[name=goal]').value='Synthetic token selection'
    await sut.click(en?'Fetch base and review commits':'Buscar base e conferir SHAs')
    await sut.click(en?'Create activity':'Criar atividade')
    const created=sut.calls.find(call=>call.command==='task.create').input
    assert.equal(created.limits.tokens,mode==='finite'?5000:'unlimited')
    assert.equal(created.limits.minutes,17)
    assert.equal(created.limits.tokenBasis,'uncached_output')
    assert.equal(created.limits.maxAttempts,18)
    assert.deepEqual(created.limitSelection,{tokenOnly:true,overrides:mode==='inherit'?{}:{tokens:created.limits.tokens},digest:'current-tokens'})
  }
})

test('project token preference preserves existing fields and waits for the displayed digest',async t=>{
  let saved
  const sut=await makeSut(t,{commands:{
    'settings.activity-preview':input=>({...input,current:{maxAttempts:21,tokens:2000},revision:4,digest:'project-tokens'}),
    'settings.activity-apply':input=>{saved=input;return input}
  }})
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const mode=sut.document.querySelector('[name=tokenMode]')
  mode.value='unlimited';await mode.onchange()
  await sut.click('Revisar padrão de tokens do projeto')
  assert.equal(saved,undefined)
  assert.match(sut.document.querySelector('dialog').textContent,/project-tokens/)
  await sut.click('Confirmar padrão do projeto')
  assert.deepEqual(saved,{projectId:'project',limits:{maxAttempts:21,tokens:'unlimited'},digest:'project-tokens',confirm:true})
  assert.equal(mode.value,'inherit')
  assert(!sut.calls.some(call=>call.command==='task.create'))
})

test('invalid limits and missing link connection are rejected before creation', async t => {
  const sut = await makeSut(t)
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  sut.document.querySelector('[name=goal]').value = 'Bounded goal'
  sut.document.querySelector('[name=minutes]').value = '999'
  await sut.click('Criar atividade')
  assert.equal(sut.document.activeElement.name, 'minutes')
  assert.equal(sut.document.querySelector('[name=minutes]').closest('details').open, true)
  sut.document.querySelector('[name=minutes]').value = ''
  sut.document.querySelector('[name=url]').value = 'https://example.com/task'
  await sut.click('Criar atividade')
  assert.equal(sut.document.activeElement.name, 'connector')
  assert.equal(sut.calls.some(call => ['workspace.create','task.create'].includes(call.command)), false)
})

test('profile-specific controls and advanced setup do not clutter the feature form', async t => {
  const sut = await makeSut(t)
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  const profile = sut.document.querySelector('[name=profile]')
  assert.equal(sut.document.querySelector('[data-profile-fields=custom]').hidden, true)
  assert.equal(sut.document.querySelector('[data-profile-fields=feedback]').hidden, true)
  assert.equal(sut.document.querySelector('[name=minutes]').closest('details').open, false)
  assert.equal(sut.document.querySelector('[name=limits]'), null)
  profile.value = 'workspace'; profile.onchange()
  assert.equal(sut.document.querySelector('[data-profile-fields=custom]').hidden, false)
  profile.value = 'improvement'; profile.onchange(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(sut.document.querySelector('[data-profile-fields=feedback]').hidden, false)
  assert.equal(sut.document.querySelector('[data-profile-fields=custom]').hidden, true)
})

test('server errors stay inside their action dialog and double submission is blocked', async t => {
  let fail
  const sut = await makeSut(t, { commands: { 'task.create': () => new Promise((resolve,reject) => { fail=reject }) } })
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  sut.document.querySelector('[name=goal]').value = 'Bounded goal'
  await sut.click('Buscar base e conferir SHAs')
  const first=sut.click('Criar atividade'); await sut.click('Criar atividade')
  assert.equal(sut.calls.filter(call=>call.command==='task.create').length, 1)
  fail(new Error('Provide a bounded task goal.')); await first
  assert.match(sut.document.querySelector('#dialog-content [role=alert]').textContent,/Informe um objetivo/)
  assert.equal(sut.document.querySelector('#notice').hidden,true)
})

test('late action failure cannot leak into another view', async t => {
  let fail
  const sut = await makeSut(t, { commands: { 'task.create': () => new Promise((resolve,reject) => { fail=reject }) } })
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  sut.document.querySelector('[name=goal]').value = 'Bounded goal'
  await sut.click('Buscar base e conferir SHAs')
  const pending=sut.click('Criar atividade'); await new Promise(resolve=>setImmediate(resolve)); assert.equal(typeof fail,'function'); await sut.navigate('projects')
  fail(new Error('Old failure')); await pending
  assert.equal(sut.document.querySelector('#notice').hidden,true)
  assert.equal(sut.document.querySelector('[data-action-error]'),null)
})


test('documentation timeline and assessed scope are visible without granting approval', async t => {
  const sut = await makeSut(t)
  sut.task.stages = ['plan', 'execute', 'documentation-check', 'openapi', 'documentation', 'quality', 'review']
  sut.task.stage = 'openapi'
  sut.task.results = [{ stage: 'documentation-check', result: { summary: 'Contract changed', findings: [], documentation: { openApi: { paths: ['api.yaml'], targets: ['GET /items'] } }, validationGaps: ['Renderer pending'] } }]
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks'); await sut.click('Revisar alterações')
  assert.match(sut.document.querySelector('dialog').textContent, /Impacto documental/)
  assert.match(sut.document.querySelector('dialog').textContent, /GET \/items/)
  assert.match(sut.document.querySelector('.steps .current').textContent, /OpenAPI/)
  assert.equal(sut.calls.some(call => call.command === 'proposal.decide'), false)
})


test('Decisions secret entry is masked, clears on submission and never triggers verification implicitly', async t => {
  const sut = await makeSut(t, { commands: { 'decisions.key': () => ({ keyPresent: true }) } })
  await sut.navigate('connections'); await sut.click('Adicionar / substituir chave')
  const field = sut.document.querySelector('[name=decisionKey]')
  assert.equal(field.type, 'password'); field.value = 'sk-test-private-only'
  await sut.click('Salvar chave')
  assert.equal(field.value, '')
  assert.equal(sut.calls.some(call => call.command === 'decisions.verify'), false)
  assert.equal(sut.calls.filter(call => call.command === 'decisions.key').length, 1)
})


test('Git preparation displays pinned revisions before requesting a checkout',async t=>{
  const sut=await makeSut(t,{commands:{'git.prepare':()=>({id:'snapshot',digest:'pinned',baseSha:'base',headSha:'head'}),'git.checkout':()=>({id:'workspace'})}})
  await sut.click('Preparar base / revisão Git')
  await sut.click('Buscar e fixar revisões')
  assert.equal(sut.calls.some(call=>call.command==='git.checkout'),false)
  await sut.click('Criar ambiente desses SHAs')
  assert.deepEqual(sut.calls.find(call=>call.command==='git.checkout').input,{snapshotId:'snapshot',digest:'pinned'})
})


test('developer explanation is readable in the task and stale evidence is labelled', async t => {
  const sut=await makeSut(t)
  sut.task.status='ready_for_manual_review';sut.task.stage='done';sut.task.stages=['simplify','understanding']
  sut.task.results=[{stage:'understanding',baseline:'older-content',result:{summary:'Explanation of the approved change',paths:['src/flow.mjs'],findings:[],validationGaps:[],understanding:{objective:'Observable change',changes:'src/flow.mjs execute',decisions:'Preserve the existing contract',flow:'Input to output',troubleshooting:'Inspect existing failure signal',validation:'CI remains pending',risks:'Runtime unverified',questions:'Why this path? It owns the flow.'}}}]
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade')
  const text=sut.document.querySelector('dialog').textContent
  assert.match(text,/Por que foi feito assim/);assert.match(text,/Como investigar problemas/)
  assert.match(text,/src\/flow.mjs execute/);assert.match(text,/Explicação histórica/)
  assert.equal(sut.calls.some(call=>['task.start','proposal.decide'].includes(call.command)),false)
})

const inspection = task => ({ task, proposals: [], events: [], instructions: { source: '/fixture/instructions', changed: false } })

test('Failed opening of an activity must display an error', async t => {
  const sut = await makeSut(t, { commands: { 'task.inspect': () => { throw new Error('HTTP unavailable') } } })
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks'); await sut.click('Revisar alterações')
  assert.equal(sut.document.querySelector('#notice').hidden, false, 'Opening failure was silently swallowed')
})

test('Completion of an old action must preserve a newer dialog and its draft', async t => {
  let complete
  const sut = await makeSut(t, { commands: { 'task.start': () => new Promise(resolve => { complete = resolve }) } })
  sut.task.status = 'draft'; sut.state.tasks = [sut.task]
  await sut.navigate('tasks'); await sut.click('Abrir atividade')
  const pending = sut.click('Iniciar atividade')
  sut.document.querySelector('#dialog').close()
  await sut.click('Nova funcionalidade')
  sut.document.querySelector('[name=goal]').value = 'Preserve this unsaved draft'
  complete({ status: 'queued' }); await pending
  assert.equal(sut.document.querySelector('[name=goal]')?.value, 'Preserve this unsaved draft', 'Old success replaced the new dialog')
})

test('External state changes must refresh actionable controls', async t => {
  const sut = await makeSut(t, { commands: { 'task.progress': () => ({ status: 'awaiting_plan_approval', stage: 'plan' }) } })
  sut.task.status = 'draft'; sut.state.tasks = [sut.task]
  await sut.navigate('tasks'); await sut.click('Abrir atividade')
  sut.task.status = 'awaiting_plan_approval'; sut.task.plan = { digest: 'new-plan', paths: ['file.txt'] }
  await sut.timers[0]()
  assert.ok([...sut.document.querySelectorAll('button')].some(node => node.textContent === 'Aprovar este plano'), 'Only progress text updated; old start button remains')
})

test('Required artifact holds must have a Portuguese status', async t => {
  const sut = await makeSut(t)
  sut.task.status = 'awaiting_artifacts'; sut.state.tasks = [sut.task]
  await sut.navigate('tasks')
  assert.doesNotMatch(sut.document.querySelector('#view').textContent, /awaiting_artifacts/)
})

test('Selected findings must remain selected after validation failure', async t => {
  const sut = await makeSut(t, { commands: { 'findings.select': () => { throw new Error('Task workspace changed; create a continuation.') } } })
  sut.task.status = 'awaiting_findings_decision'
  sut.task.results = [{stage: 'review', result: {summary: 'Review', findings: [{id: 'f1', rootCauseKey: 'r1', title: 'Finding', severity: 'required', recommendation: 'Fix', evidence: ['file.txt']}]}}]
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks'); await sut.click('Abrir atividade')
  sut.document.querySelector('input[type=checkbox][value=r1]').checked = true
  sut.document.querySelector('[name=triage]').value = 'Only this cause'
  await sut.click('Aplicar decisão aos selecionados')
  assert.equal(sut.document.querySelector('input[value=r1]').checked, true)
  assert.equal(sut.document.querySelector('[name=triage]').value, 'Only this cause')
  assert.ok(sut.document.querySelector('[role=alert]'))
})


test('custom preview reflects the stages sent for unchecked reviews', async t => {
  const sut=await makeSut(t);await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const profile=sut.document.querySelector('[name=profile]');profile.value='workspace';profile.onchange()
  const checks=[...sut.document.querySelectorAll('[data-profile-fields=custom] input')]
  for(const check of checks){check.checked=false;check.onchange()}
  const preview=[...sut.document.querySelectorAll('#dialog-content p')].find(p=>p.textContent.includes('Etapas:')).textContent
  assert.doesNotMatch(preview,/Qualidade|Code review/);assert.match(preview,/Simplificação.*Impacto documental.*Entendimento/)
  sut.document.querySelector('[name=goal]').value='Bounded fixture change';await sut.click('Buscar base e conferir SHAs');await sut.click('Criar atividade')
  assert.deepEqual(sut.calls.find(c=>c.command==='task.create').input.stages,['plan','execute'])
})

test('polling preserves an edited triage draft and offers explicit refresh', async t => {
  const sut=await makeSut(t,{commands:{'task.progress':()=>({status:'completed',stage:'done'})}})
  sut.task.status='awaiting_findings_decision';sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade')
  const note=sut.document.querySelector('[name=triage]');note.value='Keep this decision';note.dispatchEvent(new sut.dom.window.Event('input',{bubbles:true}))
  await sut.timers[0]();await sut.timers[0]()
  assert.equal(sut.document.querySelector('[name=triage]').value,'Keep this decision')
  assert.equal(sut.document.querySelectorAll('[data-state-update]').length,1)
})

test('artifact approval state explains the separate human gate', async t => {
  const sut=await makeSut(t);sut.task.status='awaiting_artifact_approval';sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade')
  assert.doesNotMatch(sut.document.querySelector('dialog').textContent,/awaiting_artifact_approval/)
  assert.match(sut.document.querySelector('.callout').textContent,/aprovação explícita/)
})

test('remote base is prepared inside the activity form and changing it invalidates the displayed snapshot',async t=>{
  const sut=await makeSut(t,{commands:{'git.prepare':()=>({id:'git-snapshot',digest:'displayed-digest',baseBranch:'release/next',headBranch:'release/next',baseSha:'aaa',headSha:'bbb'})}})
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  sut.document.querySelector('[name=goal]').value='Bounded change'
  const mode=sut.document.querySelector('[name=baseMode]');mode.value='remote';mode.onchange()
  const localRevision=sut.document.querySelector('[name=revision]')
  assert.equal(localRevision.parentElement.hidden,true)
  const style=sut.document.createElement('style');style.textContent=readFileSync(new URL('../public/styles.css',import.meta.url),'utf8');sut.document.head.append(style)
  assert.equal(sut.dom.window.getComputedStyle(localRevision.parentElement).display,'none')
  await sut.click('Criar atividade');assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
  const base=sut.document.querySelector('[name=remoteBase]');base.value='release/next';base.oninput()
  await sut.click('Buscar base e conferir SHAs')
  assert.match(sut.document.querySelector('dialog').textContent,/bbb/)
  assert.equal(sut.calls.some(call=>call.command==='git.checkout'),false)
  base.value='release/other';base.oninput();await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
  await sut.click('Buscar base e conferir SHAs');await sut.click('Criar atividade')
  const input=sut.calls.find(call=>call.command==='task.create').input
  assert.equal(input.gitSnapshotId,'git-snapshot');assert.equal(input.gitSnapshotDigest,'displayed-digest');assert.equal(input.createWorkspace,false)
})

test('model preview changes with task risk and never invents an executor model',async t=>{
  const sut=await makeSut(t)
  sut.state.projects[0].modelPreviews={yellow:[{stage:'review',model:'risk-model',reasoning:'high',source:'risk'}],green:[{stage:'review',model:null,reasoning:'medium',source:'executor',escalation:'possible-model'}]}
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  assert.match(sut.document.querySelector('[data-model-preview]').textContent,/risk-model/)
  const risk=[...sut.document.querySelectorAll('select')].find(node=>node.parentElement.textContent.startsWith('Risco da atividade'))
  risk.value='green';risk.onchange()
  const text=sut.document.querySelector('[data-model-preview]').textContent
  assert.match(text,/Decidido pelo executor/);assert.match(text,/pode selecionar possible-model/);assert.doesNotMatch(text,/risk-model/)
})

test('guided model settings preserve per-stage values without requiring JSON',async t=>{
  const sut=await makeSut(t,{commands:{
    'project.save':input=>input,
    'project.setup-preview':input=>({revision:'fixture',instructionsRef:input.instructionsRef,baseBranch:input.baseBranch||'develop',skills:[],missing:[],localMismatch:[],worktree:{},digest:'fixture'}),
    'project.setup':input=>input,
  }})
  sut.state.projects[0].stageModels={
    execute:{model:'execution-model',reasoning:'high',serviceTier:'fast'},
    review:{serviceTier:'default'},
    answer:{serviceTier:'fast'},
    'skill:fixture':{serviceTier:'fast'},
  }
  sut.state.projects[0].stageServiceTierConfigured=true
  await sut.navigate('projects');await sut.click('Configurar')
  assert.equal(sut.document.querySelector('[name=model-execute]').value,'execution-model')
  assert.equal(sut.document.querySelector('[name=serviceTier-execute]').value,'fast')
  assert.equal(sut.document.querySelector('[name=serviceTier-review]').value,'default')
  sut.document.querySelector('[name=model-review]').value='review-model'
  await sut.click('Salvar projeto')
  const saved=sut.calls.find(call=>call.command==='project.save').input
  assert.deepEqual(saved.instructionPaths, ['AGENTS.md', 'docs'])
  assert.deepEqual(saved.stageModels,{
    execute:{model:'execution-model',reasoning:'high',serviceTier:'fast'},
    review:{model:'review-model',serviceTier:'default'},
    answer:{serviceTier:'fast'},
    'skill:fixture':{serviceTier:'fast'},
  })

  await sut.click('Configurar')
  await sut.click('Usar instruções de uma branch')
  sut.document.querySelector('[name=name]').value='Renamed project'
  await sut.click('Conferir branch')
  await sut.click('Atualizar configuração')
  const guided = sut.calls.find(call=>call.command==='project.setup').input
  assert.equal(guided.name,'Renamed project')
  assert.deepEqual(guided.stageModels['skill:fixture'],{serviceTier:'fast'})
})

for(const locale of ['pt-BR','en'])for(const busy of [true,false]){
  test('initial Jira rejection uses safe progress guidance '+locale+' busy='+busy,async t=>{
    const en=locale==='en',polls=[]
    const connector={id:'jira',kind:'jira',name:'Fixture Jira',readTools:[]}
    const sut=await makeSut(t,{state:{settings:{locale},connectors:[connector]},
      timeout:(fn,ms)=>{if(ms===1500)polls.push(fn)},commands:{
        'connector.connect':()=>{throw Error('private connection detail')},
        'connector.jira.progress':()=>{
          if(!busy)throw Error('private progress detail')
          return {status:'connecting'}
        }
      }})
    await sut.navigate('connections');await sut.click(en?'Verify / authorize':'Verificar / autorizar')
    const dialog=sut.document.querySelector('dialog')
    assert.match(dialog.textContent,busy
      ?(en?/Verification in progress\. Please wait/:/Verificação em andamento\. Aguarde/)
      :(en?/Could not verify Jira/:/Não foi possível verificar o Jira/))
    assert.doesNotMatch(dialog.textContent,/private connection detail|private progress detail/)
    assert.equal(dialog.querySelector('a'),null)
    const label=busy?(en?'Check this connection':'Verificar esta conexão'):(en?'Retry':'Tentar novamente')
    assert.ok([...dialog.querySelectorAll('button')].some(node=>node.textContent===label&&!node.disabled))
    assert.deepEqual(sut.calls.filter(call=>call.command.startsWith('connector.')),[
      {command:'connector.connect',input:{id:'jira'}},
      {command:'connector.jira.progress',input:{id:'jira'}}
    ])
    assert.equal(polls.length,0)
    assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
  })
}

for(const replaced of [false,true])test('delayed initial Jira diagnosis preserves the '+(replaced?'replacement':'closed')+' dialog',async t=>{
  const progress=Promise.withResolvers()
  const sut=await makeSut(t,{state:{connectors:[{id:'jira',kind:'jira',name:'Fixture Jira',readTools:[]}]},commands:{
    'connector.connect':()=>{throw Error('private connection detail')},
    'connector.jira.progress':()=>progress.promise
  }})
  await sut.navigate('connections')
  const pending=sut.click('Verificar / autorizar')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(sut.calls.filter(call=>call.command==='connector.jira.progress').length,1)
  const dialog=sut.document.querySelector('dialog')
  if(replaced)await sut.click('Ler tarefa')
  else dialog.close()
  const previous=dialog.textContent,actions=[...dialog.querySelectorAll('button,a')]
  progress.resolve({status:'connecting'});await pending
  assert.equal(dialog.open,replaced)
  assert.equal(dialog.textContent,previous)
  assert.deepEqual([...dialog.querySelectorAll('button,a')],actions)
  assert.equal(sut.calls.filter(call=>call.command==='connector.connect').length,1)
})

for(const locale of ['pt-BR','en'])for(const [progress,pt,english] of [
  [{status:'cancelled',reason:'access_denied'},/Acesso recusado.*consentimento/,/Access denied.*consent/],
  [{status:'expired'},/Autorização expirada.*nova autorização/,/Authorization expired.*new authorization/],
  [{status:'cancelled',reason:'authorization_failed'},/Falha na autorização.*retome esta conexão/,/Authorization failed.*resume this connection/]
])test('Jira removes the challenge without restarting login after '+(progress.reason||progress.status)+' '+locale,async t=>{
  const polls=[],en=locale==='en'
  const connector={id:'jira',kind:'jira',name:'Fixture Jira',readTools:[]}
  const sut=await makeSut(t,{state:{settings:{locale},connectors:[connector]},timeout:(fn,ms)=>{if(ms===1500)polls.push(fn)},commands:{
    'connector.connect':()=>({status:'authorization_required',reused:true,authorizationUrl:'https://auth.atlassian.com/authorize'}),
    'connector.jira.progress':()=>({...progress,detail:'private provider response'})
  }})
  await sut.navigate('connections');await sut.click(en?'Verify / authorize':'Verificar / autorizar')
  const dialog=sut.document.querySelector('dialog')
  assert.equal(dialog.querySelector('a')?.href,'https://auth.atlassian.com/authorize')
  assert.equal(polls.length,1);await polls.shift()()
  assert.match(dialog.textContent,en?english:pt)
  assert.doesNotMatch(dialog.innerHTML,/private provider response|access_denied|authorization_failed|auth\.atlassian\.com/)
  assert.equal(dialog.querySelector('a'),null)
  const retry=[...dialog.querySelectorAll('button')].find(button=>button.textContent===(en?'Check this connection':'Verificar esta conexão'))
  assert.ok(retry&&!retry.disabled)
  assert.equal(sut.calls.filter(c=>c.command==='connector.connect').length,1)
  assert.equal(sut.calls.filter(c=>c.command==='connector.jira.progress').length,1)
  assert.ok(!sut.calls.some(c=>c.command==='task.create'||c.command==='connector.save'))
  assert.equal(polls.length,0)
})

test('closing Jira authorization invalidates delayed progress',async t=>{
  const polls=[];let finish
  const sut=await makeSut(t,{state:{connectors:[{id:'jira',kind:'jira',name:'Fixture Jira'}]},
    timeout:(fn,ms)=>{if(ms===1500)polls.push(fn)},commands:{
      'connector.jira.progress':()=>new Promise(resolve=>{finish=resolve})
    }})
  await sut.navigate('connections');await sut.click('Verificar / autorizar')
  const pending=polls.shift()();sut.document.querySelector('dialog').close()
  finish({status:'authorized'});await pending
  assert.equal(sut.calls.filter(c=>c.command==='connector.connect').length,1)
})

async function makeJiraSiteSut(t,locale,extraTools=[]){
  const en=locale==='en',polls=[],requests=[]
  const connector={id:'jira',kind:'jira',name:'Fixture Jira',readTools:[],taskArguments:{}}
  const sites=['first','second'].map(id=>({id,name:id,url:`https://${id}.atlassian.net`}))
  const sut=await makeSut(t,{state:{settings:{locale},connectors:[connector]},
    timeout:(fn,ms)=>{if(ms===1500)polls.push(fn)},commands:{
      'connector.connect':()=>({status:'connected',tools:['getJiraIssue','getAccessibleAtlassianResources',...extraTools].map(name=>({name})),jira:{supported:true,sites}}),
      'connector.jira.configure':()=>new Promise((resolve,reject)=>requests.push({resolve,reject})),
    }})
  const open=()=>sut.click(en?'Verify / authorize':'Verificar / autorizar')
  await sut.navigate('connections');await open()
  const dialog=sut.document.querySelector('dialog')
  const site=dialog.querySelector('[name=jiraSite]');site.value='second'
  const choose=()=>sut.click(en?'Use this site':'Usar este site')
  const calls=command=>sut.calls.filter(call=>call.command===command)
  return {sut,dialog,site,open,choose,calls,polls,requests,configured:{...connector,jiraSite:sites[1]}}
}

for(const locale of ['pt-BR','en']){
  for(const [tools,pt,en] of [
    [[], 'tarefas.', 'issues.'],
    [['listJiraIssueComments'], 'tarefas, comentários.', 'issues, comments.'],
    [['searchJiraIssuesUsingJql'], 'tarefas, pesquisa JQL.', 'issues, JQL search.'],
    [['listJiraIssueComments','searchJiraIssuesUsingJql'], 'tarefas, comentários, pesquisa JQL.', 'issues, comments, JQL search.']
  ])test('guided Jira reads match the available catalog '+locale+' '+(tools.join(',')||'minimal'),async t=>{
    const {dialog,calls}=await makeJiraSiteSut(t,locale,tools)
    const label=locale==='en'?'Currently available reads: ':'Leituras disponíveis agora: '
    const guidance=[...dialog.querySelectorAll('p')].find(node=>node.textContent.includes(label))
    assert.ok(guidance)
    assert.equal(guidance.textContent.split(label)[1],locale==='en'?en:pt)
    assert.match(guidance.textContent,locale==='en'?/when available, comments and JQL search/:/quando disponíveis, comentários e pesquisa JQL/)
    assert.equal(calls('connector.jira.configure').length,0)
    assert.equal(calls('connector.tools').length,0)
  })

  test('Jira site configuration excludes concurrent clicks and recovers after failure '+locale,async t=>{
    const {sut,dialog,site,choose,calls,requests,configured}=await makeJiraSiteSut(t,locale)
    const pending=choose()
    assert.equal(site.disabled,true)
    await choose()
    assert.deepEqual(calls('connector.jira.configure').map(call=>call.input),[{id:'jira',siteId:'second'}])
    requests[0].reject(new Error('private provider detail'));await pending
    assert.equal(site.disabled,false)
    assert.match(dialog.textContent,locale==='en'?/Refresh sites/:/Atualizar sites/)
    assert.doesNotMatch(dialog.textContent,/private provider detail/)
    const retry=choose()
    assert.equal(requests.length,2)
    assert.doesNotMatch(dialog.textContent,/Refresh sites|Atualizar sites/)
    requests[1].resolve(configured);await retry
    assert.ok(sut.document.querySelector('[name=jiraUrl]'))
    assert.equal(calls('connector.connect').length,1)
    assert.equal(calls('task.create').length,0)
  })

  test('Jira site selection resumes one authorization challenge '+locale,async t=>{
    const {dialog,choose,calls,polls,requests}=await makeJiraSiteSut(t,locale)
    const pending=choose();await choose()
    requests[0].resolve({status:'authorization_required',reused:true,authorizationUrl:'https://auth.atlassian.com/authorize'})
    await pending
    assert.equal(calls('connector.jira.configure').length,1)
    assert.equal(calls('connector.connect').length,1)
    assert.equal(dialog.querySelectorAll('a').length,1)
    assert.match(dialog.textContent,locale==='en'?/Resume existing authorization/:/Retomar autorização existente/)
    assert.equal(dialog.querySelector('[name=jiraSite]'),null)
    assert.equal(polls.length,1)
    assert.equal(calls('task.create').length,0)
  })

  for(const replaced of [false,true])for(const outcome of ['success','failure','authorization'])test('obsolete Jira site '+outcome+' leaves the '+(replaced?'replacement':'closed')+' dialog unchanged '+locale,async t=>{
    const {dialog,open,choose,calls,polls,requests,configured}=await makeJiraSiteSut(t,locale)
    const pending=choose()
    assert.equal(requests.length,1)
    if(replaced)await open()
    else dialog.close()
    const site=dialog.querySelector('[name=jiraSite]')
    assert.ok(site)
    const previousText=dialog.textContent,previousValue=site.value,previousDisabled=site.disabled
    const actions=[...dialog.querySelectorAll('button,a')]
    const handlers=actions.map(node=>node.onclick)
    const useSite=actions.find(node=>node.textContent===(locale==='en'?'Use this site':'Usar este site'))
    assert.ok(useSite)
    assert.equal(useSite.disabled,!replaced)
    const actionState=node=>({text:node.textContent,href:node.getAttribute('href'),disabled:node.disabled})
    const expectedActions=actions.map(actionState)
    // button() releases the initiating button in finally, even after the dialog closes.
    if(!replaced)expectedActions[actions.indexOf(useSite)].disabled=false
    if(outcome==='failure')requests[0].reject(new Error('private provider detail'))
    else requests[0].resolve(outcome==='success'?configured:{status:'authorization_required',authorizationUrl:'https://auth.atlassian.com/authorize'})
    await pending
    assert.equal(dialog.open,replaced)
    assert.equal(dialog.textContent,previousText)
    assert.equal(dialog.querySelector('[name=jiraSite]'),site)
    assert.equal(site.value,previousValue)
    assert.equal(site.disabled,previousDisabled)
    assert.equal(dialog.querySelector('[name=jiraUrl],a,[data-action-error]'),null)
    assert.doesNotMatch(dialog.textContent,/private provider detail|Refresh sites|Atualizar sites/)
    const currentActions=[...dialog.querySelectorAll('button,a')]
    assert.equal(currentActions.length,actions.length)
    currentActions.forEach((node,index)=>{
      assert.equal(node,actions[index])
      assert.equal(node.onclick,handlers[index])
    })
    assert.deepEqual(currentActions.map(actionState),expectedActions)
    assert.equal(calls('connector.jira.progress').length,0)
    assert.equal(calls('connector.resolve').length,0)
    assert.equal(polls.length,0)
    assert.equal(calls('connector.jira.configure').length,1)
    assert.equal(calls('connector.connect').length,replaced?2:1)
    assert.equal(calls('task.create').length,0)
  })
}

test('guided Jira site selection and test link prefill a task without creating it',async t=>{
  const connector={id:'jira',kind:'jira',name:'Fixture Jira',readTools:[],taskArguments:{}}
  const configured={...connector,jiraSite:{id:'site',name:'Fixture',url:'https://fixture.atlassian.net'}}
  const sut=await makeSut(t,{state:{connectors:[connector]},commands:{
    'connector.connect':()=>({status:'connected',tools:[],jira:{supported:true,sites:[configured.jiraSite]}}),
    'connector.jira.configure':()=>configured,
    'connector.resolve':()=>({title:'Issue title',body:'Issue description'})
  }})
  await sut.navigate('connections');await sut.click('Verificar / autorizar');await sut.click('Usar este site')
  assert.deepEqual(sut.calls.find(call=>call.command==='connector.jira.configure').input,{id:'jira',siteId:'site'})
  sut.document.querySelector('[name=jiraUrl]').value='https://fixture.atlassian.net/browse/TEST-1'
  await sut.click('Consultar tarefa Jira');await sut.click('Criar atividade com esta tarefa')
  assert.equal(sut.document.querySelector('[name=goal]').value,'Issue description')
  assert.equal(sut.document.querySelector('[name=connector]').value,'jira')
  assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
})

test('PR preparation inherits the activity base rather than develop',async t=>{
  let sut
  sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,proposals:[],events:[],instructions:{source:'/fixture'},publications:[{id:'published',taskId:'task',status:'published'}]})}})
  sut.task.baseBranch='release/next';sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Revisar alterações');await sut.click('Preparar PR para publicação')
  assert.equal(sut.document.querySelector('[name=base]').value,'release/next')
})

test('local integration inspection requires an explicit per-service selection and exposes isolated fallback',async t=>{
  const result={digest:'reviewed-local',codex:{ready:true,account:'ChatGPT local',source:'Credential file'},github:{ready:true,account:'fixture-user',source:'Local gh'},jira:{candidates:[],source:'Plugin OAuth needs a separate connection'}}
  const sut=await makeSut(t,{commands:{'local.inspect':()=>result,'local.select':input=>{
    sut.state.localIntegrations={codex:{mode:input.mode,account:'ChatGPT local'},github:{mode:'isolated'}};return sut.state.localIntegrations
  }}})
  await sut.navigate('connections');await sut.click('Usar ambiente local')
  assert.equal(sut.calls.some(call=>call.command==='local.select'),false)
  assert.match(sut.document.querySelector('dialog').textContent,/Plugin OAuth/)
  await sut.click('Usar Codex local')
  assert.deepEqual(sut.calls.find(call=>call.command==='local.select').input,{service:'codex',mode:'local',digest:'reviewed-local'})
  assert.match(sut.document.querySelector('#view').textContent,/ambiente local selecionado/)
  await sut.click('Usar conexão própria · Codex')
  assert.equal(sut.calls.filter(call=>call.command==='local.select').at(-1).input.mode,'isolated')
  assert.equal(sut.calls.some(call=>call.command==='auth.start'||call.command==='task.start'),false)
})

test('unavailable local credentials are explained without offering a misleading use action',async t=>{
  const sut=await makeSut(t,{commands:{'local.inspect':()=>({digest:'inspection',codex:{ready:false,source:'Keyring requires separate connection'},github:{ready:false,source:'gh unavailable'},jira:{candidates:[],source:'Plugin only'}})}})
  await sut.navigate('connections');await sut.click('Usar ambiente local')
  const buttons=[...sut.document.querySelectorAll('dialog button')].map(node=>node.textContent)
  assert.equal(buttons.includes('Usar Codex local'),false);assert.equal(buttons.includes('Usar GitHub CLI local'),false)
  assert.match(sut.document.querySelector('dialog').textContent,/Keyring/)
})

test('connection choices show recommended accounts first and only reveal the selected controls without changing authentication',async t=>{
  const sut=await makeSut(t)
  await sut.navigate('connections')
  const cards=[...sut.document.querySelectorAll('.connection-option')]
  assert.deepEqual(cards.map(card=>card.querySelector('h2').textContent),['Conta do executor','Ambiente local'])
  assert.match(cards[0].textContent,/Recomendado/)
  assert.equal(sut.document.querySelector('#connection-own-controls').hidden,false)
  assert.equal(sut.document.querySelector('#connection-local-controls').hidden,true)
  const count=sut.calls.length
  const local=sut.document.querySelector('[name=connection-mode][value=local]');local.checked=true;local.onchange()
  assert.equal(sut.document.querySelector('#connection-own-controls').hidden,true)
  assert.equal(sut.document.querySelector('#connection-local-controls').hidden,false)
  assert.equal(sut.calls.length,count)
  await sut.navigate('connections')
  assert.equal(sut.document.querySelector('#connection-local-controls').hidden,false)
})

test('an existing local selection remains visible and choosing account setup does not silently disable it',async t=>{
  const sut=await makeSut(t,{state:{localIntegrations:{codex:{mode:'local',account:'Existing account'},github:{mode:'isolated'}}}})
  await sut.navigate('connections')
  assert.equal(sut.document.querySelector('#connection-local-controls').hidden,false)
  assert.match(sut.document.querySelector('.connection-status').textContent,/Existing account/)
  const own=sut.document.querySelector('[name=connection-mode][value=isolated]');own.checked=true;own.onchange()
  assert.equal(sut.document.querySelector('#connection-own-controls').hidden,false)
  assert.match(sut.document.querySelector('#connection-own-controls').textContent,/Usar conexão própria · Codex/)
  assert.equal(sut.calls.some(call=>call.command==='local.select'||call.command==='auth.start'),false)
})


test('analysis form submits an existing read-only worktree without creating an implementation', async t => {
  const sut = await makeSut(t)
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  const profile = sut.document.querySelector('[name="profile"]'); profile.value = 'feature-split-prs'; profile.onchange()
  sut.document.querySelector('[name="goal"]').value = 'Assess the large diff'
  sut.document.querySelector('[name="analysisWorktree"]').value = '/fixture/existing-feature'
  await sut.click('Criar atividade')
  const request = sut.calls.find(call => call.command === 'task.create').input
  assert.equal(request.profile, 'feature-split-prs')
  assert.equal(request.analysisWorktree, '/fixture/existing-feature')
  assert.equal(request.createWorkspace, false)
  assert.equal(request.executionSkill, null)
  assert.equal(sut.calls.some(call => call.command === 'task.start'), false)
})


test('analysis result explains dependencies without implying application', async t => {
  const sut = await makeSut(t)
  sut.task.profile = 'feature-decompose'; sut.task.status = 'completed'; sut.task.stage = 'done'
  sut.task.featureAnalysis = { decision: 'split', reason: 'Independent behavior', baseRole: 'Integration', slices: [{ title: 'Base', dependsOn: [], startRef: 'develop', prTarget: 'develop' }, { title: 'Child', dependsOn: ['base'], startRef: 'feature/base', prTarget: 'feature/base' }], integrationOrder: ['base','child'], waves: [['base'],['child']], openQuestions: [], risks: [] }
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks'); await sut.click('Abrir atividade')
  assert.match(sut.document.querySelector('dialog').textContent, /Divisão recomendada/)
  assert.match(sut.document.querySelector('dialog').textContent, /base → child/)
  assert.match(sut.document.querySelector('dialog').textContent, /Proposta de divisão/)
  assert.equal(sut.document.querySelectorAll('dialog tbody tr').length, 2)
})


test('new activity ranks project history by identity and keeps search and goal focus local', async t => {
  const sut=await makeSut(t,{commands:{'factory.templates':()=>[]}})
  const flow={id:'inspect',label:'Análise renovada',target:'read',steps:[{stage:'answer',label:'Investigation',mode:'read'}]}
  sut.state.projects[0].customActivities=[flow]
  sut.state.projects.push({...sut.state.projects[0],id:'other',name:'Second project'})
  const activity=(id,profile,projectId='project')=>({...sut.task,id,objectiveId:id,projectId,profile,status:'draft',customActivity:profile==='custom'?{id:'inspect',label:'Old name'}:undefined})
  sut.state.tasks=[activity('one','custom'),activity('two','custom'),activity('three','hotfix'),...['a','b','c'].map(id=>activity(id,'question','other'))]
  await sut.navigate('tasks');await sut.click('Nova atividade')
  const dialog=sut.document.querySelector('dialog')
  const choices=()=>[...dialog.querySelectorAll('[data-choice]')].map(node=>node.dataset.choice)
  assert.deepEqual(choices().slice(0,3),['custom:inspect','hotfix','feature'])
  const search=dialog.querySelector('[name=activitySearch]')
  assert.equal(sut.document.activeElement,search)
  search.value='no such flow';search.oninput()
  assert.deepEqual(choices(),[]);assert.match(dialog.querySelector('[role=status]').textContent,/Nenhum resultado/)
  search.value='analise renovada';search.oninput()
  assert.deepEqual(choices(),['custom:inspect'])
  await dialog.querySelector('[data-choice]').onclick()
  const goal=dialog.querySelector('[name=goal]')
  assert.equal(sut.document.activeElement,goal)
  assert.equal(dialog.querySelector('input,textarea,select'),goal)
  assert.equal(dialog.querySelector('[name=profile]').value,'custom:inspect')
  assert.equal(dialog.querySelector('[name=profile]').closest('details').open,false)
  assert.match(dialog.querySelector('.selected-flow').textContent,/Análise renovada/)
  assert.equal(sut.calls.some(call=>call.command!=='task.limits-preview' && call.command.startsWith('task.')),false)
  goal.value='Inspect the fixture';await sut.click('Criar atividade')
  const input=sut.calls.find(call=>call.command==='task.create').input
  assert.deepEqual([input.projectId,input.profile,input.customActivityId],['project','custom','inspect'])
  assert.equal(sut.calls.some(call=>call.command==='task.start'),false)
})

for(const locale of ['pt-BR','en']){
  const en=locale==='en'
  const discovery=en?'Discovery':'Descoberta'
  const planning=en?'Planning':'Planejamento'
  const open=en?'New activity':'Nova atividade'
  const shortcut=en?'New feature':'Nova funcionalidade'
  const skill={name:'repo-feature-brainstorm',label:'Fixture analysis',access:'read-only',executable:false}
  const templates=['feature','hotfix'].map((profile,index)=>({id:(index?'b':'a').repeat(64),value:{version:1,name:'Fixture '+profile,profile,stages:['plan','execute','quality','review']}}))
  const settle=()=>new Promise(resolve=>setImmediate(resolve))
  const preview=dialog=>[...dialog.querySelectorAll('.stage-flow .stage-card')].map(card=>card.dataset.stage)
  const implementation=['plan','execute','simplify','documentation-check','quality','review','understanding']
  for(const available of [false,true])test(`conditional discovery is ${available?'present':'absent'} in chooser, search and template form in ${locale}`,async t=>{
    let finishTemplates
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'project.skills':()=>available?[skill]:[{name:'repo-feature-brainstorm-extra',label:skill.name,executable:true}],
      'factory.templates':()=>new Promise(resolve=>{finishTemplates=resolve}),
    }})
    sut.state.projects[0].customActivities=[{id:'limited',label:'Fixture flow',target:'workspace',steps:[{stage:'plan',mode:'plan'},{stage:'skill:check',skillName:'check',label:'Planejamento',mode:'read'}]}]
    await sut.navigate('tasks');await sut.click(open);await settle()
    const dialog=sut.document.querySelector('dialog')
    const choice=key=>dialog.querySelector(`[data-choice="${key}"]`)
    const path=key=>choice(key).querySelector('span').textContent
    const base=path('feature').split(' → ')
    assert.equal(base[0],available?discovery:planning)
    assert.equal(base.filter(label=>label===discovery).length,available?1:0)
    assert.equal(base.length,implementation.length+Number(available))
    assert.equal(path('discovery'),discovery)
    assert.equal(path('custom:limited'),planning+' → Planejamento')
    assert.equal(path('review-fix').includes(discovery),false)
    finishTemplates(templates);await settle()
    const keys=['feature','hotfix',...templates.map(template=>'template:'+template.id)]
    for(const key of keys)assert.equal(path(key),base.join(' → '))
    const search=dialog.querySelector('[name=activitySearch]')
    search.value=discovery;search.oninput()
    for(const key of keys)assert.equal(Boolean(choice(key)),available)
    assert.ok(choice('discovery'));assert.equal(choice('custom:limited'),null)
    assert.equal(choice('review-fix'),null)
    search.value='';search.oninput()
    await choice('template:'+templates[1].id).onclick();await settle()
    assert.equal(dialog.querySelector('[name=profile]').value,'hotfix')
    assert.equal(dialog.querySelector('[name=profile]').disabled,true)
    assert.deepEqual(preview(dialog),available?['intake',...implementation]:implementation)
    assert.ok([...dialog.querySelectorAll('p')].some(node=>node.textContent.includes(base.join(' → '))))
    assert.deepEqual(sut.calls.filter(call=>call.command==='project.skills').map(call=>call.input),[{id:'project'}])
    assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
  })

  test(`custom activity cards and model previews preserve literal project skill labels in ${locale}`,async t=>{
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{'factory.templates':()=>[]}})
    const project=sut.state.projects[0]
    project.customActivities=[{id:'literal-labels',label:'Fixture flow',target:'read',steps:[
      {stage:'quality',label:'Qualidade',mode:'read'},
      {stage:'skill:fixture-check',skillName:'fixture-check',label:'Plano',mode:'read'},
      {stage:'skill:fixture-check',skillName:'fixture-check',label:'Planejamento',mode:'read'},
    ]}]
    project.modelPreviews={yellow:modelPreview(project,'yellow')}
    await sut.navigate('tasks');await sut.click(open);await settle()
    const dialog=sut.document.querySelector('dialog')
    const choice=dialog.querySelector('[data-choice="custom:literal-labels"]')
    const expected=[en?'Quality':'Qualidade','Plano','Planejamento']
    assert.equal(choice.querySelector('span').textContent,expected.join(' → '))
    await choice.onclick();await settle()
    assert.ok([...dialog.querySelectorAll('p')].some(node=>node.textContent.includes(expected.join(' → '))))
    assert.deepEqual([...dialog.querySelectorAll('.stage-flow .stage-card strong')].map(node=>node.textContent),expected)
    assert.deepEqual([...dialog.querySelectorAll('[data-model-preview] tr > td:first-child:not([colspan])')].map(cell=>cell.textContent),expected)
    assert.equal(sut.calls.some(call=>['task.create','task.start'].includes(call.command)),false)
  })

  test(`late discovery updates cached cards and the active search in ${locale}`,async t=>{
    let finish
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'project.skills':()=>new Promise(resolve=>{finish=resolve}),
      'factory.templates':()=>templates,
    }})
    await sut.navigate('tasks');await sut.click(open);await settle()
    const dialog=sut.document.querySelector('dialog')
    const choice=key=>dialog.querySelector(`[data-choice="${key}"]`)
    const feature=choice('feature'),template=choice('template:'+templates[0].id)
    assert.ok(feature.querySelector('span').textContent.startsWith(planning+' → '))
    assert.ok(template.querySelector('span').textContent.startsWith(planning+' → '))
    const search=dialog.querySelector('[name=activitySearch]')
    search.focus();search.value=discovery;search.oninput()
    assert.equal(choice('feature'),null);assert.equal(choice('template:'+templates[0].id),null)
    finish([skill]);await settle()
    assert.equal(sut.document.activeElement,search);assert.equal(search.value,discovery)
    assert.equal(choice('feature'),feature);assert.equal(choice('template:'+templates[0].id),template)
    for(const node of [feature,template,choice('hotfix'),choice('template:'+templates[1].id)]){
      assert.ok(node.querySelector('span').textContent.startsWith(discovery+' → '+planning+' → '))
    }
    await feature.onclick()
    assert.deepEqual(preview(dialog),['intake',...implementation])
  })

  test(`pending discovery keeps drafts editable and ignores obsolete chooser responses in ${locale}`,async t=>{
    const pending=[]
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'project.skills':()=>new Promise(resolve=>pending.push(resolve)),
      'factory.templates':()=>[],
    }})
    await sut.navigate('tasks');await sut.click(open)
    const dialog=sut.document.querySelector('dialog')
    await dialog.querySelector('[data-choice=feature]').onclick()
    const goal=dialog.querySelector('[name=goal]');goal.value='Keep the draft'
    const profile=dialog.querySelector('[name=profile]')
    profile.value='hotfix';profile.onchange()
    assert.equal(pending.length,2);assert.deepEqual(preview(dialog),implementation)
    pending[0]([skill]);await settle()
    assert.deepEqual(preview(dialog),implementation)
    pending[1]([skill]);await settle()
    assert.deepEqual(preview(dialog),['intake',...implementation])
    assert.equal(dialog.querySelector('[name=goal]'),goal);assert.equal(goal.value,'Keep the draft')
    profile.value='question';profile.onchange();assert.deepEqual(preview(dialog),['answer'])
    profile.value='feature';profile.onchange();assert.deepEqual(preview(dialog),['intake',...implementation])
    assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
  })

  test(`direct shortcuts defer discovery until an eligible profile is selected in ${locale}`,async t=>{
    let finish
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'project.skills':()=>new Promise(resolve=>{finish=resolve}),
    }})
    await sut.navigate('tasks');await sut.click(en?'Ask the project':'Perguntar ao projeto')
    const dialog=sut.document.querySelector('dialog')
    const profile=dialog.querySelector('[name=profile]')
    const goal=dialog.querySelector('[name=goal]');goal.value='Keep this draft'
    const catalogCalls=()=>sut.calls.filter(call=>call.command==='project.skills')
    assert.equal(profile.value,'question')
    assert.deepEqual(preview(dialog),['answer'])
    assert.equal(catalogCalls().length,0)
    profile.value='feature';profile.onchange()
    assert.deepEqual(catalogCalls().map(call=>call.input.id),['project'])
    assert.deepEqual(preview(dialog),implementation)
    profile.value='hotfix';profile.onchange()
    assert.equal(catalogCalls().length,1)
    finish([skill]);await settle()
    assert.deepEqual(preview(dialog),['intake',...implementation])
    profile.value='question';profile.onchange()
    assert.deepEqual(preview(dialog),['answer'])
    profile.value='feature';profile.onchange()
    assert.deepEqual(preview(dialog),['intake',...implementation])
    assert.equal(catalogCalls().length,1)
    assert.equal(dialog.querySelector('[name=goal]'),goal);assert.equal(goal.value,'Keep this draft')
    assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
  })

  test(`direct shortcuts stay usable through delayed and rejected skill catalogs in ${locale}`,async t=>{
    let finish,failed=false
    const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
      'project.skills':()=>{if(failed)throw new Error('Catalog unavailable');return new Promise(resolve=>{finish=resolve})},
      'factory.templates':()=>templates,
    }})
    await sut.navigate('tasks');await sut.click(shortcut)
    const dialog=sut.document.querySelector('dialog')
    const goal=dialog.querySelector('[name=goal]');goal.value='Direct draft'
    const profile=dialog.querySelector('[name=profile]')
    profile.value='question';profile.onchange()
    finish([skill]);await settle()
    assert.deepEqual(preview(dialog),['answer'])
    profile.value='hotfix';profile.onchange()
    assert.deepEqual(preview(dialog),['intake',...implementation]);assert.equal(goal.value,'Direct draft')
    dialog.close();failed=true
    await sut.click(open);await settle()
    assert.ok(dialog.querySelector('[data-choice=hotfix] span').textContent.startsWith(planning+' → '))
    await dialog.querySelector('[data-choice=hotfix]').onclick();await settle()
    assert.deepEqual(preview(dialog),implementation)
    dialog.close();await sut.click(shortcut);await settle()
    assert.deepEqual(preview(dialog),implementation)
    assert.equal(sut.document.activeElement,dialog.querySelector('[name=goal]'))
    assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
  })
}

test('a previous project catalog cannot change a new activity form',async t=>{
  let finish
  const sut=await makeSut(t,{state:{projects:[{id:'project',name:'First project'},{id:'other',name:'Other project'}]},commands:{
    'project.skills':({id})=>id==='project'?new Promise(resolve=>{finish=resolve}):[],
  }})
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const dialog=sut.document.querySelector('dialog');dialog.close()
  const picker=sut.document.querySelector('#project');picker.value='other';picker.onchange()
  await sut.click('Nova funcionalidade')
  const goal=dialog.querySelector('[name=goal]');goal.value='Other project draft'
  finish([{name:'repo-feature-brainstorm',executable:false}]);await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(sut.calls.filter(call=>call.command==='project.skills').map(call=>call.input.id),['project','other'])
  assert.equal(dialog.querySelector('.stage-card').dataset.stage,'plan')
  assert.equal(dialog.querySelector('[name=goal]'),goal);assert.equal(goal.value,'Other project draft')
})

for(const locale of ['pt-BR','en'])test(`activity chooser shows and searches effective stage sequences in ${locale}`,async t=>{
  const en=locale==='en'
  const template={id:'d'.repeat(64),value:{version:1,name:'Fixture workflow',profile:'workspace',stages:['plan','execute','review']}}
  const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{'factory.templates':()=>[template]}})
  sut.state.projects[0].customActivities=[{id:'limited',label:'Fixture custom flow',target:'workspace',steps:[{stage:'plan',mode:'plan'},{stage:'execute',mode:'write'}]}]
  await sut.navigate('tasks');await sut.click(en?'New activity':'Nova atividade')
  await new Promise(resolve=>setImmediate(resolve))
  const dialog=sut.document.querySelector('dialog')
  const choice=key=>dialog.querySelector(`[data-choice="${key}"]`)
  const path=key=>choice(key).querySelector('span').textContent
  const [plan,execute,simplify,impact,quality,review,understanding]=en
    ?['Planning','Implementation','Simplification','Documentation impact','Quality','Code Review','Delivery explanation']
    :['Planejamento','Implementação','Simplificação','Impacto documental','Qualidade','Code review','Entendimento da entrega']
  const implementation=[plan,execute,simplify,impact,quality,review,understanding]
  assert.equal(path('feature'),implementation.join(' → '))
  assert.equal(path('review-fix'),[review,...implementation].join(' → '))
  assert.equal(path('template:'+template.id),[plan,execute,simplify,impact,review,understanding].join(' → '))
  assert.equal(path('custom:limited'),[plan,execute].join(' → '))
  const search=dialog.querySelector('[name=activitySearch]')
  for(const term of [simplify,impact,understanding]){
    search.value=term;search.oninput()
    assert.ok(choice('feature'));assert.ok(choice('review-fix'));assert.ok(choice('template:'+template.id))
    assert.equal(choice('custom:limited'),null);assert.equal(choice('question'),null)
  }
  search.value=quality;search.oninput()
  assert.ok(choice('feature'));assert.equal(choice('template:'+template.id),null)
  assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
})

test('English chooser keeps stable defaults and remains usable without templates', async t => {
  const sut=await makeSut(t,{state:{settings:{locale:'en',concurrency:2}},commands:{'factory.templates':()=>{throw new Error('Unavailable')}}})
  await sut.navigate('projects');await sut.click('New activity')
  await new Promise(resolve=>setImmediate(resolve))
  const dialog=sut.document.querySelector('dialog')
  assert.match(dialog.querySelector('[role=status]').textContent,/Templates unavailable/)
  assert.deepEqual([...dialog.querySelectorAll('[data-choice]')].slice(0,3).map(node=>node.dataset.choice),['feature','hotfix','code-review'])
  const search=dialog.querySelector('[name=activitySearch]')
  search.value='hotfix';search.oninput()
  assert.equal(dialog.querySelector('[data-choice]').dataset.choice,'hotfix')
  assert.match(dialog.textContent,/Create new flow/)
  await dialog.querySelector('[data-choice]').onclick()
  assert.equal(sut.document.activeElement.name,'goal')
  assert.equal(dialog.querySelector('[name=profile]').value,'hotfix')
  assert.equal(sut.calls.some(call=>call.command==='task.search-goals'),false)
})

test('template ranking uses complete compatible revisions once and keeps the selected revision fixed', async t => {
  const revision=(letter,name,profile='question')=>({id:letter.repeat(64),value:{name,profile,stages:profile==='question'?['answer']:['plan','execute'],version:1}})
  const first=revision('a','First'),second=revision('b','Second'),unused=revision('c','Unused','workspace')
  const sut=await makeSut(t,{commands:{
    'factory.templates':()=>[first,second,unused],
    'task.search-goals':input=>({ids:input.query.endsWith(second.id)?['one','two','both','foreign','wrong']:['both']}),
  }})
  const activity=(id,profile='question',projectId='project')=>({...sut.task,id,objectiveId:id,profile,projectId,status:'draft'})
  sut.state.tasks=[activity('one'),activity('two'),activity('both'),activity('foreign','question','other'),activity('wrong','hotfix')]
  await sut.navigate('tasks');await sut.click('Nova atividade');await new Promise(resolve=>setImmediate(resolve))
  const dialog=sut.document.querySelector('dialog')
  const choices=[...dialog.querySelectorAll('[data-choice]')]
  assert.deepEqual(choices.slice(0,3).map(node=>node.dataset.choice),['template:'+second.id,'hotfix','question'])
  assert.deepEqual(sut.calls.filter(call=>call.command==='task.search-goals').map(call=>call.input),[first,second].map(item=>({projectId:'project',query:'Factory template revision: '+item.id})))
  await choices[0].onclick()
  assert.equal(dialog.querySelector('[name=profile]').disabled,true)
  assert.equal(dialog.querySelector('[name=profile]').value,'question')
  assert.match(dialog.querySelector('.selected-flow').textContent,/Second/)
  dialog.querySelector('[name=goal]').value='Check this fixture';await sut.click('Criar atividade')
  const input=sut.calls.find(call=>call.command==='task.create').input
  assert.equal(input.factoryTemplateId,second.id);assert.equal(input.profile,'question')
  assert.equal(sut.calls.some(call=>call.command==='task.start'),false)
})

test('partial template history failures restore only the affected profile ranking and keep templates selectable',async t=>{
  const first={id:'a'.repeat(64),value:{name:'First question',profile:'question',stages:['answer'],version:1}}
  const second={id:'b'.repeat(64),value:{...first.value,name:'Second question'}}
  const feature={id:'c'.repeat(64),value:{name:'Feature workflow',profile:'feature',stages:['plan','execute','quality','review'],version:1}}
  const sut=await makeSut(t,{commands:{
    'factory.templates':()=>[first,second,feature],
    'task.search-goals':input=>{
      if(input.query.endsWith(second.id))throw new Error('History unavailable')
      return {ids:input.query.endsWith(first.id)?['q1','q2','q3']:['f1','f2']}
    },
  }})
  const activity=(id,profile)=>({...sut.task,id,objectiveId:id,profile,status:'draft'})
  sut.state.tasks=[activity('q1','question'),activity('q2','question'),activity('q3','question'),activity('f1','feature'),activity('f2','feature')]
  await sut.navigate('tasks');await sut.click('Nova atividade');await new Promise(resolve=>setImmediate(resolve))
  const dialog=sut.document.querySelector('dialog')
  const choices=[...dialog.querySelectorAll('[data-choice]')]
  assert.deepEqual(choices.slice(0,3).map(node=>node.dataset.choice),['question','template:'+feature.id,'feature'])
  assert.match(dialog.querySelector('[role=status]').textContent,/Histórico de alguns modelos indisponível/)
  const option=choices.find(node=>node.dataset.choice==='template:'+first.id)
  assert.equal(option.disabled,false)
  await option.onclick()
  assert.equal(dialog.querySelector('[name=profile]').value,'question')
  assert.equal(dialog.querySelector('[name=profile]').disabled,true)
  assert.match(dialog.querySelector('.selected-flow').textContent,/First question/)
  assert.equal(sut.document.activeElement.name,'goal')
  assert.equal(sut.calls.some(call=>['task.create','task.start'].includes(call.command)),false)
})

test('a delayed template response cannot replace a selected activity or its draft',async t=>{
  let finish
  const sut=await makeSut(t,{commands:{'factory.templates':()=>new Promise(resolve=>{finish=resolve})}})
  await sut.navigate('tasks');await sut.click('Nova atividade')
  const dialog=sut.document.querySelector('dialog')
  assert.match(dialog.querySelector('[role=status]').textContent,/Carregando modelos/)
  await dialog.querySelector('[data-choice=question]').onclick()
  const goal=dialog.querySelector('[name=goal]');goal.value='Keep the draft'
  finish([{id:'a'.repeat(64),value:{name:'Late',profile:'question',stages:['answer']}}])
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(dialog.querySelector('[name=goal]'),goal);assert.equal(goal.value,'Keep the draft')
  assert.equal(dialog.querySelector('.activity-picker'),null)
  assert.equal(sut.calls.some(call=>call.command==='task.search-goals'),false)
})

test('English flow positions, saved cards and search translate built-in stages and preserve project skill labels',async t=>{
  const builtInStages=[{id:'plan',label:'Planejamento',mode:'plan'},{id:'quality',label:'Qualidade',mode:'read'}]
  const skill={name:'fixture-check',label:'Planejamento',source:'project',path:'skills/fixture-check/SKILL.md',access:'read-only'}
  const sut=await makeSut(t,{state:{settings:{locale:'en',concurrency:2}},commands:{
    'factory.templates':()=>[],
    'project.custom-activities':input=>{
      const project=sut.state.projects[0]
      if(input.action==='list')return {projectId:project.id,skills:[skill],stageBindings:{},builtInStages,customActivities:project.customActivities}
      assert.equal(input.action,'upsert')
      const activity={...input.activity,id:'mixed-flow'}
      project.customActivities.push(activity)
      return {activity,customActivities:project.customActivities}
    },
  }})
  sut.state.projects[0].customActivities=[{id:'skill-only',label:'Skill only',target:'read',steps:[{stage:'skill:'+skill.name,label:skill.label,skillName:skill.name,skillPath:skill.path,mode:'read'}]}]
  await sut.navigate('tasks');await sut.click('New activity');await sut.click('Create new flow')
  const dialog=sut.document.querySelector('dialog')
  const positions=()=>[...dialog.querySelectorAll('[name=flowPosition] option')].map(option=>option.textContent)
  await sut.click('+ Built-in stage')
  assert.deepEqual(positions(),['Before 1 · Planning','At the end'])
  await sut.click('+ Project skill')
  dialog.querySelector('[name=flowPosition]').value='1'
  dialog.querySelector('[name=flowStage]').value='quality'
  await sut.click('+ Built-in stage')
  assert.deepEqual(positions(),['Before 1 · Planning','Before 2 · Quality','Before 3 · Planejamento','At the end'])
  await dialog.querySelector('[data-stage=quality] button[aria-label^="Move up"]').onclick()
  assert.deepEqual(positions(),['Before 1 · Quality','Before 2 · Planning','Before 3 · Planejamento','At the end'])
  assert.deepEqual([...dialog.querySelectorAll('.flow-node strong')].map(node=>node.textContent),['1. Quality','2. Planning','3. Planejamento'])
  assert.equal(sut.calls.some(call=>call.input.action==='upsert'),false)
  dialog.querySelector('[name=customActivityName]').value='Mixed flow'
  await sut.click('Save custom activity')
  const choice=id=>dialog.querySelector(`[data-choice="custom:${id}"]`)
  assert.equal(choice('mixed-flow').querySelector('span').textContent,'Quality → Planning → Planejamento')
  assert.equal(choice('skill-only').querySelector('span').textContent,'Planejamento')
  const search=dialog.querySelector('[name=activitySearch]')
  search.value='Planejamento';search.oninput()
  assert.ok(choice('skill-only'));assert.ok(choice('mixed-flow'))
  search.value='Planning';search.oninput()
  assert.equal(choice('skill-only'),null);assert.ok(choice('mixed-flow'))
  assert.equal(sut.calls.some(call=>['task.start','task.create'].includes(call.command)),false)
})

test('flow editor inserts, reorders, validates, retries and reopens a saved flow without starting it',async t=>{
  const skill={name:'fixture-check',label:'Fixture check',source:'project',path:'skills/fixture-check/SKILL.md',access:'workspace-write'}
  const builtInStages=[{id:'plan',label:'Planning',mode:'plan'},{id:'review',label:'Review',mode:'read'}]
  let fail=true
  const sut=await makeSut(t,{commands:{
    'factory.templates':()=>[],
    'project.custom-activities':input=>{
      const project=sut.state.projects[0]
      if(input.action==='list')return {projectId:project.id,skills:[skill],stageBindings:{},builtInStages,customActivities:project.customActivities||[]}
      assert.equal(input.action,'upsert')
      if(fail){fail=false;throw new Error('Fixture save rejected')}
      const activity={...input.activity,id:input.activity.id||'fixture-flow'}
      project.customActivities=[activity];return {activity,customActivities:[activity]}
    },
  }})
  await sut.navigate('tasks');await sut.click('Nova atividade');await sut.click('Criar novo fluxo')
  const dialog=sut.document.querySelector('dialog')
  const field=name=>dialog.querySelector(`[name=${name}]`)
  const stages=()=>[...dialog.querySelectorAll('.flow-node')].map(node=>node.dataset.stage)
  assert.equal(sut.document.activeElement,field('customActivityName'))
  field('customActivityName').value='Fixture flow';field('customActivityDescription').value='Generic fixture'
  await sut.click('+ Skill do projeto')
  assert.match(dialog.textContent,/aprovação humana/)
  await sut.click('Salvar atividade customizada')
  assert.equal(sut.calls.some(call=>call.input.action==='upsert'),false)
  await sut.click('Inserir Planejamento antes')
  assert.deepEqual(stages(),['plan','skill:fixture-check'])
  const skillNode=dialog.querySelectorAll('.flow-node')[1]
  const provider=skillNode.querySelector('select');provider.value='claude';provider.onchange()
  const model=skillNode.querySelector('[name=stepModel]');model.value='fixture-model';model.oninput()
  const effort=skillNode.querySelectorAll('select')[1];effort.value='high';effort.onchange()
  field('flowPosition').value='1';field('flowStage').value='review';await sut.click('+ Etapa padrão')
  assert.deepEqual(stages(),['plan','review','skill:fixture-check'])
  assert.equal(sut.document.activeElement.dataset.stage,'review')
  await dialog.querySelector('[data-stage=review] button[aria-label^="Mover para baixo"]').onclick()
  assert.deepEqual(stages(),['plan','skill:fixture-check','review'])
  assert.equal(sut.document.activeElement.dataset.stage,'review')
  await sut.click('Salvar atividade customizada')
  assert.ok(dialog.querySelector('[role=alert]'));assert.equal(field('customActivityName').value,'Fixture flow')
  await sut.click('Salvar atividade customizada')
  assert.equal(sut.calls.some(call=>['task.start','task.create'].includes(call.command)),false)
  const saved=dialog.querySelector('[data-choice="custom:fixture-flow"]')
  assert.equal(sut.document.activeElement,saved)
  await sut.click('Editar · Fixture flow')
  assert.equal(field('customActivityDescription').value,'Generic fixture')
  assert.equal(dialog.querySelectorAll('.flow-node')[1].querySelector('[name=stepModel]').value,'fixture-model')
  await dialog.querySelector('[data-stage=review] button[aria-label^="Remover"]').onclick()
  field('customActivityName').value='Renamed flow';await sut.click('Salvar atividade customizada')
  const updated=sut.calls.filter(call=>call.input.action==='upsert').at(-1).input.activity
  assert.deepEqual([updated.id,updated.label,updated.target],['fixture-flow','Renamed flow','workspace'])
  assert.deepEqual(updated.steps[1],{stage:'skill:fixture-check',label:'Fixture check',mode:'write',skillName:skill.name,skillPath:skill.path,provider:'claude',model:'fixture-model',reasoning:'high'})
  assert.deepEqual(updated.steps.map(step=>step.stage),['plan','skill:fixture-check'])
  await dialog.querySelector('[data-choice="custom:fixture-flow"]').onclick()
  assert.equal(field('profile').value,'custom:fixture-flow');assert.equal(sut.document.activeElement,field('goal'))
  assert.equal(sut.calls.some(call=>['task.start','task.create'].includes(call.command)),false)
})

test('activity choice opens the selected profile without creating or starting work', async t => {
  const sut = await makeSut(t)
  await sut.navigate('tasks')
  assert.equal(sut.document.querySelector('#view textarea'),null)
  const options=[...sut.document.querySelectorAll('.activity-option')]
  assert.equal(options.length,profiles.length)
  assert.equal(sut.document.querySelector('.activity-chooser details').open,false)
  assert.deepEqual(options.slice(0,6).map(node=>node.dataset.profile),['feature','hotfix','code-review','fix-code-review','review-fix','simplify'])
  assert.equal(new Set(options.map(node=>node.dataset.profile)).size,profiles.length)
  for(const option of options){
    await option.onclick()
    assert.equal(sut.document.querySelector('[name=profile]').value,option.dataset.profile)
    sut.document.querySelector('#dialog').close()
  }
  assert.equal(sut.calls.some(call=>call.command!=='task.limits-preview' && call.command.startsWith('task.')),false)
  await sut.click('Perguntar ao projeto')
  sut.document.querySelector('[name=goal]').value='Explain why saving fails'
  assert.match(sut.document.querySelector('.task-context').textContent,/somente de leitura/)
  await sut.click('Criar atividade')
  const input=sut.calls.find(call=>call.command==='task.create').input
  assert.equal(input.profile,'question');assert.equal(input.createWorkspace,false)
  assert.equal(sut.calls.some(call=>call.command==='task.start'),false)
})

test('project shortcut binds the activity to the clicked project rather than the previous selection', async t => {
  const sut = await makeSut(t)
  sut.state.projects.push({ ...sut.state.projects[0], id: 'second', name: 'Second project', baseBranch: 'release' })
  await sut.navigate('projects')
  const buttons = [...sut.document.querySelectorAll('#view button')].filter(node => node.textContent === 'Iniciar atividade')
  await buttons[1].onclick()
  assert.match(sut.document.querySelector('#dialog-content h2').textContent, /Second project/)
  assert.equal(sut.document.querySelector('[name=goal]'), null)
  await sut.document.querySelector('#dialog [data-choice=feature]').onclick()
  assert.equal(sut.document.querySelector('[name=remoteBase]').value, 'release')
  sut.document.querySelector('[name=goal]').value = 'Implement this change'
  await sut.click('Buscar base e conferir SHAs');await sut.click('Criar atividade')
  const input = sut.calls.find(call => call.command === 'task.create').input
  assert.equal(input.projectId, 'second'); assert.equal(input.baseOrigin, 'remote')
  assert.equal(sut.calls.find(call => call.command === 'git.prepare').input.baseBranch, 'release')
})

test('prepared planning task highlights the explicit next step without granting approval', async t => {
  const sut = await makeSut(t, { commands: { 'task.start': () => { sut.task.status = 'queued'; return sut.task } } })
  sut.task.status = 'draft'; sut.task.stage = 'plan'; sut.state.tasks = [sut.task]
  await sut.navigate('tasks'); await sut.click('Abrir atividade')
  assert.match(sut.document.querySelector('[data-next-action]').textContent, /Tudo pronto para começar/)
  assert.equal(sut.calls.some(call => call.command === 'task.start'), false)
  await sut.click('Iniciar planejamento')
  assert.equal(sut.calls.filter(call => call.command === 'task.start').length, 1)
  assert.equal(sut.calls.some(call => call.command.includes('approve') || call.command === 'proposal.decide'), false)
})


test('activity polling refreshes idle cards but preserves keyboard focus',async t=>{
  const sut=await makeSut(t);sut.task.status='running';sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  const before=sut.calls.filter(call=>call.command==='overview').length
  await sut.timers[0]()
  assert.equal(sut.calls.filter(call=>call.command==='overview').length,before+1)
  const option=sut.document.querySelector('.activity-option');option.focus();await sut.timers[0]()
  assert.equal(sut.document.activeElement,option)
  assert.equal(sut.calls.filter(call=>call.command==='overview').length,before+2)
  option.blur();await sut.timers[0]()
  assert.equal(sut.calls.filter(call=>call.command==='overview').length,before+3)
})

test('activity polling discovers external tasks from an empty list and updates their stage cards',async t=>{
  const sut=await makeSut(t)
  await sut.navigate('tasks')
  assert.match(sut.document.querySelector('#activity-list').textContent,/Nenhuma atividade/)
  sut.task.status='running';sut.task.stage='execute';sut.state.tasks=[sut.task]
  await sut.timers[0]()
  const list=sut.document.querySelector('#activity-list')
  assert.equal(list.querySelector('.stage-flow'),null)
  assert.match(list.querySelector('.activity-next').textContent,/Implementação.*Trabalho em andamento/)
  const open=list.querySelector('button');open.focus()
  sut.task.status='awaiting_changes_approval';await sut.timers[0]()
  assert.match(list.querySelector('.activity-next').textContent,/Diff pronto para aprovação · 1 arquivo/)
  assert.equal(sut.document.activeElement.textContent,'Revisar alterações')
  sut.task.status='completed';sut.task.stage='done';await sut.timers[0]()
  assert.equal(list.querySelector('[aria-current=step]'),null)
  assert.match(list.querySelector('.activity-next').textContent,/Atividade concluída/)
})

test('prepared remote branches offer an update action and reset after editing the selection',async t=>{
  const sut=await makeSut(t,{commands:{'git.prepare':()=>({id:'snapshot',digest:'pinned',baseSha:'base',headSha:'head'})}})
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const mode=sut.document.querySelector('[name=baseMode]');mode.value='remote';mode.onchange()
  await sut.click('Buscar base e conferir SHAs')
  assert.ok([...sut.document.querySelectorAll('button')].some(node=>node.textContent==='Atualizar branches e SHAs'))
  const head=sut.document.querySelector('[name=remoteHead]');head.value='other';head.oninput()
  assert.ok([...sut.document.querySelectorAll('button')].some(node=>node.textContent==='Buscar base e conferir SHAs'))
})

test('activity filters separate archived incomplete runs and group continuations without changing technical status',async t=>{
  const sut=await makeSut(t)
  const old={...sut.task,id:'old',objectiveId:'old',title:'Feature review',status:'awaiting_answers',organization:{state:'archived'}}
  const latest={...sut.task,id:'latest',objectiveId:'old',parentTaskId:'old',title:'Complete review',status:'completed',stage:'done'}
  sut.state.tasks=[old,latest];await sut.navigate('tasks')
  assert.equal(sut.document.querySelectorAll('[data-activity-id]').length,1)
  assert.match(sut.document.querySelector('[data-activity-group]>h3').textContent,/Feature review/)
  await sut.click('Arquivadas (1)')
  assert.match(sut.document.querySelector('#activity-list').textContent,/Responder perguntas/)
  assert.equal(sut.document.querySelector('[data-activity-id]').dataset.activityId,'old')
  await sut.click('Concluídas / encerradas (1)')
  assert.equal(sut.document.querySelector('[data-activity-id]').dataset.activityId,'latest')
})

test('default activity list puts running and waiting work above newer history without hiding it',async t=>{
  const sut=await makeSut(t)
  const task=(id,status,day,organization)=>({...sut.task,id,objectiveId:id,title:id,status,
    updatedAt:'2026-12-'+day+'T08:00:00Z',organization})
  sut.state.tasks=[
    task('finished','completed','09'),task('failed','failed','08'),
    task('older-approval','awaiting_plan_approval','02'),
    task('review','ready_for_manual_review','04'),
    task('active','running','01'),task('queue','queued','03'),
    task('closed-wait','awaiting_answers','10',{state:'closed'}),
    task('archived-wait','awaiting_answers','11',{state:'archived'}),
  ]
  await sut.navigate('tasks')
  const activityIds=()=>[...sut.document.querySelectorAll('#activity-list [data-activity-id]')].map(node=>node.dataset.activityId)
  assert.equal(sut.document.querySelector('[data-filter=all]').getAttribute('aria-pressed'),'true')
  assert.deepEqual(activityIds(),['active','review','queue','older-approval','failed','closed-wait','finished'])
  await sut.click('Concluídas / encerradas (2)')
  assert.deepEqual(activityIds(),['closed-wait','finished'])
  await sut.click('Todas (7)')
  assert.equal(activityIds()[0],'active')
})

test('review findings show the structured fields and a selectable PR comment without publishing',async t=>{
  const sut=await makeSut(t)
  sut.task.results=[{stage:'quality',result:{summary:'Review',findings:[{title:'Mismatch',severity:'required',location:'route.ts:12',reason:'Wrong contract',reproduction:'Static inspection only',recommendation:'Align docs',prComment:'Please align the documented contract.',evidence:['route.ts:12']}]}}];sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Revisar alterações')
  const body=sut.document.querySelector('#dialog-content')
  for(const label of ['Local','Motivo','Como reproduzir','Como resolver','Comentário no PR'])assert.ok(body.textContent.includes(label))
  const comment=body.querySelector('[name=prComment]');assert.equal(comment.readOnly,true);assert.equal(comment.value,'Please align the documented contract.')
  await sut.click('Copiar comentário do PR')
  assert.equal(sut.calls.some(call=>call.command.includes('publish')),false)
})

test('review handoff displays author questions and prepares a fresh linked review without reusing the old workspace',async t=>{
  const report={complete:true,verdict:'Ajustes necessários',questions:['Is the header required?'],markdown:'# Review\nQuestion for author'}
  const sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,reviewReport:report,proposals:[],events:[],instructions:{source:'/fixture',changed:false}})}})
  Object.assign(sut.task,{profile:'code-review',target:'read',status:'completed',stage:'done',stages:['quality','review'],workspaceId:'old',reviewProvenance:{pullUrl:'https://github.com/org/repo/pull/1'}});sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade')
  assert.match(sut.document.querySelector('[data-review-report]').textContent,/Parecer consolidado/)
  assert.match(sut.document.querySelector('[data-review-report]').textContent,/Is the header required/)
  assert.equal(sut.document.querySelector('[name=reviewReport]').readOnly,true)
  await sut.click('Revisar após ajustes')
  assert.equal(sut.document.querySelector('[name=url]').value,'https://github.com/org/repo/pull/1')
  assert.equal(sut.calls.some(item=>['task.create','task.start'].includes(item.command)),false)
})

test('review response form submits a digest-bound annotation without approving or starting work',async t=>{
  const report={complete:true,digest:'shown-report',verdict:'Esclarecimentos pendentes',questions:['Which handshake?'],findings:[],markdown:'Review',responses:[]}
  const sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,reviewReport:report,proposals:[],events:[],instructions:{source:'/fixture',changed:false}}),'task.review-response':input=>input}})
  sut.state.tasks=[sut.task];await sut.navigate('tasks');await sut.click('Revisar alterações');await sut.click('Registrar resposta do autor')
  await sut.click('Registrar resposta');assert.equal(sut.calls.some(item=>item.command==='task.review-response'),false)
  sut.document.querySelector('[name=reviewResponse]').value='Use the existing protocol';sut.document.querySelector('[name=responseSource]').value='PR author comment'
  await sut.click('Registrar resposta')
  const input=sut.calls.find(item=>item.command==='task.review-response').input;assert.equal(input.digest,'shown-report');assert.equal(input.subject,'Which handshake?')
  assert.equal(sut.calls.some(item=>item.command.includes('approve')||item.command==='task.start'),false)
})

test('multi-link import preserves the selected activity and prepares PR context without starting work', async t => {
  const sut=await makeSut(t,{commands:{'git.prepare-imported-pr':()=>({id:'pr-snapshot',digest:'pr-digest',baseBranch:'develop',headBranch:'feature',baseSha:'base',headSha:'head'}),'source.import':input=>({id:'import',items:[{provider:'github',kind:'pull',url:input.links[0],title:'Review title',body:'PR requirements',pull:{base:{ref:'develop'},head:{ref:'feature'}}},{provider:'jira',url:input.links[1],title:'Issue title',body:'Acceptance criteria for the hotfix',card:{key:'TEST-1',title:'Issue title',url:input.links[1]}}],errors:[]})}})
  await sut.navigate('tasks')
  assert.equal(sut.document.querySelector('#view button').textContent,'Nova atividade')
  await sut.click('Nova funcionalidade')
  sut.document.querySelector('[name=url]').value='https://github.com/org/repo/pull/1\nhttps://team.atlassian.net/browse/TEST-1'
  await sut.click('Importar informações dos links')
  assert.equal(sut.calls.find(call=>call.command==='source.import').input.links.length,2)
  assert.equal(sut.document.querySelector('[name=profile]').value,'feature')
  assert.match(sut.document.querySelector('#dialog-content').textContent,/Acceptance criteria/)
  assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
  await sut.click('Criar atividade')
  assert.equal(sut.calls.find(call=>call.command==='task.create').input.sourceImportId,'import')
  assert.equal(sut.calls.find(call=>call.command==='task.create').input.gitSnapshotId,'pr-snapshot')
  assert.equal(sut.calls.find(call=>call.command==='task.create').input.gitSnapshotDigest,'pr-digest')
  assert.equal(sut.calls.find(call=>call.command==='task.create').input.workspaceBranch,'feature/TEST-1')
  assert.equal(sut.calls.some(call=>call.command==='task.base-preview'),false)
  assert.equal(sut.calls.some(call=>call.command==='task.start'),false)
})

test('the hotfix profile confirms an imported pull without a card before creating the activity', async t => {
  const url = 'https://github.com/org/repo/pull/8'
  const pull = { provider: 'github', kind: 'pull', url, pull: { base: { ref: 'develop' }, head: { ref: 'fork-fix' } } }
  const snapshot = { id: 'pull-8', digest: 'snapshot-8', baseBranch: 'develop', headBranch: 'fork-fix',
    baseSha: 'a'.repeat(40), headSha: 'd'.repeat(40) }
  const sut = await makeSut(t, { commands: {
    'source.import': () => ({ id: 'import', items: [pull], errors: [] }),
    'git.prepare-imported-pr': () => snapshot,
    'task.base-preview': input => ({ origin: 'remote', remoteName: 'origin', profile: input.profile,
      snapshotId: input.gitSnapshotId, snapshotDigest: input.gitSnapshotDigest, baseRef: input.baseBranch,
      headRef: input.headBranch, baseSha: snapshot.baseSha, headSha: snapshot.headSha, expectedBranch: 'release',
      conflicts: ['comparison_base', 'starting_ref'], digest: 'hotfix-choice' }),
  } })
  Object.assign(sut.state.projects[0], { baseBranch: 'develop', hotfixBaseBranch: 'release' })
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  const dialog = sut.document.querySelector('dialog')
  const selectedProfile = dialog.querySelector('[name=profile]')
  selectedProfile.value = 'hotfix'; await selectedProfile.onchange()
  dialog.querySelector('[name=url]').value = url
  await sut.click('Importar informações dos links')
  const preview = sut.calls.find(call => call.command === 'task.base-preview').input
  assert.deepEqual([preview.profile, preview.gitSnapshotId, preview.gitSnapshotDigest], ['hotfix', snapshot.id, snapshot.digest])
  assert.match(dialog.textContent, /Base esperada · release/)
  assert.match(dialog.textContent, /Snapshot Git · pull-8 · snapshot-8/)
  const digest = displayedBaseDigest(dialog)
  assert.equal(digest, 'hotfix-choice')
  await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call => call.command === 'task.create'), false)
  dialog.querySelector('[name=baseOverrideNote]').value = 'Keep the imported pull head'
  await sut.click('Criar atividade')
  const request = sut.calls.find(call => call.command === 'task.create').input
  assert.deepEqual([request.gitSnapshotId, request.gitSnapshotDigest, request.baseChoiceDigest],
    [preview.gitSnapshotId, preview.gitSnapshotDigest, digest])
  assert.equal(request.baseOverrideNote, 'Keep the imported pull head')
})

test('switching to hotfix after importing a pull and card preserves the pull and requires a new confirmation', async t => {
  const card = { key: 'TEST-7', title: 'Repair retries', url: 'https://team.atlassian.net/browse/TEST-7' }
  const pull = { provider: 'github', kind: 'pull', url: 'https://github.com/org/repo/pull/7',
    pull: { base: { ref: 'integration' }, head: { ref: 'fork-fix' } } }
  const firstPreview = Promise.withResolvers()
  let attempt = 0
  const sut = await makeSut(t, { commands: {
    'source.import': () => ({ id: 'import', items: [pull, { provider: 'jira', url: card.url, card }], errors: [] }),
    'git.prepare-imported-pr': () => ({ id: 'pull-' + ++attempt, digest: 'snapshot-' + attempt,
      baseBranch: 'integration', headBranch: 'fork-fix', baseSha: 'a'.repeat(40), headSha: 'd'.repeat(40) }),
    'task.base-preview': async input => {
      if (input.gitSnapshotId === 'pull-1') await firstPreview.promise
      return { origin: 'remote', remoteName: 'origin', card, profile: input.profile,
        snapshotId: input.gitSnapshotId, snapshotDigest: input.gitSnapshotDigest, baseRef: input.baseBranch,
        headRef: input.headBranch, baseSha: 'a'.repeat(40), headSha: 'd'.repeat(40),
        expectedBranch: 'release', conflicts: ['comparison_base', 'starting_ref'], digest: 'choice-' + input.gitSnapshotId }
    },
  } })
  Object.assign(sut.state.projects[0], { baseBranch: 'develop', hotfixBaseBranch: 'release' })
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  const dialog = sut.document.querySelector('dialog')
  dialog.querySelector('[name=url]').value = pull.url + '\n' + card.url
  await sut.click('Importar informações dos links')
  assert.equal(dialog.querySelector('[name=workspaceBranch]').value, 'feature/TEST-7')
  assert.match(dialog.textContent, /fork-fix · d{40}/)

  const profile = dialog.querySelector('[name=profile]')
  profile.value = 'hotfix'
  const pending = profile.onchange()
  await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call => call.command === 'task.create'), false)
  assert.match(dialog.querySelector('[role=alert]').textContent, /Aguarde a prévia da base remota/)
  assert.equal(sut.document.activeElement.textContent, 'Buscar base e conferir SHAs')
  profile.value = 'feature'
  await profile.onchange()
  firstPreview.resolve()
  await pending
  assert.doesNotMatch(dialog.textContent, /choice-pull-1/)

  profile.value = 'hotfix'
  await profile.onchange()
  assert.equal(attempt, 1)
  assert.equal(dialog.querySelector('[name=workspaceBranch]').value, 'fix/TEST-7')
  assert.equal(dialog.querySelector('[name=remoteBase]').value, 'integration')
  assert.equal(dialog.querySelector('[name=remoteHead]').value, 'fork-fix')
  const first = sut.calls.find(call => call.command === 'task.base-preview').input
  assert.deepEqual([first.profile, first.baseBranch, first.headBranch, first.gitSnapshotId, first.gitSnapshotDigest],
    ['hotfix', 'integration', 'fork-fix', 'pull-1', 'snapshot-1'])
  assert.match(dialog.textContent, /Base esperada · release/)
  assert.match(dialog.textContent, /integration · a{40}/)
  assert.match(dialog.textContent, /fork-fix · d{40}/)
  assert.match(dialog.textContent, /Snapshot Git · pull-1 · snapshot-1/)
  assert.equal(displayedBaseDigest(dialog), 'choice-pull-1')
  await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call => call.command === 'task.create'), false)

  dialog.querySelector('[name=baseOverrideNote]').value = 'Previous decision'
  dialog.querySelector('[name=delegateProposals]').click()
  await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call => call.command === 'task.create'), false)
  await sut.click('Buscar base e conferir SHAs')
  assert.equal(sut.calls.some(call => call.command === 'git.prepare'), false)
  const preparation = sut.calls.filter(call => call.command === 'git.prepare-imported-pr').at(-1).input
  assert.deepEqual([preparation.sourceImportId, preparation.url], ['import', pull.url])
  const preview = sut.calls.filter(call => call.command === 'task.base-preview').at(-1).input
  assert.deepEqual([preview.profile, preview.gitSnapshotId, preview.gitSnapshotDigest, preview.sourceImportId, preview.cardUrl],
    ['hotfix', 'pull-2', 'snapshot-2', 'import', card.url])
  assert.deepEqual([preview.baseBranch, preview.headBranch], [first.baseBranch, first.headBranch])
  assert.match(dialog.textContent, /fork-fix · d{40}/)
  assert.equal(displayedBaseDigest(dialog), 'choice-pull-2')
  const note = dialog.querySelector('[name=baseOverrideNote]')
  assert.equal(note.value, '')
  note.value = 'Use the reviewed fork commit for this repair'
  await sut.click('Criar atividade')
  const request = sut.calls.find(call => call.command === 'task.create').input
  assert.deepEqual([request.gitSnapshotId, request.gitSnapshotDigest, request.sourceImportId, request.cardUrl],
    [preview.gitSnapshotId, preview.gitSnapshotDigest, preview.sourceImportId, preview.cardUrl])
  assert.equal(request.baseOrigin, 'remote')
  assert.equal(request.baseChoiceDigest, 'choice-pull-2')
  assert.equal(request.baseOverrideNote, 'Use the reviewed fork commit for this repair')
})

test('switching from a prepared pull request to a local revision requires the local choice digest', async t => {
  const url = 'https://github.com/org/repo/pull/1'
  const pull = { provider: 'github', kind: 'pull', url, title: 'Imported change',
    pull: { base: { ref: 'develop' }, head: { ref: 'feature' } } }
  const sut = await makeSut(t, { commands: {
    'source.import': () => ({ id: 'import', items: [pull], errors: [] }),
    'git.prepare-imported-pr': () => ({ id: 'pr-snapshot', digest: 'pr-digest', pullUrl: url,
      baseBranch: 'develop', headBranch: 'feature', baseSha: 'c'.repeat(40), headSha: 'd'.repeat(40) }),
  } })
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  sut.document.querySelector('[name=url]').value = url
  await sut.click('Importar informações dos links')
  assert.match(sut.document.querySelector('dialog').textContent, /d{40}/)

  const mode = sut.document.querySelector('[name=baseMode]')
  mode.value = 'local'; mode.onchange()
  await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call => call.command === 'task.create'), false)
  await sut.click('Conferir SHA local')
  const preview = sut.calls.find(call => call.command === 'task.base-preview').input
  assert.equal(preview.baseOrigin, 'local')
  assert.equal(preview.sourceImportId, 'import')
  assert.match(sut.document.querySelector('dialog').textContent, /b{40}/)
  await sut.click('Criar atividade')
  const request = sut.calls.find(call => call.command === 'task.create').input
  assert.equal(request.sourceImportId, 'import')
  assert.equal(request.revision, preview.revision)
  assert.equal(request.baseOrigin, 'local')
  assert.equal(request.baseChoiceDigest, 'base-choice-digest')
  assert.equal(request.gitSnapshotId, undefined)
  assert.equal(request.gitSnapshotDigest, undefined)
})

test('editing links while import is in flight cannot attach stale context', async t => {
  let finish
  const sut=await makeSut(t,{commands:{'source.import':()=>new Promise(resolve=>{finish=resolve})}})
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const links=sut.document.querySelector('[name=url]');links.value='https://github.com/org/repo/pull/1'
  const pending=sut.click('Importar informações dos links')
  links.value='https://github.com/org/repo/pull/2';links.oninput()
  finish({id:'stale',items:[{title:'Old title',body:'Old context'}],errors:[]});await pending
  assert.equal(sut.document.querySelector('[name=title]').value,'')
  await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
})

test('connection overview labels saved credentials and checked access and offers reconnect',async t=>{
  const sut=await makeSut(t,{state:{connectionStatus:{codex:{status:'authenticated'},github:{status:'connected',checkedAt:'2026-11-12T10:00:00Z'}}}})
  await sut.navigate('connections')
  assert.match(sut.document.querySelector('.connection-status').textContent,/Autenticado · execução ainda não testada/)
  assert.match(sut.document.querySelector('.connection-status').textContent,/Conectado · verificação/)
  assert.ok([...sut.document.querySelectorAll('button')].some(b=>b.textContent==='Reconectar GitHub CLI'))
})

test('incorrect Jira endpoint offers explicit repair before any network verification',async t=>{
  const sut=await makeSut(t,{state:{connectors:[{id:'jira',kind:'jira',name:'Jira',endpoint:'https://fixture.atlassian.net'}]}})
  await sut.navigate('connections');await sut.click('Verificar / autorizar')
  assert.match(sut.document.querySelector('dialog').textContent,/não o servidor MCP/)
  assert.ok(!sut.calls.some(c=>c.command==='connector.connect'))
})

test('device login provides copyable code and link and stops polling when another dialog opens',async t=>{
  const sut=await makeSut(t,{commands:{'auth.start':()=>({status:'running'}),'auth.inspect':()=>({status:'running',output:'Clean output',deviceCode:'ABCD-1234',authorizationUrl:'https://github.com/login/device'})}})
  await sut.navigate('connections');await sut.click('Conectar GitHub CLI');await sut.timers.at(-1)()
  assert.ok([...sut.document.querySelectorAll('dialog input')].some(i=>i.readOnly&&i.value==='ABCD-1234'))
  assert.equal(sut.document.querySelector('dialog a').href,'https://github.com/login/device')
  await sut.click('Conectar Jira MCP');const count=sut.calls.length;await sut.timers.at(-1)();assert.equal(sut.calls.length,count)
})

test('direct activities replace the Agent screen and old bookmarks without invoking conversational commands',async t=>{
  const sut=await makeSut(t,{state:{conversations:[{id:'old',projectId:'project',status:'completed',message:'Preserved history'}]}})
  assert.equal(sut.document.querySelector('nav a[href="#agent"]'),null)
  await sut.navigate('agent')
  assert.equal(sut.dom.window.location.hash,'#tasks')
  assert.equal(sut.document.querySelector('#heading').textContent,'Atividades')
  assert.equal(sut.document.querySelector('nav a.active').hash,'#tasks')
  await sut.click('Nova funcionalidade')
  assert.ok(sut.document.querySelector('dialog [name=goal]'))
  assert.ok(!sut.calls.some(call=>call.command.startsWith('agent.')))
  assert.equal(sut.state.conversations[0].message,'Preserved history')
})

test('parallelism can be saved as fifty or unlimited and invalid values stay in the form',async t=>{
  const sut=await makeSut(t,{state:{settings:{concurrency:10}},commands:{'settings.save':input=>{sut.state.settings=input;return input}}})
  await sut.navigate('tasks');await sut.click('Configurar paralelismo')
  let limit=sut.document.querySelector('[name=concurrency]');assert.equal(limit.value,'10')
  limit.value='51';await sut.click('Salvar paralelismo')
  assert.equal(sut.calls.filter(call=>call.command==='settings.save').length,0)
  assert.equal(sut.document.activeElement,limit)
  limit.value='50';await sut.click('Salvar paralelismo')
  assert.match(sut.document.querySelector('#view').textContent,/Até 50 etapas simultâneas/)
  await sut.click('Configurar paralelismo')
  const mode=sut.document.querySelector('[name=concurrencyMode]');mode.value='unlimited';mode.onchange()
  assert.equal(sut.document.querySelector('[name=concurrency]').disabled,true)
  await sut.click('Salvar paralelismo')
  assert.equal(sut.calls.filter(call=>call.command==='settings.save').at(-1).input.concurrency,null)
  assert.match(sut.document.querySelector('#view').textContent,/Etapas simultâneas: sem limite/)
  await sut.click('Configurar paralelismo')
  assert.equal(sut.document.querySelector('[name=concurrencyMode]').value,'unlimited')
})

test('multiple imported PRs require choosing the review code and never silently select the first',async t=>{
  const pulls=[1,2].map(n=>({provider:'github',kind:'pull',url:`https://github.com/org/repo/pull/${n}`,title:'PR',pull:{base:{ref:'develop'},head:{ref:'feature-'+n}}}))
  const sut=await makeSut(t,{commands:{'source.import':()=>({id:'import',items:pulls,errors:[]}),'git.prepare-imported-pr':()=>({id:'chosen',digest:'digest',baseBranch:'develop',headBranch:'feature-2',baseSha:'base',headSha:'head'})}})
  await sut.navigate('tasks');await sut.click('Nova atividade · Revisar alteração')
  sut.document.querySelector('[name=url]').value=pulls.map(p=>p.url).join('\n')
  await sut.click('Importar informações dos links');await sut.click('Criar atividade')
  assert.ok(!sut.calls.some(c=>['git.prepare-imported-pr','task.create'].includes(c.command)))
  await sut.click('Revisar PR · '+pulls[1].url)
  assert.equal(sut.calls.find(c=>c.command==='git.prepare-imported-pr').input.url,pulls[1].url)
  await sut.click('Criar atividade');assert.equal(sut.calls.find(c=>c.command==='task.create').input.gitSnapshotId,'chosen')
})

test('editing imported links during PR fetch invalidates the prepared code',async t=>{
  let finish
  const sut=await makeSut(t,{commands:{'source.import':()=>({id:'import',items:[{provider:'github',kind:'pull',url:'https://github.com/org/repo/pull/1',title:'PR',pull:{base:{ref:'develop'},head:{ref:'feature'}}}],errors:[]}),'git.prepare-imported-pr':()=>new Promise(resolve=>{finish=resolve})}})
  await sut.navigate('tasks');await sut.click('Nova atividade · Revisar alteração')
  const links=sut.document.querySelector('[name=url]');links.value='https://github.com/org/repo/pull/1'
  const pending=sut.click('Importar informações dos links')
  while(!finish)await new Promise(resolve=>setImmediate(resolve))
  links.value='https://github.com/org/repo/pull/2';links.oninput()
  finish({id:'stale',digest:'stale',baseBranch:'develop',headBranch:'feature',baseSha:'base',headSha:'head'});await pending
  assert.ok(!sut.document.querySelector('.task-context').textContent.includes('SHAs conferidos'))
  await sut.click('Criar atividade');assert.ok(!sut.calls.some(c=>c.command==='task.create'))
})

test('card import previews feature and fix branches and preserves an explicitly edited title',async t=>{
  const url='https://team.atlassian.net/browse/TEST-999',card={key:'TEST-999',title:'Card title',url}
  const sut=await makeSut(t,{commands:{'source.import':()=>({id:'import',items:[{provider:'jira',url,title:card.title,card}],errors:[]})}})
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const links=sut.document.querySelector('[name=url]');links.value=url;await sut.click('Importar informações dos links')
  assert.equal(sut.document.querySelector('[name=title]').value,'Card title')
  assert.equal(sut.document.querySelector('[name=workspaceBranch]').value,'feature/TEST-999')
  sut.document.querySelector('[name=title]').value='My chosen title'
  const profile=sut.document.querySelector('[name=profile]');profile.value='hotfix';profile.onchange()
  assert.equal(sut.document.querySelector('[name=workspaceBranch]').value,'fix/TEST-999')
  sut.document.querySelector('[name=workspaceBranch]').value='fix/TEST-999-descriptive-name'
  assert.equal(sut.document.querySelector('[name=title]').value,'My chosen title')
  await sut.click('Buscar base e conferir SHAs');await sut.click('Criar atividade')
  const input=sut.calls.find(call=>call.command==='task.create').input
  assert.equal(input.workspaceBranch,'fix/TEST-999-descriptive-name');assert.equal(input.cardUrl,url);assert.equal(input.title,'My chosen title')
})

test('multiple cards require a primary selection and editing links clears the branch',async t=>{
  const items=['TEST-1','DEMO2-2'].map(key=>({provider:'jira',url:'https://team.atlassian.net/browse/'+key,card:{key,title:key,url:'https://team.atlassian.net/browse/'+key}}))
  const sut=await makeSut(t,{commands:{'source.import':()=>({id:'import',items,errors:[]})}})
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const links=sut.document.querySelector('[name=url]');links.value=items.map(item=>item.url).join('\n');await sut.click('Importar informações dos links')
  await sut.click('Criar atividade');assert.ok(!sut.calls.some(call=>call.command==='task.create'))
  const primary=sut.document.querySelector('[name=cardUrl]');primary.value=items[1].url;primary.onchange()
  assert.equal(sut.document.querySelector('[name=workspaceBranch]').value,'feature/DEMO2-2')
  assert.equal(sut.document.querySelector('[name=title]').value,'DEMO2-2')
  links.value=items[0].url;links.oninput()
  assert.equal(sut.document.querySelector('[name=workspaceBranch]').value,'')
})

test('investigation accepts visible image uploads and removes selected files before creation', async t => {
  const sut=await makeSut(t)
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const profile=sut.document.querySelector('[name=profile]');profile.value='question';profile.onchange()
  const picker=sut.document.querySelector('[name=imageUploads]')
  assert.equal(picker.closest('details').open,false)
  picker.closest('details').open=true
  const bytes=new Uint8Array([137,80,78,71,13,10,26,10,0])
  const files=[new sut.dom.window.File([bytes],'email.png',{type:'image/png'}),new sut.dom.window.File([bytes],'remove.png',{type:'image/png'})]
  Object.defineProperty(picker,'files',{configurable:true,value:files});await picker.onchange()
  await sut.click('Remover remove.png')
  sut.document.querySelector('[name=goal]').value='Identify the email and investigate broken images'
  await sut.click('Criar atividade')
  const created=sut.calls.find(call=>call.command==='task.create').input
  assert.equal(created.profile,'question');assert.equal(created.images.length,1)
  assert.equal(created.images[0].name,'email.png');assert.deepEqual(Buffer.from(created.images[0].base64,'base64'),Buffer.from(bytes))
  assert.equal(sut.calls.some(call=>call.command==='task.start'),false)
})

test('image selection rejects unsupported files and excess count without creating a task', async t => {
  const sut=await makeSut(t);await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const picker=sut.document.querySelector('[name=imageUploads]')
  Object.defineProperty(picker,'files',{configurable:true,value:[new sut.dom.window.File(['text'],'bad.svg',{type:'image/svg+xml'})]});await picker.onchange()
  assert.match(sut.document.body.textContent,/Use imagens PNG/)
  Object.defineProperty(picker,'files',{configurable:true,value:Array.from({length:6},()=>new sut.dom.window.File(['x'],'image.png',{type:'image/png'}))});await picker.onchange()
  assert.match(sut.document.body.textContent,/Anexe no máximo 5/)
  assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
})

function pasteImages(sut, target, files, { textOnly=false, filesOnly=false }={}) {
  const event=new sut.dom.window.Event('paste',{bubbles:true,cancelable:true})
  Object.defineProperty(event,'clipboardData',{value:{items:textOnly?[]:filesOnly?[]:files.map(file=>({kind:'file',type:file.type,getAsFile:()=>file})),files:textOnly?[]:files}})
  target.dispatchEvent(event)
  return event
}

test('pasting images in the objective attaches removable evidence and preserves ordinary text paste',async t=>{
  const sut=await makeSut(t);await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const goal=sut.document.querySelector('[name=goal]');goal.value='Investigate missing email images'
  const profile=sut.document.querySelector('[name=profile]');profile.value='question';profile.onchange()
  const file=new sut.dom.window.File(['image bytes'],'clipboard.png',{type:'image/png'})
  assert.equal(pasteImages(sut,goal,[],{textOnly:true}).defaultPrevented,false)
  assert.equal(pasteImages(sut,goal,[file]).defaultPrevented,true)
  assert.equal(goal.value,'Investigate missing email images')
  await sut.click('Remover clipboard.png')
  assert.equal(pasteImages(sut,goal,[file],{filesOnly:true}).defaultPrevented,true)
  await sut.click('Criar atividade')
  const input=sut.calls.find(call=>call.command==='task.create').input
  assert.equal(input.images.length,1);assert.equal(input.images[0].name,'clipboard.png')
  assert.equal(Buffer.from(input.images[0].base64,'base64').toString(),'image bytes')
  assert.equal(pasteImages(sut,sut.document.querySelector('dialog h2'),[file]).defaultPrevented,false,'Task details retain no paste handler')
  assert.equal(sut.calls.some(call=>call.command==='task.start'),false)
})

test('pasted images share picker limits and reject unsupported formats and oversized files',async t=>{
  const sut=await makeSut(t);await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const goal=sut.document.querySelector('[name=goal]'),picker=sut.document.querySelector('[name=imageUploads]')
  const file=new sut.dom.window.File(['x'],'picked.png',{type:'image/png'})
  Object.defineProperty(picker,'files',{value:[file]});await picker.onchange()
  pasteImages(sut,goal,Array.from({length:5},()=>file));await Promise.resolve()
  assert.match(sut.document.body.textContent,/Anexe no máximo 5/)
  pasteImages(sut,goal,[new sut.dom.window.File(['x'],'bad.svg',{type:'image/svg+xml'})]);await Promise.resolve()
  assert.match(sut.document.body.textContent,/Use imagens PNG/)
  const large=new sut.dom.window.File(['x'],'large.png',{type:'image/png'});Object.defineProperty(large,'size',{value:10*1024*1024+1})
  pasteImages(sut,goal,[large]);await Promise.resolve()
  assert.match(sut.document.body.textContent,/Use imagens PNG/)
  goal.value='Investigate';await sut.click('Buscar base e conferir SHAs');await sut.click('Criar atividade')
  assert.equal(sut.calls.find(call=>call.command==='task.create').input.images.length,1)
})

test('visible branch picker prepares an isolated read-only base and rejects edited unconfirmed selection',async t=>{
  const sut=await makeSut(t,{commands:{'git.prepare':input=>({id:'base',digest:'digest',baseBranch:input.baseBranch,headBranch:input.headBranch,baseSha:'base-sha',headSha:'head-sha'})}})
  sut.state.projects[0].currentCheckout={branch:'develop',commit:'original-sha',dirty:false}
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const profile=sut.document.querySelector('[name=profile]');profile.value='question';profile.onchange()
  assert.match(sut.document.querySelector('.task-context').textContent,/develop.*original-sha/)
  const branch=sut.document.querySelector('[name=quickBranch]');assert.equal(branch.closest('details'),null)
  branch.value='main';branch.oninput();sut.document.querySelector('[name=goal]').value='Investigate email'
  await sut.click('Criar atividade');assert.equal(sut.calls.some(c=>c.command==='task.create'),false)
  await sut.click('Usar esta branch')
  const {requestId,...selection}=sut.calls.find(c=>c.command==='git.prepare').input
  assert.match(requestId,/^git-/);assert.deepEqual(selection,{projectId:'project',baseBranch:'main',headBranch:'main'})
  assert.equal(sut.calls.some(c=>c.command==='task.create'),false)
  branch.value='release';branch.oninput();await sut.click('Criar atividade')
  assert.equal(sut.calls.some(c=>c.command==='task.create'),false)
  await sut.click('Usar esta branch');await sut.click('Criar atividade')
  const input=sut.calls.find(c=>c.command==='task.create').input
  assert.equal(input.gitSnapshotId,'base');assert.equal(input.workspaceId,null);assert.equal(input.profile,'question')
})

test('branch visibility applies to every profile and instruction targets do not offer code switching',async t=>{
  const sut=await makeSut(t);await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const profile=sut.document.querySelector('[name=profile]')
  for(const spec of profiles){profile.value=spec.id;profile.onchange();const field=sut.document.querySelector('[name=quickBranch]');assert.equal(field.parentElement.hidden,spec.target==='instructions'||spec.id==='backlog-triage',spec.id);assert.ok(sut.document.querySelector('.task-context').textContent)}
})

test('activity details distinguish captured branch from current checkout and changing branch preserves existing task',async t=>{
  const sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,proposals:[],events:[],instructions:{source:'/instructions',changed:false},currentCheckout:{branch:'main',commit:'new-sha',dirty:false}})}})
  Object.assign(sut.task,{profile:'question',status:'running',baseSha:'old-sha',codeReference:{branch:'develop',commit:'old-sha',dirty:true},baseBranch:'release'})
  sut.state.tasks=[sut.task];await sut.navigate('tasks');await sut.click('Abrir atividade')
  const panel=sut.document.querySelector('[data-code-reference]')
  assert.match(panel.textContent,/Código na criação: develop.*old-sha/)
  assert.match(panel.textContent,/Checkout atual do ambiente: main.*new-sha/)
  assert.match(panel.textContent,/Referência de comparação: release/)
  await sut.click('Nova atividade em outra branch')
  assert.equal(sut.document.querySelector('[name=baseMode]').value,'remote')
  assert.equal(sut.task.status,'running');assert.equal(sut.task.codeReference.branch,'develop')
  assert.equal(sut.calls.some(c=>['task.create','task.stop','git.prepare'].includes(c.command)),false)
})

test('global attention includes actionable states across projects and excludes inactive history',async t=>{
  const sut=await makeSut(t)
  const actionable=['awaiting_answers','awaiting_plan_approval','awaiting_changes_approval','awaiting_findings_decision','awaiting_artifacts','awaiting_artifact_approval','revision_required','ready_for_manual_review','incomplete','failed','interrupted','blocked','recovery_required','draft']
  sut.state.projects.push({id:'other',name:'Other project'})
  sut.state.tasks=[...actionable.map((status,index)=>({...sut.task,id:'pending-'+index,projectId:index%2?'other':'project',status,title:status})),...['running','queued','completed'].map(status=>({...sut.task,id:status,status})),...['closed','archived'].map(state=>({...sut.task,id:state,status:'awaiting_answers',organization:{state}}))]
  await sut.navigate('projects')
  const panel=sut.document.querySelector('#attention')
  assert.equal(panel.hidden,false);assert.equal(panel.querySelectorAll('[data-attention-task]').length,actionable.length)
  assert.match(panel.textContent,/Other project/);assert.match(panel.textContent,/Responda para continuar/);assert.match(panel.textContent,/Tudo pronto para começar/)
  assert.match(sut.document.title,/\(14\)/)
  sut.state.tasks=[];await sut.timers[0]()
  assert.equal(panel.hidden,true);assert.equal(sut.document.title,'Engineer Factory')
})

for(const locale of ['pt-BR','en'])test('attention, search, groups and inspection preserve literal activity identities in '+locale,async t=>{
  const sut=await makeSut(t,{state:{settings:{concurrency:2,locale}}})
  const en=locale==='en'
  sut.state.projects[0].name='Projetos'
  Object.assign(sut.task,{title:'Configurar',status:'draft',progress:null,proposalIds:[]})
  sut.state.tasks=[sut.task,{...sut.task,id:'second',objectiveId:'second',title:'Configure',organization:{state:'active',group:'Selecionar'}}]
  await sut.navigate('tasks')
  const rows=[...sut.document.querySelectorAll('#attention-list .attention-item')]
  assert.deepEqual(rows.map(row=>row.querySelector('small').textContent),['Projetos','Projetos'])
  assert.deepEqual(rows.map(row=>row.querySelector('strong').textContent),['Configurar','Configure'])
  for(const [index,task] of sut.state.tasks.entries()){
    const open=rows[index].querySelector('[data-attention-task]')
    assert.equal(open.dataset.attentionTask,task.id)
    assert.equal(open.textContent,en?'Open':'Ver pendência')
    assert.equal(open.getAttribute('aria-label'),(en?'Open activity':'Abrir atividade')+': '+task.title+' · Projetos')
    const card=sut.document.querySelector('[data-activity-id="'+task.id+'"]')
    assert.equal(card.querySelector('h3').textContent,task.title)
    assert.equal(card.closest('[data-activity-group]').firstChild.textContent,index?'Selecionar':'Configurar')
  }
  const clock=searchClock(sut)
  clock.type('Configurar')
  assert.deepEqual(displayedActivities(sut),['task'])
  assert.equal(sut.document.querySelector('#activity-list .activity-card h3').textContent,'Configurar')
  sut.document.querySelector('#attention-details').open=true
  await rows[0].querySelector('[data-attention-task]').onclick()
  assert.equal(clock.size(),0)
  const dialog=sut.document.querySelector('#dialog')
  assert.equal(dialog.open,true)
  assert.equal(dialog.dataset.taskId,'task')
  assert.equal(dialog.querySelector('h2').textContent,'Configurar')
  assert.deepEqual(sut.calls.filter(call=>call.command==='task.inspect').map(call=>call.input.id),['task'])
  assert.ok(sut.calls.every(call=>['overview','task.inspect'].includes(call.command)))
})

test('global attention opens the correct project and task without starting or approving anything',async t=>{
  const sut=await makeSut(t)
  sut.state.projects.push({...sut.state.projects[0],id:'other',name:'Other project'})
  Object.assign(sut.task,{projectId:'other',title:'Answer billing question',status:'awaiting_answers'})
  sut.state.tasks=[sut.task];await sut.navigate('projects')
  await sut.click('Abrir atividade: Answer billing question · Other project')
  assert.equal(sut.document.querySelector('#project').value,'other')
  assert.equal(sut.dom.window.localStorage.getItem('engineer-project'),'other')
  assert.equal(sut.dom.window.location.hash,'#tasks')
  assert.equal(sut.document.querySelector('#dialog').dataset.taskId,sut.task.id)
  assert.equal(sut.calls.filter(call=>call.command==='task.inspect').at(-1).input.id,sut.task.id)
  assert.equal(sut.calls.some(call=>['task.start','task.answer','task.approve-plan'].includes(call.command)),false)
})

test('global polling discovers attention during an edited creation form and preserves focus and draft',async t=>{
  const sut=await makeSut(t);await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const goal=sut.document.querySelector('[name=goal]');goal.value='Do not erase this draft';goal.focus()
  goal.dispatchEvent(new sut.dom.window.Event('input',{bubbles:true}))
  sut.state.projects.push({id:'other',name:'Other project'})
  sut.state.tasks=[{...sut.task,id:'other-task',projectId:'other',status:'awaiting_plan_approval'}]
  await sut.timers[0]()
  assert.equal(sut.document.activeElement,goal);assert.equal(goal.value,'Do not erase this draft')
  assert.equal(sut.document.querySelector('#attention').hidden,false)
  assert.match(sut.document.querySelector('#attention').textContent,/Other project.*Confira o plano/s)
  assert.equal(sut.calls.some(call=>call.command==='task.inspect'),false)
})

test('attention updates preserve expanded list and focus and remove resolved tasks',async t=>{
  const sut=await makeSut(t)
  sut.state.tasks=[{...sut.task,status:'awaiting_answers'}];await sut.navigate('projects')
  const details=sut.document.querySelector('#attention-details');details.open=true
  const open=sut.document.querySelector('[data-attention-task]');open.focus();await sut.timers[0]()
  assert.equal(sut.document.activeElement,open);assert.equal(details.open,true)
  sut.state.tasks[0].status='awaiting_plan_approval';await sut.timers[0]()
  assert.equal(sut.document.activeElement.dataset.attentionTask,sut.task.id);assert.equal(details.open,true)
  sut.state.tasks[0].status='completed';await sut.timers[0]()
  assert.equal(sut.document.querySelector('#attention').hidden,true)
})

test('scope hold exposes retained proposals, pending work and exhausted budget with an explicit continuation',async t=>{
  const sut=await makeSut(t)
  Object.assign(sut.task,{status:'revision_required',profile:'hotfix',target:'workspace',workspaceId:'existing',tokens:1200,attempts:2,limits:{tokens:1000,maxAttempts:12},error:'A etapa informou trabalho pendente. Confira os desvios e crie uma continuação.',results:[{stage:'execute',result:{summary:'Only proposed changes',findings:[],questions:[],deliveryDetails:{completedItems:['Prepared helper'],deviations:[],remainingWork:['Host approval','External CI']},proposals:[{title:'Fix asset URLs',reason:'Use configured base',changes:[{path:'email.hbs',content:'proposed template'}]}]}}]})
  sut.state.workspaces=[{id:'existing',projectId:'project',path:'/existing'}];sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade')
  const panel=sut.document.querySelector('[data-scope-hold]')
  assert.match(panel.textContent,/Host approval/);assert.match(panel.textContent,/External CI/)
  assert.match(panel.textContent,/email.hbs.*proposed template/s)
  assert.match(panel.textContent,/não foi aplicado/);assert.doesNotMatch(panel.textContent,/Orçamento.*esgotado/)
  assert.equal([...panel.querySelectorAll('button')].some(b=>/Aprovar|Aplicar/.test(b.textContent)),false)
  await sut.click('Preparar continuação')
  assert.equal(sut.document.querySelector('[name=goal]').value.includes('Host approval'),true)
  assert.equal(sut.task.status,'revision_required')
  assert.equal(sut.calls.some(c=>['task.create','task.start','task.revise-plan','proposal.decide'].includes(c.command)),false)
})

test('recovery requires explicit pending-item classification, runtime confirmation and budget before exposing approvals',async t=>{
  let recovery
  const sut=await makeSut(t,{commands:{
    'task.recovery-preview':()=>({digest:'displayed-recovery',plan:{paths:['file.txt']},remainingWork:['Host application','External CI'],runtimeChanged:true,previousRuntime:{digest:'old'},currentRuntime:{digest:'new'},budget:{limits:{tokens:1000,maxAttempts:12,minutes:45},tokens:1200,attempts:2},proposals:[{title:'Retained change',reason:'Scope',changes:[{path:'file.txt',before:'before',after:'after'}]}]}),
    'task.recover-delivery':input=>{recovery=input;sut.task.status='awaiting_changes_approval';return sut.task},
  }})
  Object.assign(sut.task,{target:'workspace',status:'revision_required',error:'A etapa informou trabalho pendente. Confira os desvios e crie uma continuação.',limits:{tokens:1000,maxAttempts:12,minutes:45},tokens:1200,attempts:2,results:[{stage:'execute',result:{summary:'Prepared',questions:[],findings:[],deliveryDetails:{completedItems:['Prepared'],deviations:[],remainingWork:['Host application','External CI']},proposals:[{title:'Retained',reason:'Scope',changes:[{path:'file.txt',content:'after'}]}]}}]})
  sut.state.tasks=[sut.task];await sut.navigate('tasks');await sut.click('Abrir atividade');await sut.click('Recuperar nesta atividade')
  await sut.click('Disponibilizar proposta para aprovação');assert.equal(recovery,undefined)
  sut.document.querySelector('[name=confirmComplete]').checked=true;sut.document.querySelector('[name=acceptRuntime]').checked=true
  sut.document.querySelector('[name=remaining-0]').value='host_approval';sut.document.querySelector('[name=remaining-1]').value='external_validation'
  sut.document.querySelector('[name=recoveryNote]').value='Reviewed all proposed contents'
  assert.equal(sut.document.querySelector('[name=tokens]'),null)
  await sut.click('Disponibilizar proposta para aprovação')
  assert.equal(recovery.taskId,sut.task.id);assert.equal(recovery.digest,'displayed-recovery');assert.equal(recovery.limits.tokens,undefined)
  assert.deepEqual(recovery.classifications,['host_approval','external_validation'])
  assert.equal(sut.calls.some(call=>['task.create','task.start','proposal.decide'].includes(call.command)),false)
})

test('rejected documentation continues the same task only after an explicit digest-bound omission',async t=>{
  let saved
  const sut=await makeSut(t,{commands:{
    'task.documentation-omit-preview':()=>({digest:'shown-omission',previousRuntime:{digest:'old'},currentRuntime:{digest:'new'},proposals:[{paths:['README.md'],rejection:{note:'Documentation is unnecessary'}}]}),
    'task.omit-documentation':input=>{saved=input;sut.task.status='queued';sut.task.stage='quality';return sut.task},
  }})
  Object.assign(sut.task,{status:'revision_required',stage:'documentation'});sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade')
  assert.match(sut.document.querySelector('[data-scope-hold]').textContent,/Documentação rejeitada/)
  await sut.click('Continuar sem esta documentação');assert.equal(saved,undefined)
  assert.equal(sut.document.querySelector('[name=omissionNote]').value,'Documentation is unnecessary')
  await sut.click('Confirmar dispensa e continuar')
  assert.equal(saved.taskId,sut.task.id);assert.equal(saved.digest,'shown-omission');assert.equal(saved.acceptRuntime,true)
  assert.equal(sut.calls.some(call=>['task.create','task.start','proposal.decide'].includes(call.command)),false)
})

test('unlimited usage shows measured volume without a milestone or required token increase',async t=>{
  const usage={stages:[],total:12000000,cached:0,budgetTokens:12000000,warningMilestone:0}
  const sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,usage,proposals:[],events:[],instructions:{source:'/instructions'},budget:{digest:'unlimited-budget'}})}})
  Object.assign(sut.task,{status:'failed',limits:{tokens:'unlimited',maxAttempts:12,minutes:45,tokenPolicy:'pause_before_call'},tokens:12000000,attempts:2})
  sut.state.tasks=[sut.task];await sut.navigate('tasks');await sut.click('Abrir atividade')
  const panel=sut.document.querySelector('[data-usage]')
  assert.match(panel.textContent,/12.000.000/)
  assert.match(panel.textContent,/Sem limite de tokens da atividade/)
  assert.doesNotMatch(panel.textContent,/Aviso de consumo/)
  await sut.click('Ajustar limites e avisos')
  assert.equal(sut.document.querySelector('[name=budgetTokenMode]'),null)
  assert.equal(sut.document.querySelector('[name=increasedTokenLimit]'),null)
  assert.ok(sut.document.querySelector('[name=maxAttempts]'))
})

test('budget dialog saves an explicit increase without restarting the task',async t=>{
  let saved
  const sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,proposals:[],events:[],instructions:{source:'/instructions'},budget:{digest:'budget-preview'}}),'task.budget':input=>{saved=input;return sut.task}}})
  Object.assign(sut.task,{status:'failed',limits:{tokens:1000,maxAttempts:12,minutes:45},tokens:1200,attempts:2});sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade');await sut.click('Ajustar limites e avisos')
  sut.document.querySelector('[name=maxAttempts]').value='15';sut.document.querySelector('[name=budgetNote]').value='Authorize remaining stages'
  await sut.click('Salvar limites e avisos')
  assert.equal(saved.digest,'budget-preview');assert.equal(saved.taskId,sut.task.id);assert.equal(saved.limits.maxAttempts,15)
  assert.equal(sut.calls.some(call=>call.command==='task.start'),false)
})

test('usage panel shows stage cache breakdown and missing historical usage without claiming financial cost',async t=>{
  const usage={stages:[{stage:'plan',usage:{uncached:85083,cached:595712,output:10507,total:691302}},{stage:'execute',usage:null}],total:700000,cached:595712,budgetTokens:700000,unattributed:8698,unknownCacheInput:0}
  const sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,usage,proposals:[],events:[],instructions:{source:'/instructions'}})}})
  sut.state.tasks=[sut.task];await sut.navigate('tasks');await sut.click('Revisar alterações')
  const panel=sut.document.querySelector('[data-usage]')
  assert.match(panel.textContent,/85.083/);assert.match(panel.textContent,/595.712/)
  assert.match(panel.textContent,/Não informado/);assert.match(panel.textContent,/não uma estimativa de custo/)
  assert.match(panel.textContent,/histórico sem detalhamento/)
})

test('cache-aware budget is an explicit selection and keeps the original token limit',async t=>{
  let saved
  const usage={total:1200,cached:1000}
  const sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,usage:{...usage,stages:[],budgetTokens:1200},budget:{digest:'usage-digest'},proposals:[],events:[],instructions:{source:'/instructions'}}),'task.budget':input=>{saved=input;return sut.task}}})
  Object.assign(sut.task,{status:'failed',limits:{tokens:1000,maxAttempts:12,minutes:45},tokens:1200,attempts:2});sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade');await sut.click('Ajustar limites e avisos')
  assert.equal(sut.document.querySelector('[name=tokenBasis]').value,'total')
  sut.document.querySelector('[name=tokenBasis]').value='uncached_output';sut.document.querySelector('[name=budgetNote]').value='Count verified cache separately'
  await sut.click('Salvar limites e avisos')
  assert.equal(saved.limits.tokens,undefined);assert.equal(saved.limits.tokenBasis,'uncached_output')
  assert.equal(sut.calls.some(c=>c.command==='task.start'),false)
})

test('running activity token warnings update at million boundaries without taking focus or issuing mutations',async t=>{
  const sut=await makeSut(t)
  sut.state.tasks=[{...sut.task,status:'running',usage:{warningMilestone:0}}]
  await sut.navigate('projects');assert.equal(sut.document.querySelector('#attention').hidden,true)
  sut.state.tasks[0].usage.warningMilestone=1;await sut.timers[0]()
  assert.match(sut.document.querySelector('#attention').textContent,/1.000.000 tokens atingidos · sem bloqueio/)
  const status=sut.document.querySelector('#attention-status'),previous=status.textContent
  await sut.timers[0]();assert.equal(status.textContent,previous)
  sut.state.tasks[0].usage.warningMilestone=2;await sut.timers[0]()
  assert.match(status.textContent,/2 milhão/)
  assert.equal(sut.calls.some(c=>!['overview'].includes(c.command)),false)
})

test('every activity profile puts the current action before collapsed history and technical details',async t=>{
  const sut=await makeSut(t);sut.task.status='running';sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  for(const profile of profiles){
    sut.task.profile=profile.id
    await sut.click('Abrir atividade')
    const panel=sut.document.querySelector('[data-next-action]')
    assert.equal(sut.document.querySelector('#dialog-content').children[1],panel)
    assert.match(panel.textContent,/nenhuma ação necessária/)
    for(const title of ['Histórico das etapas e decisões','Consumo e detalhes técnicos','Mais opções']){
      const details=[...sut.document.querySelectorAll('#dialog-content>details')].find(node=>node.querySelector('summary').textContent===title)
      assert.equal(details.open,false)
    }
    assert.equal(panel.querySelector('.stage-flow'),null)
    await sut.navigate('tasks')
  }
  assert.equal(sut.calls.some(call=>['task.start','task.create','proposal.decide'].includes(call.command)),false)
})

test('blocking questions are visible with individual fields and one answer resumes the same task',async t=>{
  const sut=await makeSut(t,{commands:{'task.answer':()=>{sut.task.status='queued';return sut.task}}})
  Object.assign(sut.task,{status:'awaiting_answers',questions:['Qual ambiente?','Precisa atualizar a documentação?']});sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade')
  const panel=sut.document.querySelector('[data-next-action]')
  assert.match(panel.textContent,/Qual ambiente/)
  assert.equal(panel.querySelector('[name=answer-0]').closest('details'),null)
  await sut.click('Responder e continuar')
  assert.equal(sut.calls.some(call=>call.command==='task.answer'),false)
  panel.querySelector('[name=answer-0]').value='Produção'
  panel.querySelector('[name=answer-1]').value='Não é necessário'
  await sut.click('Responder e continuar')
  assert.deepEqual(sut.calls.find(call=>call.command==='task.answer').input,{id:sut.task.id,text:'Qual ambiente?\nProdução\n\nPrecisa atualizar a documentação?\nNão é necessário'})
  assert.match(sut.document.querySelector('[data-next-action]').textContent,/continuará automaticamente/)
  assert.equal(sut.calls.some(call=>['task.create','task.start'].includes(call.command)),false)
})

test('documentation rejection resolves inline and preserves the task context',async t=>{
  let decision
  const sut=await makeSut(t,{commands:{
    'task.documentation-omit-preview':()=>({digest:'docs-digest',currentRuntime:{digest:'current'},proposals:[{paths:['README.md'],rejection:{note:'Unnecessary'}}]}),
    'task.omit-documentation':input=>{decision=input;sut.task.status='queued';return sut.task},
  }})
  Object.assign(sut.task,{stage:'documentation',status:'revision_required'});sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade');await sut.click('Continuar sem esta documentação')
  assert.equal(sut.document.querySelector('#dialog-content>h2').textContent,sut.task.title)
  assert.ok(sut.document.querySelector('[data-next-action] [name=omissionNote]'))
  await sut.click('Confirmar dispensa e continuar')
  assert.equal(decision.digest,'docs-digest');assert.equal(decision.taskId,sut.task.id)
})

test('failed documentation assessment exposes digest-bound retry in the action panel',async t=>{
  const sut=await makeSut(t,{commands:{'task.documentation-retry-preview':()=>({digest:'retry-digest'}),'task.retry-documentation':()=>{sut.task.status='queued';return sut.task}}})
  Object.assign(sut.task,{stage:'documentation-check',status:'failed',error:'Invalid documentation'});sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade');await sut.click('Retomar análise documental nesta atividade')
  assert.ok(sut.document.querySelector('[data-next-action] [name=retryNote]'))
  assert.equal(sut.calls.some(call=>call.command==='task.retry-documentation'),false)
  await sut.click('Confirmar e retomar análise documental')
  const call=sut.calls.find(call=>call.command==='task.retry-documentation')
  assert.equal(call.input.digest,'retry-digest');assert.equal(call.input.taskId,sut.task.id)
})

test('artifact and finding holds expose their resolution controls without opening technical details',async t=>{
  const sut=await makeSut(t);sut.task.target='workspace';sut.task.plan={approval:{digest:'plan'}};sut.state.tasks=[sut.task]
  for(const [status,label] of [['awaiting_artifacts','Importar artefato externo'],['awaiting_findings_decision','Solicitar ajustes']]){
    sut.task.status=status;await sut.navigate('tasks');await sut.click('Abrir atividade')
    const action=[...sut.document.querySelectorAll('[data-next-action] button')].find(node=>node.textContent===label)
    assert.ok(action);assert.equal(action.closest('details'),null)
  }
})

test('inline question drafts survive polling when another client changes the activity',async t=>{
  const sut=await makeSut(t,{commands:{'task.progress':()=>({status:'queued',stage:'execute',attempts:2,tokens:10})}})
  Object.assign(sut.task,{status:'awaiting_answers',questions:['Qual ambiente?']});sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade')
  const input=sut.document.querySelector('[name=answer-0]');input.value='Produção';input.dispatchEvent(new sut.dom.window.Event('input',{bubbles:true}))
  await sut.timers[0]()
  assert.equal(sut.document.querySelector('[name=answer-0]').value,'Produção')
  assert.ok(sut.document.querySelector('[data-state-update]'))
  assert.equal(sut.calls.some(call=>call.command==='task.answer'),false)
})

test('commit preparation asks the agent instead of requiring operator messages and file lists',async t=>{
  const sut=await makeSut(t,{commands:{'git.suggest':()=>sut.task}})
  Object.assign(sut.task,{target:'workspace',status:'ready_for_manual_review'});sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade');await sut.click('Preparar commits com o agente')
  assert.equal(sut.document.querySelector('[name=message]'),null);assert.equal(sut.document.querySelector('[name=paths]'),null)
  sut.document.querySelector('[name=deliveryNotes]').value='Only the approved hotfix'
  await sut.click('Analisar e preparar')
  assert.deepEqual(sut.calls.find(call=>call.command==='git.suggest').input,{taskId:sut.task.id,notes:'Only the approved hotfix'})
  assert.equal(sut.calls.some(call=>call.command==='git.commit'),false)
})

test('pending commit messages preserve formatting before digest-bound approval',async t=>{
  const longIdentifier='0123456789abcdef'.repeat(16)
  const message=`fix: first group\n\n  Explain the change.\n  ${longIdentifier}\n\nCo-Authored-By: Fixture Contributor <coauthor@example.invalid>`
  const delivery={id:'delivery',status:'pending',digest:'shown-plan',groups:[{message,paths:['first.ts'],reason:'Independent behavior'},{message:'fix: second group',paths:['second.ts'],reason:'Depends on first'}],excluded:[]}
  const sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,proposals:[],events:[],instructions:{source:'/instructions'},deliveries:[delivery]}),'git.commit':()=>{delivery.status='completed';return delivery}}})
  Object.assign(sut.task,{status:'ready_for_manual_review',target:'workspace'});sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade')
  const panel=sut.document.querySelector('[data-commit-plan]')
  assert.equal(panel.closest('details'),null);assert.match(panel.textContent,/2 commits · 2 arquivos/)
  const messages=[...panel.querySelectorAll('ol>li>strong')]
  assert.deepEqual(messages.map(node=>node.textContent),[message,'fix: second group'])
  const style=sut.document.createElement('style')
  style.textContent=readFileSync(new URL('../public/styles.css',import.meta.url),'utf8')
  sut.document.head.append(style)
  const messageStyle=sut.dom.window.getComputedStyle(messages[0])
  assert.equal(messageStyle.whiteSpace,'pre-wrap')
  assert.equal(messageStyle.overflowWrap,'anywhere')
  assert.equal(sut.calls.some(call=>call.command==='git.commit'),false)
  await sut.click('Aprovar commits e hooks')
  assert.equal(sut.calls.find(call=>call.command==='git.commit').input.digest,'shown-plan')
})

test('split decision displays exact destinations before approval and supports continuing the same task',async t=>{
  let sut
  sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,proposals:[],events:[],instructions:{source:'fixture',changed:false},analysisFreshness:'current',analysisDigest:'analysis'}),'split.preview':()=>({digest:'split-digest',baseBranch:'develop',baseSha:'pinned',integrationBranch:'feature/integration',nodes:[{id:'base',title:'Base',branch:'feature/base',prTarget:'develop',dependsOn:[],paths:['base.txt'],edits:[],worktree:'isolated'}]}),'split.approve':input=>{assert.equal(input.digest,'split-digest');sut.task.status='awaiting_parts';return {}},'split.keep':()=>{sut.task.status='awaiting_plan_approval';return sut.task}}})
  sut.task.status='awaiting_split_decision';sut.task.featureAnalysis={decision:'split',reason:'Independent behavior',baseRole:'Foundation',slices:[],integrationOrder:[],waves:[],openQuestions:[],risks:[]};sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade');assert.match(sut.document.querySelector('[data-next-action]').textContent,/Continuar sem dividir/)
  await sut.click('Conferir e aprovar divisão');assert.equal(sut.calls.some(call=>call.command==='split.approve'),false);assert.match(sut.document.querySelector('dialog').textContent,/feature\/base/);assert.match(sut.document.querySelector('dialog').textContent,/pinned/)
  await sut.click('Aprovar divisão e iniciar partes');assert.equal(sut.task.status,'awaiting_parts')
})

test('split parent keeps child navigation and next dependency action prominent',async t=>{
  let sut
  sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,proposals:[],events:[],instructions:{source:'fixture',changed:false},split:{state:'active',nodes:[{id:'base',title:'Foundation',branch:'feature/base',prTarget:'develop',dependsOn:[],taskId:'base-task'}],joins:[],integration:null}})}})
  sut.task.status='awaiting_parts';sut.state.tasks=[sut.task];await sut.navigate('tasks');await sut.click('Abrir atividade');const action=sut.document.querySelector('[data-next-action]');assert.match(action.textContent,/Foundation/);assert.match(action.textContent,/Abrir parte/);assert.match(action.textContent,/Conferir próximo passo/)
})

for (const locale of ['pt-BR', 'en']) {
  test('guided setup requests a local suggestion and confirms the original input in ' + locale, async t => {
    const en = locale === 'en'
    const sut = await makeSut(t, { state: { settings: { locale, concurrency: 2 } }, commands: {
      'project.setup-preview': input => ({ instructionsRef: input.instructionsRef, revision: 'fixture', baseBranch: 'main',
        effectiveHotfixBaseBranch: 'release/stable', skills: [], missing: [], localMismatch: [], worktree: {}, digest: 'main-digest' }),
      'project.setup': input => input,
    } })
    await sut.navigate('projects')
    await sut.click(en ? 'Add project' : 'Adicionar projeto')
    const field = name => sut.document.querySelector(`dialog [name="${name}"]`)
    field('repository').value = '/fixture/new'
    field('hotfixBaseBranch').value = 'release/stable'
    assert.equal(field('baseBranch').value, '')
    await sut.click(en ? 'Check branch' : 'Conferir branch')
    const preview = sut.calls.find(call => call.command === 'project.setup-preview').input
    assert.equal(preview.baseBranch, '')
    assert.equal(preview.instructionsRef, 'develop')
    assert.equal(preview.hotfixBaseBranch, 'release/stable')
    assert.ok(sut.document.querySelector('dialog').textContent.includes(en ? 'Default activity base branch · main' : 'Branch base padrão das atividades · main'))
    assert.equal(sut.calls.some(call => call.command === 'project.setup'), false)
    await sut.click(en ? 'Register project' : 'Cadastrar projeto')
    assert.deepEqual(sut.calls.find(call => call.command === 'project.setup').input, { ...preview, digest: 'main-digest' })
  })

  test('guided setup focuses unresolved bases and requires a reviewed repair in ' + locale, async t => {
    const en = locale === 'en'
    const check = en ? 'Check branch' : 'Conferir branch'
    const update = en ? 'Update configuration' : 'Atualizar configuração'
    const sut = await makeSut(t, { state: { settings: { locale, concurrency: 2 } }, commands: {
      'project.setup-preview': input => {
        if (!input.baseBranch) throw new Error('Choose a base branch explicitly.')
        if (input.baseBranch === 'old') throw new Error('The selected base branch is unavailable locally.')
        return { instructionsRef: input.instructionsRef, revision: 'fixture', baseBranch: input.baseBranch,
          skills: [], missing: [], localMismatch: [], worktree: {}, digest: 'repair-digest' }
      },
      'project.setup': input => input,
    } })
    Object.assign(sut.state.projects[0], { instructionsRef: 'develop', baseBranch: 'old' })
    await sut.navigate('projects')
    await sut.click(en ? 'Configure' : 'Configurar')
    const base = sut.document.querySelector('dialog [name=baseBranch]')
    const edit = value => { base.value = value; base.dispatchEvent(new sut.dom.window.Event('input', { bubbles: true })) }
    const approval = () => [...sut.document.querySelectorAll('dialog button')].find(node => node.textContent === update)
    assert.equal(base.value, 'old')
    await sut.click(check)
    assert.equal(sut.document.activeElement, base)
    assert.equal(base.closest('details').open, true)
    assert.match(sut.document.querySelector('[data-action-error]').textContent, en ? /unavailable locally/ : /não está disponível localmente/)
    assert.equal(approval(), undefined)
    edit('')
    await sut.click(check)
    assert.match(sut.document.querySelector('[data-action-error]').textContent, en ? /No unique local suggestion/ : /Não há uma sugestão local única/)
    assert.equal(approval(), undefined)
    edit('main')
    await sut.click(check)
    const stale = approval()
    assert.ok(stale)
    edit('release/current')
    assert.equal(approval(), undefined)
    await stale.onclick()
    assert.equal(sut.calls.some(call => call.command === 'project.setup'), false)
    await sut.click(check)
    await sut.click(update)
    const saved = sut.calls.find(call => call.command === 'project.setup').input
    assert.equal(saved.baseBranch, 'release/current')
    assert.equal(saved.instructionsRef, 'develop')
    assert.equal(saved.digest, 'repair-digest')
  })
}

test('a delayed guided suggestion cannot restore approval after editing the base', async t => {
  let resolvePreview
  const pending = new Promise(resolve => { resolvePreview = resolve })
  const sut = await makeSut(t, { commands: { 'project.setup-preview': () => pending } })
  await sut.navigate('projects')
  await sut.click('Adicionar projeto')
  sut.document.querySelector('dialog [name=repository]').value = '/fixture/new'
  const checking = sut.click('Conferir branch')
  const base = sut.document.querySelector('dialog [name=baseBranch]')
  base.value = 'release/current'
  base.dispatchEvent(new sut.dom.window.Event('input', { bubbles: true }))
  resolvePreview({ instructionsRef: 'develop', revision: 'late-revision', baseBranch: 'main', skills: [],
    missing: [], localMismatch: [], worktree: {}, digest: 'late-digest' })
  await checking
  assert.equal(base.value, 'release/current')
  assert.doesNotMatch(sut.document.querySelector('dialog').textContent, /late-revision|Cadastrar projeto/)
  assert.equal(sut.calls.some(call => call.command === 'project.setup'), false)
})

test('new project setup reviews branch capabilities and binds saving to the displayed digest',async t=>{
  const sut=await makeSut(t,{
    state:{defaultProvider:'codex',factoryRouting:{defaultProvider:'gemini',stages:{review:{provider:'claude'}}}},
    commands:{'project.setup-preview':input=>({revision:'pinned-develop',instructionsRef:input.instructionsRef,baseBranch:'main',skills:['repo-plan'],missing:[],localMismatch:[],worktree:{createScript:'scripts/worktree.cjs'},digest:'setup-digest'}),'project.setup':input=>input},
  })
  await sut.navigate('projects');await sut.click('Adicionar projeto');sut.document.querySelector('[name=repository]').value='/fixture/new';assert.equal(sut.document.querySelector('[name=instructionsRef]').value,'develop')
  for (const [stage,provider] of [['review','claude'],['execute','gemini']]) {
    const tier = sut.document.querySelector('[name=serviceTier-'+stage+']')
    assert.ok(tier.closest('.card').textContent.includes(provider+' · Não se aplica'))
    tier.value='fast';tier.onchange()
    assert.ok(tier.closest('.card').textContent.includes(provider+' · Não aplicado · Fast'))
  }
  await sut.click('Conferir branch');assert.match(sut.document.querySelector('dialog').textContent,/pinned-develop/);assert.equal(sut.calls.some(c=>c.command==='project.setup'),false)
  await sut.click('Cadastrar projeto');const call=sut.calls.find(c=>c.command==='project.setup');assert.equal(call.input.digest,'setup-digest');assert.equal(call.input.instructionsRef,'develop')
})

test('editing a reviewed project branch clears its old setup approval',async t=>{
  const sut=await makeSut(t,{commands:{'project.setup-preview':()=>({revision:'old',instructionsRef:'develop',baseBranch:'develop',skills:[],missing:[],localMismatch:[],worktree:{},digest:'old'})}})
  await sut.navigate('projects');await sut.click('Adicionar projeto');sut.document.querySelector('[name=repository]').value='/fixture/new';await sut.click('Conferir branch')
  const ref=sut.document.querySelector('[name=instructionsRef]');ref.value='main';ref.dispatchEvent(new sut.dom.window.Event('input',{bubbles:true}));assert.equal([...sut.document.querySelectorAll('dialog button')].some(node=>node.textContent==='Cadastrar projeto'),false)
})


test('activity polling and revision notifications leave the global investigation on demand',async t=>{
  const wake=Promise.withResolvers()
  let waits=0
  const sut=await makeSut(t,{state:{activityRevision:'first'},commands:{
    'activity.wait':()=>++waits===1?wake.promise:{},
    'product.improvements':()=>({totalActivities:1,activitiesWithHistory:1,affectedActivities:0,observations:[],limitation:'Local history'})
  }})
  Object.defineProperty(sut.document,'hidden',{configurable:true,value:false})
  Object.assign(sut.task,{status:'running',progress:null})
  sut.state.tasks=[sut.task]
  await sut.navigate('improvements')
  const count=command=>sut.calls.filter(call=>call.command===command).length
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await flush()
  const initial=count('overview')
  await sut.timers[0]()
  assert.equal(count('product.improvements'),1)
  assert.equal(waits,1)
  sut.task.status='queued'
  sut.state.activityRevision='next'
  wake.resolve({revision:'next'})
  await flush()
  assert.ok(count('overview')>=initial+2)
  assert.equal(count('product.improvements'),1)
  await sut.timers[0]()
  await flush()
  assert.equal(count('product.improvements'),1)
  await sut.document.querySelector('#refresh').onclick()
  await flush()
  assert.equal(count('product.improvements'),2)
  assert.equal(sut.calls.filter(call=>call.command==='overview').at(-1).input.fresh,true)
})

for(const monitorFirst of [true,false])test('explicit investigation survives a concurrent monitor read with monitor first '+monitorFirst,async t=>{
  const state={projects:[],tasks:[{id:'active',status:'running',stage:'execute'}],settings:{locale:'pt-BR',concurrency:2}}
  const fresh=Promise.withResolvers(),monitor=Promise.withResolvers()
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  let hold=false,reports=0
  const sut=await makeSut(t,{url:'http://127.0.0.1:4328/#improvements',commands:{
    overview:input=>hold?(input.fresh?fresh.promise:monitor.promise):state,
    'product.improvements':()=>({totalActivities:1,activitiesWithHistory:1,affectedActivities:0,observations:[],limitation:'Report '+(++reports)})
  }})
  await flush()
  assert.equal(reports,1)
  hold=true
  const explicit=sut.document.querySelector('#refresh').onclick()
  await flush()
  const periodic=sut.timers[0]()
  await flush()
  assert.deepEqual(sut.calls.filter(call=>call.command==='overview').slice(-2).map(call=>call.input.fresh),[true,false])
  if(monitorFirst){
    monitor.resolve(state);await periodic
    assert.equal(reports,1)
    fresh.resolve(state);await explicit
  }else{
    fresh.resolve(state);await explicit
    monitor.resolve(state);await periodic
  }
  await flush()
  assert.equal(reports,2)
  assert.match(sut.document.querySelector('#view').textContent,/Report 2/)
  hold=false
  await sut.timers[0]();await flush()
  assert.equal(reports,2)
})

test('navigation cancels an outstanding explicit investigation refresh',async t=>{
  const pending=Promise.withResolvers()
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  const state={projects:[],tasks:[],workspaces:[],profiles,connectors:[],settings:{locale:'pt-BR',concurrency:2}}
  let reports=0
  const sut=await makeSut(t,{url:'http://127.0.0.1:4328/#improvements',commands:{
    overview:input=>input.fresh?pending.promise:state,
    'product.improvements':()=>({totalActivities:0,activitiesWithHistory:0,affectedActivities:0,observations:[],limitation:'Report '+(++reports)})
  }})
  await flush()
  const explicit=sut.document.querySelector('#refresh').onclick()
  await flush()
  await sut.navigate('projects')
  pending.resolve(state);await explicit;await flush()
  assert.equal(reports,1)
  assert.equal(sut.document.querySelector('#heading').textContent,'Projetos')
  assert.doesNotMatch(sut.document.querySelector('#view').textContent,/Report 1/)
})

for(const failure of ['lost','mismatched'])test('returning to a cached locale requires confirmation after a '+failure+' save response',async t=>{
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  const confirmation=Promise.withResolvers()
  const reports=[],saves=[]
  let serverLocale='pt-BR'
  const sut=await makeSut(t,{state:{settings:{locale:'pt-BR',concurrency:2}},commands:{
    'factory.locale':async({locale})=>{
      saves.push(locale)
      if(saves.length===1){
        serverLocale=locale
        if(failure==='lost')throw new Error('Response lost after persistence')
        return {locale:'pt-BR'}
      }
      await confirmation.promise
      serverLocale=locale
      return {locale}
    },
    'product.improvements':()=>{
      reports.push(serverLocale)
      return {totalActivities:1,activitiesWithHistory:1,affectedActivities:0,observations:[],
        limitation:serverLocale==='en'?'English recommendation':'Recomendação confirmada'}
    }
  }})
  const choose=locale=>sut.document.querySelector(`[data-locale="${locale}"]`).onclick()
  const content=()=>sut.document.querySelector('#view').textContent
  await sut.navigate('improvements');await flush()
  assert.deepEqual(reports,['pt-BR'])
  choose('en');await flush()
  assert.equal(serverLocale,'en')
  assert.match(content(),/Could not save the language/)
  assert.deepEqual(reports,['pt-BR'])
  choose('pt-BR');await flush()
  assert.deepEqual(saves,['en','pt-BR'])
  assert.deepEqual(reports,['pt-BR'])
  assert.doesNotMatch(content(),/English recommendation/)
  confirmation.resolve();await flush()
  assert.equal(serverLocale,'pt-BR')
  assert.deepEqual(reports,['pt-BR','pt-BR'])
  assert.match(content(),/Recomendação confirmada/)
  assert.doesNotMatch(content(),/English recommendation/)
})

test('localized investigations wait for ordered saves and ignore obsolete reads and navigation',async t=>{
  const saves=[],reports=[]
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  const report=title=>({totalActivities:1,activitiesWithHistory:1,affectedActivities:1,limitation:'Local history',observations:[
    {title,affectedActivities:1,occurrences:1,suggestion:title,validation:title,activities:[]}]})
  const sut=await makeSut(t,{state:{settings:{locale:'pt-BR',concurrency:2}},commands:{
    'factory.locale':({locale})=>{
      const pending=Promise.withResolvers()
      saves.push({locale,...pending})
      return pending.promise.then(()=>{sut.state.settings.locale=locale;return {locale}})
    },
    'product.improvements':()=>{
      const pending=Promise.withResolvers()
      reports.push({locale:sut.state.settings.locale,...pending})
      return pending.promise
    }
  }})
  const choose=locale=>sut.document.querySelector(`[data-locale="${locale}"]`).onclick()
  const content=()=>sut.document.querySelector('#view').textContent
  await sut.navigate('improvements');await flush()
  assert.equal(reports.length,1)
  choose('en');await flush()
  assert.deepEqual(saves.map(item=>item.locale),['en'])
  await sut.document.querySelector('#refresh').onclick();await flush()
  assert.equal(reports.length,1)
  assert.equal(saves.length,1)
  saves[0].resolve();await flush()
  assert.deepEqual(reports.map(item=>item.locale),['pt-BR','en'])
  reports[1].resolve(report('English recommendation'));await flush()
  reports[0].resolve(report('Recomendação antiga'));await flush()
  assert.match(content(),/English recommendation/)
  assert.doesNotMatch(content(),/Recomendação antiga/)
  choose('pt-BR');await flush();choose('en');await flush()
  assert.equal(saves.length,2)
  saves[1].resolve();await flush()
  assert.equal(saves[2].locale,'en')
  assert.equal(reports.length,2)
  saves[2].resolve();await flush()
  assert.equal(reports[2].locale,'en')
  await sut.navigate('projects')
  reports[2].resolve(report('Obsolete investigation'));await flush()
  assert.doesNotMatch(content(),/Obsolete investigation/)
  choose('pt-BR');await flush()
  await sut.navigate('improvements');await flush()
  saves[3].reject(new Error('Preference unavailable'));await flush()
  assert.equal(reports.length,3)
  assert.match(content(),/Não foi possível salvar o idioma/)
  await sut.document.querySelector('#refresh').onclick();await flush()
  assert.equal(saves[4].locale,'pt-BR')
  saves[4].resolve();await flush()
  assert.equal(reports[3].locale,'pt-BR')
  reports[3].resolve(report('Recomendação confirmada'));await flush()
  assert.match(content(),/Recomendação confirmada/)
  assert.doesNotMatch(content(),/English recommendation|Obsolete investigation/)
})

test('Engineer Factory improvements are global and available without registered projects', async t => {
  const sut = await makeSut(t, { state: { projects: [] }, commands: {
    'product.improvements': () => ({ totalActivities: 0, activitiesWithHistory: 0, affectedActivities: 0, observations: [], limitation: 'Local event history only.' }),
  } })
  await sut.navigate('improvements')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sut.document.querySelector('#heading').textContent, 'Melhorias do Engineer Factory')
  assert.equal(sut.document.querySelector('#project').hidden, true)
  assert.match(sut.document.querySelector('#view').textContent, /Nenhum sinal/)
  assert.equal(sut.calls.some(call => ['feedback.list', 'project.metrics', 'task.create'].includes(call.command)), false)
  await sut.navigate('projects')
  assert.equal(sut.document.querySelector('#project').hidden, false)
})

for(const locale of ['pt-BR','en'])test('improvement links use neutral labels and scoped metrics in '+locale,async t=>{
  const en=locale==='en'
  const scopes=[]
  const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
    'product.improvements':input=>{
      scopes.push(input)
      return {totalActivities:1,activitiesWithHistory:1,affectedActivities:1,limitation:'Local history',
        totals:{calls:4,interruptions:1,timedActivities:1,elapsedSeconds:42,measuredActivities:1,countedTokens:1200,
          comparedActivities:1,estimatedLow:1000,estimatedHigh:1500,actualAdditional:1200,uncertainActivities:0,
          repeatedStages:2,repeatedRevision:1,repeatedDecisions:1,missingTools:0},
        ...(input.id && {completion:{comparison:{minimumAttempts:3,projectedAttempts:5,low:1000,high:1500,additional:1200}}}),
        observations:[{title:en?'Repeated stages':'Etapas repetidas',suggestion:'Compare',validation:'Verify',occurrences:2,
          affectedActivities:1,activities:[{taskId:'task',occurrences:2}]}]}
    }}})
  sut.task.title='PRIVATE ACTIVITY TITLE'
  sut.task.goal='PRIVATE ACTIVITY GOAL'
  sut.state.tasks=[sut.task]
  const timers=sut.timers.length
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await sut.navigate('improvements');await flush()
  const view=sut.document.querySelector('#view')
  assert.doesNotMatch(view.textContent,/PRIVATE ACTIVITY|Fixture project|\/fixture\//)
  assert.match(view.textContent,en?/Review activity 1/:/Revisar atividade 1/)
  assert.match(view.textContent,/1000–1500/)
  assert.match(view.textContent,/42 s/)
  assert.deepEqual(scopes,[{}])
  await sut.click(en?'Selected project':'Projeto selecionado');await flush()
  assert.deepEqual(scopes.at(-1),{projectId:'project'})
  await sut.click(en?'Analyze activity 1':'Analisar atividade 1');await flush()
  assert.deepEqual(scopes.at(-1),{projectId:'project',id:'task'})
  assert.match(view.textContent,en?/Activity completion/:/Conclusão da atividade/)
  assert.match(view.textContent,/3–5/)
  assert.doesNotMatch(view.textContent,/PRIVATE ACTIVITY/)
  await sut.click(en?'All projects':'Todos os projetos');await flush()
  assert.deepEqual(scopes,[{},{projectId:'project'},{projectId:'project',id:'task'},{}])
  assert.equal(sut.timers.length,timers)
  assert.equal(sut.calls.some(item=>item.command==='task.create'),false)
})

test('a late global improvement response cannot replace the selected project report',async t=>{
  let release
  const pending=new Promise(resolve=>{release=resolve})
  const report=limitation=>({totalActivities:0,activitiesWithHistory:0,affectedActivities:0,observations:[],limitation})
  const sut=await makeSut(t,{commands:{'product.improvements':input=>input.projectId?report('Current scoped report'):pending}})
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await sut.navigate('improvements');await flush()
  await sut.click('Projeto selecionado');await flush()
  release(report('Obsolete global report'));await flush()
  const content=sut.document.querySelector('#view').textContent
  assert.match(content,/Current scoped report/)
  assert.doesNotMatch(content,/Obsolete global report/)
  assert.equal(sut.calls.filter(item=>item.command==='product.improvements').length,2)
})

for(const locale of ['pt-BR','en'])test('operational evidence stays local and localized in '+locale,async t=>{
  const en=locale==='en'
  const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
    'product.improvements':()=>({totalActivities:2,activitiesWithHistory:2,affectedActivities:1,limitation:'Local history',observations:[{
      title:en?'Repeated stages':'Etapas repetidas',affectedActivities:1,occurrences:2,suggestion:'Compare',validation:'Verify',activities:[],
      evidence:{calls:3,elapsedSeconds:3600,timedActivities:1,countedTokens:0,measuredActivities:0}}]})}})
  const timers=sut.timers.length
  await sut.navigate('improvements')
  await new Promise(resolve=>setImmediate(resolve))
  const content=sut.document.querySelector('#view').textContent
  assert.match(content,en?/Recorded reservations 3/:/Reservas registradas 3/)
  assert.match(content,en?/Counted tokens unknown/:/Tokens contabilizados desconhecido/)
  assert.match(content,/3600 s/)
  assert.equal(sut.calls.filter(call=>call.command==='product.improvements').length,1)
  assert.equal(sut.timers.length,timers)
  assert.equal(sut.calls.some(call=>call.command==='task.create'),false)
})

for(const locale of ['pt-BR','en'])for(const status of ['queued','running','interrupted'])test('remaining correction groups in '+locale+' while '+status,async t=>{
  const en=locale==='en'
  const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
    'task.inspect':()=>({task:sut.task,proposals:[],events:[],instructions:{source:'Fixture'},budget:budgetView(sut.task)})
  }})
  const tail=['simplify','documentation-check','quality','review','understanding']
  Object.assign(sut.task,{status,stage:'openapi',stageIndex:4,stages:['plan','execute',...tail],target:'workspace',
    attempts:status==='queued'?6:7,remediationRounds:1,proposalIds:[],documentation:{},
    limits:{maxAttempts:13,maxRemediationRounds:1,tokens:1000},
    plan:{paths:['file.txt','api.yaml','README.md'],documentation:{openApi:{paths:['api.yaml']},other:{paths:['README.md']}}},
    reviewDelta:{paths:['file.txt'],proposalIds:['applied']},findingBatches:[{stage:'openapi'},{stage:'documentation'}]})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
  const label=en?'Remaining work':'Trabalho restante'
  const line=[...sut.document.querySelectorAll('[data-next-action] p')].find(node=>node.textContent.startsWith(label))
  assert.ok(line)
  const labels=en?['Additional docs','Simplification','Documentation impact','Quality','Code Review','Delivery explanation']
    :['Documentação complementar','Simplificação','Impacto documental','Qualidade','Code review','Entendimento da entrega']
  if(status!=='running')labels.unshift('OpenAPI')
  assert.equal(line.textContent,label+' · '+labels.join(' → '))
  assert.equal(sut.calls.some(call=>['task.start','task.budget','proposal.decide'].includes(call.command)),false)
})

test('the approval dialog uses provider bounds across documentation schedules',async t=>{
  const sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,proposals:[sut.proposal],events:[],instructions:{source:'Fixture'},budget:budgetView(sut.task)})}})
  const stages=['plan','execute','documentation-check','documentation','skill:verify','skill:verify','review']
  Object.assign(sut.task,{stageIndex:1,stages,customSteps:stages.map((stage,index)=>({stage,provider:index===4?'gemini':index===5?'claude':'codex'})),
    plan:{paths:['file.txt','README.md'],documentation:{openApi:{status:'not_applicable',paths:[]},other:{status:'required',paths:['README.md']}}},
    limits:{maxAttempts:20,maxCallsPerProvider:1,maxRemediationRounds:2,tokens:1000}})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  await sut.click('Revisar alterações')
  const panel=sut.document.querySelector('[data-stage-projection]')
  assert.ok(panel)
  assert.match(panel.textContent,/gemini 1–2/)
  assert.match(panel.textContent,/claude 0–1/)
  assert.match(panel.querySelector('.stop-reason').textContent,/gemini/)
  assert.equal(sut.calls.some(call=>['task.budget','proposal.decide'].includes(call.command)),false)
})

for(const locale of ['pt-BR','en'])test('plan projection follows unsaved stage choices in '+locale,async t=>{
  const en=locale==='en'
  const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{'task.inspect':()=>({task:sut.task,proposals:[],events:[],instructions:{source:'Fixture'},budget:{projection:{
    rows:['execute','quality','review'].map(stage=>({stage,provider:'codex',sample:null,conditional:false})),used:{codex:1},rounds:0,countedTokens:12}}})}})
  Object.assign(sut.task,{status:'awaiting_plan_approval',stage:'plan',attempts:1,limits:{maxAttempts:3,maxCallsPerProvider:3,maxRemediationRounds:2,tokens:100},
    plan:{digest:'fixture',paths:['file.txt']},recommendedStageRoute:{label:'Plano',labelEn:'Plan',details:['quality','review'].map(stage=>({stage,recommended:true,reason:'Teste',reasonEn:'Test'}))}})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  const card=sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]')
  assert.ok(card)
  await card.onclick()
  const panel=sut.document.querySelector('[data-stage-projection]')
  assert.ok(panel)
  assert.match(panel.textContent,/codex 3/)
  assert.match(panel.textContent,en?/Risk of insufficient limits/:/Risco de limite insuficiente/)
  const checkbox=sut.document.querySelector('input[name=approvedStage][value=quality]')
  assert.ok(checkbox?.checked)
  checkbox.checked=false
  checkbox.dispatchEvent(new sut.dom.window.Event('change',{bubbles:true}))
  assert.match(panel.textContent,/codex 2/)
  assert.doesNotMatch(panel.textContent,en?/Risk of insufficient limits/:/Risco de limite insuficiente/)
  assert.equal(sut.calls.some(call=>['task.approve-plan','task.budget'].includes(call.command)),false)
})

for(const locale of ['pt-BR','en'])test('product improvements open neutral activity evidence in '+locale, async t => {
  const sut = await makeSut(t, { state:{settings:{locale,concurrency:2}},commands: {
    'product.improvements': () => ({ totalActivities: 1, activitiesWithHistory: 1, affectedActivities: 1, limitation: 'Observations are not causes.', observations: [
      { title: 'Falhas de execução', affectedActivities: 1, occurrences: 2, suggestion: 'Improve recovery', validation: 'Reproduce interruption', activities: [{ taskId: 'task', occurrences: 2 }] },
    ] }),
  } })
  sut.state.tasks = [sut.task]
  await sut.navigate('improvements')
  await new Promise(resolve => setImmediate(resolve))
  const view=sut.document.querySelector('#view')
  assert.match(view.textContent,/Improve recovery/)
  assert.doesNotMatch(view.textContent,/Fixture task|Change a bounded file|owned-workspace/)
  const before=sut.calls.length
  await sut.click(locale==='en'?'Review activity 1 · 2':'Revisar atividade 1 · 2')
  const opened=sut.calls.slice(before).filter(call=>call.command==='task.inspect')
  assert.deepEqual(opened.map(call=>call.input.id),[sut.task.id])
  assert.equal(sut.calls.some(call=>['task.create','task.start'].includes(call.command)),false)
})


for(const locale of ['pt-BR','en'])test(`activity chooser localizes readiness reasons and keeps unavailable choices disabled in ${locale}`,async t=>{
  const en=locale==='en'
  const template={id:'e'.repeat(64),value:{version:1,name:'Fixture template',profile:'feature',stages:['plan','execute','quality','review']}}
  const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{'factory.templates':()=>[template]}})
  const project=sut.state.projects[0]
  project.customActivities=[{id:'fixture-flow',label:'Fixture flow',target:'read',steps:[{stage:'skill:fixture',skillName:'Fixture Skill',mode:'read'}]}]
  project.readiness={activities:[{
    id:'feature',available:false,
    configuration:['Não foi possível ler a fonte de instruções. Confira a pasta, a referência e os arquivos selecionados.','Confira a pasta do repositório Git.','Falta o arquivo de instruções docs/Fixture Guide.md','Fixture diagnostic: keep <value>'],
    missing:[{stage:'plan',skill:'repo-plan',message:'Falta repo-plan na fonte selecionada.'},{stage:'execute',skill:null,message:'Configure a skill da etapa execute em Skills por etapa.'},{message:'Falta repo-review na fonte selecionada.'},{message:'Unknown fixture reason.'}]
  },{
    id:'pr-draft',available:false,configuration:['Modelo de PR ausente ou vazio na fonte fixada: docs/Fixture PR.md. Confira a fonte e crie uma atividade com as instruções atualizadas.'],missing:[]
  }],customActivities:[{id:'fixture-flow',available:false,configuration:[],missing:[{stage:'skill:fixture',skill:'Fixture Skill',path:'skills/fixture/SKILL.md',message:'Falta a skill Fixture Skill na fonte selecionada.'}]}]}
  await sut.navigate('tasks');await sut.click(en?'New activity':'Nova atividade')
  await new Promise(resolve=>setImmediate(resolve))
  const dialog=sut.document.querySelector('#dialog')
  const featureReason=en
    ?'Could not read the instruction source. Check the folder, reference and selected files. Check the Git repository folder. Missing instruction file: docs/Fixture Guide.md Fixture diagnostic: keep <value> Skill repo-plan is missing from the selected source. Configure the skill for stage execute in Skills by stage. Skill repo-review is missing from the selected source. Unknown fixture reason.'
    :'Não foi possível ler a fonte de instruções. Confira a pasta, a referência e os arquivos selecionados. Confira a pasta do repositório Git. Falta o arquivo de instruções docs/Fixture Guide.md Fixture diagnostic: keep <value> Falta repo-plan na fonte selecionada. Configure a skill da etapa execute em Skills por etapa. Falta repo-review na fonte selecionada. Unknown fixture reason.'
  for(const [key,reason] of [
    ['feature',featureReason],
    ['template:'+template.id,featureReason],
    ['custom:fixture-flow',en?'Skill Fixture Skill is missing from the selected source.':'Falta a skill Fixture Skill na fonte selecionada.'],
    ['pr-draft',en?'Missing or empty PR template in the pinned source: docs/Fixture PR.md. Check the source and create an activity with the updated instructions.':'Modelo de PR ausente ou vazio na fonte fixada: docs/Fixture PR.md. Confira a fonte e crie uma atividade com as instruções atualizadas.']
  ]){
    const choice=dialog.querySelector(`[data-choice="${key}"]`)
    assert.equal(choice.disabled,true,key)
    assert.equal(choice.parentElement.querySelector('.activity-blocked').textContent,(en?'Setup required':'Configuração pendente')+' · '+reason,key)
    await choice.onclick()
    assert.equal(dialog.querySelector('[name=goal]'),null,key)
  }
  assert.equal(dialog.querySelector('[data-choice=question]').disabled,false)
  assert.equal(sut.calls.some(call=>['task.create','task.start'].includes(call.command)),false)
})

test('unavailable activities are disabled and configuration explains missing skills and connections', async t => {
  const report={source:'/fixture/instructions',ref:'develop',revision:'abc123',activities:[{id:'feature',label:'Nova funcionalidade',available:false,configuration:[],missing:[{message:'Falta repo-plan na fonte selecionada.'}]}],connections:{codex:{status:'login_required'},github:{status:'not_verified'}},connectors:[],note:'Local source check only.'}
  const sut=await makeSut(t,{commands:{'project.readiness':()=>report}})
  sut.state.projects[0].readiness=report
  await sut.navigate('tasks')
  assert.equal(sut.document.querySelector('[data-profile=feature]').disabled,true)
  await sut.click('Ver o que falta configurar')
  assert.match(sut.document.querySelector('#dialog-content').textContent,/Falta repo-plan/)
  assert.match(sut.document.querySelector('#dialog-content').textContent,/Não conectado/)
  assert.equal(sut.calls.some(item=>item.command==='task.create'),false)
  await sut.navigate('tasks');await sut.click('Nova atividade')
  const unavailable=sut.document.querySelector('#dialog [data-choice=feature]')
  assert.equal(unavailable.disabled,true)
  assert.match(unavailable.parentElement.textContent,/Falta repo-plan/)
  await unavailable.onclick()
  assert.equal(sut.document.querySelector('[name=goal]'),null)
  await sut.document.querySelector('#dialog [data-choice=question]').onclick()
  assert.equal(sut.document.querySelector('[name=profile] option[value=feature]').disabled,true)
})


test('activities and groups follow most recent updates across polling and filters',async t=>{
  const sut=await makeSut(t)
  const task=(id,date,group)=>({...sut.task,id,title:id,objectiveId:group||id,createdAt:date,updatedAt:date,status:'completed'})
  sut.state.tasks=[task('z-old','2026-01-01'),task('a-new','2026-03-01'),task('m-middle','2026-02-01','z-old')]
  await sut.navigate('tasks')
  const order=()=>[...sut.document.querySelectorAll('[data-activity-id]')].map(node=>node.dataset.activityId)
  assert.deepEqual(order(),['a-new','m-middle','z-old'])
  sut.state.tasks[0].updatedAt='2026-04-01'
  await sut.timers[0]()
  assert.deepEqual(order(),['z-old','m-middle','a-new'])
  const filter=sut.document.querySelector('[data-filter=closed]');await filter.onclick()
  assert.deepEqual(order(),['z-old','m-middle','a-new'])
})

test('review-fix import displays change requests and keeps the operator goal and profile',async t=>{
  const sut=await makeSut(t,{commands:{'source.import':()=>({id:'import',items:[{provider:'github',kind:'pull',title:'PR',url:'https://github.com/org/repo/pull/1',reviews:[{state:'CHANGES_REQUESTED',author:'reviewer',body:'Handle retry failures',url:'https://github.com/org/repo/pull/1#review-1'},{kind:'inline',path:'src/retry.js',line:42,body:'Release the reservation'}],truncated:true}],errors:[]}),'git.prepare-imported-pr':()=>({id:'pr',digest:'digest'})}})
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const profile=sut.document.querySelector('[name=profile]');profile.value='review-fix';profile.onchange()
  sut.document.querySelector('[name=goal]').value='Fix the requested retries only'
  sut.document.querySelector('[name=url]').value='https://github.com/org/repo/pull/1'
  await sut.click('Importar informações dos links')
  assert.equal(profile.value,'review-fix')
  assert.equal(sut.document.querySelector('[name=goal]').value,'Fix the requested retries only')
  const text=sut.document.querySelector('#dialog-content').textContent
  assert.match(text,/2 comentários e avaliações importados · 1 avaliações com alterações solicitadas/)
  assert.match(text,/Alterações solicitadas · reviewer/)
  assert.match(text,/src\/retry.js:42/)
  assert.match(text,/Importação parcial/)
  await sut.click('Criar atividade')
  const input=sut.calls.find(call=>call.command==='task.create').input
  assert.equal(input.profile,'review-fix');assert.equal(input.sourceImportId,'import')
  assert.equal(sut.calls.some(call=>call.command==='task.start'),false)
})


test('Git progress shows transfer percentages and cannot replace a completed SHA confirmation',async t=>{
  let finish,finishProgress
  const prepared={id:'prepared',digest:'digest',baseBranch:'develop',headBranch:'develop',baseSha:'12'.repeat(20),headSha:'34'.repeat(20)}
  const sut=await makeSut(t,{commands:{
    'git.prepare':()=>new Promise(resolve=>{finish=resolve}),
    'git.prepare-progress':()=>new Promise(resolve=>{finishProgress=resolve}),
    'task.base-preview':input=>{
      assert.equal(input.gitSnapshotId,prepared.id);assert.equal(input.gitSnapshotDigest,prepared.digest)
      return {origin:'remote',remoteName:'origin',profile:input.profile,baseRef:prepared.baseBranch,headRef:prepared.headBranch,
        baseSha:prepared.baseSha,headSha:prepared.headSha,expectedBranch:prepared.baseBranch,conflicts:[],digest:'base-choice-digest'}
    },
  }})
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const pending=sut.click('Usar esta branch')
  assert.match(sut.document.querySelector('dialog [role=status]').textContent,/Reaproveitando objetos/)
  const poll=sut.timers.at(-1)()
  finishProgress({phase:'receiving',percent:42,elapsedSeconds:3});await poll
  assert.match(sut.document.querySelector('dialog [role=status]').textContent,/Recebendo objetos · 42% · 3 s/)
  const latePoll=sut.timers.at(-1)()
  finish(prepared)
  await pending
  finishProgress({phase:'receiving',percent:80,elapsedSeconds:4});await latePoll
  assert.ok(sut.document.querySelector('dialog [role=status]').textContent.includes(prepared.headSha))
  assert.ok(!sut.document.querySelector('dialog [role=status]').textContent.includes('80%'))
  const count=sut.calls.length;await sut.timers.at(-1)();assert.equal(sut.calls.length,count)
})

test('editing the branch suppresses old progress and prevents an old fetch from confirming it',async t=>{
  let finish
  const sut=await makeSut(t,{commands:{'git.prepare':()=>new Promise(resolve=>{finish=resolve}),'git.prepare-progress':()=>({phase:'receiving',percent:50,elapsedSeconds:2})}})
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  const pending=sut.click('Usar esta branch'),poll=sut.timers.at(-1)
  const branch=sut.document.querySelector('[name=quickBranch]');branch.value='another';branch.oninput()
  const count=sut.calls.length;await poll();assert.equal(sut.calls.length,count)
  finish({id:'old',digest:'old',baseBranch:'develop',headBranch:'develop',baseSha:'old-base',headSha:'old-head'});await pending
  assert.ok(!sut.document.querySelector('dialog [role=status]').textContent.includes('old-head'))
})

test('selecting an existing Git worktree uses that environment for the new activity',async t=>{
  const candidate={path:'/fixture/.worktrees/existing',branch:'feature/existing',head:'abcd12345678'}
  const sut=await makeSut(t,{commands:{'workspace.existing':()=>[candidate],'workspace.register':()=>({...candidate,id:'registered'})}})
  sut.state.projects[0].worktree={}
  await sut.navigate('tasks');await sut.click('Nova funcionalidade')
  await sut.click('Selecionar worktree existente');await sut.click('Usar worktree selecionada')
  sut.document.querySelector('[name=goal]').value='Implement in selected checkout'
  await sut.click('Criar atividade')
  const input=sut.calls.find(item=>item.command==='task.create').input
  assert.equal(input.workspaceId,'registered');assert.equal(input.createWorkspace,false)
})

test('transferring displays the selected destination and sends its exact approval digest',async t=>{
  const target={path:'/fixture/target',branch:'feature/target',head:'abc123'}
  const sut=await makeSut(t,{commands:{
    'workspace.existing':()=>[target],
    'proposal.transfer-preview':()=>({source:{path:'/fixture/src',branch:'review/source',head:'def456'},target,changes:[{path:'file.txt',before:'old',after:'new'}],digest:'transfer-digest'}),
    'proposal.transfer':()=>({status:'applied',target})
  }})
  Object.assign(sut.task,{status:'ready_for_manual_review',stage:'done',target:'workspace'})
  Object.assign(sut.proposal,{projectId:'project',status:'applied'})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade');await sut.click('Transferir para outra worktree')
  await sut.click('Conferir origem, destino e diff')
  assert.match(sut.document.querySelector('#dialog').textContent,/feature\/target · abc123/)
  await sut.click('Aprovar e transferir')
  const input=sut.calls.find(item=>item.command==='proposal.transfer').input
  assert.equal(input.path,target.path);assert.equal(input.digest,'transfer-digest')
})

for(const locale of ['pt-BR','en'])test('one live progress line follows action, notice and removal in '+locale,async t=>{
  const en=locale==='en'
  const at=new Date().toISOString()
  let progress={startedAt:at,lastAction:{kind:'command_execution',phase:'completed',file:'FirstFixture.js',at}}
  const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
    'task.progress':()=>({status:'running',stage:'execute',attempts:2,tokens:10,progress})
  }})
  Object.assign(sut.task,{status:'running',progress});sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click(en?'Open activity':'Abrir atividade')
  const dialog=sut.document.querySelector('#dialog')
  const line=dialog.querySelector('#live-task-progress')
  const text=()=>dialog.querySelector('[data-next-action]').textContent
  assert.equal(text().split('FirstFixture.js').length-1,1)
  const draft=sut.document.createElement('textarea')
  line.after(draft);draft.value='Keep this draft';draft.dispatchEvent(new sut.dom.window.Event('input',{bubbles:true}))
  progress={...progress,lastAction:{...progress.lastAction,file:'SecondFixture.js'}}
  await sut.timers[0]()
  assert.doesNotMatch(text(),/FirstFixture/)
  assert.equal(text().split('SecondFixture.js').length-1,1)
  progress={...progress,providerNotice:'capacity'}
  await sut.timers[0]()
  assert.match(line.textContent,en?/insufficient capacity/:/falta de capacidade/)
  assert.doesNotMatch(text(),/Waiting for the worker|Aguardando retorno do executor/)
  progress=null
  await sut.timers[0]()
  assert.equal(line.textContent,'')
  assert.doesNotMatch(text(),/SecondFixture|insufficient capacity|falta de capacidade/)
  assert.equal(dialog.querySelectorAll('#live-task-progress').length,1)
  assert.equal(draft.isConnected,true)
  assert.equal(draft.value,'Keep this draft')
})

for(const locale of ['pt-BR','en'])for(const [stage,mode,budget] of [
  ['execute','absent',undefined],
  ['remediate','absent',{remediationEstimate:null}],
  ['remediate','legacy',{remediationEstimate:{projectedAttempts:12}}],
  ['remediate','modern',{remediationEstimate:{projectedAttempts:12},projection:{
    rows:[{stage:'review',provider:'codex',conditional:false,sample:null}],used:{},rounds:1,countedTokens:10
  }}]
])test(stage+' approval progress keeps one translated file count with '+mode+' estimates in '+locale,async t=>{
  const en=locale==='en'
  let progress
  const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
    'task.inspect':()=>({task:sut.task,proposals:[sut.proposal],events:[],instructions:{source:'Fixture'},budget}),
    'task.progress':()=>({status:'awaiting_changes_approval',stage,attempts:2,tokens:10,progress})
  }})
  sut.task.stage=stage
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click(en?'Review changes':'Revisar alterações')
  const panel=sut.document.querySelector('#dialog [data-next-action]')
  const line=panel.querySelector('#live-task-progress')
  const draft=panel.querySelector('[name=proposalNote]')
  draft.value='Keep this decision draft'
  draft.dispatchEvent(new sut.dom.window.Event('input',{bubbles:true}))
  const legacy=en?'Projected cumulative attempts':'Tentativas acumuladas previstas'
  const assertProgress=files=>{
    assert.equal(panel.querySelectorAll('#live-task-progress').length,1)
    assert.equal(panel.textContent.split(legacy).length-1,mode==='legacy'?1:0)
    assert.equal(panel.textContent.includes(legacy+' 12'),mode==='legacy')
    const projection=panel.querySelector('[data-stage-projection]')
    assert.equal(Boolean(projection),mode==='modern')
    if(projection)assert.ok(projection.textContent.includes(en?'Cumulative attempts 3 /':'Tentativas acumuladas 3 /'))
    assert.equal(draft.isConnected,true)
    assert.equal(draft.value,'Keep this decision draft')
    assert.equal(line.textContent,(en?'Diff ready for approval · ':'Diff pronto para aprovação · ')+files)
    assert.equal(panel.textContent.match(/Diff ready for approval|Diff pronto para aprovação/g)?.length,1)
  }
  assertProgress(en?'1 file':'1 arquivo')
  await sut.timers[0]()
  assertProgress(en?'1 file':'1 arquivo')
  progress={pendingFiles:2}
  await sut.timers[0]()
  assertProgress(en?'2 files':'2 arquivos')
  assert.equal(sut.calls.some(call=>['proposal.decide','proposal.revise','task.budget','task.start','findings.select'].includes(call.command)),false)
})

test('running card and dialog distinguish an observed action from time awaiting the executor',async t=>{
  const now=Date.now()
  const progress={startedAt:new Date(now-25*60000).toISOString(),limitMinutes:45,lastAction:{kind:'command_execution',phase:'completed',file:'DeleteCampaignsService.ts',at:new Date(now-22*60000).toISOString()}}
  const sut=await makeSut(t,{commands:{'task.progress':()=>({status:'running',stage:'execute',attempts:2,tokens:10,progress:{...progress,providerNotice:'capacity'}})}})
  Object.assign(sut.task,{status:'running',stage:'execute',progress});sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  const line=sut.document.querySelector('.activity-next').textContent
  assert.match(line,/Aguardando retorno do executor/);assert.match(line,/Consultou DeleteCampaignsService.ts há 22 min/);assert.match(line,/25 min de 45 min/)
  await sut.click('Abrir atividade');await sut.timers[0]()
  assert.match(sut.document.querySelector('#live-task-progress').textContent,/falta de capacidade/)
  assert.equal(sut.calls.some(c=>['task.start','task.stop'].includes(c.command)),false)
})

test('comment excerpt is previewed before creating the activity', async t => {
  const url = 'https://fixture.atlassian.net/browse/TEST-42?focusedCommentId=12'
  const sut = await makeSut(t, {commands:{'source.import': () => ({id:'import', items:[{provider:'jira', url, body:'Return the flag.'}], errors:[]})}})
  await sut.navigate('tasks')
  await sut.click('Nova funcionalidade')
  const links = sut.document.querySelector('[name=url]')
  links.value = url
  links.oninput()
  sut.document.querySelector('[name=commentExcerpt]').value = 'Return the flag.'
  await sut.click('Importar informações dos links')
  assert.deepEqual(sut.calls.find(call => call.command === 'source.import').input.links, [{url, excerpt:'Return the flag.'}])
  assert.match(sut.document.querySelector('#dialog-content').textContent, /Return the flag/)
  assert.ok(!sut.calls.some(call => call.command === 'task.create'))
})

test('hunk selection keeps the omitted CRLF text and never applies the revised proposal', async t => {
  const sut = await makeSut(t, {commands:{
    'proposal.hunks': () => [{path:'file.txt',hunks:[
      {beforeStart:0,removed:1,afterStart:0,added:1},{beforeStart:2,removed:1,afterStart:2,added:1},
    ]},{path:'empty',wholeFile:true}],
  }})
  sut.proposal.changes=[{path:'file.txt',before:'one\r\nkeep\r\nthree',after:'ONE\r\nkeep\r\nTHREE'},{path:'empty',before:null,after:''}]
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Revisar alterações');await sut.click('Revisar por trecho')
  const boxes=sut.document.querySelectorAll('#dialog-content input[type=checkbox]')
  boxes[0].checked=false;boxes[2].checked=false;boxes[0].onchange()
  sut.document.querySelector('[name=outsideScope]').checked=true
  sut.document.querySelector('[name=note]').value='Only the last edit'
  await sut.click('Salvar seleção para aprovação')
  const request=sut.calls.find(call=>call.command==='proposal.revise')
  assert.equal(request.input.digest,sut.proposal.digest)
  assert.equal(request.input.outsideScope,true)
  assert.deepEqual(request.input.changes,[{path:'file.txt',content:'one\r\nkeep\r\nTHREE'}])
  assert.equal(sut.calls.some(call=>call.command==='proposal.decide'),false)
})

test('the primary question action binds a plan revision to the answered checkpoint', async t => {
  const sut = await makeSut(t,{commands:{'task.revise-plan': () => ({})}})
  Object.assign(sut.task,{target:'workspace',status:'awaiting_answers',questions:['Authorize contract changes?'],plan:{digest:'old-plan',paths:[]},
    questionCheckpoints:[{id:'scope',text:'Authorize contract changes?',status:'open',baseline:sut.task.baseline}]})
  sut.state.tasks=[sut.task];await sut.navigate('tasks');await sut.click('Abrir atividade')
  sut.document.querySelector('[name=answer-0]').value='Include approved path'
  await sut.click('Responder e revisar plano')
  assert.deepEqual(sut.calls.find(call=>call.command==='task.revise-plan').input,{
    taskId:'task',digest:'old-plan',questionId:'scope',note:'Include approved path',continue:true,
  })
})

test('a continuation shows current validation separately from historical evidence', async t => {
  let sut
  sut=await makeSut(t,{commands:{'task.inspect':() => ({
    task:sut.task,proposals:[],events:[],instructions:{source:'fixture'},delivery:{
      activities:[{id:'task',title:'Earlier task',stage:'quality',status:'failed',applied:1},{id:'child',parentTaskId:'task',title:'Follow-up',status:'completed',applied:1}],
      approvedPlans:2,applied:2,revised:1,
    },
  })}})
  Object.assign(sut.task,{target:'workspace',status:'failed',validationEvidence:[
    {digest:'old',category:'integration',status:'passed',reference:'stale-run'},
    {digest:sut.task.baseline,category:'unit',status:'failed',reference:'current-run'},
  ]})
  sut.state.tasks=[sut.task];await sut.navigate('tasks');await sut.click('Abrir atividade')
  const action=sut.document.querySelector('[data-next-action]').textContent
  assert.match(action,/Continuação: Follow-up/)
  assert.match(action,/unit · Falhou · current-run/)
  assert.doesNotMatch(action,/stale-run/)
})

test('editing a local project displays saved requirements and submits their replacements', async t => {
  const sut = await makeSut(t, { commands: { 'project.save': input => input } })
  Object.assign(sut.state.projects[0], {
    instructionPaths: ['AGENTS.md', 'RTK.md'], requiredInstructionPaths: ['AGENTS.md', 'RTK.md'],
  })
  await sut.navigate('projects')
  await sut.click('Configurar')
  const dialog = sut.document.querySelector('dialog')
  const required = dialog.querySelector('[name=requiredInstructionPaths]')
  assert.equal(required.value, 'AGENTS.md\nRTK.md')
  dialog.querySelector('[name=entry]').value = 'CLAUDE.md'
  dialog.querySelector('[name=paths]').value = 'CLAUDE.md'
  required.value = 'CLAUDE.md'
  await sut.click('Salvar projeto')
  const { input } = sut.calls.find(call => call.command === 'project.save')
  assert.equal(input.id, sut.state.projects[0].id)
  assert.equal(input.entryInstruction, 'CLAUDE.md')
  assert.deepEqual(input.instructionPaths, ['CLAUDE.md'])
  assert.deepEqual(input.requiredInstructionPaths, ['CLAUDE.md'])
})

test('local instruction source is directly selectable and saves the chosen folder', async t => {
  const sut = await makeSut(t, { commands: { 'project.save': input => input } })
  await sut.navigate('projects')
  await sut.click('Adicionar projeto')
  const dialog = sut.document.querySelector('dialog')
  const local = [...dialog.querySelectorAll('button')].find(node => node.textContent === 'Usar arquivos de uma pasta local')
  assert.equal(local.closest('details'), null)
  dialog.querySelector('[name=repository]').value = '/fixture/repo'
  await sut.click('Usar arquivos de uma pasta local')
  dialog.querySelector('[name=instructions]').value = '/fixture/instructions'
  await sut.click('Salvar projeto')
  const { input } = sut.calls.find(call => call.command === 'project.save')
  assert.equal(input.repository, '/fixture/repo')
  assert.equal(input.instructionsRoot, '/fixture/instructions')
  assert.equal(input.instructionsRef, undefined)
  assert.deepEqual(input.instructionPaths, defaultInstructionPaths)
})

test('preparation topic selection reaches task creation only in the onboarding flow', async t => {
  const sut = await makeSut(t,{commands:{'project.hooks-preview':()=>({digest:null})}})
  await sut.navigate('tasks')
  await sut.click('Preparar projeto')
  const picker = sut.document.querySelector('[name=preparationMode]')
  assert.equal(picker.parentElement.hidden, false)
  assert.equal(sut.document.querySelector('[name=prepareAgentHooks]').checked,true)
  const wrapper=sut.document.querySelector('[name=prepareWorktreeWrapper]')
  assert.equal(wrapper.checked,false)
  wrapper.checked=true
  picker.value = 'testing'
  sut.document.querySelector('[name=goal]').value = 'Verificar as convenções de testes.'
  await sut.click('Criar atividade')
  const input=sut.calls.find(call => call.command === 'task.create').input
  assert.equal(input.prepareWorktreeWrapper,true)
  assert.equal(input.preparationMode,'testing')
  assert.equal(input.prepareAgentHooks,true)
  await sut.navigate('tasks')
  await sut.click('Nova funcionalidade')
  assert.equal(sut.document.querySelector('[name=preparationMode]').parentElement.hidden, true)
})

test('project preparation reuses the hooks already available in the selected source',async t=>{
  const sut=await makeSut(t,{commands:{'project.hooks-preview':()=>({digest:'existing-package'})}})
  await sut.navigate('tasks')
  await sut.click('Preparar projeto')
  sut.document.querySelector('[name=goal]').value='Preparar o projeto.'
  await sut.click('Criar atividade')
  assert.equal(sut.calls.find(call=>call.command==='task.create').input.prepareAgentHooks,false)
})

test('activity creation defaults to project routing at the standard tier', async t => {
  const sut = await makeSut(t)
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  sut.document.querySelector('[name=goal]').value = 'Bounded feature'
  const tier = sut.document.querySelector('[name=activityServiceTier]')
  assert.equal(tier.value,'')
  assert.equal(tier.selectedOptions[0].textContent,'Herdar velocidade')
  await sut.click('Buscar base e conferir SHAs');await sut.click('Criar atividade')
  assert.deepEqual(sut.calls.find(call=>call.command==='task.create').input.activityModel,{})
})

test('activity speed updates the English provider preview and round trips through the editor', async t=>{
  const sut=await makeSut(t,{commands:{'task.model':({activityModel})=>{
    sut.task.project={...sut.task.project,activityModel:{...activityModel,serviceTierConfigured:true}}
    return sut.task
  }}})
  const project = sut.state.projects[0]
  project.stageModels = { execute: { model: 'fixture-model', reasoning: 'low' } }
  project.modelPreviews = { yellow: modelPreview(project, 'yellow') }
  await sut.navigate('tasks');await sut.click('EN');await sut.click('New feature')
  const tier=sut.document.querySelector('[name=activityServiceTier]')
  assert.equal(tier.selectedOptions[0].textContent,'Inherit speed')
  tier.value='fast';tier.onchange()
  const preview=sut.document.querySelector('[data-model-preview]')
  assert.match(preview.textContent,/Codex speed/)
  assert.match(preview.textContent,/Fast/)
  const provider=sut.document.querySelector('[name=provider-execute]')
  const stageProviders=provider.closest('details')
  const routingPanel=stageProviders.parentElement
  routingPanel.open=true
  stageProviders.open=true
  provider.value='claude';provider.onchange()
  assert.equal(routingPanel.open,true)
  assert.equal(stageProviders.open,true)
  assert.match(preview.textContent,/Not applied · Fast/)
  const execute = [...preview.querySelectorAll('tr')].find(row => row.cells[0].textContent === 'Implementation')
  assert.ok(execute)
  assert.deepEqual([...execute.cells].slice(1, 4).map(cell => cell.textContent), ['fixture-model', 'low', 'Not applied · Fast'])
  sut.document.querySelector('[name=goal]').value='Bounded feature'
  await sut.click('Fetch base and review commits');await sut.click('Create activity')
  assert.deepEqual(sut.calls.find(call=>call.command==='task.create').input.activityModel,{serviceTier:'fast'})
  const editor=sut.document.querySelector('[name=activityServiceTier]')
  editor.value='default';editor.onchange()
  await sut.click('Save activity settings')
  assert.deepEqual(sut.calls.find(call=>call.command==='task.model').input.activityModel,{serviceTier:'default'})
  assert.equal(sut.document.querySelector('[name=activityServiceTier]').value,'default')
})

test('the activity editor reads and clears a pending speed selection', async t => {
  let scheduledModel = { serviceTier: 'fast' }
  const sut = await makeSut(t, { commands: {
    'task.inspect': () => ({ task: sut.task, scheduledModel, proposals: [], events: [], instructions: { source: '/fixture' } }),
    'task.model': ({ activityModel }) => { scheduledModel = activityModel; return sut.task },
  } })
  sut.task.status = 'queued'
  sut.task.project = { ...sut.task.project, activityModel: { serviceTier: 'default', serviceTierConfigured: true } }
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks'); await sut.click('Abrir atividade')
  const tier = () => sut.document.querySelector('[name=activityServiceTier]')
  assert.equal(tier().value, 'fast')
  assert.match(sut.document.querySelector('dialog').textContent, /Velocidade agendada · Fast/)
  tier().value = ''; tier().onchange()
  await sut.click('Salvar configuração da atividade')
  assert.deepEqual(sut.calls.find(call => call.command === 'task.model').input.activityModel, {})
  assert.equal(tier().value, '')
  assert.match(sut.document.querySelector('dialog').textContent, /Velocidade agendada · Herdar velocidade/)
})

test('custom activity creation previews the model, effort and speed of each selected step', async t => {
  const sut = await makeSut(t)
  const project = sut.state.projects[0]
  const stage = 'skill:fixture'
  project.customActivities = [{ id: 'fixture-flow', label: 'Fixture flow', target: 'read', steps: [
    { stage, label: 'Fixture Codex', provider: 'codex', model: 'gpt-6.2-astra', reasoning: 'high' },
    { stage, label: 'Fixture Claude', provider: 'claude', model: 'sonnet', reasoning: 'low' },
    { stage: 'answer', label: 'Fixture answer', model: 'gemini-4-neon-medium', reasoning: 'high' },
  ] }]
  project.stageServiceTierConfigured = true
  project.stageModels = {
    [stage]: { model: 'gpt-6.2-sol', reasoning: 'medium', serviceTier: 'fast' },
    answer: { model: 'gpt-6.2-sol', serviceTier: 'fast' },
  }
  project.modelPreviews = { yellow: modelPreview(project, 'yellow') }
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  const selectedProfile = sut.document.querySelector('[name=profile]')
  selectedProfile.value = 'custom:fixture-flow'; await selectedProfile.onchange()
  const rows = () => [...sut.document.querySelectorAll('[data-model-preview] tr')].slice(1)
    .map(row => [...row.cells].slice(0, 4).map(cell => cell.textContent))
  assert.deepEqual(rows(), [
    ['Fixture Codex', 'gpt-6.2-astra', 'high', 'Fast'],
    ['Fixture Claude', 'sonnet', 'low', 'Não aplicado · Fast'],
    ['Fixture answer', 'gpt-6.2-sol', 'medium', 'Fast'],
  ])

  const provider = sut.document.querySelector('[name=provider-answer]')
  provider.value = 'gemini'; provider.onchange()
  const tier = sut.document.querySelector('[name=activityServiceTier]')
  tier.value = 'default'; tier.onchange()
  const model = sut.document.querySelector('[name=activityModel]')
  model.value = 'gpt-6.2-sol'; model.oninput()
  const effort = [...model.parentElement.parentElement.querySelectorAll('select')]
    .find(select => [...select.options].some(option => option.value === 'ultra'))
  effort.value = 'medium'; effort.onchange()
  assert.deepEqual(rows(), [
    ['Fixture Codex', 'gpt-6.2-sol', 'medium', 'Padrão do Codex'],
    ['Fixture Claude', 'sonnet', 'low', 'Não aplicado · Padrão do Codex'],
    ['Fixture answer', 'gemini-4-neon-medium', 'high', 'Não aplicado · Padrão do Codex'],
  ])
})

test('explicit flow review preview follows project model ownership when routing is discarded and restored', async t => {
  for (const [model, expected] of [['qwen3-coder', 'qwen3-coder'], ['organization/model:tag', null]]) {
    const sut = await makeSut(t)
    const project = sut.state.projects[0]
    project.model = model
    const route = { mode: 'mixed', defaultProvider: 'openai-compatible', stages: {
      review: { provider: 'claude', model: 'opus' },
    } }
    sut.state.factoryRouting = route
    const policy = input => providerPolicy(null, input, route)
    project.modelPreviews = { yellow: modelPreview({ ...project, providerPolicy: policy({}) }, 'yellow') }
    await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
    const review = () => [...sut.document.querySelectorAll('[data-model-preview] tr')]
      .find(row => row.cells[0].textContent === 'Code review')
    const flow = [...sut.document.querySelectorAll('select')].find(node => node.parentElement.textContent.includes('Executor do fluxo'))
    const stage = sut.document.querySelector('[name=provider-review]')
    assert.equal(review().cells[1].textContent, 'opus')
    stage.value = 'gemini'; stage.onchange()
    assert.equal(review().cells[5].textContent, 'gemini')
    assert.equal(review().cells[1].textContent, 'Decidido pelo executor')
    flow.value = 'openai-compatible'; flow.onchange()
    stage.value = 'claude'; stage.onchange()
    const input = { provider: flow.value, stageProviders: { review: stage.value } }
    const runtime = stagePolicy({ ...project, providerPolicy: policy(input) }, 'review', 'yellow')
    assert.equal(runtime.provider, 'claude')
    assert.equal(runtime.model, expected)
    assert.equal(review().cells[5].textContent, runtime.provider)
    assert.equal(review().cells[1].textContent, runtime.model ?? 'Decidido pelo executor')
    flow.value = ''; flow.onchange()
    assert.equal(review().cells[1].textContent, 'opus')
  }
})

test('stage preview restores the primary model while an explicit flow bypasses it', async t => {
  const sut = await makeSut(t)
  const project = sut.state.projects[0]
  const primary = { provider: 'gemini', model: 'fixture-main', reasoning: null }
  const review = { provider: 'claude', model: 'opus', reasoning: 'low' }
  sut.state.factoryRouting = { mode: 'mixed', defaultProvider: 'gemini', defaultModel: primary.model, stages: { review } }
  project.modelPreviews = { yellow: modelPreview({ ...project, providerPolicy: {
    provider: 'gemini', primary, stages: { review: 'claude' }, stageDefaults: { review },
  } }, 'yellow') }
  await sut.navigate('tasks'); await sut.click('Nova funcionalidade')
  const model = () => [...sut.document.querySelectorAll('[data-model-preview] tr')]
    .find(row => row.cells[0].textContent === 'Code review').cells[1].textContent
  const stage = sut.document.querySelector('[name=provider-review]')
  assert.equal(model(), 'opus')
  stage.value = 'gemini'; stage.onchange()
  assert.equal(model(), 'fixture-main')
  const flow = [...sut.document.querySelectorAll('select')].find(node => node.parentElement.textContent.includes('Executor do fluxo'))
  flow.value = 'gemini'; flow.onchange()
  assert.equal(model(), 'Decidido pelo executor')
})

test('continuation speed preview and submission use the parent provider policy', async t => {
  const frozenRoute = { provider: 'claude', model: 'sonnet', reasoning: 'high' }
  const activeRoute = { ...frozenRoute, reasoning: 'low' }
  const parentPolicy = {
    provider: 'claude', stages: { execute: 'claude', review: 'codex' },
    stageDefaults: { execute: frozenRoute }, localModel: 'organization/first:tag',
  }
  const sut = await makeSut(t, { commands: {
    'task.continuation-model-previews': () => ({
      yellow: modelPreview({ ...sut.state.projects[0], providerPolicy: parentPolicy }, 'yellow', undefined, undefined,
        { provider: 'claude', stages: {}, localModel: 'organization/second:tag' }),
    }),
  } })
  const project = sut.state.projects[0]
  sut.state.factoryRouting = { defaultProvider: 'codex', stages: { execute: activeRoute } }
  project.modelPreviews = { yellow: modelPreview({ ...project, providerPolicy: {
    provider: 'codex', stages: { execute: 'claude' }, stageDefaults: { execute: activeRoute },
  } }, 'yellow') }
  sut.task.project = { ...project, providerPolicy: parentPolicy }
  sut.task.workspaceId = 'workspace'
  const { project: _, ...card } = sut.task
  sut.state.tasks = [card]
  sut.state.workspaces = [{ id: 'workspace', projectId: project.id, path: '/fixture/workspace' }]
  await sut.navigate('tasks')
  await sut.click('Revisar alterações')
  await sut.click('Criar continuação')

  const tier = sut.document.querySelector('[name=activityServiceTier]')
  tier.value = 'fast'; tier.onchange()
  const runtime = label => {
    const row = [...sut.document.querySelectorAll('[data-model-preview] tr')].find(row => row.cells[0].textContent === label)
    return [...row.cells].slice(1, 4).map(cell => cell.textContent)
  }
  assert.deepEqual(sut.calls.filter(call => call.command === 'task.continuation-model-previews').map(call => call.input),
    [{ id: card.id, projectId: project.id }])
  assert.deepEqual(runtime('Implementação'), ['sonnet', 'high', 'Não aplicado · Fast'])
  assert.equal(runtime('Code review')[2], 'Fast')

  const provider = sut.document.querySelector('[name=provider-execute]')
  provider.value = 'openai-compatible'; provider.onchange()
  assert.equal(runtime('Implementação')[0], 'organization/second:tag')
  provider.value = 'codex'; provider.onchange()
  assert.equal(runtime('Implementação')[2], 'Fast')
  provider.value = 'claude'; provider.onchange()
  assert.deepEqual(runtime('Implementação'), ['Decidido pelo executor', 'default', 'Não aplicado · Fast'])
  provider.value = ''; provider.onchange()
  assert.deepEqual(runtime('Implementação'), ['sonnet', 'high', 'Não aplicado · Fast'])
  assert.equal(runtime('Code review')[2], 'Fast')

  await sut.click('Criar atividade')
  const { input } = sut.calls.find(call => call.command === 'task.create')
  assert.equal(input.parentTaskId, card.id)
  assert.equal(Object.hasOwn(input, 'provider'), false)
  assert.equal(Object.hasOwn(input, 'stageProviders'), false)
  assert.deepEqual(input.activityModel, { serviceTier: 'fast' })
})

test('a desktop notification opens the named activity in its project', async t=>{
  const task={id:'finished',projectId:'other',title:'Completed review',status:'completed'}
  const sut=await makeSut(t,{url:'http://127.0.0.1:4328/?activity=finished#tasks',state:{projects:[
    {id:'project',name:'Original project'},{id:'other',name:'Review project'}
  ],tasks:[task]}})
  assert.equal(sut.document.querySelector('#project').value,'other')
  assert.ok(sut.calls.some(call=>call.command==='task.inspect' && call.input.id==='finished'))
  assert.equal(sut.dom.window.location.search,'')
})

test('a question opened from an exported finding waits for submission and displays the scoped answer',async t=>{
  const f={rootCauseKey:'payload',title:'Payload changed',group:'pr',stages:['review'],evidence:['handler'],occurrences:[]}
  const report={complete:true,digest:'snapshot-report',verdict:'Ajustes necessários',questions:[],responses:[],findings:[f],findingGroups:{pr:'Problemas do PR'},stages:[{stage:'review',result:{}}],markdown:'Fixture'}
  const task={id:'reviewed',projectId:'project',profile:'code-review',target:'read',title:'Fixture',goal:'Review',stage:'done',status:'completed',stages:['review'],dependencies:[],results:[],proposalIds:[]}
  const sut=await makeSut(t,{url:'http://127.0.0.1:4328/?activity=reviewed&finding=payload&report=snapshot-report#question=Qual+impacto%3F',
    state:{tasks:[task]},commands:{'task.inspect':()=>({task,reviewReport:report,instructions:{source:'fixture',digest:'scope'},events:[],proposals:[]}),
      'review.ask-finding':input=>({question:input.question,answer:{shortAnswer:'Resposta contextual',evidence:['handler'],assumptions:[],unverified:[],recommendation:'Conferir contrato'}})}})
  const panel=sut.document.querySelector('[data-finding="payload"]')
  assert.equal(panel.open,true)
  assert.equal(panel.querySelector('textarea').value,'Qual impacto?')
  assert.equal(sut.calls.some(item=>item.command==='review.ask-finding'),false)
  await sut.click('Enviar pergunta ao Q&A')
  assert.deepEqual(sut.calls.find(item=>item.command==='review.ask-finding').input,{id:'reviewed',digest:'snapshot-report',finding:'payload',question:'Qual impacto?'})
  assert.match(panel.textContent,/Resposta contextual/)
})

for(const locale of ['pt-BR','en'])test('bound ownership holds require the current displayed scope in '+locale,async t=>{
  const en=locale==='en'
  const request=en?'Request changes':'Solicitar ajustes'
  const approve=en?'Approve scope and correct':'Aprovar escopo e corrigir'
  const message='Review the finding scope and file ownership before continuing.'
  let digest='stale'
  const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
    'findings.scope-preview':()=>({digest,added:[],routes:{remediate:[{title:'Fix implementation',path:'file.txt'}],documentation:[{title:'Fix guide',path:'README.md'}]}}),
    'findings.scope-approve':()=>({}),
    'task.findings':()=>({})
  }})
  const findings=['file.txt','README.md'].map((path,index)=>({id:'f'+index,title:'Correct '+path,severity:'required',repairPaths:[path],evidence:[path]}))
  Object.assign(sut.task,{stage:'quality',status:'awaiting_findings_decision',target:'workspace',autoConduct:true,delegateProposals:true,
    automaticHold:message,automaticHoldContext:{kind:'finding_scope',digest:'bound-scope',message},
    plan:{digest:'approved',approval:{digest:'approved'},paths:['file.txt','README.md'],documentation:{other:{paths:[]},openApi:{paths:[]}}},
    results:[{stage:'quality',baseline:sut.task.baseline,result:{findings}}]})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  const open=()=>sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
  const dialog=sut.document.querySelector('dialog')
  const decisions=()=>sut.calls.filter(call=>['findings.scope-approve','task.findings','findings.select'].includes(call.command))
  await open()
  await sut.click(request)
  assert.deepEqual(sut.calls.find(call=>call.command==='findings.scope-preview').input,{taskId:'task',ids:['f0','f1']})
  assert.match(dialog.querySelector('[data-action-error]').textContent,en?/scope changed/:/escopo da correção mudou/)
  assert.equal(dialog.querySelector('[name=reason]'),null)
  assert.deepEqual(decisions(),[])
  digest='bound-scope'
  await sut.click(request)
  assert.match(dialog.textContent,/bound-scope/)
  assert.match(dialog.textContent,/README\.md/)
  assert.match(dialog.textContent,/file\.txt/)
  dialog.close()
  assert.deepEqual(decisions(),[])
  await open()
  await sut.click(request)
  dialog.querySelector('[name=reason]').value='Confirm the displayed ownership'
  await sut.click(approve)
  assert.deepEqual(decisions(),[{command:'findings.scope-approve',input:{taskId:'task',ids:['f0','f1'],digest:'bound-scope',note:'Confirm the displayed ownership'}}])
  dialog.close()
  sut.task.automaticHold='Independent lint hold'
  await open()
  const previews=sut.calls.filter(call=>call.command==='findings.scope-preview').length
  dialog.querySelector('[name=findingNote]').value='Review the implementation separately'
  await sut.click(request)
  assert.equal(sut.calls.filter(call=>call.command==='findings.scope-preview').length,previews)
  assert.equal(decisions().at(-1).command,'task.findings')
  assert.equal(sut.task.automaticHold,'Independent lint hold')
})

for(const locale of ['pt-BR','en'])test('ownership recovery keeps optional findings out of the held selection in '+locale,async t=>{
  const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
    'findings.scope-preview':()=>({digest:'required-only',routes:{documentation:[{title:'Correct guide',path:'README.md'}]},added:[]})
  }})
  const message='Review ownership'
  const findings=[{id:'required',title:'Correct guide',severity:'required',repairPaths:['README.md'],evidence:['README.md']},
    {id:'optional',title:'Consider alternatives',severity:'optional',repairPaths:['file.txt'],evidence:['file.txt']}]
  Object.assign(sut.task,{stage:'review',status:'awaiting_findings_decision',target:'workspace',automaticHold:message,
    automaticHoldContext:{kind:'finding_scope',digest:'required-only',message},
    plan:{approval:{digest:'approved'},paths:['README.md','file.txt'],documentation:{other:{paths:[]}}},
    results:[{stage:'review',result:{findings}}]})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
  await sut.click(locale==='en'?'Review required correction scope':'Revisar escopo dos ajustes obrigatórios')
  assert.deepEqual(sut.calls.find(call=>call.command==='findings.scope-preview').input,{taskId:'task',ids:['required']})
  assert.equal(sut.calls.some(call=>['findings.scope-approve','task.findings','findings.select'].includes(call.command)),false)
})

for(const stage of ['quality','review','done'])for(const [owner,path] of [['openApi','api.yaml'],['other','guide.md']])
  test('external '+owner+' repairs use manual decisions at '+stage,async t=>{
    const sut=await makeSut(t,{commands:{'task.findings':()=>({}),'findings.select':()=>({})}})
    const findings=[{id:'mixed',rootCauseKey:'mixed',title:'Correct mixed files',severity:'required',
      repairPaths:['implementation.md',path],evidence:['ci/fixture','implementation.md',path]},
      {id:'separate',rootCauseKey:'separate',title:'Independent failure',severity:'required',
        repairPaths:['implementation.md'],evidence:['ci/fixture','implementation.md']}]
    const message='Previous review ownership hold'
    Object.assign(sut.task,{stage,status:'awaiting_findings_decision',target:'workspace',autoConduct:true,delegateProposals:true,
      automaticHold:message,automaticHoldContext:{kind:'finding_scope',digest:'previous',message},
      plan:{approval:{digest:'approved'},paths:['implementation.md',path],documentation:{[owner]:{paths:[path]}}},
      results:[{stage:'validation.failure',baseline:sut.task.baseline,result:{findings}}]})
    sut.state.tasks=[sut.task]
    await sut.navigate('tasks')
    await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
    const dialog=sut.document.querySelector('dialog')
    const decisions=()=>sut.calls.filter(call=>['task.findings','findings.select','findings.scope-preview','findings.scope-approve'].includes(call.command))
    assert.deepEqual(decisions(),[])
    dialog.querySelector('[name=findingNote]').value='Correct all approved files'
    await sut.click('Solicitar ajustes')
    assert.deepEqual(decisions(),[{command:'task.findings',input:{id:'task',decision:'remediate',note:'Correct all approved files'}}])
    dialog.querySelector('input[type=checkbox][value=mixed]').checked=true
    dialog.querySelector('[name=triage]').value='Correct only the mixed cause'
    await sut.click('Aplicar decisão aos selecionados')
    assert.deepEqual(decisions().slice(1),[{command:'findings.select',input:{taskId:'task',ids:['mixed'],decision:'remediate',note:'Correct only the mixed cause'}}])
    sut.task.findingDecisions=[{baseline:sut.task.baseline,ids:['separate'],decision:'accept'}]
    dialog.close()
    await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
    assert.equal(dialog.querySelector('input[type=checkbox][value=separate]'),null)
    dialog.querySelector('[name=findingNote]').value='Correct remaining files'
    await sut.click('Solicitar ajustes')
    assert.deepEqual(decisions().slice(2),[{command:'findings.select',input:{taskId:'task',ids:['mixed'],decision:'remediate',note:'Correct remaining files'}}])
    assert.equal(sut.task.results.at(-1).result.findings.length,2)
  })

for(const decision of ['accept','false_positive','out_of_scope'])test('partial '+decision+' keeps history and submits only the remaining cause',async t=>{
  const sut=await makeSut(t,{commands:{'findings.select':input=>{
    if(input.decision===decision)sut.task.findingDecisions.push({...input,baseline:sut.task.baseline})
    return sut.task
  }}})
  const findings=[
    {id:'guide',rootCauseKey:'guide',title:'Correct guide',severity:'required',repairPaths:['README.md'],evidence:['README.md']},
    {id:'api',rootCauseKey:'schema',title:'Correct schema',severity:'required',remediationSkill:'repo-openapi-docs',repairPaths:['api.yaml'],evidence:['api.yaml']},
    {id:'api',rootCauseKey:'schema',title:'Correct schema example',severity:'required',remediationSkill:'repo-openapi-docs',repairPaths:['api.yaml'],evidence:['api.yaml']}
  ]
  Object.assign(sut.task,{stage:'quality',status:'awaiting_findings_decision',target:'workspace',
    plan:{approval:{digest:'approved'},paths:['README.md','api.yaml'],documentation:{openApi:{paths:[]},other:{paths:[]}}},
    findingDecisions:[{baseline:'previous',ids:['guide'],decision:'accept'},{baseline:sut.task.baseline,ids:['guide'],decision:'remediate'}],
    results:[{stage:'quality',baseline:sut.task.baseline,result:{findings}}]})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
  const dialog=sut.document.querySelector('dialog')
  const schema=dialog.querySelector('input[type=checkbox][value=schema]')
  assert.ok(schema)
  schema.checked=true
  schema.closest('details').querySelector('select').value=decision
  dialog.querySelector('[name=triage]').value='Resolve the schema cause'
  await sut.click('Aplicar decisão aos selecionados')
  const selections=()=>sut.calls.filter(call=>call.command==='findings.select').map(call=>call.input)
  assert.deepEqual(selections(),[{taskId:'task',ids:['api'],decision,note:'Resolve the schema cause'}])
  assert.equal(dialog.querySelector('input[type=checkbox][value=schema]'),null)
  assert.ok(dialog.querySelector('input[type=checkbox][value=guide]'))
  assert.match(dialog.textContent,/Correct schema example/)
  assert.equal([...dialog.querySelectorAll('button')].some(node=>node.textContent==='Corrigir documentação OpenAPI'),false)
  dialog.querySelector('[name=findingNote]').value='Correct the remaining guide'
  await sut.click('Solicitar ajustes')
  assert.deepEqual(selections().at(-1),{taskId:'task',ids:['guide'],decision:'remediate',note:'Correct the remaining guide'})
  assert.equal(sut.calls.some(call=>['task.findings','findings.scope-preview','findings.scope-approve'].includes(call.command)),false)
  assert.equal(sut.task.results[0].result.findings.length,3)
})

test('partial triage uses a fresh scope digest for the remaining ownership mismatch',async t=>{
  const sut=await makeSut(t,{commands:{
    'findings.scope-preview':()=>({digest:'remaining-scope',added:[],routes:{openapi:[{title:'Correct schema',path:'api.yaml'}]}}),
    'findings.scope-approve':()=>({})
  }})
  const findings=[{id:'guide',rootCauseKey:'guide',title:'Guide',severity:'required',repairPaths:['README.md'],evidence:['README.md']},
    {id:'api',rootCauseKey:'schema',title:'Schema',severity:'required',remediationSkill:'repo-openapi-docs',repairPaths:['api.yaml'],evidence:['api.yaml']}]
  Object.assign(sut.task,{stage:'review',status:'awaiting_findings_decision',target:'workspace',
    automaticHold:'Review ownership',automaticHoldContext:{kind:'finding_scope',digest:'original-scope',message:'Review ownership'},
    plan:{approval:{digest:'approved'},paths:['README.md','api.yaml'],documentation:{openApi:{paths:[]},other:{paths:[]}}},
    findingDecisions:[{baseline:sut.task.baseline,ids:['guide'],decision:'accept'}],
    results:[{stage:'review',baseline:sut.task.baseline,result:{findings}}]})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  const dialog=sut.document.querySelector('dialog')
  const open=async()=>{
    await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
    dialog.querySelector('[name=findingNote]').value='Correct the remaining schema'
    await sut.click('Corrigir documentação OpenAPI')
  }
  await open()
  assert.match(dialog.textContent,/remaining-scope/)
  assert.deepEqual(sut.calls.find(call=>call.command==='findings.scope-preview').input,{taskId:'task',ids:['api']})
  dialog.close()
  assert.equal(sut.calls.some(call=>['task.findings','findings.select','findings.scope-approve'].includes(call.command)),false)
  await open()
  await sut.click('Aprovar escopo e corrigir')
  assert.deepEqual(sut.calls.find(call=>call.command==='findings.scope-approve').input,
    {taskId:'task',ids:['api'],digest:'remaining-scope',note:'Correct the remaining schema'})
  assert.equal(sut.task.automaticHoldContext.digest,'original-scope')
})

test('a changed triage invalidates the displayed collective decision before submission',async t=>{
  let operatorDigest='displayed'
  const sut=await makeSut(t,{commands:{'task.inspect':()=>({task:sut.task,operatorDigest,proposals:[],events:[],instructions:{source:'fixture',digest:'frozen'}})}})
  const findings=['first','second'].map(id=>({id,rootCauseKey:id,title:id,severity:'required',repairPaths:['file.txt'],evidence:['file.txt']}))
  Object.assign(sut.task,{stage:'quality',status:'awaiting_findings_decision',target:'workspace',
    plan:{approval:{digest:'approved'},paths:['file.txt']},results:[{stage:'quality',baseline:sut.task.baseline,result:{findings}}]})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
  const dialog=sut.document.querySelector('dialog')
  dialog.querySelector('[name=findingNote]').value='Review the displayed causes'
  sut.task.findingDecisions=[{baseline:sut.task.baseline,ids:['first'],decision:'out_of_scope'}]
  operatorDigest='changed'
  await sut.click('Solicitar ajustes')
  assert.match(dialog.querySelector('[data-action-error]').textContent,/atividade mudou/i)
  assert.equal(sut.calls.some(call=>['task.findings','findings.select','findings.scope-approve'].includes(call.command)),false)
  assert.equal(dialog.querySelector('[name=findingNote]').value,'Review the displayed causes')
})

for(const reserved of [false,true])test('OpenAPI selection checks each approved path without a hold, fully reserved='+reserved,async t=>{
  const paths=['owned.yaml','api.yaml']
  let digest='initial-scope'
  const sut=await makeSut(t,{commands:{
    'findings.scope-preview':()=>({digest,added:[],routes:{openapi:paths.map(path=>({title:'Correct schema',path}))}}),
    'findings.scope-approve':()=>({}),
    'findings.select':()=>({})
  }})
  const findings=[{id:'api',title:'Correct schema',severity:'required',remediationSkill:'repo-openapi-docs',repairPaths:paths,evidence:paths},
    {id:'code',title:'Correct implementation',severity:'required',remediationSkill:'repo-execute',repairPaths:['file.txt'],evidence:['file.txt']}]
  Object.assign(sut.task,{stage:'quality',status:'awaiting_findings_decision',target:'workspace',
    plan:{digest:'approved',approval:{digest:'approved'},paths:['file.txt',...paths],
      documentation:{openApi:{status:'required',paths:reserved?paths:[paths[0]]},other:{paths:[]}}},
    results:[{stage:'quality',baseline:sut.task.baseline,result:{findings}}]})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  const dialog=sut.document.querySelector('dialog')
  const open=()=>sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
  const decisions=()=>sut.calls.filter(call=>['findings.scope-approve','task.findings','findings.select'].includes(call.command))
  const selectApi=async()=>{
    await open()
    dialog.querySelector('[name=findingNote]').value='Correct the selected schema'
    await sut.click('Corrigir documentação OpenAPI')
  }
  await selectApi()
  if(reserved){
    assert.equal(sut.calls.some(call=>call.command==='findings.scope-preview'),false)
    assert.deepEqual(decisions(),[{command:'findings.select',input:{taskId:'task',ids:['api'],decision:'remediate',note:'Correct the selected schema'}}])
    return
  }
  assert.deepEqual(sut.calls.find(call=>call.command==='findings.scope-preview').input,{taskId:'task',ids:['api']})
  assert.match(dialog.textContent,/initial-scope/)
  assert.match(dialog.textContent,/api\.yaml/)
  assert.match(dialog.textContent,/owned\.yaml/)
  dialog.close()
  assert.deepEqual(decisions(),[])
  digest='api-scope'
  await selectApi()
  assert.match(dialog.textContent,/api-scope/)
  assert.doesNotMatch(dialog.textContent,/initial-scope/)
  assert.equal(dialog.querySelector('[name=reason]').value,'Correct the selected schema')
  await sut.click('Aprovar escopo e corrigir')
  assert.deepEqual(decisions(),[{command:'findings.scope-approve',input:{taskId:'task',ids:['api'],digest:'api-scope',note:'Correct the selected schema'}}])
})

test('review scope approval uses the displayed digest for the selected findings',async t=>{
  const sut=await makeSut(t,{commands:{
    'findings.scope-preview':()=>({digest:'reviewed-scope',routes:{documentation:[{title:'Restore procedure',path:'guide.md'}]},added:['guide.md']}),
    'findings.scope-approve':()=>({})
  }})
  Object.assign(sut.task,{stage:'review',status:'awaiting_findings_decision',target:'workspace',plan:{approval:{digest:'approved'},paths:['file.txt']},results:[{stage:'review',result:{findings:[{id:'finding',title:'Restore procedure',repairPaths:['guide.md'],severity:'required',evidence:['file.txt']}]}}]})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade');await sut.click('Solicitar ajustes')
  assert.ok(sut.document.querySelector('dialog').textContent.includes('guide.md'))
  assert.equal(sut.calls.some(call=>call.command==='findings.scope-approve'),false)
  sut.document.querySelector('[name=reason]').value='Approve the runbook correction'
  await sut.click('Aprovar escopo e corrigir')
  assert.deepEqual(sut.calls.find(call=>call.command==='findings.scope-approve').input,{taskId:'task',ids:['finding'],digest:'reviewed-scope',note:'Approve the runbook correction'})
})

test('generated artifact approval shows the actual bytes and keeps its generated path',async t=>{
  const sut=await makeSut(t,{commands:{
    'artifact.path-preview':input=>({...input,digest:'artifact-digest',content:'generated SQL'}),
    'artifact.path-approve':()=>({status:'awaiting_artifacts'})
  }})
  Object.assign(sut.task,{status:'awaiting_artifacts',target:'workspace',plan:{approval:{digest:'plan'},externalArtifacts:[{path:'reserved.sql'}]}})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click('Abrir atividade');await sut.click('Conferir arquivo gerado na worktree')
  sut.document.querySelector('[name=path]').value='actual.sql'
  sut.document.querySelector('[name=provenance]').value='generator'
  sut.document.querySelector('[name=reference]').value='job 10'
  await sut.click('Conferir conteúdo e caminho')
  assert.match(sut.document.querySelector('dialog').textContent,/generated SQL/)
  assert.equal(sut.calls.some(call=>call.command==='artifact.path-approve'),false)
  sut.document.querySelector('[name=note]').value='Approve generated contents'
  await sut.click('Aprovar e registrar geração')
  const approved=sut.calls.find(call=>call.command==='artifact.path-approve').input
  assert.equal(approved.path,'actual.sql');assert.equal(approved.reservedPath,'reserved.sql');assert.equal(approved.digest,'artifact-digest')
})

for(const outcome of ['registered','new','failed','closed','missing'])test('repository preparation waits for a current overview before switching projects: '+outcome,async t=>{
  let readOverview=()=>({projects:[],workspaces:[],tasks:[]})
  const sut=await makeSut(t,{commands:{overview:()=>readOverview(),'project.prepare':()=>({id:'other'})}})
  const other={...sut.state.projects[0],id:'other',name:'Other',repository:'/fixture/other'}
  const item=(id,projectId)=>({...sut.task,id,objectiveId:id,projectId,status:'draft',progress:null})
  sut.state.tasks=[item('first','project')]
  const registerOther=()=>{
    sut.state.projects.push(other)
    sut.state.tasks.push(item('second','other'),item('third','other'))
  }
  if(['registered','failed','closed'].includes(outcome))registerOther()
  readOverview=()=>sut.state
  await sut.navigate('projects')
  const picker=sut.document.querySelector('#project')
  picker.value='project'
  picker.onchange()
  const station=()=>sut.document.querySelector('#production-floor [data-station=implementation]')
  const assertOriginal=()=>{
    assert.equal(picker.value,'project')
    assert.equal(sut.dom.window.localStorage.getItem('engineer-project'),'project')
    assert.equal(sut.document.querySelector('.floor-heading p').textContent,'Fixture project')
    assert.equal(sut.document.querySelector('.project-card.selected').dataset.projectId,'project')
    assert.equal(station().querySelector('.bay-count').textContent,'1')
    assert.match(station().getAttribute('aria-label'),/Fixture project/)
  }
  await sut.click('Adicionar projeto')
  const dialog=sut.document.querySelector('#dialog')
  const repository=dialog.querySelector('[name=repository]')
  repository.value=other.repository
  const requested=Promise.withResolvers(),pending=Promise.withResolvers()
  readOverview=()=>{requested.resolve();return pending.promise}
  const preparation=sut.click('Preparar este repositório para a Factory')
  await requested.promise
  assertOriginal()
  assert.equal(dialog.querySelector('[name=repository]'),repository)
  assert.equal(dialog.querySelector('[name=profile]'),null)
  if(outcome==='closed')dialog.close()
  if(outcome==='new')registerOther()
  if(outcome==='failed')pending.reject(new Error('Overview unavailable'))
  else pending.resolve(sut.state)
  await preparation
  const success=['registered','new'].includes(outcome)
  if(success){
    assertOtherProjectSelected(sut,station(),sut.document.querySelector('[data-project-id=other] [data-select-project]'))
    assert.equal(dialog.open,true)
    assert.match(dialog.querySelector('h2').textContent,/Other/)
    assert.equal(dialog.querySelector('[name=profile]').value,'onboarding')
  }else{
    assertOriginal()
    assert.equal(dialog.open,outcome!=='closed')
    assert.equal(dialog.querySelector('[name=profile]'),null)
    if(dialog.open){
      assert.ok(dialog.querySelector('[data-action-error]'))
      assert.equal(repository.value,other.repository)
      if(outcome==='missing')assert.equal(sut.document.activeElement,repository)
    }else assert.equal(sut.document.querySelector('#notice').hidden,true)
  }
  if(dialog.open)dialog.close()
  await station().onclick()
  assert.deepEqual(displayedActivities(sut),success?['second','third']:['first'])
  assert.ok(sut.calls.every(call=>['overview','task.limits-preview','project.prepare'].includes(call.command)))
})

test('first-use button opens an onboarding request for the registered checkout', async t => {
  const sut = await makeSut(t,{commands:{'project.prepare':() => ({id:'project'})}})
  await sut.navigate('projects')
  await sut.click('Adicionar projeto')
  sut.document.querySelector('[name=repository]').value='/fixture/repository'
  await sut.click('Preparar este repositório para a Factory')
  assert.equal(sut.calls.find(call=>call.command==='project.prepare').input.repository,'/fixture/repository')
  assert.equal(sut.document.querySelector('dialog [name=profile]').value,'onboarding')
  assert.ok(!sut.calls.some(call=>['task.create','task.start'].includes(call.command)))
})

test('context generation in the skill picker returns artifacts without creating a task', async t => {
  const sut = await makeSut(t,{commands:{
    'project.skills':()=>[{name:'repo-agent-context',label:'Gerador de contexto',contextBuilder:{digest:'confirmed'}}],
    'skill.context-build':()=>({directory:'/fixture/results',files:[{name:'context-pack.md'}]})
  }})
  await sut.navigate('tasks')
  await sut.click('Nova funcionalidade')
  await sut.click('Escolher skill especializada')
  const picker=sut.document.querySelector('option[value="repo-agent-context"]').parentElement
  picker.value='repo-agent-context'
  picker.dispatchEvent(new sut.dom.window.Event('change',{bubbles:true}))
  await sut.click('Gerar contexto no checkout selecionado')
  const call=sut.calls.find(call=>call.command==='skill.context-build')
  assert.equal(call.input.digest,'confirmed')
  assert.equal(call.input.projectId,'project')
  assert.match(sut.document.querySelector('dialog').textContent,/context-pack.md/)
  assert.ok(!sut.calls.some(call=>call.command==='task.create'))
})

test('detail shortcuts reveal recorded evidence and preserve every handoff entry without deciding a proposal', async t => {
  const sut = await makeSut(t)
  sut.task.handoff = { pending: ['Verificar ordenação', 'Conferir cobertura', 'Verificar ordenação'] }
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks')
  await sut.click('Revisar alterações')
  const panel = sut.document.querySelector('.handoff-summary')
  assert.equal(panel.querySelectorAll('ul li').length, 2)
  assert.equal(panel.querySelectorAll('ol li').length, 3)
  assert.equal(panel.querySelector('details').open, false)
  await sut.click('Diff')
  assert.equal(sut.document.querySelector('.proposal .split').closest('details').open, true)
  assert.equal(sut.document.querySelector('.station[aria-current]').textContent, 'ImplementaçãoEtapa atual')
  assert.equal(sut.document.querySelector('.station-running'), null)
  assert.equal(sut.calls.some(call => call.command === 'proposal.decide'), false)
})

test('room motion defaults on for active work and preserves an explicit Cards choice', async t => {
  const sut = await makeSut(t)
  Object.assign(sut.task, { status: 'running', proposalIds: [] })
  sut.state.tasks = [sut.task]
  const roomToggle = () => sut.document.querySelector('[aria-controls=activity-list]')
  const sceneIsActive = () => !!sut.document.querySelector('.activity-scene .scene-light-plane')
  const openActivity = () => sut.click('Abrir atividade')
  const closeActivity = () => sut.document.querySelector('dialog').close()
  await sut.navigate('tasks')
  assert.equal(roomToggle().getAttribute('aria-pressed'), 'true')
  assert.equal(sut.document.querySelector('#activity-list').classList.contains('pixel-rooms'), true)
  assert.equal(sut.document.querySelector('#activity-list .scene-light-plane'), null)
  await openActivity()
  assert.equal(sceneIsActive(), true)
  closeActivity()

  await sut.click('Sala em pixel art')
  assert.equal(sut.dom.window.localStorage.getItem('engineer-factory-rooms'), 'false')
  await sut.navigate('projects')
  await sut.navigate('tasks')
  assert.equal(roomToggle().getAttribute('aria-pressed'), 'false')
  assert.equal(sut.document.querySelector('#activity-list').classList.contains('pixel-rooms'), false)
  await openActivity()
  assert.equal(sceneIsActive(), false)
  closeActivity()

  await sut.click('Sala em pixel art')
  assert.equal(roomToggle().getAttribute('aria-pressed'), 'true')
  await openActivity()
  assert.equal(sceneIsActive(), true)
  closeActivity()
  sut.task.status = 'failed'
  await sut.navigate('tasks')
  await openActivity()
  assert.equal(sceneIsActive(), false)
})

test('project recipe editing preserves other modes and never executes a check',async t=>{
  const sut = await makeSut(t,{commands:{'project.test-recipes':input=>input}})
  const isolated = {mode:'isolated',command:'node',args:['--test','{paths}']}
  const integration = {mode:'integration',command:'node',args:['integration.mjs'],pathPattern:'',prerequisites:'Fixture services',timeoutMs:120000}
  Object.assign(sut.state.projects[0],{testRecipes:{isolated,integration},testRecipesDigest:'original'})
  await sut.navigate('projects')
  await sut.click('Receitas de validação')
  const field = name => sut.document.querySelector('[name='+name+']')
  assert.equal(field('typecheckEnabled').checked,false)
  assert.equal(field('openapiCommand').disabled,true)
  field('typecheckEnabled').checked = true; field('typecheckEnabled').onchange()
  field('typecheckCommand').value = 'node'
  field('typecheckArgs').value = '["check types.mjs","literal value"]'
  field('typecheckTimeout').value = '5000'
  await sut.click('Salvar receitas')
  const saved = sut.calls.find(call=>call.command==='project.test-recipes').input
  assert.equal(saved.expectedDigest,'original')
  assert.deepEqual(saved.recipes.isolated,isolated)
  assert.deepEqual(saved.recipes.integration.args,integration.args)
  assert.deepEqual(saved.recipes.typecheck.args,['check types.mjs','literal value'])
  assert.equal(saved.recipes.typecheck.timeoutMs,5000)
  assert.equal(saved.recipes.openapi,undefined)
  assert.equal(sut.calls.some(call=>call.command.startsWith('task.')),false)
  await sut.click('EN')
  await sut.click('Validation recipes')
  assert.match(sut.document.querySelector('dialog').textContent,/OpenAPI validation/)
})

test('focused test options exclude merge-only recipes in mixed projects',async t=>{
  const sut = await makeSut(t)
  sut.task.project.testRecipes = {integration:{command:'node',args:['integration.mjs']},
    typecheck:{command:'node',args:['types.mjs']},openapi:{command:'node',args:['contract.mjs']}}
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks'); await sut.click('EN')
  await sut.click('Review changes'); await sut.click('Run focused tests')
  const mode = sut.document.querySelector('dialog select')
  assert.deepEqual(Array.from(mode.options,option=>option.value),['integration'])
  assert.equal(sut.calls.some(call=>call.command.startsWith('task.tests.')),false)
})

test('read activities keep historical focused modes when project recipes change',async t=>{
  const sut = await makeSut(t)
  const isolated = {command:'node',args:['isolated.mjs']}
  const integration = {command:'node',args:['integration.mjs']}
  const current = sut.state.projects[0]
  sut.task.target = 'read'
  sut.task.project = {...current,testRecipes:{isolated}}
  sut.state.tasks = [sut.task]
  const history = structuredClone(sut.task.project)
  for (const recipes of [{isolated,integration},{integration},{}]) {
    current.testRecipes = recipes
    await sut.navigate('tasks')
    await sut.click('Revisar alterações')
    await sut.click('Executar testes focados')
    const mode = sut.document.querySelector('dialog select')
    assert.deepEqual(Array.from(mode.options,option=>option.value),['isolated'])
    sut.document.querySelector('dialog').close()
  }
  assert.deepEqual(sut.task.project,history)
  assert.equal(sut.calls.some(call=>call.command.startsWith('task.tests.')),false)
})

test('focused tests follow current project recipes without changing activity history',async t=>{
  const sut = await makeSut(t)
  const isolated = {command:'node',args:['isolated.mjs']}
  const integration = {command:'node',args:['integration.mjs']}
  const mergeOnly = {typecheck:{command:'node',args:['types.mjs']},openapi:{command:'node',args:['contract.mjs']}}
  const current = sut.state.projects[0]
  sut.state.projects.unshift({...current,id:'other-project',name:'Other project',testRecipes:{integration}})
  sut.task.target = 'workspace'
  sut.task.project = {...current,testRecipes:{isolated}}
  sut.task.focusedTests = [{mode:'isolated',status:'passed',baseline:sut.task.baseline}]
  const history = structuredClone({project:sut.task.project,focusedTests:sut.task.focusedTests})
  sut.state.tasks = [sut.task]
  const reopenWithRecipes = async recipes=>{
    if (recipes === undefined) delete current.testRecipes
    else current.testRecipes = recipes
    sut.document.querySelector('dialog').close()
    await sut.navigate('tasks')
    await sut.click('Revisar alterações')
  }
  const hasFocusedButton = ()=>Array.from(sut.document.querySelectorAll('dialog button')).some(node=>node.textContent==='Executar testes focados')
  const modes = async()=>{
    assert.equal(hasFocusedButton(),true)
    await sut.click('Executar testes focados')
    return Array.from(sut.document.querySelector('dialog select').options,option=>option.value)
  }
  await reopenWithRecipes({...mergeOnly,isolated})
  assert.deepEqual(await modes(),['isolated'])
  await reopenWithRecipes({...mergeOnly,isolated,integration})
  assert.deepEqual(await modes(),['isolated','integration'])
  await reopenWithRecipes({...mergeOnly,isolated})
  assert.deepEqual(await modes(),['isolated'])
  await reopenWithRecipes(mergeOnly)
  assert.equal(hasFocusedButton(),false)
  await reopenWithRecipes(undefined)
  assert.equal(hasFocusedButton(),false)
  assert.deepEqual({project:sut.task.project,focusedTests:sut.task.focusedTests},history)
  assert.equal(sut.calls.some(call=>call.command.startsWith('task.tests.')),false)
})

test('project checks require selection, invalidate changed previews and expose attempt reports safely',async t=>{
  const sut = await makeSut(t,{commands:{
    'task.merge-validation-preview':input=>({digest:input.checkIds.join('-')+'-digest',workspaceId:'workspace',checkIds:input.checkIds,
      checks:input.checkIds.map(id=>({id,command:'node',args:['file with spaces.mjs','literal value'],cwd:'.',scope:'project',
        timeoutMs:5000,environment:'sandbox',prerequisites:'Fixture inputs',recipeDigest:id+'-recipe'})),excluded:[]}),
    'task.merge-validation-run':input=>{
      assert.deepEqual(input,{id:'task',checkIds:['openapi'],digest:'openapi-digest',note:'Approved fixture',confirmDependenciesReady:false})
      Object.assign(sut.task.handoff.mergeValidation.checks[1],{status:'unknown',source:'factory',reason:'cause_not_recorded',
        evidence:{status:'failed',attemptReportId:'attempt-42'}})
      return {status:'completed'}
    },
    'task.test-report':input=>{
      assert.deepEqual(input,{taskId:'task',mode:'openapi',baseline:'baseline',attemptReportId:'attempt-42'})
      return {stderr:'<fixture-output>'}
    },
    'task.evidence':input=>{
      assert.equal(input.category,'openapi'); assert.equal(input.validationItemId,undefined)
      return sut.task
    },
  }})
  sut.task.project.testRecipes = {typecheck:{command:'node',args:[]},openapi:{command:'node',args:[]}}
  sut.task.handoff = {reviewStatus:{verdict:'approved'},mergeValidation:{baseline:'baseline',checks:[
    {id:'typecheck',kind:'local',status:'pending',recipeDigest:'types-recipe'},
    {id:'openapi',kind:'local',status:'pending',recipeDigest:'contract-recipe'},
  ]}}
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks'); await sut.click('Revisar alterações')
  const panel = () => sut.document.querySelector('[data-merge-validation]')
  const option = id => panel().querySelector('[name=mergeCheck][value='+id+']')
  const toggle = id => {const node=option(id);node.checked=!node.checked;node.onchange()}
  assert.equal(option('openapi').checked,false)
  assert.equal(option('typecheck').checked,false)
  assert.equal([...sut.document.querySelectorAll('button')].some(node=>node.textContent==='Executar testes focados'),false)
  toggle('typecheck')
  await sut.click('Prévia das verificações pendentes')
  assert.match(panel().textContent,/Projeto inteiro/)
  assert.match(panel().textContent,/5000 ms/)
  assert.match(panel().textContent,/Fixture inputs/)
  assert.deepEqual(JSON.parse(panel().querySelector('pre').textContent),['node','file with spaces.mjs','literal value'])
  assert.match(panel().textContent,/typecheck-digest/)
  const previousNote = panel().querySelector('[name=mergeValidationNote]')
  previousNote.value = 'Approve typecheck only'; previousNote.oninput()
  toggle('openapi'); toggle('typecheck')
  assert.equal(panel().querySelector('[name=mergeValidationNote]'),null)
  assert.equal(panel().textContent.includes('typecheck-digest'),false)
  assert.equal(sut.calls.some(call=>call.command==='task.merge-validation-run'),false)
  await sut.click('Prévia das verificações pendentes')
  const note = panel().querySelector('[name=mergeValidationNote]')
  assert.equal(note.value,'')
  note.value = 'Approved fixture'; note.oninput()
  await sut.click('EN')
  assert.equal(option('openapi').checked,true)
  assert.equal(panel().querySelector('[name=mergeValidationNote]').value,'Approved fixture')
  assert.match(panel().textContent,/Working directory · \./)
  assert.match(panel().textContent,/openapi-digest/)
  await sut.click('Run approved checks')
  assert.match(panel().textContent,/Attempt failed/)
  assert.match(panel().textContent,/attempt-42/)
  await sut.click('Open report')
  assert.match(panel().textContent,/<fixture-output>/)
  assert.equal(panel().querySelector('fixture-output'),null)
  await sut.click('Record external evidence')
  const category = [...sut.document.querySelectorAll('select')].find(node=>node.querySelector('option[value=manual]'))
  category.value = 'openapi'
  sut.document.querySelector('[name=reference]').value = 'ci/external-contract'
  await sut.click('Record for this baseline')
  assert.equal(sut.calls.filter(call=>call.command==='task.evidence').length,1)
})

test('merge validation localizes independent states and approves the digest displayed before a language change',async t=>{
  const digest = 'displayed-merge-digest'
  const recipeDigest = 'displayed-integration-recipe'
  const sut = await makeSut(t,{commands:{
    'task.merge-validation-preview':()=>({digest,checks:[{id:'integration',command:'node',args:['tests/integration.mjs'],paths:[],requiresDependencyConfirmation:true}],excluded:[]}),
    'task.merge-validation-run':input=>{
      assert.deepEqual(input,{id:'task',checkIds:['integration'],digest,note:'Review approved',confirmDependenciesReady:true})
      sut.task.handoff.mergeValidation.checks.find(item=>item.id==='integration').status='passed'
      return {status:'completed'}
    },
    'task.evidence':input=>{
      assert.equal(input.coversItem,true)
      assert.equal(input.digest,'baseline')
      if (input.validationItemId === 'integration') {
        assert.equal(input.category,'integration')
        assert.equal(input.recipeDigest,recipeDigest)
      } else {
        assert.equal(input.validationItemId,'full-suite')
        assert.equal(input.recipeDigest,undefined)
        const check = sut.task.handoff.mergeValidation.checks.find(item=>item.id==='full-suite')
        if (input.status === 'failed') {
          assert.equal(input.failureKind,'not_started')
          Object.assign(check,{status:'did_not_start',reason:input.note || 'external_start_reason_not_recorded'})
        } else {
          assert.equal(input.status,'passed')
          Object.assign(check,{status:'passed',reason:null})
        }
        Object.assign(check,{source:'operator',evidence:{reference:input.reference}})
      }
      return sut.task
    },
  }})
  sut.task.handoff = {reviewStatus:{verdict:'approved_with_conditions'},mergeValidation:{baseline:'baseline',pendingCount:2,checks:[
    {id:'isolated',kind:'local',status:'passed',source:'factory'},
    {id:'integration',kind:'local',status:'did_not_start',source:'readiness',reason:'sandbox_unavailable',recipeDigest},
    {id:'full-suite',kind:'condition',text:'Full suite pending',status:'pending',source:'review'},
  ]}}
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks')
  await sut.click('Revisar alterações')
  const panel = sut.document.querySelector('[data-merge-validation]')
  assert.match(panel.textContent,/Aprovado com condições/)
  assert.match(panel.querySelector('[data-validation-item=integration]').textContent,/Não iniciou.*Bubblewrap/)
  await sut.click('Prévia das verificações pendentes')
  assert.match(panel.textContent,new RegExp(digest))
  const previousConfirmation = panel.querySelector('[name=confirmMergeDependencies]')
  previousConfirmation.checked = true; previousConfirmation.onchange()
  await sut.click('Prévia das verificações pendentes')
  assert.equal(panel.querySelector('[name=confirmMergeDependencies]').checked,false)
  assert.equal(sut.calls.some(call=>call.command==='task.merge-validation-run'),false)
  await sut.click('EN')
  assert.equal(panel.isConnected,true)
  assert.match(panel.textContent,/Approved with conditions/)
  assert.match(panel.querySelector('[data-validation-item=integration]').textContent,/Did not start/)
  const confirmation = panel.querySelector('[name=confirmMergeDependencies]')
  confirmation.checked = true; confirmation.onchange()
  panel.querySelector('[name=mergeValidationNote]').value = 'Review approved'
  await sut.click('Run approved checks')
  const record = async (id,reference,status='passed',note='') => {
    await sut.click('Record external evidence')
    sut.document.querySelector('select:has(option[value=not_started])').value = status
    sut.document.querySelector('[name=note]').value = note
    const target = sut.document.querySelector('select:has(option[value=full-suite])')
    target.value = id; target.onchange()
    if (id === 'integration') assert.match(sut.document.querySelector('dialog').textContent,new RegExp(recipeDigest))
    sut.document.querySelector('[name=coversItem]').checked = true
    sut.document.querySelector('[name=reference]').value = reference
    await sut.click('Record for this baseline')
  }
  await record('integration','ci/integration-42')
  const fullSuite = () => sut.document.querySelector('[data-validation-item=full-suite]')
  await record('full-suite','ci/run-41','not_started')
  assert.match(fullSuite().textContent,/Did not start.*Start failure reason not recorded/)
  await record('full-suite','ci/run-42','not_started','CI runner image <unavailable>')
  assert.match(fullSuite().textContent,/Did not start.*CI runner image <unavailable>/)
  assert.equal(fullSuite().querySelector('unavailable'),null)
  await sut.click('PT-BR')
  assert.match(fullSuite().textContent,/Não iniciou.*CI runner image <unavailable>/)
  await sut.click('EN')
  await record('full-suite','ci/run-43')
  assert.deepEqual(sut.calls.filter(call=>call.command==='task.evidence').map(call=>call.input.validationItemId),
    ['integration','full-suite','full-suite','full-suite'])
  assert.equal(sut.calls.filter(call=>call.command==='task.merge-validation-run').length,1)
  assert.match(sut.document.querySelector('[data-validation-item=full-suite]').textContent,/Full suite pending.*Passed/)
})

test('identically worded conditions show their gates and submit the selected condition ID in either language',async t=>{
  const sut = await makeSut(t,{commands:{'task.evidence':()=>sut.task}})
  const text = 'Confirm release behavior in CI'
  const conditions = [
    {id:'tests-condition',text,sources:[{stage:'review',kind:'tests_gate',gate:'tests'}]},
    {id:'contracts-condition',text,sources:[{stage:'review',kind:'review_gate',gate:'contracts'}]},
    {id:'legacy-condition',text:'Verify the historical run'},
  ]
  sut.task.handoff = {
    reviewStatus:{verdict:'approved_with_conditions',conditions},
    mergeValidation:{baseline:'baseline',pendingCount:3,checks:conditions.map(({id,text})=>({
      id,text,kind:'condition',status:'pending',source:'review',
    }))},
  }
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks')
  await sut.click('Revisar alterações')
  for (const [language,labels,openForm,submit,id] of [
    ['PT-BR',['Testes','Contratos'],'Registrar evidência externa','Registrar para este diff','tests-condition'],
    ['EN',['Tests','Contracts'],'Record external evidence','Record for this baseline','contracts-condition'],
  ]) {
    await sut.click(language)
    for (const [index,condition] of conditions.entries()) {
      const row = sut.document.querySelector('[data-validation-item='+condition.id+']')
      const label = labels[index] ? labels[index]+' · '+text : condition.text
      assert.ok(row.textContent.startsWith(label+' · '))
    }
    await sut.click(openForm)
    const target = sut.document.querySelector('select:has(option[value=contracts-condition])')
    assert.deepEqual([...target.options].slice(1).map(option=>[option.value,option.textContent]),[
      ['tests-condition',labels[0]+' · '+text], ['contracts-condition',labels[1]+' · '+text],
      ['legacy-condition','Verify the historical run'],
    ])
    target.value = id; target.onchange()
    sut.document.querySelector('[name=coversItem]').checked = true
    sut.document.querySelector('[name=reference]').value = 'ci/'+id
    await sut.click(submit)
  }
  assert.deepEqual(sut.calls.filter(call=>call.command==='task.evidence').map(call=>call.input.validationItemId),
    ['tests-condition','contracts-condition'])
})

test('review detail gate names follow the selected language and preserve unknown names',async t=>{
  const gates = ['contracts','tests','legacy_gate'].map(name=>({name,status:'pass',reason:'Verified behavior'}))
  const reviewAssessment = {gates,coverage:[],remainingChecks:[],priorFindings:[]}
  const report = {baseline:'reviewed',complete:true,stages:[{stage:'review',result:{reviewAssessment}}],
    questions:[],findings:[],markdown:'Recorded review'}
  const sut = await makeSut(t,{commands:{
    'task.inspect':()=>({task:sut.task,reviewReport:report,events:[],proposals:[],instructions:{source:'fixture',digest:'frozen'}}),
  }})
  Object.assign(sut.task,{baseline:report.baseline,status:'ready_for_manual_review',stage:'done',
    handoff:{reviewStatus:{verdict:'approved'},mergeValidation:{baseline:report.baseline,pendingCount:0,checks:[]}}})
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks')
  await sut.click('Abrir atividade')
  const table = sut.document.querySelector('[data-review-report] details table')
  table.closest('details').open = true
  const names = () => [...table.querySelectorAll('tbody tr')].map(row=>row.cells[0].textContent)
  assert.deepEqual(names(),['Contratos','Testes','legacy_gate'])
  for (const [language,expected] of [
    ['EN',['Contracts','Tests','legacy_gate']],
    ['PT-BR',['Contratos','Testes','legacy_gate']],
  ]) {
    await sut.click(language)
    assert.equal(table.isConnected,true)
    assert.equal(table.closest('dialog').open,true)
    assert.equal(table.closest('details').open,true)
    assert.deepEqual(names(),expected)
    assert.equal(table.querySelector('tbody tr').cells[2].textContent,'Verified behavior')
  }
})

test('the review detail offers HTML only for the current baseline and explains historical availability',async t=>{
  const report = {baseline:'reviewed',complete:true,stages:[{stage:'review',result:{}}],questions:[],findings:[],markdown:'Recorded review'}
  const sut = await makeSut(t,{commands:{
    'task.inspect':()=>({task:sut.task,reviewReport:report,events:[],proposals:[],instructions:{source:'fixture',digest:'frozen'}}),
  }})
  Object.assign(sut.task,{baseline:report.baseline,status:'ready_for_manual_review',stage:'done',
    handoff:{reviewStatus:{verdict:'approved'},mergeValidation:{baseline:report.baseline,pendingCount:0,checks:[]}}})
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks')
  await sut.click('Abrir atividade')
  const review = () => sut.document.querySelector('[data-review-report]')
  const exportButton = () => [...review().querySelectorAll('button')].find(node=>node.textContent==='Relatório em HTML')
  assert.ok(exportButton())
  assert.equal(review().querySelector('[data-historical-review-html]'),null)

  sut.document.querySelector('dialog').close()
  sut.task.baseline = 'after-commit'
  sut.task.organization = {state:'closed',deliveryId:'delivery'}
  await sut.navigate('tasks')
  await sut.click('Abrir atividade')
  assert.equal(exportButton(),undefined)
  const message = review().querySelector('[data-historical-review-html]')
  assert.match(message.textContent,/Exportação em HTML indisponível para este parecer histórico/)
  await sut.click('EN')
  assert.equal(message.isConnected,true)
  assert.match(message.textContent,/HTML export is unavailable for this historical review/)
  assert.equal(sut.calls.some(call=>call.command==='task.review-html'),false)

  sut.document.querySelector('dialog').close()
  sut.task.organization = {state:'active'}
  await sut.click('PT-BR')
  await sut.navigate('tasks')
  await sut.click('Abrir atividade')
  const validation = sut.document.querySelector('[data-merge-validation]')
  assert.match(validation.textContent,/Aprovado.*Crie uma continuação/)
  assert.equal(validation.querySelector('button'),null)
  await sut.click('EN')
  assert.match(validation.textContent,/Approved.*Create a continuation/)
})

test('workspace validation retains the displayed install digest across both languages',async t=>{
  const digest = 'x'.repeat(64)
  const sut = await makeSut(t,{commands:{
    'task.install-preview':()=>({manager:'npm',version:'10.0.0',command:'npm',args:['ci','--ignore-scripts'],
      lockfile:'package-lock.json',lockfileDigest:'lock-digest',destination:'factory-private:/validation-dependencies/lock/variant',digest}),
    'task.install-approve':input=>{
      assert.equal(input.digest,digest)
      return {status:'completed',validation:{status:'checked',canInstall:false,dependencyOrigin:'private_cache',checks:{eslint:{status:'ready',reason:'eslint_config_resolved'}}}}
    },
  }})
  sut.task.workspaceValidation = {status:'checked',canInstall:true,dependencyOrigin:'none',checks:{eslint:{status:'missing_binary',reason:'permission_denied'}},differences:[{path:'package-lock.json',change:'changed'}]}
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks')
  await sut.click('Revisar alterações')
  const panel = sut.document.querySelector('[data-workspace-validation]')
  assert.match(panel.textContent,/Binário indisponível/)
  await sut.click('Prévia da instalação')
  assert.match(panel.textContent,new RegExp(digest))
  await sut.click('EN')
  assert.equal(sut.document.querySelector('dialog').open,true)
  assert.equal(panel.isConnected,true)
  assert.match(panel.textContent,/Executable unavailable/)
  assert.match(panel.textContent,/Changed · package-lock.json/)
  assert.match(panel.textContent,new RegExp(digest))
  await sut.click('PT-BR')
  assert.match(panel.textContent,/Confira a permissão de execução/)
  assert.equal(sut.calls.filter(call=>call.command==='task.install-approve').length,0)
  await sut.click('Aprovar instalação')
  assert.match(panel.textContent,/Cache privado da Factory/)
  assert.equal(sut.calls.filter(call=>call.command==='task.install-approve').length,1)
})

test('the workspace panel localizes inconclusive ESLint and shows guidance for each check',async t=>{
  const englishGuidance = 'The ESLint probe reached its file limit. Review ignore rules and recheck, or let review lint the actual changed files.'
  let validation = {status:'checked',identity:'same-checks',checks:{
    eslint:{status:'inconclusive',reason:'probe_limit_reached'},
    isolated:{status:'missing_binary',reason:'permission_denied'},
    integration:{status:'not_declared',reason:'recipe_not_declared'},
  }}
  const sut = await makeSut(t,{commands:{
    'task.progress':()=>({status:sut.task.status,stage:sut.task.stage,workspaceValidation:validation}),
  }})
  sut.task.workspaceValidation = validation
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks')
  await sut.click('Revisar alterações')
  const panel = sut.document.querySelector('[data-workspace-validation]')
  const row = name => [...panel.querySelectorAll('li')].find(item=>item.textContent.startsWith(name + ' · ')).textContent
  assert.equal(row('ESLint'),'ESLint · Inconclusivo · Limite de arquivos da sondagem atingido.')

  validation = {...validation,actions:{
    eslint:englishGuidance,
    isolated:'Try the fallback mode.',
    integration:'Configure a project recipe if you need this mode.',
  }}
  await sut.timers[0]()
  assert.match(row('ESLint'),/Revise as regras de exclusão.*lint nos arquivos alterados/)
  assert.match(row('Testes isolados'),/Try the fallback mode\./)
  assert.doesNotMatch(row('ESLint'),/Try the fallback mode/)
  assert.equal(row('Testes de integração'),'Testes de integração · Não declarado · Configure uma receita no projeto se precisar deste modo.')

  await sut.click('EN')
  assert.equal(row('ESLint'),'ESLint · Inconclusive · Probe file limit reached. · ' + englishGuidance)
  assert.match(row('Isolated tests'),/Try the fallback mode\./)
  assert.equal(row('Integration tests'),'Integration tests · Not declared · Configure a project recipe if you need this mode.')
  await sut.click('PT-BR')
  assert.match(row('ESLint'),/^ESLint · Inconclusivo.*Revise as regras de exclusão.*lint nos arquivos alterados/)
  assert.doesNotMatch(panel.textContent,/\binconclusive\b|probe_limit_reached/)
})

test('the workspace panel observes readiness and can cancel its pending installation',async t=>{
  let finishInstall
  const finished = new Promise((_,reject)=>{finishInstall=()=>reject(new Error('Workspace dependency installation was cancelled.'))})
  let validation = {status:'pending'}
  let installation = null
  const digest = 'approved-install-digest'
  const sut = await makeSut(t,{commands:{
    'task.progress':()=>({status:sut.task.status,stage:sut.task.stage,workspaceValidation:validation,workspaceInstall:installation}),
    'task.install-preview':()=>({manager:'npm',version:'10.0.0',command:'npm',args:['ci','--ignore-scripts'],
      lockfile:'package-lock.json',lockfileDigest:'lock-digest',destination:'factory-private:/validation-dependencies/lock/variant',digest}),
    'task.install-approve':input=>{
      assert.equal(input.digest,digest)
      installation = {status:'running',digest}
      return finished
    },
    'task.stop':input=>{
      assert.equal(input.id,sut.task.id)
      installation = {status:'interrupted',digest}
      return {workspaceInstall:installation}
    },
  }})
  sut.task.workspaceValidation = validation
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks')
  await sut.click('Revisar alterações')
  const panel = sut.document.querySelector('[data-workspace-validation]')
  assert.match(panel.textContent,/Verificação pendente/)
  validation = {status:'checked',identity:'checked',canInstall:true,checks:{eslint:{status:'missing_binary',reason:'binary_not_found'}}}
  await sut.timers[0]()
  assert.match(panel.textContent,/Binário indisponível/)
  await sut.click('Prévia da instalação')
  const pending = sut.click('Aprovar instalação')
  await sut.timers[0]()
  assert.match(panel.textContent,/Instalando/)
  await sut.click('EN')
  assert.match(panel.textContent,/Installing/)
  assert.match(panel.textContent,new RegExp(digest))
  await sut.click('Cancel installation')
  assert.match(panel.textContent,/Installation interrupted/)
  finishInstall()
  await pending
  assert.doesNotMatch(panel.textContent,/Check the installation and generate a new preview/)
  assert.equal(sut.calls.filter(call=>call.command==='task.install-approve').length,1)
  assert.equal(sut.calls.filter(call=>call.command==='task.stop').length,1)
})

for(const locale of ['pt-BR','en'])test('review creation shortcut stays distinct from pending changes in '+locale,async t=>{
  const sut=await makeSut(t)
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  const en=locale==='en'
  if(en)await sut.click('EN')
  const shortcut=en?'New activity · Review changes':'Nova atividade · Revisar alteração'
  const review=en?'Review changes':'Revisar alterações'
  const option=sut.document.querySelector('.activity-chooser [data-profile="code-review"]')
  assert.equal(option.getAttribute('aria-label'),shortcut)
  await sut.click(shortcut)
  assert.equal(sut.document.querySelector('#dialog [name=profile]').value,'code-review')
  sut.document.querySelector('#dialog').close()
  await sut.click(review)
  assert.equal(sut.document.querySelector('#dialog .activity-detail-header').dataset.roomState,'awaiting_changes_approval')
  assert.equal(sut.calls.some(call=>['task.create','task.start'].includes(call.command)),false)
})

test('language switcher toggles dashboard chrome and activity labels between PT-BR and EN', async t => {
  const sut = await makeSut(t)
  sut.state.tasks = [sut.task]
  await sut.navigate('tasks')
  assert.equal(sut.document.documentElement.lang, 'pt-BR')
  assert.equal(sut.document.querySelector('#heading').textContent, 'Atividades')
  await sut.click('EN')
  assert.equal(sut.document.documentElement.lang, 'en')
  assert.equal(sut.dom.window.localStorage.getItem('engineer-factory-locale'), 'en')
  assert.equal(sut.document.querySelector('#heading').textContent, 'Activities')
  assert.equal(sut.document.querySelector('aside nav a[href="#projects"]').textContent, 'Projects')
  assert.ok([...sut.document.querySelectorAll('#activity-filters button')].some(b => b.textContent.startsWith('All (')))
  await sut.click('Review changes')
  assert.equal(sut.document.querySelector('.activity-detail-header').dataset.roomState, 'awaiting_changes_approval')
  sut.document.querySelector('dialog').close()
  await sut.click('PT-BR')
  assert.equal(sut.document.documentElement.lang, 'pt-BR')
  assert.equal(sut.document.querySelector('#heading').textContent, 'Atividades')
})

test('project Skills e fluxos modal promotes discovered skills and lets taskForm launch custom activities', async t => {
  const customActivity = {
    id: 'skill-security-audit',
    label: 'Security Audit',
    description: 'Audit auth boundaries',
    target: 'read',
    steps: [{ stage: 'skill:security-audit', label: 'Security Audit', mode: 'read', skillName: 'security-audit', skillPath: '.claude/skills/security-audit/SKILL.md' }],
  }
  const sut = await makeSut(t, {
    commands: {
      'project.custom-activities': input => {
        const proj = sut.state.projects[0]
        if (input.action === 'list') {
          return {
            projectId: proj.id,
            skills: [{ name: 'security-audit', label: 'Security Audit', path: '.claude/skills/security-audit/SKILL.md', source: 'claude', access: 'read-only', description: 'Audit auth boundaries' }],
            stageBindings: {},
            customActivities: proj.customActivities || [],
            builtInStages: [{ id: 'plan', label: 'Planejamento', mode: 'plan' }, { id: 'review', label: 'Code review', mode: 'read' }],
          }
        }
        if (input.action === 'from-skill') {
          proj.customActivities = [customActivity]
          return { activity: customActivity, customActivities: [customActivity] }
        }
        throw new Error('Unexpected action: ' + input.action)
      },
    },
  })
  await sut.navigate('projects')
  await sut.click('Skills e fluxos')
  assert.ok(sut.document.querySelector('dialog').textContent.includes('.claude/skills/security-audit/SKILL.md'))
  await sut.click('Criar atividade')
  assert.equal(sut.calls.some(call => call.command === 'project.custom-activities' && call.input.action === 'from-skill' && call.input.skillName === 'security-audit'), true)
  await sut.click('Iniciar')
  const goal = sut.document.querySelector('[name=goal]')
  goal.value = 'Auditar autenticação'
  await sut.click('Criar atividade')
  const created = sut.calls.find(call => call.command === 'task.create')
  assert.equal(created.input.profile, 'custom')
  assert.equal(created.input.customActivityId, 'skill-security-audit')
})

test('routing preserves explicit automatic effort independently of inherited project effort', async t => {
  const saved = { mode: 'primary', defaultProvider: 'codex', defaultModel: null, stages: {
    execute: { provider: 'codex', model: null, reasoning: 'auto' },
  } }
  let pending
  const sut = await makeSut(t, { state: { defaultProvider: 'codex', factoryRouting: saved }, commands: {
    'factory.routing.preview': input => {
      pending = input
      return { ...input, digest: 'effort-preview', detected: [], effectiveStages: {} }
    },
    'factory.routing.apply': () => { sut.state.factoryRouting = pending; return pending },
  } })
  const project = sut.state.projects[0]
  Object.assign(project, { reasoning: 'high', automaticRouting: false })
  const resolve = route => stagePolicy({ ...project, providerPolicy: providerPolicy(null, {}, route) }, 'execute', 'yellow').reasoning
  const effort = stage => sut.document.querySelector(`[name="routingEffort-${stage}"]`)
  await sut.navigate('connections')
  assert.equal(effort('execute').value, 'auto')
  assert.equal(effort('plan').value, '')
  assert.equal(effort('plan').selectedOptions[0].textContent, 'Herdar esforço')
  assert.equal(resolve(saved), 'medium')
  effort('plan').value = 'low'; effort('plan').onchange()
  await sut.click('Conferir roteamento')
  assert.deepEqual(pending.stages, { plan: { reasoning: 'low' }, execute: { reasoning: 'auto' } })
  await sut.click('Confirmar roteamento exibido')
  assert.deepEqual(sut.calls.findLast(call => call.command === 'factory.routing.apply').input, { digest: 'effort-preview' })
  assert.deepEqual(sut.state.factoryRouting, pending)
  assert.equal(resolve(sut.state.factoryRouting), 'medium')
  assert.equal(effort('plan').value, 'low')
  assert.equal(effort('execute').value, 'auto')
  effort('execute').value = ''; effort('execute').onchange()
  await sut.click('Conferir roteamento')
  assert.deepEqual(pending.stages, { plan: { reasoning: 'low' } })
  assert.equal(resolve(pending), 'high')
  effort('execute').value = 'auto'; effort('execute').onchange()
  await sut.click('Conferir roteamento')
  assert.equal(pending.stages.execute.reasoning, 'auto')
  assert.equal(resolve(pending), 'medium')
})

test('primary mode clears foreign stage settings and retains efforts already bound to the primary', async t => {
  const saved = { mode: 'mixed', defaultProvider: 'gemini', defaultModel: 'fixture-main', stages: {
    plan: { provider: 'gemini', reasoning: 'low' },
    execute: { provider: 'gemini', reasoning: 'auto' },
    review: { provider: 'codex', model: 'fixture-review', reasoning: 'high' },
  } }
  const sut = await makeSut(t, { state: { factoryRouting: saved }, commands: {
    'factory.routing.preview': input => ({ ...input, digest: 'mode-preview', detected: [], effectiveStages: {} }),
  } })
  await sut.navigate('connections')
  const field = name => sut.document.querySelector(`[name="${name}"]`)
  const mode = field('routingMode')
  assert.equal(mode.value, 'mixed')
  assert.equal(field('routingEffort-review').value, 'high')
  await sut.click('Conferir roteamento')
  mode.value = 'primary'; mode.onchange()
  assert.equal([...sut.document.querySelectorAll('button')].some(node => node.textContent === 'Confirmar roteamento exibido'), false)
  assert.equal(field('routingProvider-review').value, '')
  assert.equal(field('routingModel-review').value, '')
  assert.equal(field('routingEffort-review').value, '')
  assert.equal(field('routingEffort-plan').value, 'low')
  assert.equal(field('routingEffort-execute').value, 'auto')
  await sut.click('Conferir roteamento')
  assert.deepEqual(sut.calls.findLast(call => call.command === 'factory.routing.preview').input, {
    mode: 'primary', defaultProvider: 'gemini', defaultModel: 'fixture-main',
    stages: { plan: { reasoning: 'low' }, execute: { reasoning: 'auto' } },
  })
  mode.value = 'mixed'; mode.onchange()
  assert.equal(field('routingProvider-review').value, '')
  assert.equal(field('routingEffort-review').value, '')
  field('routingProvider-plan').value = 'claude'; field('routingProvider-plan').onchange()
  assert.equal(field('routingEffort-plan').value, '')
})

test('English routing confirmation and activity previews preserve literal model IDs', async t => {
  const model = 'Planejamento'
  const saved = { mode: 'primary', defaultProvider: 'openai-compatible', defaultModel: model, stages: {} }
  const sut = await makeSut(t, { state: { defaultProvider: saved.defaultProvider, factoryRouting: saved }, commands: {
    'factory.routing.preview': input => ({ ...input, digest: 'literal-model', detected: [], effectiveStages: {
      plan: { provider: input.defaultProvider, model: input.defaultModel, reasoning: 'medium', appliedReasoning: null },
    } }),
    'factory.routing.apply': input => input,
  } })
  const project = sut.state.projects[0]
  project.modelPreviews = { yellow: modelPreview({ ...project, providerPolicy: providerPolicy(null, {}, saved) }, 'yellow') }
  await sut.navigate('connections'); await sut.click('EN')
  assert.equal(sut.document.querySelector('[name=routingEffort-plan]').selectedOptions[0].textContent, 'Inherit effort')
  await sut.click('Preview routing')
  const confirm = [...sut.document.querySelectorAll('button')].find(node => node.textContent === 'Confirm displayed routing')
  const row = confirm.closest('section').querySelectorAll('tr')[1]
  assert.equal(row.cells[0].textContent, 'Planning')
  assert.equal(row.cells[2].textContent, model)
  assert.equal(sut.calls.findLast(call => call.command === 'factory.routing.preview').input.defaultModel, model)
  await sut.click('Confirm displayed routing')
  assert.deepEqual(sut.calls.findLast(call => call.command === 'factory.routing.apply').input, { digest: 'literal-model' })
  await sut.navigate('tasks'); await sut.click('New feature')
  const plan = [...sut.document.querySelectorAll('[data-model-preview] tr')].find(item => item.cells[0].textContent === 'Planning')
  assert.equal(plan.cells[1].textContent, model)
})

test('routing restores extended effort choices and shows the exact applied values', async t => {
  const saved = { mode: 'mixed', defaultProvider: 'codex', defaultModel: null, stages: {
    plan: { reasoning: 'max' }, execute: { reasoning: 'ultra' }, remediate: { reasoning: 'persistent' },
    quality: { provider: 'gemini', reasoning: 'none' }, review: { provider: 'gemini', reasoning: 'xhigh' },
  } }
  const sut = await makeSut(t, { state: { defaultProvider: 'codex', factoryRouting: saved }, commands: {
    'factory.routing.preview': input => ({ ...input, digest: 'effort-' + input.stages.execute.reasoning, detected: [],
      effectiveStages: Object.fromEntries(Object.entries(input.stages).map(([stage, spec]) => [stage, {
        provider: spec.provider || input.defaultProvider, model: null, reasoning: spec.reasoning, appliedReasoning: spec.reasoning,
      }])),
    }),
    'factory.routing.apply': input => input,
  } })
  await sut.navigate('connections')
  const effort = stage => sut.document.querySelector(`[name="routingEffort-${stage}"]`)
  for (const [stage, spec] of Object.entries(saved.stages)) assert.equal(effort(stage).value, spec.reasoning)
  const help = sut.document.querySelector('#view').textContent
  assert.ok(help.includes('Só o Gemini aceita none.'))
  assert.ok(help.includes('Só o Codex aceita minimal, ultra e persistent.'))
  await sut.click('Conferir roteamento')
  assert.deepEqual(sut.calls.findLast(call => call.command === 'factory.routing.preview').input, saved)
  const confirm = () => [...sut.document.querySelectorAll('button')].find(node => node.textContent === 'Confirmar roteamento exibido')
  const rows = [...confirm().closest('section').querySelectorAll('tr')].slice(1)
  const labels = { plan: 'Planejamento', execute: 'Implementação', remediate: 'Ajustes', quality: 'Qualidade', review: 'Code review' }
  assert.equal(rows.length, Object.keys(saved.stages).length)
  for (const [stage, { reasoning }] of Object.entries(saved.stages)) {
    const row = rows.find(item => item.cells[0].textContent === labels[stage])
    assert.ok(row, stage)
    assert.deepEqual([...row.cells].slice(-2).map(cell => cell.textContent), [reasoning, reasoning], stage)
  }
  const stale = confirm()
  effort('execute').value = 'persistent'; effort('execute').onchange()
  assert.equal(confirm(), undefined)
  await stale.onclick()
  assert.equal(sut.calls.some(call => call.command === 'factory.routing.apply'), false)
  await sut.click('Conferir roteamento')
  assert.equal(sut.calls.findLast(call => call.command === 'factory.routing.preview').input.stages.execute.reasoning, 'persistent')
  await sut.click('Confirmar roteamento exibido')
  assert.deepEqual(sut.calls.findLast(call => call.command === 'factory.routing.apply').input, { digest: 'effort-persistent' })
})

test('routing edits invalidate pending previews and restore deliberate mixed selections', async t => {
  let resolveFirst
  const first = new Promise(resolve => { resolveFirst = resolve })
  let count = 0
  const preview = (input, digest) => ({ ...input, digest, detected: [{ provider: input.defaultProvider, status: 'blocked', reason: 'cli_missing' }],
    effectiveStages: { review: { provider: input.stages.review?.provider || input.defaultProvider, model: input.stages.review?.model || input.defaultModel, reasoning: 'high', appliedReasoning: null } },
  })
  const saved = { mode: 'mixed', defaultProvider: 'gemini', defaultModel: 'fixture-main', stages: { review: { provider: 'claude', model: 'fixture-review', reasoning: 'high' } } }
  const sut = await makeSut(t, { state: { defaultProvider: 'gemini', factoryRouting: saved }, commands: {
    'factory.routing.preview': async input => ++count === 1 ? first : preview(input, 'current-digest'),
    'factory.routing.apply': input => input,
  } })
  await sut.navigate('connections')
  const field = name => sut.document.querySelector('[name="' + name + '"]')
  const confirm = () => [...sut.document.querySelectorAll('button')].find(node => node.textContent === 'Confirmar roteamento exibido')
  assert.equal(field('routingMode').value, 'mixed')
  assert.equal(field('routingProvider-review').value, 'claude')
  assert.equal(field('routingModel-review').value, 'fixture-review')
  assert.equal(field('routingEffort-review').value, 'high')
  const pending = sut.click('Conferir roteamento')
  field('routingProvider').value = 'openai-compatible'; field('routingProvider').onchange()
  assert.equal(field('routingMode').value, 'primary')
  assert.equal(field('routingProvider-review').value, '')
  assert.equal(field('routingModel-review').value, '')
  field('routingModel').value = 'organization/model:tag'; field('routingModel').oninput()
  resolveFirst(preview(saved, 'obsolete-digest'))
  await pending
  const lastPreviewInput = () => sut.calls.findLast(call => call.command === 'factory.routing.preview').input
  assert.deepEqual(lastPreviewInput(), saved)
  assert.equal(confirm(), undefined)
  assert.equal(sut.document.querySelector('#view').textContent.includes('obsolete-digest'), false)
  await sut.click('Conferir roteamento')
  assert.match(sut.document.querySelector('#view').textContent, /Indisponível/)
  const stale = confirm()
  assert.ok(stale)
  assert.deepEqual([...stale.closest('section').querySelectorAll('th')].map(node => node.textContent),
    ['Etapa', 'Provedor', 'Modelo solicitado', 'Esforço solicitado', 'Esforço enviado'])
  assert.deepEqual([...stale.closest('section').querySelectorAll('td')].map(node => node.textContent),
    ['Code review', 'openai-compatible', 'organization/model:tag', 'high', '—'])
  field('routingEffort-plan').value = 'low'; field('routingEffort-plan').onchange()
  assert.equal(confirm(), undefined)
  await stale.onclick()
  assert.equal(sut.calls.some(call => call.command === 'factory.routing.apply'), false)
  await sut.click('Conferir roteamento')
  assert.deepEqual(lastPreviewInput(), { mode: 'primary', defaultProvider: 'openai-compatible', defaultModel: 'organization/model:tag', stages: { plan: { reasoning: 'low' } } })
  await sut.click('Confirmar roteamento exibido')
  assert.deepEqual(sut.calls.find(call => call.command === 'factory.routing.apply').input, { digest: 'current-digest' })
})

test('EN locale translates lint delegation, test-before-review, per-stage routing and re-run analysis strings while keeping PT-BR default', async t => {
  const routingPreview = {
    digest: 'routing-digest',
    availableCount: 2,
    defaultProvider: 'codex',
    availableProviders: ['codex', 'gemini'],
    mode: 'primary',
    detected: [{ provider: 'codex', status: 'ready' }, { provider: 'gemini', status: 'ready' }],
    stages: {},
    effectiveStages: { plan: { provider: 'codex', model: null, reasoning: 'medium', appliedReasoning: 'medium' } },
  }
  const sut = await makeSut(t, {
    commands: {
      'task.test-report': () => ({ exitCode: 0, stdout: 'ok' }),
      'task.delegation': input => { sut.task.delegateLintFixes = Boolean(input.lintFixes); return sut.task },
      'factory.routing.preview': () => routingPreview,
      'factory.routing.apply': () => { sut.state.factoryRouting = routingPreview; return routingPreview },
      'factory.routing.clear': () => { sut.state.factoryRouting = null; return { cleared: true } },
    },
  })
  const project = sut.state.projects[0]
  project.testRecipes = { isolated: 'npm test' }
  sut.task.project = project
  sut.task.target = 'workspace'
  sut.task.status = 'awaiting_plan_approval'
  sut.task.plan = { digest: 'plan-digest', paths: ['file.txt'] }
  sut.task.recommendedStageRoute = {
    label: 'Fluxo padrão',
    labelEn: 'Standard route',
    lintBeforeReview: true,
    testBeforeReview: true,
    details: [{ stage: 'quality', recommended: true, reason: 'Qualidade', reasonEn: 'Quality check' }],
  }
  sut.state.tasks = [sut.task]

  await sut.navigate('tasks')
  assert.equal(sut.document.documentElement.lang, 'pt-BR')
  await sut.click('Nova funcionalidade')
  let dialogText = sut.document.querySelector('dialog').textContent
  assert.ok(dialogText.includes('Executar testes unitários isolados (bwrap) antes da revisão'))
  assert.ok(dialogText.includes('Aplicar automaticamente correções determinísticas do ESLint nas linhas alteradas do plano'))
  sut.document.querySelector('dialog').close()

  await sut.click('EN')
  await sut.click('New feature')
  dialogText = sut.document.querySelector('dialog').textContent
  assert.ok(dialogText.includes('Run isolated unit tests (bwrap) before review'))
  assert.ok(dialogText.includes('Automatically apply deterministic ESLint fixes on changed lines in the plan'))
  sut.document.querySelector('dialog').close()

  await sut.click('Open activity')
  dialogText = sut.document.querySelector('dialog').textContent
  assert.ok(dialogText.includes('Isolated unit tests before review (bwrap, 0 tokens if passing)'))
  sut.document.querySelector('dialog').close()

  sut.task.status = 'awaiting_changes_approval'
  sut.task.plan.approval = { digest: 'plan-digest', actor: 'local_operator' }
  sut.task.testEvidence = { status: 'passed', reportId: 'test-report-1', baseline: 'baseline', mode: 'isolated' }
  sut.task.delegateLintFixes = false
  await sut.navigate('tasks')
  await sut.click('Review changes')
  dialogText = sut.document.querySelector('dialog').textContent
  assert.ok(dialogText.includes('Unit tests before review'))
  assert.ok(dialogText.includes('View full test report'))
  assert.ok(dialogText.includes('Apply ESLint fixes automatically'))
  await sut.click('View full test report')
  assert.ok(sut.document.querySelector('dialog').textContent.includes('Full isolated test output'))
  await sut.click('Apply ESLint fixes automatically')
  assert.ok(sut.document.querySelector('dialog').textContent.includes('Revoke automatic ESLint fixes'))
  sut.document.querySelector('dialog').close()

  sut.task.status = 'ready_for_manual_review'
  sut.task.commitPlanning = { groups: [{ message: 'fix', paths: ['file.txt'] }] }
  await sut.navigate('tasks')
  await sut.click('Open activity')
  await sut.click('Preparar commits com o agente')
  assert.ok(sut.document.querySelector('dialog').textContent.includes('Re-run analysis'))
  sut.document.querySelector('dialog').close()

  await sut.navigate('connections')
  let viewText = sut.document.querySelector('#view').textContent
  assert.ok(viewText.includes('Per-stage routing'))
  assert.ok(viewText.includes('Primary provider only'))
  assert.ok(viewText.includes('Mixed with per-stage overrides'))
  assert.ok(viewText.includes('Only Gemini accepts none.'))
  assert.ok(viewText.includes('Only Codex accepts minimal, ultra and persistent.'))
  assert.ok(viewText.includes('Factory omits effort for the executor default, unsupported values and the compatible endpoint.'))
  assert.equal(viewText.includes('Só o Gemini aceita none.'), false)
  assert.equal(sut.document.querySelector('[name=routingMode]').value, 'primary')
  await sut.click('Preview routing')
  viewText = sut.document.querySelector('#view').textContent
  assert.ok(viewText.includes('Choices for new activities'))
  const confirmRouting = [...sut.document.querySelectorAll('button')].find(node => node.textContent === 'Confirm displayed routing')
  assert.deepEqual([...confirmRouting.closest('section').querySelectorAll('th')].map(node => node.textContent),
    ['Stage', 'Provider', 'Requested model', 'Requested effort', 'Applied effort'])
  assert.ok(viewText.includes('Executor default'))
  assert.ok(viewText.includes('routing-digest'))
  await sut.click('Confirm displayed routing')
  assert.deepEqual(sut.calls.find(call => call.command === 'factory.routing.apply').input, { digest: 'routing-digest' })
  assert.equal(sut.document.querySelector('#notice').textContent, 'Routing defaults applied to Factory.')
  viewText = sut.document.querySelector('#view').textContent
  assert.ok(viewText.includes('Active Factory per-stage defaults'))
  await sut.click('Clear per-stage routing')
  assert.equal(sut.document.querySelector('#notice').textContent, 'Per-stage routing removed.')
})

for(const locale of ['pt-BR','en'])for(const editing of [true,false])test('an organization-only wake '+(editing?'preserves an answer draft and offers one refresh':'refreshes the open activity automatically')+' in '+locale,async t=>{
  const label=(pt,en)=>locale==='en'?en:pt
  const archived=label('Atividade arquivada. Reabra para alterar sua execução.','Activity archived. Reopen it to change how it runs.')
  const discard=label('Atualizar atividade e descartar rascunho','Refresh activity and discard draft')
  let wake
  const sut=await makeSut(t,{state:{activityRevision:'initial',settings:{locale,concurrency:2}},commands:{
    'activity.wait':()=>new Promise(resolve=>{wake=resolve}),
    'task.progress':()=>({status:'awaiting_answers',stage:'execute',attempts:2,tokens:10})
  }})
  Object.assign(sut.task,{status:'awaiting_answers',questions:['Which environment?']})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks');await sut.click(label('Abrir atividade','Open activity'))
  const dialog=sut.document.querySelector('dialog[open]')
  const input=dialog.querySelector('[name=answer-0]')
  if(editing){
    input.value='Keep this answer'
    input.dispatchEvent(new sut.dom.window.Event('input',{bubbles:true}))
  }
  Object.defineProperty(sut.document,'hidden',{value:false,configurable:true})
  await sut.timers[0]()
  assert.deepEqual(sut.calls.at(-1),{command:'activity.wait',input:{revision:'initial'}})
  assert.equal(dialog.querySelector('[data-state-update]'),null)
  const inspections=()=>sut.calls.filter(call=>call.command==='task.inspect').length
  assert.equal(inspections(),1)
  const changeOrganization=async (state,deliveryId)=>{
    sut.task.organization={state,deliveryId}
    sut.state.activityRevision=state
    wake({revision:state})
    await new Promise(resolve=>setImmediate(resolve))
    assert.deepEqual(sut.calls.at(-1),{command:'activity.wait',input:{revision:state}})
  }
  await changeOrganization('archived')
  if(editing){
    assert.equal(dialog.querySelectorAll('[data-state-update]').length,1)
    await sut.timers[0]()
    assert.equal(dialog.querySelectorAll('[data-state-update]').length,1)
    assert.equal(dialog.querySelector('[name=answer-0]'),input)
    assert.equal(input.value,'Keep this answer')
    assert.equal(inspections(),1)
    assert.equal(sut.calls.some(call=>call.command==='task.answer'),false)
    const notice=dialog.querySelector('[data-state-update]')
    assert.equal(notice.querySelector('p').textContent,label('Esta atividade mudou em outro cliente. Seu rascunho foi preservado.','This activity changed in another client. Your draft has been preserved.'))
    assert.equal(notice.querySelector('button').textContent,discard)
    assert.equal(dialog.textContent.includes(archived),false)
    await sut.click(discard)
    assert.equal(input.isConnected,false)
  }
  assert.equal(inspections(),2)
  assert.ok(dialog.textContent.includes(archived))
  assert.ok(dialog.textContent.includes(label('Organizar atividade','Organize activity')))
  assert.equal(dialog.querySelector('[data-state-update]'),null)
  await changeOrganization('active')
  assert.equal(inspections(),3)
  assert.equal(dialog.textContent.includes(archived),false)
  assert.equal(dialog.querySelector('[data-state-update]'),null)
  if(!editing){
    await changeOrganization('closed')
    assert.ok(dialog.textContent.includes(label('Atividade encerrada manualmente. O resultado técnico abaixo permanece preservado.','Activity closed manually. The technical result below has been preserved.')))
    await changeOrganization('active')
    await changeOrganization('closed','synthetic-delivery')
    assert.ok(dialog.textContent.includes(label('Atividade encerrada após os commits.','Activity closed after the commits.')))
    assert.equal(inspections(),6)
    assert.equal(dialog.querySelector('[data-state-update]'),null)
  }
  wake({})
})

test('a dashboard revision refreshes the current screen before its periodic timer',async t=>{
  let wake
  const sut = await makeSut(t,{state:{activityRevision:'initial'},commands:{
    'activity.wait':()=>new Promise(resolve=>{wake=resolve})
  }})
  await sut.navigate('tasks')
  Object.defineProperty(sut.document,'hidden',{value:false,configurable:true})
  await sut.timers[0]()
  assert.equal(sut.calls.at(-1).command,'activity.wait')
  sut.task.status='running'
  sut.state.tasks=[sut.task]
  sut.state.activityRevision='new'
  wake({revision:'new'})
  await new Promise(resolve=>setImmediate(resolve))
  assert.match(sut.document.querySelector('#activity-list').textContent,/Trabalho em andamento/)
  assert.deepEqual(sut.calls.at(-1),{command:'activity.wait',input:{revision:'new'}})
  wake({})
})

test('dashboard distinguishes logical backup totals and local free space in each language',async t=>{
  const sut=await makeSut(t)
  sut.state.storage={freeBytes:1024**3,backupCount:2,logicalBytes:3*1024**3,lowSpace:true}
  await sut.navigate('tasks')
  const text=()=>sut.document.querySelector('#factory-storage').textContent
  assert.match(text(),/Pouco espaço · 1\.00 GiB livres · 2 backups · 3\.00 GiB de tamanho lógico/)
  await sut.click('EN')
  assert.match(text(),/Low space · 1\.00 GiB free · 2 backups · 3\.00 GiB logical size/)
})

for(const locale of ['pt-BR','en'])test('dashboard batch decision shares one reason and binds both proposal digests in '+locale,async t=>{
  const sut=await makeSut(t,{state:{settings:{locale}},commands:{
    'task.inspect':()=>({task:sut.task,operatorDigest:'view',events:[],instructions:{changed:false},
      proposals:[sut.proposal,{...sut.proposal,id:'other',digest:'second',changes:[{path:'extra.txt',before:null,after:'new'}]}]})
  }})
  sut.state.tasks=[sut.task]
  sut.task.target='workspace'
  sut.task.proposalIds.push('other')
  await sut.navigate('tasks')
  await sut.click(locale==='en'?'Review changes':'Revisar alterações')
  sut.document.querySelector('[name=batchReason]').value='Reviewed together'
  await sut.click(locale==='en'?'Approve all':'Aprovar todas')
  const writes=sut.calls.filter(call=>call.command==='proposal.decide')
  assert.equal(writes.length,1)
  assert.equal(writes[0].input.note,'Reviewed together')
  assert.equal(writes[0].input.operatorDigest,'view')
  assert.deepEqual(writes[0].input.batch,[{id:'proposal',digest:'reviewed-digest'},{id:'other',digest:'second'}])
})

for(const locale of ['pt-BR','en'])test('planner answer form numbers questions individually and blocks generic acknowledgements in '+locale,async t=>{
  const sut=await makeSut(t,{state:{settings:{locale}},commands:{'task.answer':()=>{sut.task.status='queued';return sut.task}}})
  Object.assign(sut.task,{stage:'plan',status:'awaiting_answers',questions:['Qual ambiente?','Manter legado?']})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  await sut.click(locale==='en'?'Open activity':'Abrir atividade')
  const panel=sut.document.querySelector('[data-next-action]')
  assert.match(panel.textContent,locale==='en'?/Question 1: Qual ambiente\?/:/Pergunta 1: Qual ambiente\?/)
  assert.match(panel.textContent,locale==='en'?/Question 2: Manter legado\?/:/Pergunta 2: Manter legado\?/)
  const submit=locale==='en'?'Answer and continue':'Responder e continuar'
  panel.querySelector('[name=answer-0]').value='ok'
  panel.querySelector('[name=answer-1]').value='Não'
  await sut.click(submit)
  assert.equal(sut.calls.some(call=>call.command==='task.answer'),false)
  assert.match(sut.document.querySelector('[data-action-error]').textContent,
    locale==='en'?/Generic acknowledgements such as ok or continue do not resolve planner questions/:/Respostas genéricas como ok ou continuar não resolvem perguntas do planejador/)
  panel.querySelector('[name=answer-0]').value='Continuar!'
  await sut.click(submit)
  assert.equal(sut.calls.some(call=>call.command==='task.answer'),false)
  panel.querySelector('[name=answer-0]').value='Produção'
  panel.querySelector('[name=answer-1]').value='Não'
  await sut.click(submit)
  assert.deepEqual(sut.calls.find(call=>call.command==='task.answer').input,{id:sut.task.id,text:'Qual ambiente?\nProdução\n\nManter legado?\nNão'})
})

for(const locale of ['pt-BR','en'])test('local runner approval must be affirmative and current in '+locale,async t=>{
  const runnerChange={from:'previous-runner',to:'current-runner',operatorDigest:'operator'}
  let snapshot=runnerChange
  const sut=await makeSut(t,{state:{settings:{locale,concurrency:2}},commands:{
    'task.inspect':()=>({task:sut.task,proposals:[],events:[],instructions:{source:'fixture',changed:false},
      operatorDigest:snapshot.operatorDigest,runnerChange:snapshot}),
    'task.approve-plan':input=>input,
  }})
  Object.assign(sut.task,{stage:'plan',status:'awaiting_plan_approval',requestedConduct:'automatic',
    plan:{digest:'unchanged',paths:['result.txt']}})
  sut.state.tasks=[sut.task]
  await sut.navigate('tasks')
  await sut.document.querySelector('[data-activity-id="task"] [data-card-action="open"]').onclick()
  const panel=sut.document.querySelector('#dialog [data-next-action]')
  const approvals=()=>sut.calls.filter(item=>item.command==='task.approve-plan')
  const checkbox=panel.querySelector('[name=confirmRunner]')
  assert.equal(checkbox.checked,false)
  for(const text of [runnerChange.from,runnerChange.to,'unchanged'])assert.ok(panel.textContent.includes(text))
  await sut.click('Aprovar este plano')
  assert.equal(approvals().length,0)
  checkbox.checked=true
  snapshot={...runnerChange,to:'newer-runner'}
  await sut.click('Aprovar este plano')
  assert.equal(approvals().length,0)
  snapshot=runnerChange
  await sut.click('Aprovar este plano')
  assert.equal(approvals().length,1)
  assert.deepEqual(approvals()[0].input.runnerChange,runnerChange)
  assert.equal(approvals()[0].input.selectedStages,undefined)
})
