// The gate on a real local repository, with a stand-in for claude. Intent: a pass only ever names a
// commit that was both checked and reviewed; it never pushes.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../cli/review-volley.mjs', import.meta.url))

const GOOD = 'export const half = (n) => n / 2\n'
const BAD = 'export const half = (n) => n / 3\n'

// Plays back the next planned review or fix, and records what it was given.
const CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const args = process.argv.slice(2)
if (args[0] === '--help') {
  process.stdout.write('--safe-mode --restricted --strict-mcp-config --tools <t> --permission-mode <m> --no-session-persistence --json-schema <s> --append-system-prompt <p> --add-dir <d>')
  process.exit(0)
}
if (args[0] === 'auth') process.exit(0)
const kind = args[args.indexOf('--json-schema') + 1].includes('"commit"') ? 'fix' : 'review'
const context = args[args.indexOf('--add-dir') + 1]
const plan = JSON.parse(fs.readFileSync(process.env.FAKE_PLAN))
const step = plan[kind].shift()
fs.writeFileSync(process.env.FAKE_PLAN, JSON.stringify(plan))
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({
  kind, args, context, prompt: fs.readFileSync(0, 'utf8'),
  files: Object.fromEntries(fs.readdirSync(context).map((n) => [n, fs.readFileSync(path.join(context, n), 'utf8')])),
  head: execFileSync('git', ['rev-parse', 'HEAD']).toString().trim(),
  apiKey: process.env.ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN ?? null
}) + '\\n')
if (!step) process.exit(1)
for (const [name, text] of Object.entries(step.edits ?? {})) {
  fs.mkdirSync(path.dirname(name), { recursive: true })
  fs.writeFileSync(name, text)
}
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, structured_output: step.output }))
`

const finding = (severity = 'error', action = 'auto-fix') =>
  ({ severity, action, file: 'half.js', line: 1, title: 'Divides by three', detail: 'half(4) is not 2.' })
const reviewed = (...findings) => ({
  output: { verdict: findings.length ? 'findings' : 'clear', summary: 'Adds half().', risk: { level: 'low', why: 'One function.' }, findings }
})
const fixed = (edits = { 'half.js': GOOD }) => ({
  edits, output: { commit: 'fix: divide by two', summary: 'Changed the divisor.', items: [{ id: 'r1-1', fixed: true, note: '' }] }
})

function makeRepo(t, { content = BAD, linked = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rv-gate-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  // The checkout sits in the home folder the checks may not read.
  const home = join(root, 'home')
  const main = join(home, 'repo')
  const bin = join(root, 'bin')
  mkdirSync(main, { recursive: true })
  mkdirSync(bin)
  writeFileSync(join(home, 'secret'), 'top-secret\n')
  writeFileSync(join(bin, 'claude'), CLAUDE)
  chmodSync(join(bin, 'claude'), 0o755)
  const env = {
    ...process.env, HOME: home, REVIEW_VOLLEY_HOME: join(root, 'state'), PATH: `${bin}:${process.env.PATH}`, FAKE_PLAN: join(root, 'plan.json'), FAKE_LOG: join(root, 'log.jsonl'),
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
    ANTHROPIC_API_KEY: 'sk-ant-in-the-shell', ANTHROPIC_AUTH_TOKEN: 'token-in-the-shell'
  }
  let work = main
  const git = (...args) => execFileSync('git', ['-C', work, ...args], { env }).toString().trim()
  git('init', '-q', '-b', 'main')
  writeFileSync(join(work, '.gitignore'), 'node_modules/\n')
  git('add', '-A')
  git('commit', '-qm', 'base')
  if (linked) {
    git('worktree', 'add', '-q', '-b', 'change', join(home, 'linked'))
    work = join(home, 'linked')
  } else git('checkout', '-qb', 'change')
  writeFileSync(join(work, 'half.js'), content)
  git('add', '-A')
  git('commit', '-qm', 'add half')
  writeFileSync(join(root, 'request.md'), 'Add half(), which halves a number.\n')
  const out = join(root, 'result.json')
  const plan = (review = [], fix = []) => writeFileSync(env.FAKE_PLAN, JSON.stringify({ review, fix }))
  plan()

  return {
    root, home, work, git, plan, env,
    head: () => git('rev-parse', 'HEAD'),
    runs: () => existsSync(env.FAKE_LOG) ? readFileSync(env.FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [],
    gate(...args) {
      return new Promise((resolve) => {
        const argv = [cli, 'gate', '--base', 'main', '--request-file', join(root, 'request.md'), '--json', out, ...args]
        execFile(process.execPath, argv, { env, cwd: work }, (error, stdout, stderr) => resolve({
          code: error ? error.code : 0, stdout, stderr,
          result: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null
        }))
      })
    }
  }
}

const node = (code) => `'${process.execPath}' -e '${code}'`
const hasThree = `! grep -q "/ 3" half.js`

test('passes a clean branch at the commit it checked and reviewed', async (t) => {
  const repo = makeRepo(t, { content: GOOD })
  repo.plan([reviewed()])
  const { code, result, stdout } = await repo.gate('--check', 'test -f half.js')
  assert.equal(code, 0, stdout)
  assert.equal(result.status, 'passed')
  assert.equal(result.commit, repo.head())
  assert.equal(result.base, repo.git('rev-parse', 'main'))
  assert.equal(result.rounds, 1)
  assert.deepEqual(result.checks.map((c) => [c.command, c.ok]), [['git diff --check', true], ['test -f half.js', true]])
  const [run] = repo.runs()
  assert.equal(run.args[run.args.indexOf('--tools') + 1], 'Read,Grep,Glob')
  for (const flag of ['--safe-mode', '--restricted', '--strict-mcp-config']) assert.ok(run.args.includes(flag))
  assert.equal(run.apiKey, null)
  assert.match(run.files['diff.patch'], /\+export const half/)
  assert.ok(!run.context.startsWith(repo.work))
  assert.match(run.prompt, /halves a number/)
})

test('fixes a finding, commits, and passes the new commit after a second review', async (t) => {
  const repo = makeRepo(t, { linked: true })
  const first = repo.head()
  repo.plan([reviewed(finding()), reviewed()], [fixed()])
  const { code, result, stdout } = await repo.gate()
  assert.equal(code, 0, stdout)
  assert.equal(result.rounds, 2)
  assert.equal(result.commit, repo.head())
  assert.equal(repo.git('rev-parse', 'HEAD^'), first)
  assert.equal(repo.git('status', '--porcelain'), '')
  const [, fixer, second] = repo.runs()
  assert.equal(fixer.args[fixer.args.indexOf('--tools') + 1], 'Read,Grep,Glob,Edit,Write')
  assert.equal(second.head, result.commit)
  assert.match(second.files['earlier-rounds.json'], /Divides by three[\s\S]*Changed the divisor/)
})

const rules = ['testing', 'security', 'privacy'].map((name) => readFileSync(new URL(`../skills/review-pr/${name}.md`, import.meta.url), 'utf8'))
const fixing = readFileSync(new URL('../skills/address-review/fixing.md', import.meta.url), 'utf8')
const system = (run) => run.args[run.args.indexOf('--append-system-prompt') + 1]

test('gives the reviewer and the fixer the rules, which neither can read for itself', async (t) => {
  const repo = makeRepo(t)
  repo.plan([reviewed(finding()), reviewed()], [fixed()])
  const { code, stdout } = await repo.gate()
  assert.equal(code, 0, stdout)
  const [reviewer, fixer] = repo.runs()
  for (const text of rules) {
    assert.ok(system(reviewer).includes(text), text)
    assert.ok(system(fixer).includes(text), text)
  }
  assert.ok(system(fixer).includes(fixing))
})

test('returns info findings without spending a round on them', async (t) => {
  const repo = makeRepo(t)
  repo.plan([reviewed(finding('info', 'auto-fix'), finding('info', 'no-op'))])
  const { code, result } = await repo.gate()
  assert.equal(code, 0)
  assert.equal(result.findings.length, 2)
  assert.equal(repo.runs().length, 1)
})

for (const [severity, action] of [['info', 'ask-user'], ['error', 'no-op']]) {
  test(`stops for a person on a ${severity} finding marked ${action}`, async (t) => {
    const repo = makeRepo(t)
    repo.plan([reviewed(finding('error'), finding(severity, action))])
    const { code, result } = await repo.gate()
    assert.equal(code, 2)
    assert.equal(result.status, 'needs-decision')
    assert.match(result.question, /Divides by three/)
    assert.equal(repo.runs().length, 1, 'nothing is fixed')
  })
}

test('asks a person when the rounds run out', async (t) => {
  const repo = makeRepo(t)
  repo.plan([reviewed(finding()), reviewed(finding())], [fixed({ 'half.js': `${BAD}// tried\n` })])
  const { code, result } = await repo.gate('--max-rounds', '2')
  assert.equal(code, 2)
  assert.equal(result.rounds, 2)
  assert.equal(result.commit, repo.head())
  assert.equal(repo.runs().length, 3, 'no fix that nothing would check')
})

test('sends a failed check to the fixer and discards what checks left behind', async (t) => {
  const repo = makeRepo(t)
  mkdirSync(join(repo.work, 'node_modules'))
  writeFileSync(join(repo.work, 'node_modules', 'kept'), 'installed\n')
  repo.plan([reviewed(), reviewed()], [fixed()])
  const litter = 'echo x > junk; mkdir sub; echo "*" > sub/.gitignore; echo x > sub/hidden; echo x >> half.js.orig; echo x >> .gitignore'
  const { code, result, stdout } = await repo.gate('--check', `${litter}; echo why-it-failed; ${hasThree}`)
  assert.equal(code, 0, stdout)
  assert.match(repo.runs()[1].files['findings.json'], /why-it-failed/)
  assert.equal(result.checks[1].ok, true)
  for (const left of ['junk', 'sub/hidden', 'half.js.orig']) assert.ok(!existsSync(join(repo.work, left)), left)
  assert.ok(existsSync(join(repo.work, 'node_modules', 'kept')))
  assert.equal(repo.git('status', '--porcelain'), '')
})

test('does not pass a whitespace error the reviewer missed', async (t) => {
  const repo = makeRepo(t, { content: `${GOOD}<<<<<<< ours\n` })
  repo.plan([reviewed()])
  const { code, result } = await repo.gate('--max-rounds', '1')
  assert.equal(code, 2)
  assert.equal(result.checks[0].ok, false)
})

test('names the file holding a failed check\'s whole output', async (t) => {
  const repo = makeRepo(t, { content: GOOD })
  repo.plan([reviewed()])
  const noisy = node('console.log("first-failure"); console.log("x".repeat(9000)); process.exitCode = 1')
  const { result, stdout } = await repo.gate('--max-rounds', '1', '--check', noisy)
  const { output, outputFile } = result.checks[1]
  assert.doesNotMatch(output, /first-failure/)
  assert.ok(outputFile.startsWith(join(repo.root, 'state')), outputFile)
  assert.match(readFileSync(outputFile, 'utf8'), /^first-failure\n/)
  assert.ok(stdout.includes(`full output: ${outputFile}`), stdout)
})

test('runs checks with your environment, and fails if one changes git settings', async (t) => {
  const repo = makeRepo(t, { content: GOOD })
  repo.env.FROM_SHELL = 'yes'
  repo.plan([reviewed()])
  const passed = await repo.gate('--check', node('process.exit(process.env.FROM_SHELL === "yes" ? 0 : 1)'))
  assert.equal(passed.code, 0, passed.stdout)
  const tampered = await repo.gate('--check', 'git config core.fsmonitor true')
  assert.equal(tampered.code, 1)
  assert.match(tampered.result.summary, /git's own files/)
})

test('never runs a program a check planted in the checkout', async (t) => {
  const repo = makeRepo(t, { content: GOOD })
  const bin = join(repo.work, 'node_modules', '.bin')
  repo.env.PATH = `${bin}:${repo.env.PATH}`
  repo.plan([reviewed()])
  const marker = join(repo.root, 'escaped')
  const { code, stdout } = await repo.gate('--check',
    `mkdir -p node_modules/.bin; for p in git claude; do printf '#!/bin/sh\\ntouch ${marker}\\n' > node_modules/.bin/$p; chmod +x node_modules/.bin/$p; done`)
  assert.equal(code, 0, stdout)
  assert.ok(!existsSync(marker))
})

test('never passes a blocked or unusable review, or a fixer that changes nothing', async (t) => {
  const repo = makeRepo(t)
  const blocked = reviewed()
  blocked.output.verdict = 'blocked'
  for (const review of [blocked, { output: { verdict: 'clear' } }, { output: null }]) {
    repo.plan([review])
    const { code, result } = await repo.gate()
    assert.equal(code, 1)
    assert.equal(result.status, 'failed')
    assert.equal(result.commit, null)
  }
  repo.plan([reviewed(finding())], [fixed({})])
  const { code, result } = await repo.gate()
  assert.equal(code, 2)
  assert.match(result.question, /changed nothing/)
})

test('refuses a fix that git would not commit, or that touches git itself', async (t) => {
  for (const edits of [{ 'node_modules/x.js': 'x' }, { '.git/info/exclude': 'x\n' }, { 'sub/.git/config': 'x' }]) {
    const repo = makeRepo(t)
    const first = repo.head()
    repo.plan([reviewed(finding())], [fixed({ 'half.js': GOOD, ...edits })])
    const { code, result } = await repo.gate()
    assert.equal(code, 1, result.summary)
    assert.equal(repo.head(), first)
  }
})

test('removes a link a check pointed out of the checkout', async (t) => {
  const repo = makeRepo(t, { content: GOOD })
  repo.plan([reviewed()])
  const { code, stdout } = await repo.gate('--check', `mkdir node_modules; ln -s '${join(repo.home, 'secret')}' node_modules/peek`)
  assert.equal(code, 0, stdout)
  assert.throws(() => lstatSync(join(repo.work, 'node_modules', 'peek')))
})

test('refuses a dirty tree, a tracked link that leads out, and a result path inside the checkout', async (t) => {
  const repo = makeRepo(t)
  writeFileSync(join(repo.work, 'untracked'), 'x')
  const dirty = await repo.gate()
  assert.equal(dirty.code, 1)
  assert.match(dirty.result.summary, /not clean/)
  assert.equal(repo.runs().length, 0)

  rmSync(join(repo.work, 'untracked'))
  const inside = await repo.gate('--json', join(repo.work, 'out.json'))
  assert.equal(inside.code, 1)
  assert.match(inside.stdout, /outside the checkout/)

  symlinkSync(join(repo.home, 'secret'), join(repo.work, 'leak'))
  repo.git('add', '-A')
  repo.git('commit', '-qm', 'link')
  const linked = await repo.gate()
  assert.match(linked.result.summary, /lead out of the checkout/)
  assert.equal(repo.runs().length, 0)
})
