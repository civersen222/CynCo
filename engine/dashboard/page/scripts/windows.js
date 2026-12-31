// ── Windows: the terminal windows on this PC and CynCo's services (engine/dashboard/windowsApi.ts, F350) ──
// The list is read when the tab is opened, every twenty seconds while it is open, and after every button. Reading
// is the read token's, so the phone has the tab; a button is drawn only where the engine says this client may act
// (`canControl`), and the engine refuses every one of them off the CynCo PC whatever a page sends.
var windowsState = { view: null, error: null, busy: '', said: '', log: null, drawn: '', timer: null };

/** A service's short name as its title. Pure; lifted by engine/__tests__/dashboard/windowsView.test.ts. */
function windowsServiceTitle(name) {
  var titles = { engine: 'Engine', embed: 'Embedding server', daemon: 'Daemon', watch: 'Box reporter', ntfy: 'Phone messages (ntfy)', listener: 'Approval listener' };
  return Object.prototype.hasOwnProperty.call(titles, name) ? titles[name] : String(name);
}

/** A window's state as it is said. Pure. */
function windowsStateText(state) {
  return state === 'open' ? 'on screen' : state === 'minimized' ? 'minimized' : 'hidden';
}

/** The buttons of one terminal window: none where this client may not act, or where no program in it could be read. Pure. */
function windowsWindowButtons(w, canControl, busy) {
  if (!canControl || busy || !w.target) return [];
  var out = [];
  if (w.state !== 'open') out.push({ action: 'show', label: 'Show' });
  if (w.state !== 'hidden') out.push({ action: 'hide', label: 'Hide' });
  // A service's window is not closed: the service is stopped, on its own row.
  if (!w.service) out.push({ action: 'close', label: 'Close' });
  return out;
}

/** One terminal window in words and buttons. Pure. */
function windowsWindowModel(w, canControl, busy, nowIso) {
  return {
    title: w.whose,
    state: windowsStateText(w.state),
    what: w.what,
    meta: w.host + (w.since ? ' · since ' + whenText(w.since, nowIso) : '') + ' · ' + w.startedBy,
    titled: w.title ? 'Its title: "' + w.title + '"' : '',
    detail: w.detail || '',
    buttons: windowsWindowButtons(w, canControl, busy)
  };
}

/** One service in words and buttons. Pure. */
function windowsServiceModel(s, canControl, busy, nowIso) {
  var state = s.state === 'running' ? 'running since ' + whenText(s.since, nowIso)
    : s.state === 'stopped' ? 'stopped'
    : s.state === 'not registered' ? 'not set up on this PC'
    : s.state === 'up' ? 'answers' : 'does not answer';
  var buttons = [];
  if (canControl && !busy) {
    if (s.window) windowsWindowButtons(s.window, true, '').forEach(function(b) { buttons.push({ action: b.action, label: b.label + ' its window' }); });
    if (s.hasLog) buttons.push({ action: 'log', label: 'Log' });
    if (s.canStop) buttons.push({ action: 'stop', label: 'Stop' });
    if (s.canStart) buttons.push({ action: 'start', label: 'Start' });
  }
  var win = s.remote ? ''
    : s.window ? 'It has a terminal window, ' + windowsStateText(s.window.state) + (s.window.title ? ': "' + s.window.title + '"' : '')
    : s.state === 'running' ? 'It runs with no window.' : '';
  return {
    title: windowsServiceTitle(s.name) + ' · ' + s.owner,
    state: state,
    on: s.state === 'running' || s.state === 'up',
    what: s.for,
    window: win,
    running: s.running ? 'Running under it now: ' + s.running : '',
    note: s.opensWindow || '',
    buttons: buttons
  };
}

/** What the owner is asked before a service is stopped or a window is closed: what will end. Pure. */
function windowsConfirmText(kind, row) {
  if (kind === 'stop') return 'Stop ' + windowsServiceTitle(row.name) + '?\n\nThis ends ' + row.ends + '.\n\nIt stays stopped until it is started again.';
  return 'Close this window (' + row.whose + ')?\n\nThis ends ' + row.ends + '.\n\nIt is what the X of the window does.';
}

/** A service's log as the lines under its row. Pure. */
function windowsLogText(log) {
  var head = log.log ? 'The end of ' + log.log : '';
  var left = log.left ? log.left + (log.left === 1 ? ' line that names' : ' lines that name') + ' a token, a password or the pairing code ' + (log.left === 1 ? 'is' : 'are') + ' not shown.' : '';
  return { head: [head, left].filter(Boolean).join('. ').replace(/\.\.$/, '.'), body: log.lines.length ? log.lines.join('\n') : 'Nothing is in it yet.' };
}

function loadWindows() {
  return fetch('/api/windows')
    .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function(data) { windowsState.view = data; windowsState.error = null; renderWindows(); })
    .catch(function(err) { windowsState.error = err.message; renderWindows(); });
}
function startWindowsPoll() {
  stopWindowsPoll();
  loadWindows();
  windowsState.timer = setInterval(loadWindows, 20000);
}
function stopWindowsPoll() {
  if (windowsState && windowsState.timer) { clearInterval(windowsState.timer); windowsState.timer = null; }
}

/** Everything is set with textContent: a window's title and a command line are other programs' words. */
function windowsPart(parent, text, cls) {
  if (!text) return null;
  var d = document.createElement('div'); d.className = cls; d.textContent = text; parent.appendChild(d);
  return d;
}
/** One row of a card, its state in a chip after the name; `tone` is the chip's (`ok`, `warn`, none). What is drawn into: its words. */
function windowsRow(parent, title, state, tone) {
  var el = document.createElement('div'); el.className = 'row stack';
  var words = document.createElement('div'); words.className = 'stack-body';
  var head = windowsPart(words, title + ' ', 'stack-name');
  var st = document.createElement('span'); st.className = 'chip' + (tone ? ' ' + tone : ''); st.textContent = state;
  head.appendChild(st);
  el.appendChild(words);
  parent.appendChild(el);
  return words;
}
function windowsCard(parent) {
  var el = document.createElement('div'); el.className = 'card'; parent.appendChild(el);
  return el;
}
function windowsButtonRow(parent, buttons, onClick) {
  if (!buttons.length) return;
  var row = document.createElement('div'); row.className = 'stack-btns';
  buttons.forEach(function(b) {
    var el = document.createElement('button');
    el.className = 'btn' + (b.action === 'stop' || b.action === 'close' ? ' win-end' : b.action === 'start' ? ' btn-go' : '');
    el.textContent = b.label;
    el.onclick = function() { onClick(b.action); };
    row.appendChild(el);
  });
  parent.appendChild(row);
}

function renderWindows() {
  var body = document.getElementById('windowsBody');
  if (!body) return;
  var v = windowsState.view;
  var nowIso = new Date().toISOString();
  var read = document.getElementById('windowsRead');
  if (read) read.textContent = v && v.takenAt ? 'Read ' + whenText(v.takenAt, nowIso) + '.' : '';
  // Asked every twenty seconds: the list is drawn again only when it changed, so a log being read stays put.
  var now = JSON.stringify([v ? Object.assign({}, v, { takenAt: null }) : null, windowsState.error, windowsState.busy, windowsState.said, windowsState.log]);
  if (now === windowsState.drawn) return;
  windowsState.drawn = now;
  while (body.firstChild) body.removeChild(body.firstChild);
  if (windowsState.error) windowsPart(body, 'Could not be read: ' + windowsState.error, 'stack-note bad');
  if (windowsState.busy) windowsPart(body, 'Working…', 'stack-note warn');
  if (windowsState.said) windowsPart(body, windowsState.said, 'stack-note warn');
  if (!v) { if (!windowsState.error) windowsPart(body, 'reading…', 'stack-note'); return; }
  v.errors.forEach(function(e) { windowsPart(body, e, 'stack-note warn'); });
  if (v.controlNote) windowsPart(body, v.controlNote, 'stack-note');
  else if (!v.canControl) windowsPart(body, 'Windows and services are stopped, started, hidden and closed at the CynCo PC.', 'stack-note');
  windowsPart(body, v.backup, 'win-backup');

  windowsPart(body, 'Background services', 'sec');
  var services = windowsCard(body);
  v.services.forEach(function(s) {
    var m = windowsServiceModel(s, !!v.canControl, windowsState.busy, nowIso);
    var el = windowsRow(services, m.title, m.state, m.on ? 'ok' : 'warn');
    windowsPart(el, m.what, 'stack-line');
    windowsPart(el, m.window, 'stack-line');
    windowsPart(el, m.running, 'stack-line');
    windowsPart(el, m.note, 'stack-line warn');
    windowsButtonRow(el, m.buttons, function(action) {
      if (action === 'log') windowsShowLog(s.name);
      else if (action === 'stop' || action === 'start') windowsService(action, s);
      else windowsAct(action, s.window);
    });
    if (windowsState.log && windowsState.log.service === s.name) {
      var lt = windowsLogText(windowsState.log);
      windowsPart(el, lt.head, 'stack-line');
      var pre = document.createElement('pre'); pre.className = 'win-log'; pre.textContent = lt.body; el.appendChild(pre);
    }
  });

  windowsPart(body, v.windows.length ? 'Terminal windows on this PC' : 'No other terminal window is open on this PC.', 'sec');
  var windows = v.windows.length ? windowsCard(body) : null;
  v.windows.forEach(function(w) {
    var m = windowsWindowModel(w, !!v.canControl, windowsState.busy, nowIso);
    var el = windowsRow(windows, m.title, m.state, w.state === 'open' ? 'ok' : '');
    windowsPart(el, m.what, 'stack-line');
    windowsPart(el, m.meta, 'stack-line');
    windowsPart(el, m.titled, 'stack-line');
    windowsPart(el, m.detail, 'win-detail');
    windowsButtonRow(el, m.buttons, function(action) { windowsAct(action, w); });
  });

  if (v.background.length) {
    windowsPart(body, 'Programs that run with no window', 'sec');
    var background = windowsCard(body);
    v.background.forEach(function(b) {
      var pair = document.createElement('div'); pair.className = 'row stack-pair'; background.appendChild(pair);
      windowsPart(pair, b.whose + ': ', 'k');
      windowsPart(pair, b.programs, 'v');
    });
  }
  if (v.unreadable.length) windowsPart(body, 'Not shown to an ordinary program, because they run as administrator or as the system: ' + v.unreadable.join(', ') + '.', 'stack-note');
}

/** One button's request. The answer carries the list as it is afterwards. */
function windowsPost(path, body, tag) {
  if (windowsState.busy) return;
  windowsState.busy = tag; windowsState.said = ''; renderWindows();
  fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(function(r) { return r.json().then(function(j) { if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status)); return j; }); })
    .then(function(data) {
      windowsState.busy = '';
      windowsState.said = data.said || '';
      if (data.services) { windowsState.view = data; windowsState.error = null; }
      // The engine that serves this page is going: asking it again would only say it does not answer.
      if (data.stopping) stopWindowsPoll();
      renderWindows();
    })
    .catch(function(err) { windowsState.busy = ''; windowsState.said = 'Not done: ' + err.message; loadWindows(); });
}
function windowsAct(action, w) {
  if (!w || !w.target) return;
  if (action === 'close' && !confirm(windowsConfirmText('close', w))) return;
  windowsPost('/api/windows/act', { action: action, hwnd: w.hwnd, pid: w.target.pid, started: w.target.started }, action + ':' + w.hwnd);
}
function windowsService(action, s) {
  if (action === 'stop' && !confirm(windowsConfirmText('stop', s))) return;
  windowsPost('/api/windows/service', { name: s.name, action: action }, action + ':' + s.name);
}
/** The Log button opens the end of a service's log under its row, and closes it again. */
function windowsShowLog(name) {
  if (windowsState.log && windowsState.log.service === name) { windowsState.log = null; renderWindows(); return; }
  fetch('/api/windows/log?service=' + encodeURIComponent(name))
    .then(function(r) { return r.json().then(function(j) { if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status)); return j; }); })
    .then(function(data) { windowsState.log = data; renderWindows(); })
    .catch(function(err) { windowsState.log = { service: name, log: '', lines: ['Could not be read: ' + err.message], left: 0 }; renderWindows(); });
}

