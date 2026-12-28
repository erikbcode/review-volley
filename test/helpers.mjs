// A real git remote, with stand-ins for gh and claude on PATH, so tests drive the real command.
import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../cli/review-volley.mjs', import.meta.url))
export const fixture = (name) => JSON.parse(readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8'))
export const REPO = 'owner/repo'

const BASE = `export function average(values) {
  if (values.length === 0) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}
`
const DEFECT = `export function average(values) {
  return values.reduce((sum, value) => sum + value, 0) / (values.length - 1)
}
`

const GH = `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args[0] !== 'api') process.exit(0)
const { execFileSync } = require('node:child_process')
const file = process.env.FAKE_GITHUB
const world = JSON.parse(fs.readFileSync(file, 'utf8'))
// As on GitHub, a push to a branch moves its pull request's head.
const remote = (...a) => execFileSync('git', ['-C', world.remote, ...a]).toString().trim()
for (const pull of world.pulls) {
  pull.head.sha = remote('rev-parse', 'refs/heads/' + pull.head.ref)
  remote('update-ref', 'refs/pull/' + pull.number + '/head', pull.head.sha)
}
const method = args[2]
const [path, query] = args[3].split('?')
const save = () => fs.writeFileSync(file, JSON.stringify(world))
// A call cut off after GitHub answered: "stop" is the watcher stopped meanwhile, so this call waits
// until the watcher ends it; "kill" is the call killed from outside, as by its timeout or the system.
const cut = world.cut?.path === path ? world.cut.how : null
const out = (value) => process.stdout.write(JSON.stringify(value), () => {
  if (cut === 'kill') process.kill(process.pid, 'SIGKILL')
  if (cut === 'stop') {
    process.kill(process.ppid, 'SIGTERM')
    setTimeout(() => {}, 10_000)
  }
})
const number = Number(path.split('/')[4])
const now = () => new Date().toISOString()
const body = () => JSON.parse(fs.readFileSync(0, 'utf8'))
const me = { login: 'author', type: 'User' }
const permission = /collaborators\\/([^/]+)\\/permission$/.exec(path)
if (path === 'user') out({ ...world.user, login: me.login })
else if (path === 'repos/owner/repo') out({ full_name: 'owner/repo', clone_url: world.remote, default_branch: 'main' })
else if (permission) {
  world.lookups.push(decodeURIComponent(permission[1]))
  save()
  out(world.permissions[decodeURIComponent(permission[1])])
}
else if (/issues\\/\\d+\\/comments$/.test(path) && method === 'GET') out(world.comments.filter((c) => c.number === number))
else if (/pulls\\/\\d+\\/comments$/.test(path)) out(world.lineComments.filter((c) => c.number === number))
else if (/issues\\/\\d+\\/comments$/.test(path)) {
  world.comments.push({ number, id: world.nextId++, user: me, created_at: now(), ...body() })
  save()
  out({})
} else if (/pulls\\/\\d+\\/comments\\/\\d+\\/replies$/.test(path)) {
  const root = Number(path.split('/')[6])
  world.lineComments.push({ number, id: world.nextId++, user: me, created_at: now(), in_reply_to_id: root, path: 'stats.js', line: 2, ...body() })
  save()
  out({})
}
else if (path === 'repos/owner/repo/pulls') out(/page=1$/.test(query) ? world.pulls.filter((p) => p.state === 'open') : [])
else if (path.endsWith('/reviews') && method === 'GET') out(world.reviews.filter((r) => r.number === number))
else if (path.endsWith('/reviews')) {
  const review = body()
  if (world.rejectInline && review.comments.length) {
    process.stderr.write('gh: Unprocessable Entity (HTTP 422)')
    process.exit(1)
  }
  const id = world.nextId++
  world.reviews.push({ number, id, user: me, state: 'COMMENTED', submitted_at: now(), ...review })
  for (const comment of review.comments) {
    world.lineComments.push({ number, id: world.nextId++, user: me, created_at: now(), pull_request_review_id: id, ...comment })
  }
  save()
  out({ id: world.reviews.length })
} else if (method === 'GET') out(world.pulls.find((p) => p.number === number))
else {
  process.stderr.write('gh: a write the kit must never send: ' + method + ' ' + path)
  process.exit(1)
}
`

const CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const args = process.argv.slice(2)
if (args[0] === '--help') {
  process.stdout.write('--safe-mode --restricted --strict-mcp-config --tools <t> --permission-mode <m> --no-session-persistence --json-schema <s> --append-system-prompt <p> --add-dir <d>')
  process.exit(0)
}
if (args[0] === 'auth') process.exit(0)
const context = args[args.indexOf('--add-dir') + 1]
const envelope = JSON.parse(fs.readFileSync(process.env.FAKE_CLAUDE_RESULT))
// An author run: apply the planned edits, then answer each comment the way the plan says.
if (args[args.indexOf('--json-schema') + 1].includes('"commit"')) {
  const plan = JSON.parse(fs.readFileSync(process.env.FAKE_AUTHOR, 'utf8'))
  const comments = JSON.parse(fs.readFileSync(context + '/comments.json', 'utf8'))
  const tools = args[args.indexOf('--tools') + 1]
  fs.appendFileSync(process.env.FAKE_AUTHOR_LOG, JSON.stringify({
    args, tools, comments, stats: fs.readFileSync('stats.js', 'utf8'), prompt: fs.readFileSync(0, 'utf8')
  }) + '\\n')
  for (const [name, text] of Object.entries(plan.edits)) {
    fs.mkdirSync(require('node:path').dirname(name), { recursive: true })
    fs.writeFileSync(name, text)
  }
  if (plan.meanwhile) execFileSync('sh', ['-c', plan.meanwhile])
  const items = comments.answer.map((c) => ({ id: c.id, action: plan.action, reply: plan.reply }))
  process.stdout.write(JSON.stringify({ ...envelope, structured_output: { commit: 'fix: restore the mean', items } }))
  process.exit(0)
}
let link = null
try {
  link = { isLink: fs.lstatSync('outside').isSymbolicLink() }
} catch {}
fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({
  args, link,
  cwd: process.cwd(),
  head: execFileSync('git', ['rev-parse', 'HEAD']).toString().trim(),
  stats: fs.readFileSync('stats.js', 'utf8'),
  diff: fs.readFileSync(context + '/diff.patch', 'utf8'),
  prompt: fs.readFileSync(0, 'utf8'),
  apiKey: process.env.ANTHROPIC_API_KEY ?? null
}) + '\\n')
process.stdout.write(fs.readFileSync(process.env.FAKE_CLAUDE_RESULT))
process.exit(Number(process.env.FAKE_CLAUDE_EXIT || 0))
`

export function makeWorld(t) {
  const root = mkdtempSync(join(tmpdir(), 'rv-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const work = join(root, 'work')
  const remote = join(root, 'remote.git')
  const bin = join(root, 'bin')
  const home = join(root, 'home')
  mkdirSync(work)
  mkdirSync(bin)
  const gitEnv = {
    ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com'
  }
  const git = (...args) => execFileSync('git', ['-C', work, ...args], { env: gitEnv }).toString().trim()
  const commit = (content, message) => {
    writeFileSync(join(work, 'stats.js'), content)
    git('add', '-A')
    git('commit', '-qm', message)
    return git('rev-parse', 'HEAD')
  }
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env: gitEnv })
  git('init', '-q', '-b', 'main')
  commit(BASE, 'base')
  git('push', '-q', remote, 'main')

  for (const [name, source] of [['gh', GH], ['claude', CLAUDE]]) {
    writeFileSync(join(bin, name), source)
    chmodSync(join(bin, name), 0o755)
  }
  const github = join(root, 'github.json')
  const permission = fixture('permission.json')
  writeFileSync(github, JSON.stringify({
    remote, pulls: [], reviews: [], lineComments: [], comments: [], rejectInline: false, nextId: 100, lookups: [],
    permissions: { maintainer: permission.writer, stranger: permission.outsider }, user: fixture('user.json'), cut: null
  }))
  const result = join(root, 'result.json')
  writeFileSync(result, JSON.stringify(fixture('claude-result.json')))
  const claudeLog = join(root, 'claude.jsonl')
  const author = join(root, 'author.json')
  const authorLog = join(root, 'author.jsonl')
  const env = {
    ...process.env, FAKE_AUTHOR: author, FAKE_AUTHOR_LOG: authorLog,
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com', PATH: `${bin}:${process.env.PATH}`, REVIEW_VOLLEY_HOME: home,
    FAKE_GITHUB: github, FAKE_CLAUDE_LOG: claudeLog, FAKE_CLAUDE_RESULT: result,
    ANTHROPIC_API_KEY: 'sk-ant-in-the-shell'
  }
  const read = () => JSON.parse(readFileSync(github, 'utf8'))
  const edit = (change) => {
    const world = read()
    change(world)
    writeFileSync(github, JSON.stringify(world))
  }
  const publish = (number, sha) =>
    git('push', '-qf', remote, `${sha}:refs/pull/${number}/head`, `${sha}:refs/heads/change-${number}`)
  const lines = (path) => {
    try {
      return readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    } catch {
      return []
    }
  }
  writeFileSync(author, JSON.stringify({ edits: { 'stats.js': BASE }, action: 'auto-fix', reply: 'Restored the divisor and the empty-array guard.' }))

  return {
    home, env, read, edit, result,
    claudeRuns: () => lines(claudeLog),
    authorRuns: () => lines(authorLog),
    // What the next author runs do: edits to make, and the action and reply for every comment.
    plan: (next) => writeFileSync(author, JSON.stringify({ edits: {}, reply: '', ...next })),
    remote: (...args) => execFileSync('git', ['-C', remote, ...args], { env: gitEnv }).toString().trim(),
    // Someone says something on a pull request's conversation.
    say(login, body, number = 7, at = new Date().toISOString()) {
      edit((world) => world.comments.push({
        ...fixture('comment.json'), number, id: world.nextId++, user: { login, type: 'User' }, body, created_at: at
      }))
    },
    // Opens a pull request carrying the planted defect.
    open(number, { draft = false, symlink = false, login = 'author', fork = false, fromDefault = false } = {}) {
      git('checkout', '-q', '-B', `change-${number}`, 'main')
      if (symlink) symlinkSync('/etc/hostname', join(work, 'outside'))
      const sha = commit(DEFECT, 'simplify average')
      publish(number, sha)
      const pull = fixture('pull.json')
      const head = { ...pull.head, sha, ref: fromDefault ? 'main' : `change-${number}`, repo: { full_name: fork ? 'stranger/repo' : REPO } }
      edit((world) => world.pulls.push({ ...pull, number, draft, head, user: { ...pull.user, login }, base: { ...pull.base, ref: 'main' } }))
      return sha
    },
    push(number) {
      git('checkout', '-q', `change-${number}`)
      const sha = commit(`${DEFECT}// more\n`, 'more')
      publish(number, sha)
      edit((world) => (world.pulls.find((p) => p.number === number).head.sha = sha))
      return sha
    },
    async run(...args) {
      const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args], { env })
      return stdout
    },
    // Runs the command to its end, failed or not.
    exec(...args) {
      return new Promise((resolve) => {
        execFile(process.execPath, [cli, ...args], { env }, (error, stdout, stderr) =>
          resolve({ code: error ? error.code : 0, stdout, stderr }))
      })
    }
  }
}
