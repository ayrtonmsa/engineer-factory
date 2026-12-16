import {providerName,validateStageProviders} from '../src/provider-policy.mjs'
import {profiles} from '../src/profiles.mjs'
import {assert,digest} from '../src/files.mjs'

export function templateRevision(input){
  const profile=profiles.find(p=>p.id===input.profile)
  assert(profile && typeof input.name==='string' && input.name.trim() && input.name.length<=120,'Selecione um perfil e um nome de até 120 caracteres.')
  const stages=input.stages||profile.stages
  assert(Array.isArray(stages)&&stages.length&&stages.every(s=>profile.stages.includes(s)),'Etapa desconhecida.')
  if(profile.id==='workspace')assert(['plan,execute','plan,execute,quality','plan,execute,review','plan,execute,quality,review'].includes(stages.join(',')),'Preserve o plano e os controles obrigatórios.')
  else assert(JSON.stringify(stages)===JSON.stringify(profile.stages),'Este perfil possui uma sequência fixa.')
  const value={version:1,name:input.name.trim(),profile:profile.id,stages}
  if(input.provider!=null)value.provider=providerName(input.provider)
  if(input.stageProviders && Object.keys(input.stageProviders).length)value.stageProviders=validateStageProviders(input.stageProviders)
  for (const key of ['stageSkills','models']) {
    if(input[key]===undefined)continue
    const entries=input[key]
    assert(entries && typeof entries==='object' && !Array.isArray(entries),'Expected stage settings.')
    const selected={}
    for(const stage of stages){
      if(!Object.hasOwn(entries,stage))continue
      const setting=entries[stage]
      const valid=key==='models' ? /^[a-zA-Z0-9._:/-]{1,100}$/ : /^(?:\.(?:codex|claude|agents|gemini)\/skills|skills)\/[a-z0-9][a-z0-9-]*\/SKILL\.md$/
      assert(typeof setting==='string' && valid.test(setting),'Invalid stage setting.')
      if(key==='models')assert(value.stageProviders?.[stage] || value.provider,'Select a provider for the model.')
      selected[stage]=setting
    }
    assert(Object.keys(entries).length===Object.keys(selected).length,'Select a stage in this flow.')
    if(Object.keys(selected).length)value[key]=selected
  }
  return {id:digest(value),value}
}
