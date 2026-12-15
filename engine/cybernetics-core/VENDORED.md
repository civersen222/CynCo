# Vendored: cybernetics-core

This directory is a **vendored copy** of the TypeScript sources from the upstream
cybernetics library. Do not edit files here directly — all changes must flow through
the upstream repo first and then be re-synced.

## Upstream

| Field            | Value                                             |
|------------------|---------------------------------------------------|
| Upstream repo    | `C:\Users\civer\cybernetics`                      |
| Upstream src dir | `C:\Users\civer\cybernetics\cybernetics-ts\src`   |
| Commit at vendor | `090e200f9d60ba987b8fd50937c08df3a139baa1`        |
| Vendor date      | 2026-12-15                                        |

## Sync policy

- **All changes flow upstream-first.** Edit the source in
  `C:\Users\civer\cybernetics\cybernetics-ts\src`, commit there, then re-sync here.
- **Direct edits to this vendored copy are forbidden.** They will be silently
  overwritten on the next sync and will corrupt the theory layer.
- After re-syncing, update the *Commit at vendor* hash in this file to the new
  upstream HEAD.
- **The package files travel with the sources.** `package-lock.json` and `tsconfig.json` are the upstream's
  (`cybernetics-ts/`) as they are, `package.json` is the upstream's without its test scripts and with an author line. Nothing installs from
  this copy (its tests run from the repository root), and its packages are still checked for known holes
  (`npm run audit:packages`): a hole is fixed upstream and copied here in the same piece of work (F333).

## Drift check

Run from the repo root:

```bash
bun scripts/sync-cybernetics.ts
```

Exit 0 = IN SYNC. Exit 1 = drift detected; the script prints a per-file diff list.
When drift is detected, either re-vendor from upstream (and bump the hash here) or
push the relevant change upstream — do not patch the vendored copy in place.
