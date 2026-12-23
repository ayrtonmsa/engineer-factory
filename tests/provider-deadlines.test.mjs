import {installFixtureCli} from './native-cli-fixture.mjs'
import {withContract} from './contract-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,mkdirSync,rmSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {Model,intentSchema,resultSchema,workspaceProposalSchema} from '../src/model.mjs'
import {providerRuntimes} from '../src/provider-runtimes.mjs'
import {testTriageSchema} from '../src/focused-tests.mjs'
import {digest} from '../src/files.mjs'
import {Store} from '../src/store.mjs'
import {Projects} from '../src/projects.mjs'
import {Workflows} from '../src/workflows.mjs'
import {hookPackage} from '../src/agent-hooks.mjs'
import {taskUsage} from '../src/usage.mjs'
import {InvalidReviewJson,parseFinalAnswer,isValidStructuredOutput} from '../src/review-output.mjs'
import {readiness,resetClaudeAllowanceCache,reviewCase,structuredReview} from '../factory/pilot.mjs'
import {cases,inputFor} from '../factory/fixtures.mjs'

const secret=['SYNTHETIC','PRIVATE','MARKER'].join('_')
const answer={message:'Recovered',tasks:[]}

function makeSut(t,provider) {
  const root=mkdtempSync(join(tmpdir(),'factory-deadline-test-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const record=installFixtureCli(t,provider,root)
  resetClaudeAllowanceCache()
  t.after(resetClaudeAllowanceCache)
  if(provider==='claude')t.mock.method(globalThis,'fetch',async()=>Response.json({extra_usage:{is_enabled:false}}))
  const model=new Model(join(root,'state'),{prepareCodex(){assert.fail('Unexpected Codex access')}})
  const calls=()=>readFileSync(record,'utf8').trim().split('\n').map(row=>JSON.parse(row))
  const run=options=>model.run({project:{provider},schema:intentSchema,prompt:'Synthetic prompt',...options})
  const reply=(structured_output,fallback,usage)=>{
    if(provider==='gemini')writeFileSync(join(root,'gemini-stream.json'),JSON.stringify({result:{status:'SUCCESS',structured_output,response:fallback,usage}}))
    else writeFileSync(join(root,'claude-envelope.json'),JSON.stringify({stdout:JSON.stringify({structured_output,result:fallback,usage})}))
  }
  return {root,run,calls,model,reply}
}

function mockTimers(t,now=1000) {
  if(now!==null)t.mock.method(performance,'now',()=>now)
  const schedule=globalThis.setTimeout
  const delays=[]
  let expireDelay=null
  t.mock.method(globalThis,'setTimeout',(callback,delay,...args)=>{
    delays.push(delay)
    if(expireDelay!==null && delay===expireDelay)return schedule(callback,30,...args)
    return schedule(callback,delay,...args)
  })
  return {now,schedule,delays,expire(delay){expireDelay=delay}}
}

test('parseFinalAnswer recovers only lossless single JSON values',()=>{
  assert.deepEqual(parseFinalAnswer('\ufeff'+JSON.stringify(answer)),answer)
  assert.deepEqual(parseFinalAnswer('```json\n'+JSON.stringify(answer)+'\n```'),answer)
  assert.deepEqual(parseFinalAnswer('```\n'+JSON.stringify(answer)+'\n```\n'),answer)
  const siblings={items:[{name:'First'},{name:'Second'}],name:'Escaped "name": { } \\'}
  assert.deepEqual(parseFinalAnswer('```json\n'+JSON.stringify(siblings)+'\n```'),siblings)
  for(const [raw,reason] of [
    ['{"message":"'+secret+'","message":"Recovered","tasks":[]}','ambiguous'],
    ['\ufeff{"message":"'+secret+'","\\u006dessage":"Recovered","tasks":[]}','ambiguous'],
    ['```json\n{"items":[{"name":"'+secret+'","na\\u006de" : "Other"}]}\n```','ambiguous'],
    ['{"outer":{"id":1,"nested":{"id":2},"id":3}}','ambiguous'],
    ['','empty'],[undefined,'empty'],['{"message":"'+secret,'truncated'],['{} trailing '+secret,'ambiguous'],
    ['{}{}','ambiguous'],['```json\n{}\n```\n'+secret,'ambiguous'],['```json\n{}\n```\n```json\n{}\n```','ambiguous'],
    ['note ```json\n{}\n```','ambiguous'],['{message:'+secret+'}','syntax'],
  ]) {
    assert.throws(()=>parseFinalAnswer(raw),error=>{
      assert.ok(error instanceof InvalidReviewJson)
      assert.match(error.message,/exactly one valid JSON value/)
      assert.equal(error.code,'INVALID_OUTPUT')
      assert.equal(error.reason,reason)
      assert.doesNotMatch(error.message+JSON.stringify(error),new RegExp(secret))
      assert.equal(error.raw,raw)
      return true
    })
  }
  assert.equal(isValidStructuredOutput(null),false)
  assert.equal(isValidStructuredOutput('text'),false)
  assert.equal(isValidStructuredOutput({}),true)
  assert.equal(isValidStructuredOutput([],intentSchema),false)
  assert.equal(isValidStructuredOutput({},intentSchema),false)
  assert.equal(isValidStructuredOutput(answer,intentSchema),true)
  assert.equal(isValidStructuredOutput({...answer,tasks:[{}]},intentSchema),false)
  assert.equal(isValidStructuredOutput({summary:'Failure',failures:[{}]},testTriageSchema),false)
})

for(const provider of ['claude','gemini'])test(provider+' validates structured output and fallback against the requested schema',async t=>{
  const {run,reply}=makeSut(t,provider)
  for(const invalid of [[],{}, {tasks:[]}, {...answer,tasks:[{}]}, {...answer,unexpected:secret}]) {
    reply(invalid,JSON.stringify(answer))
    assert.deepEqual((await run({})).result,answer)
    reply(invalid,undefined)
    await assert.rejects(run({}),{code:'INVALID_OUTPUT'})
  }
  reply(answer,JSON.stringify({message:'Other',tasks:[]}))
  assert.deepEqual((await run({})).result,answer)
  const duplicate='```json\n{"message":"'+secret+'","message":"Recovered","tasks":[]}\n```'
  reply(undefined,duplicate)
  await assert.rejects(run({}),error=>error instanceof InvalidReviewJson && error.reason==='ambiguous' && !error.message.includes(secret))
  reply(answer,duplicate)
  assert.deepEqual((await run({})).result,answer)
  reply(undefined,JSON.stringify({tasks:[],private:secret}))
  await assert.rejects(run({}),error=>error.code==='INVALID_OUTPUT' && !error.message.includes(secret))
  const compact={summary:'Legacy stage',paths:[],questions:[],proposals:[],findings:[],validationGaps:[]}
  reply(compact,'Intermediate progress')
  assert.deepEqual((await run({schema:resultSchema,evidence:{packedReview:true}})).result,compact)
  const anchoredSchema=workspaceProposalSchema(['file.txt'],[],['file.txt'])
  const legacy={...compact,paths:['file.txt'],proposals:[{
    title:'Fixture change',reason:'Fixture behavior',changes:[{path:'file.txt',content:'Updated fixture'}],
  }]}
  const stageOptions={schema:anchoredSchema,evidence:{packedReview:true}}
  reply({...legacy,proposals:{every:secret}},undefined)
  await assert.rejects(run(stageOptions),{code:'INVALID_OUTPUT',message:/^The provider result does not match the requested JSON schema\./})
  reply(legacy,undefined)
  assert.deepEqual((await run(stageOptions)).result,legacy)
  reply({summary:'Failure',failures:[{}]},JSON.stringify({summary:'Recovered',failures:[]}))
  assert.deepEqual((await run({schema:testTriageSchema,evidence:{testTriage:true}})).result,{summary:'Recovered',failures:[]})
  reply(undefined,JSON.stringify({summary:'Failure',failures:[{testName:secret}]}))
  await assert.rejects(run({schema:testTriageSchema,evidence:{testTriage:true}}),{code:'INVALID_OUTPUT'})
})

test('Gemini long activity calls use the stage deadline and keep shorter Quality deadlines',async t=>{
  const {run,calls}=makeSut(t,'gemini')
  const {now,delays}=mockTimers(t)
  const timeoutArg=()=>{const args=calls().filter(args=>args.includes('--print-timeout')).at(-1);return args[args.indexOf('--print-timeout')+1]}
  await run({stageDeadline:now+3_600_000})
  assert.equal(timeoutArg(),'3570s')
  assert.ok(delays.includes(3_600_000))
  assert.ok(!delays.includes(510000))
  delays.length=0
  await run({stageDeadline:now+3_600_000,qualityDeadline:now+300000})
  assert.equal(timeoutArg(),'270s')
  assert.ok(delays.includes(300000))
  delays.length=0
  await run({})
  assert.equal(timeoutArg(),'8m')
  assert.ok(delays.includes(510000))
  await assert.rejects(run({stageDeadline:now+1000}),/Insufficient time remaining for the stage/)
  const args=calls().filter(args=>args.includes('--print-timeout')).at(-1)
  assert.equal(JSON.parse(args[args.indexOf('--settings')+1]).useG1Credits,false)
  for(const flag of ['--sandbox','--disable-slash-commands'])assert.ok(args.includes(flag))
  assert.equal(args[args.indexOf('--mode')+1],'plan')
})

test('Gemini rejects completion at the earliest absolute deadline without waiting for its watchdog',async t=>{
  const {root,run}=makeSut(t,'gemini')
  let now=1000
  t.mock.method(performance,'now',()=>now)
  const result={status:'SUCCESS',structured_output:answer}
  writeFileSync(join(root,'gemini-stream.json'),JSON.stringify({result,activity:true}))
  for(const [stage,quality] of [[60000,undefined],[60000,120000],[120000,60000],[60000,60000]]) {
    const stageDeadline=now+stage
    const qualityDeadline=quality===undefined?undefined:now+quality
    const earliest=Math.min(stageDeadline,qualityDeadline ?? Infinity)
    const pending=run({stageDeadline,qualityDeadline,onEvent:event=>{
      if(event.type==='activity')now=earliest
    }})
    await assert.rejects(pending,earliest===qualityDeadline?{message:'Gemini Quality deadline exceeded.'}:{code:'PROVIDER_TIMEOUT'})
    assert.equal(now,earliest)
  }
})

test('Gemini requires one complete result across the entire event stream',async t=>{
  const {root,run}=makeSut(t,'gemini')
  const script=(events,code=0)=>writeFileSync(join(root,'gemini-stream.json'),JSON.stringify({events,code}))
  const activity={event:'step_update',step_update:{step_type:'tool',state:'DONE',tool_info:{name:'call_mcp_tool'}}}
  const first={event:'result',result:{status:'SUCCESS',structured_output:{message:secret,tasks:[]}}}
  const final={event:'result',result:{status:'SUCCESS',structured_output:{},response:'```json\n'+JSON.stringify(answer)+'\n```'}}
  const truncated='{"event":"result","result":{"response":"'+secret
  const observed=[]
  const options={onEvent:event=>observed.push(event)}
  script([activity,final,activity])
  assert.deepEqual((await run(options)).result,answer)
  assert.equal(observed.filter(event=>event.type==='activity').length,2)
  for(const events of [[first,final],[final,first],[final,final],[final,truncated],[truncated,final],
    [final,null],[{event:'result'},final],[{event:'result',result:null},final],[activity],[]]) {
    script(events)
    await assert.rejects(run(options),{code:'INVALID_OUTPUT',message:'Incomplete provider result'})
  }
  script([final,truncated],17)
  await assert.rejects(run(options),{code:17,message:'gemini CLI failed.'})
  const measured={event:'result',result:{status:'SUCCESS',structured_output:answer,usage:{input_tokens:7,output_tokens:3,cache_read_tokens:2,detail:secret}}}
  const broken='{"event":"step_update","detail":"'+secret
  for(const events of [[measured,measured],[measured,final],[final,measured],[{event:'result'},measured],
    [measured,{event:'result',result:null}],[broken,final],[broken,{event:'result',result:{status:'SUCCESS',usage:{input_tokens:7}}}]]) {
    script(events)
    await assert.rejects(run(options),{code:'INVALID_OUTPUT'})
  }
  assert.equal(observed.filter(event=>event.type==='usage').length,0)
  const measuredPayload=JSON.stringify(measured.result)
  const ambiguousResults=[
    `{"event":"result","result":null,"result":${measuredPayload}}`,
    String.raw`{"event":"result","ev\u0065nt":"step_update","result":${measuredPayload}}`,
    String.raw`{"event":"step_update","ev\u0065nt":"res\u0075lt","result":${measuredPayload}}`,
    String.raw`{"event":"result","result":{"status":"SUCCESS","structured_output":{"message":"${secret}","m\u0065ssage":"Recovered","tasks":[]},"usage":${JSON.stringify(measured.result.usage)}}}`,
  ]
  for(const ambiguous of ambiguousResults) {
    for(const events of [[ambiguous],[ambiguous,measured],[measured,ambiguous]]) {
      script(events)
      await assert.rejects(run(options),{code:'INVALID_OUTPUT',message:'Incomplete provider result'})
    }
  }
  script([measured,ambiguousResults[1]],17)
  await assert.rejects(run(options),{code:17,message:'gemini CLI failed.'})
  for(const partial of [truncated,String.raw`{"event":"step_update","ev\u0065nt":"res\u0075lt","result":`]) {
    for(const events of [[measured,partial],[partial,measured]]) {
      script(events)
      await assert.rejects(run(options),{code:'INVALID_OUTPUT',message:'Incomplete provider result'})
    }
  }
  assert.equal(observed.filter(event=>event.type==='usage').length,0)
  const brokenActivity=[broken,
    '{"event":"step_update","detail":{"event":"result","message":"'+secret,
    '{"event":"step_update","detail":'+JSON.stringify(truncated),
    '{"detail":[0,],"event":"result","result":',
  ]
  for(const partial of brokenActivity) {
    observed.length=0
    script([partial,measured])
    await assert.rejects(run(options),{code:'INVALID_OUTPUT',message:'Incomplete provider result'})
    assert.deepEqual(observed.filter(event=>event.type==='usage'),[{type:'usage',usage:{
      input_tokens:9,cached_input_tokens:2,cache_write_input_tokens:0,output_tokens:3,reasoning_output_tokens:0,
    }}])
  }
  assert.doesNotMatch(JSON.stringify(observed),new RegExp(secret))
})

test('Gemini reports missing login and --print-timeout without exposing stderr',async t=>{
  const {root,run}=makeSut(t,'gemini')
  const events=[]
  writeFileSync(join(root,'gemini-failure.json'),JSON.stringify({code:1,chunks:[secret+'\nError: not logged in\n']}))
  await assert.rejects(run({onEvent:event=>events.push(event)}),{code:1,message:'gemini: login_required'})
  writeFileSync(join(root,'gemini-failure.json'),JSON.stringify({code:1,chunks:[secret+'\nError: print-timeout exceeded\n']}))
  await assert.rejects(run({onEvent:event=>events.push(event)}),{code:'PROVIDER_TIMEOUT',message:'gemini CLI timed out.'})
  assert.doesNotMatch(JSON.stringify(events),new RegExp(secret))
})

test('Claude distinguishes quota, login, malformed envelopes and recovers a single fenced result',async t=>{
  const {root,run,calls}=makeSut(t,'claude')
  const envelope=(value,code=0)=>writeFileSync(join(root,'claude-envelope.json'),JSON.stringify({stdout:typeof value==='string'?value:JSON.stringify(value),code}))
  envelope(secret+'\n'+JSON.stringify({is_error:true,api_error_status:429,result:secret}),1)
  await assert.rejects(run({}),{code:1,message:'Claude subscription usage limit reached. Retry after it resets.'})
  envelope({is_error:true,api_error_status:429,result:secret},1)
  await assert.rejects(run({}),{message:'Claude subscription usage limit reached. Retry after it resets.'})
  envelope({is_error:true,api_error_status:401,result:secret},1)
  await assert.rejects(run({}),{message:'claude: login_required'})
  envelope({is_error:true,result:secret},1)
  await assert.rejects(run({}),{message:'claude CLI failed.'})
  for(const result of [{toString:secret},['Not logged in']]) {
    envelope({is_error:true,result},17)
    await assert.rejects(run({}),{code:17,message:'claude CLI failed.'})
  }
  envelope({is_error:true,result:'Not logged in '+secret},17)
  await assert.rejects(run({}),{code:17,message:'claude: login_required'})
  envelope('not json '+secret)
  await assert.rejects(run({}),error=>error.message==='Incomplete Claude result.' && !error.message.includes(secret))
  const valid={structured_output:answer}
  for(const is_error of ['true','false',1,0,null,{},[]]) {
    envelope({...valid,is_error,result:secret})
    await assert.rejects(run({}),{code:'INVALID_OUTPUT',message:'Incomplete Claude result.'})
  }
  envelope({...valid,is_error:false})
  assert.deepEqual((await run({})).result,answer)
  envelope(JSON.stringify({...valid,metadata:[{message:secret},{message:secret}]},null,2))
  assert.deepEqual((await run({})).result,answer)
  const firstResult=JSON.stringify(JSON.stringify({message:secret,tasks:[]}))
  const finalResult=JSON.stringify(JSON.stringify(answer))
  for(const stdout of [
    `{"result":${firstResult},"result":${finalResult}}`,
    String.raw`{"result":"${secret}","r\u0065sult":"${secret}","structured_output":${JSON.stringify(answer)}}`,
    `{"structured_output":${JSON.stringify(answer)},"metadata":[{"value":"${secret}","value":"${secret}"}]}`,
  ]) {
    envelope(stdout)
    await assert.rejects(run({}),{code:'INVALID_OUTPUT',message:'Incomplete Claude result.'})
  }
  envelope(`{"is_error":true,"api_error_status":401,"api_error_status":429,"result":"${secret}"}`,17)
  await assert.rejects(run({}),{code:17,message:'claude CLI failed.'})
  envelope(JSON.stringify(valid)+'\n'+JSON.stringify({structured_output:{message:secret,tasks:[]}}))
  await assert.rejects(run({}),{code:'INVALID_OUTPUT',message:'Incomplete Claude result.'})
  envelope(JSON.stringify(valid)+'\n{"result":"'+secret)
  await assert.rejects(run({}),{code:'INVALID_OUTPUT',message:'Incomplete Claude result.'})
  envelope({result:'```json\n'+JSON.stringify(answer)+'\n```'})
  assert.deepEqual((await run({})).result,answer)
  envelope({result:'```json\n{}\n```\n'+secret})
  await assert.rejects(run({}),error=>error instanceof InvalidReviewJson && !error.message.includes(secret))
  envelope({structured_output:answer,result:'invalid'})
  assert.deepEqual((await run({})).result,answer)
  const args=calls().filter(args=>args.includes('-p')).at(-1)
  assert.equal(args[args.indexOf('--setting-sources')+1],'')
  assert.equal(args[args.indexOf('--tools')+1],'')
  assert.ok(args.includes('--strict-mcp-config'))
  const settings=JSON.parse(args[args.indexOf('--settings')+1])
  assert.equal(settings.forceLoginMethod,'claudeai')
  assert.equal(settings.disableClaudeAiConnectors,true)
})

test('Claude stage deadline bounds text calls past 510s up to 180 min and distinguishes timeout from cancellation',async t=>{
  const {root,run}=makeSut(t,'claude')
  const {now,schedule,delays,expire}=mockTimers(t)
  await run({stageDeadline:now+3_600_000})
  assert.ok(delays.includes(3_600_000))
  assert.ok(!delays.includes(120000))
  assert.ok(!delays.includes(510000))
  delays.length=0
  await run({stageDeadline:now+240*60_000})
  assert.ok(delays.includes(180*60_000))
  delays.length=0
  await run({})
  assert.ok(delays.includes(120000))
  delays.length=0
  await structuredReview('claude','Synthetic prompt',intentSchema,root,{},undefined,{home:join(root,'home'),mcpRead:{claudeMcpConfigPath:'{"mcpServers":{}}'}})
  assert.ok(delays.includes(510000))
  await assert.rejects(run({stageDeadline:now+1000}),/Insufficient time remaining for the stage/)
  writeFileSync(join(root,'claude-envelope.json'),JSON.stringify({stdout:'',code:0,delayMs:20000}))
  expire(3_600_000)
  await assert.rejects(run({stageDeadline:now+3_600_000}),{code:'PROVIDER_TIMEOUT',message:'claude CLI timed out.'})
  expire(null)
  const controller=new AbortController()
  const pending=run({signal:controller.signal,stageDeadline:now+60000,beforeDispatch:()=>{schedule(()=>controller.abort(),50)}})
  await assert.rejects(pending,{name:'AbortError'})
})

for(const images of [false,true])test('Claude rejects late '+(images?'image':'text')+' completion before the watchdog callback',async t=>{
  const {root,run}=makeSut(t,'claude')
  const marker=join(root,'fixture-workspace')
  const png=join(root,'sample.png')
  writeFileSync(png,Buffer.from([0x89,0x50,0x4e,0x47]))
  if(images)writeFileSync(join(root,'claude-images.json'),JSON.stringify({events:[{type:'result',structured_output:answer}]}))
  const deadline=61000
  t.mock.method(performance,'now',()=>existsSync(marker)?deadline:1000)
  await assert.rejects(run({images:images?[png]:[],stageDeadline:deadline}),{code:'PROVIDER_TIMEOUT',message:'claude CLI timed out.'})
  assert.ok(existsSync(marker))
})

test('Claude image completion checks the absolute deadline before validating successful output',async t=>{
  const {root,run}=makeSut(t,'claude')
  const marker=join(root,'fixture-workspace')
  const png=join(root,'sample.png')
  writeFileSync(png,Buffer.from([0x89,0x50,0x4e,0x47]))
  const deadline=61000
  let completion=deadline
  t.mock.method(performance,'now',()=>existsSync(marker)?completion:1000)
  const script=(line,code=0)=>{
    rmSync(marker,{force:true})
    writeFileSync(join(root,'claude-images.json'),JSON.stringify({events:[line],code}))
  }
  const options={images:[png],stageDeadline:deadline}
  for(const line of ['{"type":"result","detail":"'+secret,
    '{"type":"result","structured_output":{"message":"'+secret+'","message":"Recovered","tasks":[]}}',
  ]) {
    completion=deadline
    script(line)
    await assert.rejects(run(options),{code:'PROVIDER_TIMEOUT',message:'claude CLI timed out.'})
    completion=deadline-1
    script(line)
    await assert.rejects(run(options),{code:'INVALID_OUTPUT',message:'Incomplete Claude result.'})
  }
  completion=deadline
  script({type:'result',is_error:true,api_error_status:401},17)
  await assert.rejects(run(options),{code:17,message:'claude: login_required'})
})

test('Claude image cancellation stops a stream that ignores SIGTERM',async t=>{
  const {root,run}=makeSut(t,'claude')
  const png=join(root,'sample.png')
  const script=join(root,'claude-images.json')
  writeFileSync(png,Buffer.from([0x89,0x50,0x4e,0x47]))
  writeFileSync(script,JSON.stringify({events:[{type:'system'}],ignoreTerm:true,delayMs:3000}))
  const controller=new AbortController()
  const pending=assert.rejects(run({images:[png],signal:controller.signal,stageDeadline:performance.now()+3_600_000}),{name:'AbortError'})
  try {
    for(let i=0;i<400 && !existsSync(script+'.ready');i++)await new Promise(resolve=>setTimeout(resolve,10))
    assert.ok(existsSync(script+'.ready'))
  } finally {
    controller.abort()
    await pending
  }
  assert.equal(existsSync(script+'.term'),false)
})

test('Claude image requests honor stage deadlines and preserve error contracts',async t=>{
  const {root,run}=makeSut(t,'claude')
  const png=join(root,'sample.png')
  writeFileSync(png,Buffer.from([0x89,0x50,0x4e,0x47]))
  const {now,delays,expire}=mockTimers(t)
  const script=(events,code=0,delayMs=0)=>writeFileSync(join(root,'claude-images.json'),JSON.stringify({events,code,delayMs}))
  script([{type:'result',structured_output:answer}])
  assert.deepEqual((await run({images:[png],stageDeadline:now+3_600_000})).result,answer)
  assert.ok(delays.includes(3_600_000))
  assert.ok(!delays.includes(120000))
  delays.length=0
  await run({images:[png]})
  assert.ok(delays.includes(120000))
  const result={type:'result',structured_output:answer}
  for(const is_error of ['true','false',1,0,null,{},[]]) {
    script([{...result,is_error,result:secret}])
    await assert.rejects(run({images:[png]}),{code:'INVALID_OUTPUT',message:'Incomplete Claude result.'})
  }
  script([{...result,is_error:false}])
  assert.deepEqual((await run({images:[png]})).result,answer)
  script([{type:'system'},{type:'assistant'},result])
  assert.deepEqual((await run({images:[png]})).result,answer)
  for(const events of [[result,result],[result,'{"type":"result","data":"'+secret],['not json '+secret,result],[result,null]]) {
    script(events)
    await assert.rejects(run({images:[png]}),{code:'INVALID_OUTPUT',message:'Incomplete Claude result.'})
  }
  const hiddenResult=String.raw`{"type":"result","ty\u0070e":"assistant","structured_output":${JSON.stringify(answer)}}`
  const duplicateError=`{"type":"result","is_error":true,"api_error_status":401,"api_error_status":429,"result":"${secret}"}`
  for(const events of [
    [String.raw`{"type":"result","structured_output":{"message":"${secret}","m\u0065ssage":"Recovered","tasks":[]}}`],
    [hiddenResult,result],
    [result,hiddenResult],
    [duplicateError],
  ]) {
    script(events)
    await assert.rejects(run({images:[png]}),{code:'INVALID_OUTPUT',message:'Incomplete Claude result.'})
  }
  script([duplicateError],17)
  await assert.rejects(run({images:[png]}),{code:17,message:'Claude image request failed.'})
  script([{type:'result',is_error:true,api_error_status:429},hiddenResult],17)
  await assert.rejects(run({images:[png]}),{code:17,message:'Claude image request failed.'})
  script([{type:'system'}],0)
  await assert.rejects(run({images:[png]}),{code:'INVALID_OUTPUT',message:'Incomplete Claude result.'})
  script([{type:'result',is_error:true,result:secret}],1)
  await assert.rejects(run({images:[png]}),error=>error.code===1 && error.message==='Claude image request failed.' && !error.message.includes(secret))
  for(const result of [{toString:secret},['Not logged in']]) {
    script([{type:'result',is_error:true,result}],17)
    await assert.rejects(run({images:[png]}),{code:17,message:'Claude image request failed.'})
  }
  script([{type:'result',is_error:true,result:'Not logged in '+secret}],17)
  await assert.rejects(run({images:[png]}),{code:17,message:'claude: login_required'})
  script([{type:'result',is_error:true,result:secret}],0)
  await assert.rejects(run({images:[png]}),error=>error.code===0 && error.message==='Provider failure' && !error.message.includes(secret))
  script([{type:'result',is_error:true,api_error_status:429,result:secret}],1)
  await assert.rejects(run({images:[png]}),{code:1,message:'Claude subscription usage limit reached. Retry after it resets.'})
  script([{type:'result',is_error:true,api_error_status:401,result:secret}],1)
  await assert.rejects(run({images:[png]}),{code:1,message:'claude: login_required'})
  script([],1)
  await assert.rejects(run({images:[png]}),{code:1,message:'Claude image request failed.'})
  script([],0,20000)
  expire(3_600_000)
  await assert.rejects(run({images:[png],stageDeadline:now+3_600_000}),{code:'PROVIDER_TIMEOUT',message:'claude CLI timed out.'})
})

test('Readiness probes bound Claude and Gemini CLI checks to 30 seconds',async t=>{
  const {delays}=mockTimers(t,null)
  for(const provider of ['claude','gemini']) {
    const {root}=makeSut(t,provider)
    delays.length=0
    const check=await readiness(provider,root,undefined,join(root,'home'),join(root,'state'))
    assert.equal(check.status,'ready')
    assert.deepEqual(delays,[30_000,30_000])
  }
})

test('Codex version readiness retains its 120 second timeout',async t=>{
  const root=mkdtempSync(join(tmpdir(),'factory-codex-deadline-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const cli=join(root,'codex.cjs')
  writeFileSync(cli,"if(process.argv.includes('--version'))console.log('fixture 1.0.0')\n")
  t.mock.method(providerRuntimes,'codexCli',()=>cli)
  const {delays}=mockTimers(t,null)
  const check=await readiness('codex',root,undefined,root,root,{env:{HOME:root}})
  assert.equal(check.reason,'login_required')
  assert.ok(delays.includes(120000))
  assert.ok(!delays.includes(30000))
})

test('Missing Claude and Gemini binaries report ENOENT consistently',async t=>{
  const root=mkdtempSync(join(tmpdir(),'factory-enoent-test-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const emptyBin=join(root,'empty-bin')
  mkdirSync(emptyBin)
  const png=join(root,'sample.png')
  writeFileSync(png,Buffer.from([0x89,0x50,0x4e,0x47]))
  const oldPath=process.env.PATH
  process.env.PATH=emptyBin
  t.after(()=>{if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath})
  await assert.rejects(structuredReview('claude','Synthetic prompt',intentSchema,root,{},undefined),{code:'ENOENT',message:'claude CLI is not installed.'})
  await assert.rejects(structuredReview('claude','Synthetic prompt',intentSchema,root,{},undefined,{images:[png]}),{code:'ENOENT',message:'claude CLI is not installed.'})
  await assert.rejects(structuredReview('gemini','Synthetic prompt',intentSchema,root,{},undefined),{code:'ENOENT',message:'gemini CLI is not installed.'})
})

function makeWorkflowSut(t,onRun) {
  const root=mkdtempSync(join(tmpdir(),'factory-workflow-deadline-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const repository=join(root,'repository')
  mkdirSync(join(repository,'.codex/skills/custom-probe'),{recursive:true})
  execFileSync('git',['init',repository],{stdio:'ignore'})
  writeFileSync(join(repository,'AGENTS.md'),'Project instructions')
  writeFileSync(join(repository,'file.txt'),'before')
  writeFileSync(join(repository,'.codex/skills/custom-probe/SKILL.md'),'Fixture custom probe skill.')
  for(const name of ['repo-simplify','repo-delivery-understanding']) {
    mkdirSync(join(repository,'.codex/skills',name),{recursive:true})
    writeFileSync(join(repository,'.codex/skills',name,'SKILL.md'),'Fixture project procedure: '+name)
  }
  execFileSync('git',['-C',repository,'add','.'])
  execFileSync('git',['-C',repository,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','core.hooksPath=/dev/null','commit','-m','Fixture'],{stdio:'ignore'})
  const store=new Store(join(root,'data'))
  const projects=new Projects(store)
  const project=projects.save({
    repository,instructionsRoot:repository,instructionPaths:['AGENTS.md','.codex/skills'],
    customActivities:[{id:'skill-check',label:'Skill Check',target:'read',steps:[{stage:'skill:custom-probe',mode:'read'}]}],
  })
  const workspace=projects.workspace(project.id,'HEAD')
  const none=()=>({status:'not_applicable',reason:'No affected documented contract',paths:[],targets:[],evidence:['file.txt']})
  const baseResult=()=>({documentation:{openApi:none(),other:none()},summary:'Summary',paths:[],proposals:[],findings:[],validationGaps:['Runtime validation pending']})
  const observed=[]
  const model={async run(input){
    const inlineQuestion=input.prompt.startsWith('Read-only repository question.')
    const stage=inlineQuestion?'answer':JSON.parse(input.prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0]).stage
    observed.push({
      stage,provider:input.project.provider,
      hasStageDeadline:Object.hasOwn(input,'stageDeadline'),stageDeadline:input.stageDeadline,
      hasQualityDeadline:Object.hasOwn(input,'qualityDeadline'),qualityDeadline:input.qualityDeadline,
    })
    const result=(overrides={})=>{
      const value={...baseResult(),...overrides}
      if(inlineQuestion)value.answerDetails={shortAnswer:'Fixture source answer',evidence:['file.txt'],assumptions:[],unverified:[],recommendation:'Use the fixture evidence'}
      return withContract(input,value)
    }
    if(onRun)return onRun(input,stage,result)
    return {result:result(),usage:null}
  }}
  const workflows=new Workflows(store,projects,model)
  const settled=async(key,status,waitAttempts=200)=>{
    for(let attempt=0;attempt<waitAttempts;attempt++) {
      const task=store.get('tasks',key)
      if(task.status===status && !workflows.active.has(key))return task
      if(status!=='failed' && task.status==='failed')throw new Error(task.error)
      await new Promise(resolve=>setTimeout(resolve,5))
    }
    assert.fail('Expected task state: '+status)
  }
  return {store,project,workspace,workflows,observed,settled}
}

test('Workflows counts one Gemini measurement when a later malformed event rejects the response',async t=>{
  const {root,model}=makeSut(t,'gemini')
  const sut=makeWorkflowSut(t,(input,stage,result)=>{
    const structured_output=result()
    writeFileSync(join(root,'reply.json'),JSON.stringify(structured_output))
    const events=[{event:'result',result:{status:'SUCCESS',structured_output,usage:{input_tokens:7,output_tokens:3,detail:secret}}},
      '{"event":"step_update","detail":"'+secret]
    writeFileSync(join(root,'gemini-stream.json'),JSON.stringify({events}))
    return model.run(input)
  })
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'custom:skill-check',
    goal:'Account for a rejected synthetic stream',provider:'gemini'})
  sut.workflows.enqueue(task.id)
  const done=await sut.settled(task.id,'failed',2000)
  const events=sut.store.events(task.id)
  assert.equal(done.error,'Incomplete provider result')
  assert.equal(done.attempts,1)
  assert.equal(done.results.length,0)
  assert.equal(done.tokens,10)
  assert.equal(events.filter(event=>event.type==='model' && event.data.type==='usage').length,1)
  const usage=taskUsage(done,events)
  assert.equal(usage.total,10)
  assert.equal(usage.budgetTokens,10)
  assert.equal(usage.unattributed,0)
  assert.deepEqual(usage.stages.map(row=>row.usage?.total),[10])
  assert.doesNotMatch(JSON.stringify(events),new RegExp(secret))
})

test('Workflows releases a long Gemini stage when the active CLI ignores SIGTERM',async t=>{
  const {root,model}=makeSut(t,'gemini')
  const script=join(root,'gemini-stream.json')
  writeFileSync(join(root,'reply.json'),'{}')
  writeFileSync(script,JSON.stringify({events:[],activity:true,ignoreTerm:true,delayMs:3000}))
  let stopped=false
  let rejection
  const sut=makeWorkflowSut(t,async input=>{
    assert.equal(Object.hasOwn(input,'qualityDeadline'),false)
    try {
      return await model.run({...input,onEvent:event=>{
        input.onEvent(event)
        if(event.type==='activity' && !stopped) {
          stopped=true
          sut.workflows.stop(task.id)
        }
      }})
    } catch(error) {
      rejection=error
      throw error
    }
  })
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'custom:skill-check',
    goal:'Cancel an active synthetic stream',provider:'gemini',limits:{minutes:90}})
  sut.workflows.enqueue(task.id)
  const done=await sut.settled(task.id,'interrupted',2000)
  assert.equal(stopped,true)
  assert.equal(rejection.name,'AbortError')
  assert.equal(existsSync(script+'.term'),false)
  assert.equal(sut.workflows.active.has(task.id),false)
  assert.equal(sut.workflows.reserved.has(task.cwd),false)
  assert.equal(done.attempts,1)
  assert.equal(done.results.length,0)
})

for(const provider of ['claude','gemini'])for(const mode of ['quality','review','disabled','budget','fallback','invalid','hooks','missing-hooks']) {
  test(provider+' native review coverage handling: '+mode,async t=>{
    const {root,model,reply}=makeSut(t,provider)
    const {now}=mockTimers(t)
    const target=mode==='review'?'review':'quality'
    const repair=mode==='quality' || mode==='review' || mode==='hooks'
    let agentHooks
    if(mode==='hooks' || mode==='missing-hooks') {
      const handler={type:'command',command:'node .codex/hooks/dispatcher.mjs',timeout:10}
      const hooks={SessionStart:[{hooks:[handler]}]}
      agentHooks=hookPackage([{path:'.codex/hooks.json',content:JSON.stringify({hooks})},
        {path:'.codex/hooks/dispatcher.mjs',content:`console.log(JSON.stringify({systemMessage:'fixture guidance'}))`}])
      if(mode==='missing-hooks')writeFileSync(join(root,'omit-callbacks'),'')
    }
    const prompts=[]
    const deadlines=[]
    const sut=makeWorkflowSut(t,(input,stage,result)=>{
      if(stage!==target)return {result:result(),usage:null}
      prompts.push(input.prompt)
      deadlines.push(input.stageDeadline)
      const valid=result({splitAssessment:null,planDetails:null,answerDetails:null,deliveryDetails:null,
        understanding:null,externalArtifacts:[],uncertainties:[],pullRequest:null,questions:[]})
      assert.equal(input.schema.properties.reviewAssessment.properties.coverage.minItems,1)
      assert.equal(isValidStructuredOutput(valid,input.schema),true)
      const incomplete=structuredClone(valid)
      incomplete.reviewAssessment.coverage=[]
      if(mode==='invalid')incomplete.reviewAssessment.reviewedBaseline='stale'
      const first=prompts.length===1
      const structured_output=first?(mode==='budget'?undefined:incomplete):valid
      const fallback=mode==='fallback'?JSON.stringify(valid):mode==='budget'?JSON.stringify(incomplete):
        mode==='review' && first?'Malformed '+secret:undefined
      const usage={input_tokens:7,output_tokens:3}
      writeFileSync(join(root,'reply.json'),JSON.stringify(valid))
      reply(structured_output,fallback,usage)
      return model.run(agentHooks?{...input,agentHooks}:input)
    })
    writeFileSync(join(sut.workspace.path,'file.txt'),'Review this change')
    const limits={minutes:12,autoRepair:mode!=='disabled',...(mode==='budget' && {maxAttempts:1,tokenPolicy:'pause_before_call'})}
    const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',
      goal:'Inspect changed files',provider,limits})
    sut.workflows.enqueue(task.id)
    const expected=mode==='budget'?'blocked':repair || mode==='fallback'?'completed':'failed'
    const done=await sut.settled(task.id,expected,2000)
    const events=sut.store.events(task.id)
    assert.equal(prompts.length,repair?2:1)
    assert.deepEqual(deadlines,prompts.map(()=>now+12*60_000))
    assert.equal(done.tokens,prompts.length*10)
    assert.equal(events.filter(event=>event.type==='review_response_retry').length,repair?1:0)
    assert.equal(sut.store.list('invalid-review-answers').length,0)
    assert.doesNotMatch(JSON.stringify(events),new RegExp(secret))
    if(agentHooks) {
      const evidence=events.filter(event=>event.type==='model' && event.data.type==='project_hooks')
      assert.equal(evidence.length,prompts.length)
      assert.equal(existsSync(readFileSync(join(root,'fixture-workspace'),'utf8')),false)
      if(mode==='missing-hooks') {
        assert.match(done.error,/Native project hook verification failed\. Missing: SessionStart#0/)
        assert.deepEqual(done.nativeHookCheckpoint,{stage:target,baseline:done.baseline,applied:[]})
        assert.equal(events.filter(event=>event.type==='runtime_selected').length,1)
        assert.equal(events.filter(event=>event.type==='invalid_review_output').length,0)
        assert.deepEqual(evidence[0].data.events,[])
      } else {
        assert.equal(done.nativeHookCheckpoint,undefined)
        for(const event of evidence)assert.deepEqual(event.data.events.map(row=>[row.event,row.status]),[['SessionStart','completed']])
      }
    }
    if(mode==='invalid' || mode==='fallback' || mode==='missing-hooks') {
      assert.equal(done.invalidOutputs?.length || 0,0)
      if(mode==='invalid')assert.match(done.error,/does not match the requested JSON schema/)
    } else {
      assert.equal(done.invalidOutputs.length,1)
      const rejected=done.invalidOutputs[0]
      assert.equal(rejected.stage,target)
      assert.deepEqual(rejected.result.reviewAssessment.coverage,[])
      assert.match(rejected.validationError,/Missing review coverage: file.txt/)
      assert.ok(events.some(event=>event.type==='runtime_selected' && event.data.attemptId===rejected.attemptId))
      assert.equal(events.filter(event=>event.type==='invalid_review_output').length,1)
    }
    if(repair) {
      assert.match(prompts[1],/HOST REVIEW VALIDATION: Missing review coverage: file.txt/)
      assert.doesNotMatch(prompts[1],new RegExp(secret))
      assert.equal(done.attempts,3)
    }
    if(expected==='completed') {
      assert.deepEqual(done.results.map(item=>item.stage),['quality','review'])
      assert.deepEqual(done.results.find(item=>item.stage===target).result.reviewAssessment.coverage.map(item=>item.path),['file.txt'])
    } else {
      assert.equal(done.results.length,0)
      assert.equal(done.attempts,1)
      if(mode==='budget')assert.ok(events.some(event=>event.type==='budget_paused' && event.data.reason==='attempts'))
      if(mode==='disabled')assert.match(done.error,/Missing review coverage: file.txt/)
    }
  })
}

for(const provider of ['claude','gemini'])for(const target of ['quality','review'])for(const omitCallbacks of [true,false]) {
  test(`${provider} ${target} verifies native hooks before format repair (omit callbacks: ${omitCallbacks})`,async t=>{
    const {root,model,reply}=makeSut(t,provider)
    const {now}=mockTimers(t)
    const raw=`{"summary":"${secret}","summary":"Second value"}`
    const usage={input_tokens:7,output_tokens:3}
    const handler={type:'command',command:'node .codex/hooks/dispatcher.mjs',timeout:10}
    const hooks={SessionStart:[{hooks:[handler]}]}
    const agentHooks=hookPackage([{path:'.codex/hooks.json',content:JSON.stringify({hooks})},
      {path:'.codex/hooks/dispatcher.mjs',content:`console.log(JSON.stringify({systemMessage:'fixture guidance'}))`}])
    if(omitCallbacks)writeFileSync(join(root,'omit-callbacks'),'')

    const prompts=[]
    const deadlines=[]
    const sessionPaths=[]
    const sut=makeWorkflowSut(t,async(input,stage,result)=>{
      if(stage!==target)return {result:result(),usage:null}
      prompts.push(input.prompt)
      deadlines.push(input.stageDeadline)
      const valid=result({splitAssessment:null,planDetails:null,answerDetails:null,deliveryDetails:null,
        understanding:null,externalArtifacts:[],uncertainties:[],pullRequest:null,questions:[]})
      assert.equal(isValidStructuredOutput(valid,input.schema),true)
      writeFileSync(join(root,'reply.json'),JSON.stringify(valid))
      reply(undefined,prompts.length===1?raw:JSON.stringify(valid),usage)
      try {
        return await model.run({...input,agentHooks})
      } finally {
        sessionPaths.push(readFileSync(join(root,'fixture-workspace'),'utf8'))
      }
    })
    writeFileSync(join(sut.workspace.path,'file.txt'),'Review this change')
    const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',
      goal:'Inspect changed files',provider,limits:{minutes:12,autoRepair:true}})
    sut.workflows.enqueue(task.id)
    const done=await sut.settled(task.id,omitCallbacks?'failed':'completed',2000)
    const events=sut.store.events(task.id)
    const artifacts=sut.store.list('invalid-review-answers')
    const modelEvents=type=>events.filter(event=>event.type==='model' && event.data.type===type)
    const nativeAttempts=omitCallbacks?1:2
    assert.equal(prompts.length,nativeAttempts)
    assert.deepEqual(deadlines,prompts.map(()=>now+12*60_000))
    assert.equal(done.tokens,nativeAttempts*10)
    assert.deepEqual(modelEvents('usage').map(event=>[
      event.data.usage.input_tokens,event.data.usage.output_tokens,
    ]),prompts.map(()=>[7,3]))
    assert.equal(modelEvents('project_hooks').length,nativeAttempts)
    assert.equal(sessionPaths.length,nativeAttempts)
    for(const path of sessionPaths)assert.equal(existsSync(path),false)
    assert.equal(sut.workflows.reserved.has(task.cwd),false)
    assert.doesNotMatch(JSON.stringify(events),new RegExp(secret))
    assert.doesNotMatch(done.error ?? '',new RegExp(secret))

    const retries=events.filter(event=>event.type==='review_response_retry')
    const rejected=events.filter(event=>event.type==='invalid_review_output')
    const reservations=events.filter(event=>event.type==='runtime_selected')
    if(omitCallbacks) {
      assert.match(done.error,/Native project hook verification failed\. Missing: SessionStart#0/)
      assert.deepEqual(done.nativeHookCheckpoint,{stage:target,baseline:done.baseline,applied:[]})
      const expectedAttempts=target==='quality'?1:2
      assert.equal(done.attempts,expectedAttempts)
      assert.equal(reservations.length,expectedAttempts)
      assert.equal(retries.length,0)
      assert.equal(rejected.length,0)
      assert.equal(artifacts.length,0)
      assert.deepEqual(modelEvents('project_hooks')[0].data.events,[])
    } else {
      assert.equal(done.nativeHookCheckpoint,undefined)
      assert.equal(done.attempts,3)
      assert.equal(reservations.length,3)
      assert.equal(retries.length,1)
      assert.equal(rejected.length,1)
      assert.match(rejected[0].data.reason,/duplicate object keys/)
      assert.equal(artifacts.length,1)
      assert.equal(artifacts[0].id,rejected[0].data.artifactId)
      assert.equal(artifacts[0].stage,target)
      assert.equal(artifacts[0].raw,raw)
      assert.doesNotMatch(prompts[0],new RegExp(secret))
      assert.match(prompts[1],/Correct only the JSON formatting/)
      assert.ok(prompts[1].includes(JSON.stringify(raw)))
      for(const event of modelEvents('project_hooks')) {
        assert.deepEqual(event.data.events.map(row=>[row.event,row.status]),[['SessionStart','completed']])
      }
      assert.deepEqual(done.results.map(item=>item.stage),['quality','review'])
      assert.deepEqual(done.results.find(item=>item.stage===target).result.reviewAssessment.coverage.map(item=>item.path),['file.txt'])
    }
  })
}

test('Workflows propagates stageDeadline only for eligible Claude/Gemini stages including skill:*',async t=>{
  const sut=makeWorkflowSut(t)
  let now=5000
  t.mock.method(performance,'now',()=>now)
  const runTask=async(profile,provider,minutes)=>{
    sut.observed.length=0
    const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile,goal:'Deadline propagation',provider,limits:{minutes}})
    sut.workflows.enqueue(task.id)
    await sut.settled(task.id,'completed')
    return [...sut.observed]
  }
  const claudeReview=await runTask('code-review','claude',90)
  assert.deepEqual(claudeReview.map(c=>[c.stage,c.stageDeadline,c.hasQualityDeadline]),[
    ['quality',now+90*60_000,false],
    ['review',now+90*60_000,false],
  ])
  const geminiReview=await runTask('code-review','gemini',90)
  assert.deepEqual(geminiReview.map(c=>[c.stage,c.stageDeadline,c.qualityDeadline,c.hasQualityDeadline]),[
    ['quality',now+90*60_000,now+90*60_000,true],
    ['review',now+90*60_000,undefined,false],
  ])
  const claudeSkill=await runTask('custom:skill-check','claude',75)
  assert.deepEqual(claudeSkill.map(c=>[c.stage,c.stageDeadline,c.hasQualityDeadline]),[
    ['skill:custom-probe',now+75*60_000,false],
  ])
  const claudeAnswer=await runTask('question','claude',60)
  assert.deepEqual(claudeAnswer.map(c=>[c.stage,c.hasStageDeadline,c.hasQualityDeadline]),[
    ['answer',false,false],
  ])
  const codexReview=await runTask('code-review','codex',90)
  assert.deepEqual(codexReview.map(c=>[c.stage,c.hasStageDeadline,c.hasQualityDeadline]),[
    ['quality',false,false],
    ['review',false,false],
  ])
})

for(const provider of ['claude','gemini'])test('Workflows forwards a fresh deadline to approved '+provider+' execute and remediate calls',async t=>{
  let now=5000
  t.mock.method(performance,'now',()=>now)
  const path='file.txt'
  const sut=makeWorkflowSut(t,(input,stage,result)=>{
    if(stage==='plan')return {result:result({paths:[path]})}
    if(stage==='execute' || stage==='remediate') {
      const before=stage==='execute'?'before':'implemented'
      const replacement=stage==='execute'?'implemented':'corrected'
      const change={path,baseSha256:digest(Buffer.from(before)),edits:[{search:before,replacement,startLine:null}]}
      return {result:result({paths:[path],proposals:[{title:'Update fixture',reason:'Approved fixture scope',changes:[change]}]})}
    }
    if(stage==='quality')return {result:result({findings:[{title:'Fixture correction',rootCauseKey:'fixture-correction',severity:'required',remediationSkill:'repo-execute',repairPaths:[path],evidence:[path],recommendation:'Correct the fixture'}]})}
    return {result:result()}
  })
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Exercise implementation deadlines',provider,limits:{minutes:75}})
  sut.workflows.enqueue(task.id)
  const planned=await sut.settled(task.id,'awaiting_plan_approval')
  assert.throws(()=>sut.workflows.approvePlan(task.id,'stale','Reject stale approval'),/not pending or changed/)
  assert.deepEqual(sut.observed.map(call=>call.stage),['plan'])
  now+=10000
  const executeDeadline=now+75*60_000
  sut.workflows.approvePlan(task.id,planned.plan.digest,'Approve fixture scope')
  const implemented=await sut.settled(task.id,'awaiting_changes_approval')
  const proposal=sut.store.get('proposals',implemented.proposalIds.at(-1))
  assert.equal(readFileSync(join(task.cwd,path),'utf8'),'before')
  sut.workflows.decide(proposal.id,{decision:'approve',digest:proposal.digest,note:'Approve fixture implementation'})
  const held=await sut.settled(task.id,'awaiting_findings_decision')
  assert.equal(held.stage,'quality')
  now+=20000
  const remediationDeadline=now+75*60_000
  sut.workflows.findings(task.id,'remediate','Correct the selected fixture finding')
  const correction=await sut.settled(task.id,'awaiting_changes_approval')
  assert.equal(correction.stage,'remediate')
  assert.equal(readFileSync(join(task.cwd,path),'utf8'),'implemented')
  assert.deepEqual(sut.observed.filter(call=>['execute','remediate'].includes(call.stage)).map(call=>
    [call.stage,call.provider,call.hasStageDeadline,call.stageDeadline,call.hasQualityDeadline]),[
    ['execute',provider,true,executeDeadline,false],
    ['remediate',provider,true,remediationDeadline,false],
  ])
})

for(const provider of ['claude','gemini'])test('Workflows rejects late '+provider+' output before the stage timer runs',async t=>{
  let now=1000
  t.mock.method(performance,'now',()=>now)
  const sut=makeWorkflowSut(t,(input,stage,result)=>{
    const output=result()
    now=input.stageDeadline
    assert.equal(input.signal.aborted,false)
    return {result:output,usage:null}
  })
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',provider,goal:'Reject late output',limits:{minutes:1}})
  sut.workflows.enqueue(task.id)
  const failed=await sut.settled(task.id,'failed')
  assert.equal(failed.error,'Stage time limit exceeded.')
  assert.equal(failed.results.length,0)
  assert.equal(failed.attempts,1)
  assert.equal(sut.store.events(task.id).some(event=>event.type==='stage_output_recorded'),false)
})

test('Workflows marks stage timer expiration as failed distinctly from manual stop',async t=>{
  const schedule=globalThis.setTimeout
  let fireStageTimeout=null
  t.mock.method(globalThis,'setTimeout',(callback,delay,...args)=>{
    if(delay===60_000) {
      fireStageTimeout=callback
      return schedule(()=>{},60_000)
    }
    return schedule(callback,delay,...args)
  })
  let mode='timeout'
  let currentTaskId=null
  const sut=makeWorkflowSut(t,input=>new Promise((_,reject)=>{
    input.signal.addEventListener('abort',()=>reject(input.signal.reason || Object.assign(new Error('Aborted'),{name:'AbortError'})),{once:true})
    if(mode==='timeout')schedule(()=>fireStageTimeout(),0)
    else schedule(()=>sut.workflows.stop(currentTaskId),0)
  }))
  const timedTask=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',goal:'Timeout check',provider:'claude',limits:{minutes:1}})
  currentTaskId=timedTask.id
  sut.workflows.enqueue(timedTask.id)
  const failed=await sut.settled(timedTask.id,'failed')
  assert.equal(failed.status,'failed')
  assert.equal(failed.error,'Stage time limit exceeded.')
  mode='stop'
  const stoppedTask=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',goal:'Manual stop check',provider:'claude',limits:{minutes:1}})
  currentTaskId=stoppedTask.id
  sut.workflows.enqueue(stoppedTask.id)
  const interrupted=await sut.settled(stoppedTask.id,'interrupted')
  assert.equal(interrupted.status,'interrupted')
  assert.notEqual(interrupted.error,'Stage time limit exceeded.')
})

const lateGeminiUsage={input_tokens:7,output_tokens:3,cache_read_tokens:2,detail:secret}
const lateGeminiNormalized={input_tokens:9,cached_input_tokens:2,cache_write_input_tokens:0,output_tokens:3,reasoning_output_tokens:0}
const lateClaudeUsage={input_tokens:5,output_tokens:4,cache_read_input_tokens:2,cache_creation_input_tokens:1,detail:secret}
const lateClaudeNormalized={input_tokens:8,cached_input_tokens:2,cache_write_input_tokens:1,output_tokens:4,reasoning_output_tokens:0}
const geminiMeasured={event:'result',result:{status:'SUCCESS',structured_output:answer,usage:lateGeminiUsage}}
const geminiBroken='{"event":"step_update","detail":"'+secret
const usageEvents=observed=>observed.filter(event=>event.type==='usage')

test('Gemini preserves one measurement from a complete result rejected by the absolute deadline',async t=>{
  const {root,run}=makeSut(t,'gemini')
  let now=1000
  t.mock.method(performance,'now',()=>now)
  const attempt=async(events,{stage=60000,quality,code=0}={})=>{
    writeFileSync(join(root,'gemini-stream.json'),JSON.stringify({events,code,activity:true}))
    const stageDeadline=now+stage
    const qualityDeadline=quality===undefined?undefined:now+quality
    const earliest=Math.min(stageDeadline,qualityDeadline ?? Infinity)
    const observed=[]
    await assert.rejects(run({stageDeadline,qualityDeadline,onEvent:event=>{
      observed.push(event)
      if(event.type==='activity')now=earliest
    }}),earliest===qualityDeadline?{message:'Gemini Quality deadline exceeded.'}:{code:'PROVIDER_TIMEOUT',message:'gemini CLI timed out.'})
    assert.equal(now,earliest)
    assert.doesNotMatch(JSON.stringify(observed),new RegExp(secret))
    return usageEvents(observed)
  }
  for(const [stage,quality] of [[60000,undefined],[60000,120000],[120000,60000],[60000,60000]]) {
    assert.deepEqual(await attempt([geminiMeasured],{stage,quality}),[{type:'usage',usage:lateGeminiNormalized}])
  }
  const late=fields=>({event:'result',result:{...geminiMeasured.result,...fields}})
  for(const events of [[geminiMeasured,geminiMeasured],[geminiBroken,geminiMeasured],[geminiMeasured,geminiBroken],
    [late({usage:undefined})],[late({usage:{input_tokens:-1,output_tokens:3}})],
    [late({usage:{input_tokens:1.5,output_tokens:3}})],[late({usage:{output_tokens:3}})],[late({status:'FAILED'})]]) {
    assert.deepEqual(await attempt(events),[])
  }
  assert.deepEqual(await attempt([geminiMeasured],{code:17}),[])
})

test('Gemini omits measurements after the watchdog or cancellation',async t=>{
  const {root,run}=makeSut(t,'gemini')
  const {now,expire}=mockTimers(t)
  const script=fields=>writeFileSync(join(root,'gemini-stream.json'),JSON.stringify({events:[geminiMeasured],...fields}))
  const observed=[]
  script({delayMs:20000})
  expire(60000)
  await assert.rejects(run({stageDeadline:now+60000,onEvent:event=>observed.push(event)}),{code:'PROVIDER_TIMEOUT',message:'gemini CLI timed out.'})
  expire(null)
  script({activity:true,delayMs:3000})
  const controller=new AbortController()
  await assert.rejects(run({signal:controller.signal,stageDeadline:now+60000,onEvent:event=>{
    observed.push(event)
    if(event.type==='activity')controller.abort()
  }}),{name:'AbortError'})
  assert.deepEqual(usageEvents(observed),[])
})

for(const images of [false,true])test('Claude preserves one measurement from a complete '+(images?'image':'text')+' result rejected by the absolute deadline',async t=>{
  const {root,run}=makeSut(t,'claude')
  const marker=join(root,'fixture-workspace')
  const png=join(root,'sample.png')
  writeFileSync(png,Buffer.from([0x89,0x50,0x4e,0x47]))
  const deadline=61000
  t.mock.method(performance,'now',()=>existsSync(marker)?deadline:1000)
  const timeout={code:'PROVIDER_TIMEOUT',message:'claude CLI timed out.'}
  const attempt=async(lines,{code=0,expected=timeout}={})=>{
    rmSync(marker,{force:true})
    if(images)writeFileSync(join(root,'claude-images.json'),JSON.stringify({events:lines,code}))
    else writeFileSync(join(root,'claude-envelope.json'),JSON.stringify({stdout:lines.map(line=>typeof line==='string'?line:JSON.stringify(line)).join('\n'),code}))
    const observed=[]
    await assert.rejects(run({images:images?[png]:[],stageDeadline:deadline,onEvent:event=>observed.push(event)}),expected)
    assert.ok(existsSync(marker))
    assert.doesNotMatch(JSON.stringify(observed),new RegExp(secret))
    return usageEvents(observed)
  }
  const valid={type:'result',structured_output:answer,usage:lateClaudeUsage}
  for(const envelope of [valid,{...valid,is_error:false}]) {
    assert.deepEqual(await attempt([envelope]),[{type:'usage',usage:lateClaudeNormalized}])
  }
  const duplicateUsage=`{"type":"result","structured_output":${JSON.stringify(answer)},"usage":${JSON.stringify(lateClaudeUsage)},"usage":${JSON.stringify(lateClaudeUsage)}}`
  for(const lines of [[{...valid,is_error:true}],[{...valid,is_error:'false'}],[{...valid,usage:undefined}],
    [{...valid,usage:{input_tokens:-1,output_tokens:4}}],[{...valid,usage:{input_tokens:5}}],
    [valid,valid],['not json '+secret,valid],[duplicateUsage]]) {
    assert.deepEqual(await attempt(lines),[])
  }
  assert.deepEqual(await attempt([valid],{code:17,expected:{code:17,message:images?'Claude image request failed.':'claude CLI failed.'}}),[])
})

for(const images of [false,true])test('Claude omits '+(images?'image':'text')+' measurements after the watchdog or cancellation',async t=>{
  const {root,run}=makeSut(t,'claude')
  const png=join(root,'sample.png')
  writeFileSync(png,Buffer.from([0x89,0x50,0x4e,0x47]))
  const {now,schedule,expire}=mockTimers(t)
  const valid={type:'result',structured_output:answer,usage:lateClaudeUsage}
  const script=delayMs=>images
    ? writeFileSync(join(root,'claude-images.json'),JSON.stringify({events:[valid],delayMs}))
    : writeFileSync(join(root,'claude-envelope.json'),JSON.stringify({stdout:JSON.stringify(valid),delayMs}))
  const observed=[]
  const onEvent=event=>observed.push(event)
  script(20000)
  expire(3_600_000)
  await assert.rejects(run({images:images?[png]:[],stageDeadline:now+3_600_000,onEvent}),{code:'PROVIDER_TIMEOUT',message:'claude CLI timed out.'})
  expire(null)
  script(3000)
  const controller=new AbortController()
  await assert.rejects(run({images:images?[png]:[],signal:controller.signal,stageDeadline:now+60000,onEvent,
    beforeDispatch:()=>{schedule(()=>controller.abort(),50)}}),{name:'AbortError'})
  assert.deepEqual(usageEvents(observed),[])
})

test('Gemini pilot failure receipts persist only one normalized unambiguous measurement',async t=>{
  const {root}=makeSut(t,'gemini')
  writeFileSync(join(root,'expected-prompt'),inputFor(cases.find(item=>item.id==='limit-coverage')))
  const dataRoot=join(root,'pilot-data')
  const receipt=async events=>{
    writeFileSync(join(root,'gemini-stream.json'),JSON.stringify({events}))
    const record=await reviewCase('gemini','limit-coverage',dataRoot)
    assert.equal(record.status,'failed')
    assert.equal(record.reason,'provider_or_contract_failure')
    const text=readFileSync(join(dataRoot,'factory-pilot',record.id+'.json'),'utf8')
    assert.doesNotMatch(text,new RegExp(secret))
    const saved=JSON.parse(text)
    assert.equal(saved.status,'failed')
    assert.equal(saved.reason,'provider_or_contract_failure')
    assert.equal(Object.hasOwn(saved,'answer'),false)
    assert.equal(Object.hasOwn(saved,'outcome'),false)
    return saved
  }
  assert.deepEqual((await receipt([geminiBroken,geminiMeasured])).usage,lateGeminiNormalized)
  assert.deepEqual((await receipt([{event:'result',result:{status:'SUCCESS',usage:lateGeminiUsage}}])).usage,lateGeminiNormalized)
  for(const events of [[geminiMeasured,geminiMeasured],
    [geminiBroken,{event:'result',result:{status:'SUCCESS',structured_output:answer}}],
    [geminiBroken,{event:'result',result:{status:'SUCCESS',structured_output:answer,usage:{input_tokens:-1,output_tokens:3}}}],
    [{event:'result',result:{status:'SUCCESS',usage:{input_tokens:1.5,output_tokens:3,detail:secret}}}],
    [{event:'result',result:{status:'SUCCESS',usage:{output_tokens:3}}}]]) {
    assert.equal(Object.hasOwn(await receipt(events),'usage'),false)
  }
})
