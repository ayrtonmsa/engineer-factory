// Native clients keep their own login. Git transport, GitHub CLI configuration
// and the SSH agent are unavailable through the executor's environment.
export function executorEnvironment(environment,home,{codex=false}={}){
  const allow=['PATH','TMPDIR','LANG','LC_ALL']
  if(!codex)allow.push('XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS','DISPLAY')
  return {
    ...Object.fromEntries(allow.filter(key=>environment[key]).map(key=>[key,environment[key]])),
    HOME:home,...(codex && {CODEX_HOME:home}),
    GIT_ALLOW_PROTOCOL:'',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
    GIT_TERMINAL_PROMPT:'0',GIT_ASKPASS:'/bin/false',GIT_SSH_COMMAND:'/bin/false',
    GH_CONFIG_DIR:'/dev/null',GH_PROMPT_DISABLED:'1',
  }
}
