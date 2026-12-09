import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert } from './files.mjs'

// Use Git's line alignment on the immutable proposal, including uncommitted input.
export function proposalHunks(proposal, digest) {
  assert(proposal.digest === digest, 'Review the current proposal.')
  const directory = mkdtempSync(join(tmpdir(), 'engineer-factory-diff-'))
  try {
    return proposal.changes.map(({ path, before, after }) => {
      if (before === null || after === null) return { path, wholeFile: true }
      writeFileSync(join(directory, 'before'), before)
      writeFileSync(join(directory, 'after'), after)
      const result = spawnSync('git', ['-c','diff.interHunkContext=0','diff','--no-index','--no-color','--no-ext-diff','--no-textconv','--text','--unified=0','--','before','after'], {
        cwd: directory, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      })
      assert(result.status === 1, 'Unable to compare the proposal snapshots.')
      const hunks = []
      for (const match of result.stdout.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
        const removed = Number(match[2] ?? 1), added = Number(match[4] ?? 1)
        hunks.push({ beforeStart: Number(match[1]) - Number(removed > 0), removed,
          afterStart: Number(match[3]) - Number(added > 0), added })
      }
      assert(hunks.length, 'No selectable changes found.')
      return { path, hunks }
    })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

// A focused review receives the exact edited lines. Large or whole-file changes
// use the ordinary review packet so that truncation cannot hide part of a diff.
export function reviewEdits(proposals) {
  const edits = []
  let length = 0
  for (const proposal of proposals) {
    if (proposal.status !== 'applied') return null
    for (const [index, entry] of proposalHunks(proposal, proposal.digest).entries()) {
      if (entry.wholeFile) return null
      const change = proposal.changes[index]
      const before = change.before.split('\n'), after = change.after.split('\n')
      for (const hunk of entry.hunks) {
        const removed = before.slice(hunk.beforeStart, hunk.beforeStart + hunk.removed)
        const added = after.slice(hunk.afterStart, hunk.afterStart + hunk.added)
        length += JSON.stringify([removed, added]).length
        if (length > 16000) return null
        edits.push({ path:entry.path, line:hunk.afterStart + 1, removed, added })
      }
    }
  }
  return edits.length ? edits : null
}
