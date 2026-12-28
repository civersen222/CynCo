/**
 * engine/print3d/check.ts — the operator's live check of MakeModel with the
 * real programs on this PC:
 *
 *   bun engine/print3d/check.ts [design.scad] [--slice] [--material ASA] [--quality fine] [--remove LINE]
 *   bun engine/print3d/check.ts --image picture.png --height 80 [--seed N] [--detail draft] [--slice]
 *   bun engine/print3d/check.ts design.scad --edit PART (--move X,Y,Z | --rotate AXIS,DEGREES) [--substitute "FROM=>TO"]
 *
 * Says which OpenSCAD and Bambu Studio it found, makes a throwaway project in
 * the temp folder, copies the design in as models/<name>.scad (a 20 mm
 * calibration cube with a 3.2 mm hole when none is given), builds it the way
 * a project chat's MakeModel call does, prints the tool's answer and leaves
 * the folder for a look (its path is the last line). With --remove LINE it
 * then does what the 3D view's Remove button does to the first statement on
 * that line of the design (the same function the dashboard's route calls:
 * one `*`, the notes file, the model built again) and prints what the chat's
 * next turn would be told, the notes, and the model's size before and after.
 * With --image it makes a model from a picture instead: the picture is
 * copied into the throwaway project and the shape is made on the image box
 * this shell's LOCALCODE_COMFYUI_URL names, by the same code a chat's
 * MakeModel runs (it uses that box's GPU for a minute or two; a box without
 * the shape model answers with the one step its owner has to take).
 * With --edit (2026-12-10) it then does what the 3D view's Apply does with a
 * move of that part, or a turn about its hinge (--rotate 1,3: three degrees
 * about the hinge's Y) (the same route function: the checks, the record, the
 * undo commit, the turn text), with a stand-in for the chat that only prints
 * the turn, rewrites the design by the substitution as CynCo would, builds it
 * again in that turn and prints the check's verdict; with no substitution the
 * design is built unchanged and the verdict is the miss.
 * Nothing here touches a real project or the printer.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createProject } from '../projects/layout.js'
import { comfyUrl } from '../imagegen/config.js'
import { ImageService } from '../imagegen/service.js'
import { MESH_DETAILS, type MeshDetail } from '../imagegen/mesh.js'
import { defaultDeps, makeModel, notesPath } from './build.js'
import { setShapeMaker } from './fromPicture.js'
import { switchPartApi } from './partsApi.js'
import { applyEditsApi } from './editsApi.js'
import { findOpenScad } from './openscad.js'
import { findBambuStudio, QUALITIES, type Quality } from './slicer.js'

const SAMPLE = `// A 20 mm calibration cube with an M3 clearance hole through it.
size = 20;     // mm
hole_d = 3.2;  // M3 clearance
difference() {
  cube(size);
  translate([size / 2, size / 2, -1]) cylinder(d = hole_d, h = size + 2, $fn = 48);
}
`

const args = process.argv.slice(2)
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined }
const slice = args.includes('--slice'); if (slice) args.splice(args.indexOf('--slice'), 1)
const material = flag('--material')
const quality = flag('--quality')
const remove = flag('--remove')
if (remove !== undefined && !/^[1-9][0-9]*$/.test(remove)) { console.log('--remove takes the number of a line of the design'); process.exit(2) }
const edit = flag('--edit')
const moveBy = flag('--move')
const rotateBy = flag('--rotate')
const substitute = flag('--substitute')
const numbers = (t: string | undefined, n: number) => !!t && t.split(',').length === n && t.split(',').every(x => Number.isFinite(Number(x)))
if (edit !== undefined && (!/^[1-9][0-9]*$/.test(edit) || !(numbers(moveBy, 3) || numbers(rotateBy, 2)))) { console.log('--edit takes a part number and --move X,Y,Z in mm or --rotate AXIS,DEGREES'); process.exit(2) }
if (substitute !== undefined && !substitute.includes('=>')) { console.log('--substitute takes "FROM=>TO"'); process.exit(2) }
if (quality !== undefined && !(QUALITIES as readonly string[]).includes(quality)) { console.log(`--quality must be one of ${QUALITIES.join(', ')}`); process.exit(2) }
const image = flag('--image')
const height = flag('--height')
const seed = flag('--seed')
const detail = flag('--detail')
if (image !== undefined && (height === undefined || !Number.isFinite(Number(height)))) { console.log('--image needs --height MM'); process.exit(2) }
if (detail !== undefined && !(MESH_DETAILS as readonly string[]).includes(detail)) { console.log(`--detail must be one of ${MESH_DETAILS.join(', ')}`); process.exit(2) }
const design = args[0]

console.log(`OpenSCAD:      ${findOpenScad() ?? 'not found'}`)
const bambu = findBambuStudio()
console.log(`Bambu Studio:  ${bambu ? bambu.program : 'not found'}`)

const home = mkdtempSync(join(tmpdir(), 'cynco-print3d-check-'))
const { slug } = createProject(home, { name: 'Print check' })
const dir = join(home, slug)
mkdirSync(join(dir, 'models'), { recursive: true })
const name = design ? basename(design) : 'calibration-cube.scad'
let images: ImageService | null = null
if (image !== undefined) {
  mkdirSync(join(dir, 'knowledge'), { recursive: true })
  copyFileSync(image, join(dir, 'knowledge', basename(image)))
  images = new ImageService({ emit: () => {}, log: line => console.log(line) })
  setShapeMaker(ask => images!.makeMesh(ask))
  console.log(`Image box:     ${comfyUrl() || '(no image box is configured)'}`)
} else if (design) copyFileSync(design, join(dir, 'models', name)); else writeFileSync(join(dir, 'models', name), SAMPLE)

const started = Date.now()
const sliceAsk = { slice, ...(material ? { material } : {}), ...(quality ? { quality: quality as Quality } : {}) }
const r = image !== undefined
  ? await makeModel(dir, { file: '', image: `knowledge/${basename(image)}`, height: Number(height), ...(seed !== undefined ? { seed: Number(seed) } : {}), ...(detail ? { detail: detail as MeshDetail } : {}), ...sliceAsk }, defaultDeps)
  : await makeModel(dir, { file: `models/${name}`, ...sliceAsk }, defaultDeps)
if (images) await images.shutdown()
console.log(`\n${r.text}\n`)
console.log(`${r.ok ? 'OK' : 'NOT OK'} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
let removedOk = true
if (remove !== undefined && r.report) {
  const told: string[] = []
  const again = Date.now()
  const answer = await switchPartApi({ home, noteChange: (_slug, line) => { told.push(line) } }, slug, { model: r.report.files.stl, line: Number(remove), ord: 0, on: false })
  const body = answer.body as { ok?: boolean; error?: string; text?: string; statement?: string }
  removedOk = answer.status === 200 && body.ok === true
  console.log(`\nRemove line ${remove}: ${removedOk ? `switched off: ${body.statement}` : `REFUSED (${answer.status}): ${body.error}`} — ${((Date.now() - again) / 1000).toFixed(1)} s`)
  if (removedOk) {
    const size = (text: string) => /^Size .*$/m.exec(text)?.[0] ?? '(no size line)'
    console.log(`  before: ${size(r.text)}`)
    console.log(`  after:  ${size(body.text ?? '')}`)
    console.log(`  the chat's next turn is told: the owner ${told.join(' | ')}`)
    console.log(`  ${notesPath(`models/${name}`)}:\n${readFileSync(join(dir, notesPath(`models/${name}`)), 'utf8').trim().split('\n').map(l => `    ${l}`).join('\n')}`)
  }
}
let editOk = true
if (edit !== undefined && r.report) {
  const stamp = { boot: 'c0ffee00', serial: 1 }
  const source = `models/${name}`
  const design = readFileSync(join(dir, source))
  const sha = (await import('node:crypto')).createHash('sha256').update(design).digest('hex')
  let turn = ''
  const answer = await applyEditsApi({ home, heldChat: () => 'check.jsonl', startEdits: (_s, _c, text) => { turn = text; return stamp } }, slug,
    { model: r.report.files.stl, chat: 'check.jsonl', sha256: sha, edits: [moveBy ? { kind: 'move', target: Number(edit), by: moveBy.split(',').map(Number) } : { kind: 'rotate', target: Number(edit), axis: Number(rotateBy!.split(',')[0]), degrees: Number(rotateBy!.split(',')[1]) }] })
  const body = answer.body as { ok?: boolean; error?: string; id?: string }
  editOk = answer.status === 200 && body.ok === true
  console.log(`\nApply ${moveBy ? `a move of part ${edit} by ${moveBy}` : `a turn of part ${edit} by ${rotateBy}`}: ${editOk ? `recorded as ${body.id}` : `REFUSED (${answer.status}): ${body.error}`}`)
  if (editOk) {
    console.log(`  the turn CynCo would read:\n${turn.split('\n').map(l => `    ${l}`).join('\n')}`)
    if (substitute) {
      const [from, to] = substitute.split('=>')
      const text = design.toString('utf8')
      if (!text.includes(from)) { console.log(`  the design has no "${from}"`); process.exit(1) }
      writeFileSync(join(dir, source), text.replace(from, () => to))
      console.log(`  the design rewritten: "${from}" → "${to}"`)
    } else console.log('  the design left as it is (the verdict should be a miss)')
    const again = await makeModel(dir, { file: source }, defaultDeps, undefined, { turn: stamp })
    console.log(`  the build in that turn opens with:\n${again.text.split('\n').slice(0, 8).map(l => `    ${l}`).join('\n')}`)
  }
}
console.log(`Project folder: ${dir}`)
process.exit(r.ok && removedOk && editOk ? 0 : 1)
