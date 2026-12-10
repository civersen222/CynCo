/**
 * engine/print3d/parts.ts — which statement of a design made which faces of
 * its mesh (F258).
 *
 * In the robot chat of 2026-11-29 two stray cubes came from one line of a
 * helper module that the head and the torso both used. Nothing could say so:
 * the mesh has no memory of the design, the model blamed caches for seven
 * hours, and the owner's circled screenshots reached a vision model that
 * cannot point. This module gives the mesh that memory, with OpenSCAD's own
 * behaviour and nothing else (measured on OpenSCAD 2026.11.27):
 *
 *   1. a `color()` set on a primitive survives unions, differences and
 *      intersections into the faces of an OFF export (a cut face carries the
 *      cutter's colour), and of nested colours the outer one wins;
 *   2. `openscad -o x.csg` writes the design fully expanded (loops unrolled,
 *      module calls as `group()`), colour nodes kept.
 *
 * So: every statement of the design gets a marker colour that encodes its
 * line (`instrument`); the expanded tree is read back, each marker becomes a
 * plain group, and each solid in the tree gets a colour of its own that is its
 * number (`traceDump`); that tree is rendered to OFF and each face's colour
 * is the part it belongs to (`readOff`). The plain STL stays the mesh of
 * record: the traced mesh is kept only when its bounds and volume agree with
 * it (`sameSolid`), and a design that cannot be traced is said, not guessed.
 *
 * Switching a statement off is OpenSCAD's own `*` modifier in front of it
 * (`switchStatement`): one character, no line moves, and taking it out again
 * restores the statement exactly.
 */
import { writeStl } from './mesh.js'
import { codeView } from './openscad.js'

const PRIMITIVES = new Set(['cube', 'sphere', 'cylinder', 'polyhedron', 'square', 'circle', 'polygon', 'text', 'import', 'surface'])
const OPERATORS = new Set(['translate', 'rotate', 'scale', 'mirror', 'multmatrix', 'resize', 'color', 'offset', 'hull', 'minkowski', 'union', 'difference', 'intersection', 'linear_extrude', 'rotate_extrude', 'projection', 'render', 'group', 'roof', 'fill'])
/** Statement words that make no node of their own, or none worth a marker. */
const NOT_MARKED = new Set(['if', 'else', 'for', 'intersection_for', 'let', 'assign', 'each', 'echo', 'assert', 'children'])

/** In the expanded tree: the solids a face can come from … */
const LEAF_SOLIDS = new Set(['cube', 'sphere', 'cylinder', 'polyhedron', 'import', 'surface'])
/** … and the nodes that pass their children's faces through with their colours. Every other node with children makes new faces (hull, minkowski, an extrusion, render, resize) and is one part as a whole. */
const TRANSPARENT = new Set(['group', 'multmatrix', 'union', 'difference', 'intersection', 'projection'])

/** More solids than this are not traced: a part number is 16 bits in the parts mesh, and a table this long is no help. */
export const MAX_PARTS = 4000
const STATEMENT_TEXT = 140

/** 1 a primitive, 2 a module call (the design's own or a library's), 3 a built-in operator. */
export type StatementKind = 1 | 2 | 3

export type Statement = {
  /** Where its name starts in the source. */
  at: number
  line: number
  /** Its place among the statements that start on its line, from 0. */
  ord: number
  name: string
  kind: StatementKind
  /** The statement its chain starts with (`translate(…) rotate(…) cube(…)` is one chain); itself when it starts one. */
  head: number
  /** Where the `*` that switches it off stands, or null. */
  starAt: number | null
  /** The module it is written in, or null at the top of the file. */
  module: string | null
}

/**
 * Every module instantiation of a design, in order. Reads the source with its
 * comments and strings blanked: a name followed by `(`, outside any
 * parentheses or brackets and outside an assignment or function body, is a
 * statement; `module x(…)` and `function x(…) = …` are declarations.
 */
export function scanStatements(source: string): Statement[] {
  const { bare } = codeView(source)
  const n = bare.length
  const out: Statement[] = []
  const lineStarts = [0]
  for (let i = 0; i < n; i++) if (bare[i] === '\n') lineStarts.push(i + 1)
  const lineOf = (at: number): number => {
    let lo = 0, hi = lineStarts.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= at) lo = mid; else hi = mid - 1 }
    return lo + 1
  }
  const perLine = new Map<number, number>()
  /** The module each open brace belongs to. */
  const scopes: Array<string | null> = []
  let paren = 0, bracket = 0
  let inExpr = false
  /** The chain the last closed argument list belongs to: the next statement continues it. */
  let afterInst: number | null = null
  /** The statement whose argument list is open. */
  let pending: number | null = null
  let star: number | null = null
  /** `module name(…)` was just read and its body follows. */
  let declared: string | null = null
  /** The module a body without braces belongs to, until its `;`. */
  let single: string | null = null
  const isNameStart = (c: string) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$'
  const isNameChar = (c: string) => isNameStart(c) || (c >= '0' && c <= '9')
  const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r'
  let i = 0
  while (i < n) {
    const c = bare[i]
    if (isSpace(c)) { i++; continue }
    if (c === '"') { i++; while (i < n && bare[i] !== '"') i++; i++; continue }
    if (c === '(') { paren++; i++; continue }
    if (c === ')') {
      paren = Math.max(0, paren - 1); i++
      if (paren === 0 && pending !== null) { afterInst = out[pending].head; pending = null }
      continue
    }
    if (c === '[') { bracket++; i++; continue }
    if (c === ']') { bracket = Math.max(0, bracket - 1); i++; continue }
    if (paren > 0 || bracket > 0) { i++; continue }
    if (c === ';') { inExpr = false; afterInst = null; star = null; single = null; declared = null; i++; continue }
    if (c === '{') { scopes.push(declared ?? single ?? scopes[scopes.length - 1] ?? null); declared = null; afterInst = null; star = null; inExpr = false; i++; continue }
    if (c === '}') { scopes.pop(); afterInst = null; star = null; inExpr = false; single = null; i++; continue }
    if (inExpr) { i++; continue }
    if (c === '=') { inExpr = true; i++; continue }
    if (c === '*') { star = i; i++; continue }
    if (!isNameStart(c)) { i++; continue }
    let j = i + 1
    while (j < n && isNameChar(bare[j])) j++
    const word = bare.slice(i, j)
    let k = j
    while (k < n && isSpace(bare[k])) k++
    if (word === 'module') {
      let e = k
      while (e < n && isNameChar(bare[e])) e++
      declared = e > k ? bare.slice(k, e) : null
      afterInst = null; star = null
      i = e
      continue
    }
    if (word === 'function') { inExpr = true; i = j; continue }
    if (word === 'include' || word === 'use') {
      const close = bare.indexOf('>', j), nl = bare.indexOf('\n', j)
      i = close >= 0 && (nl < 0 || close < nl) ? close + 1 : nl < 0 ? n : nl
      continue
    }
    // A name being assigned, `else`, or a word this scan does not know as a statement.
    if (bare[k] !== '(') { afterInst = null; i = j; continue }
    if (NOT_MARKED.has(word)) { afterInst = null; i = j; continue }
    const line = lineOf(i)
    const ord = perLine.get(line) ?? 0
    perLine.set(line, ord + 1)
    if (declared !== null) { single = declared; declared = null }
    const index = out.length
    out.push({
      at: i, line, ord, name: word,
      kind: PRIMITIVES.has(word) ? 1 : OPERATORS.has(word) ? 3 : 2,
      head: afterInst ?? index, starAt: star, module: single ?? scopes[scopes.length - 1] ?? null,
    })
    star = null; afterInst = null; pending = index
    i = j
  }
  return out
}

/** A statement as the owner would recognise it: from its chain's first word to its `;` (or its `{`), on one line. */
export function statementText(source: string, at: number): string {
  const { bare } = codeView(source)
  let paren = 0, bracket = 0, end = bare.length, block = false
  for (let i = at; i < bare.length; i++) {
    const c = bare[i]
    if (c === '(') paren++
    else if (c === ')') paren--
    else if (c === '[') bracket++
    else if (c === ']') bracket--
    else if (paren <= 0 && bracket <= 0 && (c === ';' || c === '{')) { end = c === ';' ? i + 1 : i; block = c === '{'; break }
  }
  const text = source.slice(at, end).replace(/\s+/g, ' ').trim() + (block ? ' { … }' : '')
  return text.length > STATEMENT_TEXT ? text.slice(0, STATEMENT_TEXT - 1) + '…' : text
}

/** A file a design names, with where its path stands in the source. */
export type PathSpan = { kind: 'include' | 'use' | 'import' | 'surface'; path: string; start: number; end: number }

/** The literal paths of `include <…>`, `use <…>`, `import("…")` and `surface("…")`, with their places. */
export function pathSpans(source: string): PathSpan[] {
  const { code, bare } = codeView(source)
  const out: PathSpan[] = []
  for (const m of bare.matchAll(/\b(include|use)\s*<([^>\n]*)>/g)) {
    const start = m.index! + m[0].indexOf('<') + 1
    const end = m.index! + m[0].length - 1
    out.push({ kind: m[1] as 'include' | 'use', path: code.slice(start, end).trim(), start, end })
  }
  for (const m of bare.matchAll(/\b(import|surface)\s*\(/g)) {
    const base = m.index! + m[0].length
    const lit = /^\s*(?:file\s*=\s*)?"((?:[^"\\\n]|\\.)*)"\s*[,)]/.exec(code.slice(base))
    if (!lit) continue
    const start = base + lit[0].indexOf('"') + 1
    out.push({ kind: m[1] as 'import' | 'surface', path: lit[1].replace(/\\(.)/g, '$1'), start, end: start + lit[1].length })
  }
  return out
}

/**
 * The design with a marker colour in front of every statement, and each file
 * it names by a path of its own choosing (`rewrite`, null to leave it): the
 * engine builds this copy from a folder of its own, where a relative path
 * would not find the file.
 */
export function instrument(source: string, statements: Statement[], rewrite: (span: PathSpan) => string | null): string {
  const edits: Array<{ at: number; del: number; ins: string }> = []
  for (const s of statements) {
    if (s.line > 0xffff || s.ord > 0xff) continue
    edits.push({ at: s.at, del: 0, ins: `color([${s.line >> 8}/255, ${s.line & 0xff}/255, ${s.ord}/255, ${s.kind}/255]) ` })
  }
  for (const span of pathSpans(source)) {
    const to = rewrite(span)
    if (to !== null) edits.push({ at: span.start, del: span.end - span.start, ins: to })
  }
  edits.sort((a, b) => b.at - a.at)
  let text = source
  for (const e of edits) text = text.slice(0, e.at) + e.ins + text.slice(e.at + e.del)
  return text
}

/** One solid of the expanded design: what a face of the traced mesh belongs to. */
export type Unit = {
  /** From 1: the number its faces carry. */
  id: number
  /** The node: `cube`, `cylinder`, `linear_extrude`, `hull` … */
  what: string
  /** The statement that made it: the first of the chain its innermost marker belongs to. Null when no marker is around it. */
  own: number | null
  /**
   * What to switch off to take it away, nearest first: its own statement, then each module call it was made
   * inside. A statement that is the first child of a `difference()` is replaced by that difference, because
   * switching the first child off alone would make the first hole the body.
   */
  targets: number[]
  /** Every statement it is made inside (each chain's first word): switching any of them off takes it away. */
  within: number[]
  /** It is cut away from something (an odd number of `difference()` second-or-later children around it). */
  cutter: boolean
  /** The box of the solid itself, where the tree says enough to know it (a cube, sphere, cylinder or polyhedron under plain transforms); else null. */
  box: Box | null
  /**
   * Where its design turns it (the 3D view's Rotate): the frame at the first `rotate` of its own chain, that is,
   * the calls around the statement times the translations before that rotate; with no rotate in its own chain, the
   * first rotate of the nearest call it is made inside. Null when none has one, or the tree's matrices there are
   * not a turn (a scale, a mirror) or could not be read.
   */
  hinge: Hinge | null
  /** Its own axes (the 3D view's Resize): the turn of the matrix it stands under, column by column; null under a scale or a mirror. */
  frame: Frame3 | null
  /**
   * The eight corners of the solid's own box as the tree places it, where the tree says enough (the same solids as
   * `box`): what it is whole, whatever a union or a difference cut from its faces. The 3D view's check judges a
   * turned or moved solid by them, because a part sunk into another shows only the faces that stick out.
   */
  corners: Vec3[] | null
}

export type Vec3 = [number, number, number]
/** Three unit vectors in plate coordinates: x, y and z of a frame. */
export type Frame3 = [Vec3, Vec3, Vec3]
/** A point a part turns about, and the axes it turns about there. */
export type Hinge = { at: Vec3; axes: Frame3 }

export type Trace = { ok: true; csg: string; units: Unit[] } | { ok: false; reason: string }

type Frame = { name: string; children: number; cut: boolean; mark: number | null; redirect: number | null; unit: boolean; matrix: number[] | null }
type Box = { min: [number, number, number]; max: [number, number, number] }

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** The 4 x 4 matrix of a `multmatrix([[…], …])` line, row by row; null when it is not sixteen numbers. */
function matrixOf(line: string): number[] | null {
  const m = /^multmatrix\((\[\[.*\]\])\)/.exec(line)
  if (!m) return null
  try {
    const rows = JSON.parse(m[1]) as unknown
    if (!Array.isArray(rows) || rows.length !== 4) return null
    const flat = rows.flat()
    return flat.length === 16 && flat.every(v => typeof v === 'number' && Number.isFinite(v)) ? flat as number[] : null
  } catch {
    return null
  }
}

function matMul(a: number[], b: number[]): number[] {
  const o = new Array<number>(16)
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c]
  return o
}

const num = (line: string, name: string): number | null => {
  const m = new RegExp(`\\b${name} = (-?[0-9.]+(?:e[-+]?[0-9]+)?)`).exec(line)
  return m ? Number(m[1]) : null
}

/** A leaf solid's own box before any transform, from its line of the tree; null for what this does not read (an import, a surface). */
function localBox(name: string, line: string): Box | null {
  const centred = /\bcenter = true\b/.test(line)
  if (name === 'cube') {
    const s = /\bsize = \[([^\]]+)\]/.exec(line)?.[1].split(',').map(Number)
    if (!s || s.length !== 3 || !s.every(Number.isFinite)) return null
    return centred ? { min: [-s[0] / 2, -s[1] / 2, -s[2] / 2], max: [s[0] / 2, s[1] / 2, s[2] / 2] } : { min: [0, 0, 0], max: [s[0], s[1], s[2]] }
  }
  if (name === 'sphere') {
    const r = num(line, 'r')
    return r === null ? null : { min: [-r, -r, -r], max: [r, r, r] }
  }
  if (name === 'cylinder') {
    const h = num(line, 'h'), r1 = num(line, 'r1'), r2 = num(line, 'r2')
    if (h === null || r1 === null || r2 === null) return null
    const r = Math.max(r1, r2)
    return centred ? { min: [-r, -r, -h / 2], max: [r, r, h / 2] } : { min: [-r, -r, 0], max: [r, r, h] }
  }
  if (name === 'polyhedron') {
    const from = line.indexOf('points = [[')
    const to = from < 0 ? -1 : line.indexOf(']]', from)
    if (to < 0) return null
    try {
      const pts = JSON.parse(line.slice(from + 'points = '.length, to + 2)) as number[][]
      const box: Box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
      for (const pt of pts) for (let a = 0; a < 3; a++) { if (!Number.isFinite(pt[a])) return null; if (pt[a] < box.min[a]) box.min[a] = pt[a]; if (pt[a] > box.max[a]) box.max[a] = pt[a] }
      return pts.length ? box : null
    } catch {
      return null
    }
  }
  return null
}

/**
 * The turn of a matrix, column by column, or null when it is not one: OpenSCAD writes its matrices with six
 * significant digits (cos 20° is 0.939693), so the columns are held to unit length and to each other within 1e-4,
 * and the turn must not mirror (its determinant is positive).
 */
function turnOf(m: number[] | null): Frame3 | null {
  if (!m) return null
  const cols: Frame3 = [[m[0], m[4], m[8]], [m[1], m[5], m[9]], [m[2], m[6], m[10]]]
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dot(cols[i], cols[i]) - 1) > 1e-4) return null
    for (let j = i + 1; j < 3; j++) if (Math.abs(dot(cols[i], cols[j])) > 1e-4) return null
  }
  const [a, b, c] = cols
  const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])
  if (det <= 0) return null
  return cols.map(v => { const l = Math.sqrt(dot(v, v)); return [v[0] / l, v[1] / l, v[2] / l] }) as Frame3
}

/** The eight corners of a box under a transform. */
function cornersOf(box: Box, m: number[]): Vec3[] {
  const out: Vec3[] = []
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? box.max[0] : box.min[0], y = c & 2 ? box.max[1] : box.min[1], z = c & 4 ? box.max[2] : box.min[2]
    out.push([0, 1, 2].map(a => m[a * 4] * x + m[a * 4 + 1] * y + m[a * 4 + 2] * z + m[a * 4 + 3]) as Vec3)
  }
  return out
}

/** A box under a transform: the box of its eight corners. */
function moved(box: Box, m: number[]): Box {
  const out: Box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? box.max[0] : box.min[0], y = c & 2 ? box.max[1] : box.min[1], z = c & 4 ? box.max[2] : box.min[2]
    for (let a = 0; a < 3; a++) {
      const v = m[a * 4] * x + m[a * 4 + 1] * y + m[a * 4 + 2] * z + m[a * 4 + 3]
      if (v < out.min[a]) out.min[a] = v
      if (v > out.max[a]) out.max[a] = v
    }
  }
  return out
}

/** One colour component of a part number, written so that it reads back as the same integer whether the export rounds or truncates. */
const component = (v: number): string => ((v + 0.25) / 255).toFixed(8)

/**
 * Read OpenSCAD's expanded tree (`-o x.csg` of the instrumented design):
 * every marker and every colour of the design becomes a plain group, and
 * every solid outside another gets a colour that is its number. Returns that
 * tree and what each number is.
 */
export function traceDump(dump: string, statements: Statement[]): Trace {
  const byKey = new Map<string, number>()
  statements.forEach((s, i) => byKey.set(`${s.line}:${s.ord}`, i))
  const units: Unit[] = []
  const stack: Frame[] = []
  const out: string[] = []
  let inUnit = 0
  const frameOf = (mark: number): Frame | undefined => stack.find(f => f.mark === mark)
  const target = (mark: number): number => {
    const head = statements[mark].head
    return frameOf(head)?.redirect ?? head
  }
  for (const raw of dump.split(/\r?\n/)) {
    const t = raw.trim()
    if (t === '') continue
    if (t === '}') {
      const f = stack.pop()
      if (!f) return { ok: false, reason: 'OpenSCAD\'s expanded tree closes a node it never opened' }
      out.push('}')
      if (f.unit) { out.push('}'); inUnit-- }
      continue
    }
    const open = t.endsWith('{'), leaf = t.endsWith(';')
    const name = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/.exec(t)?.[1]
    if (!name || (!open && !leaf)) return { ok: false, reason: `OpenSCAD's expanded tree has a line this reader does not know: ${t.slice(0, 80).replace(/[^ -~]+/g, ' ').trim() || '(not text)'}` }
    const parent = stack[stack.length - 1]
    const index = parent ? parent.children++ : 0
    const above = parent ? parent.matrix : IDENTITY
    const cut = parent ? (parent.name === 'difference' && index >= 1 ? !parent.cut : parent.cut) : false
    if (name === 'color') {
      let mark: number | null = null
      const nums = /^color\(\[([^\]]*)\]/.exec(t)?.[1].split(',').map(Number) ?? []
      if (nums.length === 4 && nums.every(Number.isFinite)) {
        const kind = Math.round(nums[3] * 255)
        if (kind >= 1 && kind <= 3 && Math.abs(nums[3] * 255 - kind) < 0.02) {
          const found = byKey.get(`${Math.round(nums[0] * 255) * 256 + Math.round(nums[1] * 255)}:${Math.round(nums[2] * 255)}`)
          if (found !== undefined && statements[found].kind === kind) mark = found
        }
      }
      if (!open) { out.push('group();'); continue }
      let redirect: number | null = null
      if (mark !== null && parent && parent.name === 'difference' && index === 0) {
        // The statement around that difference: the nearest marker above it, taken at the start of its chain.
        let around: Frame | undefined
        for (let i = stack.length - 1; i >= 0; i--) if (stack[i].mark !== null) { around = stack[i]; break }
        if (around) redirect = target(around.mark!)
      }
      stack.push({ name: 'group', children: 0, cut, mark, redirect, unit: false, matrix: above })
      out.push('group() {')
      continue
    }
    const isUnit = inUnit === 0 && (leaf ? LEAF_SOLIDS.has(name) : !TRANSPARENT.has(name))
    if (!isUnit) {
      out.push(t)
      if (open) {
        const own = name === 'multmatrix' ? matrixOf(t) : IDENTITY
        stack.push({ name, children: 0, cut, mark: null, redirect: null, unit: false, matrix: above && own ? matMul(above, own) : null })
      }
      continue
    }
    if (units.length >= MAX_PARTS) return { ok: false, reason: `the design makes more than ${MAX_PARTS} separate solids; parts are traced up to that many` }
    const id = units.length + 1
    const marks = stack.filter(f => f.mark !== null).map(f => f.mark!)
    const innermost = marks.length ? marks[marks.length - 1] : null
    const own = innermost === null ? null : statements[innermost].head
    const targets: number[] = []
    if (innermost !== null) targets.push(target(innermost))
    for (let i = marks.length - 1; i >= 0; i--) {
      if (statements[marks[i]].kind !== 2) continue
      const tg = target(marks[i])
      if (!targets.includes(tg)) targets.push(tg)
    }
    const local = leaf && above ? localBox(name, t) : null
    const within = [...new Set(marks.map(m => statements[m].head))]
    // The hinge: the marker of the first rotate of its own chain stands where that rotate turns it. A part whose own
    // chain has no rotate turns where the chains around it inside its module turn it, or the call that places that
    // module (a board drawn flat inside a module, turned by the line that places the module: the skee-ball target of
    // 2026-12-10); never further out, where a rotate turns far more than this part (a whole machine turned).
    let hinge: Hinge | null = null
    if (own !== null) {
      const chains = [own]
      for (let i = marks.length - 1; i >= 0; i--) {
        if (!chains.includes(statements[marks[i]].head)) chains.push(statements[marks[i]].head)
        if (statements[marks[i]].kind === 2) break
      }
      for (const head of chains) {
        const at = stack.find(f => f.mark !== null && statements[f.mark].head === head && statements[f.mark].name === 'rotate')
        if (!at) continue
        const axes = turnOf(at.matrix)
        if (at.matrix && axes) hinge = { at: [at.matrix[3], at.matrix[7], at.matrix[11]], axes }
        break
      }
    }
    units.push({ id, what: name, own, targets, within, cutter: cut, box: local && above ? moved(local, above) : null, hinge, frame: turnOf(above), corners: local && above ? cornersOf(local, above) : null })
    out.push(`color([${component(Math.floor(id / 65025))}, ${component(Math.floor(id / 255) % 255)}, ${component(id % 255)}, 1]) {`)
    out.push(t)
    if (leaf) out.push('}')
    else { stack.push({ name, children: 0, cut, mark: null, redirect: null, unit: true, matrix: null }); inUnit++ }
  }
  if (stack.length) return { ok: false, reason: 'OpenSCAD\'s expanded tree ends inside a node' }
  if (units.length === 0) return { ok: false, reason: 'the design makes no solid this reader knows' }
  return { ok: true, csg: out.join('\n') + '\n', units }
}

export type OffMesh = { ok: true; triangles: Float32Array; ids: Uint16Array; count: number } | { ok: false; reason: string }

/**
 * An OFF file as OpenSCAD writes it (`OFF`, the counts, a line per vertex, a
 * line per face: its corner count, its corners, then its colour as 0–255
 * integers when it has one), as triangles with the part number each colour
 * is. A face of more than three corners is cut into a fan; a colour that is
 * no part's number is part 0.
 */
export function readOff(text: string, parts: number, maxTriangles: number): OffMesh {
  const lines = text.split(/\r?\n/)
  let at = 0
  const next = (): string | null => {
    while (at < lines.length) {
      const l = lines[at++].replace(/#.*$/, '').trim()
      if (l) return l
    }
    return null
  }
  let head = next()
  if (head === null || !/^OFF\b/.test(head)) return { ok: false, reason: 'not an OFF file' }
  head = head.slice(3).trim() || next()
  const counts = head?.split(/\s+/).map(Number) ?? []
  const nv = counts[0], nf = counts[1]
  if (!Number.isInteger(nv) || !Number.isInteger(nf) || nv < 3 || nf < 1) return { ok: false, reason: 'the OFF file names no vertices or no faces' }
  const verts = new Float64Array(nv * 3)
  for (let i = 0; i < nv; i++) {
    const l = next()
    const p = l?.split(/\s+/).map(Number) ?? []
    if (p.length < 3 || !p.slice(0, 3).every(Number.isFinite)) return { ok: false, reason: `vertex ${i + 1} of the OFF file is not three numbers` }
    verts[i * 3] = p[0]; verts[i * 3 + 1] = p[1]; verts[i * 3 + 2] = p[2]
  }
  let tris = new Float32Array(Math.min(nf, maxTriangles + 1) * 9)
  let ids = new Uint16Array(Math.min(nf, maxTriangles + 1))
  let count = 0
  for (let f = 0; f < nf; f++) {
    const p = next()?.split(/\s+/).map(Number) ?? []
    const corners = p[0]
    if (!Number.isInteger(corners) || corners < 3 || p.length < 1 + corners) return { ok: false, reason: `face ${f + 1} of the OFF file is not a polygon` }
    const colour = p.slice(1 + corners)
    let id = 0
    if (colour.length >= 3 && colour.slice(0, 3).every(v => Number.isInteger(v) && v >= 0 && v < 255)) {
      id = colour[0] * 65025 + colour[1] * 255 + colour[2]
      if (id > parts) id = 0
    }
    for (let c = 1; c + 1 < corners; c++) {
      if (count >= maxTriangles) return { ok: false, reason: `the traced mesh has more than ${maxTriangles.toLocaleString('en-US')} triangles` }
      if (count >= ids.length) {
        const moreTris = new Float32Array(tris.length * 2), moreIds = new Uint16Array(ids.length * 2)
        moreTris.set(tris); moreIds.set(ids)
        tris = moreTris; ids = moreIds
      }
      const corner = [p[1], p[1 + c], p[2 + c]]
      for (let k = 0; k < 3; k++) {
        const v = corner[k]
        if (!Number.isInteger(v) || v < 0 || v >= nv) return { ok: false, reason: `face ${f + 1} of the OFF file names a vertex that is not there` }
        tris[count * 9 + k * 3] = verts[v * 3]; tris[count * 9 + k * 3 + 1] = verts[v * 3 + 1]; tris[count * 9 + k * 3 + 2] = verts[v * 3 + 2]
      }
      ids[count++] = id
    }
  }
  return { ok: true, triangles: tris.slice(0, count * 9), ids: ids.slice(0, count), count }
}

/** A mesh's bounds and signed volume. */
export function solidOf(triangles: Float32Array): Box & { volume: number } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  let six = 0
  for (let o = 0; o < triangles.length; o += 9) {
    for (let v = 0; v < 9; v++) { const a = v % 3, x = triangles[o + v]; if (x < min[a]) min[a] = x; if (x > max[a]) max[a] = x }
    const ax = triangles[o], ay = triangles[o + 1], az = triangles[o + 2], bx = triangles[o + 3], by = triangles[o + 4], bz = triangles[o + 5], cx = triangles[o + 6], cy = triangles[o + 7], cz = triangles[o + 8]
    six += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)
  }
  return { min, max, volume: six / 6 }
}

/** Why the traced mesh is not the same solid as the built one (bounds within a hundredth of a millimetre, volume within a thousandth), or null. */
export function sameSolid(traced: Box & { volume: number }, built: { min: number[]; max: number[]; volume: number }): string | null {
  for (let a = 0; a < 3; a++) {
    if (Math.abs(traced.min[a] - built.min[a]) > 0.01 || Math.abs(traced.max[a] - built.max[a]) > 0.01) return 'its bounds differ from the built mesh'
  }
  if (Math.abs(traced.volume - built.volume) > Math.max(1, Math.abs(built.volume) * 0.001)) return 'its volume differs from the built mesh'
  return null
}

/**
 * The traced mesh as a binary STL whose two attribute bytes per triangle are
 * the part number: any STL reader shows the model, and the dashboard's viewer
 * reads the numbers.
 */
export function partsStl(triangles: Float32Array, ids: Uint16Array): Uint8Array {
  return writeStl(triangles, 'CynCo parts mesh: the attribute of a triangle is its part number', ids)
}

export type PartStatement = { line: number; ord: number; text: string; module: string | null; parts: number }
/** `own`, `targets` and `within` index `statements`; `within` is every listed statement the part is made inside (what a Remove of that statement takes). */
/**
 * `hinge` and `frame` (2026-12-10, the 3D view's Rotate and Resize) are absent from a `parts.json` written before
 * them, and every reader takes an absent one as null.
 */
export type Part = { id: number; what: string; cutter: boolean; own: number | null; targets: number[]; within: number[]; triangles: number; min: [number, number, number]; max: [number, number, number]; hinge?: Hinge | null; frame?: Frame3 | null; corners?: Vec3[] | null }
export type DisabledStatement = { line: number; ord: number; text: string; module: string | null }

/** What `parts.json` beside a built model holds, and the dashboard's 3D view reads. */
export type PartsInfo = {
  schema: 1
  /** The design, by its project path, and the hash of the text these lines are of. */
  source: string
  sourceSha256: string
  statements: PartStatement[]
  /** The parts that have faces on the mesh, by number. `own` and `targets` index `statements`. */
  parts: Part[]
  /** Triangles that carry no part's colour. */
  untraced: number
  /** Statements switched off with `*`: what Restore brings back. */
  disabled: DisabledStatement[]
}

const round2 = (n: number): number => Math.round(n * 100) / 100
// `+ 0` turns -0 into 0, so a written axis reads the same as one computed.
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6 + 0

/** Statements switched off with `*`, as the owner would recognise them. */
export function disabledStatements(source: string, statements: Statement[] = scanStatements(source)): DisabledStatement[] {
  return statements.filter(s => s.starAt !== null).map(s => ({ line: s.line, ord: s.ord, text: statementText(source, s.at), module: s.module }))
}

/** The table of parts: each unit that has faces, where they are, and the statements it hangs on. */
export function partsInfo(o: { source: string; sourceSha256: string; text: string; statements: Statement[]; units: Unit[]; triangles: Float32Array; ids: Uint16Array }): PartsInfo {
  const boxes = new Map<number, { n: number; min: [number, number, number]; max: [number, number, number] }>()
  let untraced = 0
  for (let t = 0; t < o.ids.length; t++) {
    const id = o.ids[t]
    if (id === 0) { untraced++; continue }
    let b = boxes.get(id)
    if (!b) { b = { n: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }; boxes.set(id, b) }
    b.n++
    for (let v = 0; v < 9; v++) { const a = v % 3, x = o.triangles[t * 9 + v]; if (x < b.min[a]) b.min[a] = x; if (x > b.max[a]) b.max[a] = x }
  }
  const index = new Map<number, number>()
  const statements: PartStatement[] = []
  const use = (s: number): number => {
    let i = index.get(s)
    if (i === undefined) {
      const st = o.statements[s]
      i = statements.length
      index.set(s, i)
      statements.push({ line: st.line, ord: st.ord, text: statementText(o.text, st.at), module: st.module, parts: 0 })
    }
    return i
  }
  const parts: Part[] = []
  const shown = o.units.filter(u => boxes.has(u.id))
  for (const u of shown) {
    const b = boxes.get(u.id)!
    const own = u.own === null ? null : use(u.own)
    const axes = (f: Frame3): Frame3 => f.map(v => v.map(round6)) as Frame3
    parts.push({
      id: u.id, what: u.what, cutter: u.cutter, own, targets: u.targets.map(use), within: [], triangles: b.n, min: b.min.map(round2) as [number, number, number], max: b.max.map(round2) as [number, number, number],
      hinge: u.hinge ? { at: u.hinge.at.map(round2) as Vec3, axes: axes(u.hinge.axes) } : null, frame: u.frame ? axes(u.frame) : null,
      corners: u.corners ? u.corners.map(c => c.map(round2) as Vec3) : null,
    })
  }
  // What switching a listed statement off takes away: every part made inside it, whichever statement is its own.
  shown.forEach((u, k) => {
    for (const s of u.within) {
      const i = index.get(s)
      if (i === undefined) continue
      parts[k].within.push(i)
      statements[i].parts++
    }
  })
  return { schema: 1, source: o.source, sourceSha256: o.sourceSha256, statements, parts, untraced, disabled: disabledStatements(o.text, o.statements) }
}

const span = (lo: number, hi: number): string => `${fmt(lo)}..${fmt(hi)}`
const fmt = (n: number): string => (Math.round(n * 10) / 10).toString()
const where = (p: { min: number[]; max: number[] }): string => `x ${span(p.min[0], p.max[0])} y ${span(p.min[1], p.max[1])} z ${span(p.min[2], p.max[2])}`

/**
 * The parts for the model's eyes: one line per statement that made faces, in
 * the order of the file, with what it made and where (mm, the bounds of its
 * faces; two places a line). Bounded by `budget` characters: a design of a
 * hundred statements is not read back whole on every build.
 */
export function partsLines(info: PartsInfo, budget = 2400): string[] {
  const groups = new Map<number, Part[]>()
  const loose: Part[] = []
  for (const p of info.parts) {
    if (p.own === null) { loose.push(p); continue }
    const g = groups.get(p.own)
    if (g) g.push(p); else groups.set(p.own, [p])
  }
  const rows = [...groups.entries()].sort((a, b) => info.statements[a[0]].line - info.statements[b[0]].line || info.statements[a[0]].ord - info.statements[b[0]].ord)
  const out: string[] = []
  let used = 0, shown = 0
  for (const [s, list] of rows) {
    const st = info.statements[s]
    const kinds = [...new Set(list.map(p => p.what))].join('/')
    const holes = list.every(p => p.cutter) ? ' (cuts a hole)' : list.some(p => p.cutter) ? ' (some cut holes)' : ''
    const places = list.slice(0, 2).map(where).join(' | ') + (list.length > 2 ? ` | … ${list.length - 2} more` : '')
    const text = st.text.length > 90 ? st.text.slice(0, 89) + '…' : st.text
    const line = `- line ${st.line}${st.module ? ` in ${st.module}()` : ''}: ${text} → ${list.length === 1 ? kinds : `${list.length} × ${kinds}`}${holes} at ${places}`
    if (used + line.length > budget && shown > 0) break
    out.push(line)
    used += line.length
    shown++
  }
  if (rows.length > shown) out.push(`- … and ${rows.length - shown} more statements, not listed to keep this short (the 3D view's parts have them all; Read the design for the rest)`)
  if (loose.length) out.push(`- ${loose.length} part${loose.length === 1 ? '' : 's'} made by no statement of this file (inside a file it includes)`)
  if (info.untraced) out.push(`- ${info.untraced.toLocaleString('en-US')} triangles carry no part (faces OpenSCAD made new, as a hull does)`)
  return out
}

/**
 * Statements whose solids have no twin on the other side, when the model is
 * otherwise mirrored left to right: a solid's box, mirrored, is another
 * solid's box (or its own) within a twentieth of a millimetre. The box is the
 * solid's own where the tree gave one (`solids`), else the bounds of its
 * faces. Said only for a model at least two thirds mirrored with at most
 * eight odd statements: anything else is not a mirrored design, and a list of
 * everything helps nobody. The stray cubes of the robot chat stood at one
 * corner of a mirrored torso and head: this would have named their line in
 * the first build's result.
 */
export function mirrorLines(info: PartsInfo, solids: Map<number, { min: number[]; max: number[] }> = new Map()): string[] {
  const parts = info.parts.map(p => ({ p, box: solids.get(p.id) ?? p }))
  if (parts.length < 6) return []
  let lo = Infinity, hi = -Infinity
  for (const { box } of parts) { if (box.min[0] < lo) lo = box.min[0]; if (box.max[0] > hi) hi = box.max[0] }
  const tol = 0.05
  const near = (a: number, b: number) => Math.abs(a - b) <= tol
  const oddAbout = (mid: number) => parts.filter(({ box: a }) => !parts.some(({ box: b }) =>
    near(2 * mid - a.max[0], b.min[0]) && near(2 * mid - a.min[0], b.max[0]) &&
    near(a.min[1], b.min[1]) && near(a.max[1], b.max[1]) && near(a.min[2], b.min[2]) && near(a.max[2], b.max[2])))
  // Where the mirror stands: a stray part widens the model, so the middle of its width is only one guess; a design is
  // usually drawn about x = 0, and otherwise about the middle of most of its parts.
  const centres = parts.map(({ box }) => (box.min[0] + box.max[0]) / 2).sort((a, b) => a - b)
  let mid = 0
  let odd = oddAbout(0)
  for (const guess of [(lo + hi) / 2, centres[Math.floor(centres.length / 2)]]) {
    const o = oddAbout(guess)
    if (o.length < odd.length) { odd = o; mid = guess }
  }
  if (odd.length === 0 || (parts.length - odd.length) / parts.length < 2 / 3) return []
  const byStatement = new Map<number | null, typeof odd>()
  for (const o of odd) {
    const g = byStatement.get(o.p.own)
    if (g) g.push(o); else byStatement.set(o.p.own, [o])
  }
  if (byStatement.size > 8) return []
  const out = [`Left/right check: the model is mirrored about x = ${fmt(mid)} except for what ${byStatement.size === 1 ? 'this line makes' : `these ${byStatement.size} lines make`}, which has nothing opposite it (meant, or a stray):`]
  const lineOfKey = (s: number | null): number => (s === null ? Infinity : info.statements[s].line)
  for (const [s, list] of [...byStatement.entries()].sort((a, b) => lineOfKey(a[0]) - lineOfKey(b[0]))) {
    const st = s === null ? null : info.statements[s]
    out.push(`- ${st ? `line ${st.line}${st.module ? ` in ${st.module}()` : ''}: ${st.text}` : `a ${list[0].p.what} of an included file`} → ${list.length === 1 ? 'a solid' : `${list.length} solids`} at ${list.slice(0, 2).map(o => where(o.box)).join(' | ')}${list.length > 2 ? ` | … ${list.length - 2} more` : ''}`)
  }
  return out
}

export type Switched = { ok: true; text: string; statement: string; line: number; module: string | null } | { ok: false; reason: string }

/**
 * Switch one statement off (`*` in front of the first word of its chain) or
 * back on (that `*` taken out). `line` and `ord` name it as `parts.json`
 * does. No line moves either way.
 */
export function switchStatement(source: string, line: number, ord: number, on: boolean): Switched {
  const statements = scanStatements(source)
  const s = statements.find(x => x.line === line && x.ord === ord)
  if (!s) return { ok: false, reason: `line ${line} of the design has no statement number ${ord + 1}` }
  if (on) {
    if (s.starAt === null || source[s.starAt] !== '*') return { ok: false, reason: `the statement at line ${line} is not switched off` }
    const text = source.slice(0, s.starAt) + source.slice(s.starAt + 1)
    return { ok: true, text, statement: statementText(text, s.at - 1), line: s.line, module: s.module }
  }
  const head = statements[s.head]
  if (head.starAt !== null) return { ok: false, reason: `the statement at line ${head.line} is already switched off` }
  return { ok: true, text: source.slice(0, head.at) + '*' + source.slice(head.at), statement: statementText(source, head.at), line: head.line, module: head.module }
}
