import test from 'node:test'
import assert from 'node:assert/strict'
import {skillCatalog,validateSkillInput} from '../src/inputs.mjs'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { makeSut as makeApplicationSut } from './parity-fixture.mjs'

const jsonPath = '.codex/skill-catalog.json'

function makeSut() {
  const descriptor = {
    name: 'repo-generator',
    label: 'Generator',
    category: 'feature-generator',
    access: 'workspace-write',
    worktree: 'required',
    pipeline: { plan: true, execute: true, quality: true, codeReview: true },
    fields: [
      { name: 'enabled', label: 'Enabled', type: 'boolean', required: true },
      { name: 'count', label: 'Count', type: 'number', required: true },
      { name: 'items', label: 'Items', type: 'string-list', required: true },
      { name: 'mode', label: 'Mode', type: 'select', required: true, options: [{ value: 'auto', label: 'Automatic' }] },
    ],
  }
  const roots = ['.codex/skills', '.claude/skills', '.agents/skills', '.gemini/skills', 'skills']
  return { frozen: { files: [
    { path: jsonPath, content: JSON.stringify([descriptor]) },
    { path: '.codex/engineer-loop/src/skill-catalog.mts', content: 'Invalid TypeScript catalog' },
    { path: '.codex/skills/repo-generator/SKILL.md', content: 'Generator' },
    { path: '.codex/skills/repo-qna/SKILL.md', content: 'Read only' },
    ...roots.map((root, index) => ({ path: root + '/utility-' + index + '/SKILL.md', content: 'Utility' })),
  ] }, roots }
}

test('a frozen legacy catalog requires explicit write access and a selected but absent catalog preserves skill defaults', async t => {
  const { app, project, repository, workspace } = makeApplicationSut(t)
  const skill = 'repo-generator'
  const legacyPath = '.codex/engineer-loop/src/skill-catalog.mts'
  const legacyFile = join(repository, legacyPath)
  const skillFile = join(repository, 'skills', skill, 'SKILL.md')
  mkdirSync(dirname(legacyFile), { recursive: true })
  mkdirSync(dirname(skillFile), { recursive: true })
  writeFileSync(legacyFile, "const tools: SkillToolDefinition[] = [{id:'repo-generator',access:'read-only'}]")
  writeFileSync(skillFile, 'Describe the requested changes.')
  await app.command('project.save', { ...project, instructionPaths: ['AGENTS.md', 'skills', legacyPath] })
  const resolve = () => app.command('skill.resolve', { cwd: repository, skill })
  const checkReadOnly = async () => {
    const catalog = await app.command('project.skills', { id: project.id })
    const entry = catalog.find(item => item.name === skill)
    assert.equal(entry.access, 'read-only')
    assert.equal(entry.executable, false)
    assert.equal((await resolve()).input.profile, 'question')
    await assert.rejects(app.command('task.create', {
      projectId: project.id, workspaceId: workspace.id, profile: 'workspace', goal: 'Inspect the fixture',
      executionSkill: skill, skillInput: { scope: 'fixture' },
    }), /Select an available implementation skill/)
  }
  await checkReadOnly()
  writeFileSync(skillFile, '---\naccess: workspace-write\n---\nGenerate the requested changes.')
  assert.equal((await resolve()).input.profile, 'workspace')

  rmSync(legacyFile)
  writeFileSync(skillFile, 'Generate the requested changes.')
  assert.ok(app.store.get('projects', project.id).instructionPaths.includes(legacyPath))
  const catalog = await app.command('project.skills', { id: project.id })
  const entry = catalog.find(item => item.name === skill)
  assert.equal(entry.access, 'workspace-write')
  assert.equal(entry.executable, true)
  assert.equal((await resolve()).input.profile, 'workspace')

  writeFileSync(skillFile, '---\naccess: read-only\n---\nDescribe the requested changes.')
  await checkReadOnly()
})

test('selected JSON descriptors preserve access and typed fields',()=>{
  const sut=makeSut(),catalog=skillCatalog(sut.frozen),generator=catalog.find(item=>item.name==='repo-generator')
  assert.equal(generator.fields.length,4);assert.equal(generator.pipeline.quality,true);assert.equal(catalog.find(item=>item.name==='repo-qna').executable,false)
  validateSkillInput(generator,{enabled:false,count:0,items:['A'],mode:'auto'})
  assert.throws(()=>validateSkillInput(generator,{enabled:'false',count:0,items:['A'],mode:'auto'}),/enabled/)
  assert.throws(()=>validateSkillInput(generator,{enabled:false,count:0,items:['A'],mode:'unknown'}),/option/)
  assert.equal(generator.access,'workspace-write')
})

test('historical TypeScript catalogs are ignored and all five skill roots remain discoverable',()=>{
  const { frozen, roots } = makeSut()
  const catalog = skillCatalog({ files: frozen.files.filter(file => file.path !== jsonPath) })
  const generator = catalog.find(item => item.name === 'repo-generator')
  assert.deepEqual(generator.fields.map(field => field.name), ['scope'])
  assert.equal(generator.pipeline, null)
  assert.equal(generator.access, 'read-only')
  assert.equal(generator.executable, false)
  assert.deepEqual(catalog.filter(item => item.name.startsWith('utility-')).map(item => item.path),
    roots.map((root, index) => root + '/utility-' + index + '/SKILL.md'))
})
