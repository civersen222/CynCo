// ── Learning: what CynCo records and learns, from its own records (engine/learning/view.ts) ──
// Asked when the tab is opened and after each control. Reading is the read token's; a control (approve, hold back,
// disable, roll back) is taken at the CynCo PC only, which the engine decides (`canControl`) and holds whatever a page
// sends. The view never carries an example's text, and everything here is set as text.
var learningState = { view: null, error: null, busy: false, said: '', drawn: '' };

/** The Learning tab in plain lines. Pure; lifted by engine/__tests__/dashboard/learning.test.ts. */
function learningSummary(v) {
  if (!v || !v.available) return ['Learning is not wired on this engine.'];
  var lines = [];
  if (v.mode === 'off') {
    lines.push('Learning is off in this engine: it records nothing and routes nothing.');
    lines.push('To turn it on, set LOCALCODE_LEARNING to observe (or train) for the engine, and name the projects in learning/policy.json under the CynCo home.');
  } else {
    lines.push('Learning is on in this engine: decisions are recorded in the scopes you named.');
  }
  lines.push('Scopes that may contribute: ' + (v.scopes.length ? v.scopes.join(', ') : 'none') + (v.excluded.length ? '. Never learned from: ' + v.excluded.join(', ') : '') + '. CynCo ' + (v.keepsText ? 'keeps the text' : 'keeps no text') + ' of what it records.');
  var e = v.episodes;
  lines.push(e.total + ' decision' + (e.total === 1 ? '' : 's') + ' recorded' +
    (e.unreadable ? ' (' + e.unreadable + ' line' + (e.unreadable === 1 ? '' : 's') + ' could not be read)' : '') +
    (e.orphanOutcomes ? ' (' + e.orphanOutcomes + ' outcome' + (e.orphanOutcomes === 1 ? '' : 's') + ' with no decision)' : '') + '.');
  e.groups.forEach(function(g) { lines.push(g.scope + ', ' + g.operation + ': ' + g.n + ' (' + g.passed + ' passed, ' + g.failed + ' failed, ' + g.unknown + ' unknown)'); });
  // The night job runs in the daemon, whose own setting this page cannot read: the policy, as the job reads it, and
  // the last night are what is known. One name that is no reviewed recipe stops the whole night.
  var np = v.nightPolicy || { recipes: [], unknown: [] };
  lines.push('Night training: ' + (
    np.unknown.length ? 'nothing trains at night. Your policy names ' + np.recipes.concat(np.unknown).join(', ') + ', and ' + np.unknown.join(', ') + (np.unknown.length === 1 ? ' is no reviewed recipe: take it' : ' are no reviewed recipes: take them') + ' out of learning/policy.json.' :
    np.recipes.length ? 'your policy names ' + np.recipes.join(', ') + '. It runs only when the daemon\'s LOCALCODE_LEARNING is train, which this page cannot read.' :
    'your policy names no recipe, so nothing trains at night.'));
  if (v.lastNight) lines.push('Last learning night, ' + v.lastNight.night + ': ' + v.lastNight.jobs.map(function(j) { return j.recipe + ' ' + j.status + (j.why ? ' (' + j.why + ')' : ''); }).join('; ') + '.');
  if (!v.routes.some(function(r) { return !!r.key; })) lines.push('Every operation runs on the base model: nothing learned serves.');
  v.errors.forEach(function(x) { lines.push('Not read: ' + x); });
  if (v.held) lines.push('No control is taken now: ' + v.held + '. This page only shows; the controls come back when that has ended.');
  return lines;
}

/** One candidate version in words and buttons. Pure; lifted by the same test. `busy`: a control is on its way. */
function learningCandidateModel(c, canControl, busy) {
  var words = {
    trained: 'trained, not compared yet', evaluated: 'compared', recommended: 'recommended: it waits for your decision',
    rejected: 'held back',
    approved: 'approved: it serves once this exact file is in adapters.yaml beside the model and the engine has been started again',
    'pending-reload': 'approved, and waiting for an engine start at which the model server holds this exact file',
    resident: 'resident: the model server holds it, checked', superseded: 'replaced by a newer version',
    revoked: 'withdrawn', failed: 'failed'
  };
  var state = Object.prototype.hasOwnProperty.call(words, c.state) ? words[c.state] : String(c.state);
  var last = c.last ? ' Last step, by ' + (c.last.by === 'owner' ? 'you' : c.last.by) + ': ' + c.last.why + '.' : '';
  return {
    title: c.key,
    meta: c.specialist + ' · ' + c.scope + ' · ' + state + (c.generation ? ' (' + c.generation + ')' : '') + ' · trained on ' + c.parent + ' · sha ' + String(c.sha256).slice(0, 12) + '.' + last,
    buttons: !canControl || busy ? [] :
      c.state === 'recommended' ? [{ action: 'approve', label: 'Approve for ' + c.scope }, { action: 'hold', label: 'Hold back' }] :
      // An approval that has not been loaded yet can still be taken back.
      c.state === 'approved' || c.state === 'pending-reload' ? [{ action: 'hold', label: 'Withdraw the approval' }] : []
  };
}

/** What one specialist runs on, the two ways to stop it, and the way back from a forced neutral. Pure; lifted by the same test. */
function learningRouteModel(r, canControl, busy, residentKey) {
  if (!r.key) return { text: r.specialist + ' runs on the base model (neutral)', buttons: canControl && !busy && residentKey ? [{ action: 'enable', label: 'Use ' + residentKey + ' again' }] : [] };
  return { text: r.specialist + ' runs on ' + r.key, buttons: canControl && !busy ? [{ action: 'disable', label: 'Disable (neutral now)' }, { action: 'rollback', label: 'Roll back' }] : [] };
}

function loadLearning() {
  return fetch('/api/learning')
    .then(function(r) { return r.json().then(function(j) { if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status)); return j; }); })
    .then(function(data) { learningState.view = data; learningState.error = null; renderLearning(); })
    .catch(function(err) { learningState.error = err.message; renderLearning(); });
}

/**
 * One control: asked once where it changes what serves, sent with the registry revision this page showed (the engine
 * refuses a control decided on an older view), and the engine's own sentence written under the list.
 */
function sendLearningControl(body, confirmText) {
  if (learningState.busy) return;
  if (confirmText && !window.confirm(confirmText)) return;
  body.revision = learningState.view ? learningState.view.revision : null;
  learningState.busy = true; learningState.said = ''; renderLearning();
  fetch('/api/learning/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(function(r) { return r.json().then(function(j) { if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status)); return j; }); })
    .then(function(j) { learningState.busy = false; learningState.said = j.message || ''; if (j.view) learningState.view = j.view; renderLearning(); if (!j.ok) loadLearning(); })
    .catch(function(err) { learningState.busy = false; learningState.said = 'Not done: ' + err.message + '.'; loadLearning(); });
}

function learningButtonRow(buttons, onClick) {
  var row = document.createElement('div'); row.className = 'notice-actions';
  buttons.forEach(function(a) {
    var b = document.createElement('button'); b.className = 'chat-send'; b.textContent = a.label;
    b.onclick = function() { onClick(a.action); };
    row.appendChild(b);
  });
  return row;
}

function renderLearning() {
  var body = document.getElementById('learningBody');
  if (!body) return;
  var v = learningState.view;
  var now = JSON.stringify([v, learningState.error, learningState.busy, learningState.said]);
  if (now === learningState.drawn) return;
  learningState.drawn = now;
  while (body.firstChild) body.removeChild(body.firstChild);
  function line(text, cls) { var d = document.createElement('div'); d.className = cls || 'phone-row'; d.textContent = text; body.appendChild(d); return d; }
  if (learningState.error) line('Could not be read: ' + learningState.error);
  if (!v) return;
  learningSummary(v).forEach(function(l) { line(l); });
  if (!v.available) return;
  var can = !!v.canControl, busy = learningState.busy;
  v.routes.forEach(function(r) {
    // The specialist's version the server still holds, checked: what a forced neutral can be undone to.
    var held = v.candidates.filter(function(c) { return c.specialist === r.specialist && c.state === 'resident'; })[0];
    var m = learningRouteModel(r, can, busy, held ? held.key : null);
    var el = document.createElement('div'); el.className = 'notice' + (r.key ? ' open' : '');
    var t = document.createElement('div'); t.className = 'notice-title'; t.textContent = m.text; el.appendChild(t);
    if (m.buttons.length) el.appendChild(learningButtonRow(m.buttons, function(action) {
      if (action === 'disable') sendLearningControl({ action: 'disable', specialist: r.specialist });
      else if (action === 'enable') sendLearningControl({ action: 'enable', specialist: r.specialist, key: held.key });
      else sendLearningControl({ action: 'rollback', specialist: r.specialist, why: 'rolled back on the Learning tab' },
        'Roll back ' + r.specialist + '?\n\n' + r.key + ' is withdrawn and the version before it serves again, or the base model when there is none.');
    }));
    body.appendChild(el);
  });
  if (v.candidates.length) line('Versions', 'notice-question');
  v.candidates.forEach(function(c) {
    var m = learningCandidateModel(c, can, busy);
    var el = document.createElement('div'); el.className = 'notice' + (c.state === 'recommended' ? ' open' : '');
    var t = document.createElement('div'); t.className = 'notice-title'; t.textContent = m.title; el.appendChild(t);
    var meta = document.createElement('div'); meta.className = 'notice-meta'; meta.textContent = m.meta; el.appendChild(meta);
    if (m.buttons.length) el.appendChild(learningButtonRow(m.buttons, function(action) {
      if (action === 'approve') sendLearningControl({ action: 'approve', key: c.key, sha256: c.sha256, scope: c.scope },
        'Approve ' + c.key + ' for ' + c.scope + '?\n\nThese exact weights (sha ' + String(c.sha256).slice(0, 12) + ') serve ' + c.scope + ' after the next engine start, once the file is in adapters.yaml beside the model. Until then you can withdraw the approval here; once it serves you can disable it or roll it back.');
      else sendLearningControl({ action: 'hold', key: c.key, why: c.state === 'recommended' ? 'held back on the Learning tab' : 'no longer wanted' });
    }));
    body.appendChild(el);
  });
  if (!can && (v.routes.length || v.candidates.length)) line('Approved, held back, disabled and rolled back at the CynCo PC.', 'notice-meta');
  if (learningState.said) line(learningState.said, 'notice-said');
}

