/**
 * engine/print3d/editsApi.ts — the 3D view's Apply and Undo as plain route functions (2026-12-10; the dashboard
 * parses the request and mounts them beside the parts routes, `engine/dashboard/server.ts`).
 *
 *   POST /api/projects/:slug/models/edits       { model, chat, sha256, edits }
 *        the owner's staged edits, checked against the design as it is, recorded with where each edited thing
 *        must end up, the design committed as the undo point, and sent to CynCo as one turn of the chat it
 *        holds: CynCo writes them as the design's own numbers and MakeModel checks each (`editRecord.ts`).
 *   POST /api/projects/:slug/models/undo-edits  { model }
 *        the design put back as it was before the last Apply not yet undone, built, and the chat told.
 *
 * Why a chat turn and not an edit of the engine's own (the owner's choice, 2026-12-10): the design keeps what
 * pieces share as named numbers, and only the model can move a part by changing the number that places it
 * rather than by wrapping it in a translate(); it has the conversation, so it knows why a number is what it
 * is and can ask. The engine's part is to say exactly what the owner did and to check that it happened.
 *
 * The table and the parts mesh lie where the chat model can write, and an Apply has to take part numbers,
 * boxes and triangles from them (the build's own copy is gone with its work folder), so they are held to each
 * other and to the design before anything is used: a forged file can at worst make the check say the wrong
 * thing, never make the engine write outside the project.
 */
import { createHash, randomBytes } from 'node:crypto'
import { posix } from 'node:path'
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { commitHistory, ensureHistory, fileAtCommit, headCommit } from '../projects/history.js'
import { writeBytesAtomic } from '../projects/layout.js'
import type { TurnStamp } from '../projects/tools.js'
import { defaultDeps, makeModel, notesPath, outputFolder, partsFiles, readProjectFile } from './build.js'
import { snapParts, type PrintNumbers } from './editCheck.js'
import { readEdits, writeEdits, type ApplyRecord, type EditsFile } from './editRecord.js'
import { placeEdits, validateEdits, type Box3, type Edit, type Shaped, type Target } from './edits.js'
import { pathSpans, scanStatements, statementText, type Frame3, type Hinge, type PartsInfo, type Vec3 } from './parts.js'
import { claimBuild, modelPartsApi, noteIntent, readParts, releaseBuild, type ApiResult, type PartsApiDeps } from './partsApi.js'

export type EditsApiDeps = PartsApiDeps & {
  /** The chat file the engine holds in this project, or null (another project, a coding session, none). */
  heldChat?: (slug: string) => string | null
  /** Start the Apply's turn in that chat: its stamp, or null when the loop is busy or holds another chat. */
  startEdits?: (slug: string, chat: string, text: string) => TurnStamp | null
}

const DESIGN_MAX = 4 * 1024 * 1024
const MESH_MAX = 64 * 1024 * 1024
/** The turn text, at most: twenty edits of long statements fit. */
const TEXT_MAX = 6000
/** How far the search for print files that load a design goes. */
const LOADER_DEPTH = 4
const LOADER_FILES = 300
const AXES = ['X', 'Y', 'Z']

const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex')
const bad = (error: string, status = 400): ApiResult => ({ status, body: { error } })
const one = (n: number) => (Math.round(n * 10) / 10).toFixed(1)
const short = (n: number) => String(Math.round(n * 10) / 10)
const where = (b: Box3) => [0, 1, 2].map(a => `${AXES[a]} ${one(b.min[a])}..${one(b.max[a])}`).join(' ')

/** A binary STL whose two attribute bytes per triangle are its part number (`partsStl`, `parts.ts`), or null. */
export function readNumberedStl(bytes: Uint8Array): { triangles: Float32Array; ids: Uint16Array } | null {
  if (bytes.length < 84) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = view.getUint32(80, true)
  if (count === 0 || 84 + count * 50 !== bytes.length) return null
  const triangles = new Float32Array(count * 9), ids = new Uint16Array(count)
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 9; k++) triangles[t * 9 + k] = view.getFloat32(84 + t * 50 + 12 + k * 4, true)
    ids[t] = view.getUint16(84 + t * 50 + 48, true)
  }
  return { triangles, ids }
}

/** Why the table and the parts mesh do not describe the same build, or null. */
function meshFault(info: PartsInfo, mesh: { triangles: Float32Array; ids: Uint16Array }): string | null {
  const seen = new Map<number, { n: number; min: number[]; max: number[] }>()
  let untraced = 0
  for (let t = 0; t < mesh.ids.length; t++) {
    const id = mesh.ids[t]
    if (id === 0) { untraced++; continue }
    let b = seen.get(id)
    if (!b) { b = { n: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }; seen.set(id, b) }
    b.n++
    for (let v = 0; v < 9; v++) { const a = v % 3, x = mesh.triangles[t * 9 + v]; if (x < b.min[a]) b.min[a] = x; if (x > b.max[a]) b.max[a] = x }
  }
  if (untraced !== info.untraced) return 'the triangles no part claims'
  const listed = new Set(info.parts.map(p => p.id))
  for (const id of seen.keys()) if (!listed.has(id)) return `part ${id} of the mesh is not in the table`
  for (const p of info.parts) {
    const b = seen.get(p.id)
    if (!b || b.n !== p.triangles) return `the triangles of part ${p.id}`
    for (let a = 0; a < 3; a++) if (Math.abs(b.min[a] - p.min[a]) > 0.011 || Math.abs(b.max[a] - p.max[a]) > 0.011) return `where part ${p.id} is`
  }
  return null
}

/** Why a turn or a stretch of these edits cannot be made as the design would make it, or null. A copy is its original. */
function turnFaultOf(info: PartsInfo, text: string, edits: Edit[]): string | null {
  const copyOf = new Map<string, number>()
  for (const e of edits) if (e.kind === 'copy') copyOf.set(e.handle, e.of)
  const scanned = scanStatements(text)
  for (const e of edits) {
    if (e.kind !== 'rotate' && e.kind !== 'resize') continue
    const id = typeof e.target === 'number' ? e.target : copyOf.get(e.target)
    if (id === undefined) continue // a shape added in this Apply: it turns about its middle on the plate's axes
    const p = info.parts.find(x => x.id === id)
    if (!p) continue
    if (!('hinge' in p) || !('frame' in p)) return `part ${id} was built before parts carried where they turn: ask CynCo to build it again, then turn or stretch it (a move works now)`
    if (e.kind === 'resize' && !frameOf(p.frame)) return `part ${id}'s own axes cannot be read (a mirror or a scale around it): describe the stretch to CynCo instead`
    if (e.kind === 'rotate' && !hingeOf(p.hinge) && p.own !== null) {
      const st = info.statements[p.own]
      const head = scanned.findIndex(x => x.line === st?.line && x.ord === st?.ord)
      if (head >= 0 && scanned.some(x => x.head === head && x.name === 'rotate')) return `part ${id} is turned by a rotate whose frame cannot be read (a mirror or a scale around it): describe the turn to CynCo instead`
    }
  }
  return null
}

/** Why a statement of the table does not read in the design as the table says (by its line and place), or null. */
function statementFault(info: PartsInfo, text: string): string | null {
  const scanned = scanStatements(text)
  for (const st of info.statements) {
    const s = scanned.find(x => x.line === st.line && x.ord === st.ord)
    if (!s || statementText(text, s.at) !== st.text) return `line ${st.line} of the design is not what the table says`
  }
  return null
}

const isVec = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n))
const frameOf = (f: unknown): Frame3 | null => (Array.isArray(f) && f.length === 3 && f.every(isVec) ? (f as Frame3) : null)
const cornersOf = (c: unknown): Vec3[] | null => (Array.isArray(c) && c.length === 8 && c.every(isVec) ? (c as Vec3[]) : null)
const cornerBox = (cs: Vec3[]): Box3 => ({ min: [0, 1, 2].map(a => Math.min(...cs.map(c => c[a]))) as Vec3, max: [0, 1, 2].map(a => Math.max(...cs.map(c => c[a]))) as Vec3 })
const hingeOf = (h: unknown): Hinge | null => {
  const x = h as Hinge | null | undefined
  return x && isVec(x.at) && frameOf(x.axes) ? { at: x.at, axes: x.axes } : null
}

/** The designs under `models/` that load `source` with `use` or `include`, and the modules each calls. */
function loadersOf(dir: string, source: string): Array<{ file: string; calls: Set<string> }> {
  const out: Array<{ file: string; calls: Set<string> }> = []
  let files = 0
  const walk = (rel: string, depth: number) => {
    let names: string[]
    try { names = readdirSync(join(dir, rel)) } catch (e) { console.log(`[print3d] ${rel} was not searched for print files: ${e instanceof Error ? e.message : String(e)}`); return }
    for (const name of names.sort()) {
      if (files >= LOADER_FILES) return
      const child = `${rel}/${name}`
      let st
      try { st = lstatSync(join(dir, child)) } catch (e) { console.log(`[print3d] ${child} was not read: ${e instanceof Error ? e.message : String(e)}`); continue }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) { if (depth < LOADER_DEPTH) walk(child, depth + 1); continue }
      if (!/\.scad$/i.test(name) || child === source) continue
      files++
      const r = readProjectFile(dir, child, 1024 * 1024)
      if (!r.ok) continue
      const text = Buffer.from(r.bytes).toString('utf8')
      const here = posix.dirname(child)
      const loads = pathSpans(text).some(s => (s.kind === 'use' || s.kind === 'include') && posix.normalize(posix.join(here, s.path.replace(/\\/g, '/'))) === source)
      if (loads) out.push({ file: child, calls: new Set(scanStatements(text).filter(s => s.kind === 2).map(s => s.name)) })
    }
  }
  walk('models', 1)
  return out
}

/** How an edited thing is named to the owner and to CynCo: `part 6 (line 16)`, `the copy c1`. */
function labelOf(info: PartsInfo, t: Target): string {
  if (typeof t === 'string') return t.startsWith('c') ? `the copy ${t}` : t.startsWith('s') ? `the new shape ${t}` : `the described piece ${t}`
  const p = info.parts.find(x => x.id === t)
  const st = p && p.own !== null ? info.statements[p.own] : null
  return st ? `part ${t} (line ${st.line})` : `part ${t}`
}

/** One edit in the owner's words, as the 3D view's list and the notes say it. */
export function editRow(info: PartsInfo, e: Edit): string {
  const axisWord = (a: number) => AXES[a]
  switch (e.kind) {
    case 'move': return `${labelOf(info, e.target)}: ${[0, 1, 2].filter(a => e.by[a] !== 0).map(a => `${short(e.by[a])} mm along ${axisWord(a)}`).join(', ') || 'not moved'}`
    case 'rotate': return `${labelOf(info, e.target)}: ${short(e.degrees)}° about ${axisWord(e.axis)}`
    case 'resize': return `${labelOf(info, e.target)}: ${short(e.size)} mm along its own ${axisWord(e.axis)}`
    case 'copy': return `${labelOf(info, e.handle)}: a copy of ${labelOf(info, e.of)}`
    case 'add': return `${labelOf(info, e.handle)}: ${e.shape === 'cylinder' ? `cylinder ⌀${short(e.size[0])} × ${short(e.size[2])}` : `${e.shape} ${e.size.map(short).join(' × ')}`}${e.hole ? ' (hole)' : ''} at ${e.at.map(short).join(', ')}`
    case 'describe': return `${labelOf(info, e.handle)}: here (${e.at.map(one).join(', ')}): ${e.words.length > 80 ? `${e.words.slice(0, 79)}…` : e.words}`
  }
}

/**
 * The turn CynCo reads: what the owner did, edit by edit, with each part's line and statement, where it was
 * and where it must end up; then how to write them. At most `TEXT_MAX` characters (statements cut shorter, then
 * the list, when it would be longer).
 */
export function composeApplyText(o: { id: string; source: string; info: PartsInfo; edits: Edit[]; targets: Map<Target, { box: Box3; hole: boolean }>; befores: Map<number, Box3> }): { echo: string; text: string } {
  const n = o.edits.length
  const echo = `▶ Apply ${n} change${n === 1 ? '' : 's'} from the 3D view`
  const copyOf = new Map<string, number>()
  for (const e of o.edits) if (e.kind === 'copy') copyOf.set(e.handle, e.of)
  const lastOf = new Map<Target, number>()
  o.edits.forEach((e, i) => lastOf.set(e.kind === 'copy' || e.kind === 'add' || e.kind === 'describe' ? e.handle : e.target, i))
  const compose = (cut: number, upTo: number): string => {
    const lines = [`[3D-view edits ${o.id}] The owner changed ${o.source} in the 3D view and pressed Apply. These are exact: make each of them in the design now, then build with MakeModel, which checks each one against where the owner put it.`]
    const named = new Set<Target>()
    const statementOf = (id: number) => {
      const p = o.info.parts.find(x => x.id === id)
      const st = p && p.own !== null ? o.info.statements[p.own] : null
      const text = st ? (st.text.length > cut ? `${st.text.slice(0, cut - 1)}…` : st.text) : ''
      return { p, st, text }
    }
    const head = (t: Target, i: number): string => {
      if (typeof t !== 'number') {
        // The edit that makes a copy, a shape or a described piece names it; a later edit of it comes after that one.
        if (!named.has(t)) { named.add(t); return `${i + 1}. ${labelOf(o.info, t)}:` }
        return `${i + 1}. ${labelOf(o.info, t)} again, after the edits above:`
      }
      if (named.has(t)) return `${i + 1}. part ${t} again, after the edits above:`
      named.add(t)
      const { st, text } = statementOf(t)
      return `${i + 1}. part ${t}${st ? `, line ${st.line}${st.module ? ` in ${st.module}()` : ''}: ${text}` : ', made inside a file the design includes'}`
    }
    for (let i = 0; i < Math.min(upTo, n); i++) {
      const e = o.edits[i]
      const t: Target = e.kind === 'copy' || e.kind === 'add' || e.kind === 'describe' ? e.handle : e.target
      let say = ''
      if (e.kind === 'move') say = `move ${[0, 1, 2].filter(a => e.by[a] !== 0).map(a => `${e.by[a] > 0 ? '+' : ''}${one(e.by[a])} mm along ${AXES[a]}`).join(', ')}.`
      else if (e.kind === 'rotate') {
        // A copy turns about its original's hinge, carried with it.
        const original = typeof e.target === 'number' ? e.target : copyOf.get(e.target)
        const hinge = original !== undefined ? hingeOf(o.info.parts.find(x => x.id === original)?.hinge) : null
        const sign = e.degrees > 0 ? '+' : ''
        if (hinge) {
          const ax = hinge.axes[e.axis]
          const plate = [0, 1, 2].find(k => Math.abs(Math.abs(ax[k]) - 1) < 1e-4)
          const about = plate !== undefined ? `${ax[plate] < 0 ? '-' : ''}${AXES[plate]}` : `the axis (${ax.map(v => v.toFixed(3)).join(', ')})`
          const earlier = o.edits.slice(0, i).some(x => x.kind !== 'copy' && x.kind !== 'add' && x.kind !== 'describe' && x.target === e.target)
          say = `rotate ${sign}${one(e.degrees)}° about ${about} round its hinge, where the design's rotate that turns it sits (the first of its own line, or of the call that places it; ${hinge.at.map(one).join(', ')}${earlier ? ' before the edits above, which carry it with the part' : ''}): change that rotate's angle.`
        } else {
          say = `rotate ${sign}${one(e.degrees)}° about ${AXES[e.axis]} round the middle of its box: its statement has no rotate yet.`
        }
      } else if (e.kind === 'resize') say = `make it ${one(e.size)} mm along its own ${AXES[e.axis]} axis (the size its own numbers measure), keeping its ${e.keep === 'min' ? 'low' : 'high'} end where it is.`
      else if (e.kind === 'copy') { const { st, text } = statementOf(e.of); say = `make a second of part ${e.of}${st ? ` (line ${st.line}: ${text})` : ''}, as another use of what makes it (a second call, or a loop) rather than a pasted copy.` }
      else if (e.kind === 'add') say = `add a ${e.shape === 'cylinder' ? `cylinder ⌀${one(e.size[0])} × ${one(e.size[2])} mm, its axis along Z` : e.shape === 'wedge' ? `wedge ${e.size.map(one).join(' × ')} mm, low along its -X edge and full height at +X` : `box ${e.size.map(one).join(' × ')} mm`} as a ${e.hole ? 'hole (cut from what it overlaps)' : 'solid'}; name its numbers at the top.`
      else say = `add here, at (${e.at.map(one).join(', ')}) on a face that looks toward (${e.normal.map(v => v.toFixed(2)).join(', ')}): "${e.words}" (the owner's words). Design it to fit what is around it, measured with MakeModel.`
      const h = head(t, i)
      const was = typeof t === 'number' ? o.befores.get(t) : undefined
      const target = o.targets.get(t)
      // Where it must end up, on the last edit of the thing: what MakeModel checks.
      const described = typeof t === 'string' && t.startsWith('d')
      const tail = lastOf.get(t) === i && target
        ? described ? ' The check wants a new part within 10 mm of that spot; its size and shape are yours to design.'
          : was ? ` Its box now ${where(was)}; target ${where(target.box)}.` : ` Target ${where(target.box)}.`
        : ''
      lines.push(h, `   ${say}${tail}`)
    }
    if (upTo < n) lines.push(`… and ${n - upTo} more edits: the 3D view lists them; ask the owner to apply them again in smaller batches.`)
    lines.push('How to write them: change the named number that places each part (a variable at the top, or a number in its statement), so that what is tied to it stays tied; do not wrap the statement in a new translate() or rotate(). If one number places several parts and the owner moved only one, say which others move with it and whether to untie it. If an edit conflicts with the notes file or would close something that must pass, say which and ask before you build. Do not change anything else.')
    return lines.join('\n')
  }
  for (const cut of [140, 60]) { const t = compose(cut, n); if (t.length <= TEXT_MAX) return { echo, text: t } }
  for (let upTo = n - 1; upTo > 0; upTo--) { const t = compose(40, upTo); if (t.length <= TEXT_MAX) return { echo, text: t } }
  return { echo, text: compose(40, 1).slice(0, TEXT_MAX) }
}

export async function applyEditsApi(d: EditsApiDeps, slug: string, body: unknown): Promise<ApiResult> {
  const b = (body && typeof body === 'object' ? body : {}) as { model?: unknown; chat?: unknown; sha256?: unknown; edits?: unknown }
  const r = readParts(d.home, slug, b.model)
  if (!r.ok) return r.result
  const { dir, stl, info } = r
  const design = readProjectFile(dir, info.source, DESIGN_MAX)
  if (!design.ok) return bad(`the design could not be read: ${design.reason}`, 409)
  const hash = sha256(design.bytes)
  const rebuild = (why: string) => bad(`the 3D view's files do not match the design (${why}): ask CynCo to build it again, then stage the edits again`, 409)
  if (hash !== info.sourceSha256) return rebuild(`${info.source} has changed since it was built`)
  const meshFile = readProjectFile(dir, partsFiles(stl).stl, MESH_MAX)
  if (!meshFile.ok) return rebuild(meshFile.reason)
  const mesh = readNumberedStl(meshFile.bytes)
  if (!mesh) return rebuild('the parts mesh is not one this engine wrote')
  const fault = meshFault(info, mesh)
  if (fault) return rebuild(`${fault} differ between the table and the parts mesh`)
  // The table's words reach the chat as the owner's: each statement must read in the design as the table says.
  const words = statementFault(info, Buffer.from(design.bytes).toString('utf8'))
  if (words) return rebuild(words)
  if (b.sha256 !== hash) return bad(`${info.source} has changed since you staged these edits: clear them and stage them on the model as it is now`, 409)
  const held = d.heldChat?.(slug) ?? null
  if (!held || typeof b.chat !== 'string' || held !== b.chat) return bad('open this model\'s chat first: CynCo holds another chat, and the edits go to the chat this model was shown in', 409)
  if (d.turnBusy?.(slug)) return bad('CynCo is answering: Apply when it is done (your edits stay staged)', 409)
  if (!claimBuild(slug)) return bad('another change to this project\'s models is being built: Apply when it is done', 409)
  try {
    const editable = new Set(info.parts.filter(p => p.own !== null).map(p => p.id))
    const v = validateEdits(b.edits, editable)
    if (!v.ok) return bad(v.reason, 400)
    // A turn or a stretch needs where the part turns and its own axes: a table written before they were traced has
    // neither (built again, it has them), and a rotate under a mirror or a scale cannot be read. A turn about any
    // other point would be one the design's own rotate cannot make, and would be judged missed.
    const turnFault = turnFaultOf(info, Buffer.from(design.bytes).toString('utf8'), v.edits)
    if (turnFault) return bad(turnFault, 409)
    const used = new Set<number>()
    for (const e of v.edits) { if (e.kind === 'copy') used.add(e.of); else if (e.kind !== 'add' && e.kind !== 'describe' && typeof e.target === 'number') used.add(e.target) }
    const shaped = new Map<number, Shaped>()
    for (const id of used) {
      const p = info.parts.find(x => x.id === id)!
      const tri = new Float32Array(p.triangles * 9)
      let k = 0
      for (let t = 0; t < mesh.ids.length; t++) if (mesh.ids[t] === id) { tri.set(mesh.triangles.subarray(t * 9, t * 9 + 9), k); k += 9 }
      shaped.set(id, { triangles: tri, hinge: hingeOf(p.hinge), frame: frameOf(p.frame), corners: cornersOf(p.corners) })
    }
    const placed = placeEdits(shaped, v.edits)
    if (!placed.ok) return bad(placed.reason, 400)
    const report = readProjectFile(dir, `${outputFolder(info.source)}/report.json`, 1024 * 1024)
    let printBefore: PrintNumbers
    try {
      if (!report.ok) throw new Error(report.reason)
      const m = (JSON.parse(Buffer.from(report.bytes).toString('utf8')) as { mesh: PrintNumbers }).mesh
      printBefore = { watertight: !!m.watertight, insideOut: !!m.insideOut, shells: Number(m.shells) || 0, overhangArea: Number(m.overhangArea) || 0, contactArea: Number(m.contactArea) || 0, fitsPlate: !!m.fitsPlate }
    } catch (e) {
      return rebuild(`its report could not be read: ${e instanceof Error ? e.message : String(e)}`)
    }
    // A whole: other designs load it; the print files among them that call a module an edited part is made in.
    const loaders = loadersOf(dir, info.source)
    const modules = new Set<string>()
    for (const id of used) for (const w of info.parts.find(x => x.id === id)!.within) { const m = info.statements[w]?.module; if (m) modules.add(m) }
    const printFiles = loaders.map(l => ({ file: l.file, modules: [...l.calls].filter(c => modules.has(c)).sort() })).filter(l => l.modules.length > 0)

    const id = randomBytes(4).toString('hex')
    // The undo point: the design as it is, in the project's history, kept only when it reads back byte for byte.
    await ensureHistory(dir)
    let commit: string | null = null, undoNote: string | null = null
    const committed = await commitHistory(dir, [info.source], `model: ${info.source} before the 3D-view edits ${id}`)
    if (!committed.ok) undoNote = `the project history did not record the design (${committed.reason})`
    else {
      const head = await headCommit(dir)
      if (!head.ok) undoNote = `the project history could not be read (${head.reason})`
      else {
        const back = await fileAtCommit(dir, head.commit, info.source, DESIGN_MAX)
        if (back.ok && sha256(back.bytes) === hash) commit = head.commit
        else undoNote = back.ok ? 'the project history keeps this design with other line endings, so it cannot be put back byte for byte' : `the project history could not give the design back (${back.reason})`
      }
    }

    const rows = v.edits.map(e => editRow(info, e))
    const targets = [...placed.placed.entries()].filter(([t]) => typeof t === 'string' || used.has(t) && v.edits.some(e => e.kind !== 'copy' && e.kind !== 'add' && e.kind !== 'describe' && e.target === t))
    const entry: ApplyRecord = {
      id, at: (d.now ?? (() => new Date()))().toISOString(), chat: b.chat, turn: null, checkedIn: null, source: info.source, sha256: hash, commit, undoNote,
      edits: v.edits, rows, targets: targets.map(([t, p]) => ({ target: t, box: p.solidBox ?? p.box, hole: p.hole, label: labelOf(info, t), ...(p.solidBox ? { exact: true } : {}) })),
      before: snapParts(info), printBefore, whole: loaders.length > 0, printFiles, outcome: null, undone: false,
    }
    const read = readEdits(dir, stl)
    if (!read.ok) console.log(`[print3d] the earlier edits of ${stl} are not kept: ${read.reason}`)
    const file: EditsFile = { schema: 1, applies: [entry, ...(read.ok ? read.file.applies : [])] }
    const written = writeEdits(dir, stl, file)
    if (!written.ok) return bad(`the Apply was not recorded: ${written.reason}`, 500)

    // The box a part has now, as its target is: the whole solid's where the trace knew its corners.
    const befores = new Map(info.parts.map(p => { const c = cornersOf(p.corners); return [p.id, c ? cornerBox(c) : { min: p.min, max: p.max } as Box3] }))
    const { echo, text } = composeApplyText({ id, source: info.source, info, edits: v.edits, targets: new Map(entry.targets.map(t => [t.target, { box: t.box, hole: t.hole }])), befores })
    const stamp = d.startEdits?.(slug, b.chat, `${echo}\n${text}`) ?? null
    if (!stamp) {
      file.applies.shift()
      const back = writeEdits(dir, stl, file)
      if (!back.ok) console.log(`[print3d] the Apply ${id} that never started is still in the record: ${back.reason}`)
      return bad('CynCo started answering: Apply again when it is done (your edits stay staged)', 409)
    }
    entry.turn = stamp
    const kept = writeEdits(dir, stl, file)
    if (!kept.ok) console.log(`[print3d] the turn of the Apply ${id} was not recorded, so its build will not be checked: ${kept.reason}`)
    const date = entry.at.slice(0, 10)
    if (noteIntent(dir, info.source, `- ${date}: the owner applied ${v.edits.length} change${v.edits.length === 1 ? '' : 's'} in the 3D view (${id}): ${rows.join('; ')}.`)) {
      const c = await commitHistory(dir, [notesPath(info.source)], `model: the owner applied 3D-view edits to ${info.source}`)
      if (!c.ok) console.log(`[print3d] the notes of ${info.source} were not committed: ${c.reason}`)
    }
    return { status: 200, body: { ok: true, id, echo } }
  } catch (e) {
    console.log(`[print3d] applying edits to ${slug} failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
    return bad(`the Apply failed inside the engine (${e instanceof Error ? e.message : String(e)})`, 500)
  } finally {
    releaseBuild(slug)
  }
}

export async function undoEditsApi(d: EditsApiDeps, slug: string, body: unknown): Promise<ApiResult> {
  const b = (body && typeof body === 'object' ? body : {}) as { model?: unknown }
  const r = readParts(d.home, slug, b.model)
  if (!r.ok) return r.result
  const { dir, stl } = r
  if (d.turnBusy?.(slug)) return bad('CynCo is answering: undo when it is done', 409)
  if (!claimBuild(slug)) return bad('another change to this project\'s models is being built: undo when it is done', 409)
  try {
    const read = readEdits(dir, stl)
    if (!read.ok) return bad(`the record of the edits cannot be read: ${read.reason}`, 409)
    const a = read.file.applies.find(x => !x.undone)
    if (!a) return bad('there is no Apply left to undo', 409)
    if (!a.commit) return bad(`the Apply ${a.id} cannot be undone: ${a.undoNote ?? 'the project history did not record the design before it'}`, 409)
    const back = await fileAtCommit(dir, a.commit, a.source, DESIGN_MAX)
    if (!back.ok) return bad(`the design before the Apply ${a.id} could not be read from the history: ${back.reason}`, 409)
    if (sha256(back.bytes) !== a.sha256) return bad(`the history does not hold ${a.source} as it was before the Apply ${a.id}`, 409)
    const now = readProjectFile(dir, a.source, DESIGN_MAX)
    if (!now.ok) return bad(`the design could not be read: ${now.reason}`, 409)
    writeBytesAtomic(now.abs, back.bytes)
    const built = await makeModel(dir, { file: a.source }, d.make ?? defaultDeps)
    if (!built.report) {
      writeBytesAtomic(now.abs, now.bytes)
      return bad(`the design as it was before the Apply ${a.id} could not be built, so it was put back as it was. ${built.text}`, 409)
    }
    a.undone = true
    const written = writeEdits(dir, stl, read.file)
    if (!written.ok) console.log(`[print3d] the Undo of ${a.id} was not recorded: ${written.reason}`)
    const date = (d.now ?? (() => new Date()))().toISOString().slice(0, 10)
    if (noteIntent(dir, a.source, `- ${date}: the owner undid the 3D-view edits ${a.id}: the design is back as it was before them.`)) {
      const c = await commitHistory(dir, [notesPath(a.source)], `model: the owner undid the 3D-view edits ${a.id}`)
      if (!c.ok) console.log(`[print3d] the notes of ${a.source} were not committed: ${c.reason}`)
    }
    d.noteChange?.(slug, `undid the 3D-view edits ${a.id}: ${a.source} is back as it was before them and was built again. Read the file before you edit it, and do not redo them.`)
    const view = modelPartsApi(d, slug, stl)
    return { status: 200, body: { ok: true, id: a.id, text: built.text, view: view.status === 200 ? view.body : null } }
  } catch (e) {
    console.log(`[print3d] undoing edits of ${slug} failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
    return bad(`the Undo failed inside the engine (${e instanceof Error ? e.message : String(e)})`, 500)
  } finally {
    releaseBuild(slug)
  }
}
