#!/usr/bin/env node
// Commits the Infinitary runbook to the local `infinitary` branch, for `git push origin infinitary`.
// It needs a branch of its own: Infinitary installs a whole repository and refuses one that holds code.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BRANCH = 'infinitary'
const root = process.cwd()
const temp = mkdtempSync(join(tmpdir(), 'review-volley-infinitary-'))
const tree = join(temp, 'tree')

const git = (args, env = {}) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const commitOf = (ref) => {
  try {
    return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  } catch {
    return null
  }
}

try {
  cpSync(join(root, 'infinitary'), tree, { recursive: true })
  cpSync(join(root, 'skills'), join(tree, 'skills'), { recursive: true })
  cpSync(join(root, 'THIRD_PARTY_NOTICES.md'), join(tree, 'THIRD_PARTY_NOTICES.md'))
  // Infinitary admits files by extension, so the licence needs one.
  cpSync(join(root, 'LICENSE'), join(tree, 'LICENSE.md'))
  const manifest = JSON.parse(readFileSync(join(tree, 'runbook.json'), 'utf8'))
  manifest.version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  writeFileSync(join(tree, 'runbook.json'), `${JSON.stringify(manifest, null, 2)}\n`)

  // A throwaway index, so the checkout and whatever is staged in it stay as they are.
  const env = { GIT_INDEX_FILE: join(temp, 'index'), GIT_DIR: git(['rev-parse', '--absolute-git-dir']), GIT_WORK_TREE: tree }
  git(['add', '--all', '--force'], env)
  const written = git(['write-tree'], env)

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
