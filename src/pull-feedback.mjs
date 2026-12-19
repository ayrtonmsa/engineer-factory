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

// Check structured signals first. A plain goal is only an additional hint.
export function looksLikePullFix({goal='',workspaceBranch='',revision=''}) {
  if(/^feature\/PR-\d+/i.test(workspaceBranch) || /^refs\/pull\/\d+\/head$/i.test(revision))return true
  const normalized=String(goal).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  if(/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/.test(normalized))return true
  return /\b(?:pr|pull request)\b/.test(normalized) &&
    /\b(?:feedback|comentarios?|comments?|ajustes?|ajustar|resolver|corrigir|correcoes|fix|address|resolve|review notes|review requests?)\b/.test(normalized)
}

export function feedbackDigest(item){
  return digest([item.pull?.head?.sha,item.pull?.state,item.truncated,item.reviews])
}

function isOpenFeedback(row) {
  return ['comment','inline','review'].includes(row.kind) && !row.resolved && !row.outdated && row.body?.trim() &&
    (row.kind!=='inline' || (row.resolved===false && row.outdated===false))
}

export function selectedFeedback(source,selection) {
  const item=source.items.find(row=>row.url===selection.url)
  assert(source.items.length===1 && item?.kind==='pull' && item.provider==='github' &&
    !item.truncated && item.pull?.state==='open' && item.pull.head.sha===selection.headSha &&
    Array.isArray(selection.ids) && selection.ids.length && selection.ids.length<=100 &&
    selection.ids.every(id=>typeof id==='string' && id.length>0) &&
    new Set(selection.ids).size===selection.ids.length,'Select feedback on the current open PR.')
  const reviews=item.reviews.filter(row=>selection.ids.includes(String(row.id)))
  assert(reviews.length===selection.ids.length && new Set(reviews.map(row=>String(row.id))).size===reviews.length &&
    reviews.every(isOpenFeedback),
    'Refresh the selected discussion IDs.')
  return {...source,feedback:{url:selection.url,headSha:selection.headSha,ids:[...selection.ids],digest:feedbackDigest(item)},items:[{...item,reviews}]}
}

export function feedbackSelectionDigest(task) {
  const selection=task.source?.feedback
  const item=task.source?.items?.[0]
  assert(selection && task.source.items.length===1 && item?.url===selection.url &&
    item.pull?.head?.sha===selection.headSha && item.pull.state==='open' && !item.truncated &&
    selection.headSha===task.baseSha && Array.isArray(selection.ids) && selection.ids.length &&
    selection.ids.length===item.reviews?.length && new Set(selection.ids).size===selection.ids.length &&
    new Set(item.reviews.map(row=>String(row.id))).size===selection.ids.length &&
    item.reviews.every(row=>selection.ids.includes(String(row.id)) && isOpenFeedback(row)),
    'Refresh the selected PR discussion and revision.')
  return digest([selection,item.reviews,task.baseSha,task.feedbackBase])
}

export function feedbackContractChange(plan) {
  return plan?.feedback?.assessments.some(item=>item.impact==='change')===true
}

export function verifyFeedbackPlan(task, approved=true) {
  if(!task.feedbackProtocol && !task.plan?.feedback)return
  const {approval,digest:recorded,...body}=task.plan || {}
  assert(task.feedbackProtocol===1 && body.feedback && recorded && digest(body)===recorded &&
    body.feedback.selection===feedbackSelectionDigest(task),'Feedback plan or selection changed. Review a new plan.')
  if(!approved)return
  assert(approval?.digest===recorded && approval.actor==='local_operator' &&
    approval.feedbackDigest===digest(body.feedback),'Review the current discussion plan before continuing.')
  if(feedbackContractChange(body))assert(approval.contractDecision?.confirmed===true &&
    approval.contractDecision.digest===recorded && approval.contractDecision.actor==='local_operator' &&
    typeof approval.contractDecision.reason==='string' && approval.contractDecision.reason.trim(),
    'A current human public contract decision is required.')
}
