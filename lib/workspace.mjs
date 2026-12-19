import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from './exec.mjs'

// The checkout holds an untrusted author's files. Symlinks become plain files so none can point the
// reviewer outside the checkout, and hooks and LFS downloads stay off.
const SAFE = ['-c', 'core.symlinks=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.quotepath=false']
const gitEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' })

const git = (dir, args, timeoutMs = 600_000) =>
  run('git', ['-C', dir, ...SAFE, ...args], { env: gitEnv(), timeoutMs })

// Checks out the pull request's exact head in a fresh worktree and writes its diff and description
// beside it. Call remove() when the review is done.
export async function prepare({ home, repo, remote, pull }) {
  const mirror = join(home, 'repos', `${repo.replace('/', '__')}.git`)
  if (!existsSync(join(mirror, 'HEAD'))) {
    await mkdir(mirror, { recursive: true })
    await run('git', ['init', '--bare', '--quiet', mirror], { env: gitEnv() })
  }
  const auth = remote.startsWith('https://')
    ? ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential']
    : []
  await git(mirror, [
    ...auth, 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', remote,
    `+refs/heads/${pull.base.ref}:refs/review-volley/${pull.number}/base`,
    `+refs/pull/${pull.number}/head:refs/review-volley/${pull.number}/head`
  ])
  const root = await mkdtemp(join(tmpdir(), 'review-volley-'))
  const worktree = join(root, 'checkout')
  const context = join(root, 'context')
  const remove = async () => {
    await git(mirror, ['worktree', 'remove', '--force', worktree]).catch(() => {})
    await rm(root, { recursive: true, force: true })
    await git(mirror, ['worktree', 'prune']).catch(() => {})
  }
  try {
    await git(mirror, ['worktree', 'add', '--quiet', '--detach', worktree, pull.head.sha])
    const diff = await git(mirror, [
      'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/',
      `refs/review-volley/${pull.number}/base...${pull.head.sha}`
    ])
    await mkdir(context)
    await writeFile(join(context, 'diff.patch'), diff)
    await writeFile(join(context, 'pull-request.md'), `# ${pull.title}\n\n${pull.body ?? ''}\n`)
    return { worktree, context, diff, remove }
  } catch (error) {
    await remove()
    throw error
  }
}
