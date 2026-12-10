#!/usr/bin/env node
import process from 'node:process'
import { runCli } from '../packages/cli/index.mjs'

process.exit(runCli(process.argv.slice(2)))
