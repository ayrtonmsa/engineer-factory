import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, lstatSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, digest, safePath } from './files.mjs'
import { snapshot } from './projects.mjs'

export function calculatorRecipe(frozen,skill) {
  const root = '.codex/skills/'+skill+'/'
  const descriptor = frozen.files.find(file => file.path === root+'calculator.json')
  if (!descriptor || !frozen.files.some(file => file.path === root+'SKILL.md' && file.content.trim())) return null
  const script = frozen.files.find(file => file.path === root+'calculate.cjs')
  const spec = JSON.parse(descriptor.content)
  assert(script && spec.version === 1 && Array.isArray(spec.sources) && spec.sources.length <= 20 &&
    spec.sources.every(path=>typeof path === 'string') && Array.isArray(spec.fields) && spec.fields.length <= 8 &&
    spec.fields.every(name=>typeof name === 'string' && /^[A-Za-z]\w*$/.test(name)), 'Invalid frozen calculator recipe.')
  return {spec,script:script.content,digest:digest([frozen.digest,descriptor.digest,script.digest])}
}

// The calculator receives selected source bytes on stdin. Only the Node binary,
// runtime libraries and the frozen script are mounted in its private namespace.
export async function calculateSkill(store,projects,input) {
  assert(/^repo-[a-z0-9-]+$/.test(input.skill),'Select a project skill.')
  const project = store.get('projects',input.projectId)
  const cwd = input.workspaceId ? projects.assertWorkspace(project.id,input.workspaceId).path : project.repository
  const frozen = snapshot(project)
  const recipe = calculatorRecipe(frozen,input.skill)
  assert(recipe && input.digest === recipe.digest,'Resolve the current calculator and its instruction digest first.')
  assert(input.inputs && typeof input.inputs === 'object' && !Array.isArray(input.inputs) &&
    Buffer.byteLength(JSON.stringify(input.inputs)) <= 32_000,'Supply bounded JSON inputs.')
  const paths = new Set([...recipe.spec.sources,...recipe.spec.fields.map(key=>input.inputs[key])])
  let bytes = 0
  const files = Object.create(null)
  for (const path of paths) {
    assert(typeof path === 'string' && path.split('/').every(part=>part && !part.startsWith('.') && part !== 'node_modules') &&
      (/\.(?:[cm]?[jt]sx?|php|go|py|dart|prisma)$/.test(path) || recipe.spec.sources.includes(path) && /(?:^|\/)package(?:-lock)?\.json$/.test(path)),'Select a regular project source file.')
    const file = safePath(cwd,path)
    const stat = lstatSync(file)
    bytes += stat.size
    assert(stat.isFile() && bytes <= 2_000_000,'Calculator source exceeds its input limit.')
    files[path] = readFileSync(file,'utf8')
  }
  const temp = mkdtempSync(join(tmpdir(),'loop-calculator-'))
  try {
    const script = join(temp,'calculate.cjs')
    writeFileSync(script,recipe.script,{mode:0o600})
    const mounts = ['/lib','/lib64','/usr/lib'].flatMap(path=>['--ro-bind-try',path,path])
    const payload = JSON.stringify({inputs:input.inputs,files})
    const result = await new Promise((resolve,reject)=>{
      const child = execFile('bwrap',['--die-with-parent','--new-session','--unshare-all','--clearenv',
        ...mounts,'--ro-bind',process.execPath,'/node','--ro-bind',script,'/calculate.cjs','--dev','/dev',
        '--remount-ro','/','--','/node','--permission','--allow-fs-read=/calculate.cjs','--max-old-space-size=48','/calculate.cjs'],
      {timeout:5000,killSignal:'SIGKILL',maxBuffer:64_000,env:{PATH:'/usr/bin:/bin'}},(error,stdout)=>{
        if (error) reject(new Error('Isolated calculator unavailable or unsuccessful.'))
        else resolve(stdout)
      })
      child.stdin.on('error',()=>{})
      child.stdin.end(payload)
    })
    return {result:JSON.parse(result),instructionDigest:frozen.digest,calculatorDigest:recipe.digest,
      sources:[...paths].map(path=>({path,digest:digest(files[path])}))}
  } finally { rmSync(temp,{recursive:true,force:true}) }
}
