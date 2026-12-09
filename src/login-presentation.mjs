import { stripVTControlCharacters } from 'node:util'

export function loginPresentation(raw) {
  const output = stripVTControlCharacters(raw).replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  const authorizationUrl = output.match(/https:\/\/[^\s<>"']+/)?.[0] || null
  const deviceCode = output.match(/\b[A-Z0-9]{4,5}-[A-Z0-9]{4,5}\b/)?.[0] || null
  return { output, authorizationUrl, deviceCode }
}
