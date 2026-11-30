/**
 * engine/print3d/glb.ts — the triangles of a GLB file (binary glTF 2.0), for
 * a shape the image box made from a picture (`fromPicture.ts`).
 *
 * Read by the format's own rules, not by what one writer happens to emit:
 * the 12-byte header, the JSON chunk and the binary chunk; every node of the
 * scene with its matrix or its translation, rotation and scale; every
 * triangle primitive's POSITION accessor (through its buffer view, offset and
 * stride) and its index accessor of any width, or none. What this reader does
 * not do is said as a reason, never guessed: a compressed mesh (Draco,
 * meshopt), a sparse accessor, a buffer outside the file, points or lines.
 * Colours, normals and textures are not read: a print has none.
 */

export type GlbRead =
  | { ok: true; positions: Float32Array; indices: Uint32Array; vertices: number; triangles: number }
  | { ok: false; reason: string }

const MAGIC = 0x46546c67 // 'glTF'
const CHUNK_JSON = 0x4e4f534a
const CHUNK_BIN = 0x004e4942
const JSON_MAX_BYTES = 32 * 1024 * 1024
const NODE_DEPTH = 64

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const int = (v: unknown, d: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : d)
const nums = (v: unknown, n: number): number[] | null => (Array.isArray(v) && v.length === n && v.every(x => typeof x === 'number' && Number.isFinite(x)) ? (v as number[]) : null)

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** Column-major 4 x 4, as glTF writes a matrix: a × b. */
function mul(a: number[], b: number[]): number[] {
  const o = new Array<number>(16)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]
  return o
}

/** A node's own transform: its matrix, or translation × rotation (a unit quaternion x, y, z, w) × scale. */
function localMatrix(node: Json): number[] {
  const m = nums(node.matrix, 16)
  if (m) return m
  const t = nums(node.translation, 3) ?? [0, 0, 0]
  const q = nums(node.rotation, 4) ?? [0, 0, 0, 1]
  const s = nums(node.scale, 3) ?? [1, 1, 1]
  const [x, y, z, w] = q
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ]
}

/** The triangles of a GLB, every node's transform applied; at most `maxTriangles` of them. */
export function readGlb(bytes: Uint8Array, maxTriangles: number): GlbRead {
  const no = (reason: string): GlbRead => ({ ok: false, reason })
  if (bytes.length < 20) return no('the file is too short to be a GLB')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== MAGIC) return no('the file is not a GLB (it does not start with glTF)')
  if (view.getUint32(4, true) !== 2) return no(`the GLB is glTF version ${view.getUint32(4, true)}; only version 2 is read`)
  const total = Math.min(view.getUint32(8, true), bytes.length)
  let json: Json | null = null
  let bin: Uint8Array | null = null
  for (let at = 12; at + 8 <= total;) {
    const length = view.getUint32(at, true), type = view.getUint32(at + 4, true)
    const start = at + 8, end = start + length
    if (end > total) return no('the GLB ends inside one of its chunks')
    if (type === CHUNK_JSON && !json) {
      if (length > JSON_MAX_BYTES) return no('the GLB\'s description is larger than 32 MiB')
      try {
        const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes.subarray(start, end))) as unknown
        if (!isObj(parsed)) return no('the GLB\'s description is not an object')
        json = parsed
      } catch (e) {
        return no(`the GLB's description is not JSON (${e instanceof Error ? e.message.slice(0, 80) : String(e)})`)
      }
    } else if (type === CHUNK_BIN && !bin) {
      bin = bytes.subarray(start, end)
    }
    at = end + ((4 - (length % 4)) % 4)
  }
  if (!json) return no('the GLB has no description chunk')
  const required = list(json.extensionsRequired).filter((x): x is string => typeof x === 'string')
  const packed = required.find(x => /draco|meshopt/i.test(x))
  if (packed) return no(`the GLB's mesh is compressed (${packed}), which this reader does not unpack`)

  const accessors = list(json.accessors), views = list(json.bufferViews), meshes = list(json.meshes), nodes = list(json.nodes)
  const data = bin

  /** An accessor's numbers, `width` per element, through its buffer view; or why not. */
  const read = (index: unknown, width: number, kinds: number[]): { ok: true; get: (i: number, k: number) => number; count: number } | { ok: false; reason: string } => {
    const acc = accessors[int(index, -1)]
    if (!isObj(acc)) return { ok: false, reason: 'a mesh names an accessor that is not there' }
    if (acc.sparse !== undefined) return { ok: false, reason: 'the GLB uses a sparse accessor, which this reader does not read' }
    const bv = views[int(acc.bufferView, -1)]
    if (!isObj(bv) || int(bv.buffer, 0) !== 0 || !data) return { ok: false, reason: 'a mesh\'s data is not in the GLB\'s own binary chunk' }
    const type = int(acc.componentType, 0)
    if (!kinds.includes(type)) return { ok: false, reason: `a mesh's data is of a number type this reader does not read here (${type})` }
    const size = type === 5126 || type === 5125 ? 4 : type === 5123 ? 2 : 1
    const count = int(acc.count, 0)
    const stride = int(bv.byteStride, 0) || size * width
    const base = int(bv.byteOffset, 0) + int(acc.byteOffset, 0)
    if (count === 0 || base + (count - 1) * stride + size * width > data.length) return { ok: false, reason: 'a mesh\'s data runs past the end of the GLB' }
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const get = type === 5126 ? (i: number, k: number) => dv.getFloat32(base + i * stride + k * 4, true)
      : type === 5125 ? (i: number, k: number) => dv.getUint32(base + i * stride + k * 4, true)
        : type === 5123 ? (i: number, k: number) => dv.getUint16(base + i * stride + k * 2, true)
          : (i: number, k: number) => dv.getUint8(base + i * stride + k)
    return { ok: true, get, count }
  }

  const positions: number[] = []
  const indices: number[] = []
  let fault: string | null = null
  const addMesh = (meshIndex: unknown, world: number[]): void => {
    const mesh = meshes[int(meshIndex, -1)]
    if (!isObj(mesh)) return
    for (const prim of list(mesh.primitives)) {
      if (fault || !isObj(prim)) continue
      const mode = prim.mode === undefined ? 4 : prim.mode
      if (mode !== 4) { fault = mode === 5 || mode === 6 ? 'the GLB\'s mesh is a triangle strip or fan, which this reader does not read' : null; continue }
      const pos = read(isObj(prim.attributes) ? prim.attributes.POSITION : undefined, 3, [5126])
      if (!pos.ok) { fault = pos.reason; return }
      const offset = positions.length / 3
      for (let i = 0; i < pos.count; i++) {
        const x = pos.get(i, 0), y = pos.get(i, 1), z = pos.get(i, 2)
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) { fault = 'the GLB has a corner that is not a number'; return }
        positions.push(world[0] * x + world[4] * y + world[8] * z + world[12], world[1] * x + world[5] * y + world[9] * z + world[13], world[2] * x + world[6] * y + world[10] * z + world[14])
      }
      if (prim.indices === undefined) {
        if (pos.count % 3 !== 0) { fault = 'the GLB\'s unindexed mesh is not whole triangles'; return }
        for (let i = 0; i < pos.count; i++) indices.push(offset + i)
      } else {
        const idx = read(prim.indices, 1, [5121, 5123, 5125])
        if (!idx.ok) { fault = idx.reason; return }
        if (idx.count % 3 !== 0) { fault = 'the GLB\'s mesh is not whole triangles'; return }
        for (let i = 0; i < idx.count; i++) {
          const v = idx.get(i, 0)
          if (v >= pos.count) { fault = 'the GLB\'s mesh names a corner that is not there'; return }
          indices.push(offset + v)
        }
      }
      if (indices.length / 3 > maxTriangles) { fault = `the shape has more than ${maxTriangles.toLocaleString('en-US')} triangles`; return }
    }
  }
  const walk = (nodeIndex: unknown, parent: number[], depth: number, seen: Set<number>): void => {
    const i = int(nodeIndex, -1)
    const node = nodes[i]
    if (fault || !isObj(node) || depth > NODE_DEPTH || seen.has(i)) return
    seen.add(i)
    const world = mul(parent, localMatrix(node))
    if (node.mesh !== undefined) addMesh(node.mesh, world)
    for (const child of list(node.children)) walk(child, world, depth + 1, seen)
  }
  const scenes = list(json.scenes)
  const scene = scenes[int(json.scene, 0)]
  const roots = isObj(scene) ? list(scene.nodes) : []
  if (roots.length) {
    const seen = new Set<number>()
    for (const r of roots) walk(r, IDENTITY, 0, seen)
  } else {
    // No scene: every mesh as it is written.
    for (let m = 0; m < meshes.length; m++) addMesh(m, IDENTITY)
  }
  if (fault) return no(fault)
  if (indices.length === 0) return no('the GLB holds no triangles')
  return { ok: true, positions: new Float32Array(positions), indices: new Uint32Array(indices), vertices: positions.length / 3, triangles: indices.length / 3 }
}
