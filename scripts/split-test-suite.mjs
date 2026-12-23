// Operator tool: split one large test file into balanced files without retyping any test.
//
//   node scripts/split-test-suite.mjs write OUTPUT_DIR [SOURCE]
//   node scripts/split-test-suite.mjs check [PENDING_REFERENCE_PATH...]
//   node scripts/split-test-suite.mjs compare BEFORE.xml AFTER.xml
//
// write    Reads SOURCE from its pinned commit and creates OUTPUT_DIR outside the checkout.
// check    Rebuilds the split from Git and compares it with the checkout, byte for byte.
//          Listed paths may still mention the old file, for example before a docs update.
// compare  Compares two reports created with node --test --test-reporter=junit.
//
// The source is parsed, never executed. Nothing is written inside the checkout.
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import ts from 'typescript'
import { assert, digest, git, gitRoot, inside, safePath } from '../src/files.mjs'

// Line ranges refer to the pinned source. Top-level functions and constants go to the helper.
// A split loop repeats its header in every destination that receives one of its inner blocks.
// A family is one generated loop whose outer values are divided between test files.
const suites = {
  'tests/assistant.test.mjs': {
    base: 'a1c5437e23cbeefa6cad701e927f479e16e01a20',
    sha256: '2539cdfc6e2d0660f708ad793a027888eaf3da79bdddf8e88e5110b56cae95a0',
    helper: 'tests/assistant-fixture.mjs',
    cases: 'tests/assistant-cases.mjs',
    files: {
      'tests/assistant-access.test.mjs': [[37, 218], [741, 786], [5431, 5673]],
      'tests/assistant-decisions.test.mjs': [[788, 1287], [5390, 5429]],
      'tests/assistant-consent.test.mjs': [[284, 727], [1289, 1537], [1849, 1991], [1994, 2112]],
      'tests/assistant-triage.test.mjs': [[1562, 1658], [1781, 1847]],
      'tests/assistant-documentation.test.mjs': [[2125, 3030]],
      'tests/assistant-recovery-routes.test.mjs': [[3032, 3579]],
      'tests/assistant-authorization.test.mjs': [[3581, 4409]],
      'tests/assistant-transmission.test.mjs': [[4411, 4608], [4847, 5098]],
      'tests/assistant-restoration.test.mjs': [[5100, 5388]],
      'tests/assistant-planning.test.mjs': [[5675, 6246]]
    },
    splitLoops: [1562],
    families: [
      {
        range: [1660, 1779],
        register: 'registerVisibilityCases',
        files: {
          'tests/assistant-visibility-resume.test.mjs': ['resume'],
          'tests/assistant-visibility-answer.test.mjs': ['answer']
        }
      },
      {
        range: [4610, 4845],
        register: 'registerCreationCases',
        files: {
          'tests/assistant-missing-creation.test.mjs': ['missing'],
          'tests/assistant-retained-creation.test.mjs': ['retained']
        }
      }
    ]
  }
}

const testGlob = /^tests\/[^/]*\.test\.mjs$/
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)

function parse(path, text) {
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  assert(tree.parseDiagnostics.length === 0, 'Cannot parse ' + path)
  return tree
}

// Shadowed names can add an unused import, but a needed import is never omitted.
function references(nodes) {
  const names = new Set()
  const visit = node => {
    if (ts.isIdentifier(node)) {
      const { parent } = node
      const label = (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) ||
        ts.isMethodDeclaration(parent)) && parent.name === node
      if (!label && !(ts.isBindingElement(parent) && parent.propertyName === node)) names.add(node.text)
    }
    ts.forEachChild(node, visit)
  }
  nodes.forEach(visit)
  return names
}

function declaredNames(statement) {
  if (ts.isFunctionDeclaration(statement)) return [statement.name.text]
  if (!ts.isVariableStatement(statement)) return []
  assert(statement.declarationList.flags & ts.NodeFlags.Const, 'Shared mutable declarations are not supported.')
  return statement.declarationList.declarations.map(item => {
    assert(ts.isIdentifier(item.name), 'Shared destructuring declarations are not supported.')
    return item.name.text
  })
}

function renderImports(declarations, names) {
  return declarations.flatMap(item => {
    const clause = item.importClause
    assert(clause && !(clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)), 'Unsupported import form.')
    const named = clause.namedBindings?.elements ?? []
    const kept = named.filter(element => names.has(element.name.text))
    const main = clause.name && names.has(clause.name.text) ? clause.name.text : null
    if (!main && !kept.length) return []
    if (kept.length === named.length && Boolean(main) === Boolean(clause.name)) return [item.getText()]
    const bindings = [main, kept.length ? '{' + kept.map(element => element.getText()).join(',') + '}' : null].filter(Boolean)
    const attributes = item.attributes ? ' ' + item.attributes.getText() : ''
    return ['import ' + bindings.join(', ') + ' from ' + item.moduleSpecifier.getText() + attributes]
  })
}

function build(source, suite, text) {
  const tree = parse(source, text)
  const line = position => tree.getLineAndCharacterOfPosition(position).line + 1
  const destinations = [
    ...Object.entries(suite.files).map(([path, ranges]) => ({ path, ranges })),
    ...suite.families.map(family => ({ path: suite.cases, family, ranges: [family.range] }))
  ]
  const usedRanges = new Set()
  // Every source interval is recorded once, so an omitted or repeated block is detectable.
  const ledger = []
  const copied = []
  const imports = []
  const helpers = []
  const sections = new Map()
  const add = (path, value, nodes) => sections.set(path, [...(sections.get(path) ?? []), { value, nodes }])

  const leading = node => {
    const trivia = text.slice(node.pos, node.getStart(tree))
    assert(node.pos === 0 || /^[ \t]*\n/.test(trivia), 'Unsupported trailing comment near line ' + line(node.pos))
    return trivia.replace(/^\s*\n/, '')
  }
  const owner = node => {
    const first = line(node.getStart(tree)), last = line(node.end)
    const matches = destinations.flatMap(target => target.ranges
      .filter(([from, to]) => from <= first && last <= to).map(range => ({ target, range })))
    assert(matches.length === 1, `Lines ${first}-${last} have ${matches.length} destinations.`)
    usedRanges.add(matches[0].range)
    return matches[0].target
  }
  // Divide only the outer values. The rest of the loop keeps its original bytes.
  const familyHeader = (family, loop, end) => {
    assert(ts.isForOfStatement(loop) && ts.isArrayLiteralExpression(loop.expression) &&
      loop.expression.elements.every(ts.isStringLiteral), 'A divided family needs a literal list of values.')
    const original = loop.expression.elements.map(item => item.text)
    assert(same(Object.values(family.files).flat(), original), 'The divided values differ from the source: ' + family.register)
    return text.slice(loop.getStart(tree), loop.expression.getStart(tree)) + 'values' + text.slice(loop.expression.end, end)
  }
  const addFamily = (family, body, nodes) =>
    add(suite.cases, `export function ${family.register}(values){\n${body}\n}`, nodes)

  const addSplitLoop = loop => {
    assert(ts.isForOfStatement(loop) && ts.isBlock(loop.statement), 'A split loop needs a block.')
    const block = loop.statement
    const open = block.getStart(tree) + 1
    const inner = [...block.statements]
    leading(loop)
    ledger.push([loop.pos, open], [inner.at(-1).end, loop.end])
    assert(/^\s*\}$/.test(text.slice(inner.at(-1).end, loop.end)), 'Unsupported trailing comment in a split loop.')
    const groups = new Map()
    for (const node of inner) {
      leading(node)
      const target = owner(node)
      groups.set(target, [...(groups.get(target) ?? []), node])
      ledger.push([node.pos, node.end])
      copied.push(text.slice(node.getStart(tree), node.end))
    }
    const locals = new Set(inner.flatMap(declaredNames))
    for (const [target, nodes] of groups) {
      const own = new Set(nodes.flatMap(declaredNames))
      const used = references(nodes)
      for (const name of locals) {
        assert(!used.has(name) || own.has(name), `${target.path} needs ${name} from another part of the loop.`)
      }
      const body = nodes.map(node => text.slice(node.pos, node.end)).join('').replace(/^\s*\n/, '') + '\n}'
      const scope = [loop.initializer, ...nodes]
      if (target.family) addFamily(target.family, familyHeader(target.family, loop, open) + '\n' + body, scope)
      else add(target.path, text.slice(loop.getStart(tree), open) + '\n' + body, [loop.expression, ...scope])
    }
  }

  for (const statement of tree.statements) {
    const start = statement.getStart(tree)
    const value = text.slice(start, statement.end)
    if (suite.splitLoops.includes(line(start))) {
      addSplitLoop(statement)
      continue
    }
    const comment = leading(statement)
    ledger.push([statement.pos, statement.end])
    if (ts.isImportDeclaration(statement)) {
      assert(!comment.trim(), 'Commented imports are not supported.')
      imports.push(statement)
      continue
    }
    const names = declaredNames(statement)
    if (names.length) {
      helpers.push(...names)
      copied.push(value)
      add(suite.helper, comment + 'export ' + value, [statement])
      continue
    }
    const target = owner(statement)
    if (target.family) {
      copied.push(text.slice(statement.expression.end, statement.end))
      addFamily(target.family, comment + familyHeader(target.family, statement, statement.end), [statement.initializer, statement.statement])
    } else {
      copied.push(value)
      add(target.path, comment + value, [statement])
    }
  }

  let position = 0
  for (const [from, to] of ledger.sort((left, right) => left[0] - right[0])) {
    assert(from === position, 'Source content is missing or repeated near line ' + line(position))
    position = to
  }
  assert(!text.slice(position).trim(), 'Source content remains after the last statement.')
  for (const range of destinations.flatMap(target => target.ranges)) {
    assert(usedRanges.has(range), 'Unused source range: ' + range.join('-'))
  }

  const outputs = new Map()
  for (const [path, items] of sections) {
    const names = references(items.flatMap(item => item.nodes))
    assert(path === suite.helper || names.has('test'), 'No test found for ' + path)
    const header = renderImports(imports, names)
    const shared = path === suite.helper ? [] : helpers.filter(name => names.has(name))
    if (shared.length) header.push(`import {${shared.join(',')}} from './${basename(suite.helper)}'`)
    outputs.set(path, [header.join('\n'), ...items.map(item => item.value)].filter(Boolean).join('\n\n') + '\n')
  }
  for (const family of suite.families) {
    for (const [path, values] of Object.entries(family.files)) {
      const list = values.map(value => `'${value}'`).join(',')
      outputs.set(path, `import {${family.register}} from './${basename(suite.cases)}'\n\n${family.register}([${list}])\n`)
    }
  }

  const expected = [suite.helper, suite.cases, ...Object.keys(suite.files), ...suite.families.flatMap(family => Object.keys(family.files))]
  assert(new Set(expected).size === expected.length && same([...outputs.keys()].sort(), [...expected].sort()), 'The generated file list differs from the map.')
  for (const [path, content] of outputs) {
    const helper = path === suite.helper || path === suite.cases
    assert(dirname(path) === dirname(source) && testGlob.test(path) === !helper, 'Unexpected test file name: ' + path)
    parse(path, content)
  }
  // Check the rendered result separately from the ledger used to assemble it.
  for (const value of copied) {
    const count = [...outputs.values()].reduce((sum, content) => sum + content.split(value).length - 1, 0)
    assert(count === 1, `A source block appears ${count} times: ${value.split('\n', 1)[0].slice(0, 160)}`)
  }
  return outputs
}

function generate(root, source) {
  const suite = suites[source]
  assert(suite, 'Unknown source: ' + source)
  // Keep the exact bytes. The shared Git helper trims trailing whitespace.
  const bytes = execFileSync('git', ['--no-replace-objects', '-C', root, 'show', `${suite.base}:${source}`], {
    stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000, maxBuffer: 20 * 1024 * 1024
  })
  assert(digest(bytes) === suite.sha256, 'The pinned source has an unexpected SHA-256: ' + source)
  const text = bytes.toString('utf8')
  assert(Buffer.from(text).equals(bytes) && !text.includes('\r'), 'The source must be UTF-8 with LF line endings.')
  return build(source, suite, text)
}

function write(root, output, source) {
  assert(output && isAbsolute(output), 'Provide an absolute output directory.')
  const target = join(realpathSync(dirname(output)), basename(output))
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  assert(!inside(root, target) && !inside(dirname(realpathSync(common)), target), 'The output must be outside the checkout.')
  assert(!lstatSync(target, { throwIfNoEntry: false }), 'The output already exists.')
  const outputs = generate(root, source)
  mkdirSync(target, { mode: 0o700 })
  mkdirSync(join(target, dirname(source)), { recursive: true, mode: 0o700 })
  const files = [...outputs].map(([path, content]) => {
    writeFileSync(join(target, path), content, { flag: 'wx', mode: 0o600 })
    return { path, bytes: Buffer.byteLength(content), sha256: digest(content) }
  })
  const { base, sha256 } = suites[source]
  return { status: 'written', source, base, sha256, generator: digest(readFileSync(import.meta.filename)), files }
}

function check(root, pending) {
  const problems = [], pendingReferences = []
  const self = relative(root, realpathSync(import.meta.filename))
  let files = 0
  for (const source of Object.keys(suites)) {
    for (const [path, content] of generate(root, source)) {
      const file = safePath(root, path)
      files++
      if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) problems.push('Missing file: ' + path)
      else if (!readFileSync(file).equals(Buffer.from(content))) problems.push('Content differs from the pinned source: ' + path)
    }
    if (existsSync(join(root, source))) problems.push('The original file is still present: ' + source)
  }
  const names = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)
  for (const name of new Set(names)) {
    const file = join(root, name)
    if (name === self || Object.hasOwn(suites, name) || !lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue
    const content = readFileSync(file)
    for (const source of Object.keys(suites)) {
      if (!content.includes(basename(source, '.mjs'))) continue
      if (pending.includes(name)) pendingReferences.push(name)
      else problems.push(`Reference to ${source}: ${name}`)
    }
  }
  return { status: problems.length ? 'failed' : 'passed', files, problems, pendingReferences }
}

function readReport(path) {
  const xml = readFileSync(path, 'utf8')
  assert(/<\/testsuites>\s*$/.test(xml), 'Incomplete JUnit report: ' + path)
  const totals = Object.fromEntries([...xml.matchAll(/<!-- (tests|fail|cancelled|skipped|todo|duration_ms) ([\d.]+) -->/g)]
    .map(([, name, value]) => [name, Number(value)]))
  for (const name of ['tests', 'fail', 'cancelled', 'skipped', 'todo', 'duration_ms']) {
    assert(Number.isFinite(totals[name]), `The report has no ${name} total: ${path}`)
  }
  const rows = [], stack = []
  const body = xml.replace(/<!--[\s\S]*?-->/g, '')
  for (const [, closing, tag, raw] of body.matchAll(/<(\/?)(testsuite|testcase|skipped)\b((?:[^>"]|"[^"]*")*)>/g)) {
    if (closing) {
      if (tag !== 'skipped') assert(stack.pop(), 'Malformed JUnit report: ' + path)
      continue
    }
    const attributes = Object.fromEntries([...raw.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]))
    if (tag === 'skipped') {
      assert(stack.length, 'Malformed JUnit report: ' + path)
      stack.at(-1).state = attributes.type ?? 'skipped'
      continue
    }
    assert(attributes.name !== undefined, 'Unnamed test in ' + path)
    const row = { name: [...stack.map(item => item.label), attributes.name].join(' > '), label: attributes.name,
      depth: stack.length, file: attributes.file, seconds: Number(attributes.time), state: 'run' }
    rows.push(row)
    if (!raw.endsWith('/')) stack.push(row)
  }
  assert(rows.length && !stack.length, 'Malformed JUnit report: ' + path)
  return { totals, rows }
}

// Family tests can be attributed to the shared module. Their first word is the divided value.
function reportedFile(row) {
  const path = row.file.slice(Math.max(0, row.file.lastIndexOf('/tests/') + 1))
  const suite = Object.values(suites).find(item => item.cases === path)
  const value = row.label.split(' ', 1)[0]
  const match = suite?.families.flatMap(family => Object.entries(family.files)).find(([, values]) => values.includes(value))
  return match?.[0] ?? path
}

function summarize({ totals, rows }) {
  const top = rows.filter(row => row.depth === 0)
  const files = new Map()
  const located = top.every(row => row.file)
  if (located) for (const row of top) files.set(reportedFile(row), (files.get(reportedFile(row)) ?? 0) + row.seconds)
  return {
    tests: totals.tests, reportedNames: rows.length, failed: totals.fail, cancelled: totals.cancelled,
    skipped: totals.skipped, todo: totals.todo, durationSeconds: totals.duration_ms / 1000,
    // Sums exclude process startup. Older Node.js reporters omit the file attribute.
    longestFiles: located ? [...files].sort((left, right) => right[1] - left[1]).slice(0, 5)
      .map(([path, seconds]) => ({ path, seconds: Number(seconds.toFixed(3)) })) : 'unavailable'
  }
}

function countBy(rows, key) {
  const counts = new Map()
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1)
  return counts
}

function surplus(left, right) {
  return [...left].filter(([name, count]) => count > (right.get(name) ?? 0))
    .map(([name, count]) => ({ name, count: count - (right.get(name) ?? 0) }))
}

function compare(beforePath, afterPath) {
  assert(beforePath && afterPath, 'Provide the before and after reports.')
  const before = readReport(beforePath), after = readReport(afterPath)
  const name = row => row.name, state = row => `${row.state}: ${row.name}`
  const names = [countBy(before.rows, name), countBy(after.rows, name)]
  const states = [countBy(before.rows, state), countBy(after.rows, state)]
  const duplicates = counts => [...counts].filter(([, count]) => count > 1).map(([value, count]) => ({ name: value, count }))
  const result = {
    before: summarize(before), after: summarize(after),
    missing: surplus(names[0], names[1]), extra: surplus(names[1], names[0]),
    changedStates: { before: surplus(states[0], states[1]), after: surplus(states[1], states[0]) },
    duplicates: { before: duplicates(names[0]), after: duplicates(names[1]) }
  }
  const identical = !result.missing.length && !result.extra.length &&
    !result.changedStates.before.length && !result.changedStates.after.length &&
    ['tests', 'skipped', 'todo'].every(key => before.totals[key] === after.totals[key])
  const clean = [before, after].every(({ totals }) => totals.fail === 0 && totals.cancelled === 0)
  return { status: identical && clean ? 'passed' : 'failed', identical, ...result }
}

function run([mode, ...args]) {
  if (mode === 'compare' && args.length === 2) return compare(...args)
  const root = gitRoot(join(import.meta.dirname, '..'))
  if (mode === 'write' && (args.length === 1 || args.length === 2)) {
    const sources = Object.keys(suites)
    assert(args[1] || sources.length === 1, 'Select one source: ' + sources.join(', '))
    return write(root, args[0], args[1] ?? sources[0])
  }
  if (mode === 'check') return check(root, args)
  throw new Error('Usage: split-test-suite.mjs write OUTPUT_DIR [SOURCE] | check [PENDING_REFERENCE_PATH...] | compare BEFORE.xml AFTER.xml')
}

try {
  const result = run(process.argv.slice(2))
  console.log(JSON.stringify(result, null, 2))
  if (result.status === 'failed') process.exitCode = 1
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
