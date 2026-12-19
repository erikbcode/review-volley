// Turns a verdict into the body of a GitHub review.

export const OUTSIDE = 'Findings outside the changed lines:'

// Lines of the new file that GitHub accepts an inline comment on: added and context lines.
export function commentableLines(diff) {
  const files = new Map()
  let lines = null
  let line = 0
  let oldLeft = 0
  let newLeft = 0
  for (const text of diff.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      if (text.startsWith('\\')) continue
      if (text.startsWith('-')) oldLeft--
      else {
        lines?.add(line++)
        newLeft--
        if (!text.startsWith('+')) oldLeft--
      }
      continue
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text)
    if (hunk) {
      oldLeft = Number(hunk[1] ?? 1)
      line = Number(hunk[2])
      newLeft = Number(hunk[3] ?? 1)
    } else if (text.startsWith('+++ ')) {
      const path = text.slice(4).replace(/\t$/, '')
      lines = path.startsWith('b/') ? new Set() : null
      if (lines) files.set(path.slice(2), lines)
    }
  }
  return files
}

export const marker = (sha) => `<!-- review-volley head=${sha} -->`

// Model output can echo the author's text: keep it from notifying people or forging the marker.
export const defang = (text) => String(text).replace(/@(?=[A-Za-z0-9])/g, '@\u200b').replaceAll('<!--', '&lt;!--')

// GitHub refuses a review body over 65536 characters; the footer and marker must survive the cut.
const assemble = (text, footer) =>
  `${text.length > 60_000 ? `${text.slice(0, 60_000)}\n\n(cut: too long for one review)` : text}\n\n${footer}`

const label = (finding) => `**${finding.severity}** · ${finding.action}`

export function buildReview({ verdict, diff, sha }) {
  const files = commentableLines(diff)
  const comments = []
  const elsewhere = []
  for (const finding of verdict.findings) {
    const path = finding.file.replace(/^\.\//, '')
    const text = `${label(finding)}\n\n${defang(finding.title)}\n\n${defang(finding.detail)}`
    if (files.get(path)?.has(finding.line)) {
      comments.push({ path, line: finding.line, side: 'RIGHT', body: text })
    } else {
      const where = path ? `\`${path.replaceAll('`', '')}${finding.line > 0 ? `:${finding.line}` : ''}\` ` : ''
      elsewhere.push(`- ${label(finding)} ${where}${defang(finding.title)} ${defang(finding.detail)}`)
    }
  }
  const count = (severity) => verdict.findings.filter((finding) => finding.severity === severity).length
  const tally = ['error', 'warning', 'info']
    .filter(count)
    .map((severity) => `${count(severity)} ${severity}`)
    .join(', ')
  const text = [
    `### review-volley: ${verdict.verdict}${tally ? ` (${tally})` : ''}`,
    defang(verdict.summary),
    `**Risk: ${verdict.risk.level}.** ${defang(verdict.risk.why)}`,
    elsewhere.length ? `${OUTSIDE}\n\n${elsewhere.join('\n')}` : ''
  ].filter(Boolean).join('\n\n')
  const body = assemble(text, `<sub>Automated review of ${sha.slice(0, 7)}. It never approves or blocks a merge.</sub>\n\n${marker(sha)}`)
  // COMMENT is the only event the kit ever sends.
  return { commit_id: sha, event: 'COMMENT', body, comments }
}

// Used when GitHub rejects an inline position: the findings move into the body instead of being lost.
export function withoutInline({ comments, body, ...rest }) {
  const moved = comments.map((c) => `- \`${c.path}:${c.line}\` ${c.body.replaceAll('\n\n', ' ')}`)
  const at = body.lastIndexOf('<sub>')
  const text = body.slice(0, at)
  const head = text.includes(OUTSIDE) ? text : `${text}${OUTSIDE}\n\n`
  return { ...rest, comments: [], body: assemble(`${head}${moved.join('\n')}`, body.slice(at)) }
}
