import {assert,digest,now} from './files.mjs'

// One writer owns the service directory. The read, reservation and atomic
// replacement must remain synchronous, with no provider work in between.
export function dailyBudget(store,day=now().slice(0,10)) {
  let saved
  try { saved=store.get('settings','daily-stage-calls') }
  catch(error) { if(error.code!=='ENOENT')throw error }
  const record=saved ?? {id:'daily-stage-calls',limit:null,day,used:0}
  assert(record.id==='daily-stage-calls' && /^\d{4}-\d{2}-\d{2}$/.test(record.day) && record.day<=day &&
    Number.isSafeInteger(record.used) && record.used>=0 && validLimit(record.limit),'Check the daily stage budget and system clock.')
  return {...record,day,used:record.day===day?record.used:0}
}
const validLimit=value=>value===null || (Number.isInteger(value) && value>=1 && value<=10000)
export const exhausted=record=>record.limit!==null && record.used>=record.limit
export function reserveStage(store) {
  const record=dailyBudget(store)
  if(exhausted(record))return false
  store.put('settings',{...record,used:record.used+1})
  return true
}
export function configureDaily(store,input,apply) {
  const current=dailyBudget(store)
  const limit=Object.hasOwn(input,'limit') ? input.limit : current.limit
  assert(validLimit(limit),'Select 1 to 10000 daily stage calls or null.')
  const packet={current,limit,scope:'service_stage_calls',reset:'00:00 UTC'}
  const result={...packet,digest:digest(packet)}
  if(apply){
    assert(input.confirm===true && input.digest===result.digest,'Confirm the current daily limit and usage.')
    store.put('settings',{...current,limit})
  }
  return result
}
