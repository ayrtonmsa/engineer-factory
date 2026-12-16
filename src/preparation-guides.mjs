import { readFileSync } from 'node:fs'
import { assert, digest } from './files.mjs'

const root = new URL('../skills/prepare-project/', import.meta.url)
const topics = ['architecture', 'testing']

export function preparationGuides(frozen, selection = 'auto') {
  assert(['auto', 'general', 'both', ...topics].includes(selection), 'Seleção de roteiros de preparação inválida.')
  const selected = topics.filter(topic => {
    if (selection !== 'auto') return selection === 'both' || selection === topic
    const document = topic === 'architecture' ? /(^|\/)architecture\.md$/i : /(^|\/)(test-authoring|testing)\.md$/i
    return !frozen.files.some(file => document.test(file.path) && file.content.trim())
  })
  const files = ['SKILL.md', 'prompts/project-docs.md', 'prompts/project-skills.md', ...selected.map(topic => 'prompts/' + topic + '.md')].map(path => ({
    path, content: readFileSync(new URL(path, root), 'utf8'),
  }))
  return { selection, selected, files, digest: digest(files) }
}
