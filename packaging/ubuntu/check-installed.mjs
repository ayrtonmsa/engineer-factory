// Run through node --input-type=module - inside the disposable installed product.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync,lstatSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const read = path => JSON.parse(readFileSync(path,'utf8'))

export function compareInstalled({version,sessionVersion,self,selection,launcher,grant,scope,serverVersion,onboard,catalog,capabilities},previous,phase='cold') {
  assert.match(version,/^\d+\.\d+\.\d+(?:-alpha\.\d+)?$/)
  assert.equal(sessionVersion,version,'Installed service version mismatch')
  assert.equal(serverVersion,version,'MCP version mismatch')
  const required=['capabilities','diagnose','revise_plan','answer','evidence','budget','resume'].map(name=>'factory_'+name)
  assert.ok(Array.isArray(catalog) && catalog.includes('factory_onboard'),'Missing administrative onboarding')
  // A previous installation may have the complete original seven-tool catalog.
  if(phase!=='before' || catalog.includes('factory_change_model'))required.push('factory_change_model')
  // The previous package can predate recovery even when both payload versions match.
  const legacy=phase==='before' && !required.some(name=>catalog.includes(name))
  if(!legacy){
    assert.ok(required.every(name=>catalog.includes(name)),'Incomplete administrative MCP catalog')
    assert.ok(capabilities && !capabilities.isError && Array.isArray(capabilities.content),'Capabilities handshake failed')
    const report=JSON.parse(capabilities.content[0].text)
    assert.equal(report.compatible,true)
    assert.equal(report.administrativeRevision,1)
    assert.equal(report.mcpVersion,version)
    assert.equal(report.serviceVersion,version)
    assert.ok(Array.isArray(report.recovery) && required.every(name=>report.recovery.includes(name)))
  }
  assert.equal(self.registered,true)
  assert.equal(self.ready,true)
  assert.deepEqual(self.missing,[])
  assert.ok(typeof self.projectId==='string' && self.projectId.length>0)
  assert.ok(Array.isArray(self.skills) && self.skills.length>=6 && new Set(self.skills).size===self.skills.length)
  assert.match(self.revision,/^[a-f0-9]{64}$/)
  assert.deepEqual(selection,{defaultProvider:'gemini',routed:false})
  assert.equal(grant.active,true);assert.equal(grant.kind,'manual')
  assert.match(grant.name,/^engineer-factory-[a-f0-9]{16}$/)
  assert.equal(launcher.name,grant.name)
  assert.match(launcher.hash,/^[a-f0-9]{64}$/)
  assert.ok(launcher.inode && launcher.device && launcher.created)
  assert.deepEqual(scope,[self.projectId])
  assert.ok(onboard && !onboard.isError && Array.isArray(onboard.content))
  const payload=JSON.parse(onboard.content[0].text)
  assert.deepEqual(payload.projects.map(project=>project.id),[self.projectId])
  const state={projectId:self.projectId,skills:[...self.skills].sort(),revision:self.revision,selection,launcher,grant,scope}
  if(previous!==undefined)assert.deepEqual(state,previous,'Installed synthetic state changed')
  return state
}

export async function checkInstalled(phase,io,packageVersion) {
  assert.ok(['cold','before','after'].includes(phase))
  assert.match(packageVersion,/^\d+\.\d+\.\d+(?:~alpha\.\d+)?$/)
  const expectedVersion=packageVersion.replace('~','-')
  const first=phase!=='after'
  const previous=first?undefined:io.marker()
  if(!first)assert.ok(previous?.launcher?.name,'Missing upgrade marker')
  const version=io.version()
  assert.equal(version,expectedVersion,'Installed application version mismatch')
  const self=io.command('factory.self-status')
  assert.equal(self.ready,true)
  if(first){
    assert.match(io.command('project.example-preview').digest,/^[a-f0-9]{64}$/)
    io.select()
  }
  const selection=io.command('factory.selection')
  const name=first?await io.create(self.projectId):previous.launcher.name
  assert.match(name,/^engineer-factory-[a-f0-9]{16}$/)
  const connection=io.connection(name)
  if(!first)assert.deepEqual(connection.launcher,previous.launcher,'Original launcher changed')
  const {serverVersion,onboard,catalog,capabilities}=await io.probe(name)
  const state=compareInstalled({version,sessionVersion:io.sessionVersion(),self,selection,...connection,serverVersion,onboard,catalog,capabilities},previous,phase)
  if(phase==='before')io.save(state)
  return state
}

function guest() {
  const data=process.env.ENGINEER_FACTORY_DATA
  assert.equal(data,'/home/ubuntu/desktop')
  assert.equal(process.cwd(),'/opt/engineer-factory')
  assert.notEqual(process.getuid(),0)
  const marker=join(data,'upgrade-fixture.json')
  const dir=name=>join(data,'clients',name)
  const command=(name,...args)=>JSON.parse(execFileSync(process.execPath,['factory/cli.mjs',name,...args],{
    timeout:30000,maxBuffer:1024*1024,encoding:'utf8',stdio:['ignore','pipe','ignore']
  }))
  return {
    command,version:()=>read('package.json').version,sessionVersion:()=>read(join(data,'session.json')).version,
    marker:()=>read(marker),save:state=>writeFileSync(marker,JSON.stringify(state),{flag:'wx',mode:0o600}),
    select(){
      const choice=join(data,'fixture-choice.json')
      writeFileSync(choice,JSON.stringify({provider:'gemini',onlyIfUnrouted:true}),{flag:'wx',mode:0o600})
      command('factory.provider',choice)
    },
    async create(projectId){
      const {createClient,connectClient}=await import('./factory/client-setup.mjs')
      const name=createClient(data,'manual')
      await connectClient(data,name,{})
      writeFileSync(join(dir(name),'projects.json'),JSON.stringify([projectId]))
      return name
    },
    connection(name){
      const path=join(dir(name),'mcp'),stat=lstatSync(path,{bigint:true})
      assert.equal(realpathSync(path),path);assert.ok(stat.isFile())
      assert.equal(Number(stat.mode&0o777n),0o700)
      return {launcher:{name,hash:hash(readFileSync(path)),inode:String(stat.ino),device:String(stat.dev),created:String(stat.ctimeNs)},
        grant:read(join(dir(name),'grant.json')),scope:read(join(dir(name),'projects.json'))}
    },
    async probe(name){
      const client=new Client({name:'check-installed',version:'1.0.0'})
      try{
        await client.connect(new StdioClientTransport({command:join(dir(name),'mcp'),stderr:'ignore'}),{timeout:12000})
        const onboard=await client.callTool({name:'factory_onboard',arguments:{}},undefined,{timeout:12000})
        const catalog=(await client.listTools({}, {timeout:12000})).tools.map(tool=>tool.name)
        const capabilities=catalog.includes('factory_capabilities')
          ? await client.callTool({name:'factory_capabilities',arguments:{}},undefined,{timeout:12000})
          : undefined
        return {serverVersion:client.getServerVersion()?.version,onboard,catalog,capabilities}
      }finally{await client.close()}
    }
  }
}

if(process.argv[1]==='-'){
  try{
    await checkInstalled(process.argv[2],guest(),process.argv[3])
    console.log('Installed service, synthetic state and MCP scope verified')
  }catch{
    console.error('Installed service, state or MCP verification failed')
    process.exitCode=1
  }
}
