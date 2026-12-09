// Provider identifiers take precedence over a single unambiguous URL key.
export function importedCard(source) {
  if (source.kind === 'pull' || source.kind === 'comment') return null
  let value = source.result?.structuredContent
  if (!value && source.result?.content) {
    try { value = JSON.parse(source.result.content.filter(item => item.type === 'text').map(item => item.text).join('\n')) } catch {}
  }
  for (let depth = 0; depth < 3 && value && !value.key && !value.identifier && !value.fields; depth++) {
    if (!value.data && !value.issue) break
    value = value.issue || value.data
  }
  const identifier = source.key || value?.identifier || value?.key
  let pathKeys = []
  try { pathKeys = [...new Set(new URL(source.url).pathname.match(/\b[A-Z][A-Z0-9]*-\d+\b/g) || [])] } catch {}
  const key = identifier || (pathKeys.length === 1 ? pathKeys[0] : null)
  if (typeof key !== 'string' || !/^[A-Z][A-Z0-9]*-\d+$/.test(key)) return null
  const title = source.title || value?.title || value?.fields?.summary || value?.summary || key
  return { key, title: String(title), url: source.url }
}
