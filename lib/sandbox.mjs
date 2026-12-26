// Checks run code from the branch (its tests, for example), so they get a macOS sandbox: no network,
// no reading your home folder, writes only inside the checkout and a private temp folder, and no
// writes to git's data.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'

const SANDBOX = '/usr/bin/sandbox-exec'
const TIMEOUT_MS = 10 * 60_000
const running = new Set()

const real = (path) => {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}
const quote = (path) => JSON.stringify(real(path) ?? path)

// There is no unsandboxed fallback.
export function assertSandbox() {
  if (process.platform !== 'darwin') {
    throw new Error('checks need the macOS sandbox (sandbox-exec), and they are never run without one')
  }
  const probe = spawnSync(SANDBOX, ['-p', '(version 1)(allow default)', '/usr/bin/true'])
  if (probe.status !== 0) {
    throw new Error('sandbox-exec cannot start here (is this already inside a sandbox?), and checks are never run without it')
  }
}

// Where gh keeps its login, which may be outside your home folder.
function ghFolder(env) {
  return resolve(env.GH_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'gh'))
}

// Tools installed under your home folder (nvm, for example) still need to be readable.
function toolFolders(home) {
  return (process.env.PATH ?? '')
    .split(delimiter)
    .map(real)
    .filter((path) => path?.startsWith(`${home}/`))
    .map((path) => dirname(path)) // .../bin -> the installation, which holds lib/
    .filter((path) => path !== home && path !== join(home, '.local'))
}

function profile({ worktree, temp, gitDirs }) {
  const home = realpathSync(homedir())
  const subpaths = (paths) => paths.map((path) => `(subpath ${quote(path)})`).join(' ')
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    // Local sockets only inside the private temp folder: no Docker or other services.
    `(allow network* (local unix-socket (subpath ${quote(temp)})))`,
    `(allow network* (remote unix-socket (subpath ${quote(temp)})))`,
    // Both can have another program, outside the sandbox, do something for the check.
    '(deny appleevent-send)',
    '(deny lsopen)',
    `(deny file-read-data (subpath ${JSON.stringify(home)}))`,
    `(allow file-read-data ${subpaths([worktree, temp, ...gitDirs, ...toolFolders(home)])})`,
    `(deny file-read-data (subpath ${quote(ghFolder(process.env))}))`,
    '(deny file-write*)',
    `(allow file-write* ${subpaths([worktree, temp])} (subpath "/dev"))`,
    // Last rule wins: a plain checkout holds its .git inside the folder that is writable.
    `(deny file-write* (literal ${quote(join(worktree, '.git'))}) ${subpaths([join(worktree, '.git'), ...gitDirs])})`
  ].join('\n')
}

// Environment variables are passed by name, so unknown secrets are left behind.
const PASSED = /^(PATH|LANG|LC_\w+|TERM|SHELL|USER|LOGNAME)$/
const checkEnv = (temp) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED.test(name))),
  HOME: temp,
  TMPDIR: temp
})

export function killChecks() {
  for (const child of running) killGroup(child)
}

// The whole process group, so nothing a check left in the background keeps changing files.
function killGroup(child) {
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {}
}

export async function runCheck({ worktree, gitDirs, command, timeoutMs = TIMEOUT_MS }) {
  const temp = mkdtempSync(join(tmpdir(), 'review-volley-check-'))
  try {
    return await new Promise((done) => {
      const child = spawn(SANDBOX, ['-p', profile({ worktree, temp, gitDirs }), '/bin/sh', '-c', command], {
        cwd: worktree, env: checkEnv(temp), stdio: ['ignore', 'pipe', 'pipe'], detached: true
      })
      running.add(child)
      let output = ''
      let note = ''
      const keep = (chunk) => (output = (output + chunk).slice(-6000))
      child.stdout.setEncoding('utf8').on('data', keep)
      child.stderr.setEncoding('utf8').on('data', keep)
      const timer = setTimeout(() => {
        note = `\ntimed out after ${timeoutMs / 1000} s`
        killGroup(child)
      }, timeoutMs)
      let drain
      child.on('exit', () => {
        killGroup(child)
        // A process that left the group can hold the pipes open for ever.
        drain = setTimeout(() => {
          child.stdout.destroy()
          child.stderr.destroy()
        }, 2000)
      })
      child.on('error', (error) => (note = `\n${error.message}`))
      child.on('close', (code) => {
        running.delete(child)
        clearTimeout(timer)
        clearTimeout(drain)
        done({ command, ok: code === 0 && !note, output: `${output}${note}` })
      })
    })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
