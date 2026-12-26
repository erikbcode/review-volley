// Checks are your commands, run in your shell with your access, so they work the same on every
// system. They run code from the branch (its tests, for example), and nothing confines that code.
import { spawn, spawnSync } from 'node:child_process'

const TIMEOUT_MS = 10 * 60_000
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

export async function runCheck({ worktree, command, timeoutMs = TIMEOUT_MS }) {
  return new Promise((done) => {
    const child = spawn(command, { cwd: worktree, shell: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    running.add(child)
    let output = ''
    let note = ''
    const keep = (chunk) => (output = (output + chunk).slice(-6000))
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
      done({ command, ok: code === 0 && !note, output: `${output}${note}` })
    })
  })
}
