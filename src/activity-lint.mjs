import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, statSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { assert, digest, git, now, safePath, textFile } from './files.mjs'
import { lintPreflight, representativeLintFiles, validationSandbox } from './lint-preflight.mjs'
import { changedReviewPaths } from './stage-contract.mjs'
import { proposalPaths } from './documentation.mjs'

const exec = promisify(execFile)
const lintProbeLimit = 10

export function activityLintExecutionOptions(paths) {
  return {args:['--format','json','--',...paths],timeoutMs:120_000}
}

function legacyLintAncestorPaths(cwd) {
  const paths = []
  for (let dir = dirname(cwd); dir !== dirname(dir); dir = dirname(dir)) {
    const configs = ['.eslintrc','.eslintrc.yaml','.eslintrc.yml','.eslintrc.json','.eslintrc.js','.eslintrc.cjs','package.json']
      .map(name=>join(dir,name)).filter(existsSync)
    if (!configs.length) continue
    paths.push(...configs)
    const modules = join(dir,'node_modules')
    if (existsSync(modules)) paths.push(modules)
  }
  return paths
}

// Only tools and project inputs are mounted. Project configuration can execute JS.
async function eslintReport(cwd, installation, paths, signal, preview = [], printConfig = false) {
  const additionalReadOnlyPaths = installation.legacy && !printConfig
    ? [...legacyLintAncestorPaths(cwd),installation.binary?.absoluteLinkRoot].filter(Boolean)
    : []
  const directory = preview.length ? mkdtempSync(join(tmpdir(),'loop-lint-')) : null
  try {
    const overlays = []
    for (const [index, change] of preview.entries()) {
      const copy = join(directory, String(index))
      writeFileSync(copy, change.content, {mode:0o600})
      overlays.push('--ro-bind',copy,safePath(cwd,change.path))
    }
    const {args,timeoutMs} = printConfig
      ? {args:['--print-config',paths[0]],timeoutMs:10_000}
      : activityLintExecutionOptions(paths)
    const sandboxArgs = [...validationSandbox(cwd,installation.modules,{additionalReadOnlyPaths,overlays}),installation.bin,...args]
    let output
    try {
      output = (await exec('bwrap',sandboxArgs,{signal,timeout:timeoutMs,maxBuffer:32*1024*1024})).stdout
    } catch (error) {
      if (printConfig || error.code !== 1 || !error.stdout || signal?.aborted) throw error
      output = error.stdout
    }
    if (printConfig && (!output.trim() || output.trim() === 'undefined')) return null
    return JSON.parse(output)
  } finally {
    if (directory) rmSync(directory,{recursive:true,force:true})
  }
}

export async function probeWorkspaceLint(task, installation, signal) {
  if (installation.status === 'not_declared') return {status:'not_declared',reason:'eslint_not_declared'}
  if (installation.status !== 'matched') {
    const reason = installation.reason || 'unverified_packages'
    return {status:reason === 'unverified_packages' ? 'config_resolution_failed' : 'missing_binary',reason}
  }
  const {cwd} = task
  const preferredPaths = [...(task.plan?.paths || []),...changedReviewPaths(task)]
  let firstIgnored
  let attempts = 0
  for (const path of representativeLintFiles(cwd,preferredPaths)) {
    if (attempts++ === lintProbeLimit) return {status:'inconclusive',reason:'probe_limit_reached',path:firstIgnored}
    try {
      const config = await eslintReport(cwd,installation,[path],signal,[],true)
      if (config && typeof config === 'object' && !Array.isArray(config) && Object.keys(config).length) {
        return {status:'ready',reason:'eslint_config_resolved',path,configDigest:digest(config)}
      }
      firstIgnored ??= path
    } catch (error) {
      if (signal?.aborted) throw error
      const stderr = String(error.stderr || '')
      const reason = error.code === 'ENOENT' || /^bwrap:/m.test(stderr) ? 'sandbox_unavailable'
        : /plugin|parser|cannot find module|cannot find package/i.test(stderr) ? 'plugin_resolution_failed' : 'eslint_config_failed'
      return {status:'config_resolution_failed',reason,path}
    }
  }
  return firstIgnored ? {status:'config_resolution_failed',reason:'ignored_file',path:firstIgnored}
    : {status:'config_resolution_failed',reason:'no_representative_file'}
}

function changedLines(task,path) {
  const tracked = git(task.cwd,['--literal-pathspecs','ls-files','--',path])
  if (!tracked) return [[1,Infinity]]
  const diff = git(task.cwd,['--literal-pathspecs','diff','--no-ext-diff','--unified=0',task.reviewProvenance?.mergeBase || task.baseSha,'--',path])
  return Array.from(diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm),
    ([,line,count]) => [Number(line),Number(count ?? 1)])
}

export function activityLintPaths(task) {
  return changedReviewPaths(task).filter(path => /\.[cm]?[jt]sx?$/.test(path) && statSync(safePath(task.cwd,path),{throwIfNoEntry:false})?.isFile())
}

export async function assessActivityLint(task,signal,run = eslintReport,prepared = null,{prepareFixes = true} = {}) {
  const paths = activityLintPaths(task)
  const evidence = {baseline:task.baseline,ranAt:now(),paths,errors:0,warnings:0,onChangedLines:0,diagnostics:[]}
  if (!paths.length) return {evidence:{...evidence,status:'no_matching_files'},changes:[]}
  const check = prepared?.report?.checks.eslint
  if (check && !['ready','inconclusive'].includes(check.status)) {
    const status = check.reason === 'invalid_dependency_inputs' ? 'tool_failed' : check.status
    return {evidence:{...evidence,status,failureKind:'not_started',reason:check.reason},changes:[]}
  }
  const legacy = !task.workspaceValidation
  let installation
  try {
    installation = prepared?.context.installation || {...lintPreflight(task.cwd,task.project.repository,{legacy}),legacy}
  } catch (error) {
    if (signal?.aborted) throw error
    return {evidence:{...evidence,status:'tool_failed',failureKind:'not_started',reason:'invalid_dependency_inputs'},changes:[]}
  }
  if (installation.status !== 'matched') return {evidence:{...evidence,status:installation.status,
    failureKind:'not_started',reason:installation.reason},changes:[]}
  const allowed = prepareFixes && task.plan?.approval ? proposalPaths({...task,stage:'simplify'}) : []
  let report
  try { report = await run(task.cwd,installation,paths,signal) }
  catch (error) {
    if (signal?.aborted) throw error
    const stderr = String(error.stderr || '')
    const unavailable = error.code === 'ENOENT' || /^bwrap:/m.test(stderr)
    const interrupted = error.killed || error.signal
    const configuration = error.code === 2 && /couldn't determine the plugin|cannot find (?:module|package)|configuration/i.test(stderr)
    const reason = unavailable ? 'sandbox_unavailable' : interrupted ? 'process_interrupted' :
      /couldn't determine the plugin/i.test(stderr) ? 'conflicting_plugin_installations' : 'eslint_or_sandbox_failed'
    const failureKind = unavailable || configuration ? 'not_started' : interrupted ? 'environment' : 'unknown'
    return {evidence:{...evidence,status:'tool_failed',failureKind,reason},changes:[]}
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
    const candidate = {path,content:source,ranges,original:source}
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
          const candidate=candidates.get(relative(task.cwd,file.filePath))
          return hasNewDiagnostics(original.messages,file.messages,candidate.original,candidate.content)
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
export function hasNewDiagnostics(original, current, before, after) {
  const counts = new Map()
  // Reformatting shifts line numbers. Match diagnostics against the actual line
  // rather than accepting a new error elsewhere with identical wording.
  const key = (message,lines)=>JSON.stringify([message.ruleId,message.severity,message.message,
    lines[message.line-1]?.trim() ?? null])
  const previous=before.split('\n'), next=after.split('\n')
  for (const message of original) {
    const id=key(message,previous)
    counts.set(id,(counts.get(id) || 0)+1)
  }
  for (const message of current) {
    const id = key(message,next)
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
