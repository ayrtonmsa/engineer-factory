// Inspect package metadata only. Never load the candidate's JavaScript or install packages.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { git } from './files.mjs'

export function lintPreflight(cwd, principal = cwd) {
  const manifest = join(principal,'package.json')
  if (!existsSync(manifest)) return {status:'not_declared'}
  const pkg = JSON.parse(readFileSync(manifest,'utf8'))
  const deps = Object.entries({...pkg.dependencies,...pkg.devDependencies})
    .filter(([name]) => /^(?:@[\w.-]+\/)?(?:eslint(?:-[\w.-]+)?|parser)$/.test(name) && (name.includes('eslint')))
  if (!deps.some(([name]) => name === 'eslint')) return {status:'not_declared'}
  const lock = ['yarn.lock','pnpm-lock.yaml','package-lock.json'].find(name=>existsSync(join(principal,name)))
  const lockBytes = lock && readFileSync(join(principal,lock))
  const versions = new Map()
  if (lock === 'yarn.lock') {
    let selectors=[]
    for (const line of lockBytes.toString().split(/\r?\n/)) {
      if (/^\S.*:$/.test(line)) selectors=line.slice(0,-1).split(/,\s+/).map(key=>key.replace(/^"|"$/g,''))
      const version=line.match(/^  version "([^"]+)"$/)
      if(version) for(const selector of selectors) versions.set(selector,version[1])
    }
  }
  if (lock === 'package-lock.json') {
    const {packages={}} = JSON.parse(lockBytes)
    for(const [name,range] of deps) {
      const declared={...packages['']?.dependencies,...packages['']?.devDependencies}
      if(declared[name]===range) versions.set(name+'@'+range,packages['node_modules/'+name]?.version)
    }
  }
  if (lock === 'pnpm-lock.yaml') {
    const importer = lockBytes.toString().match(/^  \.:\s*\n([\s\S]*?)(?=^  \S|^\S|(?![\s\S]))/m)?.[1] || ''
    for (const match of importer.matchAll(/^      ['"]?([^'"\n]+?)['"]?:\n        specifier: (.+)\n        version: (\d+\.\d+\.\d+(?:-[\w.-]+)?)/gm)) {
      versions.set(match[1]+'@'+match[2].replace(/^['"]|['"]$/g,''),match[3])
    }
  }
  const checked=[]
  const bin=join(principal,'node_modules/.bin/eslint')
  if(!existsSync(bin)) return {status:'no_verified_installation',checked}
  const mismatches=[]
  const packages={}
  for(const [name,range] of deps) {
    const expected=/^\d+\.\d+\.\d+$/.test(range)?range:versions.get(name+'@'+range)
    const path=join(principal,'node_modules',name,'package.json')
    const installed=existsSync(path)?JSON.parse(readFileSync(path,'utf8')).version:null
    packages[name]=installed
    if(!expected || installed!==expected) mismatches.push({name,range,expected:expected||null,installed})
  }
  if(!mismatches.length) return {status:'matched',cwd,dependencyRoot:principal,bin,checked,eslintVersion:packages.eslint,packages}
  checked.push({root:principal,mismatches})
  return {status:'no_verified_installation',checked}
}
