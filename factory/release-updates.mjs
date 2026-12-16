// Only the desktop updater talks to the public release feed. Never use account credentials.
import {createHash} from 'node:crypto'
import {createWriteStream} from 'node:fs'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {pipeline} from 'node:stream/promises'
import {Transform} from 'node:stream'
import assert from 'node:assert/strict'

const repo='ayrtonmsa/engineer-factory'
const feed='https://api.github.com/repos/'+repo+'/releases/latest'
const maxDownload=1024*1024*1024
const releasePattern=/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/

export function architecture(cpu=process.arch){
  assert(['x64','arm64'].includes(cpu))
  return cpu==='x64'?'amd64':'arm64'
}

function newer(version,installed){
  const [base,preview]=installed.split('-')
  assert(releasePattern.test(version) && releasePattern.test(base))
  const parts=version.split('.').map(Number)
  const current=base.split('.').map(Number)
  for(let i=0;i<3;i++)if(parts[i]!==current[i])return parts[i]>current[i]
  return Boolean(preview)
}

export function selectRelease(release,installed,arch=architecture()){
  assert(release.draft===false && release.prerelease===false && /^v/.test(release.tag_name))
  const version=release.tag_name.slice(1)
  if(!newer(version,installed))return null
  assert(['amd64','arm64'].includes(arch))
  const name='engineer-factory_'+version+'_'+arch+'.deb'
  const matches=release.assets.filter(asset=>asset.name===name)
  assert.equal(matches.length,1)
  const [asset]=matches
  const url='https://github.com/'+repo+'/releases/download/v'+version+'/'+name
  assert(asset.browser_download_url===url && asset.state==='uploaded')
  assert(Number.isSafeInteger(asset.size) && asset.size>0 && asset.size<=maxDownload)
  assert(/^sha256:[0-9a-f]{64}$/.test(asset.digest))
  const notes=String(release.body??'').slice(0,3000).replace(/[\x00-\x09\x0b-\x1f\u202a-\u202e\u2066-\u2069]/g,' ')
  return {version,arch,name,url,sha:asset.digest.slice(7),size:asset.size,notes}
}

function options(signal){
  return {redirect:'manual',credentials:'omit',signal,headers:{'User-Agent':'Engineer-Factory-Updater'}}
}

export async function latest(installed,request=fetch){
  const response=await request(feed,options(AbortSignal.timeout(12000)))
  assert.equal(response.status,200)
  const chunks=[]
  let bytes=0
  for await(const chunk of response.body){
    bytes+=chunk.byteLength
    assert(bytes<=2*1024*1024)
    chunks.push(chunk)
  }
  return selectRelease(JSON.parse(Buffer.concat(chunks).toString()),installed)
}

export async function downloadRelease(release,parent,request=fetch){
  const {version,arch,name,url,size,sha}=release
  assert(releasePattern.test(version) && ['amd64','arm64'].includes(arch))
  assert.equal(name,'engineer-factory_'+version+'_'+arch+'.deb')
  assert.equal(url,'https://github.com/'+repo+'/releases/download/v'+version+'/'+name)
  assert(Number.isSafeInteger(size) && size>0 && size<=maxDownload && /^[a-f0-9]{64}$/.test(sha))
  const init=options(AbortSignal.timeout(300000))
  let res=await request(url,init)
  if([301,302,303,307,308].includes(res.status)){
    await res.body?.cancel()
    const target=new URL(res.headers.get('location'))
    assert(target.origin==='https://release-assets.githubusercontent.com' && !target.username && !target.password)
    res=await request(target.href,init)
  }
  assert.equal(res.status,200)
  const dir=await mkdtemp(join(parent,'Factory-Download-'))
  const file=join(dir,name)
  try{
    const hash=createHash('sha256')
    let bytes=0
    const meter=new Transform({transform(chunk,encoding,done){
      bytes+=chunk.length
      if(bytes>size)return done(Error('Download exceeded declared size.'))
      hash.update(chunk)
      done(null,chunk)
    }})
    await pipeline(res.body,meter,createWriteStream(file,{mode:0o600,flags:'wx'}))
    assert.equal(bytes,size)
    assert.equal(hash.digest('hex'),sha)
    return file
  }catch(error){
    await rm(dir,{recursive:true,force:true})
    throw error
  }
}

export function due(settings,now=Date.now()){
  return settings?.enabled===true && Number.isSafeInteger(settings.lastCheck) &&
    now-settings.lastCheck>=86400000
}
