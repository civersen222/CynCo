/**
 * engine/genui/spec.ts — turn whatever the model wrote into a spec the page can draw.
 *
 * `validateSpec` never throws. It resolves component names case-insensitively,
 * relocates fields the model put at the wrong level (json-render's
 * `*_in_props` mistakes, both directions), coerces the shapes a 27B model
 * reaches for (numbers as strings, string option lists, chart `data` pairs,
 * table rows as objects, a nested tree instead of a flat map), drops what it
 * cannot draw and REPORTS every lossy decision so the model can fix the next
 * call. In `partial` mode (a half-streamed buffer repaired by jsonrepair) the
 * same pass runs silently: half-typed names and dangling ids are skipped
 * without errors because the next frame will complete them.
 */
import type { UiSpec, UiElement } from '../bridge/protocol.js'
import { GENUI_CATALOG, resolveComponentName, type PropDef, type ComponentDef } from './catalog.js'

export type { UiSpec, UiElement }

export const LIMITS = {
  /** Elements kept per surface (insertion order); sized to the 16k default output budget. */
  elements: 300,
  /** Items kept per array prop (table rows, chart points, options). */
  arrayItems: 500,
  /** Characters kept per string prop. */
  stringChars: 8000,
  /** Nesting depth from root. */
  depth: 24,
  idPattern: /^[A-Za-z0-9_-]{1,40}$/,
} as const

export type ValidateOptions = {
  /** A frame built from a half-streamed buffer: skip silently, report nothing. */
  partial?: boolean
}

export type ValidationResult = {
  /** The drawable spec, or null when nothing reachable from a root survived. */
  spec: UiSpec | null
  /** Human-readable, model-readable problems; always [] in partial mode. */
  errors: string[]
  /** Elements in `spec`. */
  count: number
}

/** A surface id the model may name: short, filesystem- and attribute-safe. */
export function isSurfaceId(v: unknown): v is string {
  return typeof v === 'string' && LIMITS.idPattern.test(v)
}

/** Names that are properties of every JS object: never an element id or an input name. */
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ELEMENT_KEYS = new Set(['type', 'props', 'children', 'visible', 'tab'])
/** Keys a model adds from other formats that mean nothing here and are not worth a report. */
const IGNORED_ELEMENT_KEYS = new Set(['id', 'key', 'component', 'catalogId', 'weight', 'slots', 'on', 'watch', 'repeat', 'metadata', 'accessibility'])
const CONTAINER_NAMES = new Set(Object.entries(GENUI_CATALOG).filter(([, d]) => d.children === 'any').map(([n]) => n))

type Ctx = { partial: boolean; errors: string[] }

function report(ctx: Ctx, msg: string): void {
  if (!ctx.partial) ctx.errors.push(msg)
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

// ─── scalar coercions ────────────────────────────────────────────

function toStr(v: unknown): string | undefined {
  if (typeof v === 'string') return v
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  if (typeof v === 'boolean') return String(v)
  return undefined
}

function toNum(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v === 'string') {
    const t = v.trim().replace(/,/g, '')
    if (t === '') return undefined
    const n = Number(t)
    return Number.isFinite(n) ? n : undefined
  }
  if (typeof v === 'boolean') return v ? 1 : 0
  return undefined
}

function toBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  if (typeof v === 'string') {
    const t = v.trim().toLowerCase()
    if (['true', 'yes', 'on', '1'].includes(t)) return true
    if (['false', 'no', 'off', '0', ''].includes(t)) return false
  }
  return undefined
}

function toEnum(v: unknown, def: PropDef): string | undefined {
  const options = def.enum ?? []
  const s = toStr(v)
  if (s !== undefined) {
    const t = s.trim().toLowerCase()
    for (const o of options) if (o.toLowerCase() === t) return o
  }
  return undefined
}

function clampStr(s: string, ctx: Ctx, at: string): string {
  if (s.length <= LIMITS.stringChars) return s
  report(ctx, `${at}: text cut at ${LIMITS.stringChars} characters`)
  return s.slice(0, LIMITS.stringChars)
}

function clampArr<T>(a: T[], ctx: Ctx, at: string): T[] {
  if (a.length <= LIMITS.arrayItems) return a
  report(ctx, `${at}: only the first ${LIMITS.arrayItems} of ${a.length} items were kept`)
  return a.slice(0, LIMITS.arrayItems)
}

function toStrs(v: unknown, ctx: Ctx, at: string): string[] | undefined {
  if (Array.isArray(v)) {
    const out: string[] = []
    for (const item of v) {
      const s = toStr(item) ?? (isObj(item) ? toStr(item.label ?? item.title ?? item.text ?? item.value ?? item.name) : undefined)
      if (s !== undefined) out.push(clampStr(s, ctx, at))
    }
    return clampArr(out, ctx, at)
  }
  const s = toStr(v)
  return s === undefined ? undefined : [clampStr(s, ctx, at)]
}

function toNums(v: unknown, ctx: Ctx, at: string): number[] | undefined {
  if (Array.isArray(v)) {
    const out: number[] = []
    for (const item of v) {
      const n = toNum(item) ?? (isObj(item) ? toNum(item.value ?? item.y ?? item.count) : undefined)
      if (n !== undefined) out.push(n)
    }
    return clampArr(out, ctx, at)
  }
  if (typeof v === 'string' && v.includes(',')) {
    const parts = v.split(',').map(toNum)
    if (parts.every(n => n !== undefined)) return parts as number[]
  }
  const n = toNum(v)
  return n === undefined ? undefined : [n]
}

/** `[{label, value}]` from strings, `{value}`-only or `{label}`-only objects. */
function toOptions(v: unknown, ctx: Ctx, at: string): Array<{ label: string; value: string }> | undefined {
  if (!Array.isArray(v)) {
    const s = toStr(v)
    if (s === undefined) return undefined
    v = s.includes(',') ? s.split(',').map(x => x.trim()).filter(Boolean) : [s]
  }
  const out: Array<{ label: string; value: string }> = []
  for (const item of v as unknown[]) {
    if (isObj(item)) {
      const label = toStr(item.label ?? item.title ?? item.text ?? item.name)
      const value = toStr(item.value ?? item.id ?? item.key)
      if (label !== undefined || value !== undefined) out.push({ label: clampStr(label ?? value!, ctx, at), value: clampStr(value ?? label!, ctx, at) })
    } else {
      const s = toStr(item)
      if (s !== undefined) out.push({ label: clampStr(s, ctx, at), value: clampStr(s, ctx, at) })
    }
  }
  return clampArr(out, ctx, at)
}

/** Table rows: arrays of cells, objects keyed by column, or single strings. */
function toRows(v: unknown, columns: string[], ctx: Ctx, at: string): string[][] | undefined {
  if (!Array.isArray(v)) return undefined
  const lower = columns.map(c => c.toLowerCase())
  const out: string[][] = []
  for (const row of v) {
    if (Array.isArray(row)) {
      out.push(row.map(c => clampStr(toStr(c) ?? (c == null ? '' : JSON.stringify(c)), ctx, at)))
    } else if (isObj(row)) {
      const keys = Object.keys(row)
      const cells = columns.map((c, i) => {
        const k = keys.find(k => k === c) ?? keys.find(k => k.toLowerCase() === lower[i]) ?? keys.find(k => k.toLowerCase().replace(/[^a-z0-9]/g, '') === lower[i].replace(/[^a-z0-9]/g, ''))
        const cell = k === undefined ? undefined : row[k]
        return clampStr(toStr(cell) ?? (cell == null ? '' : JSON.stringify(cell)), ctx, at)
      })
      // A row object whose keys match no column at all: take its values in order.
      if (cells.every(c => c === '') && keys.length) out.push(keys.map(k => clampStr(toStr(row[k]) ?? '', ctx, at)))
      else out.push(cells)
    } else {
      const s = toStr(row)
      if (s !== undefined) out.push([clampStr(s, ctx, at)])
    }
  }
  return clampArr(out, ctx, at)
}

/** Chart series from `[{name, values}]`, `[{category, values}]`, `[{label, data}]`, `number[]` or `[number[]]`. */
function toSeries(v: unknown, ctx: Ctx, at: string): Array<{ name: string; values: number[] }> | undefined {
  if (!Array.isArray(v)) return undefined
  if (v.every(x => typeof x === 'number' || typeof x === 'string')) {
    const values = toNums(v, ctx, at)
    return values && values.length ? [{ name: '', values }] : undefined
  }
  const out: Array<{ name: string; values: number[] }> = []
  for (const item of v) {
    if (Array.isArray(item)) {
      const values = toNums(item, ctx, at)
      if (values) out.push({ name: '', values })
    } else if (isObj(item)) {
      const name = toStr(item.name ?? item.category ?? item.label ?? item.series ?? item.key) ?? ''
      const values = toNums(item.values ?? item.data ?? item.points ?? item.y, ctx, at)
      if (values) out.push({ name: clampStr(name, ctx, at), values })
    }
  }
  return clampArr(out, ctx, at)
}

function toObjs(v: unknown, def: PropDef, ctx: Ctx, at: string): Record<string, unknown>[] | undefined {
  if (!Array.isArray(v)) return undefined
  const fields = def.fields ?? {}
  const firstStringField = Object.keys(fields).find(k => fields[k].type === 'string' && fields[k].required) ?? Object.keys(fields).find(k => fields[k].type === 'string')
  const out: Record<string, unknown>[] = []
  for (const item of v) {
    let obj: Record<string, unknown> | undefined
    if (isObj(item)) obj = item
    else if (firstStringField !== undefined) {
      const s = toStr(item)
      if (s !== undefined) obj = { [firstStringField]: s }
    }
    if (!obj) continue
    const coerced = coerceProps(obj, fields, ctx, at, { silentUnknown: true })
    // An item missing a required field is kept when it has anything at all: a
    // half-described step still draws.
    if (Object.keys(coerced).length) out.push(coerced)
  }
  return clampArr(out, ctx, at)
}

function coerceValue(v: unknown, def: PropDef, ctx: Ctx, at: string): unknown {
  switch (def.type) {
    case 'string': { const s = toStr(v); return s === undefined ? undefined : clampStr(s, ctx, at) }
    case 'number': {
      let n = toNum(v)
      if (n === undefined) return undefined
      if (def.min !== undefined && n < def.min) n = def.min
      if (def.max !== undefined && n > def.max) n = def.max
      return n
    }
    case 'int': {
      // A whole number, exact in JS (an Image seed: 0 … 2^53−1), never rounded or wrapped; a boolean is not one.
      if (typeof v === 'boolean') return undefined
      const n = toNum(v)
      if (n === undefined || !Number.isSafeInteger(n)) return undefined
      if (def.min !== undefined && n < def.min) return undefined
      if (def.max !== undefined && n > def.max) return undefined
      return n
    }
    case 'boolean': return toBool(v)
    case 'enum': return toEnum(v, def)
    case 'string[]': return toStrs(v, ctx, at)
    case 'number[]': return toNums(v, ctx, at)
    case 'string[][]': return Array.isArray(v) ? v : undefined // Table handles rows with its columns
    case 'object': return isObj(v) ? v : undefined
    case 'object[]': return toObjs(v, def, ctx, at)
    default: return undefined
  }
}

/** Coerce one props object against a field table. Unknown keys are dropped (reported unless `silentUnknown`). */
function coerceProps(raw: Record<string, unknown>, fields: Record<string, PropDef>, ctx: Ctx, at: string, o: { silentUnknown?: boolean } = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const lowerFields = new Map(Object.keys(fields).map(k => [k.toLowerCase(), k]))
  for (const [rawKey, value] of Object.entries(raw)) {
    const key = Object.hasOwn(fields, rawKey) ? rawKey : lowerFields.get(rawKey.toLowerCase())
    if (!key) {
      if (!o.silentUnknown) report(ctx, `${at}: unknown prop "${rawKey}" was dropped`)
      continue
    }
    if (value === null || value === undefined) continue
    const def = fields[key]
    const coerced = coerceValue(value, def, ctx, `${at}.${key}`)
    if (coerced === undefined) {
      if (def.type === 'enum') {
        report(ctx, `${at}.${key}: "${String(value)}" is not one of ${(def.enum ?? []).join('|')}; using "${def.default ?? def.enum?.[0]}"`)
      } else if (def.type === 'int') {
        const range = def.min !== undefined && def.max !== undefined ? ` from ${def.min} to ${def.max}` : ''
        // At most 60 characters of the value, as the src hint shows: a prompt in the
        // wrong slot is kilobytes, and the note rides the tool result and the final frame.
        report(ctx, `${at}.${key}: "${String(value).slice(0, 60)}" is not a whole number${range} — dropped`)
      } else {
        report(ctx, `${at}.${key}: expected ${def.type}, got ${Array.isArray(value) ? 'an array' : typeof value}`)
      }
      continue
    }
    out[key] = coerced
  }
  return out
}

// ─── per-component shape rules (A5) ──────────────────────────────

function shapeProps(type: string, props: Record<string, unknown>, ctx: Ctx, at: string): Record<string, unknown> {
  const p = { ...props }
  if (type === 'Table') {
    if (p.columns === undefined && Array.isArray(p.rows) && p.rows.length && isObj(p.rows[0])) p.columns = Object.keys(p.rows[0] as object)
    if (p.columns === undefined && Array.isArray(p.headers)) { p.columns = p.headers; delete p.headers }
    if (p.rows === undefined && Array.isArray(p.data)) { p.rows = p.data; delete p.data }
  }
  if (type === 'BarChart' || type === 'LineChart') {
    // `data: [{label, value}]` → labels + one series (json-render's simplest chart contract).
    if (p.series === undefined && Array.isArray(p.data) && p.data.every(isObj)) {
      const pairs = p.data as Record<string, unknown>[]
      if (p.labels === undefined) p.labels = pairs.map(d => toStr(d.label ?? d.name ?? d.x) ?? '')
      p.series = [{ name: '', values: pairs.map(d => toNum(d.value ?? d.y ?? d.count) ?? 0) }]
      delete p.data
    } else if (p.series === undefined && Array.isArray(p.data)) { p.series = p.data; delete p.data }
    if (p.series === undefined && Array.isArray(p.values)) { p.series = p.values; delete p.values }
    if (p.series !== undefined) p.series = toSeries(p.series, ctx, `${at}.series`) ?? p.series
  }
  if (type === 'PieChart') {
    if (Array.isArray(p.data) && p.data.every(isObj)) {
      const pairs = p.data as Record<string, unknown>[]
      if (p.labels === undefined) p.labels = pairs.map(d => toStr(d.label ?? d.name) ?? '')
      if (p.values === undefined) p.values = pairs.map(d => toNum(d.value ?? d.count) ?? 0)
      delete p.data
    }
    if (p.values === undefined && Array.isArray(p.series)) {
      const s = toSeries(p.series, ctx, `${at}.series`)
      if (s && s.length) p.values = s[0].values
      delete p.series
    }
  }
  if (type === 'Sparkline' && p.values === undefined && Array.isArray(p.data)) { p.values = p.data; delete p.data }
  if (type === 'Select' || type === 'Radio' || type === 'CheckboxGroup') {
    if (p.options === undefined) {
      if (p.items !== undefined) { p.options = p.items; delete p.items }
      else if (p.choices !== undefined) { p.options = p.choices; delete p.choices }
    }
    // Strings, {value}-only and {label}-only choices become {label, value} pairs.
    if (p.options !== undefined) p.options = toOptions(p.options, ctx, `${at}.options`) ?? p.options
  }
  if (type === 'Tags' && p.items === undefined && p.tags !== undefined) { p.items = p.tags; delete p.tags }
  if (type === 'FollowUps' && p.items === undefined) {
    if (p.questions !== undefined) { p.items = p.questions; delete p.questions }
    else if (p.suggestions !== undefined) { p.items = p.suggestions; delete p.suggestions }
  }
  if ((type === 'Text' || type === 'Markdown') && p.text === undefined && typeof p.content === 'string') { p.text = p.content; delete p.content }
  if (type === 'Heading' && p.text === undefined && typeof p.title === 'string') { p.text = p.title; delete p.title }
  if (type === 'Callout' && p.message === undefined) {
    if (typeof p.text === 'string') { p.message = p.text; delete p.text }
    else if (typeof p.description === 'string') { p.message = p.description; delete p.description }
  }
  if (type === 'Button' && p.label === undefined && typeof p.text === 'string') { p.label = p.text; delete p.text }
  if (type === 'Button' && p.action === undefined && isObj(p.action === undefined ? undefined : p.action)) { /* unreachable */ }
  if (type === 'Button' && isObj(p.action)) {
    // A2UI `{event:{name, context}}` / OpenUI `{type:'continue_conversation', context}` shapes.
    const a = p.action as Record<string, unknown>
    const ev = isObj(a.event) ? (a.event as Record<string, unknown>) : a
    const name = toStr(ev.name ?? ev.action ?? ev.type)
    if (name !== undefined) p.action = name
    if (p.context === undefined && isObj(ev.context)) p.context = ev.context
  }
  if (type === 'Code' && p.code === undefined && typeof p.text === 'string') { p.code = p.text; delete p.text }
  if (type === 'Image') {
    // F174: "prompt" describes a picture the engine paints (engine/imagegen);
    // "src" is a real URL or the path of an image file the model wrote into
    // the project (`projectImagePath`). Anything else is dropped, never turned
    // into a prompt — "aliens/a.bmp" describes nothing. "seed" is another
    // take of the same prompt (coerced as an int by the catalog; here only
    // its place is checked: it means nothing without a prompt).
    // coerceProps and the relocation above take any letter case, so "Src",
    // "Prompt" and "Seed" must meet these checks too; the exact name wins a tie.
    for (const k of Object.keys(p)) {
      const canon = k.toLowerCase()
      if ((canon !== 'prompt' && canon !== 'src' && canon !== 'seed') || k === canon) continue
      if (p[canon] === undefined || p[canon] === null) p[canon] = p[k]
      else report(ctx, `${at}: "${k}" repeats "${canon}" and was dropped`)
      delete p[k]
    }
    // Whitespace-normalised, at least 3 characters; its length is bounded
    // only by LIMITS.stringChars like any string — a design may need whole
    // paragraphs (F176: a 1,000-character cut sent the model to drive the
    // image server by hand, live run 2026-10-12).
    const prompt = toStr(p.prompt)
    if (prompt !== undefined) {
      const norm = prompt.replace(/\s+/g, ' ').trim()
      if (norm.length < 3) delete p.prompt
      else p.prompt = norm
    }
    if (p.src === null) delete p.src
    if (p.src !== undefined) {
      const src = toStr(p.src)?.trim()
      const shown = (src ?? JSON.stringify(p.src) ?? '').slice(0, 60)
      // Both: the URL beside a description is most likely invented (rule 5), and a painted picture stays with the project.
      if (typeof p.prompt === 'string') { delete p.src; report(ctx, `${at}: an Image takes "prompt" or "src", not both — the prompt was kept`) }
      else if (src !== undefined && (IMAGE_HTTP_URL.test(src) || IMAGE_DATA_URL.test(src))) p.src = src
      else {
        // A file in the project, by its relative path: kept as written (trimmed,
        // a leading "./" removed). Whether it is shown is the loop's annotator's
        // call (a project chat) and whether it exists the file route's. A src
        // that is neither gets the hint for the form it tried: a path (no
        // scheme) gets the path rule, so a file named with a backslash, a
        // non-ASCII letter or a "?v=2" can be renamed; a scheme gets the URL
        // forms (review: the URL hint named no cause and no way out).
        const path = projectImagePath(src)
        if (path !== null) p.src = path
        else { delete p.src; report(ctx, `${at}.src: "${shown}" ${src !== undefined && !URL_SCHEME.test(src) ? IMAGE_PATH_HINT : IMAGE_SRC_HINT}`) }
      }
    }
    if (typeof p.prompt !== 'string' && p.seed !== undefined && p.seed !== null) { delete p.seed; report(ctx, `${at}.seed: only a prompted picture takes a seed — dropped`) }
    // Image box §4: a photo in the project transformed on ComfyUI. "source" is a
    // project path (the validator's own rule), "transform" edit (the instruction in
    // "prompt", F193), vary (the idea in "prompt") or outline (a tracing sheet; "prompt" = optional guides or omissions, never the subject, F197). A transform beside a "src" keeps the source.
    if (p.transform !== undefined || p.source !== undefined) {
      const transform = toStr(p.transform)?.trim().toLowerCase()
      const source = projectImagePath(toStr(p.source))
      // A dropped transform takes its prompt with it: the idea must never be painted from scratch instead (final review I3).
      if (transform !== 'vary' && transform !== 'outline' && transform !== 'edit') {
        report(ctx, `${at}.transform: "${String(p.transform ?? '').slice(0, 40)}" is not "edit", "vary" or "outline" — the picture was dropped`)
        delete p.transform; delete p.source; delete p.prompt
      } else if (source === null) {
        report(ctx, `${at}.source: "${String(p.source ?? '').slice(0, 60)}" is not the path of a photo in the project — the ${transform} was dropped`)
        delete p.transform; delete p.source; delete p.prompt
      } else if ((transform === 'vary' || transform === 'edit') && typeof p.prompt !== 'string') {
        report(ctx, `${at}: ${transform === 'edit' ? 'an edit needs the instruction' : 'a vary needs the idea'} in "prompt" — dropped`)
        delete p.transform; delete p.source
      } else {
        p.transform = transform; p.source = source
        if (p.src !== undefined) { delete p.src; report(ctx, `${at}: a transform works on "source"; "src" was dropped`) }
      }
    }
    // "fix" (F196): what a redo must put right. Only the edit recipe takes a correction, so it rides on an edit or an outline.
    if (p.fix !== undefined) {
      const fix = toStr(p.fix)?.trim()
      if (p.transform !== 'edit' && p.transform !== 'outline') { delete p.fix; report(ctx, `${at}: "fix" goes with a "transform" "edit" or "outline" — dropped`) }
      else if (!fix) { delete p.fix; report(ctx, `${at}.fix: empty — dropped`) }
      else p.fix = fix
    }
  }
  if (type === 'Model3D') {
    // A model MakeModel built (engine/print3d): "src" is the project path of
    // its .stl, the one format the page's viewer reads; "download" a model
    // file of the project the owner may save (its print-ready .3mf). Each is
    // the file rule (`projectModelPath`) or dropped with the rule; whether the
    // model is shown is the loop's annotator's call (a project chat) and
    // whether the file exists the file route's.
    for (const k of Object.keys(p)) {
      const canon = k.toLowerCase()
      if ((canon !== 'src' && canon !== 'download') || k === canon) continue
      if (p[canon] === undefined || p[canon] === null) p[canon] = p[k]
      delete p[k]
    }
    if (p.src !== undefined && p.src !== null) {
      const path = projectModelPath(p.src)
      const shown = (toStr(p.src) ?? JSON.stringify(p.src) ?? '').slice(0, 60)
      if (path !== null && path.toLowerCase().endsWith('.stl')) p.src = path
      else { delete p.src; report(ctx, `${at}.src: "${shown}" ${MODEL_SRC_HINT}`) }
    } else delete p.src
    if (p.download !== undefined && p.download !== null) {
      const path = projectModelPath(p.download)
      if (path !== null) p.download = path
      else { report(ctx, `${at}.download: "${(toStr(p.download) ?? '').slice(0, 60)}" ${MODEL_PATH_HINT} — dropped`); delete p.download }
    } else delete p.download
  }
  return p
}

/**
 * The path of an image file the model wrote into the project, relative to
 * the project folder, or null: '/'-separated segments of ASCII letters,
 * digits, _ - . ( ) and single inner spaces, none starting with a dot (so
 * never ".", ".." or a hidden folder such as .git or .cynco), ending in png,
 * jpg, jpeg, gif, webp or svg; at most PROJECT_IMAGE_PATH_MAX characters;
 * no scheme, no leading "/" or drive letter, no backslash, no "..", nothing
 * a URL would need encoding for. Trimmed, with a leading "./" removed. The
 * page keeps a verbatim copy of the pattern (GENUI_IMAGE_PATH_RE) and the
 * file route checks the decoded path against this same rule before any join.
 */
export function projectImagePath(src: unknown): string | null {
  if (typeof src !== 'string') return null
  let s = src.trim()
  if (s.startsWith('./')) s = s.slice(2)
  if (s.length === 0 || s.length > PROJECT_IMAGE_PATH_MAX || s.includes('..') || !PROJECT_IMAGE_PATH_RE.test(s)) return null
  return s
}

export const PROJECT_IMAGE_PATH_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.()-]*(?: [A-Za-z0-9_.()-]+)*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.()-]*(?: [A-Za-z0-9_.()-]+)*)*\.(?:png|jpe?g|gif|webp|svg)$/i
export const PROJECT_IMAGE_PATH_MAX = 200
const IMAGE_SRC_HINT = 'is not an http(s) image URL or the path of a png/jpg/gif/webp/svg file in the project — dropped; describe the picture in "prompt" and the engine generates it'
/** For a src with no scheme: the rule above, so the model can rename its file to fit. */
const IMAGE_PATH_HINT = `is not a path the engine can show — a file path is "/"-separated ASCII letters, digits, _ - . ( ) and single spaces, no segment starting with a dot, no leading "/" or drive letter, no "..", at most ${PROJECT_IMAGE_PATH_MAX} characters, ending in png/jpg/gif/webp/svg — dropped; rename the file to fit, or describe the picture in "prompt" and the engine generates it`
/** Two or more letters before the colon: a URL scheme, where one letter ("C:") is a drive letter, a path form. */
const URL_SCHEME = /^[a-z][a-z0-9+.-]+:/i

/** The page's own URL rules (`safeUrl` in the dashboard's page/scripts/markdown.js, and its data: check): anything else would draw as a broken box. */
const IMAGE_HTTP_URL = /^https?:\/\/[^\s<>"']+$/i
const IMAGE_DATA_URL = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+\/=]+$/

/**
 * The path of a model file in the project (an .stl or a .3mf MakeModel
 * wrote, engine/print3d), by the same character rule as an image path: the
 * page keeps a verbatim copy (GENUI_MODEL_PATH_RE) and the file route checks
 * the decoded path against it before any join.
 */
export function projectModelPath(src: unknown): string | null {
  if (typeof src !== 'string') return null
  let s = src.trim()
  if (s.startsWith('./')) s = s.slice(2)
  if (s.length === 0 || s.length > PROJECT_IMAGE_PATH_MAX || s.includes('..') || !PROJECT_MODEL_PATH_RE.test(s)) return null
  return s
}

export const PROJECT_MODEL_PATH_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.()-]*(?: [A-Za-z0-9_.()-]+)*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.()-]*(?: [A-Za-z0-9_.()-]+)*)*\.(?:stl|3mf)$/i
const MODEL_PATH_HINT = `is not a model file in the project — a path is "/"-separated ASCII letters, digits, _ - . ( ) and single spaces, no segment starting with a dot, no leading "/" or drive letter, no "..", at most ${PROJECT_IMAGE_PATH_MAX} characters, ending in .stl or .3mf`
const MODEL_SRC_HINT = 'is not the .stl of a model in the project (MakeModel writes models/<name>/<name>.stl; build the model first) — dropped'

/** Props the renderer cannot do without; an element missing one is dropped rather than drawn empty. */
const MUST_HAVE: Record<string, string[]> = {
  Table: ['columns'],
  BarChart: ['labels', 'series'],
  LineChart: ['labels', 'series'],
  PieChart: ['labels', 'values'],
  Sparkline: ['values'],
  Link: ['href'],
  Model3D: ['src'],
  Gallery: ['batch'],
}
/** At least one of these props, or the element is dropped; `needs` says what to give. */
const EITHER: Record<string, { props: string[]; needs: string }> = {
  Image: { props: ['prompt', 'src', 'source'], needs: '"prompt" (a description of the picture), a real http(s) "src" or the path of an image file in the project, or a "source" photo with a "transform"' },
}

// ─── nested → flat ───────────────────────────────────────────────

/** A model that nested children as objects instead of ids: flatten with generated ids. */
function flattenInto(elements: Record<string, unknown>, node: Record<string, unknown>, id: string, ctx: Ctx): string {
  const copy: Record<string, unknown> = { ...node }
  if (Array.isArray(copy.children)) {
    copy.children = (copy.children as unknown[]).map((child, i) => {
      if (isObj(child)) {
        const childId = typeof child.id === 'string' && LIMITS.idPattern.test(child.id) && !RESERVED_KEYS.has(child.id) && !Object.hasOwn(elements, child.id) ? child.id : `${id}-${i + 1}`
        return flattenInto(elements, child, childId, ctx)
      }
      return child
    })
  }
  elements[id] = copy
  return id
}

// ─── the validator ───────────────────────────────────────────────

export function validateSpec(raw: unknown, opts: ValidateOptions = {}): ValidationResult {
  const ctx: Ctx = { partial: !!opts.partial, errors: [] }
  const fail = (msg: string): ValidationResult => { report(ctx, msg); return { spec: null, errors: ctx.errors, count: 0 } }

  if (!isObj(raw)) return fail('spec must be an object with "root" and "elements"')
  let elementsRaw: Record<string, unknown> | undefined = isObj(raw.elements) ? (raw.elements as Record<string, unknown>) : undefined
  let rootId: string | undefined = typeof raw.root === 'string' ? raw.root : undefined

  // A nested tree: { root: { type, children: [ {…} ] } } or a bare element.
  if (elementsRaw === undefined) {
    const tree = isObj(raw.root) ? (raw.root as Record<string, unknown>) : typeof raw.type === 'string' ? raw : undefined
    if (tree) {
      elementsRaw = Object.create(null) as Record<string, unknown>
      rootId = flattenInto(elementsRaw, tree, typeof tree.id === 'string' && LIMITS.idPattern.test(tree.id) ? tree.id : 'root', ctx)
    }
  }
  if (!elementsRaw) return fail('spec.elements must be an object keyed by element id')
  // Children given as inline objects inside a flat map: flatten those too.
  for (const [id, el] of Object.entries(elementsRaw)) {
    if (isObj(el) && Array.isArray(el.children) && (el.children as unknown[]).some(isObj)) flattenInto(elementsRaw, el, id, ctx)
  }
  if (rootId === undefined) {
    // No root named: the first element nobody references.
    const referenced = new Set<string>()
    for (const el of Object.values(elementsRaw)) if (isObj(el) && Array.isArray(el.children)) for (const c of el.children as unknown[]) if (typeof c === 'string') referenced.add(c)
    rootId = Object.keys(elementsRaw).find(id => !referenced.has(id)) ?? Object.keys(elementsRaw)[0]
    if (rootId !== undefined) report(ctx, `spec.root was missing; "${rootId}" was used`)
  }
  if (rootId === undefined) return fail('spec has no elements')

  // Normalise every element first.
  // Null-prototype maps and own-property checks throughout: an element id of
  // "__proto__" must be an id like any other, never Object.prototype.
  const normalised: Record<string, UiElement> = Object.create(null)
  let kept = 0
  for (const [rawId, el] of Object.entries(elementsRaw)) {
    if (kept >= LIMITS.elements) { report(ctx, `only the first ${LIMITS.elements} elements were kept`); break }
    const id = String(rawId).trim()
    if (!LIMITS.idPattern.test(id) || RESERVED_KEYS.has(id)) { report(ctx, `element id "${rawId}" must match ${LIMITS.idPattern} and not be a reserved name — the element was dropped`); continue }
    if (!isObj(el)) { report(ctx, `${id}: not an object — the element was dropped`); continue }
    const at = id
    const type = resolveComponentName(el.type)
    let def: ComponentDef | undefined = type ? GENUI_CATALOG[type] : undefined
    let typeName = type
    if (!typeName || !def) {
      if (ctx.partial) continue
      report(ctx, `${id}: unknown component "${String(el.type)}" — the element was dropped and an error box shows in its place; use a name from the catalog`)
      typeName = 'Callout'; def = GENUI_CATALOG.Callout
      normalised[id] = { type: 'Callout', props: { type: 'error', title: UNKNOWN_COMPONENT_TITLE, message: `"${String(el.type)}" is not in the catalog` } }
      kept++
      continue
    }
    // Relocate: element-level keys that are props move down; props that are element fields move up.
    let props: Record<string, unknown> = isObj(el.props) ? { ...(el.props as Record<string, unknown>) } : {}
    const element: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(el)) {
      if (k === 'type' || k === 'props') continue
      if (ELEMENT_KEYS.has(k)) { element[k] = v; continue }
      if (IGNORED_ELEMENT_KEYS.has(k)) continue
      if (Object.hasOwn(def.props, k) || Object.keys(def.props).some(p => p.toLowerCase() === k.toLowerCase())) { if (props[k] === undefined) props[k] = v; continue }
      if (k === 'content' || k === 'text' || k === 'label' || k === 'title' || k === 'items' || k === 'rows' || k === 'columns' || k === 'action') { if (props[k] === undefined) props[k] = v; continue }
      report(ctx, `${at}: unknown field "${k}" was dropped`)
    }
    for (const k of ['visible', 'tab', 'children'] as const) {
      if (props[k] !== undefined) { if (element[k] === undefined) element[k] = props[k]; delete props[k] }
    }
    delete props.id; delete props.key
    props = shapeProps(typeName, props, ctx, at)
    const coerced = coerceProps(props, def.props, ctx, at)
    // Table rows need the columns to coerce objects.
    if (typeName === 'Table') {
      const columns = Array.isArray(coerced.columns) ? (coerced.columns as string[]) : []
      let rows = toRows(props.rows, columns, ctx, `${at}.rows`)
      // Every row has exactly one cell per column: short rows are padded,
      // long ones cut and said so (a 2,000-cell row is not a table).
      if (rows && columns.length) {
        let cut = 0
        rows = rows.map(r => {
          if (r.length > columns.length) { cut++; return r.slice(0, columns.length) }
          return r.length < columns.length ? [...r, ...Array(columns.length - r.length).fill('')] : r
        })
        if (cut) report(ctx, `${at}.rows: ${cut} row(s) had more cells than the ${columns.length} columns; the extra cells were dropped`)
      }
      if (rows) coerced.rows = rows; else delete coerced.rows
      if (!rows && props.rows !== undefined) report(ctx, `${at}.rows: expected an array of rows`)
    }
    // Required props.
    const missing = Object.entries(def.props).filter(([k, d]) => d.required && coerced[k] === undefined).map(([k]) => k)
    const fatal = (MUST_HAVE[typeName] ?? []).some(k => coerced[k] === undefined)
    if (fatal) { report(ctx, `${at} (${typeName}): missing ${missing.join(', ') || 'required props'} — the element was dropped`); continue }
    const either = EITHER[typeName]
    if (either && either.props.every(k => coerced[k] === undefined)) { report(ctx, `${at} (${typeName}): needs ${either.needs} — the element was dropped`); continue }
    if (missing.length) report(ctx, `${at} (${typeName}): missing ${missing.join(', ')}`)

    if (typeof coerced.name === 'string' && RESERVED_KEYS.has(coerced.name)) coerced.name = `field-${coerced.name.replace(/_/g, '')}`
    const out: UiElement = { type: typeName, props: coerced }
    if (def.children === 'any') {
      const rawChildren = element.children
      if (Array.isArray(rawChildren)) {
        const ids: string[] = []
        for (const c of rawChildren) { const s = toStr(c); if (s !== undefined) ids.push(s.trim()) }
        out.children = ids
      } else if (rawChildren !== undefined) report(ctx, `${at}.children: expected an array of element ids`)
      else out.children = []
    } else if (Array.isArray(element.children) && (element.children as unknown[]).length) {
      report(ctx, `${at} (${typeName}) takes no children; ${(element.children as unknown[]).length} were ignored`)
    }
    if (element.visible !== undefined) {
      const v = element.visible
      if (isObj(v) && typeof v.name === 'string') out.visible = { name: v.name, ...(v.eq !== undefined ? { eq: v.eq } : {}), ...(v.neq !== undefined ? { neq: v.neq } : {}) }
      else if (typeof v === 'string') out.visible = { name: v, neq: '' }
      else if (v !== true) report(ctx, `${at}.visible: expected { name, eq | neq }`)
    }
    if (element.tab !== undefined) { const t = toStr(element.tab); if (t !== undefined) out.tab = t }
    normalised[id] = out
    kept++
  }

  if (!Object.hasOwn(normalised, rootId)) {
    if (ctx.partial) return { spec: null, errors: [], count: 0 }
    const first = Object.keys(normalised)[0]
    if (!first) return fail(`root "${rootId}" is not a drawable element and nothing else is either`)
    report(ctx, `root "${rootId}" is not a drawable element; "${first}" was used`)
    rootId = first
  }

  // Reachability from root, depth cap, cycles, dangling children, parent map.
  const reachable: Record<string, UiElement> = Object.create(null)
  const parentOf = new Map<string, string>()
  const queue: Array<{ id: string; depth: number }> = [{ id: rootId, depth: 0 }]
  const seen = new Set<string>([rootId])
  while (queue.length) {
    const { id, depth } = queue.shift()!
    const el = normalised[id]
    reachable[id] = el
    if (!el.children) continue
    if (depth >= LIMITS.depth) { report(ctx, `${id}: nesting deeper than ${LIMITS.depth} was cut`); el.children = []; continue }
    const kids: string[] = []
    for (const c of el.children) {
      if (!Object.hasOwn(normalised, c)) { report(ctx, `${id}.children: "${c}" is not an element id — nothing was drawn for it (the element was dropped)`); continue }
      // Anything already placed — the root included — is never placed again,
      // so parentOf stays a tree and the ancestor walks below terminate.
      if (seen.has(c)) { report(ctx, `${id}.children: "${c}" is already placed (a cycle or a second parent) and was skipped`); continue }
      seen.add(c); parentOf.set(c, id); kids.push(c)
      queue.push({ id: c, depth: depth + 1 })
    }
    el.children = kids
  }
  for (const id of Object.keys(normalised)) if (!reachable[id]) report(ctx, `${id}: not reachable from root "${rootId}" and was dropped`)

  // Action names travel back over the socket, which accepts only short ids
  // (commandSchema.ts): "Plan trip" would be refused at the click.
  for (const el of Object.values(reachable)) {
    const p = el.props
    if (!p) continue
    if ((el.type === 'Button' || el.type === 'Form') && typeof p.action === 'string' && p.action.trim() && !ACTION_ID.test(p.action)) p.action = actionFromLabel(p.action)
    if (el.type === 'List' && Array.isArray(p.items)) {
      for (const it of p.items as Record<string, unknown>[]) if (typeof it.action === 'string' && it.action.trim() && !ACTION_ID.test(it.action)) it.action = actionFromLabel(it.action)
    }
  }

  // Buttons: an action, or a Form ancestor that supplies one; otherwise the
  // label is the action (OpenUI: a Button with no action sends its label).
  for (const [id, el] of Object.entries(reachable)) {
    if (el.type !== 'Button') continue
    if (typeof el.props?.action === 'string' && el.props.action.trim()) continue
    let p = parentOf.get(id); let inForm = false
    for (let steps = 0; p && steps <= LIMITS.depth; steps++) { if (reachable[p]?.type === 'Form') { inForm = true; break } p = parentOf.get(p) }
    if (!inForm) el.props = { ...(el.props ?? {}), action: actionFromLabel(el.props?.label) }
  }
  // Tabs: a child with no tab goes to the first tab; say so once per container.
  for (const [id, el] of Object.entries(reachable)) {
    if (el.type !== 'Tabs' || !el.children) continue
    const tabs = Array.isArray(el.props?.tabs) ? (el.props!.tabs as Array<{ value: string }>) : []
    const first = tabs[0]?.value
    for (const c of el.children) {
      const child = reachable[c]
      if (child && child.tab === undefined && first !== undefined) { child.tab = first; report(ctx, `${c}: no "tab" set; shown under "${first}"`) }
    }
  }

  const count = Object.keys(reachable).length
  return { spec: { root: rootId, elements: reachable }, errors: ctx.errors, count }
}

const ACTION_ID = /^[A-Za-z0-9_-]{1,128}$/

/** An action name the socket accepts (/^[A-Za-z0-9_-]{1,128}$/) made from a button label. */
export function actionFromLabel(label: unknown): string {
  const slug = String(label ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  return slug || 'click'
}

/** True when `name` is a container (takes children). Exported for the prompt and tests. */
export function isContainer(name: string): boolean {
  return CONTAINER_NAMES.has(name)
}

/** The title of the error note an unknown component is replaced by. */
const UNKNOWN_COMPONENT_TITLE = 'Unknown component'
const SPACING = new Set(['Separator', 'Spacer'])

/**
 * Whether a validated spec draws anything for the user to read or use:
 * an element other than spacing, an unknown-component note, or a container
 * with no title or description of its own. A Grid of two "Unknown component"
 * notes is a valid spec and draws nothing — it must not count as the answer
 * a request to see options was forced for (F171 final review).
 */
export function drawsContent(spec: UiSpec | null): boolean {
  if (!spec) return false
  for (const el of Object.values(spec.elements)) {
    const p = (el.props ?? {}) as Record<string, unknown>
    if (SPACING.has(el.type)) continue
    if (el.type === 'Callout' && p.type === 'error' && p.title === UNKNOWN_COMPONENT_TITLE) continue
    if (isContainer(el.type) && !(typeof p.title === 'string' && p.title.trim()) && !(typeof p.description === 'string' && p.description.trim())) continue
    return true
  }
  return false
}
