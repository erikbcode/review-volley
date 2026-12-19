#!/usr/bin/env node
// Commits the Infinitary runbook to the local `infinitary` branch, for `git push origin infinitary`.
// It needs a branch of its own: Infinitary installs a whole repository and refuses one that holds code.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BRANCH = 'infinitary'
const temp = mkdtempSync(join(tmpdir(), 'review-volley-infinitary-'))

const git = (args, options = {}) => execFileSync('git', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...options }).trim()
const commitOf = (ref) => {
  try {
    return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  } catch {
    return null
  }
}

try {
  // Assembled from HEAD's own objects in a throwaway index, so no uncommitted, untracked or ignored
  // file can reach the public branch, and the checkout stays as it is.
  const index = { env: { ...process.env, GIT_INDEX_FILE: join(temp, 'index') } }
  const add = (path, blob) => git(['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], index)
  git(['read-tree', 'HEAD:infinitary'], index)
  git(['read-tree', '--prefix=skills/', 'HEAD:skills'], index)
  add('THIRD_PARTY_NOTICES.md', git(['rev-parse', 'HEAD:THIRD_PARTY_NOTICES.md']))
  // Infinitary admits files by extension, so the licence needs one.
  add('LICENSE.md', git(['rev-parse', 'HEAD:LICENSE']))
  const manifest = JSON.parse(git(['show', 'HEAD:infinitary/runbook.json']))
  manifest.version = JSON.parse(git(['show', 'HEAD:package.json'])).version
  add('runbook.json', git(['hash-object', '-w', '--stdin'], { input: `${JSON.stringify(manifest, null, 2)}\n` }))
  const written = git(['write-tree'], index)

  // Build on the published branch when there is one, so the push fast-forwards.
  const parent = commitOf(`refs/remotes/origin/${BRANCH}`) ?? commitOf(`refs/heads/${BRANCH}`)
  if (parent && git(['rev-parse', `${parent}^{tree}`]) === written) {
    git(['update-ref', `refs/heads/${BRANCH}`, parent])
    console.log(`${BRANCH} is already up to date`)
  } else {
    const message = `chore: build the Infinitary runbook from ${git(['rev-parse', '--short', 'HEAD'])}`
    const commit = git(['commit-tree', written, ...(parent ? ['-p', parent] : []), '-m', message])
    git(['update-ref', `refs/heads/${BRANCH}`, commit])
    console.log(`built ${BRANCH}; publish it with: git push origin ${BRANCH}`)
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}
