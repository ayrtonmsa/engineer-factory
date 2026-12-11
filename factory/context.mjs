import {posix} from 'node:path'
import {skillPath} from '../src/skill-paths.mjs'
import { instructionPathKey } from '../src/projects.mjs'
export function reviewRules(project,files){
  const byPath=new Map(files.map(f=>[f.path,f]))
  const queue = [project.entryInstruction || 'AGENTS.md', ...(project.requiredInstructionPaths || []).filter(path => path.endsWith('.md'))]
    .map(path => instructionPathKey(project, path))
  for (const selectedPath of project.instructionPaths || []) {
    const key = instructionPathKey(project, selectedPath)
    const path = project.instructionsRef ? key.replace(/\/$/, '') : key
    if (/\.md$/i.test(path) && byPath.has(path)) queue.push(path)
  }
  for (const [stage, defaultSkill] of [['quality', 'repo-quality'], ['review', 'repo-code-review']]) {
    const configuredSkill = project.skills?.[stage]
    const path = skillPath(byPath, configuredSkill || defaultSkill)
    if (configuredSkill || byPath.has(path)) queue.push(path)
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
