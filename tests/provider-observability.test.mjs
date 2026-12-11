import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeUsage, compactHookEvidence } from '../src/model.mjs'
import { usageBreakdown } from '../src/usage.mjs'

const makeSut = () => ({ normalizeUsage, compactHookEvidence, usageBreakdown })

test('Claude usage counts cache reads and writes as input', () => {
  const { normalizeUsage } = makeSut()
  assert.deepEqual(normalizeUsage({ input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 90, output_tokens: 50 }),
    { input_tokens: 1000, cached_input_tokens: 900, cache_write_input_tokens: 90, output_tokens: 50, reasoning_output_tokens: 0 })
})

test('Gemini and OpenAI-compatible usage use the Codex shape', () => {
  const { normalizeUsage } = makeSut()
  assert.deepEqual(normalizeUsage({ promptTokenCount: 300, cachedContentTokenCount: 200, candidatesTokenCount: 40, thoughtsTokenCount: 7 }),
    { input_tokens: 300, cached_input_tokens: 200, cache_write_input_tokens: 0, output_tokens: 40, reasoning_output_tokens: 7 })
  assert.equal(normalizeUsage({ total_tokens: 4 }), null)
  assert.equal(normalizeUsage(undefined), null)
})

test('agy usage includes separate cache reads and honors canonical fields', () => {
  const { normalizeUsage } = makeSut()
  const usage = { input_tokens: 300, output_tokens: 40, thinking_tokens: 7, cache_read_tokens: 200 }
  const canonical = { input_tokens: 500, cached_input_tokens: 200, cache_write_input_tokens: 0, output_tokens: 40, reasoning_output_tokens: 7 }
  assert.deepEqual(normalizeUsage(usage, 'gemini'), canonical)
  assert.deepEqual(normalizeUsage({ ...usage, ...canonical }, 'gemini'), canonical)
  assert.deepEqual(normalizeUsage({ ...usage, cached_input_tokens: 0, reasoning_output_tokens: 0 }, 'gemini'),
    { ...canonical, input_tokens: 300, cached_input_tokens: 0, reasoning_output_tokens: 0 })
})

test('usage breakdown retains cache reads from an observed agy receipt', () => {
  const { normalizeUsage, usageBreakdown } = makeSut()
  const receipt = { input_tokens: 2061, output_tokens: 562, thinking_tokens: 476, cache_read_tokens: 7358, total_tokens: 2623 }
  const usage = normalizeUsage(receipt, 'gemini')
  assert.deepEqual(usage, { input_tokens: 9419, cached_input_tokens: 7358, cache_write_input_tokens: 0, output_tokens: 562, reasoning_output_tokens: 476 })
  assert.deepEqual(usageBreakdown(usage), { input: 9419, cached: 7358, uncached: 2061, output: 562, total: 9981 })
})

test('OpenAI-compatible usage keeps cache reads within the reported prompt tokens', () => {
  const { normalizeUsage, usageBreakdown } = makeSut()
  const receipt = { prompt_tokens: 42, completion_tokens: 18, cache_read_tokens: 12, total_tokens: 60 }
  const usage = normalizeUsage(receipt, 'openai-compatible')
  assert.deepEqual(usageBreakdown(usage), { input: 42, cached: 12, uncached: 30, output: 18, total: 60 })
})

test('silent tool hooks are summarized while guidance and failures stay visible', () => {
  const { compactHookEvidence } = makeSut()
  const events = [{ event: 'SessionStart', status: 'completed', advisory: 'context' },
    ...Array.from({ length: 120 }, () => ({ event: 'PreToolUse', status: 'completed' })),
    { event: 'PreToolUse', status: 'failed' }, { event: 'PostToolUse', status: 'completed', advisory: 'API impact' },
    { event: 'PostToolUse', status: 'completed' }]
  assert.deepEqual(compactHookEvidence(events), [events[0], { event: 'PreToolUse', status: 'failed' },
    { event: 'PostToolUse', status: 'completed', advisory: 'API impact' },
    { event: 'PreToolUse', status: 'completed', count: 120 }, { event: 'PostToolUse', status: 'completed', count: 1 }])
})
