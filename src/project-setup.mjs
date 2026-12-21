import { execFileSync } from 'node:child_process'
import { skillPath as resolveSkillPath } from './skill-paths.mjs'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, posix } from 'node:path'
import { assert, digest, git, gitRoot, safePath } from './files.mjs'
import { defaultStageSkills, guidedBaseBranch, instructionPathKey, projectBaseBranches, projectInstructionSelection, snapshot, stageModelSettings } from './projects.mjs'
import { configureWorktrees } from './project-worktrees.mjs'
import { skillCatalog } from './inputs.mjs'

const stageSkills = [...new Set(Object.values(defaultStageSkills))]
const args=['create','--branch','{branch}','--base','{base}','--start-ref','{sha}','--path','{path}','--json']

export class ProjectSetup {
  constructor(store,projects,workflows){Object.assign(this,{store,projects,workflows})}
  prepare(input) {
    const repository = gitRoot(input.repository)
    const branch = git(repository, ['rev-parse', '--abbrev-ref', 'HEAD'])
    assert(branch !== 'HEAD', 'Selecione uma branch local para preparar o projeto.')
    const matches = this.store.list('projects').filter(project => project.repository === repository)
    assert(matches.length <= 1, 'Selecione o cadastro existente na página Projetos.')
    if (matches.length) {
      assert(!input.instructionsRoot || matches[0].instructionsRoot === realpathSync(input.instructionsRoot), 'Confira a fonte de instruções do cadastro existente.')
      return matches[0]
    }
    return this.projects.save({repository, instructionsRoot:input.instructionsRoot ?? repository, name:input.name, baseBranch:branch})
  }
  preview(input){
    const previous=input.id?this.store.get('projects',input.id):null
    const repository=gitRoot(input.repository||previous?.repository),instructionsRef=input.instructionsRef||'develop'
    assert(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(instructionsRef)&&!instructionsRef.includes('..'),'Selecione uma branch de instruções válida.')
    const revision=git(repository,['rev-parse','--verify',instructionsRef+'^{commit}'])
    const selection=projectInstructionSelection({...input,instructionsRef},previous,repository)
    const project={repository,instructionsRoot:repository,instructionsRef,...selection}
    const frozen=snapshot(project,true),catalog=skillCatalog(frozen),names=catalog.map(item=>item.name)
    assert(frozen.revision===revision,'A branch mudou durante a conferência. Tente novamente.')
    const frozenPaths = new Set(frozen.files.map(file => file.path))
    const nonEmptyPaths = new Set(frozen.files.filter(file => file.content.trim()).map(file => file.path))
    const unavailableSkills = stageSkills.filter(name => !nonEmptyPaths.has(resolveSkillPath(frozenPaths, name)))
    const missing = [...new Set([selection.entryInstruction, ...selection.requiredInstructionPaths])]
      .filter(path => !nonEmptyPaths.has(instructionPathKey(project, path)))
    const listed=git(repository,['ls-tree','-r','--name-only',revision]).split('\n')
    const scripts=[]
    const visit=path=>{
      assert(!path.startsWith('../')&&!path.startsWith('/')&&!path.includes('\\'),'Dependência do wrapper fora do projeto.')
      if(scripts.some(item=>item.path===path))return
      assert(listed.includes(path),'Dependência do wrapper não versionada: '+path)
      const mode=git(repository,['ls-tree',revision,'--',path]).split(' ')[0];assert(mode==='100644'||mode==='100755','Wrapper precisa ser arquivo regular.')
      const bytes=execFileSync('git',['-C',repository,'show',revision+':'+path],{maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']})
      const content=bytes.toString('utf8');assert(!content.includes('\0'),'Wrapper inválido.');scripts.push({path,digest:digest(bytes)})
      for(const match of content.matchAll(/(?:require\(\s*|from\s+|import\(\s*)['"](\.[^'"]+)['"]/g)){
        const relative=posix.normalize(posix.join(dirname(path),match[1]));assert(/\.(?:cjs|mjs|js|json)$/.test(relative),'Dependência do wrapper sem extensão explícita.');visit(relative)
      }
    }
    const skillPath = catalog.find(item=>item.name==='repo-worktree')?.path || instructionPathKey(project, selection.entryInstruction)
    let worktree=null
    if(listed.includes('scripts/worktree.cjs')){
      visit('scripts/worktree.cjs')
      const content=execFileSync('git',['-C',repository,'show',revision+':scripts/worktree.cjs'],{encoding:'utf8'})
      if(['--branch','--base','--start-ref','--path'].every(flag=>content.includes(flag)))worktree={skillPath,createScript:'scripts/worktree.cjs',scriptPaths:scripts.map(item=>item.path),scripts,args}
    }
    if (!listed.includes('scripts/worktree.cjs') && input.nativeWorktree !== false) {
      worktree = {skillPath,createScript:null,scriptPaths:[],scripts:[],args:[]}
    }
    if(!worktree)missing.push('scripts/worktree.cjs com branch, base, start-ref e path explícitos')
    const localMismatch=[]
    for(const item of [...scripts,...frozen.files.filter(item=>item.path===worktree?.skillPath)]){
      try{if(digest(readFileSync(safePath(repository,item.path)))!==item.digest)localMismatch.push(item.path)}catch{localMismatch.push(item.path)}
    }
    const branches = projectBaseBranches(input, previous)
    if (input.baseBranch !== undefined) {
      branches.baseBranch = guidedBaseBranch(repository, input.baseBranch, previous)
    }
    const packet={id:input.id||null,name:input.name?.trim()||previous?.name||repository.split('/').at(-1),repository,instructionsRef,revision,...branches,effectiveHotfixBaseBranch:branches.hotfixBaseBranch??branches.baseBranch,settings:{autoConduct:input.autoConduct??previous?.autoConduct??false,automaticRouting:input.automaticRouting??(previous ? previous.automaticRouting??false : !input.model),model:input.model??previous?.model??'',stageModels:stageModelSettings(input.stageModels ?? undefined,previous),riskModel:input.riskModel??previous?.riskModel??'',reasoning:input.reasoning??previous?.reasoning??(previous?'medium':'auto')},instructionDigest:frozen.digest,...selection,skills:names,unavailableSkills,missing,worktree,localMismatch,previousDigest:previous?digest(previous):null,freshness:'local_ref_not_remotely_refreshed'}
    assert(git(repository,['rev-parse','--verify',instructionsRef+'^{commit}'])===revision,'A branch mudou durante a conferência. Tente novamente.');packet.digest=digest(packet);return packet
  }
  save(input){
    const packet=this.preview(input)
    assert(packet.digest===input.digest,'A configuração mudou. Confira a branch novamente.')
    assert(!packet.missing.length,'A branch ainda não contém os procedimentos necessários: '+packet.missing.join(', '))
    assert(!packet.localMismatch.length,'O checkout local dos scripts difere da branch selecionada. Confira os arquivos antes de cadastrar: '+packet.localMismatch.join(', '))
    assert(!this.store.list('tasks').some(task=>task.projectId===packet.id&&(['queued','running'].includes(task.status)||task.currentResearch||task.deliveryPreparation?.status==='running')),'Aguarde as atividades em execução antes de trocar a fonte.')
    const previous=packet.id?this.store.get('projects',packet.id):{}
    const project=this.projects.save({...previous,...packet.settings,id:packet.id||undefined,name:packet.name,repository:packet.repository,instructionsRoot:packet.repository,instructionsRef:packet.instructionsRef,instructionPaths:packet.instructionPaths,entryInstruction:packet.entryInstruction,requiredInstructionPaths:packet.requiredInstructionPaths,baseBranch:packet.baseBranch,hotfixBaseBranch:packet.hotfixBaseBranch,skills:undefined})
    const configured=configureWorktrees(this.store,{projectId:project.id,...packet.worktree})
    configured.setup={revision:packet.revision,instructionDigest:packet.instructionDigest,digest:packet.digest};return this.store.put('projects',configured)
  }
}
