// Reads a pull request's reviews and comments, and decides which need the author and who may steer it.
import { OUTSIDE } from './report.mjs'

const REVIEW_MARK = /\n<!-- review-volley head=[0-9a-f]+ -->\s*$/
// Only a marker that ends the comment counts, so quoting one does not.
const REPLY_MARK = /\n<!-- review-volley (?:reply|cap=\d+) to=([a-z]+:\d+(?:,[a-z]+:\d+)*) -->\s*$/

export const replyMark = (ids) => `<!-- review-volley reply to=${ids.join(',')} -->`
export const capMark = (cap, ids) => `<!-- review-volley cap=${cap} to=${ids.join(',')} -->`

// The labels the kit's own review puts on each finding.
const LABEL = /^\*\*\w+\*\* · (auto-fix|ask-user|no-op)/

// One shape for the three places GitHub keeps what people say on a pull request.
function read({ reviews, lineComments, comments }) {
  const entry = (kind, raw, extra) => ({
    id: `${kind}:${raw.id}`, kind, apiId: raw.id, login: raw.user?.login ?? '', bot: raw.user?.type === 'Bot',
    body: raw.body ?? '', at: Date.parse(raw.submitted_at ?? raw.created_at), ...extra
  })
  return [
    // A pending review is a draft only its author can see.
    ...reviews.filter((r) => r.state !== 'PENDING').map((r) => entry('review', r, { commit: r.commit_id })),
    ...lineComments.map((c) => entry('line', c, {
      review: c.pull_request_review_id, thread: c.in_reply_to_id ?? c.id, path: c.path, line: c.line ?? c.original_line
    })),
    ...comments.map((c) => entry('comment', c))
  // Times can be equal (GitHub keeps whole seconds); people then go before bots, so a bot's answer
  // never slips in ahead of the words it may repeat.
  ].sort((a, b) => a.at - b.at || a.bot - b.bot)
}

// Returns every entry and the ids already answered on GitHub. Other people and bots have no relation
// until relate() reads it, so a poll with nothing new asks GitHub nothing about them.
export function conversation({ me, ...lists }) {
  const entries = read(lists)
  const mine = (e) => e.login === me
  const kitReviews = new Map(
    entries.filter((e) => e.kind === 'review' && mine(e) && REVIEW_MARK.test(e.body)).map((e) => [e.apiId, e])
  )
  const answered = new Set()
  for (const e of entries) {
    const reply = mine(e) && REPLY_MARK.exec(e.body)
    const review = e.kind === 'review' ? kitReviews.get(e.apiId) : e.kind === 'line' ? kitReviews.get(e.review) : null
    if (reply) {
      e.relation = 'kit'
      e.answers = reply[1].split(',')
      for (const id of e.answers) answered.add(id)
    } else if (review) {
      e.relation = 'kit'
      e.finding = true
      e.commit = review.commit
    } else if (mine(e)) e.relation = 'you'
  }
  return { entries, answered }
}

// A bot can be asked to repeat what someone says, so once a person who cannot write has spoken in a
// thread, a bot's later words there count as theirs. The conversation tab is one thread, reviews
// included, and a bot asked there can answer with new line comments, so those count with it.
export async function relate({ entries }, canWrite) {
  const writers = new Map()
  const outside = new Set()
  const thread = (e) => (e.kind === 'line' ? e.thread : 'conversation')
  for (const e of entries) {
    if (e.relation) continue
    const opens = e.kind === 'line' && e.thread === e.apiId
    if (e.bot) e.relation = outside.has(opens ? 'conversation' : thread(e)) ? 'cannot-write' : 'bot'
    else {
      if (!writers.has(e.login)) writers.set(e.login, await canWrite(e.login))
      e.relation = writers.get(e.login) ? 'can-write' : 'cannot-write'
      if (e.relation === 'cannot-write') outside.add(thread(e))
    }
  }
}

// Whether a new entry is something the author run should look at.
function asks(e, head) {
  if (!e.body.trim() || e.answers) return false
  if (e.finding) {
    // A review of an older commit is replaced by the review of the newer one.
    if (e.commit !== head) return false
    if (e.kind === 'line') return ['auto-fix', 'ask-user'].includes(LABEL.exec(e.body)?.[1])
    const at = e.body.indexOf(OUTSIDE)
    return at >= 0 && /· (auto-fix|ask-user) /.test(e.body.slice(at))
  }
  // Bots' plain comments are status reports; their reviews and line comments are findings.
  return !(e.bot && e.kind === 'comment')
}

export function pending({ entries, answered }, { head, handled, since }) {
  return entries.filter((e) => e.at >= since && !answered.has(e.id) && !handled.has(e.id) && asks(e, head))
}

const view = (e) => ({
  id: e.id, author: e.login, relation: e.relation,
  ...(e.path ? { file: e.path, line: e.line } : {}), words: e.body.replace(/\n<!--[^\n]*-->\s*$/, '')
})

// What a run that may edit reads: nothing that counts as written by someone who cannot write, and no
// reply the kit wrote to them (it restates their words) unless a person who can is now answering in
// that thread.
export function trustedContext({ entries }, items) {
  const chosen = new Set(items.map((e) => e.id))
  const threads = new Set(items.filter((e) => !e.finding && !e.bot && e.thread).map((e) => e.thread))
  const outsiders = new Set(entries.filter((e) => e.relation === 'cannot-write').map((e) => e.id))
  const earlier = entries.filter((e) => {
    if (chosen.has(e.id) || e.relation === 'cannot-write' || !e.body.trim()) return false
    return !e.answers?.some((id) => outsiders.has(id)) || threads.has(e.thread)
  })
  return { answer: items.map(view), earlier: earlier.map(view) }
}

export const outsiderContext = (items) => ({ answer: items.map(view), earlier: [] })
