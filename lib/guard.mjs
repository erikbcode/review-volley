// What the gate compares before and after anything untrusted has touched the checkout: git's settings
// (git outside the sandbox obeys them), symbolic links that lead out, and which files changed.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

// The parts of a git directory that can make git run a program or read elsewhere.
const SETTINGS = ['config', 'config.worktree', 'commondir', 'hooks', 'info', join('objects', 'info')]

const stat = (path) => {
  try {
    return lstatSync(path, { bigint: true })
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

function contents(path) {
  const found = stat(path)
  if (!found) return 'none'
  if (found.isSymbolicLink()) return `link ${readlinkSync(path)}`
  if (found.isDirectory()) return `[${readdirSync(path).sort().map((name) => `${name}: ${contents(join(path, name))}`).join(', ')}]`
  // Reading a pipe or a socket would wait for ever.
  return found.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'other'
}

const settings = (gitDir) =>
  [...SETTINGS.map((name) => contents(join(gitDir, name))), submodules(join(gitDir, 'modules'))].join('\n')

// git reads a submodule's own settings, kept under modules/, when it looks at the checkout.
function submodules(folder) {
  if (!stat(folder)?.isDirectory()) return 'none'
  return readdirSync(folder).sort().map((name) => {
    const path = join(folder, name)
    if (!stat(path)?.isDirectory()) return ''
    return `${name}: ${stat(join(path, 'HEAD')) ? settings(path) : submodules(path)}`
  }).join(', ')
}

// Where a link leads, even when nothing is there yet.
function target(link) {
  let path = resolve(dirname(link), readlinkSync(link))
  try {
    return realpathSync(link)
  } catch {}
  const rest = []
  while (dirname(path) !== path) {
    rest.unshift(basename(path))
    path = dirname(path)
    try {
      return join(realpathSync(path), ...rest)
    } catch {}
  }
  return join(path, ...rest)
}

const leadsOut = (root, path) =>
  !`${path}${sep}`.startsWith(`${root}${sep}`) || path.slice(root.length).split(sep).some((part) => /^\.git$/i.test(part))

// root must be a real path. gitDirs are the checkout's git directory and the repository's common one.
export function snapshot(root, gitDirs) {
  const files = new Map()
  const links = new Map() // those leading out, with where they lead
  const nested = new Map()
  const walk = (folder, prefix) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name)
      const rel = `${prefix}${name}`
      if (/^\.git$/i.test(name)) {
        if (rel !== '.git') nested.set(rel, stat(path).isDirectory() ? settings(path) : contents(path))
        continue
      }
      const found = stat(path)
      if (!found) continue
      if (found.isDirectory()) walk(path, `${rel}/`)
      else {
        files.set(rel.normalize('NFC'), `${found.mode} ${found.size} ${found.mtimeNs} ${found.ctimeNs}`)
        const to = found.isSymbolicLink() ? target(path) : null
        if (to && leadsOut(root, to)) links.set(rel, to)
      }
    }
  }
  walk(root, '')
  const pointer = stat(join(root, '.git'))?.isDirectory() ? 'folder' : contents(join(root, '.git'))
  return { files, links, nested, git: [pointer, ...gitDirs.map(settings)].join('\n') }
}

export function assertGitUntouched(before, after) {
  const moved = before.git !== after.git ||
    [...before.nested].some(([path, value]) => after.nested.get(path) !== value)
  if (moved) throw new Error('git\'s own files in the checkout changed during the run. Refusing to run git there.')
}
