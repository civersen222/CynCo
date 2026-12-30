/**
 * Chats of the dashboard's preview that show every kind of thing CynCo draws inside an answer: each component of the
 * catalog (`engine/genui/catalog.ts`) at least once, a picture in every state, and an answer of rich markdown. They
 * stand in the project "Kitchen shelves" (`dashboard-preview-data.ts`), so a page address opens one:
 *
 *   #projects/kitchen-shelves/chat/20260109T100000Z-tables-plans-and-charts.jsonl
 *   #projects/kitchen-shelves/chat/20260109T110000Z-a-report-and-a-form.jsonl
 *   #projects/kitchen-shelves/chat/20260109T120000Z-pictures-in-every-state.jsonl
 *   #projects/kitchen-shelves/chat/20260109T130000Z-an-answer-with-everything-in-it.jsonl
 *
 * The 3D view is the chat of "Bird feeder"; a view still being written, and one that was withdrawn, are the scene
 * `drawing`. All of it is invented, and held to the engine's own check by `previewData.test.ts`.
 */
import type { UiElement, UiSpec } from '../engine/bridge/protocol.js'

const LONG_PATH = 'artifacts/' + 'a-folder-name-with-no-space-in-it/'.repeat(4) + 'shelf-cutting-list.csv'

export const PLANNING: UiSpec = {
  root: 'card',
  elements: {
    card: { type: 'Card', props: { title: 'Three oak shelves over the worktop', description: 'What they hold, what they cost and when they are up' }, children: ['tabs', 'more'] },
    tabs: { type: 'Tabs', props: { tabs: [{ label: 'Plan', value: 'plan' }, { label: 'Costs', value: 'costs' }, { label: 'Load over the year', value: 'load' }], value: 'plan' }, children: ['steps', 'timeline', 'metrics', 'table', 'pie', 'line', 'spark'] },
    steps: { type: 'Steps', tab: 'plan', props: { items: [
      { title: 'Find the studs', status: 'done' }, { title: 'Cut the boards', status: 'active', details: 'three of 1.8 m, planed on both sides' }, { title: 'Oil them', status: 'todo' },
      { title: 'Glue the first bracket', status: 'failed', details: 'the wall was damp' }, { title: 'Paint the wall', status: 'skipped' },
    ] } },
    timeline: { type: 'Timeline', tab: 'plan', props: { items: [{ title: 'Order the oak', time: 'Monday' }, { title: 'First coat of oil', time: 'Friday', details: 'dry overnight before the second' }] } },
    metrics: { type: 'Stack', tab: 'costs', props: { direction: 'row', gap: 'md' }, children: ['total', 'weight'] },
    total: { type: 'Metric', props: { label: 'Total cost', value: '184', unit: 'EUR', change: '-8%', changeType: 'positive' } },
    weight: { type: 'Metric', props: { label: 'Weight on the wall', value: '46', unit: 'kg', change: '+12 kg', changeType: 'negative' } },
    table: { type: 'Table', tab: 'costs', props: { columns: ['Part', 'Count', 'Length', 'Price each', 'Total', 'Where it is sold'], caption: 'Prices with tax', rows: [
      ['Oak board', '3', '1.8 m', '38.50', '115.50', 'The timber yard'], ['Bracket', '6', '18 cm', '7.25', '43.50', 'The ironmonger'], ['Oil', '1', '', '25.00', '25.00', 'The ironmonger'],
    ] } },
    pie: { type: 'PieChart', tab: 'costs', props: { title: 'Where the money goes', labels: ['Oak', 'Brackets', 'Oil'], values: [115.5, 43.5, 25], donut: true } },
    line: { type: 'LineChart', tab: 'load', props: { title: 'Load by month', yLabel: 'kg', labels: ['Jan', 'Mar', 'May', 'Jul', 'Sep', 'Nov'], area: true, series: [{ name: 'Top shelf', values: [8, 9, 12, 11, 10, 14] }, { name: 'Lowest shelf', values: [20, 22, 21, 26, 25, 30] }] } },
    spark: { type: 'Sparkline', tab: 'load', props: { values: [3, 5, 4, 8, 7, 9], label: 'plates a week' } },
    more: { type: 'Section', props: { title: 'Weight by shelf', collapsible: true, open: true }, children: ['bar', 'progress', 'facts', 'list', 'sep', 'next'] },
    bar: { type: 'BarChart', props: { title: 'Load and limit', yLabel: 'kg', labels: ['Top', 'Middle', 'Lowest'], series: [{ name: 'Load', values: [14, 18, 30] }, { name: 'Limit', values: [40, 40, 40] }] } },
    progress: { type: 'Progress', props: { value: 40, label: 'Boards cut' } },
    facts: { type: 'KeyValue', props: { title: 'Measures', rows: [{ label: 'Depth', value: '20 cm' }, { label: 'Cutting list', value: LONG_PATH }] } },
    list: { type: 'List', props: { variant: 'check', items: [{ title: 'Spirit level' }, { title: 'Show me the brackets', subtitle: 'a press asks for them', action: 'brackets' }] } },
    sep: { type: 'Separator', props: {} },
    next: { type: 'FollowUps', props: { items: ['What if I use beech?', 'Show the cost by week', 'How far apart may the brackets be before a shelf bends?'] } },
  },
}

const REPORT: UiSpec = {
  root: 'all',
  elements: {
    all: { type: 'Stack', props: { direction: 'column', gap: 'md' }, children: ['head', 'lead', 'badges', 'tags', 'note', 'good', 'warn', 'bad', 'gap', 'change', 'made', 'terminal', 'tests', 'code', 'md', 'link'] },
    head: { type: 'Heading', props: { text: 'The cutting list works', level: 1 } },
    lead: { type: 'Text', props: { variant: 'lead', text: 'The list is made by `cut_list.py`, and every board is on it **once**.' } },
    badges: { type: 'Stack', props: { direction: 'row', gap: 'sm', wrap: true }, children: ['b1', 'b2', 'b3', 'b4', 'b5'] },
    b1: { type: 'Badge', props: { text: 'draft' } }, b2: { type: 'Badge', props: { text: 'in progress', variant: 'info' } }, b3: { type: 'Badge', props: { text: 'checked', variant: 'success' } },
    b4: { type: 'Badge', props: { text: 'waits for oak', variant: 'warning' } }, b5: { type: 'Badge', props: { text: 'one failed', variant: 'danger' } },
    tags: { type: 'Tags', props: { items: ['oak', 'shelves', 'kitchen', 'weekend', 'cutting list'] } },
    note: { type: 'Callout', props: { type: 'info', title: 'Saw blade', message: 'Every cut takes 3 mm: the list counts it.' } },
    good: { type: 'Callout', props: { type: 'success', title: 'Fits', message: 'All three boards come out of two planks.' } },
    warn: { type: 'Callout', props: { type: 'warning', title: 'Dust', message: 'Oak dust stains a wet wall.' } },
    bad: { type: 'Callout', props: { type: 'error', message: 'The lowest shelf is over its limit with the cast-iron pan on it.' } },
    gap: { type: 'Spacer', props: { size: 'sm' } },
    change: { type: 'FileChange', props: { path: LONG_PATH, kind: 'modified', summary: 'Counts the width of the saw blade', additions: 12, deletions: 3 } },
    made: { type: 'FileChange', props: { path: 'artifacts/brackets.csv', kind: 'created', additions: 6 } },
    terminal: { type: 'Terminal', props: { command: `python cut_list.py --boards 3 --out ${LONG_PATH}`, output: 'read 3 boards\nwrote 3 rows\nwarning: one offcut under 10 cm', exitCode: 0 } },
    tests: { type: 'TestResults', props: { passed: 11, failed: 1, skipped: 2, runner: 'pytest', failures: [{ name: 'test_lowest_shelf_holds_the_pan', message: 'expected 40, got 46' }] } },
    code: { type: 'Code', props: { title: 'cut_list.py', language: 'python', code: 'def boards(count, length, blade=0.003):\n    """Every cut takes the width of the blade with it."""\n    return [length + blade for _ in range(count)]' } },
    md: { type: 'Markdown', props: { text: '## Notes\n- the boards are 28 mm thick\n- [x] planed\n- [ ] oiled\n\n| Board | Length |\n|---|---|\n| Top | 1.8 m |' } },
    link: { type: 'Link', props: { label: 'How to find a stud', href: 'https://example.com/studs' } },
  },
}

const ORDER: UiSpec = {
  root: 'form',
  elements: {
    form: { type: 'Form', props: { title: 'Change the plan', description: 'Everything here can be changed again later.', action: 'adjust' }, children: ['pair', 'wood', 'finish', 'extras', 'where', 'depth', 'deliver', 'rush', 'notes', 'buttons'] },
    pair: { type: 'Grid', props: { columns: 2 }, children: ['length', 'date'] },
    length: { type: 'Input', props: { name: 'length', label: 'Length of a shelf (cm)', type: 'number', value: '180' } },
    date: { type: 'Input', props: { name: 'date', label: 'Ready by', placeholder: 'a day, or nothing' } },
    wood: { type: 'Select', props: { name: 'wood', label: 'Wood', options: [{ label: 'Oak', value: 'oak' }, { label: 'Beech, steamed, from the yard behind the station', value: 'beech' }], value: 'oak' } },
    finish: { type: 'Radio', props: { name: 'finish', label: 'Finish', options: ['Oil', 'Hard wax', 'Clear varnish', 'None'], value: 'Oil', display: 'chips' } },
    extras: { type: 'CheckboxGroup', props: { name: 'extras', label: 'Extras', options: ['A light under the lowest shelf', 'Hooks for cups', 'A rail'], value: ['Hooks for cups'] } },
    where: { type: 'Radio', props: { name: 'where', label: 'Where', options: ['Left of the window', 'Right of the window'], value: 'Left of the window' } },
    depth: { type: 'Slider', props: { name: 'depth', label: 'Depth (cm)', min: 12, max: 30, step: 1, value: 20 } },
    deliver: { type: 'Checkbox', props: { name: 'deliver', label: 'Have the boards delivered', checked: true } },
    rush: { type: 'Switch', props: { name: 'rush', label: 'Before the weekend', checked: true } },
    notes: { type: 'Textarea', props: { name: 'notes', label: 'Anything else?', placeholder: 'What should CynCo know?', rows: 3 } },
    buttons: { type: 'ButtonRow', props: { align: 'start' }, children: ['go', 'other', 'ghost', 'drop', 'off'] },
    go: { type: 'Button', props: { label: 'Change the plan', variant: 'primary' } }, other: { type: 'Button', props: { label: 'Show it first', action: 'show' } },
    ghost: { type: 'Button', props: { label: 'Start again', action: 'again', variant: 'ghost' } }, drop: { type: 'Button', props: { label: 'Throw the plan away', action: 'drop', variant: 'danger' } },
    off: { type: 'Button', props: { label: 'Order the oak', action: 'order', disabled: true } },
  },
}

/** A picture the engine paints, in a state it writes on the element itself (`UiImageState`). */
const picture = (alt: string, caption: string, image: Record<string, unknown>): UiElement => ({ type: 'Image', props: { prompt: alt, alt, caption }, image }) as unknown as UiElement
const key = (seed: string): string => seed.repeat(32).slice(0, 32)

/** `done` is the key of the one picture the preview has. */
export const pictures = (done: string): UiSpec => {
  const at = (status: string, k: string, more: object = {}): Record<string, unknown> => ({ status, key: k, slug: 'kitchen-shelves', w: 512, h: 512, ...more })
  return {
    root: 'all',
    elements: {
      all: { type: 'Stack', props: { direction: 'column', gap: 'lg' }, children: ['text', 'gallery', 'wide', 'off', 'gone', 'remote', 'refused', 'batch'] },
      // What the engine makes of a Gallery (`expandGalleries`, engine/imagegen/batch.ts): a line and a grid of four columns.
      text: { type: 'Text', props: { text: 'Three ideas for the shelves — **shelf ideas**: 3 of 6 made, 1 failed.', variant: 'caption' } },
      gallery: { type: 'Grid', props: { columns: 4, gap: 'sm' }, children: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'] },
      p1: picture('Shelf ideas, oak, morning light', '#1', at('done', done)), p2: picture('Shelf ideas, oak, evening', '#2', at('done', done)), p3: picture('Shelf ideas, beech', '#3', at('done', done)),
      p4: picture('Shelf ideas, beech, evening', '#4', at('running', key('1a2b'))), p5: picture('Shelf ideas, painted', '#5', at('queued', key('3c4d'))),
      p6: picture('Shelf ideas, glass', '#6', at('failed', key('5e6f'), { reason: 'the image box ran out of memory' })),
      wide: picture('The wall from the door', 'Still to come', at('queued', key('7a8b'), { w: 1024, h: 576 })),
      off: picture('The shelves at night', 'A picture that was not started', { status: 'off', reason: 'the image box is switched off' }),
      gone: { type: 'Image', props: { src: 'artifacts/shelf-drawing.svg', alt: 'A drawing CynCo wrote', caption: 'Its file is gone' }, image: { status: 'file', slug: 'kitchen-shelves', path: 'artifacts/shelf-drawing.svg' } } as unknown as UiElement,
      remote: { type: 'Image', props: { src: 'https://example.com/shelves.jpg', alt: 'A picture from the web', caption: 'Asked for only when it is pressed' } },
      refused: { type: 'Card', props: { title: 'A card in a view' }, children: ['inner'] },
      inner: { type: 'Text', props: { text: 'It stands on the view, one shade lighter.', variant: 'muted' } },
      batch: { type: 'Gallery', props: { batch: 'b-0123456789ab', caption: 'A batch no engine has opened' } },
    },
  }
}

export const RICH_ANSWER = [
  '# Shelves that stay level', 'Twenty centimetres is deep enough. The boards bend when the brackets are **too far apart**, so keep them under `60 cm`, *whatever* the wood; ~~glue~~ screws hold.',
  '## What to do', '1. Find the studs.\n2. Screw the brackets into them:\n   - two for the top shelf\n   - three for the lowest\n3. Lay the boards on.', '- [x] Measure the wall\n- [ ] Order the oak',
  '### What it weighs', '| Shelf | Holds | Load | Limit | Brackets | Distance | Note |\n|---|---|---|---|---|---|---|\n| Top | glasses | 14 kg | 40 kg | 2 | 60 cm | light things only |\n| Middle | plates | 18 kg | 40 kg | 2 | 60 cm | |\n| Lowest | pans | 30 kg | 40 kg | 3 | 45 cm | the cast-iron pan too |',
  '> A shelf that bends by a millimetre on the first day bends by five in a year.\n> Turn the board over in spring.', '```python\nload = {"top": 14, "middle": 18, "lowest": 30}\nprint({name: kg / 40 for name, kg in load.items() if kg > 10})  # the share of the limit\n```',
  '#### Where to read more', `[How to find a stud](https://example.com/studs), or the whole address: https://example.com/a/very/long/address/${'that-has-no-place-to-break-'.repeat(3)}end`, '---', `The list is \`${LONG_PATH}\`.`,
].join('\n\n')

/** The calls of the chats, for `dashboard-preview-data.ts` to put into messages. */
export const VIEW_CHATS = (done: string): { file: string; title: string; asked: string; said: string; views: { surface: string; spec: UiSpec }[] }[] => [
  { file: '20260109T100000Z-tables-plans-and-charts.jsonl', title: 'Tables, plans and charts', asked: 'Show me the plan, the costs and the load.', said: 'Here is all of it.', views: [{ surface: 'planning', spec: PLANNING }] },
  { file: '20260109T110000Z-a-report-and-a-form.jsonl', title: 'A report and a form', asked: 'Does the cutting list work, and can I change it?', said: 'It works, but for one test.', views: [{ surface: 'report', spec: REPORT }, { surface: 'order', spec: ORDER }] },
  { file: '20260109T120000Z-pictures-in-every-state.jsonl', title: 'Pictures in every state', asked: 'Draw six ideas.', said: 'They fill in as they are made.', views: [{ surface: 'ideas', spec: pictures(done) }] },
  { file: '20260109T130000Z-an-answer-with-everything-in-it.jsonl', title: 'An answer with everything in it', asked: 'How do I keep the shelves level?', said: RICH_ANSWER, views: [] },
]
