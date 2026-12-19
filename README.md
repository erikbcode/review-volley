# review-volley

Automatic agentic review on every pull request, run locally on your own coding-agent login. No API key.

A small watcher on your computer checks your repository for new and updated pull requests. For each one it starts your own `claude` CLI in a fresh checkout of that exact commit and posts the findings as a review with inline comments and a low, medium or high risk rating. It never approves, merges or pushes.

## What you need

- [Claude Code](https://code.claude.com/docs/en/setup), signed in with your Claude plan (`claude auth login`)
- [GitHub CLI](https://cli.github.com/), signed in (`gh auth login`)
- Git, and Node.js 20 or newer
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

## Plan usage

Each review is a headless `claude -p` run that counts toward your Claude plan, like your own sessions. Larger diffs and repositories use more.

- At most 10 reviews start per hour. Change it with `setup --max-per-hour <n>`.
- Choose a model with `setup --model <name>`.
- `review-volley log` shows each review's wall time and token use. `apiEquivalentUsd` is what the CLI estimates the run would cost on the API; on a plan it is not a charge.
- On a public repository anyone can open a pull request, and each one uses your plan. Set a low hourly limit, or do not watch it.
- `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are not passed to the reviewer, so an API key in your shell is not billed.

## Safety

A pull request is untrusted input. The reviewer runs with:

- only the `Read`, `Grep` and `Glob` tools, confined to the checkout and the diff: no shell, no writes, no web access;
- `--safe-mode` and `--restricted`, so hooks, settings, MCP servers, skills and `CLAUDE.md` files from the checkout or your own setup are not loaded;
- symbolic links checked out as plain files.

The watcher, not the model, posts the review, and the only kind it sends is a comment. The kit uses your existing `claude` and `gh` sign-ins and never reads, stores or sends your credentials.

No review is proof that a change is safe. A pull request can still try to talk the reviewer out of a finding.

## When a review fails

A failed run (network, plan limit) is retried after 5 minutes, 30 minutes and 2 hours, then skipped until the pull request gets a new commit.

Settings and history live in `~/.local/state/review-volley` (or `REVIEW_VOLLEY_HOME`). Delete that folder to start over.

## Skills

The review method is two [Agent Skills](https://agentskills.io), usable on their own:

- `review-pr`: review a change against its intent and return a typed verdict.
- `investigate-impact`: trace what a change can break.

In Claude Code, install them as a plugin:

```sh
claude plugin marketplace add erikbcode/review-volley
claude plugin install review-volley@review-volley
```

For another agent that reads Agent Skills, copy the folders in `skills/` to where it looks for skills.

The watcher itself runs only Claude Code in this version.

## Development

```sh
npm test
```

The tests need no network and no Claude plan.

## License

MIT. Sources of the review method are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
