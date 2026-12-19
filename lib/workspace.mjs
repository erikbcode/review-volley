import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from './exec.mjs'

// The checkout holds an untrusted author's files. Symlinks become plain files so none can point the
// reviewer outside the checkout, and hooks and LFS downloads stay off.
const SAFE = [
  '-c', 'core.symlinks=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
  '-c', 'core.quotepath=false'
]
const gitEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' })

const git = (dir, args, timeoutMs = 600_000) =>
  run('git', ['-C', dir, ...SAFE, ...args], { env: gitEnv(), timeoutMs })

const TRAILER = 'Review-Volley-Fix'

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
  const base = `refs/review-volley/${pull.number}/base`
  try {
    await git(mirror, ['worktree', 'add', '--quiet', '--detach', worktree, pull.head.sha])
    const pointer = await readFile(join(worktree, '.git'), 'utf8')
    // Git follows this file to its settings, so a run that could write files must not have moved it.
    const inside = async (args) => {
      if ((await readFile(join(worktree, '.git'), 'utf8')) !== pointer) throw new Error('the run changed the checkout\'s .git file')
      return git(worktree, args)
    }
    const diff = await git(mirror, [
      'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/',
      `${base}...${pull.head.sha}`
    ])
    await mkdir(context)
    await writeFile(join(context, 'diff.patch'), diff)
    await writeFile(join(context, 'pull-request.md'), `# ${pull.title}\n\n${pull.body ?? ''}\n`)
    return {
      worktree, context, diff, remove,
      // Fix commits already on this pull request, read from its history so that lost state cannot reset the count.
      async rounds() {
        const out = await git(mirror, ['log', `--format=%(trailers:key=${TRAILER},valueonly,separator=%x2C)`, `${base}..${pull.head.sha}`])
        return out.split('\n').filter(Boolean).length
      },
      async changed() {
        const out = await inside(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'])
        return out.split('\0').filter(Boolean).map((entry) => entry.slice(3))
      },
      async commit(subject, round) {
        await inside(['add', '-A'])
        await inside(['commit', '--quiet', '-m', subject, '-m', `${TRAILER}: ${round}`])
        return (await inside(['rev-parse', 'HEAD'])).trim()
      },
      // A plain push: GitHub refuses it if the branch gained commits. The read first also keeps it
      // from restoring commits the author removed while the run was working.
      async push(branch) {
        const ref = `refs/heads/${branch}`
        const [now] = (await git(mirror, [...auth, 'ls-remote', remote, ref])).split('\t')
        if (now !== pull.head.sha) throw new Error(`${branch} moved while the run was working`)
        await inside([...auth, 'push', '--quiet', remote, `HEAD:${ref}`])
      }
    }
  } catch (error) {
    await remove()
    throw error
  }
}
