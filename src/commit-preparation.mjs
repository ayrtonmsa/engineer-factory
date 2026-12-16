import { existsSync, readFileSync, lstatSync, readlinkSync, statSync } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { join, relative } from 'node:path'
import { digest, git, safePath } from './files.mjs'
import { hookEvidence } from './git-hooks.mjs'

const secret = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|(?:ghp_|github_pat_|sk-proj-)[a-zA-Z0-9_-]{16,}/

export function hookInspectionEvidence(repository, cwd, hooks = hookEvidence(repository)) {
  const files = [], packageConfig = [], omitted = [], seen = new Set()
  let remaining = 32000
  const readBounded = (root, relPath, absolute) => {
    const key = root + '\0' + relPath
    if (seen.has(key)) return
    seen.add(key)
    const stat = lstatSync(absolute, {throwIfNoEntry:false})
    if (!stat?.isFile() || stat.isSymbolicLink() || stat.size > Math.min(16000, remaining)) { omitted.push(relPath); return }
    const bytes = readFileSync(absolute)
    if (!isUtf8(bytes) || bytes.includes(0)) { omitted.push(relPath); return }
    const content = bytes.toString('utf8')
    if (secret.test(content)) { omitted.push(relPath); return }
    remaining -= bytes.length
    files.push({source: root === repository ? 'principal' : 'worktree', path: relPath, content})
  }
  for (const entry of hooks.files || []) {
    const rel = relative(repository, entry.path)
    if (!rel.startsWith('..') && !rel.startsWith('/')) readBounded(repository, rel, entry.path)
  }
  for (const root of new Set([repository, cwd].filter(Boolean))) {
    const configs = git(root, ['ls-files', '-co', '--exclude-standard', '-z', '--',
      '*lintstaged*', '*lint-staged*', '*commitlint*', '**/*lintstaged*', '**/*lint-staged*', '**/*commitlint*']).split('\0').filter(Boolean)
    for (const name of [...new Set(configs)].sort()) {
      if (name.includes('node_modules/')) continue
      try { readBounded(root, name, safePath(root, name)) } catch { omitted.push(name) }
    }
    const pkgPath = join(root, 'package.json')
    const stat = lstatSync(pkgPath, {throwIfNoEntry:false})
    if (stat?.isFile() && !stat.isSymbolicLink() && stat.size <= 256000) {
      try {
        const parsed = JSON.parse(readFileSync(pkgPath, 'utf8'))
        const config = {}
        for (const key of ['name', 'scripts', 'lint-staged', 'commitlint', 'husky']) {
          if (parsed[key] !== undefined) config[key] = parsed[key]
        }
        const serialized = JSON.stringify(config)
        if (!secret.test(serialized) && Buffer.byteLength(serialized) <= 8000) {
          packageConfig.push({source: root === repository ? 'principal' : 'worktree', path: 'package.json', config})
        } else if (config.scripts) {
          const filtered = { ...config, scripts: Object.fromEntries(Object.entries(config.scripts).filter(([k]) => /lint|commit|husky|format|prepare|check|test/i.test(k))) }
          const small = JSON.stringify(filtered)
          if (!secret.test(small) && Buffer.byteLength(small) <= 8000) packageConfig.push({source: root === repository ? 'principal' : 'worktree', path: 'package.json', config: filtered})
          else omitted.push('package.json')
        }
      } catch { omitted.push('package.json') }
    }
  }
  return { source: repository, files, packageConfig, omitted }
}

export function canPlanDuringReview(task) {
  return task.target === 'workspace' && Boolean(task.plan?.approval) &&
    ['queued', 'running'].includes(task.status) && ['quality', 'review', 'understanding'].includes(task.stage)
}

export function hookToolVersions(repository) {
  const versions = {}
  for (const name of ['husky','lint-staged','@commitlint/cli']) {
    const file = join(repository,'node_modules',name,'package.json')
    try { versions[name] = JSON.parse(readFileSync(file,'utf8')).version ?? null }
    catch { versions[name] = null }
  }
  return versions
}

// Hash the hook setup, path selection and configuration discovery inputs on both
// sides of the worktree boundary. Only self-contained inspections are reusable.
export function hookInspectionKey(task, instructionDigest, selectedPaths, hooks = hookEvidence(task.project.repository)) {
  const repository = task.project.repository
  const changed = selectedPaths || [...new Set([...git(task.cwd, ['diff', '--name-only', '-z', 'HEAD']).split('\0'),
    ...git(task.cwd, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0')].filter(Boolean))].sort()
  const inputs = []
  let reusable = true
  for (const root of new Set([repository, task.cwd])) {
    const names = git(root, ['ls-files', '-co', '--exclude-standard', '-z', '--',
      '.husky', '**/package.json', 'package.json', '*lintstaged*', '*lint-staged*', '*commitlint*',
      'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock']).split('\0').filter(Boolean)
    for (const name of [...new Set(names)].sort()) {
      const path = join(root, name)
      const stat = lstatSync(path, {throwIfNoEntry:false})
      if (stat?.isSymbolicLink()) {
        reusable = false
        inputs.push([root, name, readlinkSync(path)])
      } else {
        inputs.push([root, name, stat?.mode, stat?.isFile() ? digest(readFileSync(path)) : null])
      }
    }
  }
  for (const name of ['husky','lint-staged','@commitlint/cli']) {
    const path = join(repository, 'node_modules', name, 'package.json')
    inputs.push([name, statSync(path,{throwIfNoEntry:false})?.isFile() ? digest(readFileSync(path)) : null])
  }
  const key = digest([repository, task.branch, instructionDigest, hooks, changed, inputs])
  return reusable ? key : 'uncached-' + key
}
