/**
 * engine/print3d/partsApi.ts — the 3D view's two project routes as plain
 * functions (the dashboard only parses the request and mounts them, like
 * `engine/projects/api.ts`).
 *
 *   GET  /api/projects/:slug/models/parts?model=<models/…/x.stl>
 *        the parts table of that built model (`parts.json` beside it), the
 *        path of its parts mesh, and whether the design still is the one the
 *        table was made from.
 *   POST /api/projects/:slug/models/part  { model, line, ord, on }
 *        switch one statement of the design off (`on: false`: a `*` in front
 *        of it) or back on, write the owner's intent into the model's notes
 *        file, build the model again, and tell the chat's next turn.
 *
 * Why the engine and not the model does this (F258): the owner asked for the
 * same two cubes to be removed for hours, with circled screenshots, and the
 * model could neither find them nor keep them gone. A click names the part
 * exactly; the edit is one character OpenSCAD itself defines; nothing is
 * left to be understood.
 *
 * The table is a file the model could have written (it writes anywhere in
 * the project), so nothing is taken from it on trust but the design's path
 * and hash: the design is read through the same checks as a build's source,
 * scanned again here, and refused when it is not the text the table was made
 * from.
 */
import { createHash } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { projectModelPath } from '../genui/spec.js'
import { commitHistory } from '../projects/history.js'
import { projectDir, readProject, realInside, SLUG_RE, writeBytesAtomic } from '../projects/layout.js'
import { defaultDeps, makeModel, notesPath, partsFiles, readProjectFile, type MakeDeps } from './build.js'
import { switchStatement, type PartsInfo } from './parts.js'
import { editsView } from './editRecord.js'

export type PartsApiDeps = {
  home: string
  /** A turn is running in this project's chat: its model may be editing the same file. */
  turnBusy?: (slug: string) => boolean
  /** Told to the model at the top of that chat's next turn. */
  noteChange?: (slug: string, line: string) => void
  make?: MakeDeps
  now?: () => Date
}
export type ApiResult = { status: number; body: unknown }

const PARTS_JSON_MAX = 8 * 1024 * 1024
const DESIGN_MAX = 4 * 1024 * 1024
/** One change to a project's models at a time: the second click waits for the first build's answer. */
const building = new Set<string>()
/** Take the project's build turn (false when another change is building); `releaseBuild` gives it back. The 3D view's Apply and Undo share it. */
export function claimBuild(slug: string): boolean {
  if (building.has(slug)) return false
  building.add(slug)
  return true
}
export function releaseBuild(slug: string): void { building.delete(slug) }

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const bad = (error: string, status = 400): ApiResult => ({ status, body: { error } })

/** The table beside a built model, checked as far as this module leans on it; or the answer to give. */
export function readParts(home: string, slug: string, model: unknown): { ok: true; dir: string; stl: string; info: PartsInfo } | { ok: false; result: ApiResult } {
  if (!SLUG_RE.test(slug)) return { ok: false, result: bad('bad slug') }
  const stl = projectModelPath(model)
  if (stl === null || !/\.stl$/i.test(stl) || /\.parts\.stl$/i.test(stl)) return { ok: false, result: bad('model must be the project path of a built .stl') }
  if (!readProject(home, slug)) return { ok: false, result: bad('no such project', 404) }
  const dir = projectDir(home, slug)
  const file = readProjectFile(dir, partsFiles(stl).json, PARTS_JSON_MAX)
  if (!file.ok) return { ok: false, result: bad('this model has no parts list (it was built before parts were traced, it is a mesh without a design, or the trace did not work: build it again and read what MakeModel says)', 404) }
  let info: PartsInfo
  try {
    info = JSON.parse(Buffer.from(file.bytes).toString('utf8')) as PartsInfo
  } catch (e) {
    console.log(`[print3d] ${partsFiles(stl).json} in ${slug} is not JSON: ${e instanceof Error ? e.message : String(e)}`)
    return { ok: false, result: bad('the parts list of this model cannot be read; build it again', 409) }
  }
  const shaped = info && info.schema === 1 && typeof info.source === 'string' && typeof info.sourceSha256 === 'string'
    && Array.isArray(info.statements) && Array.isArray(info.parts) && Array.isArray(info.disabled)
  if (!shaped || !/\.scad$/i.test(info.source)) return { ok: false, result: bad('the parts list of this model is not one this engine wrote; build it again', 409) }
  return { ok: true, dir, stl, info }
}

export function modelPartsApi(d: PartsApiDeps, slug: string, model: unknown): ApiResult {
  const r = readParts(d.home, slug, model)
  if (!r.ok) return r.result
  const design = readProjectFile(r.dir, r.info.source, DESIGN_MAX)
  const current = design.ok && sha256(design.bytes) === r.info.sourceSha256
  // The owner's last Apply from the 3D view, with its outcome and its Undo (editRecord.ts), or null.
  return { status: 200, body: { parts: r.info, mesh: partsFiles(r.stl).stl, current, sha256: design.ok ? sha256(design.bytes) : null, edits: editsView(r.dir, r.stl) } }
}

export async function switchPartApi(d: PartsApiDeps, slug: string, body: unknown): Promise<ApiResult> {
  const b = (body && typeof body === 'object' ? body : {}) as { model?: unknown; line?: unknown; ord?: unknown; on?: unknown }
  if (!Number.isInteger(b.line) || !Number.isInteger(b.ord) || (b.line as number) < 1 || (b.ord as number) < 0 || typeof b.on !== 'boolean') return bad('line, ord and on are required')
  const line = b.line as number, ord = b.ord as number, on = b.on
  const r = readParts(d.home, slug, b.model)
  if (!r.ok) return r.result
  if (d.turnBusy?.(slug)) return bad('CynCo is working in this project\'s chat and may be editing this design: press Stop or wait for the turn to end, then try again', 409)
  if (!claimBuild(slug)) return bad('another change to this project\'s models is still being built; try again when it is done', 409)
  try {
    const { dir, info } = r
    const design = readProjectFile(dir, info.source, DESIGN_MAX)
    if (!design.ok) return bad(`the design could not be read: ${design.reason}`, 409)
    if (sha256(design.bytes) !== info.sourceSha256) return bad(`${info.source} has changed since this view was built; ask CynCo to build it again, then click the part`, 409)
    const before = Buffer.from(design.bytes).toString('utf8')
    const sw = switchStatement(before, line, ord, on)
    if (!sw.ok) return bad(sw.reason, 409)
    writeBytesAtomic(design.abs, Buffer.from(sw.text, 'utf8'))
    const built = await makeModel(dir, { file: info.source }, d.make ?? defaultDeps)
    if (!built.report) {
      // Nothing was built from the changed design (taking the last solid away leaves nothing): the design goes back as it was.
      writeBytesAtomic(design.abs, design.bytes)
      return bad(`${on ? 'bringing it back' : 'removing it'} leaves a design OpenSCAD cannot build, so nothing was changed. ${built.text}`, 409)
    }
    const whereIt = `line ${sw.line} of ${info.source}${sw.module ? `, in ${sw.module}()` : ''}: ${sw.statement}`
    const at = (d.now ?? (() => new Date()))().toISOString().slice(0, 10)
    if (noteIntent(dir, info.source, `- ${at}: the owner ${on ? 'brought back' : 'removed'} a part in the 3D view (${whereIt}).${on ? '' : ' Leave it out, also in a new version of this model.'}`)) {
      const committed = await commitHistory(dir, [notesPath(info.source)], `model: the owner ${on ? 'brought back' : 'removed'} a part of ${info.source}`)
      if (!committed.ok) console.log(`[print3d] the notes of ${info.source} were not committed: ${committed.reason}`)
    }
    d.noteChange?.(slug, `${on ? 'brought back' : 'removed'} a part in the 3D view: ${whereIt} is ${on ? 'on again (its * is gone)' : 'now switched off with a * in front of it'}. ${info.source} on disk has changed and the model was built again: Read the file before you edit it, and do not undo this.`)
    const after = modelPartsApi(d, slug, r.stl)
    return { status: 200, body: { ok: true, on, line: sw.line, statement: sw.statement, text: built.text, view: after.status === 200 ? after.body : null } }
  } catch (e) {
    console.log(`[print3d] switching a part of ${slug} failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
    return bad(`the change failed inside the engine (${e instanceof Error ? e.message : String(e)})`, 500)
  } finally {
    releaseBuild(slug)
  }
}

/** One line of the owner's intent into the model's notes file (made when it is not there); true when it was written. A fault is logged: the change itself stands. */
export function noteIntent(dir: string, sourceRel: string, line: string): boolean {
  const rel = notesPath(sourceRel)
  const abs = join(dir, rel)
  try {
    // Never through a link the model planted: an existing notes file must really be this project's own file.
    if (existsSync(abs)) {
      const held = readProjectFile(dir, rel, 1024 * 1024)
      if (!held.ok) { console.log(`[print3d] the notes file was not written: ${held.reason}`); return false }
      const text = Buffer.from(held.bytes).toString('utf8')
      writeBytesAtomic(abs, Buffer.from(`${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${line}\n`, 'utf8'))
      return true
    }
    if (!realInside(dir, abs).inside) { console.log(`[print3d] the notes file was not written: ${rel} leads outside the project`); return false }
    writeFileSync(abs, `# What the owner wants of this model, and has ruled out (CynCo reads this on every build)\n${line}\n`, { encoding: 'utf8', flag: 'wx' })
    return true
  } catch (e) {
    console.log(`[print3d] the notes file ${rel} was not written: ${e instanceof Error ? e.message : String(e)}`)
    return false
  }
}
