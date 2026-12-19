# Recorded readings

- `pull.json`: an open pull request as GitHub's REST API returned it (obra/superpowers), trimmed to the fields the watcher reads.
- `claude-result.json`: the output of a real `claude -p` review, run with the watcher's flags on a two-line change to `stats.js`, trimmed to the fields the watcher reads.

Tests change only the fields that must match their local repository, such as the head commit.
