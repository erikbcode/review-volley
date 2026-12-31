// Checks are your commands, run in your shell with your access, so they work the same on every
// system. They run code from the branch (its tests, for example), and nothing confines that code.
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homeDir } from './store.mjs'

const TIMEOUT_MS = 10 * 60_000
const LOGS_KEPT = 20
const LOG_BYTES = 50 * 1024 * 1024
const running = new Set()

export function killChecks() {
  for (const child of running) killTree(child)
}

// Everything the check started, so nothing left in the background keeps changing files.
function killTree(child) {
  if (process.platform === 'win32') return void spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'])
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {}
}

function removeOldLogs(dir, current) {
  const others = readdirSync(dir)
    .map((name) => join(dir, name))
    .filter((path) => path.endsWith('.log') && path !== current)
    .map((path) => ({ path, at: statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.at - a.at)
  for (const { path } of others.slice(LOGS_KEPT - 1)) rmSync(path, { force: true })
}

function openLog(dir, limit) {
  const path = join(dir, `${randomUUID()}.log`)
  let file = null
  let left = limit
  let failure = null
  const discard = () => {
    try {
      if (file !== null) closeSync(file)
      file = null
      rmSync(path, { force: true })
    } catch {}
  }
  const attempt = (step) => {
    if (failure) return
    try {
      step()
    } catch (error) {
      failure = error.message
      discard()
    }
  }
  attempt(() => {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    file = openSync(path, 'wx', 0o600)
  })
  return {
    write: (text) => attempt(() => {
      if (left < 0) return
      const bytes = Buffer.from(text)
      writeFileSync(file, bytes.subarray(0, left))
      left -= bytes.length
      if (left < 0) writeFileSync(file, `\n[cut: only the first ${limit} bytes are saved]\n`)
    }),
    discard,
    keep(note) {
      attempt(() => {
        writeFileSync(file, note)
        closeSync(file)
        file = null
      })
      if (failure) return { failure }
      try {
        removeOldLogs(dir, path)
      } catch {}
      return { path }
    }
  }
}

export async function runCheck({
  worktree, command, timeoutMs = TIMEOUT_MS, logDir = join(homeDir(), 'check-output'), logBytes = LOG_BYTES
}) {
  return new Promise((done) => {
    const child = spawn(command, { cwd: worktree, shell: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    running.add(child)
    let output = ''
    let note = ''
    const log = openLog(resolve(logDir), logBytes)
    const keep = (chunk) => {
      log.write(chunk)
      output = (output + chunk).slice(-6000)
    }
    child.stdout.setEncoding('utf8').on('data', keep)
    child.stderr.setEncoding('utf8').on('data', keep)
    const timer = setTimeout(() => {
      note = `\ntimed out after ${timeoutMs / 1000} s`
      killTree(child)
    }, timeoutMs)
    let drain
    child.on('exit', () => {
      killTree(child)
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
      const result = { command, ok: code === 0 && !note, output: `${output}${note}` }
      if (result.ok) {
        log.discard()
        return done(result)
      }
      const saved = log.keep(note)
      if (saved.path) result.outputFile = saved.path
      else result.output += `\nfull output not saved: ${saved.failure}`
      done(result)
    })
  })
}
