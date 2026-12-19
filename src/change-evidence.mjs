import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { skillPath as resolveSkillPath } from './skill-paths.mjs'
import { posix } from 'node:path'
import { digest, git, safePath } from './files.mjs'
import { collectRepositoryPrecedents } from './repository-precedents.mjs'
import { changedReviewPaths } from './stage-contract.mjs'

// Navigation hints only. Unsupported syntax and truncated searches still require inspection.
function sourceText(cwd, path) {
  try {
    const file = safePath(cwd,path)
    const stat = lstatSync(file)
    if (stat.isFile() && stat.size <= 512_000) return readFileSync(file,'utf8')
  } catch {}
  return null
}

function changeRows(task, base, paths) {
  const entries = new Map(paths.map(path => [path,{path,hunks:[],symbols:[]}]))
  const names = git(task.cwd,['diff','--name-status','-z','-M',base,'--']).split('\0')
  for (let i=0; names[i];) {
    const status = names[i++], first = names[i++]
    const path = status.startsWith('R') ? names[i++] : first
    const row = entries.get(path)
    if (row) Object.assign(row,{status,...(first !== path && {from:first})})
  }
  let row, line
  function symbol(text) {
    const match = text.match(/\b(?:class|interface|enum|function|def|type|struct|const)\s+([A-Za-z_]\w*)/)
    if (match && row.symbols.length < 32) row.symbols.push({name:match[1],line})
  }
  // Bound the optional patch index independently from the mandatory path coverage.
  try {
    const patch = git(task.cwd,['-c','core.quotePath=false','diff','--no-ext-diff','--no-textconv','--no-color','--unified=0','-M',base,'--'])
    for (const text of patch.split('\n')) {
      if (text.startsWith('diff --git ')) row = null
      if (text.startsWith('--- a/')) row = entries.get(text.slice(6).replace(/\t$/,''))
      if (text.startsWith('+++ b/')) row = entries.get(text.slice(6).replace(/\t$/,''))
      const hunk = row && /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text)
      if (hunk) {
        line = Number(hunk[3])
        row.hunks.push({before:Number(hunk[1]),removed:Number(hunk[2] ?? 1),after:line,added:Number(hunk[4] ?? 1)})
      } else if (row && text.startsWith('+') && !text.startsWith('+++')) { symbol(text); line++ }
    }
  } catch { return {files:[...entries.values()],partial:true} }
  for (row of entries.values()) {
    if (row.status) continue
    row.status = '?'
    const content = sourceText(task.cwd,row.path)
    if (content === null || content.includes('\0')) continue
    const lines = content.split('\n')
    if (lines.at(-1) === '') lines.pop()
    row.hunks.push({before:0,removed:0,after:1,added:lines.length})
    lines.forEach((text,index) => { line=index+1; symbol(text) })
  }
  return {files:[...entries.values()]}
}

function references(cwd, files) {
  const names = [...new Set(files.flatMap(file => file.symbols.map(item => item.name)))].slice(0,32)
  if (!names.length) return []
  try {
    const matches = git(cwd,['grep','--untracked','-I','-n','-z','-o','-w','-F',...names.flatMap(name => ['-e',name]),'--',
      '*.ts','*.tsx','*.js','*.jsx','*.mjs','*.php','*.py','*.go','*.dart'])
    return matches.split('\n').slice(0,300).flatMap(match => {
      const [path,line,symbol] = match.split('\0')
      return names.includes(symbol) ? [{path,line:Number(line),symbol}] : []
    })
  } catch { return [] }
}

const testPath = /(?:^|\/)(?:tests?|__tests__)\/|[._](?:spec|test)\.|Test\.php$/i

// Hunks inside a function body expose no symbol to search. Pair changed sources with tests
// that share their file name so reviewers still see the matching suite.
export function namedTestCandidates(cwd, paths,limit=12) {
  const stems = [...new Set(paths.filter(path => !testPath.test(path)).map(path => posix.basename(path).replace(/\.[^.]+$/, '').toLowerCase()).filter(stem => stem.length >= 3))]
  if (!stems.length) return []
  let tracked
  try { tracked = git(cwd, ['ls-files', '-z']).split('\0').filter(Boolean) } catch { return [] }
  return tracked.filter(path => testPath.test(path) && !paths.includes(path) &&
    stems.includes(posix.basename(path).toLowerCase().replace(/(?:[._](?:spec|test))?\.[^.]+$/, '').replace(/test$/, '')))
    .slice(0, limit).map(path => ({ path, line: null, symbol: null, match: 'file_name' }))
}

export function changeEvidence(store, task, frozen) {
  const base = task.reviewProvenance?.mergeBase || task.baseSha
  const id = digest([1,task.projectId,task.cwd,task.baseline,base,frozen.digest])
  const fullReport = store.path('change-evidence',id)
  let record
  const cached = existsSync(fullReport)
  if (cached) record = store.get('change-evidence',id)
  else {
    const index = changeRows(task,base,changedReviewPaths(task))
    const occurrences = references(task.cwd,index.files)
    record = {id,base,head:git(task.cwd,['rev-parse','HEAD']),baseline:task.baseline,
      ...index,occurrences,testCandidates:(() => {
        const bySymbol = occurrences.filter(({path}) => testPath.test(path))
        const named = namedTestCandidates(task.cwd,index.files.map(file => file.path)).filter(item => !bySymbol.some(row => row.path === item.path))
        return [...bySymbol, ...named]
      })()}
  }
  const paths = record.files.map(row => row.path)
  // Reuse navigation hints only within the same frozen base and workspace digest.
  const previous = record.precedents
  let precedents
  if (['quality','review'].includes(task.stage) && task.continuationReview?.toBaseline !== task.baseline) {
    precedents = record.precedents ?? collectRepositoryPrecedents(task, paths, paths)
    if (precedents.status !== 'unavailable') record.precedents = precedents
  }
  if (!cached || previous !== record.precedents) store.put('change-evidence', record)
  return {paths, precedents, summary:{fullReport,base,head:record.head,
    files:record.files.slice(0,25).map(({path,status,from,hunks,symbols}) => ({path,status,from,hunks:hunks.slice(0,4),symbols:symbols.slice(0,4)})),
    testCandidates:record.testCandidates.slice(0,12),navigationOnly:true}}
}

// Resolve source path literals in the selected skill (including specialized extension checklists).
export function skillSourceIndex(task,frozen,skill) {
  const path = resolveSkillPath(frozen.files, skill)
  const source = frozen.files.find(file => file.path === path)
  if (!source) return []
  const paths = [...new Set([...source.content.matchAll(/`([\w./-]+\.(?:[cm]?[jt]sx?|php|py|go|dart|ya?ml|prisma))`/g)].map(match=>match[1]))]
  return paths.slice(0,100).map(path => {
    try {return {path,present:lstatSync(safePath(task.cwd,path),{throwIfNoEntry:false})?.isFile() === true}}
    catch {return {path,present:false}}
  })
}

// YAML navigation for split and inline OpenAPI path items. Other layouts remain unresolved.
export function operationIndex(task) {
  const paths = task.documentation?.openApi?.paths || task.plan?.documentation?.openApi?.paths || []
  const files = new Set(paths)
  const operations = [], references = [], sourceRoutes = []
  const candidateRoutes = (task.plan?.paths || []).filter(path=>/(?:routes?|routers?)[./]/i.test(path) && /\.[cm]?[jt]sx?$/.test(path))
  for (const path of candidateRoutes) {
    const content = sourceText(task.cwd,path)
    if (!content) continue
    for (const match of content.matchAll(/\b([\w$]*(?:router|route))\.(get|post|put|patch|delete|options|head|trace)\s*\(\s*['"]([^'"\n]*)['"]/gi)) {
      sourceRoutes.push({path,line:content.slice(0,match.index).split('\n').length,router:match[1],method:match[2].toUpperCase(),relativeRoute:match[3]})
    }
  }
  const roots = git(task.cwd,['ls-files','-co','--exclude-standard','-z','--','*openapi.yaml','*openapi.yml']).split('\0').filter(Boolean)
  for (const path of new Set([...roots,...paths])) {
    const content = sourceText(task.cwd,path)
    if (!content) continue
    let route = null, indent = -1
    content.split('\n').forEach((text,index) => {
      if (text.trim() && text.search(/\S/) <= indent) route = null
      const key = /^(\s*)['"]?(\/[^'":]*?)['"]?:\s*(?:\{|#|$)/.exec(text)
      if (key) { route = key[2]; indent=key[1].length }
      const method = /^\s*(get|post|put|patch|delete|options|head|trace):\s*(?:#.*)?$/i.exec(text)
      if (files.has(path) && method) operations.push({path,line:index+1,route,method:method[1].toUpperCase()})
      const ref = /(?:^\s*|[{,]\s*)['"]?\$ref['"]?\s*:\s*['"]?([^'"\s#},]+)/.exec(text)?.[1]
      if (!ref || ref.includes(':')) return
      const target = posix.normalize(posix.join(posix.dirname(path),ref))
      if (!files.has(path) && !files.has(target)) return
      let present = false
      try {present = lstatSync(safePath(task.cwd,target),{throwIfNoEntry:false})?.isFile() === true} catch {}
      references.push({path,line:index+1,route,target,present})
    })
  }
  for (const operation of operations) {
    if (!operation.route) operation.routeCandidates = references.filter(ref=>ref.target===operation.path && ref.route).map(ref=>ref.route)
  }
  return {sourceRoutes:sourceRoutes.slice(0,150),sourceRouteCount:sourceRoutes.length,operations:operations.slice(0,150),references:references.slice(0,150),operationCount:operations.length,referenceCount:references.length,navigationOnly:true}
}
