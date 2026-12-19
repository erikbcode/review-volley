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
const file = process.env.FAKE_GITHUB
const world = JSON.parse(fs.readFileSync(file, 'utf8'))
const method = args[2]
const [path, query] = args[3].split('?')
const save = () => fs.writeFileSync(file, JSON.stringify(world))
const out = (value) => process.stdout.write(JSON.stringify(value))
const number = Number(path.split('/')[4])
if (path === 'user') out({ login: 'reviewer' })
else if (path === 'repos/owner/repo') out({ full_name: 'owner/repo', clone_url: world.remote })
else if (path === 'repos/owner/repo/pulls') out(/page=1$/.test(query) ? world.pulls.filter((p) => p.state === 'open') : [])
else if (path.endsWith('/reviews') && method === 'GET') out(world.reviews.filter((r) => r.number === number))
else if (path.endsWith('/reviews')) {
  const body = JSON.parse(fs.readFileSync(0, 'utf8'))
  if (world.rejectInline && body.comments.length) {
    process.stderr.write('gh: Unprocessable Entity (HTTP 422)')
    process.exit(1)
  }
  world.reviews.push({ number, user: { login: 'reviewer' }, ...body })
  save()
  out({ id: world.reviews.length })
} else out(world.pulls.find((p) => p.number === number))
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
  writeFileSync(github, JSON.stringify({ remote, pulls: [], reviews: [], rejectInline: false }))
  const result = join(root, 'result.json')
  writeFileSync(result, JSON.stringify(fixture('claude-result.json')))
  const claudeLog = join(root, 'claude.jsonl')
  const env = {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, REVIEW_VOLLEY_HOME: home,
    FAKE_GITHUB: github, FAKE_CLAUDE_LOG: claudeLog, FAKE_CLAUDE_RESULT: result,
    ANTHROPIC_API_KEY: 'sk-ant-in-the-shell'
  }
  const read = () => JSON.parse(readFileSync(github, 'utf8'))
  const edit = (change) => {
    const world = read()
    change(world)
    writeFileSync(github, JSON.stringify(world))
  }
  const publish = (number, sha) => git('push', '-qf', remote, `${sha}:refs/pull/${number}/head`)

  return {
    home, env, read, edit, result,
    claudeRuns: () => {
      try {
        return readFileSync(claudeLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      } catch {
        return []
      }
    },
    // Opens a pull request carrying the planted defect.
    open(number, { draft = false, symlink = false } = {}) {
      git('checkout', '-q', '-B', `change-${number}`, 'main')
      if (symlink) symlinkSync('/etc/hostname', join(work, 'outside'))
      const sha = commit(DEFECT, 'simplify average')
      publish(number, sha)
      const pull = fixture('pull.json')
      edit((world) => world.pulls.push({ ...pull, number, draft, head: { ...pull.head, sha }, base: { ...pull.base, ref: 'main' } }))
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
    }
  }
}
