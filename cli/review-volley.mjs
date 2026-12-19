#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { setup } from '../lib/setup.mjs'
import { openStore } from '../lib/store.mjs'
import { watch } from '../lib/watch.mjs'

const HELP = `review-volley: automatic review and fixes on your pull requests, on your own Claude login

  review-volley setup [owner/repo]  check the tools and add a repository
      --review-open        also review the pull requests already open
      --no-fix             review only; do not answer comments or push fixes
      --max-fix-rounds <n> fix commits per pull request before it stops (default 3)
      --model <name>       model for runs (default: your claude default)
      --max-per-hour <n>   runs (reviews and answers) per hour at most (default 10)
      --interval <seconds> time between polls (default 60)
  review-volley watch               review, answer comments and push fixes until stopped
      --once               one poll, then exit
      --interval <seconds>
  review-volley log                 past runs with wall time and token use
`

function whole(value, name, min) {
  if (value === undefined) return undefined
  const number = Number(value)
  if (!Number.isInteger(number) || number < min) throw new Error(`--${name} needs a whole number of at least ${min}`)
  return number
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      once: { type: 'boolean' },
      'review-open': { type: 'boolean' },
      model: { type: 'string' },
      'max-per-hour': { type: 'string' },
      'max-fix-rounds': { type: 'string' },
      'no-fix': { type: 'boolean' },
      interval: { type: 'string' }
    }
  })
  const [command, repo] = positionals
  if (values.help || !command) return console.log(HELP)
  const intervalSeconds = whole(values.interval, 'interval', 10)
  const store = openStore()
  if (command === 'setup') {
    return setup({
      store, repo, intervalSeconds, model: values.model, reviewOpen: values['review-open'],
      maxPerHour: whole(values['max-per-hour'], 'max-per-hour', 1),
      maxFixRounds: whole(values['max-fix-rounds'], 'max-fix-rounds', 1), fix: !values['no-fix']
    })
  }
  if (command === 'watch') {
    const log = (line) => console.log(`${new Date().toISOString()} ${line}`)
    return watch({ store, once: values.once, intervalSeconds, log })
  }
  if (command === 'log') {
    try {
      return process.stdout.write(readFileSync(join(store.dir, 'reviews.jsonl'), 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return console.log('no runs yet')
      throw error
    }
  }
  throw new Error(`unknown command ${command}\n\n${HELP}`)
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`review-volley: ${error.message}`)
  process.exitCode = 1
})
