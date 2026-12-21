// Invoked by the native executor for an approved, frozen project package.
import { readFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const directory = process.argv[2]
const {cwd,common,bundle,state,snapshotReview} = JSON.parse(readFileSync(join(directory,'context.json'),'utf8'))
const native = JSON.parse(readFileSync(0,'utf8'))
const gemini = process.argv[3] === 'gemini'
if (gemini && native.hookEventName === 'PreInvocation' && native.invocationNum !== 0) {
  if (!Number.isInteger(native.invocationNum)) throw new Error('Missing invocation number.')
  process.stdout.write('{}')
  process.exit(0)
}
const input = gemini ? {
  hook_event_name:native.hookEventName === 'PreInvocation' ? 'UserPromptSubmit' : native.hookEventName,
  session_id:native.conversationId, source:'startup', prompt:native.lastUserInput,
  tool_name:native.toolCall?.name, tool_input:native.toolCall?.args, stop_hook_active:native.continuationActive,
} : native
const event = input.hook_event_name
const subscription=Boolean(process.argv[3])
const record = (status, advisory) => appendFileSync(join(directory,'events.jsonl'),JSON.stringify({event,status,...(subscription && {index:Number(process.argv[5])}),...(advisory ? {advisory} : {})})+'\n',{mode:0o600})
try {
  if(subscription && event!==process.argv[4])throw Error('Unexpected native event.')
  const args = ['--unshare-all','--die-with-parent','--new-session','--clearenv','--setenv','PATH','/usr/bin',
    '--setenv','GIT_OPTIONAL_LOCKS','0','--ro-bind','/usr','/usr','--ro-bind-try','/lib','/lib','--ro-bind-try','/lib64','/lib64',
    '--dev','/dev','--proc','/proc','--bind',state,'/tmp','--ro-bind',cwd,cwd,'--ro-bind',common,common,
    '--ro-bind',bundle,'/package','--ro-bind',process.execPath,'/node','--chdir',cwd,'--','/node',snapshotReview && event==='SnapshotReview' ? '/package/.codex/hooks/snapshot-review.mjs' : '/package/.codex/hooks/dispatcher.mjs']
  const result = spawnSync('bwrap',args,{input:JSON.stringify({...input,cwd}),encoding:'utf8',timeout:55000,maxBuffer:64000})
  if (result.status !== 0) throw new Error('Hook process failed.')
  const output = result.stdout.trim() ? JSON.parse(result.stdout) : {}
  if (/Hook do repositório se recuperou de um erro interno|Repository hook recovered from an internal error/.test(output.systemMessage||'')) throw new Error('Dispatcher reported an error.')
  const advisory = typeof output.systemMessage === 'string' ? output.systemMessage.slice(0,1600)
    .replace(/(?:https?:\/\/|Bearer\s+|(?:token|password|secret|api[_-]?key)\s*[=:]\s*)\S+/gi,'[redacted]')
    .replace(/(?:sk-|gh[pousr]_|github_pat_|AKIA)[A-Za-z0-9_-]+/g,'[redacted]') : undefined
  if (typeof output.systemMessage === 'string' && ['SessionStart','UserPromptSubmit','PreToolUse','PostToolUse'].includes(event) && !output.hookSpecificOutput) {
    output.hookSpecificOutput = {hookEventName:event,additionalContext:output.systemMessage}
  }
  let response=output
  if (gemini) {
    const context=output.hookSpecificOutput?.additionalContext || output.systemMessage
    const blocked=output.continue===false || output.decision==='block'
    const reason=output.reason || output.stopReason || 'Project hook blocked this operation.'
    if (event==='PreToolUse') {
      const permission=output.hookSpecificOutput?.permissionDecision
      if(permission && !['allow','ask','deny'].includes(permission))throw Error('Unsupported tool permission.')
      response={decision:blocked || permission==='deny'?'deny':permission==='ask'?'ask':'allow',reason}
      if (output.hookSpecificOutput?.updatedInput) throw Error('Unsupported tool rewrite.')
    } else if (event==='Stop') {
      response={decision:output.decision==='block'?'continue':'stop',reason}
    } else {
      if (blocked && event!=='UserPromptSubmit') throw Error('Project hook blocked this operation.')
      response={...(context && {injectSteps:[{systemMessage:{systemMessage:context}}]}),
        ...(blocked && {terminationBehavior:'terminate'})}
      if (event==='PostToolUse' && Object.keys(response).length) throw Error('Unsupported post-tool hook output.')
    }
    // Even if the CLI ignores a blocked hook, its result cannot advance the stage.
    if (output.continue===false || blocked && event!=='Stop') {
      record('failed')
      process.stdout.write(JSON.stringify(response))
      process.exit(0)
    }
  }
  const rejected=output.continue===false || event==='UserPromptSubmit' && output.decision==='block'
  record(subscription && rejected ? 'failed' : 'completed',advisory)
  if (result.stdout || gemini) process.stdout.write(JSON.stringify(response))
} catch {
  record('failed')
  process.stderr.write('Project hook failed. Inspect the activity evidence.\n')
  process.exitCode = 1
}
