import { run } from './exec.mjs'
import * as github from './github.mjs'
import { REQUIRED_FLAGS, claudeEnv } from './reviewer.mjs'
import { pullKey } from './watch.mjs'

export async function checkTools() {
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('Node 20 or newer is required')
  await run('git', ['--version'])
  await run('gh', ['auth', 'status']).catch((error) => {
    throw new Error(`gh is not ready (install it and run: gh auth login)\n${error.message}`)
  })
  await checkClaude()
}

export async function checkClaude() {
  const help = await run('claude', ['--help'])
  const missing = REQUIRED_FLAGS.filter((flag) => !new RegExp(`${flag}(?![\\w-])`).test(help))
  if (missing.length) throw new Error(`this claude is too old (no ${missing.join(', ')}); run: claude update`)
  // Only the exit status is used; the output names the account and is never read.
  await run('claude', ['auth', 'status'], { env: claudeEnv() }).catch(() => {
    throw new Error('claude is not signed in; run: claude auth login')
  })
}

export async function setup({
  store, repo, reviewOpen = false, model, maxPerHour, maxFixRounds, fix = true, intervalSeconds, log = console.log
}) {
  await checkTools()
  if (fix) {
    await run('git', ['var', 'GIT_COMMITTER_IDENT']).catch(() => {
      throw new Error('git has no name and email to commit fixes with; set them, or use --no-fix')
    })
  }
  const name = repo ?? JSON.parse(await run('gh', ['repo', 'view', '--json', 'nameWithOwner'])).nameWithOwner
  if (!/^[\w.-]+\/[\w.-]+$/.test(name)) throw new Error(`name the repository as owner/repo, not ${name}`)
  const found = await github.getRepo(name)
  const full = found.full_name
  const release = store.lock()
  try {
    const config = store.config()
    const known = Boolean(config.repos[full])
    // Comments made before fixing was switched on are never answered.
    const fixSince = config.repos[full]?.fixSince ?? Math.floor(Date.now() / 1000) * 1000
    config.repos[full] = { remote: found.clone_url, fix, ...(fix ? { fixSince } : {}) }
    config.maxFixRounds = maxFixRounds ?? config.maxFixRounds ?? 3
    config.maxPerHour = maxPerHour ?? config.maxPerHour ?? 10
    config.intervalSeconds = intervalSeconds ?? config.intervalSeconds ?? 60
    if (model) config.model = model
    const state = store.state()
    let left = 0
    if (!known && !reviewOpen) {
      // Without this, the first poll would spend plan usage on every pull request already open.
      for (const pull of await github.openPulls(full)) {
        if (pull.draft) continue
        state.pulls[pullKey(full, pull.number)] = { head: pull.head.sha, status: 'open before setup', at: Date.now() }
        left++
      }
      store.saveState(state)
    }
    store.saveConfig(config)
    log(`set up ${full} (settings in ${store.dir})`)
    if (left) log(`${left} pull request(s) already open are reviewed when they next get a commit`)
    log(fix
      ? `comments on your own pull requests are answered and fixed, up to ${config.maxFixRounds} fix round(s) each`
      : 'review only: comments are not answered')
    log(`each run uses your Claude plan; at most ${config.maxPerHour} start per hour`)
    log('start the watcher with: review-volley watch')
  } finally {
    release()
  }
}
