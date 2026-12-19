# Recorded readings

- `pull.json`: an open pull request as GitHub's REST API returned it (obra/superpowers), trimmed to the fields the watcher reads.
- `claude-result.json`: the output of a real `claude -p` review, run with the watcher's flags on a two-line change to `stats.js`, trimmed to the fields the watcher reads.

- `kit-review.json`: a review this kit posted on a real pull request, with its inline comments, as GitHub's REST API returned them.
- `comment.json`: a pull request conversation comment as GitHub's REST API returned it (obra/superpowers).
- `permission.json`: GitHub's answers for a login that can write to a repository and one that can only read it.
- `user.json`: a GitHub account's profile as GitHub's REST API returned it (octocat, read without signing in). The signed-in `user` endpoint answers with these fields and more.

Tests change only the fields that must match their local repository, such as the head commit, and the words of a comment a test is about.
