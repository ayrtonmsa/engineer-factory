import {assert,digest} from '../src/files.mjs'

// Stay below the 96000-byte output assertion in factory/assistant-mcp.mjs.
export const pageBudget=90000
const compactFields=['id','status','stage','title','next','reason','revision','updatedAt','unread']
const short=value=>digest(value).slice(0,32)
const size=value=>Buffer.byteLength(JSON.stringify(value),'utf8')
const fail=code=>Object.assign(new Error(code),{code})

export const compactRow=row=>Object.fromEntries(compactFields.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]]))

// Hex keeps the cursor within the base64url alphabet and away from secret-like prefixes.
const encode=(o,r,b)=>Buffer.from(JSON.stringify({v:1,o,r,b,s:short([1,o,r,b])}),'utf8').toString('hex')
function decode(cursor){
  try {
    if(typeof cursor!=='string' || !/^(?:[a-f0-9]{2})+$/.test(cursor))return null
    const value=JSON.parse(Buffer.from(cursor,'hex').toString('utf8'))
    return Number.isSafeInteger(value?.o) && value.o>0 && typeof value.r==='string' && typeof value.b==='string' &&
      encode(value.o,value.r,value.b)===cursor ? value : null
  } catch {
    return null
  }
}

export function pageRows({tool,projectId,rows,filters,cursor,count=false,legacy=false,limit=pageBudget}){
  if(legacy && cursor===undefined && size({activities:rows})<=limit)return {activities:rows}
  const binding=short(['assistant-page',tool,projectId,filters])
  const revision=short(rows.map(row=>[row.id,row.revision ?? null,row.unread ?? null]))
  let start=0
  if(cursor!==undefined){
    const state=decode(cursor)
    if(state?.b!==binding)throw fail('cursor_invalid')
    if(state.r!==revision)throw fail('cursor_stale')
    if(state.o>=rows.length)throw fail('cursor_invalid')
    start=state.o
  }
  const response=(page,end)=>({activities:page,nextCursor:end<rows.length?encode(end,revision,binding):null,
    ...(count && {total:rows.length})})
  let end=start,used=0
  while(end<rows.length){
    const added=size(rows[end])+(end>start?1:0)
    if(size(response([],end+1))+used+added>limit)break
    used+=added
    end++
  }
  if(end===start && start<rows.length)throw fail('row_too_large')
  const page=response(rows.slice(start,end),end)
  assert(size(page)<=limit,'Page exceeds the response budget.')
  return page
}
