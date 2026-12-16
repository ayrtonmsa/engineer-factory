import test from 'node:test'
import assert from 'node:assert/strict'
import { loginPresentation } from '../src/login-presentation.mjs'

test('device authorization exposes clean copyable values without terminal controls',()=>{
  const result=loginPresentation('\u001b[32mOpen https://github.com/login/device\u001b[0m\r\nCode: \u001b[1mABCD-1234\u001b[0m')
  assert.equal(result.authorizationUrl,'https://github.com/login/device')
  assert.equal(result.deviceCode,'ABCD-1234')
  assert.ok(!result.output.includes('\u001b'))
  assert.equal(loginPresentation('Waiting…').deviceCode,null)
})
