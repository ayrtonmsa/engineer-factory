import {dirname, join, resolve} from 'node:path'
// The pilot accepts one TypeScript module. Any uncertainty keeps the ordinary simplification stage.
import ts from 'typescript'

export function privateRenameEvidence(path, before, after, cwd) {
  if (!path.endsWith('.ts') || path.endsWith('.d.ts') || !before || !after || before === after) return null
  const name = cwd ? resolve(cwd,path) : '/pilot.ts'
  const parse = text => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)
  const original = parse(before), edited = parse(after)
  if (!ts.isExternalModule(original) || original.parseDiagnostics.length || edited.parseDiagnostics.length) return null
  const tokens = file => {
    const leaves = []
    function visit(node) {
      const children = node.getChildren(file)
      if (children.length) children.forEach(visit)
      else leaves.push(node)
    }
    visit(file)
    return leaves
  }
  const left = tokens(original), right = tokens(edited)
  if (left.length !== right.length) return null
  const changes = new Map()
  for (let i = 0; i < left.length; i++) {
    const old = left[i], next = right[i]
    if (old.getFullText(original) === next.getFullText(edited)) continue
    if (!ts.isIdentifier(old) || !ts.isIdentifier(next) ||
        old.getFullText(original).slice(0,old.getLeadingTriviaWidth(original)) !==
        next.getFullText(edited).slice(0,next.getLeadingTriviaWidth(edited))) return null
    changes.set(old.getStart(original), {old:old.text, next:next.text})
  }
  if (!changes.size) return null
  const options = {target:ts.ScriptTarget.ES2022,noResolve:false,experimentalDecorators:true}
  if (cwd) {
    const config = ts.findConfigFile(dirname(name), p => p.startsWith(cwd + '/') && ts.sys.fileExists(p))
    if (config) {
      const settings = ts.getParsedCommandLineOfConfigFile(config, {}, {
        ...ts.sys, readDirectory:() => [], onUnRecoverableConfigFileDiagnostic:() => {}
      })
      if (!settings) return null
      Object.assign(options, settings.options, {types:[],allowJs:false})
    }
  }
  const library = dirname(ts.getDefaultLibFilePath(options))
  const read = file => file === name ? before :
    cwd && file.startsWith(cwd + '/') && /(?:\.[cm]?tsx?$|\/package\.json$)/.test(file) ? ts.sys.readFile(file) :
    dirname(file) === library && /^lib[.\w-]*\.d\.ts$/.test(file.slice(library.length + 1)) ? ts.sys.readFile(file) : undefined
  const service = ts.createLanguageService({
    getCompilationSettings: () => options,
    getScriptFileNames: () => [name], getScriptVersion: () => '1',
    getScriptSnapshot: file => { const text = read(file); return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text) },
    getCurrentDirectory: () => cwd || '/', getDefaultLibFileName: () => join(library,'lib.es2022.d.ts'), fileExists: file => file === name || ((file.startsWith(library + '/') || (cwd && file.startsWith(cwd + '/'))) && ts.sys.fileExists(file)),
    readFile: read, readDirectory: () => []
  })
  const renamed = []
  try {
    for (const token of left) {
      if (!ts.isIdentifier(token)) continue
      const parent = token.parent
      if (parent.name !== token) continue
      const edit = changes.get(token.getStart(original))
      if (!edit) continue
      const privateMethod = ts.isMethodDeclaration(parent) && parent.modifiers?.some(m => m.kind === ts.SyntaxKind.PrivateKeyword)
      const statement = ts.isVariableDeclaration(parent) && parent.parent.parent
      const localConst = statement && ts.isVariableStatement(statement) && statement.parent === original &&
        !statement.modifiers?.length && (statement.declarationList.flags & ts.NodeFlags.Const)
      const alias = ts.isPropertySignature(parent) && parent.parent.parent
      const localField = alias && ts.isTypeAliasDeclaration(alias) && !alias.modifiers?.length
      if (!privateMethod && !localConst && !localField) continue
      if (left.some(t => t.text === edit.next) || renamed.some(item => item.to === edit.next)) return null
      const refs = service.findRenameLocations(name, token.getStart(original), false, false, false)
      if (!refs?.length || refs.some(ref => ref.fileName !== name || changes.get(ref.textSpan.start)?.next !== edit.next)) return null
      for (const ref of refs) changes.delete(ref.textSpan.start)
      renamed.push({from:edit.old,to:edit.next,references:refs.length})
    }
    return changes.size || !renamed.length ? null : {path,renamed}
  } finally { service.dispose() }
}
