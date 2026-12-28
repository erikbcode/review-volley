// Intent: the runbook installs into Infinitary from the repository's git address. Its installer takes
// a whole repository and refuses code, links and files without a guidance extension.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('..', import.meta.url))
const temp = mkdtempSync(join(tmpdir(), 'review-volley-runbook-'))
after(() => rmSync(temp, { recursive: true, force: true }))

const repo = join(temp, 'repo')
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const build = () => execFileSync(process.execPath, ['scripts/build-infinitary.mjs'], { cwd: repo, encoding: 'utf8' })

for (const path of ['infinitary', 'skills', 'scripts', 'package.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md'])
  cpSync(join(source, path), join(repo, path), { recursive: true })
git(repo, 'init', '--quiet')
git(repo, 'config', 'user.name', 'Test')
git(repo, 'config', 'user.email', 'test@example.com')
git(repo, 'add', '--all')
git(repo, 'commit', '--quiet', '-m', 'source')
build()

const installed = join(temp, 'installed')
git(temp, 'clone', '--quiet', '--branch', 'infinitary', repo, installed)
const read = (path) => readFileSync(join(installed, path), 'utf8')

test('the install branch holds only files Infinitary admits', () => {
  const entries = git(installed, 'ls-tree', '-r', 'HEAD').split('\n')
  for (const entry of entries) {
    const [meta, path] = entry.split('\t')
    assert.equal(meta.split(' ')[0], '100644', path)
    assert.ok(['.md', '.json'].includes(extname(path)), path)
  }
})

test('the manifest names what it ships, at the kit version', () => {
  const manifest = JSON.parse(read('runbook.json'))
  assert.equal(manifest.version, JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version)
  for (const file of [manifest.firstmate, ...manifest.crew.map((section) => section.file)])
    assert.ok(existsSync(join(installed, file)), file)
  const shipped = ['review-pr/SKILL.md', 'review-pr/testing.md', 'review-pr/security.md', 'review-pr/privacy.md',
    'investigate-impact/SKILL.md', 'address-review/SKILL.md', 'address-review/fixing.md']
  for (const file of shipped)
    assert.equal(read(`${manifest.skills}/${file}`), readFileSync(join(source, 'skills', file), 'utf8'))
})

test('building again without a change adds no commit, and a change adds one on top', () => {
  const first = git(repo, 'rev-parse', 'infinitary')
  build()
  assert.equal(git(repo, 'rev-parse', 'infinitary'), first)
  git(repo, 'mv', 'infinitary/guide.md', 'infinitary/first-mate.md')
  git(repo, 'commit', '--quiet', '-m', 'rename')
  build()
  assert.equal(git(repo, 'rev-parse', 'infinitary^'), first)
  assert.equal(git(repo, 'status', '--porcelain'), '')
})

test('builds from the last commit, so nothing uncommitted reaches the branch', () => {
  build()
  const before = git(repo, 'rev-parse', 'infinitary')
  writeFileSync(join(repo, 'infinitary', '.DS_Store'), 'junk')
  writeFileSync(join(repo, 'skills', 'review-pr', 'SKILL.md'), 'half-written')
  build()
  assert.equal(git(repo, 'rev-parse', 'infinitary'), before)
})
