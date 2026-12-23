import { lstatSync, readFileSync } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { filePatches, git, safePath } from './files.mjs'
import { instructionPathKey } from './projects.mjs'

export const protectedPath = /(^|\/)(\.|node_modules\/|credentials|secrets)|\.(pem|key|p12|lock)$/i
export const secret = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|(?:ghp_|github_pat_|sk-proj-)[a-zA-Z0-9_-]{16,}/
export const batchReadGuidance = 'Prefer one read_batch call when several needed file ranges or searches are already known. Use a single-item tool for one item. Never add reads just to fill a batch.'
const stopWords = new Set(['this','that','with','from','into','when','where','what','which','about','should','would','could','there','their','these','those','para','como','pelo','pela','isso','esse','essa','mais','pode','fazer','faca','criar','alterar','atualizar','revisar','verificar','projeto','branch','feature','issue','card','task'])

// Checkout evidence uses Git paths regardless of where the instructions were captured.
function checkoutPathKey(value) {
  const path = String(value || '').replace(/^\/+/, '')
  return path && instructionPathKey({ instructionsRef: 'HEAD' }, path).replace(/\/+$/, '')
}

export function isBlockedInstructionPath(path, instructionPaths = []) {
  const normalized = checkoutPathKey(path)
  return (instructionPaths || []).some(entry => {
    const clean = checkoutPathKey(entry)
    return Boolean(clean) && (normalized === clean || normalized.startsWith(clean + '/'))
  })
}

const testOrFixturePath = /(?:^|\/)(?:tests?|__tests__|fixtures?|mocks?|__mocks__|__snapshots__)\/|[._](?:spec|test|snap)\./i
const schemaOrMigrationPath = /(?:^|\/)(?:migrations?|prisma|db\/migrate|schema)\/|schema\.prisma$|\.sql$/i
const contractOrRoutePath = /(?:^|\/)(?:openapi|swagger|routes?|routers?|controllers?|dtos?|contracts?|schemas?)\/|openapi\.ya?ml$/i

export function prioritizeReviewPaths(paths) {
  const rank = path => {
    if (schemaOrMigrationPath.test(path)) return 0
    if (contractOrRoutePath.test(path) && !testOrFixturePath.test(path)) return 1
    if (!testOrFixturePath.test(path)) return 2
    return 3
  }
  return [...new Set(paths)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

function goalTokens(text) {
  return [...new Set(String(text || '').toLowerCase().split(/[^a-z0-9_-]+/).filter(token => token.length >= 4 && !stopWords.has(token)))].slice(0, 24)
}

function rankPaths(listed, tokens) {
  if (!tokens.length) return []
  return listed.map(path => {
    const lower = path.toLowerCase()
    const score = tokens.reduce((sum, token) => sum + (lower.includes(token) ? (lower.endsWith('/' + token) || lower.includes('/' + token + '.') ? 3 : 1) : 0), 0)
    return { path, score }
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).map(item => item.path)
}

function compactInventory(listed, ranked) {
  const ordered = [...new Set([...ranked, ...listed.filter(path => !path.includes('/') || path.endsWith('/package.json')), ...listed])]
  const inventory = []
  let bytes = 0
  for (const path of ordered) {
    if (protectedPath.test(path)) continue
    const size = Buffer.byteLength(path) + 3
    if (inventory.length >= 400 || bytes + size > 24000) break
    inventory.push(path)
    bytes += size
  }
  return inventory
}

function compactPatch(patch) {
  const hunk = patch.indexOf('\n@@')
  return hunk < 0 ? patch : patch.slice(hunk + 1)
}

// The host supplies bounded evidence to workers with tools disabled. Never load
// instructions from the implementation checkout in place of the frozen source.
export function workspaceContext(directory, project, {paths = [], baseSha, reviewOnly = false, snapshotQuestion = false, snapshotProposal = false, snapshotValidation = false, snapshotStage = false, diffOnly = false, preferDiff = false, questionGoal = '', mcpRead = false} = {}) {
  const listed = git(directory, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)
  const untracked = diffOnly || preferDiff ? new Set(git(directory, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)) : null
  const tracked = new Set(listed)
  const snap = snapshotQuestion || snapshotProposal || snapshotValidation || snapshotStage
  const cited = snap ? listed.filter(path => questionGoal.includes(path)) : []
  const tokens = !paths.length && !cited.length && listed.length > 60 ? goalTokens(questionGoal) : []
  const ranked = tokens.length ? rankPaths(listed, tokens) : []
  const largeUnscoped = !paths.length && !cited.length && !reviewOnly && listed.length > 60
  // Planning has no approved paths yet. A cited file (often README.md) must not hide the source it describes.
  const planningSupplement = cited.length && snapshotProposal && !paths.length
    ? listed.length > 60 ? rankPaths(listed, goalTokens(questionGoal)).slice(0, 12) : listed : []
  const selected = new Set([...paths.filter(path => tracked.has(path)), ...(cited.length ? [...cited, ...planningSupplement] : reviewOnly || (snapshotProposal || snapshotValidation) && paths.length ? [] : largeUnscoped ? ranked.slice(0, 12) : listed)])
  const diff = [], files = [], omitted = new Set()
  let diffBytes = 0
  if (!snapshotProposal && baseSha && /^[a-f0-9]{40}$/.test(baseSha)) {
    const orderedDiffPaths = reviewOnly || preferDiff ? prioritizeReviewPaths(paths) : [...new Set(paths)]
    const readable = orderedDiffPaths.filter(path => !protectedPath.test(path))
    const initialBudget = mcpRead ? 64000 : reviewOnly ? 480000 : diffOnly || preferDiff ? 160000 : 100000
    const collectDiffs = (unified, stripHeader) => {
      const entries = []
      const skipped = new Set(orderedDiffPaths.filter(path => protectedPath.test(path)))
      let budget = initialBudget
      let bytes = 0
      for (const {path, patch:raw} of filePatches(directory, [baseSha], readable, unified)) {
        if (!raw) continue
        const patch = stripHeader ? compactPatch(raw) : raw
        const size = Buffer.byteLength(patch)
        if (size > budget || secret.test(patch)) { skipped.add(path); continue }
        entries.push({ path, patch })
        budget -= size
        bytes += size
      }
      return { entries, skipped:orderedDiffPaths.filter(path => skipped.has(path)), bytes }
    }
    let collected = collectDiffs(null, false)
    if (collected.skipped.length && !mcpRead) {
      const compact = collectDiffs(1, true)
      if (compact.entries.length > collected.entries.length) collected = compact
    }
    diff.push(...collected.entries)
    diffBytes = collected.bytes
    for (const path of collected.skipped) omitted.add(path)
  }
  let remaining = mcpRead
    ? Math.max(0, 32000 - Math.min(32000, Math.floor(diffBytes / 2)))
    : snapshotQuestion && !snapshotProposal ? 48000
    : diffOnly ? 64000
    : reviewOnly && preferDiff ? Math.max(48000, 160000 - diffBytes)
    : preferDiff ? Math.max(32000, 120000 - diffBytes)
    : largeUnscoped ? 48000
    : snap ? 96000 : 320000
  const orderedSelected = preferDiff && !diffOnly
    ? [...[...selected].filter(path => untracked.has(path)), ...prioritizeReviewPaths([...selected].filter(path => !untracked.has(path)))]
    : [...selected]
  const diffPaths = new Set(diff.map(entry => entry.path))
  for (const path of orderedSelected) {
    if (diffOnly && !untracked.has(path)) continue
    if (protectedPath.test(path) || isBlockedInstructionPath(path, project.instructionPaths)) continue
    if (mcpRead && diffPaths.has(path)) continue
    const target = safePath(directory, path)
    const stat = lstatSync(target, {throwIfNoEntry:false})
    if (!stat?.isFile() || stat.size > Math.min(48000, remaining)) {
      if (!(preferDiff && diffPaths.has(path))) omitted.add(path)
      continue
    }
    const bytes = readFileSync(target)
    if (!isUtf8(bytes) || bytes.includes(0) || secret.test(bytes.toString('utf8'))) {
      if (!(preferDiff && diffPaths.has(path))) omitted.add(path)
      continue
    }
    remaining -= bytes.length
    files.push({path,content:bytes.toString('utf8')})
  }
  const omittedList = [...omitted]
  const inventory = largeUnscoped ? compactInventory(listed, ranked) : undefined
  const mcpNotice = mcpRead
    ? { server: 'factory_read', tools: ['list_changed_files', 'get_file_diff', 'read_file', 'search_code', 'read_batch'] }
    : undefined
  const payload = diffOnly || preferDiff
    ? { diff, files, omitted: omittedList, ...(mcpNotice ? { mcpRead: mcpNotice } : {}) }
    : { files, diff, omitted: omittedList, ...(inventory ? { inventory } : {}), ...(mcpNotice ? { mcpRead: mcpNotice } : {}) }
  const heading = mcpRead
    ? '\n\nCHECKOUT EVIDENCE (use read-only MCP server "factory_read" with tools list_changed_files, get_file_diff, read_file, search_code, read_batch to inspect any omitted file, full file content, base commit ref:"base", consumers, or tests on demand; do not report a file as truncated when it can be read via factory_read. ' + batchReadGuidance + ')\n'
    : '\n\nCHECKOUT EVIDENCE (report gaps for omitted files)\n'
  return heading + JSON.stringify(payload)
}
