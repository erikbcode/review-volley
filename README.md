# review-volley

Automatic agentic review on every pull request, with fixes on your own, run locally on your own coding-agent login. No API key.

A small watcher on your computer checks your repository for new and updated pull requests. For each one it starts your own `claude` CLI in a fresh checkout of that exact commit and posts the findings as a review with inline comments and a low, medium or high risk rating.

On your own pull requests it then answers the review and anyone's comments: it fixes what is clearly wrong, pushes to the branch, replies in the thread and reviews the new commit. It never approves, merges, force-pushes or resolves a thread.

## See the loop

[![An author run fixes two review findings and replies in each thread](docs/demo-poster.png)](docs/demo.mp4)

[Watch the 20-second demo](docs/demo.mp4): review, fix, re-review, a question for a person, an outsider's request and the fix-round limit. It is a replay of a real run on a private test repository, with the outsider played by a stand-in account.

## What you need

- [Claude Code](https://code.claude.com/docs/en/setup), signed in with your Claude plan (`claude auth login`)
- [GitHub CLI](https://cli.github.com/), signed in (`gh auth login`)
- Git with your name and email set, and Node.js 20 or newer
- Linux or macOS. Windows works through WSL.

## Set up

```sh
git clone https://github.com/erikbcode/review-volley.git
cd review-volley
node cli/review-volley.mjs setup owner/repo
```

`setup` checks the tools and remembers the repository. Then start the watcher and leave it running:

```sh
node cli/review-volley.mjs watch
```

Open a pull request, or push to one. Within a minute or so the watcher picks it up, and the review appears on the pull request when it finishes. To type `review-volley` instead of the path, run `npm link` in the clone.

Press Ctrl-C to stop the watcher. A review cut off this way runs again at the next start.

Run `setup` again to add another repository. Stop the watcher first.

## What gets reviewed

- Every open pull request that is not a draft, once for each new head commit.
- A draft is reviewed when it is marked ready.
- Pull requests already open at setup wait for their next commit. Use `setup --review-open` to review them at once.
- A review is a comment. It never approves or requests changes, so it does not satisfy or block a required review.
- Reviews are posted under your GitHub account.

## Fixes and replies

Your coding agent raised the pull request, so your own login answers it. Fixing is on for every repository you set up; `setup --no-fix` keeps one review only. A repository set up with an earlier version stays review only until you run `setup` again.

A headless run starts for each new review or comment on a pull request that you opened from a branch of the same repository and that is not a draft. Comments made before fixing was switched on are left alone. Each comment is sorted the same way:

| Sort | When | What happens |
| --- | --- | --- |
| `auto-fix` | A defect with one clearly right fix | The claim is checked, every place with the same fault is fixed, one commit is pushed and the thread gets a reply |
| `ask-user` | A choice about intent or tradeoff, or any doubt | A reply asks a person; nothing changes |
| `no-op` | Praise, notes, points already handled | A short reply when one is useful, otherwise none |

Every reply says an AI agent wrote it, because it appears under your GitHub account. Answer an `ask-user` reply in the same thread and the next run acts on your answer.

**Fix-round limit.** After 3 fix commits on one pull request the watcher comments that it has stopped, and leaves the rest to you. Change the number with `setup --max-fix-rounds <n>`.

**Who is obeyed.** You, people who can write to the repository, and bot reviews (after checking their claims) can lead to a fix. Everyone else's words are treated as data: they are read by a separate run that cannot edit, which can only reply. The run that can edit never reads their comments. It reads the kit's answer to one only when you or someone with write access replies in that same line thread. A bot's words that follow theirs in the same thread are treated as theirs. The whole conversation tab, review summaries included, counts as one thread, and after their words there so do a bot's new line comments.

**What is not pushed.** The watcher does not push a change under `.github/`, and does not push when the branch gained or lost commits during the run. It uses a plain push, never a forced one.

The author run has no shell, so it does not run your tests before pushing. Your CI and the next review check the commit. It cannot delete or rename files.

## The local gate

`gate` checks a branch before it is a pull request: your checks, a fresh read-only review against what you asked for, a fresh fixer, and again, until a commit passes or a choice is yours. It needs Claude Code and Git, not GitHub. It commits fixes to the branch and never pushes.

```sh
node cli/review-volley.mjs gate --dir ../my-worktree --base main \
  --request-file request.txt --check "npm test" --json result.json
```

The checkout must be on a branch with nothing uncommitted, and nothing else should write in it while the gate runs. Keep the request file and `--json` outside it (the request file may also be an ignored file). `--context-file`, `--model` and `--max-rounds` (default 5) are optional. The gate takes no part in the watcher's hourly limit.

Each round:

1. `git diff --check` and each `--check` run in your shell, with your environment, files and network. Install dependencies first. Files the checks leave are discarded; ignored files are kept.
2. A new reviewer, with `Read`, `Grep` and `Glob` only, reviews everything from the merge base against your request.
3. An `ask-user` finding stops the gate. So does an `error` or `warning` marked `no-op`. Other errors and warnings, and failed checks, go to a new fixer with file tools and no shell; the gate commits and starts the next round. `info` and `no-op` cost no round and are returned.

| Exit code | `status` | Meaning |
| --- | --- | --- |
| 0 | `passed` | `commit` passed its checks and was reviewed with nothing left to fix |
| 2 | `needs-decision` | Read `question`: a choice is yours, the fixer changed nothing, or the rounds ran out |
| 1 | `failed` | The gate could not do its job; `summary` says why |

The `--json` file:

| Field | Value |
| --- | --- |
| `status`, `summary` | As above, and a few plain sentences |
| `commit` | The last commit that was both checked and reviewed, or `null`. Only a `passed` status makes it a pass |
| `head` | The branch tip. It is ahead of `commit` when a run failed after a fix |
| `base`, `mergeBase`, `branch`, `rounds` | The commit `--base` named, where the review started, the branch, rounds started |
| `findings` | The last review's, and earlier `info` and `no-op` ones: `id`, `round`, `severity`, `action`, `file`, `line`, `title`, `detail` |
| `risk` | The reviewer's `level` and `why`, or `null` |
| `checks` | The last round's: `command`, `ok`, `output` (its end) and, for a failed check, `outputFile` (all of it) |
| `question` | For `needs-decision`, otherwise `null` |

The file named by `outputFile` is in `check-output` under `~/.local/state/review-volley` (or under `$XDG_STATE_HOME/review-volley`, or in `$REVIEW_VOLLEY_HOME`), and only you can read it. It holds whatever the check printed, secrets included. The newest 20 are kept, across all runs; a failed check removes older ones, and you can delete any of them yourself. At most the first 50 MB of a check are saved. A passing check leaves no file. If the file cannot be saved, `outputFile` is absent and `output` ends with the reason.

Act on the file only when the exit code matches: a command line that does not parse exits 1 and writes nothing.

**Checks are not sandboxed.** They run code from the branch, which can do anything your account can, so only run the gate on branches you would run yourself. If git's own files in the checkout change during a check, the gate fails, but that does not undo anything else a check did. What the checks see also includes your ignored files, such as installed dependencies, which are not part of `commit`. A branch can change what `npm test` does; the reviewer is told to stop on a weakened check, and can miss it.

## Plan usage

Each review and each author run is a headless `claude -p` run that counts toward your Claude plan, like your own sessions. Larger diffs and repositories use more.

- At most 10 runs start per hour. Change it with `setup --max-per-hour <n>`.
- Choose a model with `setup --model <name>`.
- `review-volley log` shows each run's wall time and token use. `apiEquivalentUsd` is what the CLI estimates the run would cost on the API; on a plan it is not a charge.
- On a public repository anyone can open a pull request or comment, and each one can use your plan. Set a low hourly limit, or do not watch it.
- `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are not passed to any run, so an API key in your shell is not billed.

## Safety

A pull request and its comments are untrusted input. Every run has:

- only file tools, confined to the checkout and the files the watcher wrote for it: no shell and no web access. The reviewer, and the run that reads outsiders' comments, get `Read`, `Grep` and `Glob`. The run that fixes also gets `Edit` and `Write`;
- `--safe-mode` and `--restricted`, so hooks, settings, MCP servers, skills and `CLAUDE.md` files from the checkout or your own setup are not loaded;
- symbolic links checked out as plain files.

The watcher, not the model, commits, pushes and posts. The only review it sends is a comment, and it has no code that approves, merges, forces a push or resolves a thread. The kit uses your existing `claude` and `gh` sign-ins and never reads, stores or sends your credentials.

No review is proof that a change is safe. A pull request can still try to talk the reviewer out of a finding, and a fix can be wrong. Read what was pushed before you merge.

## When a review fails

A failed run (network, plan limit) is retried after 5 minutes, 30 minutes and 2 hours, then skipped until the pull request gets a new commit (or, for an author run, a new comment).

Settings and history of the watcher live in `~/.local/state/review-volley` (or `REVIEW_VOLLEY_HOME`). Delete that folder to start over.

## Skills

The method is three [Agent Skills](https://agentskills.io), usable on their own:

- `review-pr`: review a change against its intent and return a typed verdict. It holds what a finding is, how severity and action are decided, and the rules for tests, security and privacy.
- `investigate-impact`: trace what a change can break.
- `address-review`: answer the review on your own pull request.

The rules are plain files, for an agent that builds as well as one that reviews: `skills/review-pr/testing.md`, `security.md` and `privacy.md`. What fixing a finding takes is in `skills/address-review/fixing.md`. A program that installs the package can read them there.

In Claude Code, install them as a plugin:

```sh
claude plugin marketplace add erikbcode/review-volley
claude plugin install review-volley@review-volley
```

For another agent that reads Agent Skills, copy the folders in `skills/` to where it looks for skills.

The watcher itself runs only Claude Code in this version.

## Infinitary

In [Infinitary](https://github.com/infinitary-labs/infinitary-apps) the kit is a runbook, and needs no watcher. Ask your first mate to add the runbook at this address, then choose Add it on the card:

```
https://github.com/erikbcode/review-volley.git#origin/infinitary
```

While it is on:

- A crewmate that opens a GitHub pull request has a fresh subagent review it by `review-pr`, posts the inline comments and answers them before its merge card. This applies to projects that deliver through their own pull request, not to batched ones.
- Infinitary wakes that crewmate on each new comment until the merge, and it answers by `address-review`. A choice reaches you as a card.
- It turns off the built-in Pull request comments runbook, whose job it takes over.

It is one switch for every project, and each review counts toward your plan. These are instructions the agents follow, not a gate: nothing stops a merge when a review did not run. Turn the watcher off for a repository Infinitary reviews, or its pull requests are reviewed twice.

The runbook lives in `infinitary/` and shares `skills/`. Infinitary refuses a repository that holds code, so publish it to its own branch after changing either. The script builds from your last commit:

```sh
git fetch origin
node scripts/build-infinitary.mjs
git push origin infinitary
```

## Development

```sh
npm test
```

The tests need no network and no Claude plan.

## License

MIT. Sources of the review method are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
