import { existsSync, readdirSync } from 'node:fs'
import { skillPath as resolveSkillPath } from './skill-paths.mjs'
import { posix } from 'node:path'
import { assert, git, safePath } from './files.mjs'

const conventional = /^(?:(?:\.github|docs)\/)?pull_request_template(?:\/[\w.-]+)?\.md$/i

function declaredTemplates(content) {
  const paths = new Set(), configured = new Set()
  for (const line of content.split('\n')) {
    const explicit = line.match(/^\s*PR template:\s*`([\w./-]+\.md)`\s*$/i)
    if (explicit) configured.add(explicit[1])
    for (const match of line.matchAll(/(?:`|\]\()((?:\.github\/|docs\/)?pull_request_template(?:\/[\w.-]+)?\.md)(?:`|\))/gi)) paths.add(match[1])
  }
  const selected = configured.size ? configured : paths
  return [...selected]
}

function allowedTemplatePath(path) {
  return path.split('/').every((part,index)=>part && (!part.startsWith('.') || index===0 && part==='.github') &&
    !['node_modules','credentials','preservation'].includes(part))
}

export function prTemplatePaths(project, revision, files) {
  const binding = project.skills?.['draft-pr'] || 'repo-pr-write'
  const skillPath = resolveSkillPath(files, binding)
  const skill = files.find(file => file.path === skillPath)
  if (!skill) return []
  const declared = declaredTemplates(skill.content)
  if (declared.length) return declared.filter(allowedTemplatePath)
  const list = dir => {
    if (revision) return git(project.instructionsRoot,['ls-tree','-z',revision+(dir?':'+dir:'')]).split('\0').filter(Boolean).map(row=>({name:row.slice(row.indexOf('\t')+1),directory:row.startsWith('040000 tree ')}))
    const location = dir ? safePath(project.instructionsRoot,dir) : project.instructionsRoot
    return existsSync(location) ? readdirSync(location,{withFileTypes:true}).map(entry=>({name:entry.name,directory:entry.isDirectory()})) : []
  }
  const found = []
  const walk = dir => {
    for (const {name,directory} of list(dir)) {
      const path = posix.join(dir,name)
      if (!directory && conventional.test(path)) found.push(path)
      else if (directory && ((!dir && ['.github','docs'].includes(name)) || /^(?:(?:\.github|docs)\/)?pull_request_template$/i.test(path))) walk(path)
    }
  }
  walk('')
  return found.sort()
}

export function selectedPrTemplate(frozen, skill) {
  const declared = declaredTemplates(skill?.content || '')
  const paths = declared.length ? declared : frozen.prTemplates || []
  assert(paths.every(allowedTemplatePath),'Caminho de modelo de PR inválido na skill selecionada.')
  assert(paths.length <= 1,'Há vários modelos de PR. Selecione um caminho na skill com PR template: `caminho.md` e crie uma atividade com a fonte atualizada.')
  if (!paths.length) return null
  const file = frozen.files.find(file=>file.path===paths[0] && file.content.trim())
  assert(file,'Modelo de PR ausente ou vazio na fonte fixada: '+paths[0]+'. Confira a fonte e crie uma atividade com as instruções atualizadas.')
  return file
}
