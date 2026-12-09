import {posix} from 'node:path'
export function reviewRules(project,files){
  const byPath=new Map(files.map(f=>[f.path,f]))
  const queue=[project.entryInstruction||'AGENTS.md',...(project.requiredInstructionPaths||[]).filter(p=>p.endsWith('.md'))]
  if(byPath.has('.codex/rules.md'))queue.push('.codex/rules.md')
  for(const stage of ['quality','review']){
    const skill=project.skills?.[stage]||('repo-'+(stage==='review'?'code-review':'quality'))
    const path=skill.includes('/')?skill:'.codex/skills/'+skill+'/SKILL.md'
    if(project.skills?.[stage]||byPath.has(path))queue.push(path)
  }
  const seen=new Set(),rules=[],missing=[]
  for(let index=0;index<queue.length;index++){
    const path=queue[index]
    if(seen.has(path))continue
    seen.add(path)
    const file=byPath.get(path)
    if(!file){missing.push(path);continue}
    rules.push({path,content:file.content})
    const text=file.content.replace(/^```[^\n]*\n[\s\S]*?^```.*$/gm,'')
    for(const match of text.matchAll(/\]\((?:<([^>]+\.md)>|([^\s()]+\.md))(?:#[^\s)]*)?\)/gi)){
      const name=match[1]||match[2]
      if(!/^(?:[a-z]+:|\/)/i.test(name))queue.push(posix.normalize(posix.join(posix.dirname(path),name)))
    }
    for(const match of text.matchAll(/^@([\w./-]+\.md)\s*$/gm))queue.push(posix.join(posix.dirname(path),match[1]))
  }
  return {rules,missing}
}
