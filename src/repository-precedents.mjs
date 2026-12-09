import { basename, dirname, extname } from 'node:path'
import { git } from './files.mjs'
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
  return {ext,name,parent,directoryEntry,test: /(?:^|[./_-])(?:spec|test|tests|__tests__)(?:[./_-]|$)/i.test(path)}
}

function similarity(target, candidate) {
  if (!target.ext || target.ext !== candidate.ext || target.test !== candidate.test) return 0
  const near = target.parent.join('/') === candidate.parent.join('/')
  const duty = target.name.at(-1) && target.name.at(-1) === candidate.name.at(-1)
  const layer = target.parent.slice(-2).some(part =>
    part !== '.' && candidate.parent.slice(-2).includes(part))
  const stem = target.name.filter(word => candidate.name.includes(word)).length
  const sameOperation = target.name.length > 1 && target.name[0] === candidate.name[0]
  const analogousEntry = target.directoryEntry && candidate.directoryEntry
  if (!near && !duty && !(layer && stem)) return 0
  return (duty ? 7 : 0) + (near ? 5 : 0) + (layer ? 3 : 0) + (sameOperation ? 3 : 0) +
    (analogousEntry ? 6 : 0) + Math.min(stem, 3)
}

// Candidate paths only. Actual equivalence and behavior need source inspection.
export function rankRepositoryPrecedents(basePaths, targets, changed = targets) {
  const touched = new Set([...targets,...changed])
  const candidates = basePaths.filter(path => allowed(path) && !touched.has(path))
    .map(path => ({path, key:comparable(path)}))
  return targets.filter(allowed).slice(0,24).flatMap(path => {
    const target = comparable(path)
    const peers = candidates.map(candidate => ({path:candidate.path, score:similarity(target,candidate.key)}))
      .filter(peer=>peer.score)
      .sort((a,b)=>b.score-a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .slice(0,3).map(peer=>peer.path)
    return peers.length ? [{path, peers}] : []
  })
}

export function collectRepositoryPrecedents(task, scope) {
  const base = task.reviewProvenance?.mergeBase || task.baseSha
  if (!/^[a-f0-9]{40,64}$/.test(base ?? '')) return {status:'unavailable'}
  try {
    const changed = changedReviewPaths(task)
    const paths = git(task.cwd,['ls-tree','-rz',base]).split('\0')
      .filter(entry => /^100(?:644|755) blob /.test(entry))
      .map(entry => entry.slice(entry.indexOf('\t')+1))
    const candidates = rankRepositoryPrecedents(paths, scope ?? changed, changed)
    return {base, status:candidates.length ? 'candidates' : 'not_found', candidates}
  } catch {
    return {base,status:'unavailable'}
  }
}
