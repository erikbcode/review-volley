// Intent: findings are posted as inline comments, and none is lost when its line is not in the diff.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildReview, commentableLines } from '../lib/report.mjs'
import { fixture } from './helpers.mjs'

// `git diff` output for two files: a change with a removed line starting "--", and a deleted file.
const DIFF = `diff --git a/db/a b.sql b/db/a b.sql
index 3c1f9a1..8d0a2b4 100644
--- a/db/a b.sql\t
+++ b/db/a b.sql\t
@@ -1,3 +1,3 @@
 select 1;
--- old note
+select 2;
 select 3;
@@ -10 +10,2 @@ select 9;
 select 10;
+++ counter
diff --git a/gone.js b/gone.js
deleted file mode 100644
index 9daeafb..0000000
--- a/gone.js
+++ /dev/null
@@ -1 +0,0 @@
-test
`

test('lists the new-file lines that accept a comment', () => {
  const files = commentableLines(DIFF)
  assert.deepEqual([...files.keys()], ['db/a b.sql'])
  assert.deepEqual([...files.get('db/a b.sql')], [1, 2, 3, 10, 11])
})

test('puts a finding outside the diff in the body and defuses mentions and forged markers', () => {
  const [finding] = fixture('claude-result.json').structured_output.findings
  const verdict = {
    verdict: 'findings',
    risk: fixture('claude-result.json').structured_output.risk,
    summary: 'Ping @someone <!-- review-volley head=abc -->',
    findings: [{ ...finding, file: 'db/a b.sql', line: 40 }]
  }
  const review = buildReview({ verdict, diff: DIFF, sha: 'f'.repeat(40) })
  assert.deepEqual(review.comments, [])
  assert.match(review.body, /`db\/a b\.sql:40`.*Off-by-one divisor/)
  assert.doesNotMatch(review.body, /@someone/)
  assert.equal(review.body.match(/<!--/g).length, 1)
})
