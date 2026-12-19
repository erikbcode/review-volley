import { spawn } from 'node:child_process'

const running = new Set()

export function killRunning() {
  for (const child of running) child.kill('SIGTERM')
}

export function run(command, args, { input, cwd, env, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    running.add(child)
    const out = []
    const err = []
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    child.on('error', (error) => {
      running.delete(child)
      clearTimeout(timer)
      reject(error.code === 'ENOENT' ? new Error(`${command} is not installed or not on PATH`) : error)
    })
    child.on('close', (code, signal) => {
      running.delete(child)
      clearTimeout(timer)
      const stdout = Buffer.concat(out).toString('utf8')
      const stderr = Buffer.concat(err).toString('utf8')
      if (code === 0 && !timedOut) return resolve(stdout)
      const why = timedOut ? `timed out after ${timeoutMs / 1000} s` : code === null ? `was stopped by ${signal}` : `exited ${code}`
      // Only stderr goes into the message, which is logged: stdout is the answer itself, and a gh call
      // cut off after GitHub answered holds the account's profile or other private data there.
      const said = stderr.trim().slice(-2000)
      const error = new Error(`${command} ${args[0]} ${why}${said ? `: ${said}` : ''}`)
      error.stdout = stdout
      reject(error)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input ?? '')
  })
}
