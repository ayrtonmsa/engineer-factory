import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchGit } from '../src/files.mjs'

function makeSut(failure) {
  const calls=[]
  return {calls,run:()=>fetchGit('/fixture',['fetch','origin'],{},async (...args)=>{calls.push(args);if(failure)throw failure;return {stdout:''}})}
}

test('remote fetch has a separate bounded timeout and disables interactive prompts',async()=>{
  const sut=makeSut()
  await sut.run()
  const [command,args,options]=sut.calls[0]
  assert.equal(command,'git');assert.deepEqual(args,['-C','/fixture','fetch','origin'])
  assert.equal(options.timeout,180000);assert.equal(options.env.GIT_TERMINAL_PROMPT,'0')
})

test('remote fetch timeout explains recovery without exposing subprocess output',async()=>{
  const sut=makeSut({killed:true,stderr:'private diagnostic'})
  await assert.rejects(sut.run(),error=>/excedeu 3 minutos/.test(error.message)&&!/private/.test(error.message))
})

test('remote fetch failure does not misreport an authentication error as a timeout',async()=>{
  const sut=makeSut({code:128,stderr:'credential-bearing diagnostic'})
  await assert.rejects(sut.run(),error=>/acesso Git/.test(error.message)&&!/minutos|credential/.test(error.message))
})

test('fetch progress emits only recognized phases and percentages from split stderr chunks',async()=>{
  const { EventEmitter } = await import('node:events')
  const events=[],stderr=new EventEmitter()
  const run=()=>{
    const promise=new Promise(resolve=>setImmediate(()=>{
      stderr.emit('data','credential-bearing URL\nReceiving obj')
      stderr.emit('data','ects:  42% (42/100)\rResolving deltas: 100% (10/10)\n')
      stderr.emit('data','remote: secret token\nReceiving objects: 999%\n')
      resolve({stdout:''})
    }))
    promise.child={stderr};return promise
  }
  await fetchGit('/fixture',['fetch'],{},run,value=>events.push(value))
  assert.deepEqual(events,[{phase:'receiving',percent:42},{phase:'resolving',percent:100}])
})
