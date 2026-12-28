// Intent: "for each new or updated non-draft PR, starts a headless run in a fresh worktree at that
// exact head that posts inline comments", "reviewer read-only; never approve or merge".
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { REPO, fixture, makeWorld } from './helpers.mjs'

// Review only: with fixing on, a finding starts an author run whose push is reviewed again
// (answer.test.mjs).
const setUp = async (t) => {
  const world = makeWorld(t)
  await world.run('setup', REPO, '--no-fix')
  return world
}

test('reviews a new pull request at its exact head and posts a comment review', async (t) => {
  const world = await setUp(t)
  const sha = world.open(7)
  await world.run('watch', '--once')

  const [run] = world.claudeRuns()
  assert.equal(run.head, sha)
  assert.match(run.diff, /values\.length - 1/)
  assert.ok(!existsSync(run.cwd), 'the worktree is removed after the review')

  const [review] = world.read().reviews
  assert.equal(review.event, 'COMMENT')
  assert.equal(review.commit_id, sha)
  assert.deepEqual(review.comments.map((c) => [c.path, c.line, c.side]), [['stats.js', 2, 'RIGHT'], ['stats.js', 2, 'RIGHT']])
  assert.match(review.comments[0].body, /Off-by-one divisor/)
  // The approved verdict carries a risk rating; the recorded review rated this change high.
  assert.match(review.body, /\*\*Risk: high\.\*\* average\(\) now returns wrong results/)
})

test('reviews each head once, and again after a push', async (t) => {
  const world = await setUp(t)
  world.open(7)
  await world.run('watch', '--once')
  await world.run('watch', '--once')
  assert.equal(world.claudeRuns().length, 1)

  const next = world.push(7)
  await world.run('watch', '--once')
  assert.equal(world.claudeRuns().length, 2)
  assert.equal(world.claudeRuns()[1].head, next)
  assert.deepEqual(world.read().reviews.map((r) => r.commit_id)[1], next)
})

test('skips a draft until it is marked ready', async (t) => {
  const world = await setUp(t)
  world.open(8, { draft: true })
  await world.run('watch', '--once')
  assert.equal(world.claudeRuns().length, 0)

  world.edit((github) => (github.pulls[0].draft = false))
  await world.run('watch', '--once')
  assert.equal(world.claudeRuns().length, 1)
})

test('setup leaves pull requests already open until their next commit', async (t) => {
  const world = makeWorld(t)
  world.open(3)
  await world.run('setup', REPO)
  await world.run('watch', '--once')
  assert.equal(world.claudeRuns().length, 0)

  world.push(3)
  await world.run('watch', '--once')
  assert.equal(world.claudeRuns().length, 1)
})

test('setup --review-open reviews pull requests already open', async (t) => {
  const world = makeWorld(t)
  world.open(3)
  await world.run('setup', REPO, '--review-open')
  await world.run('watch', '--once')
  assert.equal(world.claudeRuns().length, 1)
})

test('does not review a head again after local history is lost', async (t) => {
  const world = await setUp(t)
  world.open(7)
  await world.run('watch', '--once')
  rmSync(join(world.home, 'state.json'))
  await world.run('watch', '--once')
  assert.equal(world.claudeRuns().length, 1)
  assert.equal(world.read().reviews.length, 1)
})

test('keeps the findings when GitHub rejects the inline positions', async (t) => {
  const world = await setUp(t)
  world.open(7)
  world.edit((github) => (github.rejectInline = true))
  await world.run('watch', '--once')
  const [review] = world.read().reviews
  assert.deepEqual(review.comments, [])
  assert.match(review.body, /`stats\.js:2`.*Off-by-one divisor/)
  assert.match(review.body, /`stats\.js:2`.*Removed empty-array guard/)
})

test('runs claude with read-only tools, no customizations and no API key', async (t) => {
  const world = await setUp(t)
  world.open(7, { symlink: true })
  await world.run('watch', '--once')
  const [run] = world.claudeRuns()
  const after = (flag) => run.args[run.args.indexOf(flag) + 1]
  assert.equal(after('--tools'), 'Read,Grep,Glob')
  assert.equal(after('--permission-mode'), 'dontAsk')
  for (const flag of ['--safe-mode', '--restricted', '--strict-mcp-config', '--no-session-persistence']) {
    assert.ok(run.args.includes(flag), flag)
  }
  assert.ok(!run.args.includes('--allowedTools'), 'an allow rule would widen where the tools reach')
  for (const name of ['testing', 'security', 'privacy']) {
    const rules = readFileSync(new URL(`../skills/review-pr/${name}.md`, import.meta.url), 'utf8')
    assert.ok(after('--append-system-prompt').includes(rules), name)
  }
  assert.equal(run.apiKey, null)
  assert.deepEqual(run.link, { isLink: false })
})

test('a failed run posts nothing and waits before retrying', async (t) => {
  const world = await setUp(t)
  world.open(7)
  writeFileSync(world.result, JSON.stringify({ ...fixture('claude-result.json'), is_error: true, structured_output: undefined, result: 'limit reached' }))
  world.env.FAKE_CLAUDE_EXIT = '1'
  const out = await world.run('watch', '--once')
  assert.match(out, /claude failed: limit reached; retrying in 5 min/)
  await world.run('watch', '--once')
  assert.equal(world.claudeRuns().length, 1)
  assert.deepEqual(world.read().reviews, [])
})

test('starts no more reviews in an hour than the limit', async (t) => {
  const world = makeWorld(t)
  await world.run('setup', REPO, '--max-per-hour', '1')
  world.open(1)
  world.open(2)
  await world.run('watch', '--once')
  await world.run('watch', '--once')
  assert.equal(world.claudeRuns().length, 1)
})

// Intent: "report plan usage and wall time per review".
test('records wall time and token use for each review', async (t) => {
  const world = await setUp(t)
  world.open(7)
  await world.run('watch', '--once')
  const entry = JSON.parse(readFileSync(join(world.home, 'reviews.jsonl'), 'utf8'))
  const { usage } = fixture('claude-result.json')
  assert.equal(entry.risk.level, 'high')
  assert.equal(entry.usage.outputTokens, usage.output_tokens)
  assert.equal(entry.usage.cacheReadTokens, usage.cache_read_input_tokens)
  assert.ok(Number.isInteger(entry.wallSeconds))
})

// Intent: stopping the watcher with Ctrl-C or SIGTERM ends quietly, with no "poll failed" line and
// no raw API output in the log.
test('stopping the watcher during a GitHub call ends quietly', async (t) => {
  for (const path of ['user', 'repos/owner/repo/pulls', 'repos/owner/repo/pulls/7']) {
    const world = await setUp(t)
    world.open(7)
    world.edit((github) => (github.cut = { path, how: 'stop' }))
    const { code, stdout, stderr } = await world.exec('watch')
    const lines = stdout.trim().split('\n').map((line) => line.replace(/^\S+ /, ''))
    assert.deepEqual(lines, ['watching owner/repo every 60 s; press Ctrl-C to stop', 'stopping'], path)
    assert.equal(stderr, '', path)
    assert.equal(code, 0, path)
  }
})

// Intent: a GitHub call that fails or is cut off logs no response body, so account details never
// reach the watcher's log.
test('a GitHub call cut off after it answered logs none of the answer', async (t) => {
  const world = await setUp(t)
  world.edit((github) => (github.cut = { path: 'user', how: 'kill' }))
  const { code, stdout, stderr } = await world.exec('watch', '--once')
  assert.equal(stderr, 'review-volley: gh api was stopped by SIGKILL\n')
  assert.equal(stdout, '')
  assert.equal(code, 1)
})
