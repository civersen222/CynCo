/**
 * Fixtures for engine/print3d's tests: boxes with outward faces
 * (counter-clockwise seen from outside) as binary or ASCII STL, and the P2S
 * presets as Bambu Studio ships them, cut to the keys that matter.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The 12 triangles of a box, nine numbers each. */
export function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number[] {
  const quads: number[][][] = [
    [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], // bottom, -Z
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], // top, +Z
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], // front, -Y
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], // back, +Y
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], // left, -X
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], // right, +X
  ]
  const out: number[] = []
  for (const [a, b, c, d] of quads) out.push(...a, ...b, ...c, ...a, ...c, ...d)
  return out
}

/** The same triangles wound the other way: faces pointing inward. */
export function inward(tris: number[]): number[] {
  const out: number[] = []
  for (let i = 0; i < tris.length; i += 9) out.push(...tris.slice(i, i + 3), ...tris.slice(i + 6, i + 9), ...tris.slice(i + 3, i + 6))
  return out
}

export function binaryStl(tris: number[]): Uint8Array {
  const count = tris.length / 9
  const buf = new ArrayBuffer(84 + count * 50)
  const view = new DataView(buf)
  view.setUint32(80, count, true)
  for (let i = 0; i < count; i++) for (let k = 0; k < 9; k++) view.setFloat32(84 + i * 50 + 12 + k * 4, tris[i * 9 + k], true)
  return new Uint8Array(buf)
}

export function asciiStl(tris: number[]): Uint8Array {
  let s = 'solid test\n'
  for (let i = 0; i < tris.length; i += 9) {
    s += 'facet normal 0 0 0\nouter loop\n'
    for (let c = 0; c < 3; c++) s += `vertex ${tris[i + c * 3]} ${tris[i + c * 3 + 1]} ${tris[i + c * 3 + 2]}\n`
    s += 'endloop\nendfacet\n'
  }
  return new TextEncoder().encode(s + 'endsolid test\n')
}

/** The P2S presets as Bambu Studio ships them, cut to the keys that matter here. */
export function fakeProfiles(dir: string): string {
  const put = (kind: string, file: string, preset: Record<string, unknown>) => {
    mkdirSync(join(dir, kind), { recursive: true })
    writeFileSync(join(dir, kind, file), JSON.stringify(preset))
  }
  put('machine', 'fdm_machine_common.json', { name: 'fdm_machine_common', type: 'machine', from: 'system', instantiation: 'false', setting_id: 'COMMON', printable_area: ['0x0', '200x0', '200x200', '0x200'], printable_height: '200', machine_start_gcode: 'GENERIC START' })
  put('machine', 'Bambu Lab P2S 0.4 nozzle.json', { name: 'Bambu Lab P2S 0.4 nozzle', type: 'machine', inherits: 'fdm_machine_common', include: ['Bambu Lab P2S 0.4 nozzle template machine_start_gcode'], from: 'system', instantiation: 'true', printer_model: 'Bambu Lab P2S', printable_area: ['0x0', '256x0', '256x256', '0x256'], printable_height: '256' })
  put('machine', 'Bambu Lab P2S 0.4 nozzle template machine_start_gcode.json', { name: 'Bambu Lab P2S 0.4 nozzle template machine_start_gcode', instantiation: 'false', setting_id: 'TEMPLATE', machine_start_gcode: 'P2S START' })
  put('machine', 'Bambu Lab P2S.json', { name: 'Bambu Lab P2S', type: 'machine_model', default_bed_type: 'Textured PEI Plate' })
  put('process', 'fdm_process_common.json', { name: 'fdm_process_common', type: 'process', instantiation: 'false', wall_loops: '2', sparse_infill_density: '15%', enable_support: '0' })
  for (const [n, lh] of [['0.24mm Standard @BBL P2S', '0.24'], ['0.20mm Standard @BBL P2S', '0.2'], ['0.16mm Standard @BBL P2S', '0.16']]) {
    put('process', `${n}.json`, { name: n, type: 'process', inherits: 'fdm_process_common', instantiation: 'true', layer_height: lh, compatible_printers: ['Bambu Lab P2S 0.4 nozzle'] })
  }
  put('filament', 'fdm_filament_template.json', { name: 'fdm_filament_template', instantiation: 'false', filament_id: 'TEMPLATE-ID', nozzle_temperature: ['220'] })
  put('filament', 'Generic ASA @base.json', { name: 'Generic ASA @base', type: 'filament', instantiation: 'false', filament_id: 'GFB98', filament_type: ['ASA'] })
  put('filament', 'Generic ASA @BBL P2S.json', { name: 'Generic ASA @BBL P2S', type: 'filament', inherits: 'Generic ASA @base', include: ['fdm_filament_template'], instantiation: 'true', compatible_printers: ['Bambu Lab P2S 0.4 nozzle'] })
  put('filament', 'Generic PLA @BBL P2S.json', { name: 'Generic PLA @BBL P2S', type: 'filament', instantiation: 'true', filament_type: ['PLA'], compatible_printers: ['Bambu Lab P2S 0.4 nozzle'] })
  put('filament', 'Generic PETG @BBL X1C.json', { name: 'Generic PETG @BBL P2S', type: 'filament', instantiation: 'true', filament_type: ['PETG'], compatible_printers: ['Bambu Lab X1 Carbon 0.4 nozzle'] })
  return dir
}

/**
 * What a stand-in OpenSCAD writes for the first extra run of the parts trace
 * (`-o x.csg` of the design with markers): one cube under each primitive's
 * marker, numbers as OpenSCAD prints them (six significant digits). The real
 * program's tree of a real design is `fixtures/strays.trace.csg`.
 */
export function fakeTree(traceScad: string): string {
  const six = (n: number) => String(Number((n / 255).toPrecision(6)))
  let out = ''
  for (const m of traceScad.matchAll(/color\(\[(\d+)\/255, (\d+)\/255, (\d+)\/255, (\d+)\/255\]\) /g)) {
    if (m[4] !== '1') continue
    out += `color([${six(Number(m[1]))}, ${six(Number(m[2]))}, ${six(Number(m[3]))}, ${six(1)}]) {\n\tcube(size = [1, 1, 1], center = false);\n}\n`
  }
  return out
}

/** The second extra run (`-o x.off` of the tree with a colour per solid): `tris` as an OFF, its faces dealt out among the solids in turn. */
export function fakeOff(tris: number[], partsCsg: string): string {
  const colours: number[][] = []
  for (const m of partsCsg.matchAll(/^color\(\[([0-9.]+), ([0-9.]+), ([0-9.]+), 1\]\) \{$/gm)) colours.push([1, 2, 3].map(i => Math.round(Number(m[i]) * 255 - 0.25)))
  const count = tris.length / 9
  let out = `OFF\n${count * 3} ${count} 0\n`
  for (let v = 0; v < count * 3; v++) out += `${tris[v * 3]} ${tris[v * 3 + 1]} ${tris[v * 3 + 2]}\n`
  for (let t = 0; t < count; t++) out += `3 ${t * 3} ${t * 3 + 1} ${t * 3 + 2}${colours.length ? ' ' + colours[t % colours.length].join(' ') : ''}\n`
  return out
}

/**
 * A GLB (binary glTF 2.0) of triangles, written by the format's rules: the header, the JSON chunk padded with
 * spaces, the binary chunk padded with zeros. `tris` is nine numbers a triangle; the corners are written once
 * each and indexed (`indexType` 5125 uint32, 5123 uint16; null for no index at all), under one node that may
 * carry a `translation`, a `scale`, a `rotation` or a `matrix`. `json` is merged over the description last.
 */
export function glbOf(tris: number[], o: { indexType?: 5125 | 5123 | null; node?: Record<string, unknown>; json?: Record<string, unknown>; weld?: boolean } = {}): Uint8Array {
  const indexType = o.indexType === undefined ? 5125 : o.indexType
  const positions: number[] = []
  const indices: number[] = []
  const seen = new Map<string, number>()
  for (let c = 0; c < tris.length / 3; c++) {
    const p = [tris[c * 3], tris[c * 3 + 1], tris[c * 3 + 2]]
    const key = p.join(',')
    let id = o.weld === false || indexType === null ? undefined : seen.get(key)
    if (id === undefined) { id = positions.length / 3; positions.push(...p); seen.set(key, id) }
    indices.push(id)
  }
  const posBytes = new Uint8Array(new Float32Array(positions).buffer)
  const idxBytes = indexType === null ? new Uint8Array(0) : new Uint8Array(indexType === 5125 ? new Uint32Array(indices).buffer : new Uint16Array(indices).buffer)
  const pad = (n: number) => (4 - (n % 4)) % 4
  const bin = new Uint8Array(posBytes.length + pad(posBytes.length) + idxBytes.length + pad(idxBytes.length))
  bin.set(posBytes, 0)
  bin.set(idxBytes, posBytes.length + pad(posBytes.length))
  const json = {
    asset: { version: '2.0', generator: 'cynco test' },
    scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, ...(o.node ?? {}) }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, ...(indexType === null ? {} : { indices: 1 }), mode: 4 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.length },
      ...(indexType === null ? [] : [{ buffer: 0, byteOffset: posBytes.length + pad(posBytes.length), byteLength: idxBytes.length }]),
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3' },
      ...(indexType === null ? [] : [{ bufferView: 1, componentType: indexType, count: indices.length, type: 'SCALAR' }]),
    ],
    ...(o.json ?? {}),
  }
  let text = new TextEncoder().encode(JSON.stringify(json))
  if (pad(text.length)) { const padded = new Uint8Array(text.length + pad(text.length)).fill(0x20); padded.set(text); text = padded }
  const out = new Uint8Array(12 + 8 + text.length + 8 + bin.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, out.length, true)
  view.setUint32(12, text.length, true); view.setUint32(16, 0x4e4f534a, true)
  out.set(text, 20)
  view.setUint32(20 + text.length, bin.length, true); view.setUint32(24 + text.length, 0x004e4942, true)
  out.set(bin, 28 + text.length)
  return out
}
