#!/usr/bin/env node
import { accessTransport } from './vb-access.mjs'
import manifest from '@vercel/board/package.json' with { type:'json' }

// This file is the optional MI_MCP_VB_CLI entry point; the package owns its CLI and commands.
const entry = new URL(manifest.bin.vb, import.meta.resolve('@vercel/board/package.json'))
try {
  globalThis.fetch = accessTransport(globalThis.fetch, process.env)
  process.argv[1] = (await import('node:url')).fileURLToPath(entry)
  await import(entry.href)
} catch {
  process.stderr.write('vb: could not start the official Board CLI with its Access transport\n')
  process.exitCode = 1
}
