import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MCP_SERVER_VERSION } from './server'

// MCP の版（serverInfo.version）は、根の package.json の version と同じ（版を上げたときの直し忘れを止める）。
test('the MCP server version is the root package.json version', () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dir, '../../../../package.json'), 'utf8')) as { version: string }
  expect(MCP_SERVER_VERSION).toBe(pkg.version)
})
