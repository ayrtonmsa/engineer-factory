// Standalone on the native Windows and Mac runners. No client, profile or login required.
import test from 'node:test'
import assert from 'node:assert/strict'
import {hostConnection} from '../factory/host-bridge.mjs'
import {parseConnection,manualFields} from '../scripts/connect-host.mjs'
import {installWsl} from '../scripts/install-wsl.mjs'

for(const platform of ['win32','darwin'])test('portable guest paths for '+platform,()=>{
  const name='engineer-factory-0123456789abcdef'
  const path='/home/operator/.local/share/engineer-factory/desktop/clients/'+name+'/mcp'
  const wsl=platform==='win32'
  const config=hostConnection(wsl?'wsl':'mac',{user:'operator',distribution:'Ubuntu-24.04',port:'2222'},name,path)
  const entry=parseConnection(config,platform,'C:\\Windows')
  assert.equal(entry.args.at(-1),path)
  assert.equal(manualFields(entry).split('\n')[0],name)
  assert.equal(entry.command,wsl?'C:\\Windows\\System32\\wsl.exe':'/usr/bin/ssh')
  assert.throws(()=>installWsl([],{platform}),/Windows|distribution/)
})
