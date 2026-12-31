import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runCheck } from '../lib/checks.mjs'

function folder(t) {
  const root = mkdtempSync(join(tmpdir(), 'rv-checks-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const logDir = join(root, 'logs')
  const run = (script, options) => {
    writeFileSync(join(root, 'check.cjs'), script)
    return runCheck({ worktree: root, command: `"${process.execPath}" check.cjs`, logDir, ...options })
  }
  return { root, logDir, run }
}

const EARLY = `process.stdout.write('first-failure\\n' + 'x'.repeat(100_000) + '\\n')
process.stdout.write('last-line\\n')
process.exitCode = 1`

test('saves all the output of a failed check, for you alone', async (t) => {
  const { run } = folder(t)
  const result = await run(EARLY)
  assert.equal(result.ok, false)
  assert.equal(result.output.length, 6000)
  assert.doesNotMatch(result.output, /first-failure/)
  const saved = readFileSync(result.outputFile, 'utf8')
  assert.equal(saved.length, 'first-failure\n'.length + 100_001 + 'last-line\n'.length)
  assert.match(saved, /^first-failure\n/)
  assert.match(saved, /last-line/)
  if (process.platform !== 'win32') assert.equal(statSync(result.outputFile).mode & 0o777, 0o600)
})

test('saves what a timed-out check printed, and that it timed out', async (t) => {
  const { run } = folder(t)
  const result = await run(`console.error('got-this-far'); setInterval(() => {}, 1000)`, { timeoutMs: 3000 })
  assert.equal(result.ok, false)
  assert.equal(readFileSync(result.outputFile, 'utf8'), 'got-this-far\n\ntimed out after 3 s')
})

test('keeps no file for a passing check', async (t) => {
  const { run, logDir } = folder(t)
  const result = await run(`console.log('fine')`)
  assert.deepEqual([result.ok, result.output, 'outputFile' in result], [true, 'fine\n', false])
  assert.deepEqual(readdirSync(logDir), [])
})

test('keeps the newest 20 files', async (t) => {
  const { run, logDir } = folder(t)
  mkdirSync(logDir)
  for (let age = 1; age <= 25; age++) {
    const path = join(logDir, `old-${age}.log`)
    writeFileSync(path, '')
    const at = new Date(Date.now() - age * 60_000)
    utimesSync(path, at, at)
  }
  const result = await run(`process.exitCode = 1`)
  assert.ok(existsSync(result.outputFile))
  const old = Array.from({ length: 19 }, (_, i) => `old-${i + 1}.log`)
  assert.deepEqual(readdirSync(logDir).filter((name) => name.startsWith('old-')).sort(), old.sort())
  assert.equal(readdirSync(logDir).length, 20)
})

test('saves only the start of output past the limit, and says so', async (t) => {
  const { run } = folder(t)
  const result = await run(EARLY, { logBytes: 20 })
  assert.equal(readFileSync(result.outputFile, 'utf8'), 'first-failure\nxxxxxx\n[cut: only the first 20 bytes are saved]\n')
  assert.match(result.output, /last-line/)
})

test('keeps the verdict and says why when the output cannot be saved', async (t) => {
  const { root, run } = folder(t)
  writeFileSync(join(root, 'taken'), '')
  const logDir = join(root, 'taken', 'logs')
  const failed = await run(`console.log('why'); process.exitCode = 1`, { logDir })
  assert.equal(failed.ok, false)
  assert.equal('outputFile' in failed, false)
  assert.match(failed.output, /^why\n\nfull output not saved: .*ENOTDIR/)
  const passed = await run(`console.log('fine')`, { logDir })
  assert.deepEqual([passed.ok, passed.output], [true, 'fine\n'])
})
