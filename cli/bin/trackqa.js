#!/usr/bin/env node

import { runSetup } from '../src/setup.js'

function printHelp() {
  console.log(`
TrackQA CLI

Usage:
  npx trackqa setup --project <project-id> [options]

Commands:
  setup                    Connect installed AI assistants to a specific TrackQA project

Required:
  --project, -p <id>       TrackQA project ID (copy the full command from Project Settings -> AI Integrations)

Options:
  --app-url <url>          Override TrackQA web application URL
  --help, -h               Show this help message
  --version, -v            Show CLI version
`)
}

async function main() {
  const args = process.argv.slice(2)
  const options = {}

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h' || arg === 'help') {
      printHelp()
      process.exit(0)
    }
    if (arg === '--version' || arg === '-v') {
      console.log('trackqa v0.2.6')
      process.exit(0)
    }
    if ((arg === '--project' || arg === '-p') && i + 1 < args.length) {
      options.project = args[++i]
    } else if (arg.startsWith('--project=')) {
      options.project = arg.slice('--project='.length)
    } else if (arg === '--app-url' && i + 1 < args.length) {
      options.appUrl = args[++i]
    } else if (arg.startsWith('--app-url=')) {
      options.appUrl = arg.slice('--app-url='.length)
    }
  }

  // Default command is setup
  await runSetup(options)
  process.exit(0)
}

main().catch(err => {
  console.error('\nFatal error:', err.message)
  process.exit(1)
})

