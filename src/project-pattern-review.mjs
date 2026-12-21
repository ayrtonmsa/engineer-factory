import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { promisify } from 'node:util'
import { assert, digest, git, safePath } from './files.mjs'
import { changedReviewPaths } from './stage-contract.mjs'

export const reviewPolicyPath = '.codex/review-policy.json'
const exec = promisify(execFile)

export function reviewPolicy(files) {
  const descriptor = files.find(file => file.path === reviewPolicyPath)
  if (!descriptor) return {lintRepairRules:[]}
  const {version,lintRepairRules = [],verifier} = JSON.parse(descriptor.content)
  assert(version === 1 && Array.isArray(lintRepairRules) && lintRepairRules.every(rule =>
    typeof rule === 'string' && /^[\w@/-]+$/.test(rule)), 'Invalid project review policy.')
  if (verifier) {
    assert(/^\.codex\/review\/[\w-]+\.mjs$/.test(verifier.path) && /^[a-f0-9]{64}$/.test(verifier.sha256) &&
      Array.isArray(verifier.extensions) && verifier.extensions.length && verifier.extensions.every(ext => /^\.[a-z0-9]+$/.test(ext)) &&
      verifier.messages && typeof verifier.messages === 'object' && !Array.isArray(verifier.messages) &&
      Object.values(verifier.messages).every(message => typeof message === 'string' && message.length <= 500),
    'Invalid project verifier declaration.')
  }
  return {lintRepairRules,verifier}
}

export async function projectPatternReview(task, declaration, files, signal) {
  const script = files.find(file => file.path === declaration.path)
  const base = task.reviewProvenance?.mergeBase || task.baseSha
  const evidence = {baseline:task.baseline,base,source:declaration.path,verifierDigest:script && digest(script.content)}
  if (evidence.verifierDigest !== declaration.sha256) return {...evidence,status:'unverified_script'}
  let directory
  try {
    const paths = changedReviewPaths(task).filter(path => declaration.extensions.includes(extname(path)) &&
      path.split('/').every(part => !part.startsWith('.') && part !== 'node_modules'))
    if (!paths.length) return {...evidence,status:'no_matching_files',paths,findings:[]}
    let bytes = 0
    const changes = paths.map(path => {
      const file = safePath(task.cwd,path)
      const stat = statSync(file,{throwIfNoEntry:false})
      if (!stat) return {path,content:null}
      bytes += stat.size
      assert(stat.isFile() && bytes <= 2_000_000,'Verifier input too large.')
      return {path,content:readFileSync(file,'utf8')}
    })
    const baselinePaths = git(task.cwd,['ls-tree','-r','--name-only','-z',base]).split('\0').filter(Boolean)
    directory = mkdtempSync(join(tmpdir(),'loop-review-'))
    writeFileSync(join(directory,'check.mjs'),script.content,{mode:0o600})
    writeFileSync(join(directory,'input.json'),JSON.stringify({version:1,base,baselinePaths,changes}),{mode:0o600})
    const libs = ['/lib','/lib64','/usr/lib'].flatMap(path=>['--ro-bind-try',path,path])
    const args = ['--die-with-parent','--unshare-all','--new-session','--clearenv',...libs,
      '--ro-bind',process.execPath,'/node','--ro-bind',directory,'/review','--dev','/dev','--remount-ro','/',
      '--','/node','--permission','--allow-fs-read=/review','--max-old-space-size=64','/review/check.mjs']
    const {stdout} = await exec('bwrap',args,{timeout:30000,killSignal:'SIGKILL',signal,maxBuffer:64_000})
    const output = JSON.parse(stdout)
    assert(Array.isArray(output.findings) && output.findings.length <= 100,'Invalid verifier result.')
    const findings = output.findings.map(({path,rule}) => {
      assert(paths.includes(path) && typeof rule === 'string' && Object.hasOwn(declaration.messages,rule),'Invalid verifier finding.')
      return {path,rule,message:declaration.messages[rule]}
    })
    return {...evidence,status:findings.length?'signals':'passed',paths,findings}
  } catch (error) {
    if (signal?.aborted) throw error
    return {...evidence,status:'tool_failed'}
  } finally {
    if (directory) rmSync(directory,{recursive:true,force:true})
  }
}
