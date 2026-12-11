import { contextRecipe } from './agent-context.mjs'
import { calculatorRecipe } from './skill-calculator.mjs'
import { analysisSkills } from './feature-analysis.mjs'
import { mkdirSync, readFileSync, statSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { assert, id, digest, now } from './files.mjs'

const prohibited = new Set(['repo-commit','repo-worktree','repo-codex-setup','repo-cache-key-cleaner'])
const skillRoots = [
  { prefix: '.codex/skills/', source: 'codex' },
  { prefix: '.claude/skills/', source: 'claude' },
  { prefix: '.agents/skills/', source: 'agents' },
  { prefix: '.gemini/skills/', source: 'gemini' },
  { prefix: 'skills/', source: 'skills' },
]

function parseSkillFrontmatter(content = '') {
  const match = String(content).match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return {}
  const body = match[1]
  const pick = key => {
    const found = body.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))
    if (!found) return ''
    return found[1].trim().replace(/^['"]|['"]$/g, '')
  }
  return {
    name: pick('name'),
    label: pick('label'),
    description: pick('description'),
    access: pick('access'),
  }
}

export function skillDefinitions(frozen) {
  const descriptor = frozen.files.find(item => item.path === '.codex/skill-catalog.json')
  const definitions = descriptor ? JSON.parse(descriptor.content) : []
  assert(Array.isArray(definitions), 'Project skill catalog must be an array.')
  return definitions
}

function skillAccess(name, declaredAccess, hasFrozenLegacyCatalog) {
  const builtInReadOnly = ['repo-qna','repo-feature-brainstorm','repo-quality','repo-code-review','repo-qa','repo-delivery-understanding','repo-prompt-audit'].includes(name)
  if (builtInReadOnly) return 'read-only'
  if (hasFrozenLegacyCatalog && declaredAccess !== 'workspace-write') return 'read-only'
  return declaredAccess || (name.startsWith('repo-') ? 'workspace-write' : 'read-only')
}

export function skillCatalog(frozen) {
  const definitions = skillDefinitions(frozen)
  const hasFrozenLegacyCatalog = frozen.files.some(file => file.path === '.codex/engineer-loop/src/skill-catalog.mts')
  const byName = new Map()
  const candidates = []
  for (const file of frozen.files) {
    const rootIndex = skillRoots.findIndex(root => file.path.startsWith(root.prefix))
    if (rootIndex < 0) continue
    const root = skillRoots[rootIndex]
    const rest = file.path.slice(root.prefix.length)
    const match = rest.match(/^([a-z0-9][a-z0-9-]*)\/SKILL\.md$/)
    if (!match) continue
    candidates.push({ file, name: match[1], source: root.source, priority: rootIndex })
  }
  candidates.sort((a, b) => a.priority - b.priority || a.file.path.localeCompare(b.file.path))
  for (const candidate of candidates) {
    if (byName.has(candidate.name)) {
      byName.get(candidate.name).alternatePaths.push(candidate.file.path)
      continue
    }
    const { file, name, source } = candidate
    const custom = definitions.find(item => item.name === name) || {}
    const frontmatter = parseSkillFrontmatter(file.content)
    const fields = custom.fields || [{ name: 'scope', label: 'Escopo e parâmetros da skill', required: true }]
    assert(fields.every(item => /^[a-zA-Z][a-zA-Z0-9_]*$/.test(item.name) && typeof item.label === 'string' && typeof item.required === 'boolean'), 'Invalid skill field descriptor.')
    const frontmatterAccess = ['read-only', 'workspace-write'].includes(frontmatter.access) ? frontmatter.access : null
    const access = skillAccess(name, custom.access || frontmatterAccess, hasFrozenLegacyCatalog)
    const readOnly = access === 'read-only'
    const recipe = calculatorRecipe(frozen, name)
    const context = name === 'repo-agent-context' && contextRecipe(frozen)
    const description = frontmatter.description || file.content.match(/^description:\s*(.+)$/m)?.[1]?.trim().replace(/^['"]|['"]$/g, '') || ''
    byName.set(name, {
      ...(context && { contextBuilder: { digest: context.digest } }),
      ...(recipe && { calculator: { digest: recipe.digest, sourceFields: recipe.spec.fields } }),
      access,
      category: custom.category || (readOnly ? 'analysis' : 'implementation'),
      pipeline: custom.pipeline || null,
      worktree: custom.worktree || 'required',
      name,
      path: file.path,
      source,
      alternatePaths: [],
      label: custom.label || frontmatter.label || name,
      description,
      fields,
      analysisProfile: Object.keys(analysisSkills).find(key => analysisSkills[key] === name) || null,
      executable: !context && custom.executable !== false && !readOnly && !['repo-pr-write'].includes(name) && !prohibited.has(name) && !Object.values(analysisSkills).includes(name),
      digest: file.digest,
    })
  }
  return [...byName.values()]
}
export function attachImages(store, paths) {
  assert(Array.isArray(paths) && paths.length <= 5, 'Attach at most five local images.')
  const prepared = paths.map(source => {
    let content
    if (typeof source === 'string') {
      assert(statSync(source).isFile() && statSync(source).size <= 10 * 1024 * 1024, 'Image must be a regular file up to 10 MB.')
      content = readFileSync(source)
    } else {
      assert(source && typeof source.name === 'string' && source.name.length <= 255 && typeof source.base64 === 'string' && source.base64.length <= 13981016, 'Invalid uploaded image.')
      content = Buffer.from(source.base64, 'base64')
      assert(content.toString('base64') === source.base64, 'Invalid image encoding.')
      assert(content.length > 0 && content.length <= 10 * 1024 * 1024, 'Image must be up to 10 MB.')
    }
    const png = content.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    const jpeg = content[0] === 255 && content[1] === 216 && content[2] === 255
    const webp = content.subarray(0,4).toString() === 'RIFF' && content.subarray(8,12).toString() === 'WEBP'
    assert(png || jpeg || webp, 'Only PNG, JPEG and WebP images are supported.')
    return { content, png, jpeg, name: typeof source === 'string' ? null : source.name }
  })
  const images = []
  try { for (const { content, png, jpeg, name } of prepared) {
    const key = id(), path = join(store.root,'images',key + (png ? '.png' : jpeg ? '.jpg' : '.webp'))
    mkdirSync(join(store.root,'images'), { recursive: true, mode: 0o700 }); writeFileSync(path, content, { flag: 'wx', mode: 0o600 })
    images.push({ id: key, path, name, digest: digest(content), at: now() })
  } return images } catch (error) { for (const image of images) unlinkSync(image.path); throw error }
}
export function imagePaths(task) {
  return (task.images || []).map(item => { assert(digest(readFileSync(item.path)) === item.digest, 'Task image changed. Create a new task.'); return item.path })
}

export function validateSkillInput(entry,input){
  assert(input&&typeof input==='object','Provide project skill inputs.')
  assert(Object.keys(input).every(key=>entry.fields.some(field=>field.name===key)),'Unknown project skill input.')
  for(const field of entry.fields){
    const value=input[field.name],type=field.type||'textarea'
    if(value===undefined||value===null||value===''){assert(!field.required,'Required project skill inputs are missing: '+field.name);continue}
    assert(type==='boolean'?typeof value==='boolean':type==='number'?Number.isFinite(value):type==='string-list'?Array.isArray(value)&&value.every(item=>typeof item==='string'&&item.trim()):typeof value==='string'&&value.trim(),'Invalid project skill input: '+field.name)
    if(type==='select')assert(field.options?.some(option=>option.value===value),'Invalid project skill option: '+field.name)
  }
}
