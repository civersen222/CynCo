// ── Tab Switching ─────────────────────────────────────────
// ── Wakefulness slice 4: the phone-sized remote view ────────────────────────
// Pure, lifted by text in engine/__tests__/dashboard/remoteView.test.ts.
function remoteTabSet(isRemote) {
  return isRemote ? ['chat', 'notices', 'projects', 'away', 'missions', 'windows'] : ['chat', 'notices', 'governance', 'brain', 'history', 'config', 'learning', 'projects', 'missions', 'windows'];
}
function initialHashFor(isRemote, hash) {
  if (!isRemote) return hash;
  if (hash === '#missions') return hash;
  return hash && hash.indexOf('#projects') === 0 ? hash : '#projects';
}
function renderAwayRows(runs) {
  if (!runs || !runs.length) return '<div class="away-row away-meta">nothing ran while you were away</div>';
  var out = '';
  for (var i = 0; i < runs.length; i++) {
    var r = runs[i];
    var when = r.ts ? new Date(r.ts).toLocaleString() : '';
    out += '<div class="away-row">' +
      '<div class="away-meta">' + escHtml(when) + ' &middot; ' + escHtml(r.mission || '') + ' &middot; ' + escHtml(r.triggerId || '') +
      ' &middot; <span class="' + (r.ok ? 'away-ok' : 'away-fail') + '">' + (r.ok ? 'ok' : 'FAILED') + '</span></div>' +
      '<div class="away-summary">' + escHtml(r.summary || '') + '</div></div>';
  }
  return out;
}
function brainOffNotice(brain, lens) {
  if (brain === false) return 'brain off for this engine (LOCALCODE_BRAIN=off): no sidecar, no activation tap';
  if (lens === false) return 'lens off (the jlens sidecar holds gigabytes of RAM) - set LOCALCODE_JLENS=on and restart the engine to start it';
  return null;
}
// connectWS calls applyRemoteLayout on every open. The layout is idempotent;
// the routing is not: switchTab('projects') rewrites a chat hash to its
// project, so a reconnect (screen off/on, tailnet blip) would close the chat
// the phone is in (PR #190 review). Route on the first open only.
var remoteState = { routed: false };
function remoteRouteOnce(state) {
  if (state.routed) return false;
  state.routed = true;
  return true;
}
/**
 * The outcome ledger on the phone (work order D4g). Its panel lives on the Governance tab, which
 * the phone does not have. The one panel is moved under Away, not copied: its controls are found
 * by id and its poll already runs. It is renamed there, because the phone's Missions tab is the
 * schedules. True when it moved.
 */
function moveMissionHistoryForRemote(doc) {
  var panel = doc.getElementById('panelMissionHistory');
  var away = doc.querySelector('#tab-away .grid');
  if (!panel || !away || panel.parentNode === away) return false;
  away.appendChild(panel);
  var title = panel.querySelector('.panel-title');
  if (title) title.textContent = 'Mission history (every run in the outcome ledger)';
  return true;
}
function applyRemoteLayout() {
  if (!window.__CYNCO_REMOTE) return;
  document.body.classList.add('remote');
  moveMissionHistoryForRemote(document);
  var keep = remoteTabSet(true);
  var btns = document.querySelectorAll('.tab-bar > .tab-btn');
  for (var i = 0; i < btns.length; i++) {
    var name = btns[i].textContent.trim().toLowerCase();
    btns[i].hidden = keep.indexOf(name) === -1;
  }
  if (!remoteRouteOnce(remoteState)) return;
  var want = initialHashFor(true, location.hash);
  if (want !== location.hash) location.hash = want;
  if (want.indexOf('#projects') === 0) switchTab('projects');
  else if (want === '#missions') switchTab('missions');
}
/** The Away tab's first line: which projects have drafts waiting in their inbox, each linked; empty when none do. */
function awayDraftsHtml(projects) {
  var waiting = (projects || []).filter(function(p) { return p && p.drafts > 0; });
  if (!waiting.length) return '';
  return '<div class="away-drafts">Drafts waiting: ' + waiting.map(function(p) {
    return '<a class="proj-link" href="#projects/' + encodeURIComponent(p.slug) + '">' + escHtml(p.name || p.slug) + '</a> (' + p.drafts + ')';
  }).join(' &middot; ') + '</div>';
}
function loadAway() {
  var el = document.getElementById('awayList');
  if (!el) return;
  // Work a scheduled run did for a project is a draft in that project's inbox; say where to find it.
  var drafts = document.getElementById('awayDrafts');
  if (drafts) {
    fetch('/api/projects')
      .then(function(r) { return r.json(); })
      .then(function(data) { drafts.innerHTML = awayDraftsHtml(data && data.projects); })
      .catch(function(err) { console.warn('[away] drafts: ' + err.message); drafts.innerHTML = ''; });
  }
  fetch('/api/away')
    .then(function(r) { return r.json(); })
    .then(function(data) { el.innerHTML = renderAwayRows(data && data.runs); })
    .catch(function(err) { el.innerHTML = '<div class="away-row away-meta">could not load: ' + escHtml(err.message) + '</div>'; });
}

