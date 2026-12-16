import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { application } from '../src/application.mjs'
import { Model } from '../src/model.mjs'
import { activityModelSettings } from '../src/model-policy.mjs'
import { previewFocusedTests, runFocusedTests } from '../src/focused-tests.mjs'

async function makeSut(t, { ollamaHandler = null, modelStub = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ef-focused-tests-'))
  const data = join(root, 'data')
  const repo = join(root, 'repo')
  mkdirSync(join(repo, 'src'), { recursive: true })
  mkdirSync(join(repo, 'tests'), { recursive: true })
  mkdirSync(join(repo, '.codex/skills/repo-simplify'), { recursive: true })
  mkdirSync(join(repo, '.codex/skills/repo-delivery-understanding'), { recursive: true })
  writeFileSync(join(repo, 'AGENTS.md'), '# Sample repo\n')
  writeFileSync(join(repo, '.codex/skills/repo-simplify/SKILL.md'), 'Simplify safely\n')
  writeFileSync(join(repo, '.codex/skills/repo-delivery-understanding/SKILL.md'), 'Explain delivery\n')
  writeFileSync(join(repo, 'src', 'calc.mjs'), 'export const add = (a, b) => a + b\n')
  writeFileSync(join(repo, 'tests', 'calc.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1 + 1, 2)\n")
  execFileSync('git', ['init', '-b', 'develop'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Fixture'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'fixture@example.com'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' })

  const prevEnv = {
    url: process.env.ENGINEER_FACTORY_OPENAI_BASE_URL,
    model: process.env.ENGINEER_FACTORY_OPENAI_MODEL,
    key: process.env.ENGINEER_FACTORY_OPENAI_API_KEY,
    custom: process.env.FIXTURE_OLLAMA_TOKEN,
  }
  delete process.env.ENGINEER_FACTORY_OPENAI_BASE_URL
  delete process.env.ENGINEER_FACTORY_OPENAI_MODEL
  delete process.env.ENGINEER_FACTORY_OPENAI_API_KEY

  let server = null
  let baseUrl = null
  if (ollamaHandler) {
    server = http.createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null
      await ollamaHandler(req, res, body)
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${server.address().port}/v1`
  }

  let app = null
  t.after(() => {
    app?.close()
    if (server) { server.close(); server.closeAllConnections() }
    rmSync(root, { recursive: true, force: true })
    for (const [k, v] of [
      ['ENGINEER_FACTORY_OPENAI_BASE_URL', prevEnv.url],
      ['ENGINEER_FACTORY_OPENAI_MODEL', prevEnv.model],
      ['ENGINEER_FACTORY_OPENAI_API_KEY', prevEnv.key],
      ['FIXTURE_OLLAMA_TOKEN', prevEnv.custom],
    ]) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  app = application({
    root: data,
    origin: 'http://127.0.0.1:4328',
    ...(modelStub ? { model: modelStub } : {}),
  })

  const project = await app.command('project.save', {
    name: 'sample-repo',
    repository: repo,
    instructionsRoot: repo,
    entryInstruction: 'AGENTS.md',
    instructionPaths: ['AGENTS.md', '.codex/skills'],
    baseBranch: 'develop',
  })

  return { app, root, data, repo, project, baseUrl }
}

test('focused results carry assertion, environment and uncertain failure causes', async t => {
  const {app,project} = await makeSut(t)
  const workspace = app.projects.workspace(project.id,'HEAD')
  const task = app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Record focused outcomes'})
  task.project.testRecipes = {integration:{command:'node',args:[]}}
  const preview = previewFocusedTests(task,'integration')
  const incidentalMessage = 'ECONNREFUSED was handled during setup, but the result was missing'
  const jestConnectionFailure = [
    '  ● service › connects', '', '    Error: connect ECONNREFUSED 127.0.0.1:4100',
  ]
  const jestRunWithNetworkFailure = lines => ({
    exitCode:1, stderr:['FAIL service.test.mjs',...jestConnectionFailure,'',...lines].join('\r\n'),
  })
  const jestDefinedFailure = [
    '  ● service › returns a result', '', '    \x1b[31mexpect(received).toBeDefined()\x1b[39m', '',
    '    Received: undefined', '      at checkResult (service.test.mjs:18:5)',
  ]
  const tapFailure = field => [
    'TAP version 13', 'not ok 1 - reads records', '  ---', `  ${field}`, '  ...', '1..1', '# fail 1',
  ].join('\n')
  const specHeader = [
    '✔ recovers during setup (1.2ms)', '✖ reads records (2.4ms)', 'ℹ tests 2', 'ℹ pass 1', 'ℹ fail 1', '',
    '\x1b[31m✖ failing tests:\x1b[39m', '',
  ]
  const specConnectionFailure = [
    'test at service.test.mjs:8:1', '✖ reads records (2.4ms)',
    '  Error: connect ECONNREFUSED 127.0.0.1:4100',
    '      at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1637:16) {',
    "    code: 'ECONNREFUSED',", "    syscall: 'connect'", '  }',
  ]
  const specAssertionFailure = [
    'test at service.test.mjs:16:1', '✖ checks the result (1.8ms)',
    '  AssertionError [ERR_ASSERTION]: result was missing', '      at TestContext.<anonymous> (service.test.mjs:18:5)',
  ]
  const specNetwork = [...specHeader,...specConnectionFailure].join('\r\n')
  const directAssertion = [
    'AssertionError [ERR_ASSERTION]: response status differs', '    at checkResponse (service.test.mjs:18:5)',
  ].join('\n')
  const directValues = ['Expected: 200','Received: 502','Tests: 1 failed'].join('\n')
  const consoleValues = [
    'FAIL recovery.test.mjs','  ● Console','    console.log',
    '      Expected: 200','      Received: 502','','      Tests: 1 failed',
  ].join('\n')
  const directFailures = [
    directAssertion,
    directValues,
    'Expected value: available\n      Received: undefined\nTests: 1 failed',
    '  Expected: 200\r\n\tReceived: 502\r\nTests: 1 failed',
    '  Expected: 200\n  Received: 502\n  Tests: 1 failed',
    '  Expected: 200\n  Received: 502\n\nTests: 1 failed',
    '\tExpected value: available\r\n      Received: undefined\r\n \t\r\n\r\n\t  Tests: 1 failed',
    '  AssertionError [ERR_ASSERTION]: response status differs\n\t\n    Tests: 1 failed',
    'Expected: 200\n\tReceived: 502',
    '  Expected: 200\r\n  Received: 502\r\nTests: 1 failed',
    '\x1b[31mExpected value:\x1b[39m available\r\nReceived: undefined',
    'AssertionFailedError: response status differs',
    'ERR_ASSERTION: response status differs',
  ]
  const tapAssertion = tapFailure("code: 'ERR_ASSERTION'")
  const multilineTapAssertion = tapFailure([
    'error: |-', '    ok status expected', '    not ok was returned', "  code: 'ERR_ASSERTION'",
  ].join('\n'))
  const jestAssertion = ['FAIL service.test.mjs',...jestDefinedFailure].join('\n')
  for (const [raw,kind,reason] of [
    [{exitCode:1,stdout:tapFailure(`error: '${incidentalMessage}'`)},
      'unknown','cause_not_recorded'],
    [{exitCode:1,stdout:tapFailure("code: 'ECONNREFUSED'")},'environment','test_environment_unavailable'],
    [{exitCode:1,stdout:tapFailure("error: 'connect ECONNREFUSED 127.0.0.1:4100'")},
      'environment','test_environment_unavailable'],
    [{exitCode:1,stdout:tapFailure("code: 'connect ECONNREFUSED 127.0.0.1:4100'")},'unknown','cause_not_recorded'],
    [{exitCode:1,stdout:tapFailure("code: 'ECONNREFUSED was handled'")},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:jestAssertion},'code','test_assertion_failed'],
    [jestRunWithNetworkFailure(jestDefinedFailure),'code','test_assertion_failed'],
    [jestRunWithNetworkFailure([
      '  ● service › compares results', '', '    - Expected  - 1', '    + Received  + 1',
    ]),'code','test_assertion_failed'],
    [jestRunWithNetworkFailure([
      '  ● service › calls the client', '', '    Expected number of calls: >= 1', '    Received number of calls: 0',
    ]),'code','test_assertion_failed'],
    [jestRunWithNetworkFailure([
      '  ● service › throws on timeout', '', '    Received function did not throw',
    ]),'code','test_assertion_failed'],
    [{exitCode:1,stderr:['FAIL service.test.mjs',...jestDefinedFailure,'',...jestConnectionFailure].join('\n')},
      'code','test_assertion_failed'],
    [{exitCode:1,stderr:[
      'FAIL service.test.mjs', '  ● Console', '    console.log', '      expect(received).toBeDefined()',
      '      Received: undefined', ...jestConnectionFailure, '    > 18 | expect(result).toBeDefined()',
    ].join('\n')},'environment','test_environment_unavailable'],
    [{exitCode:1,stderr:[
      'PASS recovery.test.mjs', '    expect(received).toBeDefined()', 'FAIL service.test.mjs',
      '  ● expect(received).toBeDefined()', '    Error: result was missing',
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stdout:specNetwork},'environment','test_environment_unavailable'],
    ...[
      consoleValues,
      '  ● Console\r\n    AssertionError: logged during recovery\r\n\t \r\n    Tests: 1 failed',
      '    console.error\n      Expected: 200\n      Received: 502\n      Tests: 1 failed',
    ].flatMap(output => [
      [{exitCode:1,stdout:[output,specNetwork].join('\n')},'environment','test_environment_unavailable'],
      [{exitCode:1,stdout:[specNetwork,output].join('\r\n')},'environment','test_environment_unavailable'],
    ]),
    [{exitCode:1,stdout:[specNetwork,consoleValues,'  Expected: 200','  Received: 502','','  Tests: 1 failed'].join('\n')},
      'code','test_assertion_failed'],
    ...directFailures.flatMap(failure => [
      [{exitCode:1,stdout:[failure,specNetwork].join('\n')},'code','test_assertion_failed'],
      [{exitCode:1,stdout:[specNetwork,failure].join('\r\n')},'code','test_assertion_failed'],
    ]),
    [{exitCode:1,stdout:[directValues,tapFailure("code: 'ECONNREFUSED'"),specNetwork].join('\n')},
      'code','test_assertion_failed'],
    [{exitCode:1,stderr:[specNetwork,'FAIL service.test.mjs',...jestConnectionFailure,directValues].join('\n')},
      'code','test_assertion_failed'],
    [{exitCode:1,stdout:[specNetwork,'Expected: 200','    at readRecords (service.mjs:12:3)','Received: 502'].join('\n')},
      'environment','test_environment_unavailable'],
    [{exitCode:1,stdout:['FAIL recovery.test.mjs','  ● Console','    console.log',
      '      Expected: 200','      Received: 502','  ● reads records','    Error: result was missing',specNetwork,
    ].join('\n')},'environment','test_environment_unavailable'],
    [{exitCode:1,stdout:[specNetwork,'    Expected: 200','    Received: 502'].join('\n')},
      'environment','test_environment_unavailable'],
    ...['    at readRecords (service.mjs:12:3)','    console.log','  ● reads records','  Tests: 1 passed'].map(line => [
      {exitCode:1,stdout:[specNetwork,'  Expected: 200','  Received: 502','',line,'  Tests: 1 failed'].join('\r\n')},
      'environment','test_environment_unavailable',
    ]),
    [{exitCode:1,stdout:[specNetwork,'  Expected: 200','  Received: 502'].join('\n'),stderr:'\n  Tests: 1 failed'},
      'environment','test_environment_unavailable'],
    [{exitCode:1,stderr:'Expected: 200',stdout:['Received: 502',specNetwork].join('\n')},
      'environment','test_environment_unavailable'],
    [{exitCode:1,stderr:[specNetwork,'AssertionError: response status differs'].join('\n')},
      'code','test_assertion_failed'],
    [{exitCode:1,stdout:[
      'Error: recovered from AssertionError [ERR_ASSERTION] during setup',
      '✔ handles AssertionError [ERR_ASSERTION] (1.2ms)', specNetwork,
      '    at AssertionError (service.mjs:12:3)', '  AssertionError [ERR_ASSERTION]: logged during recovery',
    ].join('\n')},'environment','test_environment_unavailable'],
    [{exitCode:1,stdout:[tapAssertion,specNetwork].join('\n')},'code','test_assertion_failed'],
    [{exitCode:1,stdout:[specNetwork,tapAssertion].join('\r\n')},'code','test_assertion_failed'],
    [{exitCode:1,stdout:[multilineTapAssertion,specNetwork].join('\n')},'code','test_assertion_failed'],
    [{exitCode:1,stdout:[specNetwork,multilineTapAssertion].join('\r\n')},'code','test_assertion_failed'],
    [{exitCode:1,stdout:tapFailure("error: |-\n    ok status expected\n  code: 'ECONNREFUSED'")},
      'environment','test_environment_unavailable'],
    [{exitCode:1,stdout:[
      'TAP version 13', 'not ok 1 - reads records', '  ---', "  code: 'ECONNREFUSED'",
      'ok 2 - recovers', '  ---', '  duration_ms: 1', '  ...', '1..2',
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:[jestAssertion,specNetwork].join('\n')},'code','test_assertion_failed'],
    [{exitCode:1,stderr:[specNetwork,jestAssertion].join('\n')},'code','test_assertion_failed'],
    [{exitCode:1,stdout:[
      'TAP version 13', '# AssertionError: handled during setup', 'ok 1 - recovers', '1..1',
      '✔ handles ERR_ASSERTION (1.2ms)', specNetwork, '    at AssertionError (service.mjs:12:3)',
    ].join('\n')},'environment','test_environment_unavailable'],
    [{exitCode:1,stdout:[
      'FAIL recovery.test.mjs', '  ● Console', '    console.log', '      expect(received).toBeDefined()',
      '  ● returns a result', '    Error: result was missing', specNetwork,
    ].join('\n')},'environment','test_environment_unavailable'],
    [{exitCode:1,stderr:[...specHeader,...specConnectionFailure,'',...specAssertionFailure].join('\n')},
      'code','test_assertion_failed'],
    [{exitCode:1,stdout:[...specHeader,...specAssertionFailure,'',...specConnectionFailure].join('\r\n')},
      'code','test_assertion_failed'],
    [{exitCode:1,stdout:[
      'Error: connect ECONNREFUSED 127.0.0.1:4100', ...specHeader,
      'test at service.test.mjs:8:1', '✖ handles ECONNREFUSED (2.4ms)', '  Error: result was missing',
      '    at readRecords (service.mjs:12:3)', '  Error: connect ECONNREFUSED 127.0.0.1:4100',
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stdout:[
      ...specHeader, 'test at service.test.mjs:8:1', '✖ reads records (2.4ms)',
      `  Error: ${incidentalMessage}`,
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stdout:[
      ...specHeader, 'test at service.test.mjs:8:1', '✔ recovers (1.2ms)',
      '  Error: connect ECONNREFUSED 127.0.0.1:4100',
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stdout:specConnectionFailure.join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:specHeader.join('\n'),stdout:specConnectionFailure.join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:'not ok 1 - reads records',stdout:"  ---\n  code: 'ECONNREFUSED'\n  ..."},
      'unknown','cause_not_recorded'],
    [{exitCode:0,stdout:'Error: connect ECONNREFUSED 127.0.0.1:4100\n✔ recovers (1.2ms)\nℹ fail 0'},
      undefined,undefined],
    [{exitCode:null,failureKind:'not_started',reason:'test_executable_unavailable',stdout:specNetwork,
      stderr:jestAssertion},'not_started','test_executable_unavailable'],
    [{exitCode:1,stderr:'AssertionError: expected a different value'},'code','test_assertion_failed'],
    [{exitCode:1,stderr:'ECONNREFUSED'},'environment','test_environment_unavailable'],
    [{exitCode:1,stderr:`Error: ${incidentalMessage}`},
      'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:'Error: connect ECONNREFUSED 127.0.0.1:4100'},'environment','test_environment_unavailable'],
    [{exitCode:1,stdout:[
      'TAP version 13', 'not ok 1 - reads service records', '  ---', "  error: 'connect ECONNREFUSED 127.0.0.1:4100'",
      "  code: 'ECONNREFUSED'", '  stack: |-', '    at openConnection (service.mjs:12:3)', '  ...', '1..1', '# fail 1',
    ].join('\n')},'environment','test_environment_unavailable'],
    [{exitCode:1,stdout:'Test Files  1 failed\n',stderr:[
      'FAIL service.test.mjs', '  Error: getaddrinfo EAI_AGAIN service.internal', '    at resolveHost (service.mjs:12:3)',
    ].join('\r\n')},'environment','test_environment_unavailable'],
    [{exitCode:1,stderr:'ECONNREFUSED',stdout:'AssertionError: expected a different value'},'code','test_assertion_failed'],
    [{exitCode:1,stderr:'  Error: connect ECONNREFUSED 127.0.0.1:4100\n    at openConnection (service.mjs:12:3)',
      stdout:'  Expected: 200\n  Received: 502\nTests: 1 failed'},'code','test_assertion_failed'],
    [{exitCode:1,stderr:'Fixture log mentioned ECONNREFUSED while another test exited'},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:'FAIL service.test.mjs\n  ECONNREFUSED'},'environment','test_environment_unavailable'],
    [{exitCode:1,stderr:'FAIL service.test.mjs\n  ECONNREFUSED was handled during fixture setup\n  Error: result was missing'},
      'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:[
      'FAIL service.test.mjs', '  ● returns a result',
      `    Error: ${incidentalMessage}`,
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:'FAIL service.test.mjs\n  ● connects\n    Error: ECONNREFUSED'},
      'environment','test_environment_unavailable'],
    [{exitCode:1,stdout:[
      'PASS recovery.test.mjs', '  Error: connect ECONNREFUSED 127.0.0.1:4100',
      'FAIL service.test.mjs', '  Error: result was missing',
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:[
      'FAIL service.test.mjs', '  Error: result was missing',
      '\x1b[32m PASS \x1b[39m recovery.test.mjs', '  Error: connect ECONNREFUSED 127.0.0.1:4100',
    ].join('\r\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:[
      'FAIL service.test.mjs', '  Error: result was missing',
      'Test Suites: 1 failed', 'Error: connect ECONNREFUSED 127.0.0.1:4100',
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:'FAIL service.test.mjs\n  Error: result was missing',
      stdout:'Error: connect ECONNREFUSED 127.0.0.1:4100'},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:[
      'FAIL service.test.mjs', '  ● Console', '', '    console.error',
      '      Error: connect ECONNREFUSED 127.0.0.1:4100', '        at recover (service.mjs:12:3)', '',
      '  ● service › returns data', '', '    Error: result was missing',
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:[
      'FAIL service.test.mjs', '    console.error', '      Error: connect ECONNREFUSED 127.0.0.1:4100',
      '  ● service › returns data', '', '    Error: result was missing',
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:[
      'FAIL service.test.mjs', '  ● Console', '', '    console.log',
      '      - Expected  - 1', '      + Received  + 1', '',
      '      Expected number of calls: >= 1', '      Received number of calls: 0', '',
      '      expect(received).toThrow(expected)', '',
      '      Expected substring: "timeout"', '', '      Received function did not throw', '',
      ...jestConnectionFailure,
    ].join('\n')},'environment','test_environment_unavailable'],
    [{exitCode:1,stderr:[
      'FAIL service.test.mjs', ...jestConnectionFailure, '',
      '  ● service › compares results', '', '    expect(received).toEqual(expected) // deep equality', '',
      '    \x1b[32m- Expected  - 1\x1b[39m', '    \x1b[31m+ Received  + 1\x1b[39m', '',
      '      Object {', '    -   "status": 200,', '    +   "status": 502,', '      }',
    ].join('\r\n')},'code','test_assertion_failed'],
    [{exitCode:1,stderr:[
      'FAIL service.test.mjs', ...jestConnectionFailure, '',
      '  ● service › calls the client', '', '    expect(received).toHaveBeenCalled()', '',
      '    Expected number of calls: >= 1', '    Received number of calls:    0',
    ].join('\r\n')},'code','test_assertion_failed'],
    [{exitCode:1,stdout:[
      'FAIL service.test.mjs', ...jestConnectionFailure, '',
      '  ● service › formats the response', '', '    expect(received).toMatch(expected)', '',
      '    \x1b[32mExpected pattern:\x1b[39m /success/', '    \x1b[31mReceived string:\x1b[39m "pending"',
    ].join('\n')},'code','test_assertion_failed'],
    [{exitCode:1,stderr:[
      'FAIL service.test.mjs', ...jestConnectionFailure, '',
      '  ● service › throws on timeout', '', '    expect(received).toThrow(expected)', '',
      '    Expected substring: "timeout"', '', '    Received function did not throw',
    ].join('\r\n')},'code','test_assertion_failed'],
    [{exitCode:1,stderr:'Runner output\nError: connect ECONNREFUSED 127.0.0.1:4100'},'unknown','cause_not_recorded'],
    [{exitCode:1,stdout:[
      'TAP version 13', '# Error: connect ECONNREFUSED 127.0.0.1:4100', 'ok 1 - recovers from connection refusal',
      'not ok 2 - reads service records', '  ---', "  error: 'result was missing'", '  ...', '1..2', '# fail 1',
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:'Error: connect ECONNREFUSED 127.0.0.1:4100',stdout:[
      'TAP version 13', 'ok 1 - recovers from connection refusal',
      'not ok 2 - reads service records', '  ---', "  error: 'result was missing'", '  ...', '1..2', '# fail 1',
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:1,stderr:'Error: connect ECONNREFUSED 127.0.0.1:4100',stdout:[
      'TAP version 13', 'ok 1 - recovers from connection refusal', 'not ok 2 - reads service records', '1..2', '# fail 1',
    ].join('\n')},'unknown','cause_not_recorded'],
    [{exitCode:null,failureKind:'environment',reason:'process_interrupted',stdout:'AssertionError'},'environment','process_interrupted'],
    [{exitCode:1,stderr:'Command returned a nonzero status'},'unknown','cause_not_recorded'],
    [{exitCode:null,failureKind:'not_started',reason:'test_executable_unavailable'},'not_started','test_executable_unavailable'],
  ]) {
    const result = await runFocusedTests(task,{mode:'integration',digest:preview.digest,confirmDependenciesReady:true,runTriage:false},
      {runner:async()=>({durationMs:1,...raw})})
    assert.equal(result.status,raw.exitCode === 0 ? 'passed' : 'failed')
    assert.equal(result.failureKind,kind)
    assert.equal(result.reason,reason)
  }
})

test('factory.openai-compatible persists validated endpoint metadata without exposing secret values', async t => {
  const secretValue = 'sk-local-ollama-secret-999999999'
  process.env.FIXTURE_OLLAMA_TOKEN = secretValue
  const { app, baseUrl } = await makeSut(t, {
    ollamaHandler: (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'qwen3:8b' }] }))
    },
  })

  await assert.rejects(
    () => app.command('factory.openai-compatible', { baseUrl: 'http://remote.example/v1', model: 'qwen3:8b' }),
    /HTTPS/
  )
  await assert.rejects(
    () => app.command('factory.openai-compatible', { baseUrl: 'https://user:pass@remote.example/v1', model: 'qwen3:8b' }),
    /Credentials/
  )

  const saved = await app.command('factory.openai-compatible', {
    baseUrl,
    model: 'qwen3:8b',
    apiKeyEnv: 'FIXTURE_OLLAMA_TOKEN',
  })
  assert.deepEqual(saved, { baseUrl, model: 'qwen3:8b', apiKeyEnv: 'FIXTURE_OLLAMA_TOKEN' })

  const overview = await app.command('overview', { view: 'dashboard' })
  assert.deepEqual(overview.openaiCompatible, saved)
  assert.equal(JSON.stringify(overview).includes(secretValue), false)
})

test('focused tests spend zero model calls on pass and enforce recipe validation', async t => {
  let modelCalls = 0
  const modelStub = {
    async run() {
      modelCalls++
      throw new Error('Model must not be called when deterministic tests pass')
    },
  }
  const { app, project } = await makeSut(t, { modelStub })

  await assert.rejects(
    () => app.command('project.test-recipes', { id: project.id, isolated: { command: 'npm test && echo hi', args: [] } }),
    /explicit executable/
  )

  const configured = await app.command('project.test-recipes', {
    id: project.id,
    isolated: {
      command: process.execPath,
      args: ['--test', '{paths}'],
      pathPattern: '^tests/.*\\.test\\.mjs$',
      timeoutMs: 30_000,
    },
  })
  assert.ok(configured.testRecipesDigest)

  const task = await app.command('task.create', {
    projectId: project.id,
    profile: 'understanding',
    title: 'Verify calc unit test',
    goal: 'Run touched unit test',
  })
  // Simulate plan paths touching calc test
  const withPlan = { ...task, project: configured, plan: { paths: ['src/calc.mjs', 'tests/calc.test.mjs'] } }
  const preview = previewFocusedTests(withPlan, 'isolated')
  assert.deepEqual(preview.paths, ['tests/calc.test.mjs'])
  assert.deepEqual(preview.args, ['--test', 'tests/calc.test.mjs'])
  assert.equal(preview.requiresDependencyConfirmation, false)

  const outcome = await runFocusedTests(
    withPlan,
    { mode: 'isolated', digest: preview.digest, runTriage: true },
    {
      model: modelStub,
      runner: async (_cwd, cmd, args) => {
        assert.equal(cmd, process.execPath)
        assert.deepEqual(args, ['--test', 'tests/calc.test.mjs'])
        return { exitCode: 0, durationMs: 42, stdout: 'pass 1\n', stderr: '' }
      },
    }
  )

  assert.equal(outcome.status, 'passed')
  assert.equal(outcome.scope, 'touched-isolated')
  assert.equal(outcome.triage, null)
  assert.equal(modelCalls, 0)
})

test('a rejected focused-test triage retains valid Codex usage in its attempt report', async t => {
  const usage = { input_tokens: 10, cached_input_tokens: 7, output_tokens: 3 }
  const { app, project } = await makeSut(t, { modelStub: {
    async run({ project: runtime, onEvent }) {
      assert.equal(runtime.serviceTier, 'fast')
      assert.equal(runtime.reasoning, 'persistent')
      onEvent({ type: 'usage', usage })
      onEvent({ type: 'usage', usage: { input_tokens: -1, output_tokens: 0 } })
      throw new Error('Invalid triage response')
    },
  } })
  await app.command('project.test-recipes', {
    id: project.id, integration: { command: process.execPath, args: ['--test', '{paths}'] },
  })
  const task = await app.command('task.create', {
    projectId: project.id, profile: 'question', goal: 'Explain the test failure', activityModel: { serviceTier: 'fast' },
  })
  let runs = 0
  app.workflows.focusedTestRunner = async () => {
    runs++
    return { exitCode: 1, durationMs: 1, stdout: '', stderr: 'AssertionError: fixture failed' }
  }
  const selection = { id: task.id, mode: 'integration' }
  const { digest } = await app.command('task.tests.preview', selection)
  const run = options => app.command('task.tests.run', { ...selection, digest, confirmDependenciesReady: true, runTriage: true, ...options })
  await assert.rejects(run({ triageReasoning: 'invalid' }), /Invalid triage effort/)
  await assert.rejects(run({ triageReasoning: false }), /Invalid triage effort/)
  await assert.rejects(run({ triageProvider: 'unknown' }), /Codex, Claude, Gemini/)
  await assert.rejects(run({ digest: 'stale', triageReasoning: 'invalid' }), /preview expired/)
  assert.equal(runs, 0)
  assert.equal(app.store.get('tasks', task.id).focusedTests?.length || 0, 0)
  assert.deepEqual(app.store.list('test-reports'), [])
  const outcome = await run({ triageReasoning: 'persistent' })
  assert.equal(runs, 1)
  const report = await app.command('task.test-report', { ...selection, attemptReportId: outcome.attemptReportId })
  assert.equal(report.triage, null)
  assert.equal(report.triageMeta.status, 'triage_failed')
  assert.equal(report.triageMeta.reason, 'Invalid triage response')
  assert.equal(report.triageMeta.requestedRuntime.reasoning, 'persistent')
  assert.equal(report.triageMeta.requestedRuntime.serviceTier, 'fast')
  assert.deepEqual(report.triageMeta.usage, usage)
  assert.deepEqual(outcome.triageMeta, report.triageMeta)
})

test('failed focused tests redact secrets and run pluggable test-triage via saved Ollama endpoint', async t => {
  const leakedToken = 'sk' + '-proj-secretshouldneverleak123456'
  let receivedPrompt = ''
  const { app, project, baseUrl } = await makeSut(t, {
    ollamaHandler: (req, res, body) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'qwen3:8b' }] }))
        return
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        receivedPrompt = body.messages[1].content
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          model: 'qwen3:8b',
          usage: { prompt_tokens: 90, completion_tokens: 35, total_tokens: 125 },
          choices: [{
            message: {
              content: JSON.stringify({
                summary: '1 unit test failed in calc.test.mjs due to off-by-one expectation.',
                failures: [{
                  testName: 'add sums two integers',
                  file: 'tests/calc.test.mjs',
                  line: '2',
                  error: 'Expected 3, got 2',
                  suspectedCause: 'Assertion expects 3 for 1 + 1',
                }],
              }),
            },
          }],
        }))
        return
      }
      res.writeHead(404)
      res.end()
    },
  })

  await app.command('factory.openai-compatible', { baseUrl, model: 'qwen3:8b' })
  const configured = await app.command('project.test-recipes', {
    id: project.id,
    integration: {
      command: process.execPath,
      args: ['--test', '{paths}'],
      pathPattern: '^tests/.*\\.test\\.mjs$',
      prerequisites: 'Docker + local Postgres running on 5432',
    },
  })

  const task = await app.command('task.create', {
    projectId: project.id,
    profile: 'understanding',
    title: 'Run focused integration tests',
    goal: 'Check integration test with DB running',
  })
  const withPlan = { ...task, project: { ...configured, providerPolicy: { ...task.project.providerPolicy, stageDefaults: { 'test-triage': { provider: 'codex', model: 'gpt-fixture', reasoning: 'high' } } }, activityModel: activityModelSettings({serviceTier:'fast'}) }, plan: { paths: ['tests/calc.test.mjs'] } }
  const preview = previewFocusedTests(withPlan, 'integration')
  assert.equal(preview.requiresDependencyConfirmation, true)
  assert.match(preview.prerequisites, /Postgres/)

  // Must block without explicit dependency confirmation!
  await assert.rejects(
    () => runFocusedTests(withPlan, { mode: 'integration', digest: preview.digest, confirmDependenciesReady: false }),
    /Docker, banco/
  )

  // Must block with stale digest!
  await assert.rejects(
    () => runFocusedTests(withPlan, { mode: 'integration', digest: 'stale-digest', confirmDependenciesReady: true }),
    /expirou/
  )

  // Succeeds with explicit confirmation + runs Ollama triage on failure without leaking secrets!
  const outcome = await runFocusedTests(
    withPlan,
    {
      mode: 'integration',
      digest: preview.digest,
      confirmDependenciesReady: true,
      runTriage: true,
      triageProvider: 'openai-compatible',
      triageReasoning: 'low',
    },
    {
      model: new Model(app.store.root, { prepareCodex() { assert.fail('Unexpected Codex access') } }),
      runner: async () => ({
        exitCode: 1,
        durationMs: 118,
        stdout: `FAIL tests/calc.test.mjs:2 Expected 3, got 2 (debug token ${leakedToken})`,
        stderr: '',
      }),
    }
  )

  assert.equal(outcome.status, 'failed')
  assert.equal(outcome.scope, 'touched-integration')
  assert.equal(outcome.confirmedDependencies, true)
  assert.equal(outcome.triage.failures.length, 1)
  assert.equal(outcome.triage.failures[0].file, 'tests/calc.test.mjs')
  assert.equal(outcome.triageMeta.provider, 'openai-compatible')
  assert.equal(outcome.triageMeta.model, 'qwen3:8b')
  assert.equal(outcome.triageMeta.requestedRuntime.model, 'qwen3:8b')
  assert.equal(outcome.triageMeta.requestedRuntime.reasoning, 'low')
  assert.equal(outcome.triageMeta.requestedModel, 'qwen3:8b')
  assert.equal(outcome.triageMeta.reportedModel, 'qwen3:8b')
  assert.equal(withPlan.project.providerPolicy.stageDefaults['test-triage'].model, 'gpt-fixture')
  assert.equal(outcome.triageMeta.requestedRuntime.requestedServiceTier,'fast')
  assert.equal(outcome.triageMeta.requestedRuntime.serviceTier,null)
  assert.equal(outcome.triageMeta.requestedRuntime.serviceTierApplied,false)
  assert.equal(receivedPrompt.includes(leakedToken), false)
  assert.equal(outcome.excerpt.includes(leakedToken), false)
  assert.ok(receivedPrompt.includes('[redacted]'))
})

test('recipe credentials in URLs and quoted fields are rejected before any project data changes',async t=>{
  const {app,project} = await makeSut(t)
  const save = recipes => app.command('project.test-recipes',{id:project.id,recipes})
  const integration = {command:'node',args:['verify.mjs','https://example.invalid/spec?format=json&version=1',
    '--key','schema','--auth','disabled','https://example.invalid/spec?keyName=field&author=fixture',
    JSON.stringify({tokenCount:3,accessTokenFormat:'opaque',clientSecretName:'fixture',author:'fixture'})]}
  const configured = await save({integration,openapi:{command:'node',args:['contract.mjs']}})
  const marker = 'fixture-sensitive-value'
  const url = 'https://example.invalid/spec?token=' + marker
  const serialized = JSON.stringify({options:{token:marker}})
  for (const fields of [
    {args:[url]},
    {args:['contract.mjs',serialized]},
    {args:['contract.mjs',encodeURIComponent(serialized)]},
    {args:['contract.mjs',JSON.stringify({options:{accessToken:marker}})]},
    {args:['contract.mjs',encodeURIComponent(JSON.stringify({refreshToken:marker}))]},
    {args:['contract.mjs',encodeURIComponent(encodeURIComponent(JSON.stringify({clientSecret:marker})))]},
    {args:['contract.mjs',JSON.stringify({credentials:{idToken:marker}})]},
    {args:['contract.mjs','--accessToken',marker]},
    {args:['https://example.invalid/spec?clientSecret=' + marker]},
    {prerequisites:JSON.stringify({authToken:marker})},
    {pathPattern:JSON.stringify({apiSecret:marker})},
    {args:['contract.mjs',encodeURIComponent(encodeURIComponent(JSON.stringify({API_KEY:marker})))]},
    {args:['contract.mjs',`{'password' : '${marker}'}`]},
    {prerequisites:JSON.stringify({credential:marker})},
    {pathPattern:JSON.stringify({signature:marker})},
    {args:['https://example.invalid/spec?format=json&API_KEY=' + marker]},
    {args:['https://example.invalid/spec?key=' + marker]},
    {args:['https://example.invalid/spec?format=json&AUTH=' + marker]},
    {args:['https://example.invalid/spec%3F%6Bey%3D' + marker]},
    {args:[encodeURIComponent(encodeURIComponent('https://example.invalid/spec?auth=' + marker))]},
    {prerequisites:'Read https://example.invalid/spec?format=json&key=' + marker},
    {pathPattern:'spec%3Fauth%3D' + marker},
    {args:['https://example.invalid/spec%3F%74oken%3D' + marker]},
    {args:[encodeURIComponent(encodeURIComponent(url))]},
    {args:['https://example.invalid/spec#signature=' + marker]},
    {prerequisites:'Read https://example.invalid/spec?password=' + marker},
    {pathPattern:'spec%3Fcredential%3D' + marker},
    {command:'./verify%3Fsecret%3D' + marker},
  ]) {
    await assert.rejects(save({integration:{command:'node',args:['replacement.mjs']},
      openapi:{command:'node',args:[],...fields}}),
    {message:'Use credential-free recipe values without control characters.'})
    assert.deepEqual(app.store.get('projects',project.id),configured)
  }
  await assert.rejects(save({integration:{command:'node',args:['verify.mjs',url]}}),/credential-free/)
  const workspace = app.projects.workspace(project.id,'HEAD')
  const task = app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Preview safe arguments'})
  const preview = await app.command('task.tests.preview',{id:task.id,mode:'integration'})
  assert.deepEqual(preview.args,integration.args)
  const overview = await app.command('overview',{view:'dashboard',fresh:true})
  for (const value of [app.store.get('projects',project.id),overview,preview]) {
    assert.equal(JSON.stringify(value).includes(marker),false)
  }
  assert.equal(app.store.list('test-reports').length,0)
})

test('recipe registration rejects shell delegation and runtime evaluation but preserves script arguments',async t=>{
  const {app,project} = await makeSut(t)
  const save = recipes => app.command('project.test-recipes',{id:project.id,recipes})
  const integration = {command:'node',args:['tools/verify.mjs','-p','fixture.json','--print','literal value']}
  const initial = await save({integration})
  const configured = await save({...initial.testRecipes,typecheck:{command:'npm',args:['run','check','--','-p','fixture.json']}})
  assert.deepEqual(configured.testRecipes.integration,initial.testRecipes.integration)
  for (const [command,args] of [
    ['npm',['exec','--call=echo fixture']],
    ['npm',['exec','--call','echo fixture']],
    ['npm',['x','-c','echo fixture']],
    ['npx',['-c','echo fixture']],
    ['pnpm',['exec','--shell-mode','echo fixture']],
    ['npm',['exec','--','sh','-c','echo fixture']],
    ['npm',['exec','--','node','-e','fixture']],
    ['npm',['exec','node','--','-p','fixture']],
    ['npm',['x','--','node','--require','./fixture.cjs','--eval=fixture']],
    ['npx',['--yes','node','-e','fixture']],
    ['npx',['--package','fixture-tools','python3','-c','fixture']],
    ['pnpm',['exec','node','--print','fixture']],
    ['pnpm',['dlx','deno','eval','fixture']],
    ['pnpx',['node','-p','fixture']],
    ['npm',['exec','--','npx','bash','-c','fixture']],
    ['npm',['exec','--','{paths}','-e','fixture']],
    ['npm',['exec','--','{pathsJson}']],
    ['npm',['exec','--']],
    ['npx',['--unknown-option','node','-e','fixture']],
    ['npx',['bash','-c','echo fixture']],
    ['yarn',['exec','echo fixture']],
    ['node',['-e','fixture']],
    ['node',['-p','fixture']],
    ['node',['--eval=fixture']],
    ['node',['--require','./fixture.cjs','--print','fixture']],
    ['node',['--import','./fixture.mjs','-e','fixture']],
    ['node',['{paths}','-e','fixture']],
    ['python3',['-c','fixture']],
    ['python3',['-W','ignore','-Ic','fixture']],
    ['python3',['-X','dev','-cfixture']],
    ['ruby',['-r','json','-e','fixture']],
    ['ruby',['-I','lib','-cefixture']],
    ['perl',['-I','lib','-e','fixture']],
    ['perl',['-cE','fixture']],
    ['php',['-c','fixture.ini','-r','fixture']],
    ['php',['-d','display_errors=1','-Rfixture']],
    ['php',['-B','fixture']],
    ['php',['--php-ini','fixture.ini','--process-end=fixture']],
    ['npm',['exec','--','perl','-I','lib','-E','fixture']],
    ['npx',['ruby','-r','json','-e','fixture']],
    ['pnpm',['exec','php','-c','fixture.ini','-rfixture']],
    ['deno',['eval','fixture']],
  ]) {
    await assert.rejects(save({isolated:{command:'node',args:['replacement.mjs']},integration:{command,args}}),/Inline code/)
    assert.deepEqual(app.store.get('projects',project.id),configured)
  }
  for (const [command,args] of [
    ['node',['--','tools/verify.mjs','-e','literal']],
    ['node',['--require','./fixture.cjs','tools/verify.mjs','-p','fixture.json']],
    ['python3',['verify.py','-c','fixture.json']],
    ['python3',['-W','ignore','-X','dev','verify.py','-c','literal']],
    ['perl',['-c','tools/verify.pl']],
    ['perl',['-I','lib','-c','tools/verify.pl','-e','literal']],
    ['ruby',['-r','json','-c','tools/verify.rb','-e','literal']],
    ['ruby',['-rjson','tools/verify.rb','-e','literal']],
    ['php',['-c','fixture.ini','-e','tools/verify.php','-r','literal']],
    ['php',['-d','display_errors=1','tools/verify.php','-r','literal']],
    ['npm',['exec','--','perl','-c','tools/verify.pl']],
    ['npx',['ruby','-r','json','tools/verify.rb','-e','literal']],
    ['pnpm',['exec','php','-c','fixture.ini','tools/verify.php','-r','literal']],
    ['npm',['exec','--','fixture-validator','-p','fixture.json']],
    ['npm',['exec','--','fixture-validator','--config','config/env']],
    ['npm',['exec','--','node','tools/verify.mjs','-p','config/env','--print','literal']],
    ['npx',['--yes','node','--require','./fixture.cjs','tools/verify.mjs','-e','literal']],
    ['pnpm',['exec','python3','verify.py','-c','config/bash']],
    ['npx',['fixture-validator','--config','config/env','--label','sh']],
    ['node',['tools/verify.mjs',JSON.stringify({format:'json',label:'token'})]],
    ['npm',['run','check','--','--call=literal']],
    ['npx',['fixture-validator','-c','fixture.json']],
  ]) {
    const saved = await save({...configured.testRecipes,openapi:{command,args}})
    assert.deepEqual(saved.testRecipes.openapi.args,args)
    assert.deepEqual(saved.testRecipes.integration,initial.testRecipes.integration)
  }
  const workspace = app.projects.workspace(project.id,'HEAD')
  const task = app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Preserve legacy arguments'})
  const preview = await app.command('task.tests.preview',{id:task.id,mode:'integration'})
  assert.deepEqual(preview.args,integration.args)
  assert.equal(app.store.list('test-reports').length,0)
})

test('project validation recipes are explicit, atomic and unavailable through focused commands',async t=>{
  const {app,project} = await makeSut(t)
  const recipes = {
    isolated:{command:'node',args:['--test','{paths}']},
    integration:{command:process.execPath,args:['integration.mjs'],prerequisites:'Fixture services'},
    typecheck:{command:'node',args:['check types.mjs','--strict'],timeoutMs:5000},
    openapi:{command:'./verify',args:['contract file.json','{pathsJson}'],timeoutMs:600000},
  }
  const save = input => app.command('project.test-recipes',{id:project.id,...input})
  const configured = await save({recipes,expectedDigest:null})
  assert.deepEqual(configured.testRecipes.typecheck.args,['check types.mjs','--strict'])
  assert.equal(configured.testRecipes.openapi.mode,'openapi')
  assert.equal(configured.testRecipes.integration.command,process.execPath)
  await assert.rejects(save({recipes:{},expectedDigest:null}),/changed/)
  for (const invalid of [
    {command:'node && other',args:[]}, {command:'sh',args:['-c','echo fixture']},
    {command:'/bin/bash',args:['-c','echo fixture']}, {command:'env',args:['sh','-c','echo fixture']},
    {command:'node',args:['-e','process.exit()']}, {command:'../other',args:[]},
    {command:'node',args:'check.mjs'}, {command:'node',args:[123]},
    {command:'node',args:['--token','fixture']}, {command:'node',args:['password%3Dfixture']},
    {command:'node',args:[],prerequisites:'Bearer synthetic-example'},
    {command:'node',args:[],timeoutMs:4999}, {command:'node',args:[],timeoutMs:600001},
    {command:'node',args:[],pathPattern:'['}, {command:'node',args:[],shell:true},
  ]) {
    await assert.rejects(save({recipes:{...recipes,typecheck:invalid}}))
    assert.deepEqual(app.store.get('projects',project.id).testRecipes,configured.testRecipes)
  }
  await assert.rejects(save({recipes:{arbitrary:{command:'node',args:[]}}}),/Unknown/)
  const updated = await app.command('project.save',{...configured,name:'Updated fixture',testRecipes:{}})
  assert.deepEqual(updated.testRecipes,configured.testRecipes)
  assert.equal(updated.testRecipesDigest,configured.testRecipesDigest)
  const workspace = app.projects.workspace(project.id,'HEAD')
  const task = app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Inspect validation recipes'})
  for (const mode of ['typecheck','openapi']) {
    for (const command of ['task.tests.preview','task.tests.run']) {
      await assert.rejects(app.command(command,{id:task.id,mode,digest:'unapproved'}),/isolated|integration/)
    }
  }
  assert.equal(app.store.list('test-reports').length,0)
})

test('saving another project setting preserves the focused recipe and its digest',async t=>{
  const {app,project} = await makeSut(t)
  const config = await app.command('project.test-recipes',{id:project.id,isolated:{command:'node',args:['--test','{paths}']}})
  const edited = await app.command('project.save',{id:project.id,name:'Renamed fixture',repository:project.repository,instructionsRoot:project.instructionsRoot})
  assert.deepEqual(edited.testRecipes,config.testRecipes)
  assert.equal(edited.testRecipesDigest,config.testRecipesDigest)
})

test('task.tests.preview and task.tests.run persist focused test evidence through the application boundary', async t => {
  const { app, project } = await makeSut(t)
  await app.command('project.test-recipes', {
    id: project.id,
    integration: {
      command: process.execPath,
      args: ['--test', '{paths}'],
      pathPattern: '^tests/.*\\.test\\.mjs$',
      prerequisites: 'Local Node runtime',
    },
  })
  const task = await app.command('task.create', {
    projectId: project.id,
    profile: 'understanding',
    title: 'Command boundary test run',
    goal: 'Run calc.test.mjs via application command',
  })
  app.store.put('tasks', { ...task, plan: { paths: ['tests/calc.test.mjs'] } })

  const preview = await app.command('task.tests.preview', { id: task.id, mode: 'integration' })
  assert.deepEqual(preview.paths, ['tests/calc.test.mjs'])
  assert.equal(preview.requiresDependencyConfirmation, true)

  const run = await app.command('task.tests.run', {
    id: task.id,
    mode: 'integration',
    digest: preview.digest,
    confirmDependenciesReady: true,
    runTriage: false,
  })
  assert.equal(run.status, 'passed')
  assert.equal(run.exitCode, 0)

  const inspected = await app.command('task.inspect', { id: task.id })
  assert.equal(inspected.task.focusedTests.length, 1)
  assert.equal(inspected.task.focusedTests[0].status, 'passed')
  assert.ok(inspected.events.some(ev => ev.type === 'focused_tests'))

  const report = await app.command('task.test-report', { taskId: task.id, mode: 'integration' })
  assert.equal(report.status, 'passed')
  assert.equal(report.exitCode, 0)

  const output = 'Fixture subprocess output should stay in the report'
  app.workflows.focusedTestRunner = async()=>({exitCode:1,durationMs:1,stderr:output})
  const failed = await app.command('task.tests.run',{
    id:task.id,mode:'integration',digest:preview.digest,confirmDependenciesReady:true,runTriage:false,
  })
  assert.equal(failed.status,'failed')
  const failureReport = await app.command('task.test-report',{id:task.id,mode:'integration',attemptReportId:failed.attemptReportId})
  assert.equal(failureReport.stderr,output)
  const {events} = await app.command('task.inspect',{id:task.id})
  const event = events.findLast(item=>item.type==='focused_tests')
  assert.equal(event.data.baseline,failed.baseline)
  assert.equal(event.data.reportId,failed.reportId)
  assert.equal(event.data.attemptReportId,failed.attemptReportId)
  assert.equal(event.data.validationIdentity,failed.validationIdentity)
  assert.equal(event.data.failureKind,'unknown')
  assert.equal(event.data.reason,'cause_not_recorded')
  assert.equal('excerpt' in event.data,false)
  assert.equal(JSON.stringify(events).includes(output),false)
})

test('automatic testBeforeReview gate runs isolated tests before quality/review without leaking raw logs into primary models or watcher', async t => {
  const rawSecretLog = 'RAW_VERBOSE_JEST_STDOUT_LINE_DO_NOT_LEAK_TO_PRIMARY_OR_WATCHER'
  const promptsByStage = {}
  let triageModelSeen = null
  let testRunnerCalls = 0
  let failTest = true

  const modelStub = {
    async run({ project, evidence, prompt }) {
      if (evidence?.testTriage) {
        triageModelSeen = { provider: project.provider, model: project.model, reasoning: project.reasoning }
        assert.ok(prompt.includes(rawSecretLog), 'test-triage stage receives redacted test stdout')
        return {
          result: {
            summary: '1 unit test failed in tests/calc.test.mjs.',
            failures: [{
              testName: 'add sums numbers',
              file: 'tests/calc.test.mjs',
              line: '2',
              error: 'Expected 3, got 2',
              suspectedCause: 'Broken add expectation',
            }],
          },
          requestedModel: project.model,
          reportedModel: project.model || 'cheap-triage',
          usage: { input: 50, output: 20, total: 70 },
        }
      }
      const parsedTask = JSON.parse(prompt.split('\n\nTASK\n')[1].split('\n\nDIAGNOSIS\n')[0])
      promptsByStage[parsedTask.stage] = parsedTask
      if (parsedTask.stage === 'plan') {
        return {
          result: {
            splitAssessment: null,
            planDetails: {
              acceptanceCriteria: ['Update calc'],
              steps: [{ description: 'Edit calc', paths: ['src/calc.mjs'], validation: 'unit' }],
              risks: ['low'],
              stopConditions: ['none'],
              assumptions: ['none'],
              exclusions: ['No unrelated edits'],
              rollbackPlan: 'revert',
              evidence: ['src/calc.mjs'],
              deletionPaths: [],
              reuseParentDocumentation: false,
              patternChecks: [{ path: 'src/calc.mjs', classification: 'existing_pattern', precedentPath: 'src/calc.mjs', reason: 'same file', evidence: ['src/calc.mjs'] }],
            },
            answerDetails: null,
            deliveryDetails: null,
            reviewAssessment: null,
            understanding: null,
            externalArtifacts: [],
            uncertainties: [],
            pullRequest: null,
            documentation: {
              openApi: { status: 'not_applicable', reason: 'no api', paths: [], targets: [], evidence: ['src/calc.mjs'] },
              other: { status: 'not_applicable', reason: 'no docs', paths: [], targets: [], evidence: ['src/calc.mjs'] },
            },
            summary: 'Plan calc update',
            paths: ['src/calc.mjs'],
            questions: [],
            proposals: [],
            findings: [],
            validationGaps: [],
          },
          usage: { input: 10, output: 10, total: 20 },
        }
      }
      if (parsedTask.stage === 'execute') {
        return {
          result: {
            splitAssessment: null,
            planDetails: null,
            answerDetails: null,
            deliveryDetails: { completedItems: ['src/calc.mjs'], deviations: [], remainingWork: [], inspectedPaths: ['src/calc.mjs'], missingOutputPaths: [] },
            reviewAssessment: null,
            understanding: null,
            externalArtifacts: [],
            uncertainties: [],
            pullRequest: null,
            documentation: null,
            summary: 'Implemented calc update',
            paths: ['src/calc.mjs'],
            questions: [],
            proposals: [{
              title: 'Update calc',
              reason: 'Apply planned edit',
              cause: 'requested',
              evidence: ['src/calc.mjs'],
              changes: [{ path: 'src/calc.mjs', content: 'export const add = (a, b) => a + b + 0\n' }],
            }],
            findings: [],
            validationGaps: [],
          },
          usage: { input: 10, output: 10, total: 20 },
        }
      }
      if (parsedTask.stage === 'simplify') {
        return {
          result: {
            splitAssessment: null,
            planDetails: null,
            answerDetails: null,
            deliveryDetails: { completedItems: [], deviations: [], remainingWork: [], inspectedPaths: ['src/calc.mjs'], missingOutputPaths: [] },
            reviewAssessment: null,
            understanding: null,
            externalArtifacts: [],
            uncertainties: [],
            pullRequest: null,
            documentation: null,
            summary: 'No simplification needed.',
            paths: [],
            questions: [],
            proposals: [],
            findings: [],
            validationGaps: [],
          },
          usage: { input: 10, output: 10, total: 20 },
        }
      }
      if (parsedTask.stage === 'documentation-check') {
        return {
          result: {
            splitAssessment: null,
            planDetails: null,
            answerDetails: null,
            deliveryDetails: null,
            reviewAssessment: null,
            understanding: null,
            externalArtifacts: [],
            uncertainties: [],
            pullRequest: null,
            documentation: {
              openApi: { status: 'not_applicable', reason: 'no api', paths: [], targets: [], evidence: ['src/calc.mjs'] },
              other: { status: 'not_applicable', reason: 'no docs', paths: [], targets: [], evidence: ['src/calc.mjs'] },
            },
            summary: 'Docs current.',
            paths: [],
            questions: [],
            proposals: [],
            findings: [],
            validationGaps: [],
          },
          usage: { input: 10, output: 10, total: 20 },
        }
      }
      if (['quality', 'review'].includes(parsedTask.stage)) {
        // Primary review models MUST NOT receive raw test logs, only structured triage!
        assert.equal(JSON.stringify(parsedTask.testEvidence).includes(rawSecretLog), false)
        return {
          result: {
            splitAssessment: null,
            planDetails: null,
            answerDetails: null,
            deliveryDetails: null,
            reviewAssessment: {
              reviewedBaseline: parsedTask.baseline,
              verdict: 'approved_with_conditions',
              objectiveGate: 'pass',
              remainingChecks: [],
              gates: ['scope', 'architecture', 'security', 'reliability', 'contracts', 'tests', 'design'].map(name => ({
                name, status: name === 'tests' ? 'pending' : 'pass', reason: 'checked', evidence: ['src/calc.mjs'],
              })),
              coverage: (parsedTask.requiredReviewPaths || ['src/calc.mjs']).map(path => ({
                path, behavior: 'calc add', evidence: [path], gaps: [],
              })),
              priorFindings: [],
            },
            understanding: null,
            externalArtifacts: [],
            uncertainties: [],
            pullRequest: null,
            documentation: null,
            summary: `${parsedTask.stage} ok`,
            paths: ['src/calc.mjs'],
            questions: [],
            proposals: [],
            findings: [],
            validationGaps: [],
          },
          usage: { input: 10, output: 10, total: 20 },
        }
      }
      return {
        result: {
          splitAssessment: null,
          planDetails: null,
          answerDetails: null,
          deliveryDetails: null,
          reviewAssessment: null,
          understanding: {
            objective: 'obj', changes: 'src/calc.mjs', decisions: 'none', flow: 'add',
            troubleshooting: 'none', validation: 'isolated tests ran', risks: 'none', questions: 'none',
          },
          externalArtifacts: [],
          uncertainties: [],
          pullRequest: null,
          documentation: null,
          summary: 'Understanding complete.',
          paths: ['src/calc.mjs'],
          questions: [],
          proposals: [],
          findings: [],
          validationGaps: [],
        },
        usage: { input: 10, output: 10, total: 20 },
      }
    },
  }

  const root = mkdtempSync(join(tmpdir(), 'ef-auto-test-gate-'))
  const data = join(root, 'data')
  const repo = join(root, 'repo')
  mkdirSync(join(repo, 'src'), { recursive: true })
  mkdirSync(join(repo, 'tests'), { recursive: true })
  mkdirSync(join(repo, '.codex/skills/repo-simplify'), { recursive: true })
  mkdirSync(join(repo, '.codex/skills/repo-delivery-understanding'), { recursive: true })
  writeFileSync(join(repo, 'AGENTS.md'), '# Sample repo\n')
  writeFileSync(join(repo, '.codex/skills/repo-simplify/SKILL.md'), 'Simplify safely\n')
  writeFileSync(join(repo, '.codex/skills/repo-delivery-understanding/SKILL.md'), 'Explain delivery\n')
  writeFileSync(join(repo, 'src', 'calc.mjs'), 'export const add = (a, b) => a + b\n')
  writeFileSync(join(repo, 'tests', 'calc.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1 + 1, 2)\n")
  execFileSync('git', ['init', '-b', 'develop'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Fixture'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'fixture@example.com'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' })

  const app = application({
    root: data,
    origin: 'http://127.0.0.1:4328',
    model: modelStub,
    focusedSandboxProbe: async () => true,
    focusedTestRunner: async () => {
      testRunnerCalls++
      return failTest
        ? { exitCode: 1, durationMs: 33, stdout: rawSecretLog, stderr: 'FAIL calc.test.mjs' }
        : { exitCode: 0, durationMs: 12, stdout: rawSecretLog, stderr: '' }
    },
  })
  t.after(() => { app.close(); rmSync(root, { recursive: true, force: true }) })

  const project = await app.command('project.save', {
    name: 'gate-repo',
    repository: repo,
    instructionsRoot: repo,
    entryInstruction: 'AGENTS.md',
    instructionPaths: ['AGENTS.md', '.codex/skills'],
    baseBranch: 'develop',
  })
  await app.command('project.test-recipes', {
    id: project.id,
    isolated: { command: process.execPath, args: ['--test', '{paths}'], pathPattern: '\\.mjs$' },
  })

  const waitIdle = async (id) => {
    for (let i = 0; i < 200; i++) {
      const p = await app.command('task.progress', { id })
      if (!['queued', 'running'].includes(p.status)) return p
      await new Promise(r => setTimeout(r, 15))
    }
    throw new Error('Timed out waiting for task')
  }

  // Case 1: failing isolated unit test triggers cheap test-triage without leaking raw stdout to quality/review/watcher
  const task = await app.command('task.create', {
    projectId: project.id,
    profile: 'hotfix',
    createWorkspace: true,
    revision: 'develop',
    lintBeforeReview: false,
    title: 'Fix add',
    goal: 'Update calc.mjs',
  })
  assert.equal(task.testBeforeReview, true)
  await app.command('task.start', { id: task.id })
  await waitIdle(task.id)
  const planned = await app.command('task.inspect', { id: task.id })
  assert.equal(planned.task.recommendedStageRoute.testBeforeReview, true)
  await app.command('task.approve-plan', { id: task.id, digest: planned.task.plan.digest, note: 'Approve plan' })
  await waitIdle(task.id)
  const executed = await app.command('task.inspect', { id: task.id })
  const prop = executed.proposals[0]
  await app.command('proposal.decide', { id: prop.id, digest: prop.digest, decision: 'approve', note: 'Approve edit' })
  const finalProgress = await waitIdle(task.id)
  const debugTask = await app.command('task.inspect', { id: task.id })
  assert.equal(finalProgress.status, 'ready_for_manual_review', `stage=${debugTask.task.stage} error=${debugTask.task.error}`)
  assert.equal(testRunnerCalls, 1)
  assert.equal(triageModelSeen.model, null)
  assert.equal(triageModelSeen.provider, 'codex')
  assert.equal(triageModelSeen.reasoning, 'low')
  // Watcher/progress never leaks raw test logs
  assert.equal(JSON.stringify(finalProgress).includes(rawSecretLog), false)
  // Quality and review receive compact structured triage (no raw stdout!)
  assert.equal(promptsByStage.quality.testEvidence.status, 'failed')
  assert.equal(promptsByStage.quality.testEvidence.triage.failures.length, 1)
  assert.equal(promptsByStage.quality.testEvidence.excerpt, undefined)
  assert.equal(promptsByStage.review.testEvidence.status, 'failed')

  const inspected = await app.command('task.inspect', { id: task.id })
  assert.equal(inspected.task.handoff.tests.status, 'failed')
  assert.equal(inspected.task.handoff.tests.failureCount, 1)
  assert.equal(inspected.task.testEvidence.excerpt, undefined)
  assert.equal(JSON.stringify(inspected.events).includes(rawSecretLog), false)

  // Full redacted log is available strictly on demand via task.test-report
  const fullReport = await app.command('task.test-report', { taskId: task.id })
  assert.equal(fullReport.status, 'failed')
  assert.ok(fullReport.stdout.includes(rawSecretLog))

  // A passing manual run needs no triage and is reused by the automatic gate.
  failTest = false
  triageModelSeen = null
  const task2 = await app.command('task.create', {
    projectId: project.id,
    profile: 'hotfix',
    createWorkspace: true,
    revision: 'develop',
    lintBeforeReview: false,
    title: 'Passing add',
    goal: 'Update calc.mjs with passing tests',
  })
  await app.command('task.start', { id: task2.id })
  await waitIdle(task2.id)
  const planned2 = await app.command('task.inspect', { id: task2.id })
  await app.command('task.approve-plan', { id: task2.id, digest: planned2.task.plan.digest, note: 'Approve' })
  await waitIdle(task2.id)
  const executed2 = await app.command('task.inspect', { id: task2.id })
  app.workflows.closing = true
  let manual
  try {
    await app.command('proposal.decide', { id: executed2.proposals[0].id, digest: executed2.proposals[0].digest, decision: 'approve', note: 'Approve' })
    const preview = await app.command('task.tests.preview',{id:task2.id})
    manual = await app.command('task.tests.run',{id:task2.id,digest:preview.digest})
    assert.equal(manual.status,'passed')
    assert.ok(manual.validationIdentity)
    assert.equal(testRunnerCalls,2)
  } finally {
    app.workflows.closing = false
  }
  app.workflows.pump()
  await waitIdle(task2.id)
  const inspected2 = await app.command('task.inspect', { id: task2.id })
  assert.equal(testRunnerCalls,2,'Quality and Code Review reuse the manual run')
  assert.equal(inspected2.task.testEvidence.validationIdentity,manual.validationIdentity)
  assert.equal(inspected2.task.testEvidence.reportId,manual.reportId)
  const manualReport = await app.command('task.test-report',{id:task2.id,attemptReportId:manual.attemptReportId})
  assert.equal(manualReport.baseline,inspected2.task.baseline)
  assert.equal(manualReport.validationIdentity,manual.validationIdentity)
  assert.equal(manualReport.reportId,manual.reportId)
  assert.equal(inspected2.task.status, 'ready_for_manual_review')
  assert.equal(triageModelSeen, null, 'Passing tests must spend zero model calls')
  assert.equal(inspected2.task.handoff.tests.status, 'passed')
  assert.equal(promptsByStage.quality.testEvidence.status, 'passed')
  assert.equal(promptsByStage.quality.testEvidence.triage, null)
})
