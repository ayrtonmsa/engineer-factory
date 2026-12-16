// Static discovery. Dynamic names require a separate behavior test.
import {readFileSync} from 'node:fs'
const source = path => readFileSync(new URL('../'+path,import.meta.url),'utf8')
const names = (path,pattern) => [...source(path).matchAll(pattern)].map(match=>match[1])
const service = new Set([
  ...names('factory/jira-automation.mjs',/name==='(automation[.][a-z-]+)'/g),
  ...names('src/application.mjs',/case '([\w.-]+)':/g),
  ...names('factory/application.mjs',/name\s*===\s*'([\w.-]+)'/g),
])
const desktop = new Set(['factory/desktop.mjs','factory/operator-actions.mjs'].flatMap(path=>names(path,/command\('([\w.-]+)'/g)))
const assistant = new Set(names('factory/assistant-actions.mjs',/command\('([\w.-]+)'/g))
const ui = new Set(names('public/app.js',/['"]([a-z]+(?:[.][a-z-]+)+|overview)['"]/g))
const cli = new Set(names('factory/cli.mjs',/command\s*===\s*'([\w.-]+)'/g))
for(const operation of names('factory/recovery-archive.mjs',/name===['](factory[.]archive-[a-z-]+)[']/g))cli.add(operation)
const help = source('src/cli.mjs')
const operations = [...new Set([...service,...cli,'task.watch'])].sort()
console.log('| Operation | Service | Dashboard literal | CLI | Desktop call | Direct assistant call |')
console.log('| --- | --- | --- | --- | --- | --- |')
for(const name of operations){
  const mode = cli.has(name) || name==='task.watch' ? 'special' :
    help.split(/[^a-zA-Z0-9.-]+/).includes(name) ? 'listed' : 'forwarded'
  console.log('| `'+name+'` | '+[service.has(name)?'yes':'—',ui.has(name)?'yes':'—',mode,desktop.has(name)?'yes':'—',assistant.has(name)?'yes':'—'].join(' | ')+' |')
}
