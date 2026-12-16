import {assert,digest} from './files.mjs'

// REST exposes comment IDs. Only the thread view distinguishes resolved
// discussions from open ones. Never infer resolution from review state.
const query = `query($owner:String!,$repo:String!,$number:Int!,$after:String){
  repository(owner:$owner,name:$repo){pullRequest(number:$number){
    headRefOid reviewThreads(first:50,after:$after){
      nodes {isResolved isOutdated comments(first:1){nodes{databaseId}}}
      pageInfo{hasNextPage endCursor}
    }
  }}
}`

export async function annotateThreads(item,run,env) {
  const inline=item.reviews.filter(r=>r.kind==='inline')
  if(!inline.length)return item
  const [,owner,repo,,number]=new URL(item.url).pathname.split('/')
  const roots=new Map()
  let cursor
  for(let page=0;page<10;page++){
    const args=['api','graphql','-f','query='+query,'-f','owner='+owner,'-f','repo='+repo,'-F','number='+number]
    if(cursor)args.push('-f','after='+cursor)
    const {stdout}=await run('gh',args,{env,timeout:30000,maxBuffer:2000000})
    const parsed=JSON.parse(stdout)
    const pull=parsed.data?.repository?.pullRequest
    assert(!parsed.errors && pull?.headRefOid===item.pull.head.sha,'Refresh feedback on the current revision.')
    const {nodes,pageInfo}=pull.reviewThreads
    for(const node of nodes){
      const id=node.comments.nodes[0]?.databaseId
      if(id && typeof node.isResolved==='boolean' && typeof node.isOutdated==='boolean')roots.set(id,{resolved:node.isResolved,outdated:node.isOutdated})
    }
    if(!pageInfo.hasNextPage){cursor=null;break}
    cursor=pageInfo.endCursor
    assert(cursor,'Incomplete thread cursor.')
  }
  if(cursor)item.truncated=true
  for(const row of inline){
    const state=roots.get(row.replyTo || row.id)
    if(!state)item.truncated=true
    else Object.assign(row,state)
  }
  return item
}

export function feedbackDigest(item){
  return digest([item.pull?.head?.sha,item.pull?.state,item.truncated,item.reviews])
}

export function selectedFeedback(source,selection) {
  const item=source.items.find(row=>row.url===selection.url)
  assert(source.items.length===1 && item?.kind==='pull' && item.provider==='github' &&
    !item.truncated && item.pull?.state==='open' && item.pull.head.sha===selection.headSha &&
    Array.isArray(selection.ids) && selection.ids.length,'Select feedback on the current open PR.')
  const reviews=item.reviews.filter(row=>selection.ids.includes(String(row.id)))
  assert(reviews.length===selection.ids.length && reviews.every(row=>!row.resolved && !row.outdated && row.body?.trim() &&
      (row.kind!=='inline' || (row.resolved===false && row.outdated===false))),
    'Refresh the selected discussion IDs.')
  return {...source,feedback:{...selection,digest:feedbackDigest(item)},items:[{...item,reviews}]}
}
