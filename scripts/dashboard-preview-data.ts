/**
 * What the dashboard's preview (`scripts/dashboard-preview.ts`) shows: invented answers for every route the page asks
 * and invented frames for each scene, in the shapes the engine sends.
 *
 * All of it is made up: a garden plan, kitchen shelves, a bird feeder. Nothing here was read from a machine, and
 * nothing of anybody's may be added (`engine/__tests__/dashboard/previewData.test.ts` looks for the obvious kinds).
 *
 * A stand-in must behave like the thing it stands for, or it hides what it is there to show. So each route names the
 * handler its shape was read from (`from`), and the values are held to the engine's own types where it exports one.
 * When a handler changes its answer, change it here in the same change. A write is answered as a success is and
 * changes nothing: the next read says what it said before. The few refusals are the ones a page meets in ordinary
 * use: what a phone may not do, and a name that is not there.
 *
 * Pure: no file, no clock (`now` is handed in), no socket.
 */
import type { EngineEvent, GovernanceStatusEvent, UiSpec } from '../engine/bridge/protocol.js'
import type { PendingDecision } from '../engine/bridge/conversationLoop.js'
import type { AppsView } from '../engine/dashboard/appsApi.js'
import type { MissionHistoryPage, MissionRow } from '../engine/dashboard/missionHistory.js'
import type { MissionsView } from '../engine/dashboard/missionsApi.js'
import type { WindowRow, WindowsView } from '../engine/dashboard/windowsApi.js'
import type { AwayRun } from '../engine/daemon/awayFeed.js'
import type { LearningView } from '../engine/learning/view.js'
import type { ModelRow } from '../engine/llama/modelList.js'
import type { ModelSwitchOutcome, ServingModel } from '../engine/llama/modelSwitch.js'
import type { TurnThinkingRecord } from '../engine/memory/thinkingRecorder.js'
import type { NoticeList } from '../engine/notices.js'
import type { EditsView } from '../engine/print3d/editRecord.js'
import type { PartsInfo } from '../engine/print3d/parts.js'
import type { TranscriptMessage } from '../engine/projects/chat.js'
import type { DraftSummary } from '../engine/projects/inbox.js'
import type { FileIndex, ProjectMeta } from '../engine/projects/layout.js'
import type { RegistryEntry } from '../engine/projects/registry.js'
import type { SearchResult } from '../engine/projects/search.js'
import type { DeviceSummary } from '../engine/security/localToken.js'
import type { ReadinessCondition } from '../engine/training/datasetBuilder.js'
import type { MeasurementRecord, SessionRecord } from '../engine/vsm/governanceDb.js'
import type { PredictionStats } from '../engine/vsm/predictionTracker.js'
import type { GovernanceReport } from '../engine/vsm/types.js'
import { appIconPng } from '../engine/dashboard/installable.js'
import { exportParamMetadata } from '../engine/vsm/governanceParams.js'
import { PLANNING, VIEW_CHATS } from './dashboard-preview-views.js'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const ago = (now: Date, ms: number): string => new Date(now.getTime() - ms).toISOString()
const hex = (seed: string, length: number): string => seed.repeat(Math.ceil(length / seed.length)).slice(0, length)

/** Where the invented projects are. Not a path of any machine this runs on. */
const HOME = '/home/sample/projects'
const CODE = '/home/sample/code/seed-catalog'
const MODEL = 'sample-35b-q4.gguf'
const CONTEXT = 131_072

// ── The projects ──

type Chat = { file: string; title: string; createdAgo: number; messages: TranscriptMessage[] }
type Project = {
  name: string; description: string; tags: string[]; instructions: string; plan: string; createdAgo: number; openedAgo: number
  chats: Chat[]; knowledge: FileIndex['files']; artifacts: FileIndex['files']; drafts: (Omit<DraftSummary, 'addedAt'> & { addedAt: string; text: string })[]
  journal: { event: string; detail: string }[]
}

const user = (text: string): TranscriptMessage => ({ role: 'user', content: [{ type: 'text', text }] })
const says = (text: string, ...tools: { id: string; name: string; input: unknown }[]): TranscriptMessage =>
  ({ role: 'assistant', content: [{ type: 'text', text }, ...tools.map(t => ({ type: 'tool_use', ...t }))] })
const result = (id: string, content: string, failed = false): TranscriptMessage =>
  ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(failed ? { is_error: true } : {}) }] })

const file = (origin: FileIndex['files'][string]['origin'], addedAt: string, chunks: number | string): FileIndex['files'][string] =>
  ({ sha256: hex('5e1d', 64), addedAt, origin, ...(typeof chunks === 'number' ? { indexed: true, chunks, embedModel: 'sample-embed' } : { indexed: false, reason: chunks }) })

const PLANTING: UiSpec = {
  root: 'card',
  elements: {
    card: { type: 'Card', props: { title: 'Two beds along the north fence' }, children: ['facts', 'table', 'steps'] },
    facts: { type: 'KeyValue', props: { rows: [{ label: 'Bed size', value: '2.4 m x 1.2 m' }, { label: 'Path between', value: '0.9 m' }] } },
    table: { type: 'Table', props: { columns: ['Bed', 'First sowing', 'After it'], rows: [['Left', 'Broad beans', 'Courgettes'], ['Right', 'Spinach', 'Tomatoes']] } },
    steps: { type: 'Steps', props: { items: [{ title: 'Level the ground', status: 'done' }, { title: 'Cut and join the boards', status: 'active' }, { title: 'Fill with soil and compost', status: 'todo' }] } },
  },
}
const PICTURE_KEY = hex('0a1b2c3d', 32)
const SHELF_PICTURE: UiSpec = {
  root: 'card',
  elements: {
    card: { type: 'Card', props: { title: 'Open shelves over the worktop' }, children: ['picture'] },
    picture: {
      type: 'Image', props: { prompt: 'three oak shelves on a white kitchen wall, soft morning light', alt: 'Three oak shelves', caption: 'A first idea' },
      image: { status: 'done', key: PICTURE_KEY, slug: 'kitchen-shelves', w: 512, h: 512 },
    },
  },
}
const MODEL_STL = 'models/feeder-tray/feeder-tray.stl'
const FEEDER_VIEW: UiSpec = {
  root: 'view',
  elements: {
    view: {
      type: 'Model3D', props: { src: MODEL_STL, alt: 'Feeder tray', caption: '160 x 120 x 44 mm' },
      model: { status: 'file', slug: 'bird-feeder', path: MODEL_STL },
    },
  },
}

/** The chat every scene runs in. Its last message is the question the scene's frames answer. */
const BEDS_CHAT = '20260112T090000Z-raised-bed-layout-for-the-north-fence.jsonl'

const PROJECTS: Record<string, Project> = {
  'garden-plan': {
    name: 'Garden plan', description: 'Beds, soil and planting for next spring', tags: ['garden', 'spring'], createdAgo: 40 * DAY, openedAgo: 12 * MIN,
    instructions: 'Measurements are in metres. Prefer plants that do well in clay.\n',
    plan: '# Plan\n\n- [x] Measure the fence run\n- [x] Test the soil\n- [ ] Build two raised beds\n- [ ] Lay the path\n- [ ] Order seed\n',
    chats: [
      {
        file: BEDS_CHAT, title: 'Raised bed layout for the north fence', createdAgo: 2 * HOUR,
        messages: [
          user('I want two raised beds along the north fence. What fits, and what should I plant first?'),
          says('I will look at your measurements first.', { id: 'toolu_beds_1', name: 'Read', input: { file_path: `${HOME}/garden-plan/knowledge/fence-measurements.md` } }),
          result('toolu_beds_1', 'Fence run 7.3 m. Path 0.9 m. Clay over chalk.'),
          says('Two beds of `2.4 m` by `1.2 m` fit, with the path between them. Here is the layout with a first sowing for each.', { id: 'toolu_beds_2', name: 'RenderUI', input: { surface: 'beds', spec: PLANTING } }),
          result('toolu_beds_2', 'The surface was drawn.'),
          says('**Broad beans** on the left and **spinach** on the right can go in first. Both stand a cold spring, and they are out of the ground in time for the summer crops.\n\n1. Level the ground.\n2. Cut and join the boards.\n3. Fill with soil and compost.'),
          user('Good. How many boards do I need, and how much soil?'),
        ],
      },
      {
        file: '20260110T183000Z-what-to-sow-in-march.jsonl', title: 'What to sow in March', createdAgo: 2 * DAY,
        messages: [user('What can I sow outdoors in March?'), says('Broad beans, peas, spinach and radishes, once the soil no longer sticks to your boots.')],
      },
      {
        file: '20260103T110000Z-soil-test-results.jsonl', title: 'Soil test results', createdAgo: 9 * DAY,
        messages: [user('The test says pH 7.8. Is that a problem?'), says('Not for most vegetables. Blueberries would need a pot of their own.')],
      },
    ],
    knowledge: {
      'fence-measurements.md': file('pasted', '2026-01-02T09:00:00.000Z', 2),
      'soil-notes.md': file('pasted', '2026-01-03T09:00:00.000Z', 4),
      'timber-sizes.pdf': file('uploaded', '2026-01-08T09:00:00.000Z', 11),
      'north-fence.jpg': file('phone', '2026-01-09T09:00:00.000Z', 'the image box did not answer'),
    },
    artifacts: {
      'planting-calendar.md': file('chat', '2026-01-10T19:00:00.000Z', 6),
      'board-list.csv': file('chat', '2026-01-11T19:00:00.000Z', 1),
    },
    drafts: [
      { name: 'frost-watch-week-3.md', bytes: 4210, addedAt: '2026-01-14T06:30:00.000Z', from: 'garden · garden-frost-watch', readable: true,
        summary: 'Two nights below zero are forecast. The broad beans need a fleece on Thursday.', text: '# Frost watch, week 3\n\n- Thursday: -2 at night. Cover the broad beans.\n- Friday: -1 at night.\n- After that it stays above 3.\n' },
      { name: 'seed-prices.md', bytes: 1890, addedAt: '2026-01-13T06:30:00.000Z', from: 'garden · garden-seed-prices', readable: true,
        summary: 'Three shops compared for the spring order.', text: '# Seed prices\n\n| Seed | Lowest price |\n|---|---|\n| Spinach | 2.10 |\n| Broad beans | 3.40 |\n' },
    ],
    journal: [
      { event: 'draft.added', detail: 'inbox/frost-watch-week-3.md' }, { event: 'chat.opened', detail: 'Raised bed layout for the north fence' },
      { event: 'artifact.saved', detail: 'board-list.csv' }, { event: 'knowledge.added', detail: 'timber-sizes.pdf (uploaded)' }, { event: 'created', detail: 'Garden plan' },
    ],
  },
  'kitchen-shelves': {
    name: 'Kitchen shelves', description: 'Three open shelves over the worktop', tags: ['wood'], createdAgo: 20 * DAY, openedAgo: 3 * DAY,
    instructions: '', plan: '# Plan\n\n- [ ] Choose the wood\n- [ ] Find the studs\n',
    chats: [{
      file: '20260108T150000Z-how-deep-should-the-shelves-be.jsonl', title: 'How deep should the shelves be?', createdAgo: 4 * DAY,
      messages: [
        user('How deep should the shelves be, and can you draw them?'),
        says('Twenty centimetres holds a dinner plate and keeps the worktop clear.', { id: 'toolu_shelf_1', name: 'RenderUI', input: { surface: 'shelves', spec: SHELF_PICTURE } }),
        result('toolu_shelf_1', 'The surface was drawn.'),
      ],
    }, ...VIEW_CHATS(PICTURE_KEY).map((c, i): Chat => ({
      file: c.file, title: c.title, createdAgo: (5 + i) * DAY,
      messages: [
        user(c.asked), says(c.said, ...c.views.map(v => ({ id: `toolu_${v.surface}`, name: 'RenderUI', input: v }))),
        ...c.views.map(v => result(`toolu_${v.surface}`, 'The surface was drawn.')),
      ],
    }))],
    knowledge: { 'wall-sketch.md': file('pasted', '2026-01-08T09:00:00.000Z', 1) }, artifacts: {}, drafts: [],
    journal: [{ event: 'image.generated', detail: `images/${PICTURE_KEY}.png` }, { event: 'created', detail: 'Kitchen shelves' }],
  },
  'bird-feeder': {
    name: 'Bird feeder', description: 'A printed tray for the apple tree', tags: ['3d print', 'garden'], createdAgo: 9 * DAY, openedAgo: 5 * DAY,
    instructions: 'The tray hangs outdoors: use PETG.\n', plan: '# Plan\n\n- [x] Draw the tray\n- [ ] Print it\n',
    chats: [{
      file: '20260107T100000Z-a-tray-that-drains.jsonl', title: 'A tray that drains', createdAgo: 5 * DAY,
      messages: [
        user('Make a tray for the feeder with a back wall.'),
        says('Built: a flat tray with a wall at the back.', { id: 'toolu_feeder_1', name: 'RenderUI', input: { surface: 'feeder', spec: FEEDER_VIEW } }),
        result('toolu_feeder_1', 'The surface was drawn.'),
      ],
    }],
    knowledge: {}, artifacts: {}, drafts: [],
    journal: [{ event: 'model.built', detail: MODEL_STL }, { event: 'created', detail: 'Bird feeder' }],
  },
}

export type BoundChat = { slug: string; chat: string | null; title: string | null }
/** The chat the invented engine holds when a page connects. */
export const FIRST_CHAT: BoundChat = { slug: 'garden-plan', chat: BEDS_CHAT, title: 'Raised bed layout for the north fence' }

/** The frame the engine answers a page's `project.open` with: the chat, or its refusal by name. */
export function openedBy(command: { slug?: unknown; chat?: unknown }): EngineEvent {
  if (command.slug === null) return { type: 'project.opened', slug: null, chat: null, title: null }
  const p = typeof command.slug === 'string' && Object.hasOwn(PROJECTS, command.slug) ? PROJECTS[command.slug] : undefined
  if (!p) return { type: 'session.error', error: `project.open refused: no such project: ${String(command.slug)}` }
  if (command.chat === undefined) return { type: 'project.opened', slug: String(command.slug), chat: null, title: null }
  const c = p.chats.find(x => x.file === command.chat)
  if (!c) return { type: 'session.error', error: `project.open refused: no such chat: ${String(command.chat)}` }
  return { type: 'project.opened', slug: String(command.slug), chat: c.file, title: c.title }
}

// ── The scenes ──

export type PreviewScene = {
  /** What one is looking at. */
  about: string
  /** The frames, in order, after the page has connected. */
  frames: EngineEvent[]
  /** How the turn goes on when the page answers what the scene asked. */
  afterAnswer: EngineEvent[]
  /** The engine goes away after the frames, and does not come back. */
  losesSocket?: true
  /** Played in the coding chat: no project is open, so there are a contract and sub-agents. */
  coding?: true
}

const KNOWLEDGE = `${HOME}/garden-plan/knowledge`
const token = (text: string): EngineEvent => ({ type: 'stream.token', text })
const thinks = (text: string): EngineEvent => ({ type: 'stream.thinking', text })
const starts = (toolId: string, toolName: string, input: Record<string, unknown>): EngineEvent => ({ type: 'tool.start', toolId, toolName, input })
const ends = (toolId: string, toolName: string, text: string, isError = false): EngineEvent => ({ type: 'tool.complete', toolId, toolName, result: text, isError })
const done = (messageId: string, stopReason = 'end_turn'): EngineEvent =>
  ({ type: 'message.complete', messageId, stopReason, usage: { inputTokens: 18_240, outputTokens: 412 } })

const context = (estimatedTokens: number): EngineEvent => ({
  type: 'context.status', utilization: estimatedTokens / CONTEXT, estimatedTokens, contextLength: CONTEXT, action: 'proceed', indexMode: 'hybrid', indexDegraded: false,
})

const PREDICTIONS: PredictionStats[] = [
  { hypothesis: 'H1', total: 24, correct: 17, hitRate: 17 / 24, confidenceInterval: [0.51, 0.85], nullBaselineRate: 0.4, nullBaselineSource: 'measured', nullBaselineSamples: 60, significantlyBetter: true },
  { hypothesis: 'H2', total: 18, correct: 10, hitRate: 10 / 18, confidenceInterval: [0.34, 0.75], nullBaselineRate: 0.5, nullBaselineSource: 'assumed', nullBaselineSamples: 0, significantlyBetter: false },
  { hypothesis: 'H4', total: 31, correct: 8, hitRate: 8 / 31, confidenceInterval: [0.14, 0.43], nullBaselineRate: 0.55, nullBaselineSource: 'measured', nullBaselineSamples: 88, significantlyBetter: false },
  { hypothesis: 'H7', total: 6, correct: 4, hitRate: 4 / 6, confidenceInterval: [0.3, 0.9], nullBaselineRate: 0.6, nullBaselineSource: 'measured', nullBaselineSamples: 25, significantlyBetter: false },
]

const S4: NonNullable<GovernanceReport['s4']> = {
  scores: { progress: 0.7, confidence: 0.8, toolQuality: 0.9, stuckness: 0.1 }, composite: 0.82, reflectionCount: 3, taskType: 'multi_step', taskComplexity: 0.45,
}

const governance: GovernanceStatusEvent = {
  type: 'governance.status', health: 'healthy', s3s4Balance: 'balanced', toolSuccessRate: 0.94, stuckTurns: 0,
  varietyRatio: 1.12, varietyWindowed: 6, varietyBalance: 'balanced', algedonicAlerts: 1, algedonicAlertsTotal: 4, signalsVersion: 2,
  axiomHealth: { holding: 4, total: 5, violations: ['S2 was not consulted before the last two calls'] },
  metasystem: { s3Pressure: 0.42, s4Pressure: 0.38, s5Engagement: 0.2, balance: 'Balanced', s5Favor: 'Neutral', coherence: 0.88 },
  slaViolations: 0, productivity: 0.86, consecutiveUnstable: 0, agreementRatio: 0.9,
  thinkingCap: {
    cap: 4096, floor: 1024, ceiling: 8192, rule: 'steady', reason: 'the last three calls answered well inside it', moved: 'held', enforced: true, authority: 'earned',
    onRequest: 4096, reasoningTokens: 640, endedByCap: false, held: true, firstAnswerMs: 2100,
  },
  predictions: { open: 2, completed: 79, stats: PREDICTIONS }, s4: S4, heterarchy: { context: 'normal', commander: 'S3', shifted: false },
  taskError: 0.5, errorTrend: 'falling', fingerprintAlarm: null, infoGain: 0.33, progressRate: 0.12, explorationState: null,
  invariants: null, routing: null,
  ultrastable: { traceLength: 2, trace: [], margin: 0.412, retained: { 'stuck-turns': {}, 'tool-errors': {} }, retainedVersion: 3 },
  posiwidLive: { divergence: 0.08, verdict: 'aligned', dominantStated: 'edit', dominantObserved: 'edit', support: 14 },
  brain: { tier: 'live', layerConvergence: { n: 128, meanAgree: 0.71, meanDepth: 22.4, byLayer: { '16': 0.52, '24': 0.79 } }, toolEntropy: { mean: 0.41, max: 1.9, spikeCount: 2 } },
  suggestion: null,
}

const asked = (description: string): EngineEvent => ({ type: 'approval.request', requestId: 'approval-1', toolName: 'Bash', description, risk: 'high' })

/** What every scene begins with: the model reads the notes and starts to answer. */
const opening: EngineEvent[] = [
  governance, context(18_240),
  { type: 'control.signals', temperatureAdjust: 0.1, temperature: 0.7, bestOfNBudget: 2, widenToolSet: false },
  thinks('Two beds, each with two long and two short sides, two boards high. '), thinks('The board sizes are in the notes.'),
  token('I will take the board sizes '), token('from your notes, then work it out.'),
  starts('tool-1', 'Read', { file_path: `${KNOWLEDGE}/timber-sizes.pdf` }), ends('tool-1', 'Read', 'Boards 200 x 50 mm, sold in 2.4 m and 1.2 m.'),
  { type: 'trajectory.turn', taskId: 'task-beds', turnIdx: 1 },
  starts('tool-2', 'Grep', { pattern: 'compost', path: KNOWLEDGE }), ends('tool-2', 'Grep', 'soil-notes.md:4: add 100 mm of compost before planting'),
  { type: 's5.decision', reasoning: 'Tools are succeeding and nothing repeats: no change.', contextAction: 'none', toolRestriction: null, modelSwitch: null, ruleIds: ['W1'], enforced: false, authority: 'advisory', timestamp: 1_768_471_200_000 },
]

const boardsAnswer: EngineEvent[] = [
  token('You need **eight long boards** and **eight short ones**, '), token('and about `1.7 m³` of filling.\n\n'),
  token('| Part | Count | Length |\n|---|---|---|\n| Long side | 8 | 2.4 m |\n| Short side | 8 | 1.2 m |\n\n'),
  token('Mix the filling as three parts soil to one part compost. Order one board more than that: ends split.'),
]

const BOARD_LIST = `${HOME}/garden-plan/artifacts/board-list.csv`
/** Sent after the call that made it has ended, under the call's own path (`engine/bridge/conversationLoop.ts`). */
const listDiff: EngineEvent = {
  type: 'file.diff', path: BOARD_LIST, changeType: 'modify',
  hunks: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 4, lines: [
    { kind: 'context', text: 'part,count,length' }, { kind: 'del', text: 'long side,4,2.4' }, { kind: 'add', text: 'long side,8,2.4' },
    { kind: 'add', text: 'short side,8,1.2' }, { kind: 'context', text: 'screw,64,0.08' },
  ] }],
}

// No hyphen in its folders: a browser breaks a line after one, and the path would fit whatever the style said.
const LONG_PATH = `${HOME}/garden-plan/artifacts/` + 'a_very_long_folder_name_with_no_space_in_it/'.repeat(6) + 'the-list-of-every-board-and-screw-for-both-raised-beds.csv'

const workflow = (phase: string): EngineEvent => ({ type: 'workflow.status', active: true, workflow: 'tdd', phase, displayName: 'Test-Driven Development' })
const written = (path: string, lines: string[]): EngineEvent => ({
  type: 'file.diff', path, changeType: 'create', hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: lines.map(text => ({ kind: 'add' as const, text })) }],
})
const TEST_FILE = `${CODE}/tests/sowing-month.test.ts`
const SOURCE_FILE = `${CODE}/src/sowing-month.ts`
const TEST_LINES = ["import { sowingMonth } from '../src/sowing-month'", '', "test('spinach is sown in March', () => {", "  expect(sowingMonth('spinach')).toBe(3)", '})']
const PACKET: UiSpec = {
  root: 'card',
  elements: {
    card: { type: 'Card', props: { title: 'The front of a packet' }, children: ['picture'] },
    picture: { type: 'Image', props: { prompt: 'a seed packet with spinach leaves, flat drawing', alt: 'A spinach seed packet' }, image: { status: 'done', key: PICTURE_KEY, slug: 'kitchen-shelves', w: 512, h: 512 } },
  },
}

export type SceneName = 'idle' | 'running' | 'approval' | 'question' | 'reconnecting' | 'subagents' | 'longword' | 'coding' | 'drawing'

export const PREVIEW_SCENES: Record<SceneName, PreviewScene> = {
  idle: {
    about: 'the last turn has just ended and nothing runs',
    frames: [
      ...opening, starts('tool-3', 'Bash', { command: 'python boards.py --beds 2' }), ends('tool-3', 'Bash', 'python: cannot open boards.py', true),
      starts('tool-4', 'Edit', { file_path: BOARD_LIST }), ends('tool-4', 'Edit', 'Edited artifacts/board-list.csv'), listDiff,
      ...boardsAnswer, { type: 'project.citations', chat: BEDS_CHAT, turn: 9, citations: [{ n: 1, filePath: 'knowledge/timber-sizes.pdf', heading: 'Lengths', ordinal: 3 }, { n: 2, filePath: 'knowledge/soil-notes.md', heading: 'Compost', ordinal: 1 }] },
      context(19_020), done('message-1'),
    ],
    afterAnswer: [],
  },
  running: {
    about: 'a tool is in flight',
    frames: [...opening, token('Now the count for both beds.'), starts('tool-3', 'Bash', { command: 'python -c "beds = 2; print(beds * 2 * 2, beds * 2 * 2)"' })],
    afterAnswer: [],
  },
  approval: {
    about: 'the model wants to run a command and waits for a yes or a no',
    frames: [
      ...opening, starts('tool-3', 'Bash', { command: 'python make_list.py > artifacts/board-list.csv' }),
      asked('Bash\n  command: python make_list.py > artifacts/board-list.csv\n  description: Write the list of boards'),
    ],
    afterAnswer: [ends('tool-3', 'Bash', 'done'), ...boardsAnswer, done('message-1')],
  },
  question: {
    about: 'the model asks which way to go',
    frames: [
      ...opening, starts('tool-3', 'AskUser', { question: 'Two boards high or three?' }),
      { type: 'ask.request', requestId: 'ask-1', question: 'Should the beds be two boards high (400 mm) or three boards high (600 mm)?', options: ['Two boards high', 'Three boards high', 'Show me both'] },
    ],
    afterAnswer: [ends('tool-3', 'AskUser', 'Answered.'), ...boardsAnswer, done('message-1')],
  },
  reconnecting: { about: 'the engine went away in the middle of a turn', frames: opening, afterAnswer: [], losesSocket: true },
  subagents: {
    about: 'two sub-agents at work, one done',
    frames: [
      ...opening, starts('tool-3', 'SubAgent', { persona: 'scout', task: 'Find what the notes say about drainage' }),
      { type: 's2.decision', decision: 'run', agentId: 'agent-1', reason: 'The card is free.', gpuUtil: 0.31, queueDepth: 0 },
      { type: 'subagent.spawned', agentId: 'agent-1', persona: 'scout', task: 'Find what the notes say about drainage' },
      { type: 'subagent.tool', agentId: 'agent-1', toolName: 'Grep', status: 'success', preview: 'drain' },
      { type: 's2.decision', decision: 'queue', agentId: 'agent-2', reason: 'One agent is already on the card.', gpuUtil: 0.92, queueDepth: 1 },
      { type: 'subagent.spawned', agentId: 'agent-2', persona: 'reviewer', task: 'Check the board count against the drawing' },
      { type: 'subagent.tool', agentId: 'agent-1', toolName: 'Read', status: 'success', preview: 'soil-notes.md' },
      { type: 'subagent.tool', agentId: 'agent-2', toolName: 'Read', status: 'error', preview: 'drawing.pdf is not there' },
      {
        type: 'subagent.complete', agentId: 'agent-1', success: true, output: 'The notes ask for 50 mm of gravel under each bed.', turns: 3, tokensUsed: 5120,
        governanceMetrics: { toolCalls: 2, toolErrors: 0, stuckTurns: 0, compactions: 0 },
      },
    ],
    afterAnswer: [],
  },
  coding: {
    about: 'the coding chat in the middle of a workflow: a contract, sub-agents, files, a picture',
    coding: true,
    frames: [
      governance, context(49_800), workflow('write_test'), token('I will write the test first. Two helpers look around meanwhile.'),
      { type: 'subagent.spawned', agentId: 'agent-1', persona: 'scout', task: 'Find where a sowing month is read today' },
      { type: 'subagent.tool', agentId: 'agent-1', toolName: 'CodeIndex', status: 'success', preview: 'sowing month' },
      { type: 'subagent.tool', agentId: 'agent-1', toolName: 'Grep', status: 'success', preview: 'src/catalog.ts:41' },
      { type: 'subagent.spawned', agentId: 'agent-2', persona: 'reviewer', task: 'Check the test names against the ones already there' },
      { type: 'subagent.tool', agentId: 'agent-2', toolName: 'Read', status: 'success', preview: 'tests/catalog.test.ts' },
      {
        type: 'subagent.complete', agentId: 'agent-2', success: true, output: 'The names fit.', turns: 3, tokensUsed: 2140,
        governanceMetrics: { toolCalls: 1, toolErrors: 0, stuckTurns: 0, compactions: 0 },
      },
      starts('tool-1', 'Write', { file_path: TEST_FILE, content: TEST_LINES.join('\n') }), ends('tool-1', 'Write', 'Wrote 5 lines'), written(TEST_FILE, TEST_LINES),
      starts('tool-2', 'Bash', { command: 'npm test' }), ends('tool-2', 'Bash', '1 failed: sowingMonth is not a function', true),
      token('The test fails for the right reason. Now the function.'), workflow('implement'),
      starts('tool-3', 'Edit', { file_path: SOURCE_FILE, old_string: 'export {}', new_string: 'export const sowingMonth = (seed) => MONTHS[seed]' }), ends('tool-3', 'Edit', 'Edited src/sowing-month.ts'),
      { type: 'file.diff', path: SOURCE_FILE, changeType: 'modify', hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [
        { kind: 'del', text: 'export {}' }, { kind: 'add', text: 'const MONTHS = { spinach: 3 }' }, { kind: 'add', text: 'export const sowingMonth = (seed) => MONTHS[seed]' },
      ] }] },
      starts('tool-4', 'RenderUI', { surface: 'packet', spec: PACKET }), { type: 'ui.render', toolId: 'tool-4', surfaceId: 'packet', partial: false, spec: PACKET, errors: [] }, ends('tool-4', 'RenderUI', 'The surface was drawn.'),
      token('A packet for the catalogue page is drawn above. I run the tests again.'), starts('tool-5', 'Bash', { command: 'npm test' }),
    ],
    afterAnswer: [],
  },
  longword: {
    about: 'a message, a command and a tool row with a path nothing can break',
    frames: [
      ...opening, starts('tool-3', 'Read', { file_path: LONG_PATH }), ends('tool-3', 'Read', LONG_PATH),
      token('The list is at '), token(LONG_PATH), token(` and, as code, at \`${LONG_PATH}\`.\n\n`), token(`\`\`\`\ncat ${LONG_PATH}\n\`\`\`\n`), done('message-1'),
    ],
    afterAnswer: [],
  },
  drawing: {
    about: 'one view drawn with a remark, one withdrawn half drawn, and one still being written',
    frames: [
      ...opening, starts('tool-3', 'RenderUI', { surface: 'beds' }),
      { type: 'ui.render', toolId: 'tool-3', surfaceId: 'beds', partial: false, spec: { ...PLANTING, root: 'all', elements: { ...PLANTING.elements, all: { type: 'Stack', props: {}, children: ['card', 'odd'] }, odd: { type: 'Hologram', props: {} } } }, errors: ['element "odd": unknown component "Hologram"', 'element "steps": prop "colour" is not one of its props'] },
      ends('tool-3', 'RenderUI', 'The surface was drawn, with 2 remarks.'), starts('tool-4', 'RenderUI', { surface: 'half' }),
      { type: 'ui.render', toolId: 'tool-4', surfaceId: 'half', partial: true, spec: { root: 'card', elements: { card: { type: 'Card', props: { title: 'Boards to order' }, children: ['text', 'picture', 'go'] }, text: { type: 'Text', props: { text: 'Eight long boards and' } }, picture: { type: 'Image', props: { prompt: 'a raised bed', alt: 'A raised bed' } }, go: { type: 'Button', props: { label: 'Order' } } } } },
      { type: 'ui.render', toolId: 'tool-4', surfaceId: 'half', partial: false, spec: null, errors: ['the call was cut off before it was whole'] },
      ends('tool-4', 'RenderUI', 'The call was cut off.', true), starts('tool-5', 'RenderUI', { surface: 'planning' }),
      { type: 'ui.render', toolId: 'tool-5', surfaceId: 'planning', partial: true, spec: PLANNING },
    ],
    afterAnswer: [],
  },
}

/** What the engine tells a page about the brain. Broadcast to the dashboard alone, so no protocol frame. */
export type BrainFrame = { type: `brain.${string}`; [field: string]: unknown }
/** Sent to every page that connects (the server keeps the last one). Shape: `engine/brain/activationsConsumer.ts`. */
export const BRAIN_TIER: BrainFrame = { type: 'brain.tier', tier: 'live', tap: true, lens: true, tapConfigured: true, layers: [8, 16, 24], layer: 16, lensModel: 'sample-35b' }

const WORDS = ['bed', 'soil', 'board', 'path', 'fence', 'length', 'two', 'compost']
/** One batch of the entropy trace (`flushUncertainty`, `engine/bridge/conversationLoop.ts`) and the readouts beside it. */
export const BRAIN_FRAMES: BrainFrame[] = [
  ...[0, 1, 2, 3, 4, 5].map((batch): BrainFrame => ({
    type: 'brain.uncertainty',
    points: Array.from({ length: 32 }, (_, k) => {
      const i = batch * 32 + k
      const h = i % 37 === 0 ? 2.4 : 0.35 + 0.3 * Math.abs(Math.sin(i / 5))
      return { i, h, kind: batch < 3 ? 'thinking' : 'output', top: [{ token: ` ${WORDS[i % 8]}`, logprob: -0.2 }, { token: ` ${WORDS[(i + 3) % 8]}`, logprob: -1.9 }] }
    }),
  })),
  { type: 'brain.toolUncertainty', points: Array.from({ length: 12 }, (_, i) => ({ i, h: 0.2 + (i % 4) * 0.15, kind: 'tool', top: [{ token: 'Read', logprob: -0.1 }] })) },
  ...[40, 41, 42, 43, 44, 45].map((pos): BrainFrame => ({
    type: 'brain.workspace', layer: 16, pos, token: ` ${WORDS[pos % 8]}`, top: WORDS.map((w, k) => ({ token: WORDS[(k + pos) % 8]!, p: 0.32 / (k + 1) })),
  })),
]

/** Where the invented turn stands, as `/api/session` tells it. */
export type TurnFacts = { processing: boolean; toolCalls: number; pending: PendingDecision[] }
export const NO_TURN: TurnFacts = { processing: false, toolCalls: 0, pending: [] }

/** The turn after one more frame of it. */
export function factsAfter(f: TurnFacts, e: EngineEvent): TurnFacts {
  switch (e.type) {
    case 'tool.start': return { ...f, toolCalls: f.toolCalls + 1 }
    // The engine is no longer waiting once the call that waited has ended.
    case 'tool.complete': return { ...f, pending: [] }
    case 'approval.request': return { ...f, pending: [...f.pending, { kind: 'approval', requestId: e.requestId, toolName: e.toolName, description: e.description, risk: e.risk }] }
    case 'ask.request': return { ...f, pending: [...f.pending, { kind: 'ask', requestId: e.requestId, question: e.question, ...(e.options ? { options: e.options } : {}) }] }
    case 'message.complete': return { ...f, processing: false, pending: [] }
    default: return f
  }
}

/** What the engine would send for a frame the page sent. `project.open` is not here: it changes the conversation (`openedBy`). */
export function replyTo(command: { type?: unknown; approved?: unknown }, scene: PreviewScene): EngineEvent[] {
  if (command.type === 'abort') return [{ type: 'message.complete', messageId: '', stopReason: 'aborted' }]
  if (command.type === 'approval.response' || command.type === 'ask.answer') {
    if (command.approved === false) return [ends('tool-3', 'Bash', 'The user said no.', true), token('Understood. I will leave the file as it is.'), done('message-1')]
    return scene.afterAnswer
  }
  if (command.type === 'user.message' || command.type === 'ui.action') {
    return [thinks('This is the preview: nothing reads the message.'), token('This is the preview. No model is running, '), token('so every message gets this answer.'), done('message-2')]
  }
  return []
}

// ── The routes ──

export type PreviewAsk = {
  method: string; path: string; query: URLSearchParams; body: unknown
  /** Who asks: a page on the CynCo PC, or a paired phone. */
  as: 'phone' | 'desk'
  now: Date; facts: TurnFacts
  /** The chat the invented engine holds. */
  project: BoundChat | null
}
export type PreviewAnswer = { status: number; body?: unknown; bytes?: Uint8Array; type?: string }

type Route = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** `:name` is one segment, `:name*` the rest. */
  path: string
  /** Where the shape of the answer was read. */
  from: string
  /** An address of this route that has content, and the body it is asked with. */
  sample: string
  body?: unknown
  /** What a phone is answered instead: the engine's own words for `403`, or its 401 for a route that wants the management token. */
  phone?: string | 401
  answer: (a: PreviewAsk, p: Record<string, string>) => PreviewAnswer
}

const ok = (body: unknown, status = 200): PreviewAnswer => ({ status, body })
const no = (status: number, error: string): PreviewAnswer => ({ status, body: { error } })
const field = (a: PreviewAsk, name: string): unknown => (a.body && typeof a.body === 'object' ? (a.body as Record<string, unknown>)[name] : undefined)
const text = (v: unknown, otherwise: string): string => (typeof v === 'string' && v.trim() ? v.trim() : otherwise)

// Projects (engine/projects/api.ts)

const inProject = (then: (p: Project, a: PreviewAsk, at: Record<string, string>) => PreviewAnswer): Route['answer'] => (a, at) => {
  const slug = at.slug ?? ''
  if (!/^[a-z0-9-]{1,64}$/.test(slug)) return no(400, 'bad slug')
  return Object.hasOwn(PROJECTS, slug) ? then(PROJECTS[slug]!, a, at) : no(404, 'no such project')
}
const metaOf = (slug: string, p: Project, now: Date): ProjectMeta => ({ schema: 1, slug, name: p.name, description: p.description, tags: p.tags, createdAt: ago(now, p.createdAgo) })
const listed = (slug: string, p: Project, now: Date): RegistryEntry & { drafts: number } => {
  const { schema: _schema, ...meta } = metaOf(slug, p, now)
  return { ...meta, lastOpenedAt: ago(now, p.openedAgo), path: `${HOME}/${slug}`, drafts: p.drafts.length }
}
const stem = (name: string): string => name.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '') || 'note.md'
const ingested = (slug: string, filePath: string, kind: 'knowledge' | 'artifact') => ({ slug, filePath, kind, indexed: true, chunks: 2 })

function found(slug: string | null, q: string): PreviewAnswer {
  if (!q.trim()) return no(400, 'q is required')
  const hits: SearchResult['hits'] = [
    { slug: 'garden-plan', projectName: 'Garden plan', filePath: 'knowledge/soil-notes.md', kind: 'knowledge', heading: 'Compost', ordinal: 1, passage: 'Clay over chalk. Add 100 mm of compost before planting, and gravel under each bed.', score: 0.031 },
    { slug: 'garden-plan', projectName: 'Garden plan', filePath: `chats/${BEDS_CHAT}`, kind: 'chat', heading: 'Raised bed layout for the north fence', ordinal: 0, passage: 'Two beds of 2.4 m by 1.2 m fit, with the path between them.', score: 0.028 },
    { slug: 'kitchen-shelves', projectName: 'Kitchen shelves', filePath: 'knowledge/wall-sketch.md', kind: 'knowledge', heading: 'Studs', ordinal: 0, passage: 'Studs every 40 cm, the first one 12 cm from the window.', score: 0.016 },
  ]
  const body: SearchResult = { hits: hits.filter(h => slug === null || h.slug === slug), skipped: [], mode: 'hybrid' }
  return ok(body)
}

/** The feeder tray: a floor and a back wall, each a box of twelve triangles. `numbered` writes the part numbers, as the parts mesh has them. */
const TRAY: { min: [number, number, number]; max: [number, number, number] }[] = [{ min: [0, 0, 0], max: [160, 120, 4] }, { min: [0, 116, 4], max: [160, 120, 44] }]
function trayStl(numbered: boolean): Uint8Array {
  const faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]
  const out = new DataView(new ArrayBuffer(84 + TRAY.length * faces.length * 50))
  out.setUint32(80, TRAY.length * faces.length, true)
  let at = 84
  TRAY.forEach((b, part) => {
    const corner = (i: number): number[] => [[0, 3, 4, 7].includes(i) ? b.min[0] : b.max[0], [0, 1, 4, 5].includes(i) ? b.min[1] : b.max[1], i < 4 ? b.min[2] : b.max[2]]
    for (const f of faces) {
      const [p, q, r] = f.map(corner) as [number[], number[], number[]]
      const u = q.map((v, i) => v - p[i]!), w = r.map((v, i) => v - p[i]!)
      const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!]
      const size = Math.hypot(...n)
      ;[...n.map(v => v / size), ...p, ...q, ...r].forEach((v, i) => out.setFloat32(at + i * 4, v, true))
      out.setUint16(at + 48, numbered ? part + 1 : 0, true)
      at += 50
    }
  })
  return new Uint8Array(out.buffer)
}

function trayView(now: Date): { parts: PartsInfo; mesh: string; current: boolean; sha256: string | null; edits: EditsView | null } {
  const sha256 = hex('ab12', 64)
  return {
    parts: {
      schema: 1, source: 'models/feeder-tray/feeder-tray.scad', sourceSha256: sha256,
      statements: [
        { line: 6, ord: 0, text: 'cube([160, 120, 4]);', module: 'tray', parts: 1 },
        { line: 9, ord: 0, text: 'translate([0, 116, 4]) cube([160, 4, 40]);', module: 'tray', parts: 1 },
      ],
      parts: TRAY.map((b, i) => ({ id: i + 1, what: 'cube', cutter: false, own: i, targets: [i], within: [i], triangles: 12, min: b.min, max: b.max, hinge: null, frame: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], corners: null })),
      untraced: 0, disabled: [{ line: 12, ord: 0, text: '*cylinder(h = 4, d = 6);', module: 'tray' }],
    },
    mesh: 'models/feeder-tray/feeder-tray.parts.stl', current: true, sha256,
    edits: { id: 'e1e1e1e1', at: ago(now, 5 * DAY), rows: ['Move part 2 by 0, 2, 0 mm'], open: false,
      outcome: { verdicts: [{ target: 2, state: 'landed', error: 0.1, detail: '' }, { target: 1, state: 'missed', error: 3, detail: 'it is 3.0 mm from where it was put' }], cameAlong: [], gone: [], print: ['one overhang over 45 degrees'], printFiles: [] }, undo: { label: 'Undo last apply (10:20, 1 change)' } },
  }
}
const aModel = (then: Route['answer']): Route['answer'] => (a, at) => {
  const model = a.method === 'GET' ? a.query.get('model') : field(a, 'model')
  if (at.slug === 'bird-feeder' && model === MODEL_STL) return then(a, at)
  return no(404, 'this model has no parts list (it was built before parts were traced, it is a mesh without a design, or the trace did not work: build it again and read what MakeModel says)')
}

const P = '/api/projects/:slug'
const PROJECT_ROUTES: Route[] = [
  { method: 'GET', path: '/api/projects', from: 'listProjects', sample: '/api/projects', answer: a => ok({ projects: Object.entries(PROJECTS).map(([slug, p]) => listed(slug, p, a.now)), rebuilt: false }) },
  // Opened at once by the page that made it, so the answer names a project that is there.
  { method: 'POST', path: '/api/projects', from: 'createProjectApi', sample: '/api/projects', body: { name: 'Garden plan' }, answer: a => ok({ ...metaOf('garden-plan', PROJECTS['garden-plan']!, a.now), name: text(field(a, 'name'), 'Garden plan') }, 201) },
  { method: 'GET', path: '/api/project-search', from: 'searchApi', sample: '/api/project-search?q=compost', answer: a => found(null, a.query.get('q') ?? '') },
  {
    method: 'GET', path: P, from: 'getProjectApi', sample: '/api/projects/garden-plan',
    answer: inProject((p, a, at) => ok({
      ...metaOf(at.slug!, p, a.now), instructions: p.instructions, plan: p.plan,
      counts: { knowledge: Object.keys(p.knowledge).length, artifacts: Object.keys(p.artifacts).length, chats: p.chats.length },
      journal: p.journal.map((j, i) => ({ at: ago(a.now, (i + 1) * 20 * HOUR), ...j })),
    })),
  },
  { method: 'PATCH', path: P, from: 'patchProjectApi', sample: '/api/projects/garden-plan', body: { instructions: 'x' }, answer: inProject((p, a, at) => ok({ ...metaOf(at.slug!, p, a.now), instructions: typeof field(a, 'instructions') === 'string' ? field(a, 'instructions') : p.instructions })) },
  { method: 'GET', path: `${P}/search`, from: 'searchApi', sample: '/api/projects/garden-plan/search?q=compost', answer: inProject((_p, a, at) => found(at.slug!, a.query.get('q') ?? '')) },
  { method: 'POST', path: `${P}/rescan`, from: 'rescanApi', sample: '/api/projects/garden-plan/rescan', answer: inProject(p => ok({ state: 'started', files: Object.keys(p.knowledge).length + Object.keys(p.artifacts).length, done: 0 }, 202)) },
  { method: 'GET', path: `${P}/knowledge`, from: 'listKnowledgeApi', sample: '/api/projects/garden-plan/knowledge', answer: inProject(p => ok({ files: p.knowledge })) },
  {
    method: 'POST', path: `${P}/knowledge`, from: 'addKnowledgeApi', sample: '/api/projects/garden-plan/knowledge', body: { name: 'note.md', text: 'x' },
    answer: inProject((_p, a, at) => { const name = stem(text(field(a, 'name'), 'note.md')); return ok({ name, ...file('pasted', a.now.toISOString(), 2), event: ingested(at.slug!, `knowledge/${name}`, 'knowledge') }, 201) }),
  },
  { method: 'DELETE', path: `${P}/knowledge/:name`, from: 'removeKnowledgeApi', sample: '/api/projects/garden-plan/knowledge/soil-notes.md', answer: inProject((p, _a, at) => (Object.hasOwn(p.knowledge, at.name!) ? ok({ removed: at.name }) : no(404, 'no such knowledge file'))) },
  { method: 'GET', path: `${P}/artifacts`, from: 'listArtifactsApi', sample: '/api/projects/garden-plan/artifacts', answer: inProject(p => ok({ files: p.artifacts })) },
  {
    method: 'POST', path: `${P}/artifacts/:name/promote`, from: 'promoteArtifactApi', sample: '/api/projects/garden-plan/artifacts/board-list.csv/promote',
    answer: inProject((p, _a, at) => (Object.hasOwn(p.artifacts, at.name!) ? ok({ promoted: at.name, event: ingested(at.slug!, `knowledge/${at.name}`, 'knowledge') }) : no(404, 'no such artifact'))),
  },
  { method: 'GET', path: `${P}/inbox`, from: 'listInboxApi', sample: '/api/projects/garden-plan/inbox', answer: inProject(p => ok({ drafts: p.drafts.map(({ text: _text, ...d }): DraftSummary => d), full: false })) },
  {
    method: 'GET', path: `${P}/inbox/:name`, from: 'getDraftApi', sample: '/api/projects/garden-plan/inbox/seed-prices.md',
    answer: inProject((p, _a, at) => { const d = p.drafts.find(x => x.name === at.name); return d ? ok({ name: d.name, text: d.text, truncated: false }) : no(404, 'no such draft') }),
  },
  {
    method: 'POST', path: `${P}/inbox/:name/accept`, from: 'acceptDraftApi', sample: '/api/projects/garden-plan/inbox/seed-prices.md/accept',
    answer: inProject((p, _a, at) => (p.drafts.some(d => d.name === at.name) ? ok({ accepted: at.name, artifact: at.name, event: ingested(at.slug!, `artifacts/${at.name}`, 'artifact') }) : no(404, 'no such draft'))),
  },
  { method: 'DELETE', path: `${P}/inbox/:name`, from: 'discardDraftApi', sample: '/api/projects/garden-plan/inbox/seed-prices.md', answer: inProject((p, _a, at) => (p.drafts.some(d => d.name === at.name) ? ok({ discarded: at.name }) : no(404, 'no such draft'))) },
  { method: 'GET', path: `${P}/chats`, from: 'listChatsApi', sample: '/api/projects/garden-plan/chats', answer: inProject((p, a) => ok({ chats: p.chats.map(c => ({ file: c.file, title: c.title, createdAt: ago(a.now, c.createdAgo), messages: c.messages.length })) })) },
  {
    method: 'GET', path: `${P}/chats/:name`, from: 'getChatApi', sample: `/api/projects/garden-plan/chats/${BEDS_CHAT}`,
    answer: inProject((p, a, at) => {
      const c = p.chats.find(x => x.file === at.name)
      return c ? ok({ header: { kind: 'chat', title: c.title, createdAt: ago(a.now, c.createdAgo), projectSlug: at.slug }, messages: c.messages }) : no(404, 'no such chat')
    }),
  },
  {
    method: 'PATCH', path: `${P}/chats/:name`, from: 'renameChatApi', sample: `/api/projects/garden-plan/chats/${BEDS_CHAT}`, body: { title: 'Beds' },
    answer: inProject((p, a, at) => {
      const title = text(field(a, 'title'), '')
      if (!title) return no(400, 'title is required')
      return p.chats.some(c => c.file === at.name) ? ok({ file: at.name, title }) : no(404, 'no such chat')
    }),
  },
  {
    method: 'GET', path: `${P}/images/:name`, from: 'servedImage', sample: `/api/projects/kitchen-shelves/images/${PICTURE_KEY}.json`,
    answer: inProject((_p, a, at) => {
      if (at.slug === 'kitchen-shelves' && at.name === `${PICTURE_KEY}.png`) return { status: 200, bytes: new Uint8Array(appIconPng(512)), type: 'image/png' }
      if (at.slug !== 'kitchen-shelves' || at.name !== `${PICTURE_KEY}.json`) return no(404, 'no such image')
      return ok({ status: 'done', w: 512, h: 512, prompt: SHELF_PICTURE.elements.picture!.props!.prompt, alt: 'Three oak shelves', checkpoint: 'sample-painter', seed: 7, finishedAt: ago(a.now, 4 * DAY) })
    }),
  },
  {
    method: 'GET', path: `${P}/files/:path*`, from: 'servedProjectFile', sample: `/api/projects/bird-feeder/files/${MODEL_STL}`,
    answer: inProject((_p, a, at) => {
      const numbered = at.path === trayView(a.now).mesh
      return at.slug === 'bird-feeder' && (numbered || at.path === MODEL_STL) ? { status: 200, bytes: trayStl(numbered), type: 'model/stl' } : no(404, 'no such file')
    }),
  },
  { method: 'GET', path: `${P}/models/parts`, from: 'modelPartsApi', sample: `/api/projects/bird-feeder/models/parts?model=${MODEL_STL}`, answer: aModel(a => ok(trayView(a.now))) },
  {
    method: 'POST', path: `${P}/models/part`, from: 'switchPartApi', sample: '/api/projects/bird-feeder/models/part', body: { model: MODEL_STL, line: 9, ord: 0, on: false },
    answer: aModel(a => {
      const view = trayView(a.now), line = field(a, 'line')
      const s = [...view.parts.statements, ...view.parts.disabled].find(x => x.line === line)
      return s ? ok({ ok: true, on: field(a, 'on') === true, line: s.line, statement: s.text, text: 'This is the preview: nothing was built.', view }) : no(400, 'line, ord and on are required')
    }),
  },
  { method: 'POST', path: `${P}/models/edits`, from: 'applyEditsApi', sample: '/api/projects/bird-feeder/models/edits', body: { model: MODEL_STL }, answer: aModel(() => ok({ ok: true, id: 'e2e2e2e2', echo: 'Applied in the 3D view: this is the preview, nothing was built.' })) },
  { method: 'POST', path: `${P}/models/undo-edits`, from: 'undoEditsApi', sample: '/api/projects/bird-feeder/models/undo-edits', body: { model: MODEL_STL }, answer: aModel(a => ok({ ok: true, id: 'e1e1e1e1', text: 'This is the preview: nothing was built.', view: trayView(a.now) })) },
]

// The model, the notices, the apps, the missions

const SERVING: ServingModel = { profile: 'daily', model: MODEL, contextLength: CONTEXT }
const row = (r: Pick<ModelRow, 'profile' | 'model'> & Partial<ModelRow>): ModelRow =>
  ({ provider: 'llama-cpp', contextLength: CONTEXT, build: 'b1000', contextNative: 262_144, qualified: null, notQualified: null, unusable: null, serving: false, ...r })
const modelRows = (now: Date): ModelRow[] => [
  row({ profile: 'daily', model: MODEL, serving: true, qualified: { at: ago(now, 30 * DAY), build: 'b1000', tokPerSec: 142.5 } }),
  row({ profile: 'long-documents', model: 'sample-27b-q5.gguf', contextLength: 262_144, qualified: { at: ago(now, 28 * DAY), build: 'b1000', tokPerSec: 48.7 } }),
  row({ profile: 'small', model: 'sample-8b-q8.gguf', contextLength: 65_536, notQualified: 'it has not been measured on this PC' }),
  row({ profile: 'old', model: 'sample-12b.gguf', build: null, contextNative: null, notQualified: 'it has no descriptor', unusable: 'its file is not in the models folder' }),
]

const notices = (now: Date): NoticeList => ({
  open: 2, olderClosed: 0, errors: [],
  notices: [
    {
      id: 'build-b1010', from: 'build check', title: 'A newer build of the model server is out: b1010', at: ago(now, 3 * HOUR), firstAt: ago(now, 3 * HOUR),
      body: 'You run b1000, ten builds behind.\n\nWhat changed for you:\n- a model with a long context loads faster\n- one fix to how a stopped request is ended',
      question: { text: 'Install it tonight?', answers: [{ id: 'yes', label: 'Yes, tonight' }, { id: 'no', label: 'Not this one' }] }, closed: null,
    },
    { id: 'backup-one-night', from: 'nightly backup', title: 'Last night\'s backup left one folder out', at: ago(now, 9 * HOUR), firstAt: ago(now, 33 * HOUR), body: 'The folder with the garden photos could not be read. Everything else was copied.', closed: null },
    {
      id: 'build-b1000', from: 'build check', title: 'A newer build of the model server is out: b1000', at: ago(now, 12 * DAY), firstAt: ago(now, 12 * DAY), body: 'You run b0990.',
      question: { text: 'Install it tonight?', answers: [{ id: 'yes', label: 'Yes, tonight' }, { id: 'no', label: 'Not this one' }] }, closed: { answer: 'yes', label: 'Yes, tonight', at: ago(now, 11 * DAY) },
    },
  ],
})

const APPS: AppsView = {
  port: 4081, ollama: { url: 'http://192.0.2.20:11434', manage: true },
  apps: [
    { id: 'recipe-box', name: 'Recipe box', kind: 'server', serves: 'its own model server, started by python serve.py', root: '/home/sample/code/recipe-box', manage: true, holdsGpu: false, holding: null, owed: true },
    { id: 'plant-labels', name: 'Plant labels', kind: 'ollama', serves: 'Ollama (sample-8b)', root: '/home/sample/code/plant-labels', manage: false, holdsGpu: true, holding: 'sample-8b in Ollama, 6.2 GB of GPU memory', owed: false },
  ],
}

const missions = (now: Date): MissionsView => ({
  paused: { paused: false, requestedAt: ago(now, 2 * DAY), by: 'dashboard' },
  missions: [
    {
      id: 'garden', goal: 'Watch the weather and the prices for the garden plan', cwd: `${HOME}/garden-plan`, orphans: [], scheduleStatus: 'ok',
      running: { triggerId: 'garden-seed-prices', since: ago(now, 4 * MIN), timeoutMs: 30 * MIN },
      triggers: [
        {
          id: 'garden-frost-watch', name: 'frost watch', kind: 'daily', at: '06:30', cadenceText: 'daily at 6:30 AM', enabled: true, overridden: [], timeoutMs: 20 * MIN, missedPolicy: 'run-once-on-startup', precheck: 'none',
          nextFire: ago(now, -20 * HOUR), nextFirePreview: false, lastRun: { ts: ago(now, 4 * HOUR), ok: true, kind: 'go', summary: 'Two nights below zero are forecast. The broad beans need a fleece on Thursday.' },
        },
        {
          id: 'garden-seed-prices', name: 'seed prices', kind: 'cron', cron: '0 8-20/4 * * *', cadenceText: 'every 4 hours, 8:00 AM to 8:00 PM', enabled: true, overridden: ['cron'], timeoutMs: 30 * MIN, missedPolicy: 'skip', precheck: 'none',
          nextFire: ago(now, -3 * HOUR), nextFirePreview: true, lastRun: { ts: ago(now, 5 * HOUR), ok: false, kind: 'fail', summary: 'The second shop did not answer within the time limit.' },
        },
      ],
    },
    {
      id: 'shelves', goal: 'Look for oak boards on offer', cwd: `${HOME}/kitchen-shelves`, orphans: [], scheduleStatus: 'absent', running: null,
      triggers: [{
        id: 'shelves-oak-offers', name: 'oak offers', kind: 'weekly', at: '09:00', day: 'sat', cadenceText: 'Saturdays at 9:00 AM', enabled: false, overridden: ['enabled'], timeoutMs: null, missedPolicy: 'skip', precheck: 'none',
        nextFire: ago(now, -4 * DAY), nextFirePreview: false, lastRun: { ts: ago(now, 3 * DAY), ok: true, kind: 'skip', summary: 'precheck skipped: no new offers' },
      }],
    },
  ],
})

const away = (now: Date): AwayRun[] => missions(now).missions
  .flatMap(m => m.triggers.flatMap(t => (t.lastRun ? [{ ts: t.lastRun.ts, mission: m.id, triggerId: t.id, ok: t.lastRun.ok, summary: t.lastRun.summary }] : [])))
  .sort((a, b) => b.ts.localeCompare(a.ts))

const CAMPAIGN = 'seed-catalog-search'
const ledgerRow = (now: Date, n: number, r: Partial<MissionRow>): MissionRow => ({
  missionId: `sample-mission-${n}`, campaignId: CAMPAIGN, campaignFrom: 'ledger', campaignLink: CAMPAIGN, cwd: CODE, briefFile: `briefs/search-wave-${n}.md`, marker: `Search: wave ${n}`, markerSeen: true,
  dispatchedAt: ago(now, (5 - n) * DAY), durationS: 3600 + n * 410, outcome: 'landed', verified: true, check: { command: 'npm test', result: 'exit 0', tail: '42 passed' }, exitReason: 'marker',
  commitRange: { base: hex('1a2b3c4', 40), head: hex('5d6e7f8', 40) }, turns: 80 + n, graderProbes: { total: 9, probes: 9, uninspectable: 0 }, ledger: `missions-sample.jsonl:${n}`, ...r,
})
function missionHistory(a: PreviewAsk): MissionHistoryPage {
  const all = [
    ledgerRow(a.now, 4, { outcome: 'failed', verified: false, markerSeen: false, exitReason: 'timeout', check: { command: 'npm test', result: 'timed out', tail: '' } }),
    ledgerRow(a.now, 3, {}),
    ledgerRow(a.now, 2, { campaignId: null, campaignFrom: null, campaignLink: null, check: null, verified: null, graderProbes: null, briefFile: 'briefs/tidy-the-labels.md', marker: 'Labels tidied' }),
    ledgerRow(a.now, 1, { campaignFrom: 'waves', verified: false, check: { command: 'npm test', result: 'exit 1', tail: '3 failed, 39 passed' } }),
  ]
  const campaign = a.query.get('campaign') || null
  const mine = campaign === null ? all : all.filter(r => (campaign === 'none' ? r.campaignId === null : r.campaignId === campaign))
  const offset = Number(a.query.get('offset')) || 0, limit = Number(a.query.get('limit')) || 25
  return { total: mine.length, offset, limit, campaign, groups: [{ campaignId: CAMPAIGN, count: 3 }, { campaignId: null, count: 1 }], missions: mine.slice(offset, offset + limit), errors: [] }
}

/** One campaign, as `readCampaignSummary` reduces its files, and the pool over it (`pooledScoreboard`, scripts/cynco-scoreboard.mjs). */
function campaigns(now: Date) {
  const fixed = { value: 3.5, landedWaves: 2, fixed: 7, graded: 2, known: 2, unknown: 0, reason: null }
  const human = { value: 0.5, notes: 1, humanDecisions: 0, refusals: 0, reseals: 0, adopted: 0, reason: null }
  const wave = (n: number, start: number, end: number, verified: boolean) => ({
    wave: n, decision: { kind: 'continue', why: `${end} gate lines still fail` }, posiwid: { verdict: 'aligned', divergence: 0.1 },
    governancePosiwid: { verdict: 'aligned', onsetWave: null, v2: { verdict: 'aligned', stated: { earned: 2, total: 11 } } },
    progress: {
      startFails: start, decisions: { R1: { n: 3, fired: 1, firedAt: [0.6] } },
      readings: [{ elapsedFraction: 0.3, fails: start - 1, sha7: '1a2b3c4', fault: null }, { elapsedFraction: 0.8, fails: end, sha7: '5d6e7f8', fault: null }],
    },
    autopoiesis: { isAutopoietic: false, missing: ['boundary'] }, verified,
  })
  const failing = ['S1.filter: FAIL the filter ignores the month', 'S1.empty: FAIL an empty search shows no message']
  return {
    active: null,
    campaigns: [{
      id: CAMPAIGN, waveCount: 2, budgetWaves: 6, spec: { path: `${CODE}/briefs/${CAMPAIGN}.campaign.json`, from: 'state' as const, missing: null },
      home: { repo: CODE, heldoutFamily: 'search', briefsDir: `${CODE}/briefs`, roadmap: `${CODE}/briefs/roadmap.json` }, roadmapLine: { id: CAMPAIGN, name: 'Search in the seed catalog', status: 'open' },
      lastDecision: { kind: 'continue', why: '2 gate lines still fail' }, lastFails: failing,
      pendingProposals: [{ name: 'invariants/editGapCap', currentValue: 40, newValue: 60, max: 80, approveCommand: `bun scripts/cynco-campaign.mjs ${CODE}/briefs/${CAMPAIGN}.campaign.json --approve-proposal invariants/editGapCap`, type: 'invariant', decidedBy: null }],
      ideationAuthority: 0.25, invariantOverrides: { editGapCap: 40 }, waves: [wave(1, 9, 5, true), wave(2, 5, 2, false)],
      governancePosiwid: { verdict: 'aligned', onsetWave: null, v2: { verdict: 'aligned', stated: { earned: 2, total: 11 } } }, inFlight: null,
      authoring: { missionId: 'sample-mission-0', verified: true, sealedAt: ago(now, 6 * DAY), lastCheck: { ok: true, problems: [] } }, gateAuthorAuthority: 0.5,
      scoreboard: { wave: 2, passRatePerGpuHour: null, passRatePerGpuHourIsLowerBound: false, wavesPerCampaign: null, gateLinesFixedPerLandedWave: fixed, humanInterventionsPerWave: human, perRulePrecision: { predictive: 2, total: 11 }, unmeasured: ['passRatePerGpuHour: the campaign has not decided yet'] },
    }],
    roadmap: [{ id: CAMPAIGN, name: 'Search in the seed catalog', status: 'open' }, { id: 'labels', name: 'Printed labels', status: 'planned' }],
    pooled: {
      campaigns: 1, decided: 0, waves: 2, gpuHours: 2.3, gpuHoursUpperBound: [], passRatePerGpuHour: null, passRatePerGpuHourIsLowerBound: false, wavesPerCampaign: null, gateLinesFixedPerLandedWave: fixed, humanInterventionsPerWave: human,
      supervisionDollars: null, supervisionDollarsPerWave: null, excluded: [], unmeasured: ['passRatePerGpuHour: no runner-driven campaign has decided yet'],
    },
  }
}

// The windows, the learning loop, the phones

function windowsView(now: Date, local: boolean): WindowsView {
  const window = (w: Omit<WindowRow, 'title' | 'detail'>, title: string, detail: string): WindowRow => ({ ...w, title: local ? title : '', ...(local ? { detail } : {}) })
  const service = (name: string, what: string, over: Partial<WindowsView['services'][number]> = {}): WindowsView['services'][number] => ({
    name, owner: 'CynCo', for: what, state: 'running', since: ago(now, 2 * DAY), remote: false, ends: `the ${name} and what it runs`, running: '', window: null, opensWindow: null, canStop: true, canStart: false, hasLog: true, ...over,
  })
  return {
    takenAt: now.toISOString(), canControl: local, controlNote: null,
    services: [
      service('engine', 'Answers this page and the phone, and runs the chat model', { running: 'llama-server.exe', ends: 'the engine, and this page with it. Running under it now, and ended with it: llama-server.exe' }),
      service('embed', 'Turns text into numbers for the search in your projects'),
      service('daemon', 'Runs the missions on their schedule', {
        opensWindow: 'Its task still opens a terminal window when it starts. To correct it: scripts\\cynco-services.ps1 register daemon, then stop and start it.',
        window: window({ hwnd: 1001, target: { pid: 4100, started: ago(now, 2 * DAY) }, whose: 'CynCo', what: 'The daemon', startedBy: 'Task Scheduler', since: ago(now, 2 * DAY), host: 'Console window', state: 'minimized', ends: 'the daemon and what it runs', service: 'daemon' }, 'CynCo daemon', 'cmd.exe /c run-daemon.cmd'),
      }),
      service('watch', 'Tells the mini PC how this PC is', { state: 'stopped', since: null, canStop: false, canStart: true }),
      service('ntfy', 'Carries CynCo\'s messages to the phone; it runs on the mini PC', { owner: 'the doorman', state: 'up', since: null, remote: true, canStop: false, hasLog: false, ends: '' }),
    ],
    windows: [
      window({ hwnd: 1002, target: { pid: 4200, started: ago(now, 3 * HOUR) }, whose: 'seed-catalog', what: 'PowerShell', startedBy: 'You, from the desktop', since: ago(now, 3 * HOUR), host: 'Windows Terminal', state: 'open', ends: 'the programs in it: powershell.exe, node.exe', service: null }, 'npm run dev', 'powershell.exe -NoLogo'),
      window({ hwnd: 1003, target: null, whose: 'Not attributed', what: 'The programs in it could not be read: it may run as administrator', startedBy: 'Not known', since: ago(now, 5 * HOUR), host: 'Console window', state: 'hidden', ends: 'Not known: the programs in it could not be read', service: null }, '', ''),
    ],
    background: [{ whose: 'CynCo', consoles: 3, programs: 'bun.exe (2), llama-server.exe' }, { whose: 'CynCo nightly backup', consoles: 1, programs: 'cmd.exe, robocopy.exe' }],
    unreadable: ['sample-driver.exe'], errors: [], backup: 'Nightly backup: last night all four folders were copied.',
  }
}

const LEARNED = { key: 'compaction-v2', sha256: hex('c0de', 64) }
const learning = (now: Date): LearningView => ({
  mode: 'observe', scopes: ['project:garden-plan', 'project:kitchen-shelves'], excluded: ['project:bird-feeder'], keepsText: true, nightPolicy: { recipes: ['compaction'], unknown: [], why: null },
  episodes: { total: 48, unreadable: 0, orphanOutcomes: 1, groups: [{ scope: 'project:garden-plan', operation: 'compaction', n: 31, passed: 22, failed: 4, unknown: 5 }, { scope: 'project:kitchen-shelves', operation: 'compaction', n: 17, passed: 9, failed: 2, unknown: 6 }] },
  revision: 5,
  candidates: [
    { ...LEARNED, specialist: 'compaction', scope: 'project:garden-plan', state: 'recommended', generation: null, parent: 'sample-35b', last: { to: 'recommended', at: now.getTime() - 8 * HOUR, by: 'learning', why: 'better than the base model on 24 of 30 held-out decisions' } },
    { key: 'compaction-v1', sha256: hex('beef', 64), specialist: 'compaction', scope: 'project:garden-plan', state: 'resident', generation: 'server-12', parent: 'sample-35b', last: { to: 'resident', at: now.getTime() - 6 * DAY, by: 'server', why: 'the model server holds this file' } },
  ],
  routes: [{ specialist: 'compaction', key: 'compaction-v1', since: now.getTime() - 6 * DAY }],
  lastNight: { night: ago(now, 10 * HOUR).slice(0, 10), jobs: [{ recipe: 'compaction', status: 'trained', why: null, seconds: 1840 }] }, errors: [],
})
const learningBody = (a: PreviewAsk) => ({ available: true, canControl: a.as === 'desk', held: null, ...learning(a.now) })

const LISTENERS = [{ host: '127.0.0.1', port: 4161, bound: true, primary: true }, { host: '192.0.2.10', port: 4161, bound: true, primary: false }]
const pairing = { code: '123456', lockedForMs: 0, listeners: LISTENERS, proxy: { host: '127.0.0.1', port: 4443, bound: true } }
const devices = (now: Date): DeviceSummary[] => [
  { name: 'device-0a1b2c3d', label: 'Phone', createdAt: ago(now, 20 * DAY), lastSeenAt: ago(now, 2 * MIN), expiresAt: ago(now, -30 * DAY) },
  { name: 'device-4e5f6a7b', label: 'Tablet', createdAt: ago(now, 18 * DAY), lastSeenAt: ago(now, 6 * DAY), expiresAt: ago(now, -24 * DAY) },
]

// Governance, history, thinking

const report = (): GovernanceReport => ({
  status: 'healthy', varietyBalance: 'balanced', varietyRatio: 1.12, varietyWindowed: 6, taskError: 0.5, errorTrend: 'falling', fingerprintAlarm: null, infoGain: 0.33, progressRate: 0.12, explorationState: null,
  s3s4Balance: 'balanced', algedonicAlerts: 1, algedonicAlertsTotal: 4, slaViolations: 0, productivity: 0.86, metasystem: governance.metasystem ?? null, signalsVersion: 2, stuckTurns: 0, consecutiveUnstable: 0,
  modelLatencyTrend: 'stable', toolSuccessRate: 0.94, agreementRatio: 0.9, observerDivergence: 0.05, axiomHealth: governance.axiomHealth!, recentToolNames: ['Read', 'Grep', 'Bash'],
  predictions: { open: 2, completed: 79, stats: PREDICTIONS }, s4: S4, heterarchy: { context: 'normal', commander: 'S3', shifted: false }, tokPerSec: 142.5,
})

/** The text of `ContractState.getStatus` (engine/tools/contract.ts), which the page reads line by line. */
const CONTRACT = [
  'Contract: A list of boards for two raised beds', 'Source: inferred by the engine from the request — approximate.', 'Brief: Count the boards and the soil for both beds, and write the list down.', 'Enforcement rounds: 0', '',
  '  0. [PASS] The board sizes were read from the notes — timber-sizes.pdf', '  1. [PASS] The count covers both beds', '  2. [FAIL] The list is written to artifacts/board-list.csv', '  3. [    ] The soil is given in cubic metres', '',
  'Summary: 2 passed, 1 failed, 0 skipped, 1 pending', 'Complete: NO',
].join('\n')

const condition = (name: string, isOk: boolean, actual: number, required: string, reason?: string): ReadinessCondition =>
  ({ name, ok: isOk, actual, display: Number.isInteger(actual) ? String(actual) : actual.toFixed(3), required, ...(reason ? { reason } : {}) })

const SESSIONS: (Omit<SessionRecord, 'outcome'> & { outcome: SessionRecord['outcome'] | 'running' | 'unrecorded' })[] = [
  { sessionId: '4c4f0a7e-sample', outcome: 'running', configIndex: 0, strategy: '', toolSuccessRate: 0.94, stuckTurns: 1, totalTurns: 18, filesChanged: 0 },
  { sessionId: '3c4f0a7e-sample', outcome: 'viable', configIndex: 2, strategy: 'steady', toolSuccessRate: 0.97, stuckTurns: 0, totalTurns: 24, filesChanged: 5 },
  { sessionId: '2c4f0a7e-sample', outcome: 'marginal', configIndex: 1, strategy: 'explore', toolSuccessRate: 0.81, stuckTurns: 4, totalTurns: 40, filesChanged: 2 },
  { sessionId: '1c4f0a7e-sample', outcome: 'non-viable', configIndex: 0, strategy: 'steady', toolSuccessRate: 0.55, stuckTurns: 9, totalTurns: 12, filesChanged: 0 },
]
const known = (id: string | undefined): boolean => SESSIONS.some(s => s.sessionId === id)
/** `SESSION_ID_RE` of the server. */
const badSession = (id: string): boolean => !/^[\w.-]+$/.test(id)

const measurements = (sessionId: string): MeasurementRecord[] => Array.from({ length: 24 }, (_, turn) => ({
  sessionId, turn, toolErrorRate: Math.max(0, 0.12 + 0.12 * Math.sin(turn / 2)), contextUtilization: Math.min(0.8, 0.05 + turn * 0.03), stuckTurns: turn > 9 && turn < 14 ? turn - 9 : 0, tokenEfficiency: 0.6, s4Composite: 0.7,
  cost: { prefillTokens: 1200, cachedTokens: 9000, decodeTokens: 310, prefillMs: 420, decodeMs: 2200, wallMs: 2900, slot: 0, draftTokens: null, draftAcceptedTokens: null, source: 'timings' } as MeasurementRecord['cost'],
}))

const thinking = (now: Date): TurnThinkingRecord[] => [1, 2, 3].map(turn => ({
  turn, ts: now.getTime() - (4 - turn) * 3 * MIN, tokenCount: 180 + turn * 60, durationMs: 1900 + turn * 300,
  text: ['The fence is 7.3 m long. Two beds of 2.4 m leave 2.5 m for the path and both ends.', 'Beans and spinach both stand a cold spring, so they can go first.', 'Two beds, two boards high: eight long sides and eight short ones.'][turn - 1]!,
  entropy: { thinking: { mean: 0.52, max: 2.4, spikeCount: 3, n: 240 }, output: { mean: 0.31, max: 1.8, spikeCount: 1, n: 120 }, tool: null },
}))

/** What `POST /config/*` answers when every value was taken. */
const applied = (path: string, handler: string, body: Record<string, unknown>): Route =>
  ({ method: 'POST', path, from: handler, sample: path, body, phone: 401, answer: a => ok({ applied: a.body ?? {}, errors: [] }) })

export const PREVIEW_ROUTES: Route[] = [
  {
    method: 'GET', path: '/api/session', from: 'DashboardServer.getSession, with getSessionInfo of engine/main.ts', sample: '/api/session',
    answer: a => ok({
      model: MODEL, contextLength: CONTEXT, tier: 'advanced', projectPath: a.project ? `${HOME}/${a.project.slug}` : CODE, profile: 'daily', modelState: 'warm', busy: null, activity: a.facts.processing ? [{ kind: 'turn', since: a.now.getTime() - 9000 }] : [],
      brain: true, lens: true, processing: a.facts.processing, toolCalls: a.facts.toolCalls, turns: a.project ? 3 : 0, contextUsed: a.project ? 18_240 : null, project: a.project, pending: a.facts.pending, modelSilence: null,
      integrity: { state: 'clear', summary: 'no integrity latch' }, toolRouting: false,
    }),
  },
  { method: 'GET', path: '/api/governance', from: 'getGovernance (CyberneticsGovernance.getReport)', sample: '/api/governance', answer: () => ok(report()) },
  { method: 'GET', path: '/api/predictions', from: 'getPredictions (PredictionTracker.getStatistics)', sample: '/api/predictions', answer: () => ok(PREDICTIONS) },
  { method: 'GET', path: '/api/contracts', from: 'getContracts (null in a project chat, which makes no contract)', sample: '/api/contracts', answer: a => ok(a.project ? null : { active: true, status: CONTRACT, complete: false, pending: 1, failed: 1, enforcementEnabled: true }) },
  { method: 'GET', path: '/api/params', from: 'getParams (the engine\'s own table and defaults)', sample: '/api/params', answer: () => ok(exportParamMetadata()) },
  {
    method: 'GET', path: '/api/history', from: 'getHistory (the events stream of AuditLogger.log, engine/main.ts)', sample: '/api/history',
    answer: a => ok(PREVIEW_SCENES.idle.frames.filter(e => e.type === 'tool.start' || e.type === 'tool.complete').map(data => ({ ts: ago(a.now, HOUR), session_id: '3c4f0a7e-sample', project_id: 'garden-plan', type: data.type, data }))),
  },
  { method: 'GET', path: '/api/mission', from: 'getMission (an interactive engine)', sample: '/api/mission', answer: () => ok({ active: false }) },
  { method: 'GET', path: '/api/campaign', from: 'getCampaign, readCampaignSummary, pooledScoreboard', sample: '/api/campaign', answer: a => ok(campaigns(a.now)) },
  { method: 'GET', path: '/api/mission-history', from: 'MissionHistory.page', sample: '/api/mission-history?offset=0&limit=25', answer: a => ok(missionHistory(a)) },
  {
    method: 'GET', path: '/api/subsystems', from: 'the /api/subsystems case of server.ts', sample: '/api/subsystems',
    answer: () => ok({ grammar: { enabled: false, provider: 'llama-cpp' }, bestOfN: { enabled: false, count: 2, turnCap: 15 }, trajectory: { enabled: true, activeTaskId: 'task-beds' }, varietyControl: { enabled: true } }),
  },
  {
    method: 'GET', path: '/api/training', from: 'the /api/training case of server.ts, evaluateReadiness', sample: '/api/training',
    answer: () => ok({
      tasks: 212, turns: 3480, rewards: 190, usableExamples: 96, negativeExamples: 31, legacyExcluded: 12, avgReward: 0.71, targetExamples: 150, readyForSFT: false, progress: 0.64,
      conditions: [condition('usable examples', false, 96, '>= 150', 'have 96 usable examples, need 150 — 54 short'), condition('pairable negatives', true, 24, '>= 20'), condition('avg reward', true, 0.71, '< 0.9')],
    }),
  },
  { method: 'GET', path: '/api/sessions', from: 'getSessions (GovernanceDb)', sample: '/api/sessions', answer: () => ok(SESSIONS) },
  { method: 'GET', path: '/api/sessions/:id/measurements', from: 'getSessionMeasurements', sample: '/api/sessions/3c4f0a7e-sample/measurements', answer: (_a, p) => ok(known(p.id) ? measurements(p.id!) : []) },
  {
    method: 'GET', path: '/api/sessions/:id/transcript', from: 'getSessionTranscript', sample: '/api/sessions/3c4f0a7e-sample/transcript',
    answer: (_a, p) => (badSession(p.id!) ? no(400, 'invalid session id') : ok(known(p.id) ? PROJECTS['garden-plan']!.chats[0]!.messages.map(data => ({ type: 'message', data })) : [])),
  },
  { method: 'GET', path: '/api/thinking/sessions', from: 'ThinkingRecorder.listSessions', sample: '/api/thinking/sessions', answer: () => ok(SESSIONS.map(s => s.sessionId)) },
  {
    method: 'GET', path: '/api/thinking/turns', from: 'getThinkingTurns', sample: '/api/thinking/turns?session=4c4f0a7e-sample',
    answer: a => { const id = a.query.get('session') ?? ''; return badSession(id) ? no(400, 'invalid session id') : known(id) ? ok(thinking(a.now).map(({ text: _text, ...index }) => index)) : no(404, 'Not found') },
  },
  {
    method: 'GET', path: '/api/thinking', from: 'getThinkingTurn', sample: '/api/thinking?session=4c4f0a7e-sample&turn=2',
    answer: a => { const id = a.query.get('session') ?? ''; const t = thinking(a.now).find(x => String(x.turn) === a.query.get('turn')); return badSession(id) ? no(400, 'invalid session id') : known(id) && t ? ok(t) : no(404, 'Not found') },
  },
  { method: 'POST', path: '/api/brain/layer', from: 'the /api/brain/layer case of server.ts', sample: '/api/brain/layer', body: { layer: 24 }, phone: 401, answer: a => (Number.isInteger(field(a, 'layer')) ? ok({ ok: true }) : no(400, 'invalid layer')) },
  applied('/config/engine', 'postConfigEngine', { temperature: 0.7 }), applied('/config/governance', 'postConfigGovernance', {}),
  applied('/config/tools', 'postConfigTools', { toolRouting: true }), applied('/config/system', 'postConfigSystem', { ablation: false }),

  {
    method: 'GET', path: '/api/models', from: 'handleModels, modelRows', sample: '/api/models',
    answer: a => ok({ available: true, serving: SERVING, servedContext: CONTEXT, rows: modelRows(a.now), unprofiled: ['sample-3b'], canSwitch: a.as === 'desk' }),
  },
  {
    method: 'POST', path: '/api/models/switch', from: 'handleModels, switchModel', sample: '/api/models/switch', body: { profile: 'long-documents' }, phone: 'the model is switched on the CynCo PC only',
    answer: a => {
      const r = modelRows(a.now).find(x => x.profile === field(a, 'profile'))
      if (!r) return no(400, 'profile must be the name of a profile')
      const serving: ServingModel = { profile: r.profile, model: r.model!, contextLength: r.contextLength }
      const outcome: ModelSwitchOutcome = { kind: 'switched', ok: true, message: `Switched to ${r.model} (profile ${r.profile}, context ${r.contextLength!.toLocaleString('en-US')} tokens). The conversation is kept: the next message is answered by ${r.model}.`, serving }
      return ok(outcome)
    },
  },
  { method: 'GET', path: '/api/notices', from: 'handleNotices, listNotices', sample: '/api/notices', answer: a => ok({ canAnswer: a.as === 'desk', ...notices(a.now) }) },
  {
    method: 'POST', path: '/api/notices/:id/answer', from: 'handleNotices, answerNotice', sample: '/api/notices/build-b1010/answer', body: { answer: 'yes' }, phone: 'a notice is answered on the CynCo PC only',
    answer: (a, p) => (notices(a.now).notices.some(n => n.id === p.id) ? ok({ canAnswer: true, ...notices(a.now) }) : no(404, 'there is no such notice')),
  },
  { method: 'GET', path: '/api/apps', from: 'readAppsView', sample: '/api/apps', answer: () => ok(APPS) },
  { method: 'PUT', path: '/api/apps/:id', from: 'setAppManagedApi', sample: '/api/apps/recipe-box', body: { manage: false }, phone: 401, answer: (_a, p) => (APPS.apps.some(x => x.id === p.id) ? ok(APPS) : no(404, `no app named ${p.id}`)) },
  { method: 'GET', path: '/api/away', from: 'the /api/away case of server.ts, collectAwayRuns', sample: '/api/away', answer: a => ok({ runs: away(a.now) }) },
  { method: 'GET', path: '/api/missions', from: 'readMissionsView', sample: '/api/missions', answer: a => ok(missions(a.now)) },
  {
    method: 'PUT', path: '/api/missions/:mission/triggers/:trigger', from: 'patchTrigger', sample: '/api/missions/garden/triggers/garden-frost-watch', body: { enabled: false },
    answer: (a, p) => {
      const m = missions(a.now).missions.find(x => x.id === p.mission)
      const t = m?.triggers.find(x => x.id === p.trigger)
      if (!m || !t) return no(404, m ? `unknown trigger ${p.trigger}` : `unknown mission ${p.mission}`)
      const enabled = field(a, 'enabled')
      return ok(typeof enabled === 'boolean' ? { ...t, enabled } : t)
    },
  },
  { method: 'POST', path: '/api/daemon/pause', from: 'setPaused', sample: '/api/daemon/pause', body: { paused: true }, answer: a => (typeof field(a, 'paused') === 'boolean' ? ok({ paused: field(a, 'paused'), requestedAt: a.now.toISOString(), by: 'dashboard' }) : no(400, 'paused must be a boolean')) },
  { method: 'GET', path: '/api/windows', from: 'readWindowsView', sample: '/api/windows', answer: a => ok(windowsView(a.now, a.as === 'desk')) },
  {
    method: 'POST', path: '/api/windows/act', from: 'actOnWindowApi', sample: '/api/windows/act', body: { action: 'hide', hwnd: 1002, pid: 4200, started: '2026-01-15T07:00:00.000Z' }, phone: 'windows and services are controlled on the CynCo PC only',
    answer: a => ok({ ok: true, said: `Window ${String(field(a, 'hwnd'))}: this is the preview, nothing was done.`, ...windowsView(a.now, true) }),
  },
  {
    method: 'POST', path: '/api/windows/service', from: 'actOnServiceApi', sample: '/api/windows/service', body: { name: 'watch', action: 'start' }, phone: 'windows and services are controlled on the CynCo PC only',
    answer: a => (windowsView(a.now, true).services.some(s => s.name === field(a, 'name')) ? ok({ ok: true, said: `${String(field(a, 'name'))}: this is the preview, nothing was done.`, ...windowsView(a.now, true) }) : no(404, `no service named ${String(field(a, 'name'))}`)),
  },
  {
    method: 'GET', path: '/api/windows/log', from: 'serviceLogApi', sample: '/api/windows/log?service=daemon', phone: 'windows and services are controlled on the CynCo PC only',
    answer: a => {
      const s = windowsView(a.now, true).services.find(x => x.name === a.query.get('service'))
      if (!s) return no(404, `no service named ${a.query.get('service')}`)
      if (!s.hasLog) return no(404, `${s.name} keeps no log: what it prints goes to its window`)
      return ok({ service: s.name, log: `/home/sample/logs/${s.name}.log`, lines: ['[daemon] started', '[daemon] garden-frost-watch: done in 96 s', '[daemon] garden-seed-prices: started'], left: 1 })
    },
  },
  { method: 'GET', path: '/api/learning', from: 'handleLearning, learningView', sample: '/api/learning', answer: a => ok(learningBody(a)) },
  {
    method: 'POST', path: '/api/learning/control', from: 'handleLearning, control', sample: '/api/learning/control', body: { action: 'approve', ...LEARNED, scope: 'project:garden-plan', revision: 5 }, phone: 'learning is controlled on the CynCo PC only',
    answer: a => ok({ ok: true, message: `${String(field(a, 'action'))}: this is the preview, nothing was changed.`, view: learningBody(a) }),
  },
  { method: 'GET', path: '/api/phone/code', from: 'the /api/phone/code gate of server.ts', sample: '/api/phone/code', phone: 'the pairing code is shown on the CynCo PC only', answer: () => ok(pairing) },
  { method: 'GET', path: '/api/phone', from: 'handlePhoneAdmin', sample: '/api/phone', phone: 401, answer: a => ok({ ...pairing, devices: devices(a.now), lastRemoteRequestAt: ago(a.now, 2 * MIN), maxDevices: 20, idleExpiryDays: 30 }) },
  { method: 'POST', path: '/api/phone/rotate', from: 'handlePhoneAdmin', sample: '/api/phone/rotate', phone: 401, answer: () => ok({ ok: true, code: pairing.code }) },
  { method: 'POST', path: '/api/phone/revoke', from: 'handlePhoneAdmin', sample: '/api/phone/revoke', body: { name: 'device-0a1b2c3d' }, phone: 401, answer: a => (/^device-[0-9a-f]{8}$/.test(String(field(a, 'name'))) ? ok({ ok: true, closed: 1 }) : no(400, 'name must be a paired device (device-xxxxxxxx)')) },
  { method: 'POST', path: '/api/phone/revoke-all', from: 'handlePhoneAdmin', sample: '/api/phone/revoke-all', phone: 401, answer: a => ok({ ok: true, revoked: devices(a.now).length, closed: 1 }) },
  ...PROJECT_ROUTES,
]

/** The parameters of `path` on `route`, or null when it is another route's. */
function paramsOf(route: string, path: string): Record<string, string> | null {
  const want = route.split('/').filter(Boolean), have = path.split('/').filter(Boolean)
  const rest = want.at(-1)!.endsWith('*')
  if (rest ? have.length < want.length : have.length !== want.length) return null
  const out: Record<string, string> = {}
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!
    if (!w.startsWith(':')) { if (w !== have[i]) return null; continue }
    if (w.endsWith('*')) out[w.slice(1, -1)] = have.slice(i).join('/')
    else out[w.slice(1)] = have[i]!
  }
  return out
}

/** The answer to one request, as the engine would give it: the first route that fits, a phone's refusal, or 404. */
export function answerPreview(a: PreviewAsk): PreviewAnswer {
  let path: string
  try { path = a.path.split('/').map(decodeURIComponent).join('/') } catch { return no(400, 'bad path encoding') }
  for (const r of PREVIEW_ROUTES) {
    if (r.method !== a.method) continue
    const p = paramsOf(r.path, path)
    if (!p) continue
    if (a.as === 'phone' && r.phone !== undefined) return r.phone === 401 ? no(401, 'token required') : no(403, r.phone)
    return r.answer(a, p)
  }
  return no(404, 'Not found')
}
