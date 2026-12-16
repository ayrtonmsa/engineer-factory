const isEn = document.documentElement.lang.toLowerCase().startsWith('en')
const msg = isEn ? {
  copied: 'Question and context copied.',
  selectCopy: 'Copy the selected text.',
  otherHost: 'Continue in the Engineer Factory installation that owns this review. On another machine, paste the copied question and context into your coding assistant.',
  querying: 'Querying the reviewed code…',
} : {
  copied: 'Pergunta e contexto copiados.',
  selectCopy: 'Copie o texto selecionado.',
  otherHost: 'Continue na instalação que contém este review. Em outra máquina, use a pergunta com contexto no seu assistente.',
  querying: 'Consultando o código da revisão…',
}

for (const id of ['expand','collapse']) {
  document.getElementById(id)?.addEventListener('click', () => {
    for (const card of document.querySelectorAll('.finding')) card.open = id === 'expand'
  })
}
let closedBeforePrint = []
window.addEventListener('beforeprint', () => {
  closedBeforePrint = [...document.querySelectorAll('details:not([open])')]
  closedBeforePrint.forEach(node => { node.open = true })
})
window.addEventListener('afterprint', () => closedBeforePrint.forEach(node => { node.open = false }))

for (const panel of document.querySelectorAll('.finding-qa')) {
  const question=panel.querySelector('textarea'), output=panel.querySelector('[data-answer]')
  const local=panel.querySelector('[data-local]'), context=panel.querySelector('[data-context]')
  panel.querySelector('[data-copy]').onclick=async()=>{
    const text=question.value.trim()+'\n\n'+context.defaultValue
    try { await navigator.clipboard.writeText(text);output.textContent=msg.copied }
    catch { context.hidden=false;context.value=text;context.select();output.textContent=msg.selectCopy }
  }
  const send=panel.querySelector('[data-ask]')
  send.onclick=async()=>{
    if(!question.value.trim()){question.focus();return}
    if(location.origin!==panel.dataset.origin){
      local.hash=new URLSearchParams({question:question.value}).toString()
      local.hidden=false
      output.textContent=msg.otherHost
      return
    }
    send.disabled=true
    output.textContent=msg.querying
    try {
      const origin=panel.dataset.origin
      const session=await fetch(origin+'/api/session').then(r=>r.json())
      const response=await fetch(origin+'/api/command',{method:'POST',headers:{'Content-Type':'application/json','X-Engineer-Token':session.token},
        body:JSON.stringify({command:'review.ask-finding',input:{id:panel.dataset.id,finding:panel.dataset.finding,digest:panel.dataset.digest,question:question.value}})})
      const value=await response.json()
      if(!response.ok)throw Error(value.error)
      const a=value.answer
      output.textContent=[a.shortAnswer,...a.evidence,...a.assumptions,...a.unverified,a.recommendation].filter(Boolean).join('\n\n')
    }catch(error){output.textContent=error.message}finally{send.disabled=false}
  }
}
