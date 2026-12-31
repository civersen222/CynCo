// ── The model that answers, and the model list (model-choice design, slice M3; F292) ──
// GET /api/models is the read token's, so the phone shows the model's name. The switch is the read token's too,
// for a page on this PC: the desk switches with the token it already holds and is asked for no other (the
// owner's decision of 2026-12-14); a remote page is shown no control, and the engine refuses a switch from off
// this PC whatever is sent. What happened is said by the engine, in its own words:
// in the list's status line (the answer to this page's request) and as a `model:` line in the chat of every
// open page (the notice channel, alertChatLine).
var modelsState = { view: null, error: null, busy: null, said: '' };

/** A whole number with thousands separators, the same on every machine. Pure. */
function modelCount(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** The model's name in the chat's sheet and the menu's foot. Pure; lifted by engine/__tests__/dashboard/modelList.test.ts. */
function modelChipText(serving) {
  return serving && serving.model ? String(serving.model) : 'model: not known';
}

/**
 * One profile as the list shows it: its name, its facts in one line (the model, the context it is served with,
 * whether and when it was measured on this PC, on which build and how fast it wrote, or why it cannot be
 * picked), the serving mark, and the button. Pure; lifted by the same test.
 */
function modelRowModel(row, canSwitch, busy) {
  var facts = [row.model ? row.model : 'no model named'];
  if (row.contextLength) facts.push('context ' + modelCount(row.contextLength) + ' tokens');
  if (row.qualified) {
    facts.push('measured here ' + String(row.qualified.at || '').slice(0, 10) + ' on ' + row.qualified.build
      + (typeof row.qualified.tokPerSec === 'number' ? ', ' + (Math.round(row.qualified.tokPerSec * 10) / 10) + ' tok/s' : ''));
  } else if (!row.unusable) {
    facts.push('not measured on this PC' + (row.build ? ' (needs build ' + row.build + ')' : ''));
  }
  if (row.unusable) facts.push('cannot be picked: ' + row.unusable);
  return {
    name: row.profile,
    facts: facts.join(' · '),
    mark: row.serving ? 'serves now' : null,
    button: (canSwitch && !row.serving && !row.unusable && !busy) ? 'Switch' : null,
    unusable: !!row.unusable
  };
}

/** What the owner is asked, once, before a switch. Pure; lifted by the same test. */
function modelConfirmText(row, servingModel) {
  var text = 'Switch to ' + (row.model || row.profile) + ' (profile ' + row.profile
    + (row.contextLength ? ', context ' + modelCount(row.contextLength) + ' tokens' : '') + ')?\n\n'
    + (servingModel ? servingModel + ' is stopped' : 'The model that serves is stopped')
    + ' and this one is loaded. The conversation is kept. Nothing is switched while a turn or a scheduled task is running.';
  if (!row.qualified) text += '\n\nThis model has not been measured on this PC: it can serve a chat, and an unattended run on it would be refused.';
  return text;
}

function loadModels() {
  return fetch('/api/models')
    .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function(data) { modelsState.view = data; modelsState.error = null; renderModels(); })
    .catch(function(err) { modelsState.error = err.message; renderModels(); });
}

/** Everything is set with textContent: names come from files on disk and are data, not markup. */
function renderModels() {
  var v = modelsState.view;
  // The menu's foot says the name too, from the same answer.
  var foot = document.getElementById('menuModel');
  if (foot) foot.textContent = modelChipText(v && v.serving ? v.serving : (state.model ? { model: state.model } : null));
  var chip = document.getElementById('chatModel');
  if (chip) {
    chip.textContent = modelChipText(v && v.serving ? v.serving : (state.model ? { model: state.model } : null));
    // A phone reads the name; the list and the switch are the desk's.
    chip.disabled = !!window.__CYNCO_REMOTE || !v || !v.available;
    chip.title = chip.disabled ? 'The model that answers.' : 'The model that answers. Press for the list of models.';
  }
  // The Context Length slider ends at the context the model server has: the budget can be set lower, and raised
  // again that far; the engine refuses more. It ended at 131072 for every model, which a model served with more
  // (Qwen4 at 262144) was drawn clamped to.
  var ctxSlider = document.getElementById('sliderCtxLen');
  if (ctxSlider && v && v.servedContext && Number(ctxSlider.max) !== v.servedContext) {
    ctxSlider.max = String(v.servedContext);
    if (v.serving && v.serving.contextLength && !('contextLength' in state.pendingChanges)) setSlider('sliderCtxLen', 'valCtxLen', v.serving.contextLength);
  }
  ['modelsBody', 'chatModelList'].forEach(function(id) {
    var body = document.getElementById(id);
    if (!body) return;
    while (body.firstChild) body.removeChild(body.firstChild);
    function line(text, cls) { var d = document.createElement('div'); d.className = cls || 'model-status'; d.textContent = text; body.appendChild(d); }
    if (!v) { line('Unavailable: ' + (modelsState.error || 'not read yet')); return; }
    if (!v.available) { line(v.why || 'Model switching is not available on this engine.'); return; }
    var canSwitch = !!v.canSwitch && !window.__CYNCO_REMOTE;
    (v.rows || []).forEach(function(row) {
      var m = modelRowModel(row, canSwitch, !!modelsState.busy);
      var el = document.createElement('div'); el.className = 'model-row' + (m.unusable ? ' unusable' : '');
      var name = document.createElement('span'); name.className = 'model-name'; name.textContent = m.name;
      var facts = document.createElement('span'); facts.className = 'model-facts'; facts.textContent = m.facts;
      var said = document.createElement('div'); said.className = 'model-said';
      said.appendChild(name); said.appendChild(facts); el.appendChild(said);
      if (m.mark) { var mark = document.createElement('span'); mark.className = 'chip ok'; mark.textContent = m.mark; el.appendChild(mark); }
      if (m.button) {
        var b = document.createElement('button'); b.className = 'btn'; b.textContent = m.button;
        b.onclick = function() { pickModel(row); };
        el.appendChild(b);
      }
      body.appendChild(el);
    });
    if (v.unprofiled && v.unprofiled.length) line('Installed, and named by no profile (write a profile to use one): ' + v.unprofiled.join(', '), 'model-status');
    line(modelsState.busy
      ? 'Switching to ' + modelsState.busy + ': the model that serves is stopped and the other one is loaded. This can take a minute.'
      : modelsState.said, 'model-status');
  });
}

/** Asks once, then switches. The engine's answer, a switch or a refusal, is shown as it came. */
function pickModel(row) {
  if (modelsState.busy) return;
  var serving = modelsState.view && modelsState.view.serving ? modelsState.view.serving.model : '';
  if (!window.confirm(modelConfirmText(row, serving))) return;
  modelsState.busy = row.profile; modelsState.said = ''; renderModels();
  fetch('/api/models/switch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: row.profile }) })
    .then(function(r) { return r.json().then(function(j) { return { status: r.status, body: j }; }); })
    .then(function(res) {
      modelsState.busy = null;
      modelsState.said = res.body && res.body.message ? res.body.message
        : 'Not switched: ' + ((res.body && res.body.error) || 'HTTP ' + res.status) + '.';
      return loadModels();
    })
    .catch(function(err) {
      modelsState.busy = null;
      modelsState.said = 'The switch did not answer (' + err.message + '). The chat says what happened when it has ended.';
      renderModels();
    });
}

/** The list in the chat's sheet: opened by the model's name there, or by /model typed in the chat, which opens the sheet too. The desk's only. */
function toggleModelList(open) {
  var list = document.getElementById('chatModelList');
  if (!list || window.__CYNCO_REMOTE) return;
  var show = typeof open === 'boolean' ? open : list.hidden;
  list.hidden = !show;
  if (open === true && frameState.sheet !== 'chatSheet') openSheet('chatSheet', document.getElementById('chatNameBtn'));
  if (show) loadModels();
}

