# Review every pull request you open

Each pull request you open on GitHub gets one review from a fresh reviewer, with inline comments, and you answer it before your merge card. On another host, skip this section.

Open the pull request first and hold the merge card: prepare the story, then {{tool:open_change}}.
Do not call {{tool:show_merge_card}} until the review is posted and answered, not even to open the pull request: it can put the change up to merge before it is reviewed.
Whatever your delivery and care rules require before a push still comes first.

## Review

1. Note the pull request's number, base commit and head commit.
2. Start a new general-purpose subagent, never a fork, with this prompt and nothing else, filling in only the parts in angle brackets:

   > Use the Skill tool to open the `review-pr` and `investigate-impact` skills before you do anything else, then follow them. Change nothing and post nothing. Review commit <head> against base <base> in <working copy path>. Pull request title: <title>. Description: <description>. Return the verdict in the form `review-pr` gives.

   Add no checklist, no view of the change, nothing about what was asked for and no note on what to treat as intended. The reviewer judges the change; you answer its findings.
   With no subagent tool, review it yourself by those skills and say in the review that the author reviewed it.
3. Post the verdict, with the reviewer's own severities and actions, as one review with {{tool:github_write}}, a clear one too: POST /repos/{owner}/{repo}/pulls/{number}/reviews with `commit_id` set to the head you gave, `event` set to `COMMENT`, a `body` and `comments`.
   - Each finding on an added or unchanged line of the diff is one of `comments`: `path`, `line`, `side` set to `RIGHT`, and a `body` with its severity, action, title and detail.
   - The review's `body` opens with `### review-volley:` and the verdict, then the summary, the risk level and why, any finding that has no line in the diff, and last a line saying an AI agent in Infinitary reviewed that commit and that the review never approves or blocks a merge.
   - GitHub refuses the whole review when one line is not in the diff. Then move every finding into the body and send it once more.
   - Write it for a stranger: no local paths, names or task details. Never send `APPROVE` or `REQUEST_CHANGES`.

## Answer it

The app does not wake you about a review you posted yourself, so answer it now, with the `address-review` skill, the way the comment rules say.
First read the review's line comments and their ids with {{tool:github_read}} at /repos/{owner}/{repo}/pulls/{number}/reviews/{review_id}/comments, with the id posting the review returned, and reply to each in its own thread.
After a push that changes the pull request, review the new head the same way.

Show the merge card only when the current head has its review and no finding waits on an answer.
