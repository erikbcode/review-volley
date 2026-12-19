// Every GitHub call goes through the user's own gh, so the kit never sees a token.
import { run } from './exec.mjs'

export async function api(path, { method = 'GET', body } = {}) {
  const args = ['api', '--method', method, path]
  if (body) args.push('--input', '-')
  const out = await run('gh', args, { input: body && JSON.stringify(body) })
  return out.trim() ? JSON.parse(out) : null
}

async function all(path) {
  const items = []
  for (let page = 1; ; page++) {
    const batch = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)
    items.push(...batch)
    if (batch.length < 100) return items
  }
}

export const openPulls = (repo) => all(`repos/${repo}/pulls?state=open`)
export const getPull = (repo, number) => api(`repos/${repo}/pulls/${number}`)
export const listReviews = (repo, number) => all(`repos/${repo}/pulls/${number}/reviews`)
export const listLineComments = (repo, number) => all(`repos/${repo}/pulls/${number}/comments`)
export const listComments = (repo, number) => all(`repos/${repo}/issues/${number}/comments`)
export const viewer = async () => (await api('user')).login
export const getRepo = (repo) => api(`repos/${repo}`)
export const createReview = (repo, number, body) =>
  api(`repos/${repo}/pulls/${number}/reviews`, { method: 'POST', body })
export const replyToLine = (repo, number, id, body) =>
  api(`repos/${repo}/pulls/${number}/comments/${id}/replies`, { method: 'POST', body: { body } })
export const createComment = (repo, number, body) =>
  api(`repos/${repo}/issues/${number}/comments`, { method: 'POST', body: { body } })

// GitHub answers 404 for a login it does not know; any other failure is retried rather than guessed.
export async function canWrite(repo, login) {
  try {
    const { permission } = await api(`repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`)
    return permission === 'admin' || permission === 'write'
  } catch (error) {
    if (error.message.includes('404')) return false
    throw error
  }
}
