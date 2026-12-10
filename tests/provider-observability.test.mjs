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
