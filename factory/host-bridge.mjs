// Host commands are data for the operator's MCP client. Never execute them in the guest.
import {join,dirname} from 'node:path/posix'
import {userInfo} from 'node:os'

export function hostTarget(kind,value,user=userInfo().username){
  if(typeof user!=='string' || !/^[a-z_][a-z0-9_-]{0,31}$/.test(user) || user==='root')
    throw Error('Select a regular Linux user.')
  if(typeof value!=='string')throw Error('Missing host target.')
  if(kind==='wsl' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value))return {user,distribution:value}
  if(kind==='mac' && /^[1-9][0-9]{3,4}$/.test(value) && Number(value)>=1024 && Number(value)<=65535)
    return {user,port:value}
  throw Error('Invalid WSL distribution or local SSH port.')
}

// SSH joins remote arguments into a shell command. Keep the whole path literal.
export function checkHostDirectory(data){
  if(typeof data!=='string' || !/^\/[a-zA-Z0-9._/-]+$/.test(data) || data!==join(data))
    throw Error('Use a Linux data directory with a simple absolute path.')
}

export function hostConnection(kind,target,name,launcher){
  if(typeof name!=='string' || !/^engineer-factory-[0-9a-f]{16}$/.test(name))throw Error('Invalid client.')
  if(!target || typeof target.user!=='string')throw Error('Missing Linux user.')
  const {user,distribution,port}=hostTarget(kind,kind==='wsl'?target.distribution:target.port,target.user)
  checkHostDirectory(dirname(launcher))
  if(launcher!==join(dirname(launcher),'mcp') || !launcher.endsWith('/clients/'+name+'/mcp'))
    throw Error('Invalid client launcher.')
  const connection=kind==='wsl'
    ? {command:'wsl.exe',args:['--distribution',distribution,'--user',user,'--cd','~','--exec',launcher]}
    : {command:'/usr/bin/ssh',args:['-F','/dev/null','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
        '-o','ForwardAgent=no','-o','ClearAllForwardings=yes','-o','ConnectTimeout=8',
        '-p',port,user+'@127.0.0.1',launcher]}
  return {mcpServers:{[name]:connection}}
}
