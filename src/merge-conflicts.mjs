import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {assert,git,digest} from './files.mjs'
import {assertProposalPath} from './proposals.mjs'

// Run merge-ort with a private object store. Never disturb an operator's index.
export function mergePreview(project,ours,theirs) {
  const dir=mkdtempSync(join(tmpdir(),'factory-merge-'))
  try {
    const run=(...args)=>execFileSync('git',['-C',dir,'-c','core.hooksPath=/dev/null',...args],
      {stdio:'pipe',timeout:30000,maxBuffer:2000000,env:{PATH:process.env.PATH,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}})
    const objects=git(project.repository,['rev-parse','--path-format=absolute','--git-path','objects'])
    assert(!/[\r\n]/.test(objects),'Invalid Git object directory.')
    run('init','--bare','--quiet','--object-format='+git(project.repository,['rev-parse','--show-object-format']))
    // Read existing objects without copying history. New virtual merge objects stay private.
    writeFileSync(join(dir,'objects/info/alternates'),objects+'\n',{flag:'wx'})
    let output
    try {run('merge-tree','--write-tree','--name-only','-z',ours,theirs)}
    catch(error){if(error.status!==1)throw error;output=error.stdout}
    assert(output,'No merge conflict between these revisions.')
    const [tree,...rows]=new TextDecoder('utf-8',{fatal:true}).decode(output).split('\0')
    const conflicts=rows.slice(0,rows.indexOf(''))
    const files=git(dir,['diff','--raw','--no-renames','--no-abbrev','-z',ours,tree]).split('\0')
    assert(conflicts.length && files.length<=101,'Select a bounded merge with at most 50 files.')
    const paths=[],clean=[],inputs=[]
    let bytes=0
    for(let i=0;i<files.length-1;i+=2){
      const path=files[i+1]
      const match=/^:(100644|100755|000000) (100644|100755) [a-f0-9]+ ([a-f0-9]+) [AM]$/.exec(files[i])
      assert(match && (match[1]===match[2] || match[1]==='000000' && match[2]==='100644'),'Unsupported deletion, mode or file type in merge.')
      assertProposalPath(project,'workspace',path,[path])
      const data=run('cat-file','blob',match[3])
      bytes+=data.length
      assert(bytes<=512000 && !data.includes(0),'Binary or large merge requires manual resolution.')
      const content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)
      paths.push(path)
      if(conflicts.includes(path)){
        assert(/^<<<<<<< /m.test(content) && /^>>>>>>> /m.test(content),'Only textual conflicts are supported.')
        inputs.push({path,content})
      } else clean.push({path,content})
    }
    assert(inputs.length===conflicts.length && JSON.stringify(inputs).length<64000,'Unsupported or oversized merge conflicts.')
    return {ours,theirs,paths,conflicts,inputs,clean,digest:digest({ours,theirs,inputs,clean})}
  } finally {rmSync(dir,{recursive:true,force:true})}
}

export function validateResolution(merge,proposals){
  const changes=proposals.flatMap(p=>p.changes)
  assert(proposals.length===1 && changes.length===merge.paths.length &&
    merge.paths.every(path=>changes.some(change=>change.path===path)) &&
    changes.every(change=>typeof change.after==='string' && !/^(?:<{7}|={7}|>{7}|\|{7})(?: |$)/m.test(change.after)) &&
    merge.clean.every(file=>changes.some(change=>change.path===file.path && change.after===file.content)),
    'Resolve all conflicts together, preserve clean changes and remove conflict markers.')
}
