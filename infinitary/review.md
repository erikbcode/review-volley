# Review every pull request you open

Each pull request you open on GitHub gets one review from a fresh reviewer, with inline comments, and you answer it before your merge card. On another host, skip this section.

Open the pull request first and hold the merge card: prepare the story, then {{tool:open_change}}. Showing the merge card opens the pull request too, but can put the change up to merge before it is reviewed.
Whatever your delivery and care rules require before a push still comes first.

## Review

1. Note the pull request's number, base commit and head commit.
2. Start a new subagent that shares none of this conversation, never a fork. Tell it to change nothing and post nothing, to follow the `review-pr` and `investigate-impact` skills, and to return the verdict. Give it the two commits, this working copy and the pull request's title and description, and none of your own opinions of the change.
   With no subagent tool, review it yourself by those skills and say in the review that the author reviewed it.
3. Post the verdict as one review with {{tool:github_write}}, a clear one too: POST /repos/{owner}/{repo}/pulls/{number}/reviews with `commit_id` set to the head you gave, `event` set to `COMMENT`, a `body` and `comments`.
   - Each finding on an added or unchanged line of the diff is one of `comments`: `path`, `line`, `side` set to `RIGHT`, and a `body` with its severity, action, title and detail.
   - The review's `body` opens with `### review-volley:` and the verdict, then the summary, the risk level and why, any finding that has no line in the diff, and last a line saying an AI agent in Infinitary reviewed that commit and that the review never approves or blocks a merge.
   - GitHub refuses the whole review when one line is not in the diff. Then move every finding into the body and send it once more.
   - Write it for a stranger: no local paths, names or task details. Never send `APPROVE` or `REQUEST_CHANGES`.

## Answer it

The app does not wake you about a review you posted yourself, so answer it now, with the `address-review` skill, the way the comment rules say.
After a push that changes the pull request, review the new head the same way.

Show the merge card only when the current head has its review and no finding waits on an answer.
