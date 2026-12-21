import { basename, dirname, extname } from 'node:path'
import { digest, git } from './files.mjs'
import { isBlockedInstructionPath, protectedPath, secret } from './workspace-context.mjs'
import { changedReviewPaths } from './stage-contract.mjs'

const allowed = path => path.length <= 300 && !/[\x00-\x1f\x7f]/.test(path) &&
  path.split('/').every(part => !part.startsWith('.') && part !== 'node_modules' &&
    !/^(?:secrets?|credentials?|vendor|dist|coverage)$/i.test(part))
const parts = text => text.replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
const comparable = path => {
  const ext = extname(path)
  const name = parts(basename(path, ext))
  const parent = dirname(path).split('/')
  const directoryEntry = parts(parent.at(-1)).join(' ') === name.join(' ')
  return {ext,name,directory:dirname(path),layers:parent.slice(-2),directoryEntry,test: /(?:^|[./_-])(?:spec|test|tests|__tests__)(?:[./_-]|$)/i.test(path)}
}

function similarity(target, candidate) {
  if (!target.ext || target.ext !== candidate.ext || target.test !== candidate.test) return 0
  const near = target.directory === candidate.directory
  const duty = target.name.at(-1) && target.name.at(-1) === candidate.name.at(-1)
  const layer = target.layers.some(part => part !== '.' && candidate.layers.includes(part))
  const stem = target.name.filter(word => candidate.name.includes(word)).length
  const sameOperation = target.name.length > 1 && target.name[0] === candidate.name[0]
  const analogousEntry = target.directoryEntry && candidate.directoryEntry
  if (!near && !duty && !(layer && stem)) return 0
  return (duty ? 7 : 0) + (near ? 5 : 0) + (layer ? 3 : 0) + (sameOperation ? 3 : 0) +
    (analogousEntry ? 6 : 0) + Math.min(stem, 3)
}

const feedbackFile = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|php|rb|swift|graphql|gql|proto|json|ya?ml|md|txt)$/i
const privateFile = /(?:^|\/)(?:auth\.json|credentials?[^/]*|secrets?[^/]*|private|keys?|tokens?|runs|build|generated|skills|AGENTS\.md|CLAUDE\.md|GEMINI\.md)(?:\/|$)/i

function feedbackPath(project,path) {
  if (!allowed(path) || !feedbackFile.test(path) || privateFile.test(path) || /[\\:]/.test(path)) return false
  return !protectedPath.test(path) && !isBlockedInstructionPath(path,project.instructionPaths)
}

// Keep source text separate from the stable metadata used by feedbackEvidence.
function feedbackExcerpts(references, sources, approved) {
  const priority = item => approved.has(item.ref) ? 0 : ['operation','contract'].includes(item.kind) ? 1 : 2
  const excerpts = [], omittedRefs = []
  let bytes = 2
  for (const item of [...references].sort((a,b)=>priority(a)-priority(b))) {
    const lines = sources.get(item.path)
    const index = item.line - 1
    const start = Math.max(0,index-2)
    const context = lines.slice(start,index+5)
    let excerpt = {ref:item.ref,blob:item.blob,startLine:start+1,content:context.join('\n')}
    if (context.some(line=>line.length>1000) || Buffer.byteLength(JSON.stringify(excerpt))>4096) {
      excerpt = {ref:item.ref,blob:item.blob,startLine:item.line,content:lines[index]}
    }
    const size = Buffer.byteLength(JSON.stringify(excerpt)) + Number(excerpts.length>0)
    if (size>4096 || bytes+size>24576) { omittedRefs.push(item.ref); continue }
    excerpts.push(excerpt)
    bytes+=size
  }
  const included = new Set(excerpts.map(item=>item.ref))
  return {excerpts,omittedRefs,references:references.filter(item=>included.has(item.ref))}
}

// Search immutable regular blobs only. A lexical hit is a navigation aid, never a behavioral conclusion.
export function collectFeedbackPrecedents(task, {includeExcerpts=false} = {}) {
  const base = task.feedbackBase || task.reviewProvenance?.mergeBase || task.baseSha
  const unavailable = {status:'unavailable',references:[],truncated:false}
  if (![base,task.baseSha].every(value=>/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value || ''))) return unavailable
  try {
    const project = task.project || {}
    const reviews = task.source.items[0].reviews
    const terms = new Set()
    const addTerms = value => {
      for (const word of String(value || '').slice(0,2048).match(/[A-Za-z_][A-Za-z0-9_]{2,79}/g) || []) {
        if (terms.size>=48) break
        if (!/^(?:the|and|for|this|that|should|could|would|please|test|tests|coverage|what|when|with|from|return|function|const|export)$/i.test(word)) terms.add(word.toLowerCase())
      }
    }
    for (const row of reviews.slice(0,100)) {
      if (row.path && feedbackPath(project,row.path)) addTerms(basename(row.path,extname(row.path)))
      addTerms(row.body)
    }
    const changed = new Set(git(task.cwd,['diff','--no-renames','--name-only','-z',base,'--']).split('\0'))
    for(const path of task.plan?.paths || [])changed.add(path)
    const entries = git(task.cwd,['ls-tree','-rlz',base]).split('\0')
    let truncated = entries.length>10001 || terms.size>=48
    const candidates = []
    for (const entry of entries.slice(0,10000)) {
      const match = /^100(?:644|755) blob ([a-f0-9]{40,64}) +([0-9]+)\t(.+)$/.exec(entry)
      if (!match) continue
      const [,blob,size,path] = match
      if (!feedbackPath(project,path) || changed.has(path)) continue
      if (Number(size)>65536) { truncated=true; continue }
      const contract = /(?:^|[./_-])(?:api|contracts?|openapi|schema|spec|types?)(?:[./_-]|$)/i.test(path) || /\.(?:graphql|gql|proto)$/i.test(path)
      const score = Number(contract)*2 + Number(parts(path).some(word=>terms.has(word)))*3 + Number(reviews.some(row=>row.path && dirname(row.path)===dirname(path)))
      candidates.push({path,blob,size:Number(size),contract,score})
    }
    candidates.sort((a,b)=>b.score-a.score || (a.path<b.path?-1:a.path>b.path?1:0))
    truncated ||= candidates.length>64
    const references=[]
    const sources=includeExcerpts ? new Map() : null
    let bytes=0, files=0
    for (const {path,blob,size,contract} of candidates.slice(0,64)) {
      if (bytes+size>524288 || references.length>=48) { truncated=true; break }
      bytes+=size; files++
      const content=git(task.cwd,['cat-file','blob',blob])
      if (content.includes('\0') || content.includes('\uFFFD') || /-----BEGIN .*PRIVATE KEY-----|(?:password|api[_-]?key|access[_-]?token)\s*[:=]\s*['"][^'"]+/i.test(content)) continue
      if (secret.test(content)) continue
      const lines=content.split('\n')
      let count=0
      for (const [index,line] of lines.entries()) {
        if (line.length>1000) continue
        const words=line.match(/[A-Za-z_][A-Za-z0-9_]{2,79}/g) || []
        const symbol=words.find(word=>terms.has(word.toLowerCase()))
        if (!symbol) continue
        if (count>=3 || references.length>=48) { truncated=true; break }
        const kind=contract?'contract':comparable(path).test?'test':/\b(?:function|class|def|func|interface|type|const|enum|struct)\b/.test(line)?'operation':'reference'
        if (sources && !count) sources.set(path,lines)
        references.push({ref:path+':'+(index+1),path,line:index+1,symbol,kind,blob})
        count++
      }
    }
    const search={base,status:references.length?'candidates':'not_found',references,truncated,files,bytes}
    if (!sources) return search
    const approved=new Set((task.plan?.feedback?.evidence?.references || []).map(item=>item.ref))
    const packet=feedbackExcerpts(references,sources,approved)
    return {...search,...packet,truncated:truncated || packet.omittedRefs.length>0}
  } catch { return unavailable }
}

export function feedbackEvidence(task, search, assessments, paths) {
  const refs=new Set(assessments.flatMap(row=>[...row.support,...row.contrary]))
  const references=search.references.filter(item=>refs.has(item.ref))
  if (references.length!==refs.size || references.some(item=>paths.includes(item.path))) throw new Error('Cite unchanged feedback precedents outside the proposed files.')
  return {base:search.base,status:search.status,truncated:search.truncated,references,digest:digest(references)}
}

export function verifyFeedbackEvidence(task) {
  const evidence=task.plan?.feedback?.evidence
  if (!evidence) throw new Error('Missing feedback evidence. Review the plan again.')
  const current=collectFeedbackPrecedents(task)
  const selected=feedbackEvidence(task,current,task.plan.feedback.assessments,task.plan.paths)
  if (current.status==='unavailable' || selected.base!==evidence.base || selected.digest!==evidence.digest ||
      digest(evidence.references)!==evidence.digest) throw new Error('Feedback evidence changed. Review a new plan.')
}

// Candidate paths only. Actual equivalence and behavior need source inspection.
export function rankRepositoryPrecedents(basePaths, targets, changed = targets) {
  const touched = new Set([...targets,...changed])
  const shortlist = targets.filter(allowed).slice(0,24).map(path => ({path, key:comparable(path), peers:[]}))
  const extensions = new Set(shortlist.map(item => item.key.ext).filter(Boolean))
  for (const path of basePaths) {
    if (touched.has(path) || !extensions.has(extname(path)) || !allowed(path)) continue
    const candidate = comparable(path)
    for (const {key, peers} of shortlist) {
      const score = similarity(key, candidate)
      if (!score) continue
      const index = peers.findIndex(peer => score > peer.score || score === peer.score && path < peer.path)
      if (index >= 0) peers.splice(index, 0, {path, score})
      else if (peers.length < 3) peers.push({path, score})
      if (peers.length > 3) peers.pop()
    }
  }
  return shortlist.filter(item => item.peers.length).map(({path, peers}) => ({path, peers:peers.map(peer => peer.path)}))
}

export function collectRepositoryPrecedents(task, scope, changedPaths) {
  const base = task.reviewProvenance?.mergeBase || task.baseSha
  if (!/^[a-f0-9]{40,64}$/.test(base ?? '')) return {status:'unavailable'}
  try {
    const changed = changedPaths ?? changedReviewPaths(task)
    const paths = git(task.cwd,['ls-tree','-rz',base]).split('\0')
      .filter(entry => /^100(?:644|755) blob /.test(entry))
      .map(entry => entry.slice(entry.indexOf('\t')+1))
    const candidates = rankRepositoryPrecedents(paths, scope ?? changed, changed)
    return {base, status:candidates.length ? 'candidates' : 'not_found', candidates}
  } catch {
    return {base,status:'unavailable'}
  }
}
