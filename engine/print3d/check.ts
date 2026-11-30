/**
 * engine/print3d/check.ts — the operator's live check of MakeModel with the
 * real programs on this PC:
 *
 *   bun engine/print3d/check.ts [design.scad] [--slice] [--material ASA] [--quality fine] [--remove LINE]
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
 * Nothing here touches a real project or the printer.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createProject } from '../projects/layout.js'
import { defaultDeps, makeModel, notesPath } from './build.js'
import { switchPartApi } from './partsApi.js'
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
if (quality !== undefined && !(QUALITIES as readonly string[]).includes(quality)) { console.log(`--quality must be one of ${QUALITIES.join(', ')}`); process.exit(2) }
const design = args[0]

console.log(`OpenSCAD:      ${findOpenScad() ?? 'not found'}`)
const bambu = findBambuStudio()
console.log(`Bambu Studio:  ${bambu ? bambu.program : 'not found'}`)

const home = mkdtempSync(join(tmpdir(), 'cynco-print3d-check-'))
const { slug } = createProject(home, { name: 'Print check' })
const dir = join(home, slug)
mkdirSync(join(dir, 'models'), { recursive: true })
const name = design ? basename(design) : 'calibration-cube.scad'
if (design) copyFileSync(design, join(dir, 'models', name)); else writeFileSync(join(dir, 'models', name), SAMPLE)

const started = Date.now()
const r = await makeModel(dir, { file: `models/${name}`, slice, ...(material ? { material } : {}), ...(quality ? { quality: quality as Quality } : {}) }, defaultDeps)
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
console.log(`Project folder: ${dir}`)
process.exit(r.ok && removedOk ? 0 : 1)
