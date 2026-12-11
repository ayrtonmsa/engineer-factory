import { posix } from 'node:path'
import { skillPath as resolveSkillPath } from './skill-paths.mjs'
import { defaultStageSkills, instructionPathKey } from './projects.mjs'
import { skillDefinitions } from './inputs.mjs'
import { profiles } from './profiles.mjs'

export function preparationInventory(project, frozen) {
  const files = new Map(frozen.files.map(file => [file.path, file.content.trim()]))
  const status = path => files.get(path) ? 'present' : files.has(path) ? 'empty' : 'missing'
  const bindings = { ...defaultStageSkills, ...project.skills }
  const skills = Object.entries(bindings).map(([stage, name]) => {
    const path = resolveSkillPath(files, name)
    return { stage, path, status: status(path) }
  })
  const worktree = project.worktree?.skillPath || '.codex/skills/repo-worktree/SKILL.md'
  skills.push({ stage: 'worktree', path: worktree, status: status(worktree) })
  const knownPaths = new Set(skills.map(skill => skill.path))
  const catalogPaths = new Set([...files.keys()].filter(path => /^(?:\.(?:codex|claude|agents|gemini)\/skills|skills)\/[a-z0-9][a-z0-9-]*\/SKILL\.md$/.test(path)))
  let catalogError = null
  try {
    for (const definition of skillDefinitions(frozen)) {
      if (!/^repo-[a-z0-9-]+$/.test(definition?.name)) throw new Error('Invalid skill name')
      catalogPaths.add(`.codex/skills/${definition.name}/SKILL.md`)
    }
  } catch {
    catalogError = 'Confira o formato do catálogo de skills na fonte selecionada.'
  }
  for (const path of catalogPaths) {
    if (!knownPaths.has(path)) skills.push({ stage: 'catalog', path, status: status(path) })
  }
  // List bundled executables from the frozen source. Discovery does not authorize execution.
  const skillScripts = [...files.keys()].filter(path =>
    /^\.codex\/skills\/[^/]+\/(?:scripts\/.+\.(?:[cm]?js|sh|py)|calculate\.cjs)$/.test(path))
  const references = []
  for (const [source, content] of files) {
    if (!source.endsWith('.md')) continue
    const paths = new Set()
    const prose = content.replace(/^```[^\n]*\n[\s\S]*?^```.*$/gm, '')
    for (const match of prose.matchAll(/\]\((?:<([^>]+\.md)>|([^\s()]+\.md))(?:#[^\s)]*)?\)/gi)) {
      const target = match[1] || match[2]
      if (!/^(?:[a-z]+:|\/)/i.test(target)) paths.add(posix.join(posix.dirname(source), target))
    }
    for (const match of prose.matchAll(/`((?:\.codex|docs)\/[\w./-]+\.md)`/g)) paths.add(posix.normalize(match[1]))
    for (const match of prose.matchAll(/^@([\w./-]+\.md)\s*$/gm)) paths.add(posix.join(posix.dirname(source), match[1]))
    for (const path of paths) if (status(path) !== 'present') references.push({ source, path, status: status(path) })
  }
  const documents = new Set([project.entryInstruction || 'AGENTS.md', ...(project.requiredInstructionPaths || []),
    ...(project.instructionPaths || []).filter(path => path.endsWith('.md'))])
  const flows = profiles.filter(profile => profile.id !== 'onboarding').map(({ id, stages, target }) => ({
    id, stages: target === 'workspace' ? [...stages, 'simplify', 'understanding'] : stages,
  }))
  const missingByStage = new Map(skills.filter(skill => skill.status !== 'present').map(skill => [skill.stage,skill.path]))
  const gaps = flows.flatMap(flow => flow.stages.filter(stage => missingByStage.has(stage)).map(stage => ({
    flow:flow.id,stage,path:missingByStage.get(stage),
  })))
  return { skills, skillScripts, flows, gaps, catalogError, improvementBinding: project.skills?.propose || null,
    documents: [...documents].map(path => ({ path, status: status(instructionPathKey(project, path)) })), references }
}
