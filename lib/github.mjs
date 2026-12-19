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
export const viewer = async () => (await api('user')).login
export const getRepo = (repo) => api(`repos/${repo}`)
export const createReview = (repo, number, body) =>
  api(`repos/${repo}/pulls/${number}/reviews`, { method: 'POST', body })
