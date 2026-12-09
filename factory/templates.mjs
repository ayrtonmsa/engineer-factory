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
  return {id:digest(value),value}
}
