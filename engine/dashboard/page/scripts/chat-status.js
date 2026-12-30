// ── The turn: whether one is open, and what it is doing ────
// The chat's own state. The engine's messages and /api/session set it, nothing else does: not a timer, and not the
// brain's animation, which follows it. Stop, the line at the end of the answer and the message box are drawn from it.

/**
 * open: a turn runs, or waits for the owner. tool: the newest call in flight, `startedAt` null when this page did not see
 * it begin. thinkingSince: since when the model is thinking (or reading). writing: its answer is arriving. waiting: for
 * what of the owner's, 'approval' or 'question'. since: when the engine says the turn began, at the desk only.
 */
var turnState = { open: false, tool: null, thinkingSince: null, writing: false, waiting: null, since: null };

/** The calls in flight: tool id → { chatId, start, name }. */
var chatActiveTools = {};

/** True while a turn is open, as far as this page knows. */
function chatTurnRunning() { return turnState.open; }

/** What the engine tells now is happening now; what it replays after a lost connection happened at a time nobody knows. */
function turnClock() { return replayWait.settled ? Date.now() : null; }

/** A turn is open. `unseen` when the page is only told so (/api/session) and did not see it begin. */
function chatTurnOpens(unseen) {
  modelWait.over = 0;
  if (turnState.open) return;
  turnState = { open: true, tool: null, thinkingSince: unseen ? null : turnClock(), writing: false, waiting: turnState.waiting, since: null };
  chatTurnChanged();
}

/** The turn is over. A step still running here is one whose end was never heard. */
function chatTurnEnds() {
  Object.keys(chatActiveTools).forEach(function(k) { dropChatTool(chatActiveTools[k].chatId); });
  chatActiveTools = {};
  turnState = { open: false, tool: null, thinkingSince: null, writing: false, waiting: null, since: null };
  clearModelWait();
  chatTurnChanged();
}

function turnThinks() {
  chatTurnOpens();
  if (turnState.thinkingSince === null) turnState.thinkingSince = turnClock();
  turnState.writing = false;
}
function turnWrites() {
  chatTurnOpens();
  turnState.thinkingSince = null;
  turnState.writing = true;
}
/** The newest call in flight is the one the line names. */
function turnNamesTool() {
  var keys = Object.keys(chatActiveTools), t = keys.length ? chatActiveTools[keys[keys.length - 1]] : null;
  turnState.tool = t ? { name: t.name, startedAt: t.start } : null;
}
function turnToolStarts(key, name, chatId) {
  chatTurnOpens();
  chatActiveTools[key] = { chatId: chatId, start: turnClock(), name: name };
  turnState.thinkingSince = null;
  turnState.writing = false;
  turnNamesTool();
  tickChatTurn();
}
/** A call has ended: gives back what was kept of it, with how long it took when both ends were seen, or null. */
function turnToolEnds(key) {
  var was = chatActiveTools[key];
  if (!was) return null;
  delete chatActiveTools[key];
  var now = turnClock();
  was.took = was.start !== null && now !== null ? now - was.start : null;
  turnNamesTool();
  // The model reads the result next.
  if (!turnState.tool) turnState.thinkingSince = now;
  chatTurnChanged();
  return was;
}
/** The owner answered: the call that waited runs from now, not from when it began to wait. */
function turnToolResumes(name) {
  Object.keys(chatActiveTools).forEach(function(k) { if (chatActiveTools[k].name === name) chatActiveTools[k].start = turnClock(); });
  turnNamesTool();
  tickChatTurn();
}

/** Draw what follows the turn. */
function chatTurnChanged() {
  brainViz.setActive(turnState.open && !turnState.waiting);
  refreshComposer();
  renderModelWait();
}
/** Once a second (session.js): the seconds in the line and on the running steps. */
function tickChatTurn() {
  if (!turnState.open) return;
  renderModelWait();
  Object.keys(chatActiveTools).forEach(function(k) {
    var t = chatActiveTools[k], ms = t.start === null ? null : Date.now() - t.start;
    tickChatTool(t.chatId, turnState.waiting ? 'waiting' : ms === null ? 'running' : ms < 1000 ? '' : spanWords(ms));
  });
}

/** "12 s", "1m 20s", "2h 5m". Pure. */
function spanWords(ms) {
  var s = Math.floor(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60);
  if (h) return h + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '');
  return m ? m + 'm' + (s % 60 ? ' ' + (s % 60) + 's' : '') : s + ' s';
}

/** The line at the end of the answer: what CynCo is doing, and for how long when that is known. Null when no turn is open. Pure, with spanWords. */
function statusLine(turn, now) {
  if (!turn.open) return null;
  if (turn.waiting) return turn.waiting === 'question' ? 'Waiting for your answer' : 'Waiting for your approval';
  var what = 'Working', since = turn.since;
  if (turn.tool) { what = 'Running ' + turn.tool.name; since = turn.tool.startedAt; }
  else if (turn.writing) return 'Writing';
  else if (typeof turn.thinkingSince === 'number') { what = 'Thinking'; since = turn.thinkingSince; }
  return typeof since === 'number' && now - since >= 1000 ? what + ', ' + spanWords(now - since) : what;
}

/** The status line, with the engine's own sentence about a silent model in it (renderModelWait writes that one). */
function renderChatStatus() {
  var box = document.getElementById('chatStatus'), text = document.getElementById('chatStatusText');
  var line = statusLine(turnState, Date.now());
  var silent = !document.getElementById('chatModelWait').hidden;
  var was = box.hidden;
  box.hidden = line === null;
  box.classList.toggle('wait', !!turnState.waiting || silent);
  // What the model is waited for says more than "Thinking"; beside a tool or a card both are said.
  text.hidden = line === null || (silent && !turnState.tool && !turnState.waiting);
  text.textContent = line === null ? '' : line;
  if (was && !box.hidden) chatFollow();
}

// ── The message box ──

/**
 * What the message box offers: Send, or Stop while a turn runs, and Send beside Stop once something is typed. `hint` says
 * why a press on Send would leave the text in the box; '' when it would go. Pure.
 */
function composerState(o) {
  var text = String(o.text || '').trim();
  var command = /^\/(plan|tdd|debug|cancel|brainstorm|critique|review|research)(\s|$)/.test(text);
  return {
    send: !o.running || text !== '',
    stop: !!o.running,
    hint: !o.connected ? 'Not connected: the message stays in the box.'
      : o.running && text !== '' && !command ? 'A turn is still running. Press Stop, or wait for it to finish.' : ''
  };
}
function refreshComposer() {
  var send = document.getElementById('chatSend');
  var c = composerState({ running: turnState.open, text: document.getElementById('chatInput').value, connected: !!ws && ws.readyState === 1 });
  var stop = document.getElementById('chatStop');
  var moved = stop.hidden === c.stop || send.hidden === c.send;
  stop.hidden = !c.stop;
  send.hidden = !c.send;
  send.title = c.hint || 'Send';
  if (moved) growComposer(); // one button more or less, and the text breaks elsewhere
}
/** The box is as high as its text, to six lines (the style sheet's say). */
function growComposer() {
  var input = document.getElementById('chatInput');
  input.style.height = 'auto';
  if (input.scrollHeight) input.style.height = input.scrollHeight + 'px';
}
/** Something was typed, or put in the box: Send follows, and the box grows. */
function chatComposerChanged() {
  refreshComposer();
  growComposer();
}
