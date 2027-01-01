// The release's launcher and the settings it starts Bun with, in one place: the build writes them
// (build-release.mjs) and the container check tries the same flags against its traps (container-check.mjs).

/**
 * The flags the release's Bun is started with. They keep the folder it is started in, which is the task's, out of
 * the harness: Bun reads that folder's `.env` into the environment and runs what its `bunfig.toml` preloads (both
 * measured with Bun 1.3.13 on 2027-01-01), and a task's repository may hold either. No package is ever fetched.
 */
export const bunFlags = (install) => ['--no-install', '--no-env-file', `--config=${install}/bunfig.toml`]

/** The release's own Bun settings. */
export const bunfig = ['[install]', 'auto = "disable"', ''].join('\n')

/**
 * The launcher, for any POSIX sh. It finds the install folder through a link to itself, answers `--version`, and
 * otherwise becomes the release's Bun on the one-task command in the folder it was called from.
 */
export const launcher = [
  '#!/bin/sh',
  '# CynCo, one task: the task on stdin, work in the current folder until it is done, exit.',
  'self=$0',
  'while [ -L "$self" ]; do',
  '  to=$(readlink "$self") || exit 2',
  '  case $to in',
  '    /*) self=$to ;;',
  '    *) self=$(dirname "$self")/$to ;;',
  '  esac',
  'done',
  'here=$(CDPATH= cd -- "$(dirname -- "$self")" && pwd -P) || exit 2',
  'if [ "${1:-}" = "--version" ]; then',
  '  exec cat "$here/VERSION"',
  'fi',
  `exec "$here/bin/bun" ${bunFlags('$here').map(f => `"${f}"`).join(' ')} "$here/engine/oneTask.ts" "$@"`,
  '',
].join('\n')
