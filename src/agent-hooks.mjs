import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { providerRuntimes } from './provider-runtimes.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, digest, git, safePath } from './files.mjs'

export const hookPaths = ['.codex/hooks.json', '.codex/hooks']
const dispatcher = '.codex/hooks/dispatcher.mjs'
const legacyCommand = "/bin/sh -c 'hook_path=\"$(git rev-parse --show-toplevel)/.codex/hooks/dispatcher.mjs\"; if [ -f \"$hook_path\" ]; then exec /usr/bin/env node \"$hook_path\"; fi'"
export const projectHookEvents = ['SessionStart','UserPromptSubmit','PreToolUse','PostToolUse','PreCompact','PostCompact','Stop']

export function hookPackage(files) {
  const manifest = files.find(file => file.path === hookPaths[0])
  if (!manifest) return null
  const hooks = JSON.parse(manifest.content).hooks
  assert(hooks && Object.keys(hooks).length && Object.hasOwn(hooks,'SessionStart'), 'Project hook package requires SessionStart.')
  for (const [event, groups] of Object.entries(hooks)) {
    assert(projectHookEvents.includes(event) && Array.isArray(groups) && groups.length, 'Unsupported project hook event.')
    for (const group of groups) {
      if (group.matcher && group.matcher !== '*') new RegExp(group.matcher)
      assert(typeof (group.matcher ?? '') === 'string' && group.hooks?.length === 1, 'Unsupported hook group.')
      const handler = group.hooks[0]
      assert(handler.type === 'command' && [legacyCommand,'node .codex/hooks/dispatcher.mjs'].includes(handler.command) &&
        !handler.async && Number.isInteger(handler.timeout) && handler.timeout > 0 && handler.timeout <= 60, 'Unsupported dispatcher command or timeout.')
    }
  }
  const scripts = files.filter(file => file.path.startsWith('.codex/hooks/') && file.path.endsWith('.mjs') && !file.path.startsWith('.codex/hooks/tests/'))
  assert(scripts.some(file => file.path === dispatcher), 'Missing project hook dispatcher.')
  return { hooks, scripts, digest:digest([manifest.content,...scripts.map(file => [file.path,file.content])]) }
}

const quote = value => "'" + value.replaceAll("'","'\\''") + "'"
const bridge = fileURLToPath(new URL('./hook-dispatch.mjs',import.meta.url))

async function inspectNativeHooks(env, cwd, resolveCli) {
  const binary = resolveCli()
  const child = spawn(process.execPath,[binary,'app-server'],{env,cwd,stdio:['pipe','pipe','ignore']})
  let launchError
  child.once('error',error=>{ launchError = error })
  const lines = createInterface({input:child.stdout})
  const timer = setTimeout(()=>child.kill('SIGKILL'),10000)
  try {
    child.stdin.on('error',()=>{})
    child.stdin.write(JSON.stringify({id:1,method:'initialize',params:{clientInfo:{name:'engineer-factory',version:'1'},capabilities:{experimentalApi:true}}})+'\n')
    for await (const line of lines) {
      const reply = JSON.parse(line)
      if (reply.id === 1) child.stdin.write(JSON.stringify({id:2,method:'hooks/list',params:{cwds:[cwd]}})+'\n')
      if (reply.id === 2) {
        const entry = reply.result?.data?.[0]
        assert(entry && !entry.errors.length, 'Codex could not load the project hook manifest.')
        return entry.hooks
      }
    }
    throw launchError || new Error('Codex hook inspection did not complete.')
  } finally {clearTimeout(timer); lines.close(); child.kill('SIGKILL')}
}

function materializeHooks(directory, pkg, cwd, snapshotReview = false) {
  const bundle = join(directory,'bundle'), state = join(directory,'state')
  for (const path of [bundle,state]) mkdirSync(path,{mode:0o700})
  for (const file of pkg.scripts) {
    const path = safePath(bundle,file.path)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,file.content,{flag:'wx',mode:0o600})
  }
  writeFileSync(join(bundle,'.codex/hooks.json'),JSON.stringify({hooks:pkg.hooks}))
  const common = git(cwd,['rev-parse','--path-format=absolute','--git-common-dir'])
  writeFileSync(join(directory,'context.json'),JSON.stringify({cwd,common,bundle,state,snapshotReview}))
}

export function projectChangeHook(pkg,cwd,root,proposal) {
  const groups = pkg.hooks.PostToolUse || []
  if (!groups.some(group=>!group.matcher || group.matcher === '*' || new RegExp(group.matcher).test('apply_patch'))) return null
  const directory = mkdtempSync(join(root,'hook-change-'))
  try {
    materializeHooks(directory,pkg,cwd)
    const input = {hook_event_name:'PostToolUse',tool_name:'apply_patch',session_id:proposal.taskId,
      tool_input:{paths:proposal.changes.map(change=>change.path)},source:'engineer_loop_proposal'}
    execFileSync(process.execPath,[bridge,directory],{input:JSON.stringify(input),timeout:60000,stdio:['pipe','pipe','pipe'],maxBuffer:64000})
    const evidence = JSON.parse(readFileSync(join(directory,'events.jsonl'),'utf8'))
    return {...evidence,source:'proposal_applied',proposalId:proposal.id,digest:pkg.digest}
  } catch {
    return {event:'PostToolUse',source:'proposal_applied',proposalId:proposal.id,digest:pkg.digest,status:'failed'}
  } finally {rmSync(directory,{recursive:true,force:true})}
}

export async function prepareAgentHooks(pkg, cwd, neutral, originalEnv, resolveCli = providerRuntimes.codexCli) {
  const directory = mkdtempSync(join(dirname(neutral),'hook-run-'))
  const home = join(directory,'home')
  const cleanup = () => rmSync(directory,{recursive:true,force:true})
  try {
    mkdirSync(home,{mode:0o700})
    materializeHooks(directory,pkg,cwd)
    const env = {...originalEnv,CODEX_HOME:home}
    const auth = join(originalEnv.CODEX_HOME,'auth.json')
    if (existsSync(auth)) symlinkSync(auth,join(home,'auth.json'))
    const command = [process.execPath,bridge,directory].map(quote).join(' ')
    const hooks = Object.fromEntries(Object.entries(pkg.hooks).map(([name,groups])=>[name,groups.map(group=>({
      matcher:group.matcher||'',hooks:[{type:'command',command,timeout:group.hooks[0].timeout}]
    }))]))
    const path = join(home,'hooks.json')
    writeFileSync(path,JSON.stringify({hooks}))
    const native = await inspectNativeHooks(env,neutral,resolveCli)
    assert(native.length === Object.values(hooks).flat().length && native.every(h=>h.sourcePath===path && h.command===command && h.enabled), 'Unexpected native hook configuration.')
    writeFileSync(join(home,'config.toml'),native.map(h=>'[hooks.state.'+JSON.stringify(h.key)+']\ntrusted_hash = '+JSON.stringify(h.currentHash)).join('\n'))
    return {env,cleanup,evidence() {
      const path = join(directory,'events.jsonl')
      return existsSync(path) ? readFileSync(path,'utf8').trim().split('\n').map(line=>JSON.parse(line)) : []
    }}
  } catch(error) {cleanup();throw error}
}

// Each CLI gets a fresh workspace. Only the frozen dispatcher is materialized.
export function subscriptionHooks(provider, pkg, cwd, snapshotStage = false) {
  const gemini = provider === 'gemini'
  const snapshot = gemini && snapshotStage && pkg.scripts.some(file => file.path === '.codex/hooks/snapshot-review.mjs')
  const compact = event => ['PreCompact','PostCompact'].includes(event)
  // agy lacks compaction events and matchers on lifecycle events. These hooks never apply to a
  // single fresh read-only invocation, so they are recorded as unsupported instead of failing the stage.
  const unsupported = []
  const supportedGroup = (event,group) => !gemini || ['PreToolUse','PostToolUse','SessionStart'].includes(event) ||
    !group.matcher || group.matcher === '*'
  if (gemini) {
    for (const [event,groups] of Object.entries(pkg.hooks)) {
      if (compact(event)) { if (!snapshot) unsupported.push({event,reason:'event'}); continue }
      groups.forEach((group,index) => { if (!supportedGroup(event,group)) unsupported.push({event,index,reason:'matcher'}) })
    }
  }
  const directory = mkdtempSync(join(tmpdir(),'factory-subscription-hooks-'))
  const workspace = join(directory,'workspace')
  const cleanup = () => rmSync(directory,{recursive:true,force:true})
  try {
    const home=join(directory,'home')
    mkdirSync(home,{mode:0o700})
    if (!gemini) {
      mkdirSync(join(home,'.claude'),{mode:0o700})
      symlinkSync(join(homedir(),'.claude','.credentials.json'),join(home,'.claude','.credentials.json'))
    }
    mkdirSync(workspace,{mode:0o700})
    materializeHooks(directory,pkg,cwd,snapshot)
    let snapshotAdvisory
    if (snapshot) {
      const paths = [...new Set([...git(cwd,['diff','--name-only','-z','HEAD','--']).split('\0'),
        ...git(cwd,['ls-files','--others','--exclude-standard','-z']).split('\0')].filter(Boolean))]
      const raw = execFileSync(process.execPath,[bridge,directory],{input:JSON.stringify({hook_event_name:'SnapshotReview',paths}),
        encoding:'utf8',timeout:60000,stdio:['pipe','pipe','pipe'],maxBuffer:64000})
      const output = JSON.parse(raw || '{}')
      assert(output.continue !== false && output.decision !== 'block','Project snapshot hook blocked the review.')
      snapshotAdvisory = output.systemMessage || output.hookSpecificOutput?.additionalContext || ''
    }
    const command = [process.execPath,bridge,directory,provider].map(quote).join(' ')
    const hooks = {}
    for (const [event,groups] of Object.entries(pkg.hooks)) {
      const toolEvent = ['PreToolUse','PostToolUse'].includes(event)
      const name = gemini && event === 'UserPromptSubmit' ? 'PreInvocation' : event
      if ((snapshot || gemini) && compact(event)) continue
      hooks[name] = groups.flatMap((group,index) => {
        if (!supportedGroup(event,group)) return []
        // This CLI invocation always starts a fresh conversation.
        if (gemini && event === 'SessionStart' && group.matcher && group.matcher !== '*' && !new RegExp(group.matcher).test('startup')) return []
        const handler = {type:'command',command:command+' '+quote(event)+' '+index,timeout:group.hooks[0].timeout}
        if (gemini && !toolEvent) return handler
        return {matcher:group.matcher === '*' ? '.*' : group.matcher || '',hooks:[handler]}
      })
    }
    if (gemini) {
      mkdirSync(join(workspace,'.agents'))
      writeFileSync(join(workspace,'.agents/hooks.json'),JSON.stringify({'factory-project':hooks}),{mode:0o600})
    }
    function evidence() {
      const path = join(directory,'events.jsonl')
      return existsSync(path) ? readFileSync(path,'utf8').trim().split('\n').map(line=>JSON.parse(line)) : []
    }
    return {home,workspace,hooks,cleanup,evidence,snapshotAdvisory,unsupported,verify() {
      const events=evidence()
      // agy does not reliably dispatch Stop after a print-mode answer; its absence is not evidence of a failed hook.
      const required=['SessionStart','UserPromptSubmit',...(gemini?[]:['Stop'])].flatMap(event=>(pkg.hooks[event]||[]).flatMap((group,index)=>
        supportedGroup(event,group) && (!group.matcher || group.matcher==='*' || new RegExp(group.matcher).test(event==='SessionStart'?'startup':'')) ? [{event,index}] : []))
      verifyHookEvidence(required, events)
    }}
  } catch(error) {cleanup();throw error}
}

export class NativeHookEvidenceError extends Error {}

export function verifyHookEvidence(expected, observed) {
  const missing = expected.filter(want => !observed.some(row => row.event === want.event &&
    (want.index === undefined || want.index === row.index)))
  if (observed.length && !missing.length && observed.every(row => row.status === 'completed')) return
  const label = row => row.event + (row.index === undefined ? '' : '#' + row.index)
  throw new NativeHookEvidenceError('Native project hook verification failed. Missing: ' + (missing.map(label).join(', ') || 'none') +
    '. Observed: ' + (observed.map(row => label(row) + '=' + row.status).join(', ') || 'none'))
}
