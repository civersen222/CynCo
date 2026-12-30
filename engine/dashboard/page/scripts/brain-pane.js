// ── Brain pane ────────────────────────────────────────────────
var brain = { entropies: [], toolEntropies: [], divergences: [], paused: false, turnCount: 0 };

// What the strip is drawn with. The legend under it (screens/brain.html) takes its colours from here, by these names.
var BRAIN_COLORS = { thinking: '#8888cc', answer: '#55aa77', spike: '#e05555', tool: '#d8a24a', loop: '#e05555' };
(function() {
  var marks = document.querySelectorAll('[data-brain-color]');
  for (var i = 0; i < marks.length; i++) {
    var c = BRAIN_COLORS[marks[i].getAttribute('data-brain-color')];
    // The mark of a read that was asked for again is a drawn triangle, the others are squares.
    if (marks[i].classList.contains('pip')) marks[i].style.color = c; else marks[i].style.background = c;
  }
})();

function brainOnThinking(text) {
  var tail = document.getElementById('brain-tail');
  var cur = tail.lastElementChild;
  if (!cur || !cur.classList.contains('thinking')) {
    cur = document.createElement('div');
    cur.className = 'thinking';
    tail.appendChild(cur);
  }
  cur.textContent += text;
  while (tail.childElementCount > 200) tail.removeChild(tail.firstElementChild);
  if (!brain.paused) tail.scrollTop = tail.scrollHeight;
}

function brainOnUncertainty(points) {
  brain.entropies.push.apply(brain.entropies, points);
  if (brain.entropies.length > 2000) brain.entropies.splice(0, brain.entropies.length - 2000);
  drawSparkline();
}

function brainOnToolUncertainty(points) {
  brain.toolEntropies.push.apply(brain.toolEntropies, points);
  if (brain.toolEntropies.length > 2000) brain.toolEntropies.splice(0, brain.toolEntropies.length - 2000);
  drawSparkline();
}

function brainOnToolDivergence(ev) {
  brain.divergences.push({ at: brain.toolEntropies.length, tool: ev && ev.tool ? ev.tool : '?' });
  if (brain.divergences.length > 200) brain.divergences.splice(0, brain.divergences.length - 200);
  drawSparkline();
}

function brainTurnSeparator() {
  var tail = document.getElementById('brain-tail');
  var last = tail.lastElementChild;
  if (last && last.classList.contains('turn-sep')) return; // nothing rendered since last sep
  brain.turnCount++;
  var sep = document.createElement('div');
  sep.className = 'turn-sep';
  sep.textContent = '\u2014 turn ' + brain.turnCount + ' \u2014';
  tail.appendChild(sep);
  while (tail.childElementCount > 200) tail.removeChild(tail.firstElementChild);
}

function drawSparkline() {
  var canvas = document.getElementById('brain-sparkline');
  if (!canvas) return;
  if (canvas.clientWidth === 0) return; // pane hidden — skip to avoid zero-width distortion
  var ctx = canvas.getContext('2d');
  canvas.width = canvas.clientWidth || canvas.offsetWidth || 600;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  var xs = brain.entropies.slice(-canvas.width);
  var ts = brain.toolEntropies.slice(-canvas.width);
  if (!xs.length && !ts.length) return;
  var allH = xs.map(function(p) { return p.h; }).concat(ts.map(function(p) { return p.h; })).concat([Math.log(8)]);
  var hMax = Math.max.apply(null, allH);
  // thinking/output series (blue/green, red on a >2σ spike)
  if (xs.length) {
    var sum = xs.reduce(function(a, p) { return a + p.h; }, 0);
    var mean = sum / xs.length;
    var variance = xs.reduce(function(a, p) { return a + (p.h - mean) * (p.h - mean); }, 0) / xs.length;
    var sd = Math.sqrt(variance);
    for (var i = 0; i < xs.length; i++) {
      var p = xs[i];
      var y = canvas.height - (p.h / hMax) * canvas.height;
      var spike = p.h > mean + 2 * sd;
      ctx.fillStyle = spike ? BRAIN_COLORS.spike : (p.kind === 'thinking' ? BRAIN_COLORS.thinking : BRAIN_COLORS.answer);
      ctx.fillRect(i, y, 1, canvas.height - y);
    }
  }
  // tool-selection series (amber overlay)
  for (var j = 0; j < ts.length; j++) {
    var tp = ts[j];
    var ty = canvas.height - (tp.h / hMax) * canvas.height;
    ctx.fillStyle = BRAIN_COLORS.tool;
    ctx.fillRect(j, ty, 1, canvas.height - ty);
  }
  // divergence pips: red down-triangle at the top, at the tool-series x-position
  var tOffset = Math.max(0, brain.toolEntropies.length - ts.length); // absolute 'at' -> visible x
  for (var k = 0; k < brain.divergences.length; k++) {
    var dv = brain.divergences[k];
    var dx = dv.at - tOffset;
    if (dx < 0 || dx > canvas.width) continue;
    ctx.fillStyle = BRAIN_COLORS.loop;
    ctx.beginPath();
    ctx.moveTo(dx - 3, 0);
    ctx.lineTo(dx + 3, 0);
    ctx.lineTo(dx, 7);
    ctx.closePath();
    ctx.fill();
  }
  canvas.onmousemove = function(ev) {
    var ix = Math.floor(ev.offsetX);
    var tip = document.getElementById('brain-tooltip');
    // a divergence marker under the cursor takes priority
    var near = null;
    for (var m = 0; m < brain.divergences.length; m++) {
      if (Math.abs((brain.divergences[m].at - tOffset) - ix) <= 3) { near = brain.divergences[m]; break; }
    }
    if (near) {
      var te = brain.toolEntropies[near.at] || brain.toolEntropies[near.at - 1];
      tip.hidden = false;
      tip.style.left = ev.pageX + 'px';
      tip.style.top = (ev.pageY - 10) + 'px';
      tip.textContent = 'divergence: ' + near.tool + (te ? ('  H=' + te.h.toFixed(2)) : '');
      return;
    }
    var p = xs[ix] || ts[ix];
    if (!p || !p.top || !p.top.length) { tip.hidden = true; return; }
    tip.hidden = false;
    tip.style.left = ev.pageX + 'px';
    tip.style.top = (ev.pageY - 10) + 'px';
    tip.textContent = p.top.map(function(t) {
      return JSON.stringify(t.token) + ' ' + (Math.exp(t.logprob) * 100).toFixed(1) + '%';
    }).join('  ');
  };
  canvas.onmouseleave = function() {
    var tip = document.getElementById('brain-tooltip');
    if (tip) tip.hidden = true;
  };
}

(function() {
  var tail = document.getElementById('brain-tail');
  if (tail) {
    tail.addEventListener('scroll', function() {
      brain.paused = this.scrollTop + this.clientHeight < this.scrollHeight - 8;
    });
  }
})();

function brainLoadReplayIndex(sessionId) {
  return fetch('/api/thinking/turns?session=' + encodeURIComponent(sessionId))
    .then(function(r) { if (!r.ok) throw new Error('not ok'); return r.json(); })
    .then(function(turns) {
      var sel = document.getElementById('brain-turn-select');
      if (!sel || !Array.isArray(turns)) return;
      sel.innerHTML = turns.map(function(t) {
        return '<option value="' + Number(t.turn) + '">turn ' + Number(t.turn) + ' \u00b7 ' + Number(t.tokenCount) + ' tok</option>';
      }).join('');
      sel.dataset.session = sessionId;
    })
    .catch(function(err) { console.warn('[brain] load replay index:', err); });
}

(function() {
  var btn = document.getElementById('brain-replay-load');
  if (btn) {
    btn.onclick = function() {
      var sel = document.getElementById('brain-turn-select');
      if (!sel || !sel.dataset.session) return;
      fetch('/api/thinking?session=' + encodeURIComponent(sel.dataset.session) + '&turn=' + encodeURIComponent(sel.value))
        .then(function(r) { if (!r.ok) throw new Error('not ok'); return r.json(); })
        .then(function(rec) {
          var tail = document.getElementById('brain-tail');
          if (!tail) return;
          tail.innerHTML = '';
          var replaySep = document.createElement('div');
          replaySep.className = 'turn-sep';
          replaySep.textContent = '\u2014 replay: turn ' + Number(sel.value) + ' \u2014';
          tail.appendChild(replaySep);
          brainOnThinking(rec.text || '');
        })
        .catch(function(err) { console.warn('[brain] replay turn fetch:', err); });
    };
  }
})();

function brainMaybeCloseThinking() {
  var tail = document.getElementById('brain-tail');
  if (!tail) return;
  var c = tail.lastElementChild;
  if (c && c.classList.contains('thinking')) c.classList.add('done');
}
// ── Brain workspace panel (Tier 2/3) ─────────────────────────
var brainWorkspace = { rows: [] };  // last N readouts

// Name the dependency that is actually missing. The old text said "unpatched
// server" for every entropy-only, which is wrong in the common case: the binary
// is patched but was launched without LLAMA_ACTIVATIONS_LAYERS, so it serves
// /activations and returns nothing forever. That message cost an afternoon.
function brainTierReason(msg, tier) {
  if (tier === 'live') return '';
  if (tier === 'record-only') return 'jlens sidecar down (port 9163) — activations recorded, no readout';
  var why = [];
  if (msg.tapConfigured === false) why.push('activation tap not configured (LLAMA_ACTIVATIONS_LAYERS unset at engine start — needs a restart)');
  else if (msg.tap === false) why.push('activation tap not answering (unpatched server, or llama-server down)');
  if (msg.lens === false) why.push('jlens sidecar down (port 9163)');
  return why.length ? 'entropy only — ' + why.join('; ') : 'entropy only';
}

/**
 * Which model the lens was computed for, as the sidecar reports it (brain.tier `lensModel`).
 * The page holds no model name: a lens recomputed for another model relabels this by itself.
 */
function brainLensLabel(msg) {
  if (!msg || msg.lens !== true) return '';
  if (!msg.lensModel) return 'lens: the sidecar does not report which model it was computed for';
  return 'lens computed for ' + msg.lensModel + ' · a readout means what it says only while that is the model being served';
}

function brainOnTier(msg) {
  var tier = msg.tier || 'entropy-only';
  var badge = document.getElementById('brain-tier-badge');
  if (badge) badge.textContent = tier;
  var lensEl = document.getElementById('brain-lens-model');
  if (lensEl) lensEl.textContent = brainLensLabel(msg);
  var status = document.getElementById('brain-workspace-status');
  if (status) status.textContent = brainTierReason(msg, tier);
  brainFillLayers(msg.layers, msg.layer);
}

function brainFillLayers(layers, engineLayer) {
  var sel = document.getElementById('brain-layer');
  if (!sel || !Array.isArray(layers) || layers.length === 0) return;
  var current = sel.value;
  sel.innerHTML = layers.map(function (l) {
    return '<option value="' + Number(l) + '">' + Number(l) + '</option>';
  }).join('');
  // Keep the user's pick if still valid; otherwise mirror the engine's active layer
  if (current && layers.indexOf(Number(current)) !== -1) sel.value = current;
  else if (engineLayer != null && layers.indexOf(Number(engineLayer)) !== -1) sel.value = String(engineLayer);
}

document.getElementById('brain-layer').addEventListener('change', function () {
  fetch('/api/brain/layer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ layer: Number(this.value) }),
  }).then(function (r) { if (!r.ok) console.warn('[brain] layer switch rejected:', r.status); })
    .catch(function (e) { console.warn('[brain] layer switch failed', e); });
});

function brainOnWorkspace(msg) {
  brainWorkspace.rows.push(msg);
  if (brainWorkspace.rows.length > 40) brainWorkspace.rows.shift();
  var el = document.getElementById('brain-concepts');
  if (!el) return;
  el.innerHTML = brainWorkspace.rows.slice(-12).reverse().map(function (r) {
    return '<div class="ws-row"><span class="ws-pos">@' + Number(r.pos) + '</span>' +
      (r.top || []).slice(0, 8).map(function (t) {
        var op = Math.max(0.25, Math.min(1, t.p * 3));
        return '<span class="ws-concept" style="opacity:' + op + '">' + escHtml(t.token) + '</span>';
      }).join('') + '</div>';
  }).join('');
}

// Populate replay index from the newest session that HAS thinking records.
// (/api/sessions lists ledger outcomes — the live session isn't in it until
// it ends, and old ledger sessions may have no thinking files.)
function brainFetchLatestSessionForReplay() {
  fetch('/api/thinking/sessions')
    .then(function(r) { if (!r.ok) throw new Error('not ok'); return r.json(); })
    .then(function(ids) {
      if (!Array.isArray(ids) || !ids.length) return;
      brainLoadReplayIndex(ids[0]); // newest-first by the server
    })
    .catch(function(err) { console.warn('[brain] fetch thinking sessions:', err); });
}
brainFetchLatestSessionForReplay();

