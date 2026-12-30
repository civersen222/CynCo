/* ══════════════════════════════════════════════════════════════
   CynCo Governance Dashboard — Client JS
   ══════════════════════════════════════════════════════════════ */

// ── State ────────────────────────────────────────────────────

const state = {
  connected: false,
  paused: false,
  sessionActive: false,
  sessionStart: null,
  model: '',
  tier: '',
  turnCount: 0,
  tools: {},
  toolFeed: [],
  s5Decisions: [],
  governance: null,
  context: null,
  contract: null,
  predictions: null,
  config: null,
  pendingChanges: {},
  paramMeta: [],
  controlSignals: null,
  trajectoryTurns: 0,
  trajectoryTaskId: null,
  bestOfN: null,
  subsystems: null,
  // What /api/session last said about the run: false gates the F143 ticker
  // after a reconnect found the turn over; null means "live frames decide".
  engineProcessing: null,
};

const TOOL_ORDER = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash', 'CodeIndex', 'Git', 'Agent',
  'ContractCreate', 'ContractAssertPass', 'ContractAssertFail', 'ContractStatus'];
const MAX_FEED = 50;
const MAX_DECISIONS = 20;

const HYPOTHESIS_NAMES = {
  H1: 'Stuck Escape', H2: 'Nudge Response', H3: 'Contract Completion',
  H4: 'Read-to-Edit', H5: 'Thinking Efficiency', H6: 'Temperature Effect',
  H7: 'S4 Reflection ROI', H8: 'Session Improvement',
};

