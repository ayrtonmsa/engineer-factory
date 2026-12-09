import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, realpathSync, statSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { assert, git, safePath, textFile } from './files.mjs'
import { dependencyMounts } from './git-hooks.mjs'
import { lintPreflight } from './lint-preflight.mjs'
import { changedReviewPaths } from './stage-contract.mjs'
import { proposalPaths } from './documentation.mjs'

const exec = promisify(execFile)

// Only tools and project inputs are mounted. Project configuration can execute JS.
async function eslintReport(cwd, installation, paths, signal, preview = []) {
  const node = realpathSync(process.execPath)
  const modules = join(installation.dependencyRoot,'node_modules')
  const mounts = [...new Set(['/usr','/bin','/lib','/lib64',dirname(node),cwd,modules].filter(existsSync))]
  // Legacy ESLint walks above linked worktrees. Preserve ancestor config resolution.
  for (let dir=dirname(cwd);dir!==dirname(dir);dir=dirname(dir)) {
    const configs=['.eslintrc','.eslintrc.yaml','.eslintrc.yml','.eslintrc.json','.eslintrc.js','.eslintrc.cjs','package.json']
      .map(name=>join(dir,name)).filter(existsSync)
    if (configs.length) mounts.push(...configs,...[join(dir,'node_modules')].filter(existsSync))
  }
  const args = ['--die-with-parent','--unshare-all','--new-session','--clearenv','--dev','/dev','--proc','/proc','--tmpfs','/tmp',
    ...mounts.flatMap(path => path === cwd && cwd !== installation.dependencyRoot ? ['--overlay-src',cwd,'--tmp-overlay',cwd] : ['--ro-bind',path,path]),
    ...dependencyMounts(cwd,installation.dependencyRoot),'--remount-ro',cwd,'--setenv','PATH',dirname(node)+':/usr/bin:/bin','--setenv','HOME','/tmp',
    '--setenv','NODE_PATH',modules,'--chdir',cwd,installation.bin,'--format','json','--',...paths]
  const directory = preview.length ? mkdtempSync(join(tmpdir(),'loop-lint-')) : null
  try {
    const overlays = []
    for (const [index, change] of preview.entries()) {
      const copy = join(directory, String(index))
      writeFileSync(copy, change.content, {mode:0o600})
      overlays.push('--ro-bind',copy,safePath(cwd,change.path))
    }
    args.splice(args.indexOf('--remount-ro'),0,...overlays)
    let output
    try {
      output = (await exec('bwrap',args,{signal,timeout:120000,maxBuffer:32*1024*1024})).stdout
    } catch (error) {
      if (error.code !== 1 || !error.stdout || signal?.aborted) throw error
      output = error.stdout
    }
    return JSON.parse(output)
  } finally {
    if (directory) rmSync(directory,{recursive:true,force:true})
  }
}

function changedLines(task,path) {
  const tracked = git(task.cwd,['--literal-pathspecs','ls-files','--',path])
  if (!tracked) return [[1,Infinity]]
  const diff = git(task.cwd,['--literal-pathspecs','diff','--no-ext-diff','--unified=0',task.reviewProvenance?.mergeBase || task.baseSha,'--',path])
  return Array.from(diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm),
    ([,line,count]) => [Number(line),Number(count ?? 1)])
}

export async function assessActivityLint(task,signal,run = eslintReport) {
  const paths = changedReviewPaths(task).filter(path => /\.[cm]?[jt]sx?$/.test(path) && statSync(safePath(task.cwd,path),{throwIfNoEntry:false})?.isFile())
  const evidence = {baseline:task.baseline,paths,errors:0,warnings:0,onChangedLines:0,diagnostics:[]}
  if (!paths.length) return {evidence:{...evidence,status:'no_matching_files'},changes:[]}
  const installation = lintPreflight(task.cwd,task.project.repository)
  if (installation.status !== 'matched') return {evidence:{...evidence,status:installation.status},changes:[]}
  const allowed = task.plan?.approval ? proposalPaths({...task,stage:'simplify'}) : []
  let report
  try { report = await run(task.cwd,installation,paths,signal) }
  catch (error) {
    if (signal?.aborted) throw error
    const reason = /couldn't determine the plugin/i.test(error.stderr || '') ? 'conflicting_plugin_installations' :
      error.code === 'ENOENT' ? 'sandbox_unavailable' : 'eslint_or_sandbox_failed'
    return {evidence:{...evidence,status:'tool_failed',reason},changes:[]}
  }
  const candidates = new Map()
  evidence.installation = {eslint:installation.eslintVersion, packages:installation.packages}
  const seen = new Set()
  for (const file of report) {
    const path = relative(task.cwd,file.filePath)
    assert(paths.includes(path) && !seen.has(path),'Unexpected ESLint report path.')
    seen.add(path)
    const source = textFile(safePath(task.cwd,path))
    const spans = changedLines(task,path)
    const starts = [0]
    for (let i=source.indexOf('\n');i>=0;i=source.indexOf('\n',i+1)) starts.push(i+1)
    const ranges = spans.filter(([,count]) => count > 0).map(([line,count]) => [starts[line-1],starts[line+count-1] ?? source.length])
    evidence.errors += file.errorCount
    evidence.warnings += file.warningCount
    for (const message of file.messages) {
      const changed = Boolean(message.line && spans.some(([line,count])=>message.line >= line && message.line < line+count))
      if (changed) evidence.onChangedLines++
      evidence.diagnostics.push({path,line:message.line,column:message.column,rule:message.ruleId,severity:message.severity,
        changed,fixable:Boolean(message.fix),message:safeLintMessage(message.message)})
    }
    if (!allowed.includes(path) || !source.length || Buffer.byteLength(source)>1024*1024) continue
    const candidate = {path,content:source,ranges}
    if (applyReportedFixes(candidate,file.messages)) candidates.set(path,candidate)
  }
  assert(seen.size === paths.length,'ESLint omitted changed files.')
  evidence.diagnostics.sort((a,b)=>Number(b.changed)-Number(a.changed))
  const status = evidence.errors?'errors':evidence.warnings?'warnings':'passed'
  if (!candidates.size) return {evidence:{...evidence,status},changes:[]}
  // Re-lint the proposed bytes under the same filenames and configuration.
  const selected = [...candidates.values()].slice(0,50)
  const selectedPaths = selected.map(item=>item.path)
  if (candidates.size > selected.length) evidence.unproposedFiles = [...candidates.keys()].slice(50)
  for (let pass=0;pass<5;pass++) {
    const changes = selected.map(({path,content})=>({path,content}))
    try {
      assert(changes.every(change=>Buffer.byteLength(change.content)<=1024*1024), 'Lint preview exceeds the proposal limit.')
      const verified = await run(task.cwd,installation,selectedPaths,signal,changes)
      const byPath = new Map(verified.map(file=>[relative(task.cwd,file.filePath),file]))
      assert(byPath.size===selected.length && selectedPaths.every(path=>byPath.has(path)), 'Incomplete lint preview.')
      const updated = selected.map(candidate=>applyReportedFixes(candidate,byPath.get(candidate.path).messages))
      if (!updated.some(Boolean)) {
        const introduced = verified.some(file=>{
          const original = report.find(item=>item.filePath===file.filePath)
          return hasNewDiagnostics(original.messages,file.messages)
        })
        evidence.preview = {status:introduced?'new_diagnostics':'verified',errors:verified.reduce((n,f)=>n+f.errorCount,0),warnings:verified.reduce((n,f)=>n+f.warningCount,0)}
        return {evidence:{...evidence,status},changes:introduced?[]:changes}
      }
    } catch (error) {
      if (signal?.aborted) throw error
      evidence.preview = {status:'unavailable'}
      return {evidence:{...evidence,status},changes:[]}
    }
  }
  return {evidence:{...evidence,status,preview:{status:'unstable'}},changes:[]}
}

// Allow remaining original diagnostics, including duplicates and shifted line numbers.
function hasNewDiagnostics(original, current) {
  const counts = new Map()
  const key = message=>JSON.stringify([message.ruleId,message.severity,message.message])
  for (const message of original) counts.set(key(message),(counts.get(key(message)) || 0)+1)
  for (const message of current) {
    const id = key(message)
    if (!counts.get(id)) return true
    counts.set(id,counts.get(id)-1)
  }
  return false
}

function safeLintMessage(message = '') {
  const missingRule = /^Definition for rule '([@a-z\d_/-]{1,150})' was not found\.?$/i.exec(message)
  if (missingRule) return "Definition for rule '"+missingRule[1]+"' was not found."
  return String(message).replace(/[\u0000-\u001f\u007f]/g,' ')
    .replace(/(?:https?:\/\/|Bearer\s+|(?:token|password|secret|api[_-]?key)\s*[=:]\s*)\S+/gi,'[redacted]')
    .replace(/(?:sk-|gh[pousr]_|github_pat_|AKIA)[A-Za-z0-9_-]+/g,'[redacted]')
    .replace(/(["'`])[^"'`]*?\1/g, '[quoted text]').slice(0,500)
}

function applyReportedFixes(candidate,messages) {
  let boundary = candidate.content.length+1
  let changed = false
  const fixes = messages.filter(item=>item.fix).map(item=>item.fix).sort((a,b)=>b.range[0]-a.range[0])
  for (const {range:[start,end],text} of fixes) {
    if (!Number.isInteger(start)||!Number.isInteger(end)||end<start||start>=boundary||end>boundary||typeof text!=='string') continue
    const owner = candidate.ranges.find(([lo,hi])=>start>=lo && end<=hi && (start<hi || start===candidate.content.length))
    if (!owner || candidate.content.slice(start,end)===text) continue
    const shift = text.length-(end-start)
    candidate.content = candidate.content.slice(0,start)+text+candidate.content.slice(end)
    owner[1]+=shift
    for (const range of candidate.ranges) if (range!==owner && range[0]>=end) { range[0]+=shift; range[1]+=shift }
    boundary=start; changed=true
  }
  return changed
}
