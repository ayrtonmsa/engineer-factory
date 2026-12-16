import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { digest, git, safePath } from './files.mjs'

export function hookEvidence(root, phase = 'commit') {
  let configured = ''
  try { configured = git(root,['config','--get','core.hooksPath']) } catch {}
  const directory = configured ? resolve(root,configured) : git(root,['rev-parse','--path-format=absolute','--git-path','hooks'])
  const names = phase === 'push' ? ['pre-push'] : ['pre-commit','prepare-commit-msg','commit-msg','post-commit','post-index-change','reference-transaction']
  const files = names.map(name=>join(directory,name)).filter(existsSync)
  const huskyRoot = join(root,'.husky')
  const expected = names.filter(name => existsSync(join(huskyRoot,name)))
  const missing = new Set()
  for (const name of expected) {
    files.push(join(huskyRoot,name))
    if (!configured || !existsSync(join(directory,name))) missing.add(join(directory,name))
  }
  if (directory === join(huskyRoot,'_') && files.length) {
    const dispatcher = join(directory,'h')
    if (existsSync(dispatcher)) files.push(dispatcher)
    else missing.add(dispatcher)
  }
  // Helpers may be selected dynamically by shell or Node code. Bind the
  // tracked Husky support tree, including working-copy edits and deletions.
  if (expected.length) {
    const tracked = git(root,['ls-files','-z','--','.husky']).split('\0').filter(Boolean)
    for (const name of tracked) {
      const path = safePath(root,name)
      if (existsSync(path) && statSync(path).isFile()) files.push(path)
      else missing.add(path)
    }
  }
  for (const path of [...new Set(files)]) {
    if (!/^\s*(?:\.|source)\s+[^\n]*\/_[/]husky\.sh["']?\s*$/m.test(readFileSync(path,'utf8'))) continue
    const helper = join(dirname(path),'_','husky.sh')
    if (existsSync(helper)) files.push(helper)
    else missing.add(helper)
  }
  const missingHelpers = [...missing].sort()
  const tooling = files.length ? ['package.json','pnpm-lock.yaml','yarn.lock','package-lock.json','node_modules/.modules.yaml']
    .map(name=>join(root,name)).filter(existsSync).map(path=>({path,digest:digest(readFileSync(path))})) : []
  return { source:root, tooling, directory, configured, ...(missingHelpers.length && {missingHelpers}), files: [...new Set(files)].sort().map(path=>({path,mode:statSync(path).mode & 0o777,digest:digest(readFileSync(path))})), missingSetup: missingHelpers.length > 0 }
}

// Git and hook subprocesses keep the target worktree and its index. In the
// private mount namespace each dependency resolves to its principal realpath.
export function dependencyMounts(cwd, repository) {
  if (cwd === repository) return []
  const manifests = git(cwd,['ls-files','-z','--','package.json','*/package.json']).split('\0').filter(Boolean)
  const directories = new Set(['.',...manifests.map(dirname)])
  const mounts = []
  for (const dir of directories) {
    const source = join(repository,dir,'node_modules'), target = join(cwd,dir,'node_modules')
    if (!existsSync(join(cwd,dir)) || !existsSync(source) && !existsSync(target)) continue
    if (existsSync(source)) {
      mounts.push('--ro-bind',source,source)
      if (existsSync(target) && realpathSync(target) === realpathSync(source)) continue
    }
    mounts.push('--tmpfs',target)
    if (existsSync(source)) {
      for (const entry of readdirSync(source)) mounts.push('--symlink',join(source,entry),join(target,entry))
    }
    mounts.push('--remount-ro',target)
  }
  return mounts
}

export function hookGit(cwd, hooks, args, environment = {}) {
  const modules = join(hooks.source,'node_modules')
  const env = {...environment, PATH:join(modules,'.bin')+':'+process.env.PATH,NODE_PATH:modules,npm_config_offline:'true'}
  const mounts = hooks.files.length ? dependencyMounts(cwd,hooks.source) : []
  return git(cwd,['-c','core.hooksPath='+hooks.directory,...args],env,
    mounts.length ? ['--die-with-parent','--bind','/','/','--dev-bind','/dev','/dev',...mounts] : [])
}
