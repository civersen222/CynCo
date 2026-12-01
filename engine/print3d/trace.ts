/**
 * engine/print3d/trace.ts — run the parts trace of one design (`parts.ts`
 * says how it works and why): the design with markers into the build's own
 * work folder, OpenSCAD's expanded tree of it, that tree with a colour per
 * solid, its render to OFF, and the check that the result is the same solid
 * as the mesh that was built. Two more OpenSCAD runs per build; on the robot
 * design of 2026-11-29 (85 statements, 103 solids, 2,336 triangles) they took
 * 0.1 s and 0.15 s beside a build of 0.14 s.
 *
 * Best effort by design: the built STL is the model. Whatever stops the trace
 * (OpenSCAD's refusal, a tree this reader does not know, a mesh that is not
 * the same solid) is a reason in the result, and the build stands without a
 * parts list.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { OPENSCAD_CAP_MS, parseMessages } from './openscad.js'
import { instrument, partsInfo, partsStl, readOff, sameSolid, scanStatements, solidOf, traceDump, type PartsInfo } from './parts.js'
import type { Runner } from './run.js'

/** The expanded tree is text OpenSCAD writes without rendering anything: it has a minute. */
const EXPAND_CAP_MS = 60_000
const TREE_MAX_BYTES = 64 * 1024 * 1024
const OFF_MAX_BYTES = 160 * 1024 * 1024
/** 50 bytes a triangle in the parts mesh: under the file route's 64 MB for a model. */
export const TRACE_MAX_TRIANGLES = 1_000_000

export type PartsTrace =
  | { ok: true; info: PartsInfo; stl: Uint8Array; solids: Map<number, { min: number[]; max: number[] }>; /** The traced mesh itself: nine numbers a triangle, and the part number of each. */ faces: { triangles: Float32Array; ids: Uint16Array }; ms: number }
  | { ok: false; reason: string; ms: number }

export async function traceParts(o: {
  openscad: string
  sourceAbs: string
  /** The design's project path, for the record. */
  sourceRel: string
  sourceText: string
  sourceSha256: string
  /** A fresh folder the engine owns. */
  work: string
  /** The mesh that was built: what the traced one must agree with. */
  built: { min: number[]; max: number[]; volume: number }
  run: Runner
  signal?: AbortSignal
}): Promise<PartsTrace> {
  const started = Date.now()
  const no = (reason: string): PartsTrace => ({ ok: false, reason, ms: Date.now() - started })
  const statements = scanStatements(o.sourceText)
  if (statements.length === 0) return no('the design has no statement to trace')
  const here = dirname(o.sourceAbs)
  // The copy is built from the work folder, so a path relative to the design is written out in full; a library
  // name that is no file beside the design is left for OpenSCAD's own library folders, as in the build.
  const copy = instrument(o.sourceText, statements, span => {
    const target = resolve(here, span.path)
    if ((span.kind === 'include' || span.kind === 'use') && !existsSync(target)) return null
    return target.replace(/\\/g, '/')
  })
  const tracePath = join(o.work, 'trace.scad'), treePath = join(o.work, 'trace.csg'), partsPath = join(o.work, 'parts.csg'), offPath = join(o.work, 'parts.off')
  writeFileSync(tracePath, copy, { encoding: 'utf8', flag: 'wx' })
  const env: Record<string, string | undefined> = { ...process.env }
  delete env.OPENSCADPATH
  const openscad = async (args: string[], capMs: number, out: string, what: string): Promise<string | null> => {
    const r = await o.run(o.openscad, args, { cwd: here, capMs, env, ...(o.signal ? { signal: o.signal } : {}) })
    if (r.refused !== null) return `OpenSCAD did not run for ${what}: ${r.refused}`
    if (r.stopped) return `stopped before ${what} was done`
    if (r.timedOut) return `${what} did not finish within ${Math.round(capMs / 1000)} s`
    if (r.code !== 0) return `OpenSCAD could not make ${what}${firstError(`${r.stderr}\n${r.stdout}`)}`
    if (!existsSync(out)) return `OpenSCAD finished ${what} but wrote nothing`
    return null
  }
  const expandFault = await openscad(['-o', treePath, tracePath], EXPAND_CAP_MS, treePath, 'the expanded tree')
  if (expandFault) return no(expandFault)
  if (statSync(treePath).size > TREE_MAX_BYTES) return no(`the expanded tree is larger than ${TREE_MAX_BYTES / 1024 / 1024} MiB`)
  const traced = traceDump(readFileSync(treePath, 'utf8'), statements)
  if (!traced.ok) return no(traced.reason)
  writeFileSync(partsPath, traced.csg, { encoding: 'utf8', flag: 'wx' })
  const renderFault = await openscad(['-o', offPath, partsPath], OPENSCAD_CAP_MS, offPath, 'the traced mesh')
  if (renderFault) return no(renderFault)
  if (statSync(offPath).size > OFF_MAX_BYTES) return no(`the traced mesh is larger than ${OFF_MAX_BYTES / 1024 / 1024} MiB`)
  const off = readOff(readFileSync(offPath, 'utf8'), traced.units.length, TRACE_MAX_TRIANGLES)
  if (!off.ok) return no(off.reason)
  const differs = sameSolid(solidOf(off.triangles), o.built)
  if (differs) return no(`the traced mesh is not the mesh that was built (${differs})`)
  const info = partsInfo({ source: o.sourceRel, sourceSha256: o.sourceSha256, text: o.sourceText, statements, units: traced.units, triangles: off.triangles, ids: off.ids })
  const solids = new Map<number, { min: number[]; max: number[] }>()
  for (const u of traced.units) if (u.box) solids.set(u.id, u.box)
  return { ok: true, info, stl: partsStl(off.triangles, off.ids), solids, faces: { triangles: off.triangles, ids: off.ids }, ms: Date.now() - started }
}

function firstError(output: string): string {
  const m = parseMessages(output)
  return m.errors.length ? ` (${m.errors[0]})` : ''
}
