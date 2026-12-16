// Projects may keep skills under any supported agent directory. When several roots define the
// same name, `.codex/skills` wins so existing projects keep their current resolution.
export const skillRootPrefixes = ['.codex/skills/', '.claude/skills/', '.agents/skills/', '.gemini/skills/', 'skills/']

const pathSet = files => files instanceof Set ? files : files instanceof Map ? new Set(files.keys()) :
  new Set((files || []).map(file => typeof file === 'string' ? file : file.path))

// Explicit paths pass through. A bare name resolves to the first root that defines it, or to the
// conventional `.codex/skills` location so callers keep reporting that path as missing.
export function skillPath(files, name) {
  if (!name) return null
  if (name.includes('/')) return name
  const paths = pathSet(files)
  for (const prefix of skillRootPrefixes) {
    const candidate = prefix + name + '/SKILL.md'
    if (paths.has(candidate)) return candidate
  }
  return '.codex/skills/' + name + '/SKILL.md'
}

export function isSkillPathFor(path, name) {
  return path === name || skillRootPrefixes.some(prefix => path === prefix + name + '/SKILL.md')
}
