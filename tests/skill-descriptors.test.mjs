import test from 'node:test'
import assert from 'node:assert/strict'
import {legacySkillDescriptors} from '../src/skill-descriptors.mjs'
import {skillCatalog,validateSkillInput} from '../src/inputs.mjs'

function makeSut(){const content=`const tools: SkillToolDefinition[] = [// Literal project metadata\n{id:'repo-generator',label:'Generator',category:'feature-generator',access:'workspace-write',worktree:'required',pipeline:{plan:true,execute:true,quality:true,codeReview:true},fields:[{name:'enabled',label:'Enabled',type:'boolean',required:true},{name:'count',label:'Count',type:'number',required:true},{name:'items',label:'Items',type:'string-list',required:true},{name:'mode',label:'Mode',type:'select',required:true,options:[{value:'auto',label:'Automatic'}]}]},]`;return {content,frozen:{files:[{path:'.codex/engineer-loop/src/skill-catalog.mts',content},{path:'.codex/skills/repo-generator/SKILL.md',content:'Generator'},{path:'.codex/skills/repo-qna/SKILL.md',content:'Read only'}]}}}
test('project literal catalog preserves access and typed fields without executing source',()=>{
  const sut=makeSut(),catalog=skillCatalog(sut.frozen),generator=catalog.find(item=>item.name==='repo-generator')
  assert.equal(generator.fields.length,4);assert.equal(generator.pipeline.quality,true);assert.equal(catalog.find(item=>item.name==='repo-qna').executable,false)
  validateSkillInput(generator,{enabled:false,count:0,items:['A'],mode:'auto'})
  assert.throws(()=>validateSkillInput(generator,{enabled:'false',count:0,items:['A'],mode:'auto'}),/enabled/)
  assert.throws(()=>validateSkillInput(generator,{enabled:false,count:0,items:['A'],mode:'unknown'}),/option/)
  assert.throws(()=>legacySkillDescriptors(sut.content.replace("label:'Generator'","label:process.exit()")),/literal/)
})
