import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { assert, digest, git, id, safePath } from './files.mjs'
import { snapshot } from './projects.mjs'

const exec=promisify(execFile)
const root='.codex/skills/repo-agent-context/'
export function contextRecipe(frozen) {
  const script=frozen.files.find(file=>file.path===root+'scripts/build-context.mjs')
  if (!script || !frozen.files.some(f=>f.path===root+'SKILL.md' && f.content.trim())) return null
  return {digest:digest([frozen.digest,script.content]),script}
}

// Project builders receive a source-only view of the requested checkout, including
// untracked non-ignored source. Keep local configuration, Git metadata and dependencies out.
function copySources(cwd,view) {
  const names=git(cwd,['ls-files','--cached','--others','--exclude-standard','-z']).split('\0').filter(Boolean)
  let count=0, bytes=0
  for (const name of new Set(names)) {
    const parts=name.split('/')
    if (parts.some(part=>part.startsWith('.') && !['.github','.codex'].includes(part) ||
        ['node_modules','dist','build','coverage','preservation','credentials','auth.json','credentials.json','secrets.json','config.toml'].includes(part))) continue
    if (!/\.(?:[cm]?[jt]sx?|json|md|prisma|py|go|rs|java|kt|swift|dart|rb|php|css|html|sql|ya?ml)$/i.test(name)) continue
    const path=join(cwd,name)
    if (!existsSync(path) || !lstatSync(path).isFile()) continue
    const source=safePath(cwd,name),stat=lstatSync(source)
    bytes+=stat.size
    assert(++count<=50000 && bytes<=256*1024*1024,'O checkout excede os limites de geração de contexto.')
    const destination=join(view,name)
    mkdirSync(dirname(destination),{recursive:true})
    copyFileSync(source,destination,constants.COPYFILE_FICLONE)
  }
  return count
}

export async function buildAgentContext(store,projects,input) {
  const project=store.get('projects',input.projectId)
  const cwd=input.workspaceId ? projects.assertWorkspace(project.id,input.workspaceId).path : project.repository
  const frozen=snapshot(project),recipe=contextRecipe(frozen)
  assert(recipe && input.digest===recipe.digest,'Confira novamente o gerador de contexto na fonte de instruções.')
  const temp=mkdtempSync(join(tmpdir(),'factory-context-'))
  try {
    const view=join(temp,'source'),builder=join(temp,'builder.mjs')
    mkdirSync(view)
    const sourceCount=copySources(cwd,view)
    writeFileSync(builder,recipe.script.content)
    const driver=fileURLToPath(new URL('./context-builder-driver.mjs',import.meta.url))
    const slug=basename(project.repository).toLowerCase().replace(/[^a-z0-9_-]+/g,'-').slice(0,80) || 'project'
    const args=['--unshare-all','--new-session','--die-with-parent','--clearenv','--dev','/dev',
      '--ro-bind-try','/lib','/lib','--ro-bind-try','/lib64','/lib64','--ro-bind','/usr/lib','/usr/lib',
      '--ro-bind',process.execPath,'/node','--ro-bind',view,'/workspace','--ro-bind',builder,'/builder.mjs',
      '--ro-bind',driver,'/driver.mjs','--size',String(32*1024*1024),'--tmpfs','/tmp','--remount-ro','/',
      '--chdir','/workspace','--','/node','/driver.mjs',slug]
    let output
    try { output=(await exec('bwrap',args,{timeout:40000,killSignal:'SIGKILL',maxBuffer:64*1024*1024})).stdout }
    catch { throw Error('Falha ao gerar contexto isolado. Confira Bubblewrap, os limites e o contrato de saída do script.') }
    const artifacts=JSON.parse(output),runId=id()
    const base=join(store.root,'agent-context')
    mkdirSync(base,{recursive:true,mode:0o700})
    const staging=mkdtempSync(join(base,'.pending-')),directory=join(base,runId)
    try {
      const files=artifacts.map(({name,content})=>{
        writeFileSync(safePath(staging,name),content,{flag:'wx',mode:0o600})
        return {name,digest:digest(content)}
      })
      renameSync(staging,directory)
      return {directory,files,sourceCount,projectId:project.id,workspaceId:input.workspaceId||null,instructionDigest:frozen.digest,recipeDigest:recipe.digest}
    } finally { rmSync(staging,{recursive:true,force:true}) }
  } finally { rmSync(temp,{recursive:true,force:true}) }
}
