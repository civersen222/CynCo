// ── The bar beside the chat ────────────────────────────────
// What CynCo set out to do, its sub-agents, what the chat produced, and the context. From 1200 px it stands at the right
// of the conversation; under that it opens over it from the top bar's right-hand button, as a panel or (under 900 px) a
// sheet. A part with nothing to show is not drawn, and nothing here asks what kind of chat it is. It holds what this page
// heard: after a reload the sub-agents start empty (the engine keeps no list), and "Produced" is what the redrawn
// conversation shows. The workflow's state, and the line the chat says when it changes, are kept here too.

var chatBar = {
  agents: [],        // the sub-agents' messages, each with `at`: when this page heard it, null when it was replayed
  timer: null,       // counts how long they have run, while one runs
  produced: [],      // what producedRows made of the conversation; a row's `at` is its step's own row
  dirty: true,       // the conversation's steps changed since
  soon: null,        // a drawing that is already asked for
  workflow: null,    // the last workflow.status, or null when this page has heard none
  epoch: null,       // the engine's name for its process and conversation (replay.js): when it changes, so has the chat
  seen: {},          // the context and contract drawn last
  left: {},          // those of the conversation that was left: not this one's, until the engine sends others
  cards: 0,          // decisions that waited when the bar was drawn last
  closed: false,     // the owner closed the bar where it stands open
  about: null        // the top bar's button as the other screens use it
};

/** A contract's lines, from the status text the engine writes (getStatus, engine/tools/contract.ts). Pure. */
function contractRows(statusText) {
  var marks = { PASS: 'ok', FAIL: 'bad', SKIP: 'skip' };
  return (typeof statusText === 'string' ? statusText : '').split('\n').map(function(line) {
    var m = /^\s*\d+\.\s+\[\s*(PASS|FAIL|SKIP)?\s*\]\s*(.*)$/.exec(line);
    return m ? { mark: m[1] ? marks[m[1]] : '', text: m[2] } : null;
  }).filter(Boolean);
}

/**
 * One row an agent, from the messages this page heard of it. A step is reported when it has ended, so the last one is a
 * finished one. An agent whose start was not heard as it happened has no `ranMs`: no message carries a time. Pure.
 */
function subAgentRows(messages, now) {
  var byId = Object.create(null), rows = [];
  messages.forEach(function(m) {
    if (!m.agentId) return;
    var id = String(m.agentId), a = byId[id];
    if (!a) {
      a = byId[id] = { id: id, role: '', task: '', state: 'running', steps: 0, last: null, lastFailed: false, preview: '', ranMs: null };
      if (m.type === 'subagent.spawned' && typeof m.at === 'number') a.ranMs = now - m.at;
      rows.push(a);
    }
    if (m.type === 'subagent.spawned') {
      a.role = String(m.persona || '');
      a.task = String(m.task || '');
    } else if (m.type === 'subagent.tool') {
      a.steps++;
      a.last = String(m.toolName || 'a tool');
      a.lastFailed = m.status === 'error';
      a.preview = String(m.preview || '');
    } else if (m.type === 'subagent.complete') {
      a.state = m.success ? 'done' : 'failed';
      a.turns = Number(m.turns) || 0;
      a.tokens = Number(m.tokensUsed) || 0;
      a.output = String(m.output || '');
      a.ranMs = null;
    }
  });
  return rows;
}

/** What one tool step makes, by its tool's name and input: [{ key, name, full, verb, mark, file }]. Empty for a step that makes nothing. Pure. */
function producedBy(step) {
  var i = step.input, out = [];
  if (!i || typeof i !== 'object') return out;
  function str(v) { return typeof v === 'string' ? v.trim() : ''; }
  function file(path, verb) {
    var p = str(path), key = 'file:' + p.replace(/\\/g, '/');
    if (!p || out.some(function(o) { return o.key === key; })) return;
    out.push({ key: key, name: p.split(/[\\/]/).filter(Boolean).slice(-2).join('/') || p, full: p, verb: verb, mark: '\u00b1', file: true });
  }
  function thing(kind, name, verb, mark, key) {
    if (name) out.push({ key: kind + ':' + (key || name), name: name, full: '', verb: verb, mark: mark, file: false });
  }
  switch (step.name) {
    case 'Write': file(i.file_path || i.path, 'written'); break;
    case 'Edit': case 'ReplaceFunction': file(i.file_path || i.path, 'edited'); break;
    case 'NotebookEdit': file(i.notebook_path, 'edited'); break;
    case 'MultiEdit':
      (Array.isArray(i.edits) ? i.edits : []).forEach(function(e) { if (e) file(e.file_path, 'edited'); });
      break;
    case 'ApplyPatch':
      if (!i.check) str(i.patch).split('\n').forEach(function(l) {
        var m = /^\+\+\+ (?:b\/)?([^\t\r]+)/.exec(l);
        if (m && m[1] !== '/dev/null') file(m[1], 'edited');
      });
      break;
    case 'SaveArtifact': thing('artifact', str(i.name), 'saved to artifacts', '\u25a4'); break;
    case 'AddToKnowledge': thing('knowledge', str(i.name) || str(i.path) || str(i.url), 'added to knowledge', '\u25a4'); break;
    case 'MakePictures': {
      var asks = i.action !== 'start' ? [] : Array.isArray(i.prompts) ? i.prompts : str(i.prompt) ? [i] : [];
      var n = asks.reduce(function(sum, a) { return sum + (Number(a && a.takes) || 1); }, 0);
      // Each start is a batch of its own, whatever it is called.
      if (n) thing('pictures', str(i.name) || str(i.prompt) || 'Pictures', n + (n === 1 ? ' picture' : ' pictures') + ' asked for', '\u25a2', JSON.stringify(i));
      break;
    }
    case 'MakeModel': {
      var from = str(i.image) || str(i.file), name = str(i.image) && str(i.name) || from.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
      // A model that was there already (an .stl, a .3mf) is only read, unless it is sliced.
      if (str(i.image) || /\.scad$/i.test(from)) thing('model', name, '3D model, built', '\u25b3');
      else if (from && i.slice === true) thing('sliced', name, '3D model, sliced', '\u25b3');
      break;
    }
    case 'RenderUI': {
      var els = i.spec && typeof i.spec === 'object' && i.spec.elements;
      if (els && typeof els === 'object') Object.keys(els).forEach(function(k) {
        var p = els[k] && els[k].type === 'Image' && els[k].props;
        // One painted from words or from a photo is made; one shown by its address was there.
        if (p && (str(p.prompt) || str(p.source))) thing('picture', str(p.alt) || str(p.caption) || str(p.prompt) || str(p.source), 'picture', '\u25a2', JSON.stringify([p.prompt, p.seed, p.source, p.transform]));
      });
      break;
    }
  }
  return out;
}

/**
 * What the chat made, one row a thing, in the order they were first made; `at` is the step that made or changed it last.
 * `steps` are the conversation's own: a tool's { kind, name, input, running, failed, unseen, at } or a change's { kind,
 * name, file, adds, dels, at }. The engine sends a file's change after the call that made it, a call that failed included.
 * Line counts are said only when every change of the file came with its own. Pure, with producedBy.
 */
function producedRows(steps) {
  var byKey = Object.create(null), rows = [];
  function add(what, ok, at) {
    var t = byKey[what.key];
    if (!t) { t = byKey[what.key] = { what: what, changes: [] }; rows.push(t); }
    var change = { verb: what.verb, ok: ok, at: at, counted: !what.file, adds: 0, dels: 0 };
    t.changes.push(change);
    return change;
  }
  steps.forEach(function(s) {
    if (s.kind === 'tool' && !s.running) producedBy(s).forEach(function(w) { add(w, !s.failed && !s.unseen, s.at); });
    if (s.kind !== 'diff') return;
    var what = producedBy({ name: s.name === 'create' ? 'Write' : 'Edit', input: { file_path: s.file } })[0];
    if (!what) return;
    var open = (byKey[what.key] || { changes: [] }).changes.filter(function(c) { return !c.counted; }).pop() || add(what, true, s.at);
    open.counted = true;
    open.adds = s.adds;
    open.dels = s.dels;
  });
  return rows.map(function(t) {
    var ok = t.changes.filter(function(c) { return c.ok; });
    if (!ok.length) return null;
    var verbs = [];
    ok.forEach(function(c) {
      var v = verbs.filter(function(x) { return x.verb === c.verb; })[0];
      if (v) v.n++; else verbs.push({ verb: c.verb, n: 1 });
    });
    function sum(k) { return !t.what.file || ok.some(function(c) { return !c.counted; }) ? null : ok.reduce(function(n, c) { return n + c[k]; }, 0); }
    return { mark: t.what.mark, name: t.what.name, full: t.what.full,
      words: verbs.map(function(v) { return v.verb + (v.n > 1 && v.verb !== 'picture' ? ' ' + v.n + ' times' : ''); }).join(', then '),
      adds: sum('adds'), dels: sum('dels'), at: ok[ok.length - 1].at };
  }).filter(Boolean);
}

/** Governance's "Context Utilization" and speed (renderContext) in one line; null when neither is known. Pure. */
function contextRow(context, governance) {
  var words = [], pct = null, tps = governance && governance.tokPerSec;
  if (context && context.contextLength > 0) {
    var used = context.estimatedTokens || 0, total = context.contextLength;
    pct = Math.round((context.utilization || 0) * 100);
    words.push(used.toLocaleString() + ' of ' + total.toLocaleString() + ' tokens (' + pct + '%), ' + (total - used).toLocaleString() + ' left');
  }
  if (tps > 0) words.push(tps.toFixed(1) + ' tok/s');
  return words.length ? { pct: pct, level: pct > 80 ? 'critical' : pct > 60 ? 'warn' : '', words: words.join(' \u00b7 ') } : null;
}

/**
 * What the chat says when a workflow's state goes from `before` (null: none heard) to `after`, or null: the same state
 * can arrive twice, and an active one is as often a change of phase as a start. Pure.
 */
function workflowLine(before, after) {
  var was = !!(before && before.active);
  if (!after.active) return was ? 'Workflow ended.' : null;
  var phase = after.phase ? 'Phase: ' + after.phase + '.' : '';
  if (!was || before.workflow !== after.workflow) {
    var name = after.displayName || after.workflow;
    return 'Workflow started' + (name ? ': ' + name : '') + '.' + (phase ? ' ' + phase : '');
  }
  return phase && before.phase !== after.phase ? phase : null;
}

// ── What the bar hears ──

/**
 * Another conversation, or another engine: the sub-agents were the last one's, and so are the numbers until new ones come.
 * The engine keeps its workflow through a change of chat; another engine process has none.
 */
function chatBarSync() {
  var b = chatBar, was = b.epoch, now = replayCursor.epoch;
  if (now === was) return;
  b.epoch = now;
  if (was === null) return;
  b.agents = [];
  b.left = b.seen;
  if (now.split('-')[0] !== was.split('-')[0]) { b.workflow = null; sayWorkflowRow(); }
}

/** A sub-agent's message (handleEvent). It is drawn by render(), which follows every message. */
function chatBarHearsAgent(event) {
  chatBarSync();
  chatBar.agents.push(Object.assign({}, event, { at: turnClock() }));
}

/** The workflow's state (handleEvent): the chat says a change of it once, and the plus sheet's Cancel row names it. */
function chatBarHearsWorkflow(event) {
  chatBarSync();
  var line = workflowLine(chatBar.workflow, event);
  chatBar.workflow = { active: !!event.active, workflow: event.workflow, phase: event.phase, displayName: event.displayName };
  sayWorkflowRow();
  if (line !== null) appendChatMsg('system', line);
}
function sayWorkflowRow() {
  var w = chatBar.workflow, name = w && w.active ? w.displayName || w.workflow : '';
  document.getElementById('chatCancelWorkflow').textContent = 'Cancel workflow' + (name ? ': ' + name + (w.phase ? ', phase ' + w.phase : '') : '');
}

/** The conversation's steps changed, or were cleared: drawn once, when whoever is drawing them is done. */
function chatBarSteps() {
  chatBar.dirty = true;
  if (chatBar.soon === null) chatBar.soon = setTimeout(renderChatBar, 0);
}

// ── Drawing it ──

function barRow(mark, cls, title, lines, right) {
  return '<span class="mark ' + cls + '">' + mark + '</span><span class="body"><span class="t">' + title + '</span>' +
    lines.map(function(l) { return '<span class="s">' + l + '</span>'; }).join('') + '</span>' + (right ? '<span class="r">' + right + '</span>' : '');
}
function countWords(n, word) { return n.toLocaleString() + ' ' + word + (n === 1 ? '' : 's'); }

function agentRowHtml(a) {
  var lines = a.task ? [escHtml(a.task)] : [], role = a.role ? a.role.charAt(0).toUpperCase() + a.role.slice(1) : 'Sub-agent';
  if (a.state === 'running') {
    lines.push(!a.steps ? 'no step finished yet'
      : '<span title="' + escAttr(a.preview) + '">last step: ' + escHtml(a.last) + (a.lastFailed ? ', which failed' : '') + ' \u00b7 ' + countWords(a.steps, 'step') + ' so far</span>');
    return barRow('\u25cc', 'run', escHtml(role), lines, a.ranMs === null ? 'running' : spanWords(a.ranMs));
  }
  var ended = a.state === 'done';
  lines.push((ended ? 'finished in ' : 'ended without success after ') + countWords(a.turns, 'turn') + ' \u00b7 ' + countWords(a.tokens, 'token'));
  if (!ended && a.output && a.output !== '(no output)') lines.push(escHtml(a.output.length > 160 ? a.output.slice(0, 160) + '\u2026' : a.output));
  return barRow(ended ? '\u2713' : '\u2717', ended ? 'ok' : 'bad', escHtml(role), lines, ended ? 'done' : 'ended');
}

/** Draw one part, and only when it changed: a row under a finger or the keyboard's place stays the row it was. */
function drawBarPart(id, count, rows) {
  var part = document.getElementById(id), html = rows.join('');
  part.hidden = !rows.length;
  part.querySelector('.n').textContent = count;
  if (part.drawn === html) return;
  part.drawn = html;
  var card = part.querySelector('.rb-card'), at = Array.prototype.indexOf.call(card.children, document.activeElement);
  card.innerHTML = html;
  if (at >= 0 && card.children[at]) card.children[at].focus();
}

/** Called by render(), after every message; by the clock of the sub-agents; and when the conversation's steps changed. */
function renderChatBar() {
  var b = chatBar, row = function(inner) { return '<div class="rb-row">' + inner + '</div>'; };
  clearTimeout(b.soon);
  b.soon = null;
  chatBarSync();
  if (state.contract !== b.left.contract) delete b.left.contract; // the engine has said otherwise since
  var contract = 'contract' in b.left ? [] : contractRows(state.contract);
  var marks = { ok: '\u2713', bad: '\u2717', skip: '\u2013', '': '\u25cc' };
  drawBarPart('barContract', contract.filter(function(r) { return r.mark === 'ok'; }).length + ' of ' + contract.length,
    contract.map(function(r) { return row(barRow(marks[r.mark], r.mark, escHtml(r.text), [])); }));

  var agents = subAgentRows(b.agents, Date.now());
  var running = agents.filter(function(a) { return a.state === 'running'; }).length;
  drawBarPart('barAgents', running ? running + ' running' : String(agents.length), agents.map(function(a) { return row(agentRowHtml(a)); }));
  if (running && b.timer === null) b.timer = setInterval(renderChatBar, 1000);
  if (!running && b.timer !== null) { clearInterval(b.timer); b.timer = null; }

  if (b.dirty) {
    b.dirty = false;
    b.produced = producedRows(Array.prototype.map.call(document.querySelectorAll('#chatMessages .chat-tool'), function(el) { return Object.assign({ at: el }, el.step); }));
    drawBarPart('barProduced', String(b.produced.length), b.produced.map(function(p, i) {
      var counts = p.adds === null ? [] : [p.adds || !p.dels ? '<span class="add">+' + Number(p.adds) + '</span>' : '', p.dels ? '<span class="del">\u2212' + Number(p.dels) + '</span>' : ''].filter(Boolean);
      return '<button type="button" class="rb-row" title="' + escAttr((p.full ? p.full + '\n' : '') + 'Show it in the conversation') + '" onclick="showProduced(' + i + ')">' +
        barRow(p.mark, '', p.full ? '<code>' + escHtml(p.name) + '</code>' : escHtml(p.name), [[escHtml(p.words)].concat(counts.length ? counts.join(' ') : []).join(' \u00b7 ')]) + '</button>';
    }));
  }

  var context = contextRow(state.context === b.left.context ? null : state.context, state.governance);
  drawBarPart('barContext', '', !context ? [] : ['<div class="rb-row context">' +
    (context.pct === null ? '' : '<span class="bar ' + context.level + '"><i style="width:' + Math.max(0, Math.min(100, context.pct)) + '%"></i></span>') +
    '<span class="s">' + escHtml(context.words) + '</span></div>']);
  b.seen = { context: state.context, contract: state.contract };
  document.getElementById('barEmpty').hidden = !!(contract.length || agents.length || b.produced.length || context);

  // A decision that has just come is docked under the bar where that lies over the conversation.
  var cards = openCards();
  if (cards > b.cards && frameState.sheet === 'rightbar') closeOverlays();
  b.cards = cards;
}

/** An entry of "Produced" pressed: the conversation at its step, with the line it is folded in opened. */
function showProduced(i) {
  var el = chatBar.produced[i] && chatBar.produced[i].at;
  if (!el || !document.getElementById('chatMessages').contains(el)) return;
  if (frameState.sheet === 'rightbar') closeOverlays();
  el.parentNode.hidden = false;
  el.parentNode.parentNode.querySelector('.steps-line').setAttribute('aria-expanded', 'true');
  el.scrollIntoView({ block: 'center' });
  el.focus({ preventScroll: true });
  el.classList.add('found');
  setTimeout(function() { el.classList.remove('found'); }, 1800);
  chatScrolled();
}

// ── Where it stands ──

/** From 1200 px it has a place of its own beside the conversation. */
function chatBarWide() { return window.matchMedia('(min-width: 1200px)').matches; }

function placeChatBar() {
  var el = document.getElementById('rightbar'), btn = document.getElementById('topAction'), wide = chatBarWide();
  el.hidden = wide ? chatBar.closed : frameState.sheet !== 'rightbar';
  if (wide) { el.removeAttribute('role'); el.removeAttribute('aria-modal'); } else { el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); }
  if (wide && btn.classList.contains('for-chat')) btn.setAttribute('aria-expanded', el.hidden ? 'false' : 'true');
  else btn.removeAttribute('aria-expanded');
}

/** The top bar's right-hand button on the chat. */
function toggleChatBar() {
  if (chatBarWide()) { chatBar.closed = !chatBar.closed; placeChatBar(); } else openSheet('rightbar', document.getElementById('topAction'));
}

/** The top bar's right-hand button: the bar's on the chat, "about this screen" on a screen that has an explanation (frameShows). */
function chatTopAction(onChat) {
  var btn = document.getElementById('topAction');
  if (!chatBar.about) chatBar.about = { html: btn.innerHTML, label: btn.getAttribute('aria-label'), press: btn.onclick };
  var label = onChat ? 'What this chat set out to do, and made' : chatBar.about.label;
  if (onChat) btn.hidden = false;
  btn.classList.toggle('for-chat', onChat);
  btn.innerHTML = onChat ? '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M14.5 5v14"/></svg>' : chatBar.about.html;
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.onclick = onChat ? toggleChatBar : chatBar.about.press;
  placeChatBar();
}

/** Called once, when the page starts (startChatView). */
function startChatBar() {
  chatTopAction(screenShown() === 'chat');
  window.matchMedia('(min-width: 1200px)').addEventListener('change', function() {
    if (frameState.sheet === 'rightbar') closeOverlays();
    placeChatBar();
  });
  renderChatBar();
}
// ── End of the bar ──
