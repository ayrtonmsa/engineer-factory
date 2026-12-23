import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

export function installFixtureCli(t,provider,root) {
  const bin = join(root,'bin')
  mkdirSync(bin)
  const home = join(root,'home')
  mkdirSync(join(home,'.claude'),{recursive:true})
  writeFileSync(join(home,'.claude','.credentials.json'),JSON.stringify({claudeAiOauth:{accessToken:'synthetic-access'}}))
  for (const [key,value] of Object.entries({HOME:home,PATH:bin+':/usr/bin:/bin',ANTHROPIC_API_KEY:'synthetic',GEMINI_API_KEY:'synthetic',AGY_ADC_AUTH:'true'})) {
    const old = process.env[key]
    process.env[key] = value
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old})
  }
  const record = join(root,'calls')
  const cli = provider==='claude'?'claude':'agy'
  writeFileSync(join(bin,cli),'#!'+process.execPath+'\n'+`
    const fs=require('node:fs')
    const args=process.argv.slice(2)
    if(process.env.ANTHROPIC_API_KEY || process.env.GEMINI_API_KEY || process.env.AGY_ADC_AUTH)process.exit(2)
    fs.appendFileSync(${JSON.stringify(record)},JSON.stringify(args)+'\\n')
    if(args.includes('--version'))console.log('test cli 1')
    else if(args.includes('status'))console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty'}))
    else if(args.includes('usage'))console.log(JSON.stringify({status:'SUCCESS',command:{name:'usage'},response:fs.existsSync(${JSON.stringify(join(root,'quota.txt'))})?fs.readFileSync(${JSON.stringify(join(root,'quota.txt'))},'utf8'):'Gemini Models\\tWeekly Limit Remaining\\t70%\\nGemini Models\\tFive Hour Limit Remaining\\t80%'}))
    else {
      const input=fs.readFileSync(0,'utf8')
      const answerPath=${JSON.stringify(join(root,'reply.json'))}
      const scripted=fs.existsSync(answerPath)
      const answer=scripted?JSON.parse(fs.readFileSync(answerPath,'utf8')):{message:'Synthetic answer',tasks:[]}
      const settings=JSON.parse(args[args.indexOf('--settings')+1])
      const gemini=process.argv[1].endsWith('agy')
      const failurePath=${JSON.stringify(join(root,'gemini-failure.json'))}
      if(gemini && fs.existsSync(failurePath)) {
        const {code,chunks}=JSON.parse(fs.readFileSync(failurePath,'utf8'))
        process.exitCode=code
        const writeChunk=index=>{
          if(index===chunks.length)return
          process.stderr.write(chunks[index],()=>setTimeout(writeChunk,10,index+1))
        }
        writeChunk(0)
        return
      }
      fs.writeFileSync(${JSON.stringify(join(root,'fixture-workspace'))},process.cwd())
      const mcpCallsPath=${JSON.stringify(join(root,'mcp-calls.json'))}
      if(fs.existsSync(mcpCallsPath)) {
        const configPath=gemini?'.agents/plugins/factory/mcp_config.json':args[args.indexOf('--mcp-config')+1]
        const server=Object.values(JSON.parse(fs.readFileSync(configPath,'utf8')).mcpServers)[0]
        const requests=[
          {jsonrpc:'2.0',id:0,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}}},
          {jsonrpc:'2.0',method:'notifications/initialized'},
          ...JSON.parse(fs.readFileSync(mcpCallsPath,'utf8')).map((params,index)=>({jsonrpc:'2.0',id:index+1,method:'tools/call',params}))
        ]
        const replies=require('node:child_process').execFileSync(server.command,server.args,{input:requests.map(request=>JSON.stringify(request)+'\\n').join(''),encoding:'utf8'})
        fs.writeFileSync(${JSON.stringify(join(root,'mcp-replies.jsonl'))},replies)
      }
      const hooks=gemini && fs.existsSync('.agents/hooks.json')?JSON.parse(fs.readFileSync('.agents/hooks.json'))['factory-project']:settings.hooks
      if(hooks && !fs.existsSync(${JSON.stringify(join(root,'omit-callbacks'))})) {
        const run=require('node:child_process').execSync
        for(const event of ['SessionStart',gemini?'PreInvocation':'UserPromptSubmit','Stop']) {
          for(const group of hooks[event]||[]) {
            const handler=gemini?group:group.hooks[0]
            const payload=gemini?{hookEventName:event,conversationId:'fixture',invocationNum:0,lastUserInput:'Synthetic prompt'}:{hook_event_name:event,session_id:'fixture',source:'startup',prompt:'Synthetic prompt'}
            const output=JSON.parse(run(handler.command,{input:JSON.stringify(payload),encoding:'utf8'}))
            if(gemini && event==='PreInvocation' && output.injectSteps?.[0]?.systemMessage.systemMessage!=='fixture guidance')process.exit(4)
          }
        }
      }
      if(!gemini && args.includes('--input-format')) {
        const imagesScriptPath=${JSON.stringify(join(root,'claude-images.json'))}
        if(fs.existsSync(imagesScriptPath)) {
          const {events=[],code=0,delayMs=0,ignoreTerm=false}=JSON.parse(fs.readFileSync(imagesScriptPath,'utf8'))
          if(ignoreTerm)process.on('SIGTERM',()=>fs.writeFileSync(imagesScriptPath+'.term','received'))
          for(const event of events)console.log(typeof event==='string'?event:JSON.stringify(event))
          if(ignoreTerm)fs.writeFileSync(imagesScriptPath+'.ready','ready')
          process.exitCode=code
          if(delayMs)setTimeout(()=>{},delayMs)
          return
        }
        const [text,...images]=JSON.parse(input).message.content
        if(text.text!=='Synthetic prompt'||images.length!==3||images.some(image=>image.type!=='image'||image.source.type!=='base64'))process.exit(5)
        fs.writeFileSync(${JSON.stringify(join(root,'fixture-images'))},JSON.stringify(images.map(({source})=>source)))
        console.log(JSON.stringify({type:'result',structured_output:answer}))
      } else if(args.includes('--input-format')){
        if(scripted?!JSON.parse(input).message.content.includes('CHECKOUT EVIDENCE'):JSON.parse(input).message.content!==(fs.existsSync(${JSON.stringify(join(root,'expected-prompt'))})?fs.readFileSync(${JSON.stringify(join(root,'expected-prompt'))},'utf8'):'Synthetic prompt'))process.exit(3)
        const streamPath=${JSON.stringify(join(root,'gemini-stream.json'))}
        if(gemini && fs.existsSync(streamPath)) {
          const {result,events,code=0,delayMs=0,activity=false,ignoreTerm=false}=JSON.parse(fs.readFileSync(streamPath,'utf8'))
          if(ignoreTerm)process.on('SIGTERM',()=>fs.writeFileSync(streamPath+'.term','received'))
          for(const event of events ?? [{event:'result',result}])console.log(typeof event==='string'?event:JSON.stringify(event))
          if(activity)console.log(JSON.stringify({event:'step_update',step_update:{step_type:'tool',state:'DONE',tool_info:{name:'call_mcp_tool'}}}))
          process.exitCode=code
          if(delayMs)setTimeout(()=>{},delayMs)
          return
        }
        const usagePath=${JSON.stringify(join(root,'gemini-usage.json'))}
        const usage=fs.existsSync(usagePath)?JSON.parse(fs.readFileSync(usagePath,'utf8')):undefined
        console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'Intermediate progress\\nFinal answer',structured_output:answer,usage}}))
      } else {
        const envelopePath=${JSON.stringify(join(root,'claude-envelope.json'))}
        if(fs.existsSync(envelopePath)) {
          const {stdout='',code=0,delayMs=0}=JSON.parse(fs.readFileSync(envelopePath,'utf8'))
          process.stdout.write(stdout)
          process.exitCode=code
          if(delayMs)setTimeout(()=>{},delayMs)
          return
        }
        if(scripted?!input.includes('CHECKOUT EVIDENCE'):input!=='Synthetic prompt')process.exit(3)
        console.log(JSON.stringify({structured_output:answer,modelUsage:{'claude-haiku-fixture':{outputTokens:3},'claude-main-fixture':{outputTokens:40}}}))
      }
    }`,{mode:0o700})
  return record
}
