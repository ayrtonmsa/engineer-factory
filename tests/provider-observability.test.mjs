import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeUsage, compactHookEvidence } from '../src/model.mjs'

const makeSut = () => ({ normalizeUsage, compactHookEvidence })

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

test('agy usage preserves input and output totals and maps cache and thinking tokens', () => {
  const { normalizeUsage } = makeSut()
  const usage = { input_tokens: 300, output_tokens: 40, thinking_tokens: 7, cache_read_tokens: 200 }
  const canonical = { input_tokens: 300, cached_input_tokens: 200, cache_write_input_tokens: 0, output_tokens: 40, reasoning_output_tokens: 7 }
  assert.deepEqual(normalizeUsage(usage), canonical)
  assert.deepEqual(normalizeUsage({ ...usage, cached_input_tokens: 0, reasoning_output_tokens: 0 }),
    { ...canonical, cached_input_tokens: 0, reasoning_output_tokens: 0 })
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
