import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest } from './files.mjs'

export function runtimeIdentity() {
  const root = dirname(fileURLToPath(import.meta.url))
  const files = readdirSync(root).filter(name => name.endsWith('.mjs')).sort().map(name => [name, digest(readFileSync(join(root, name)))])
  files.push(['factory/pilot.mjs', digest(readFileSync(join(root, '..', 'factory', 'pilot.mjs')))])
  for (const skill of ['prepare-project']) files.push([skill, digest(readFileSync(join(root, '..', 'skills', skill, 'SKILL.md')))])
  const manifest = JSON.parse(readFileSync(join(root, '..', 'package.json'), 'utf8'))
  return { version: manifest.version, digest: digest([files, manifest.dependencies, manifest.optionalDependencies]) }
}
