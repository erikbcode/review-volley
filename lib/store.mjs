import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function homeDir(env = process.env) {
  if (env.REVIEW_VOLLEY_HOME) return env.REVIEW_VOLLEY_HOME
  return join(env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'review-volley')
}

export function openStore(dir = homeDir()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const read = (name, fallback) => {
    try {
      return JSON.parse(readFileSync(join(dir, name), 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return fallback
      throw new Error(`cannot read ${join(dir, name)}: ${error.message}`)
    }
  }
  // Rename so an interrupted write never leaves a half file that forgets reviewed heads.
  const write = (name, value) => {
    const temp = join(dir, `${name}.${process.pid}.tmp`)
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, join(dir, name))
  }
  return {
    dir,
    config: () => read('config.json', { repos: {} }),
    saveConfig: (config) => write('config.json', config),
    state: () => read('state.json', { pulls: {}, runs: [] }),
    saveState: (state) => write('state.json', state),
    record: (entry) => appendFileSync(join(dir, 'reviews.jsonl'), `${JSON.stringify(entry)}\n`, { mode: 0o600 }),
    // Setup and watch both rewrite state, so only one of them may run at a time.
    lock() {
      const path = join(dir, 'lock')
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          writeFileSync(path, String(process.pid), { flag: 'wx' })
          return () => rmSync(path, { force: true })
        } catch (error) {
          if (error.code !== 'EEXIST') throw error
          const owner = Number(readFileSync(path, 'utf8'))
          if (alive(owner)) throw new Error(`another review-volley (process ${owner}) is using ${dir}; stop it first`)
          rmSync(path, { force: true })
        }
      }
      throw new Error(`cannot lock ${dir}`)
    }
  }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}
