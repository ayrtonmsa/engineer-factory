import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'

// Keep malformed final answers distinct from CLI transport, login and hook failures.
// Fixed, content-free reasons. The error exposes the raw answer as a non-enumerable property.
const invalidReasons = {
  empty: 'The answer was empty.',
  truncated: 'The answer ended before the JSON value was complete.',
  ambiguous: 'The answer contained duplicate object keys, extra text or multiple JSON values.',
  syntax: 'The answer contained invalid JSON syntax.',
}
export class InvalidReviewJson extends Error {
  constructor(raw, reason = 'syntax') {
    const key = Object.hasOwn(invalidReasons, reason) ? reason : 'syntax'
    super('The final answer must contain exactly one valid JSON value. ' + invalidReasons[key] + ' Return only the JSON result matching the requested schema.')
    this.code = 'INVALID_OUTPUT'
    this.reason = key
    Object.defineProperty(this, 'raw', { value: raw, enumerable: false })
  }
}
const validators = new WeakMap()
export function isValidStructuredOutput(value, schema) {
  if (value === null || typeof value !== 'object') return false
  if (!schema) return !Array.isArray(value)
  let validate = validators.get(schema)
  if (!validate) {
    validate = new AjvJsonSchemaValidator().getValidator(schema)
    validators.set(schema, validate)
  }
  return validate(value).valid
}

// Older structured stage replies omit inactive fields and optional delivery metadata.
// Check a separate schema without changing the provider's schema or the returned data.
function compatibleStageOutput(value, schema) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      !schema?.properties?.planDetails?.anyOf || !schema.properties.deliveryDetails?.anyOf ||
      !schema.properties.proposals?.items || Object.hasOwn(value, 'splitAssessment') ||
      Object.hasOwn(value, 'externalArtifacts') || Object.hasOwn(value, 'uncertainties')) return false
  const legacy = structuredClone(schema)
  const optional = (object, keys) => {
    object.required = object.required.filter(key => !keys.includes(key))
  }
  const fields = legacy.properties
  optional(legacy, ['splitAssessment', 'externalArtifacts', 'uncertainties', 'questions',
    ...Object.keys(fields).filter(key => fields[key].anyOf?.some(option => option.type === 'null'))])
  optional(fields.planDetails.anyOf[0], ['deletionPaths', 'reuseParentDocumentation'])
  optional(fields.deliveryDetails.anyOf[0], ['inspectedPaths', 'missingOutputPaths'])
  const proposal = fields.proposals.items
  optional(proposal, ['cause', 'evidence'])
  const operations = proposal.properties.changes.items?.anyOf
  // Legacy whole-file proposals still require an explicitly allowed path and host approval.
  if (operations?.length === 1 && operations[0].properties.edits &&
      operations[0].properties.path.enum?.length && Array.isArray(value.proposals) && value.proposals.every(item =>
        item && !Object.hasOwn(item, 'cause') && !Object.hasOwn(item, 'evidence'))) {
    operations.push({ type: 'object', additionalProperties: false, required: ['path', 'content'],
      properties: { path: operations[0].properties.path, content: { type: 'string', minLength: 1 } } })
  }
  return isValidStructuredOutput(value, legacy)
}

// A rejected assessment can supply evidence for the host's existing coverage repair.
// Keep it out of diagnostics and never return it as a successful provider answer.
export class IncompleteReviewCoverage extends Error {
  constructor(result) {
    super('The review does not cover all required files.')
    this.code = 'INVALID_OUTPUT'
    Object.defineProperty(this, 'result', { value: result, enumerable: false })
  }
}

function rejectIncompleteCoverage(structured, candidate, schema) {
  const minimum = schema?.properties?.reviewAssessment?.properties?.coverage?.minItems
  if (!(minimum > 0)) return
  let diagnosticSchema
  for (const value of [structured, candidate]) {
    const coverage = value?.reviewAssessment?.coverage
    if (!Array.isArray(coverage) || coverage.length >= minimum) continue
    if (!diagnosticSchema) {
      diagnosticSchema = structuredClone(schema)
      delete diagnosticSchema.properties.reviewAssessment.properties.coverage.minItems
    }
    if (isValidStructuredOutput(value, diagnosticSchema) ||
        (value === structured && compatibleStageOutput(value, diagnosticSchema))) {
      throw new IncompleteReviewCoverage(value)
    }
  }
}

export function nativeReviewAnswer(structured, fallback, schema) {
  if (isValidStructuredOutput(structured, schema)) return structured
  let candidate, syntaxError
  try { candidate = typeof fallback === 'string' ? parseFinalAnswer(fallback) : fallback }
  catch (error) {
    if (!(error instanceof InvalidReviewJson)) throw error
    syntaxError = error
  }
  if (isValidStructuredOutput(candidate, schema)) return candidate
  if (compatibleStageOutput(structured, schema)) return structured
  rejectIncompleteCoverage(structured, candidate, schema)
  if (syntaxError) throw syntaxError
  throw Object.assign(new Error('The provider result does not match the requested JSON schema. Return all required fields with their declared types.'), { code: 'INVALID_OUTPUT' })
}
// JSON.parse keeps only the last occurrence of a key, so scan the original source.
export function scanJsonKeys(text, resultKey, stopAtResult = false) {
  const objects = []
  const rootObject = resultKey && text.trimStart().startsWith('{')
  let duplicateKeys = false
  let resultEnd = -1
  let resultValueStart = -1
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '{') objects.push(new Set())
    else if (text[index] === '}') objects.pop()
    else if (text[index] === '"') {
      const start = index++
      while (index < text.length && text[index] !== '"') index += text[index] === '\\' ? 2 : 1
      if (start === resultValueStart && JSON.parse(text.slice(start, index + 1)) === 'result') {
        resultEnd = index + 1
        if (duplicateKeys || stopAtResult) break
      }
      let next = index + 1
      while (next < text.length && /\s/.test(text[next])) next++
      if (text[next] !== ':') continue
      const key = JSON.parse(text.slice(start, index + 1))
      const keys = objects.at(-1)
      if (keys.has(key)) {
        duplicateKeys = true
        if (!resultKey || resultEnd !== -1) break
      }
      keys.add(key)
      if (resultEnd === -1 && rootObject && objects.length === 1 && key === resultKey) {
        resultValueStart = next + 1
        while (resultValueStart < text.length && /\s/.test(text[resultValueStart])) resultValueStart++
      }
    }
  }
  return { duplicateKeys, resultEvent: resultEnd !== -1, resultEnd }
}

export function hasJsonResultPrefix(text, resultKey) {
  try {
    const { resultEnd } = scanJsonKeys(text, resultKey, true)
    // Closing the prefix verifies that the complete discriminator is a root member.
    return resultEnd !== -1 && JSON.parse(text.slice(0, resultEnd) + '}')[resultKey] === 'result'
  } catch {
    return false
  }
}

// A single complete fenced block spanning the whole answer is the only accepted wrapper.
const fencedJson = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/
export function parseFinalAnswer(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new InvalidReviewJson(raw, 'empty')
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  const block = text.trim().match(fencedJson)
  const source = block && !block[1].includes('```') ? block[1] : text
  let value
  try { value = JSON.parse(source) }
  catch (error) {
    if (block) throw new InvalidReviewJson(raw, 'ambiguous')
    const detail = String(error?.message || '')
    throw new InvalidReviewJson(raw, /end of (?:JSON )?input|Unterminated/i.test(detail) ? 'truncated'
      : /non-whitespace|after JSON/i.test(detail) || text.includes('```') ? 'ambiguous' : 'syntax')
  }
  if (scanJsonKeys(source).duplicateKeys) throw new InvalidReviewJson(raw, 'ambiguous')
  return value
}
