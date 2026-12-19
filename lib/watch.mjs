import { answer, answerable } from './author.mjs'
import { killRunning } from './exec.mjs'
import * as github from './github.mjs'
import { buildReview, marker, withoutInline } from './report.mjs'
import { review } from './reviewer.mjs'
import { prepare } from './workspace.mjs'

export const RETRY_DELAYS_MS = [5 * 60_000, 30 * 60_000, 2 * 3600_000]
const HOUR = 3600_000

export const pullKey = (repo, number) => `${repo}#${number}`

// Why this pull request is not reviewed now, or null when it should be.
export function skipReason(pull, entry, now) {
  if (pull.draft) return 'draft'
  if (!entry || entry.head !== pull.head.sha) return null
  if (entry.status !== 'failed') return entry.status
  const delay = RETRY_DELAYS_MS[entry.attempts - 1]
  if (delay === undefined) return 'gave up'
  return now - entry.at < delay ? 'waiting to retry' : null
}

export async function pass({ store, log = console.log, signal }) {
  const config = store.config()
  config.maxFixRounds ??= 3
  const state = { answered: {}, answerFailures: {}, ...store.state() }
  const claim = hourly({ store, state, config, log })
  const me = await github.viewer()
  for (const [repo, settings] of Object.entries(config.repos)) {
    let pulls
    try {
      pulls = await github.openPulls(repo)
    } catch (error) {
      if (signal?.aborted) return
      log(`${repo}: cannot list pull requests: ${error.message}`)
      continue
    }
    for (const listed of pulls) {
      if (signal?.aborted) return
      const key = pullKey(repo, listed.number)
      const sha = listed.head.sha
      if (!skipReason(listed, state.pulls[key], Date.now())) {
        if (!claim.room()) return
        try {
          await one({ store, state, repo, settings, config, number: listed.number, me, claim, log })
        } catch (error) {
          // A review cut off by stopping the watcher is not a failure; the next start runs it again.
          if (signal?.aborted) return
          const before = state.pulls[key]
          const attempts = before?.head === sha && before.status === 'failed' ? before.attempts + 1 : 1
          state.pulls[key] = { head: sha, status: 'failed', attempts, at: Date.now() }
          store.saveState(state)
          store.record({ repo, number: listed.number, head: sha, status: 'failed', error: error.message, at: new Date().toISOString() })
          const next = RETRY_DELAYS_MS[attempts - 1]
          log(`${key} ${sha.slice(0, 7)}: failed: ${error.message}; ${next ? `retrying in ${next / 60_000} min` : 'giving up on this commit'}`)
        }
      }
      if (signal?.aborted) return
      if (!settings.fix || !answerable(listed, repo, me)) continue
      try {
        await answer({ store, state, repo, settings, config, listed, me, claim, log })
      } catch (error) {
        if (signal?.aborted) return
        // Reading GitHub spends nothing of the plan, so it is simply tried again.
        if (!error.answering) {
          log(`${key}: cannot read comments: ${error.message}; trying again at the next poll`)
          continue
        }
        const { batch, head, record } = error.answering
        const before = state.answerFailures[key]
        const attempts = before?.batch === batch && before.head === head ? before.attempts + 1 : 1
        state.answerFailures[key] = { batch, head, attempts, at: Date.now() }
        store.saveState(state)
        store.record({ ...record, status: 'failed', error: error.message, at: new Date().toISOString() })
        const next = RETRY_DELAYS_MS[attempts - 1]
        log(`${key} ${head.slice(0, 7)}: answering failed: ${error.message}; ${next ? `retrying in ${next / 60_000} min` : 'waiting for a new commit or comment'}`)
      }
    }
  }
}

// The hourly limit covers reviews and author runs alike.
function hourly({ store, state, config, log }) {
  const recent = () => state.runs.filter((at) => Date.now() - at < HOUR)
  let told = false
  const room = () => {
    if (recent().length < config.maxPerHour) return true
    if (!told) log(`hourly limit of ${config.maxPerHour} runs reached; the rest wait`)
    told = true
    return false
  }
  return {
    room,
    // Counted before the run: a failed run uses the plan too.
    run() {
      if (!room()) return false
      state.runs = [...recent(), Date.now()]
      store.saveState(state)
      return true
    },
    due(failure) {
      const delay = RETRY_DELAYS_MS[failure.attempts - 1]
      return delay !== undefined && Date.now() - failure.at >= delay
    }
  }
}

async function one({ store, state, repo, settings, config, number, me, claim, log }) {
  const key = pullKey(repo, number)
  // Read again: an earlier review in this pass can take minutes.
  const pull = await github.getPull(repo, number)
  if (pull.state !== 'open' || skipReason(pull, state.pulls[key], Date.now())) return
  const sha = pull.head.sha
  const done = (status) => {
    state.pulls[key] = { head: sha, status, at: Date.now() }
    store.saveState(state)
  }
  // GitHub is the second record, so lost local state or a second computer does not review twice.
  const reviews = await github.listReviews(repo, number)
  if (reviews.some((r) => r.user?.login === me && r.body?.includes(marker(sha)))) return done('reviewed')

  log(`${key} ${sha.slice(0, 7)}: reviewing`)
  const started = Date.now()
  const space = await prepare({ home: store.dir, repo, remote: settings.remote, pull })
  let verdict
  try {
    if (!claim.run()) return
    verdict = await review({ worktree: space.worktree, context: space.context, pull, model: config.model })
  } finally {
    await space.remove()
  }
  const wallSeconds = Math.round((Date.now() - started) / 1000)

  const now = await github.getPull(repo, number)
  let status = 'reviewed'
  if (now.state !== 'open') {
    status = 'closed during review'
  } else {
    const payload = buildReview({ verdict, diff: space.diff, sha })
    try {
      await github.createReview(repo, number, payload)
    } catch (error) {
      if (!payload.comments.length || !error.message.includes('422')) throw error
      await github.createReview(repo, number, withoutInline(payload))
    }
  }
  done(status)
  const { usage } = verdict
  store.record({
    repo, number, head: sha, status, verdict: verdict.verdict, risk: verdict.risk, findings: verdict.findings.length,
    wallSeconds, usage, at: new Date().toISOString()
  })
  const read = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
  log(`${key} ${sha.slice(0, 7)}: ${status}, ${verdict.verdict}, ${verdict.findings.length} finding(s), ${wallSeconds} s, ${read} tokens in, ${usage.outputTokens} out`)
}

export async function watch({ store, once = false, intervalSeconds, log = console.log }) {
  const release = store.lock()
  const stop = new AbortController()
  let wake = () => {}
  const onSignal = () => {
    log('stopping')
    stop.abort()
    killRunning()
    wake()
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  try {
    const config = store.config()
    const repos = Object.keys(config.repos)
    if (!repos.length) throw new Error('no repository is set up; run: review-volley setup owner/repo')
    const interval = intervalSeconds ?? config.intervalSeconds
    if (!once) log(`watching ${repos.join(', ')} every ${interval} s; press Ctrl-C to stop`)
    do {
      try {
        await pass({ store, log, signal: stop.signal })
      } catch (error) {
        // Stopping ends the call under way, so its error is the stop itself, not a failed poll.
        if (stop.signal.aborted) break
        if (once) throw error
        log(`poll failed: ${error.message}`)
      }
      if (once || stop.signal.aborted) break
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, interval * 1000)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
    } while (!stop.signal.aborted)
  } finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    release()
  }
}
