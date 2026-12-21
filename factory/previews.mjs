import {createServer} from 'node:http'
import {createReadStream,realpathSync,statSync} from 'node:fs'
import {extname} from 'node:path'
import {id,assert,safePath,inside} from '../src/files.mjs'

const formats={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.ico':'image/x-icon','.svg':'image/svg+xml','.woff2':'font/woff2','.json':'application/json'}
export class StaticPreviews{
  constructor(store){this.store=store;this.active=new Map()}
  list(){return [...this.active.values()].map(p=>p.view)}
  async start(input){
    const workspace=this.store.get('workspaces',input.workspaceId)
    assert(input.approveTestData===true&&['dist','build'].includes(input.directory),'Confirme os dados de teste e a pasta de build.')
    const root=safePath(realpathSync(workspace.path),input.directory)
    assert(statSync(safePath(root,'index.html')).isFile(),'Build estático indisponível.')
    const key=id()
    const server=createServer((req,res)=>{
      res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff')
      res.setHeader('Referrer-Policy','no-referrer')
      // A preview must not read a user's services, register workers or send data externally.
      res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self'; form-action 'none'; worker-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:")
      try{
        assert(req.headers.host==='127.0.0.1:'+server.address().port&&['GET','HEAD'].includes(req.method),'Invalid request')
        const path=decodeURIComponent(new URL(req.url,'http://localhost').pathname).slice(1)||'index.html'
        assert(!path.split('/').some(p=>p.startsWith('.')||/^(?:credentials|auth)\.json$/i.test(p)),'Protected path')
        const file=safePath(root,path),type=formats[extname(file)]
        assert(type&&inside(root,realpathSync(file))&&statSync(file).isFile(),'Unavailable')
        res.setHeader('Content-Type',type)
        if(req.method==='HEAD'){res.end();return}
        createReadStream(file).on('error',()=>res.destroy()).pipe(res)
      }catch{res.writeHead(404);res.end()}
    })
    await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok))
    const view={id:key,workspaceId:workspace.id,directory:input.directory,url:'http://127.0.0.1:'+server.address().port}
    this.active.set(key,{server,view});return view
  }
  stop(key){const owned=this.active.get(key);assert(owned,'Preview indisponível.');owned.server.close();owned.server.closeAllConnections();this.active.delete(key);return {id:key,stopped:true}}
  close(){for(const key of this.active.keys())this.stop(key)}
}
