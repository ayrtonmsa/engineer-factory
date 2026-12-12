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
