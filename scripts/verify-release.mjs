// Public, read-only release audit. No account, installation or publication operations.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const repository = 'ayrtonmsa/engineer-factory'
const workflow = '.github/workflows/validate.yml'
const api = 'https://api.github.com/repos/' + repository
const oid = /^[a-f0-9]{40}$/
const hex = /^[a-f0-9]{64}$/
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const archs = ['amd64', 'arm64']
const hosts = ['Factory.exe', 'Factory.zip']
const maxAsset = 1024 ** 3

class AuditError extends Error {
  constructor(status, reason) { super(reason); this.status = status }
}
function requireProof(value, reason) {
  if (!value) throw new AuditError('inconclusive', reason)
}
function match(value, reason) {
  if (!value) throw new AuditError('mismatch', reason)
}
function localTree(revision, cwd) {
  const read = type => execFileSync('git', ['--no-replace-objects', 'cat-file', type, revision], {
    cwd, encoding: 'utf8', timeout: 10000, maxBuffer: 4 * 1024 ** 2, stdio: ['ignore','pipe','ignore'],
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' }
  })
  match(read('-t').trim() === 'commit', 'reviewed_revision_type')
  return /^tree ([a-f0-9]{40})\n/.exec(read('commit'))?.[1]
}
function transport(request) {
  async function read(url, limit, binary = false) {
    const init = { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(binary ? 300000 : 20000),
      headers: { 'User-Agent': 'Engineer-Factory-Release-Audit', ...(binary ? {} : { Accept: 'application/vnd.github+json' }) } }
    let response = await request(url, init)
    if (binary && [301,302,303,307,308].includes(response.status)) {
      await response.body?.cancel()
      const target = new URL(response.headers.get('location'))
      match(target.origin === 'https://release-assets.githubusercontent.com' && !target.username && !target.password && !target.hash, 'asset_redirect')
      response = await request(target.href, init)
    }
    requireProof(response.status === 200 && response.body, 'public_evidence_unavailable')
    const hash = createHash('sha256'), chunks = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (binary) match(size <= limit, 'asset_bytes')
      else requireProof(size <= limit, 'response_limit')
      hash.update(chunk)
      if (!binary || limit <= 65536) chunks.push(chunk)
    }
    if (!binary) requireProof(size > 0, 'empty_response')
    const bytes = Buffer.concat(chunks)
    if (binary) return { size, digest: hash.digest('hex'), bytes }
    return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes))
  }
  async function json(path) { return read(api + path, 4 * 1024 ** 2) }
  async function pages(path, key) {
    const rows = []
    let total
    for (let page = 1; page <= 10; page++) {
      const value = await json(path + '?per_page=100&page=' + page)
      const items = key ? value[key] : value
      requireProof(Array.isArray(items) && items.length <= 100, 'incomplete_inventory')
      if (key) {
        requireProof(Number.isSafeInteger(value.total_count) && value.total_count >= 0, 'missing_count')
        if (total === undefined) total = value.total_count
        requireProof(total === value.total_count, 'inventory_changed')
      }
      rows.push(...items)
      if (items.length < 100 || rows.length === total) {
        requireProof(total === undefined || rows.length === total, 'truncated_inventory')
        requireProof(rows.every(row => Number.isSafeInteger(row.id) && row.id > 0), 'missing_identity')
        match(new Set(rows.map(row => row.id)).size === rows.length, 'duplicate_identity')
        return rows
      }
    }
    throw new AuditError('inconclusive', 'pagination_limit')
  }
  return { json, pages, read }
}

async function tagIdentity(json, tag) {
  const ref = await json('/git/ref/tags/' + tag)
  match(ref.ref === 'refs/tags/' + tag, 'tag_ref')
  let object = ref.object
  const original = object?.sha
  requireProof(oid.test(original || ''), 'missing_tag_object')
  const seen = new Set()
  while (object.type === 'tag') {
    match(seen.size < 16 && !seen.has(object.sha), 'tag_chain')
    seen.add(object.sha)
    const annotation = await json('/git/tags/' + object.sha)
    match(annotation.sha === object.sha && (seen.size !== 1 || annotation.tag === tag), 'tag_identity')
    object = annotation.object
    requireProof(oid.test(object?.sha || ''), 'missing_tag_target')
  }
  match(object.type === 'commit', 'tag_target')
  const commit = await json('/git/commits/' + object.sha)
  requireProof(oid.test(commit.tree?.sha || ''), 'missing_tree')
  match(commit.sha === object.sha, 'tag_commit')
  return { original, head: object.sha, tree: commit.tree.sha }
}

function requireTimestamp(value, reason) {
  requireProof(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value), reason)
  const time = Date.parse(value)
  const canonical = value.includes('.') ? value : value.replace('Z', '.000Z')
  requireProof(Number.isFinite(time) && new Date(time).toISOString() === canonical, reason)
  return time
}

function requireReleaseDates(release) {
  for (const value of [release.published_at, release.updated_at]) {
    requireTimestamp(value, 'release_dates_unavailable')
  }
}

function successfulJob(jobs, name, run, ...requiredSteps) {
  const matches = jobs.filter(job => job.name === name)
  requireProof(matches.length, 'required_job_missing')
  match(matches.length === 1, 'duplicate_job')
  const job = matches[0]
  match(job.run_id === run.id && job.run_attempt === run.run_attempt && job.head_sha === run.head_sha, 'job_identity')
  requireProof(job.status === 'completed', 'job_incomplete')
  match(job.conclusion === 'success', 'job_failed')
  for (const step of requiredSteps) {
    const steps = job.steps?.filter(item => item.name === step)
    requireProof(steps?.length, 'required_step_missing')
    match(steps.length === 1, 'duplicate_step')
    requireProof(steps[0].status === 'completed' && typeof steps[0].conclusion === 'string' && steps[0].conclusion, 'required_step_incomplete')
    match(steps[0].conclusion === 'success', 'required_step_failed')
  }
}

function producer(artifacts, run, identity, version, arch, now) {
  const prefix = `proof-${run.run_attempt}-${arch}-`
  const matches = artifacts.filter(item => item.name?.startsWith(prefix))
  requireProof(matches.length, 'producer_evidence_missing')
  match(matches.length === 1, 'duplicate_evidence')
  const item = matches[0]
  const expiresAt = requireTimestamp(item.expires_at, 'producer_expiration_unavailable')
  requireProof(item.expired === false && expiresAt > now && item.size_in_bytes > 0, 'producer_evidence_expired')
  match(item.workflow_run?.id === run.id && item.workflow_run.head_sha === identity.head, 'evidence_run')
  const parts = item.name.slice(prefix.length).split('-')
  match(parts.length === 5, 'evidence_format')
  const [debSize,debHash,hostSize,hostHash,fingerprint] = parts
  const validSize = value => /^[1-9]\d{0,9}$/.test(value) && Number(value) <= maxAsset
  match(validSize(debSize) && validSize(hostSize) && [debHash,hostHash,fingerprint].every(value => hex.test(value)), 'evidence_fields')
  const deb = [`engineer-factory_${version}_${arch}.deb`, Number(debSize), debHash]
  const host = [hosts[archs.indexOf(arch)], Number(hostSize), hostHash]
  const record = [1, repository, workflow, String(run.id), String(run.run_attempt), 'refs/tags/v' + version,
    identity.original, identity.head, identity.tree, version, arch, deb, host]
  match(sha(JSON.stringify(record)) === fingerprint, 'evidence_fingerprint')
  return [deb,host]
}

export async function verifyRelease({version, revision, runId, installers = []}, {request = fetch, reviewedTree = localTree, now = Date.now, cwd} = {}) {
  try {
    match(typeof version === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(version), 'version')
    match(typeof revision === 'string' && oid.test(revision) && /^[1-9]\d{0,15}$/.test(String(runId)) && Number.isSafeInteger(Number(runId)), 'inputs')
    match(Array.isArray(installers) && installers.every(name => hosts.includes(name)) && new Set(installers).size === installers.length, 'installer_selection')
    const tag = 'v' + version, {json,pages,read} = transport(request)
    const identity = await tagIdentity(json, tag)
    const reviewed = await reviewedTree(revision, cwd)
    requireProof(oid.test(reviewed || ''), 'reviewed_tree_unavailable')
    match(identity.tree === reviewed, 'reviewed_tree')
    const manifest = await json('/contents/package.json?ref=' + identity.head)
    requireProof(manifest.encoding === 'base64' && typeof manifest.content === 'string', 'manifest_unavailable')
    const data = JSON.parse(Buffer.from(manifest.content, 'base64').toString('utf8'))
    match(data.version === version && data.name === 'engineer-factory', 'manifest_version')
    const releasePath = '/releases/tags/' + tag
    const release = await json(releasePath)
    requireProof(Number.isSafeInteger(release.id) && release.id > 0, 'unpublished_release')
    requireReleaseDates(release)
    match(release.tag_name === tag && release.draft === false && release.prerelease === false, 'release_identity')
    const runPath = '/actions/runs/' + runId
    const run = await json(runPath)
    requireProof(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0 && run.status === 'completed', 'run_incomplete')
    match(run.id === Number(runId) && run.repository?.full_name === repository && run.head_repository?.full_name === repository &&
      run.path === workflow && run.event === 'push' && run.head_branch === tag && run.head_sha === identity.head && run.conclusion === 'success', 'run_identity')
    const jobs = await pages(runPath + '/attempts/' + run.run_attempt + '/jobs','jobs')
    const checkout = 'Run actions/checkout@v4', node = 'Run actions/setup-node@v4'
    successfulJob(jobs,'standalone',run,checkout,
      'Preserve the original tag object independently of checkout',
      'Check outgoing history and distribution sources','Run pnpm/action-setup@v4',node,
      'Run pnpm install --frozen-lockfile','Run pnpm test')
    for (const [runner,arch] of [['ubuntu-24.04','amd64'],['ubuntu-24.04-arm','arm64']]) {
      const name = `ubuntu-package (${runner}, ${arch})`
      successfulJob(jobs,name,run,checkout,node,'Install desktop metadata validators',
        'Build and check the Ubuntu candidate','Cross-build verified local assistant',
        'Verify guest contents, producer receipts and upload inventory',
        'Retain independent release evidence','Run actions/upload-artifact@v4')
    }
    const hostSteps = [checkout,node,'Run actions/download-artifact@v4','Run node --test tests/host-native.test.mjs']
    successfulJob(jobs,'host (windows-latest, amd64)',run,...hostSteps,'Check Windows refusal of unattended installation')
    successfulJob(jobs,'host (macos-latest, arm64)',run,...hostSteps,'Verify Mac disk image and compile dialog scripts')
    const artifacts = await pages(runPath + '/artifacts','artifacts')
    const records = archs.flatMap(arch => producer(artifacts,run,identity,version,arch,now()))
    const expected = new Map(records.filter(([name]) => name.endsWith('.deb') || installers.includes(name)).map(row => [row[0],row]))
    const assetPath = '/releases/' + release.id + '/assets'
    const assets = await pages(assetPath)
    const names = assets.map(asset => asset.name)
    match(new Set(names).size === names.length, 'duplicate_asset')
    match(names.every(name => expected.has(name) || name === 'SHA256SUMS'), 'unexpected_asset')
    requireProof(names.includes('SHA256SUMS') && [...expected.keys()].every(name => names.includes(name)), 'asset_missing')
    const checked = []
    let sums
    for (const asset of assets) {
      const url = `https://github.com/${repository}/releases/download/${tag}/${asset.name}`
      match(asset.browser_download_url === url && asset.state === 'uploaded', 'asset_identity')
      requireProof(Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= maxAsset && /^sha256:[a-f0-9]{64}$/.test(asset.digest || ''), 'asset_metadata_missing')
      const row = expected.get(asset.name)
      if (row) match(asset.size === row[1] && asset.digest === 'sha256:' + row[2], 'asset_provenance')
      else match(asset.size <= 65536, 'checksum_limit')
      const received = await read(url,asset.size,true)
      match(received.size === asset.size && 'sha256:' + received.digest === asset.digest, 'asset_bytes')
      if (row) checked.push({name:asset.name,size:received.size,sha256:received.digest})
      else sums = received.bytes.toString('utf8')
    }
    const lines = sums.replace(/\n$/,'').split('\n')
    match(lines.length === expected.size && new Set(lines).size === lines.length && [...expected.values()].every(([name,,hash]) => lines.includes(hash + '  ' + name)), 'release_checksums')
    const finalTag = await tagIdentity(json,tag)
    const currentRun = await json(runPath), currentRelease = await json(releasePath)
    requireReleaseDates(currentRelease)
    match(JSON.stringify(finalTag) === JSON.stringify(identity) && currentRun.id === run.id && currentRun.head_sha === run.head_sha &&
      currentRun.run_attempt === run.run_attempt && currentRun.status === 'completed' && currentRun.conclusion === 'success' &&
      currentRelease.id === release.id && currentRelease.tag_name === tag &&
      currentRelease.published_at === release.published_at && currentRelease.updated_at === release.updated_at &&
      currentRelease.draft === false && currentRelease.prerelease === false, 'evidence_changed')
    const inventory = rows => rows.map(({id,name,size,digest,state,browser_download_url}) => [id,name,size,digest,state,browser_download_url]).sort((a,b)=>a[0]-b[0])
    match(JSON.stringify(inventory(await pages(assetPath))) === JSON.stringify(inventory(assets)), 'assets_changed')
    const finalArtifacts = await pages(runPath + '/artifacts','artifacts')
    for (const arch of archs) producer(finalArtifacts,currentRun,identity,version,arch,now())
    const proofInventory = rows => rows.filter(item => item.name.startsWith(`proof-${run.run_attempt}-`))
      .map(({id,name}) => [id,name]).sort()
    match(JSON.stringify(proofInventory(finalArtifacts)) === JSON.stringify(proofInventory(artifacts)), 'proof_changed')
    return {status:'verified',tag,revision,...identity,runId:run.id,attempt:run.run_attempt,installers:checked}
  } catch (error) {
    return error instanceof AuditError ? {status:error.status,reason:error.message} : {status:'inconclusive',reason:'evidence_unavailable'}
  }
}

export async function runCli(args, dependencies, write = console.log) {
  const [version,revision,runId,...installers] = args
  const result = await verifyRelease({version,revision,runId,installers},dependencies)
  write(JSON.stringify(result,null,2))
  return result.status === 'verified' ? 0 : result.status === 'mismatch' ? 1 : 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli(process.argv.slice(2))
}
