/**
 * The folder this run's installed packages are in: the one Node itself finds vitest in, from here upwards.
 *
 * A session's git worktree has no `node_modules` of its own (or only vite's cache folder) and runs on the main
 * checkout's, above it. A test that looked in `<checkout>/node_modules` then failed in every new worktree: the
 * type-check guard by name, the code attack's box test with "no-report", which names nothing (2026-12-15).
 */
import { createRequire } from 'node:module'
import { dirname } from 'node:path'

export const INSTALLED_PACKAGES = dirname(dirname(createRequire(import.meta.url).resolve('vitest/package.json')))
