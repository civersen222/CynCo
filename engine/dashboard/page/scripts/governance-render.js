// ── Rendering ────────────────────────────────────────────────

function render() {
  renderConnection();
  renderContext();
  renderGovernance();
  renderS5();
  renderSubsystems();
  renderToolChart();
  renderToolFeed();
  renderContract();
  renderPredictions();
  if (typeof refreshNeedsYou === 'function') refreshNeedsYou();
}

function renderConnection() {
  var dot = document.getElementById('statusDot');
  var label = document.getElementById('connLabel');
  if (state.connected && state.sessionActive) {
    dot.className = 'status-dot connected';
    label.textContent = 'Connected';
  } else if (state.connected) {
    dot.className = 'status-dot connected';
    label.textContent = 'Connected (no session)';
  } else {
    dot.className = 'status-dot disconnected';
    label.textContent = 'No active session';
  }
  // The menu's foot shows the same dot and says it in words, on every screen.
  var chatDot = document.getElementById('chatConnDot');
  if (chatDot) chatDot.className = dot.className;
  var menuConn = document.getElementById('menuConn');
  if (menuConn) menuConn.textContent = state.connected ? 'Connected' : 'Not connected';
  var brainLbl = document.getElementById('brainLabel');
  if (brainLbl) brainLbl.classList.toggle('offline', !state.connected);
  document.getElementById('connModel').textContent = state.model || '\u2014';
  document.getElementById('connTurns').textContent = String(state.turnCount);
  document.getElementById('connTier').textContent = state.tier || '\u2014';
}

function formatDuration(ms) {
  var s = Math.floor(ms / 1000);
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  s = s % 60;
  var parts = [];
  if (h > 0) parts.push(h + 'h');
  parts.push(String(m).padStart(2, '0') + 'm');
  parts.push(String(s).padStart(2, '0') + 's');
  return parts.join(' ');
}

function renderContext() {
  var bar = document.getElementById('ctxBar');
  var text = document.getElementById('ctxText');
  var badge = document.getElementById('ctxAction');

  // Tok/s display — always render regardless of context state
  var tps = state.governance && state.governance.tokPerSec != null ? state.governance.tokPerSec : 0;
  var tpsDisplay = tps > 0 ? tps.toFixed(1) + ' tok/s' : '--';
  var tpsBadge = document.getElementById('tpsBadge');
  if (!tpsBadge) {
    tpsBadge = document.createElement('span');
    tpsBadge.id = 'tpsBadge';
    tpsBadge.style.cssText = 'margin-left:8px;padding:2px 8px;border-radius:4px;font-size:12px;font-weight:600;background:#1e1e2e;color:#dcdcaa;border:1px solid #444;';
    badge.parentNode.insertBefore(tpsBadge, badge.nextSibling);
  }
  tpsBadge.textContent = tpsDisplay;

  if (!state.context) {
    bar.style.width = '0%';
    text.textContent = '0 / 0 tokens (0%)';
    badge.textContent = 'proceed';
    badge.className = 'action-badge proceed';
    return;
  }

  var pct = Math.round(state.context.utilization * 100);
  var est = state.context.estimatedTokens || 0;
  var total = state.context.contextLength || 0;
  var action = state.context.action || 'proceed';

  bar.style.width = pct + '%';
  bar.className = 'progress-fill' + (pct > 80 ? ' critical' : pct > 60 ? ' warn' : '');
  var remaining = total - est;
  var pctLabel = pct <= 40 ? 'healthy' : pct <= 60 ? 'moderate' : pct <= 75 ? 'elevated' : pct <= 90 ? 'HIGH' : 'CRITICAL';
  text.textContent = est.toLocaleString() + ' / ' + total.toLocaleString() + ' tokens (' + pct + '% \u2014 ' + pctLabel + ', ' + remaining.toLocaleString() + ' remaining)';
  badge.textContent = action;
  badge.className = 'action-badge ' + action;
}

// "Retained configs" row: the session-feedback ultrastable instance's retained
// table (`ultrastable.retained`, one key per violation pattern) and the stored
// version it matches (`ultrastable.retainedVersion`, null = nothing stored yet).
// A dash when there is no block, or the block predates the retained store.
function retainedConfigsText(u) {
  if (!u || u.retained == null || typeof u.retained !== 'object') return '—';
  var n = Object.keys(u.retained).length;
  var keys = n + (n === 1 ? ' key' : ' keys');
  return u.retainedVersion != null ? keys + ', v' + u.retainedVersion : keys + ', not stored yet';
}

/** The thinking-cap row: the cap, the ceiling it is under, and the regulator's reason, as text. */
function thinkingCapLabel(tc) {
  if (!tc) return 'not decided \u2014 the launch budget alone';
  var label = tc.cap + ' of ' + tc.ceiling + ' tokens';
  if (!tc.enforced) label += ' (advised, not applied)';
  else if (tc.onRequest != null && tc.onRequest !== tc.cap) label += ', ' + tc.onRequest + ' on the request';
  label += ' \u2014 ' + tc.reason;
  if (tc.endedByCap) {
    var spent = tc.reasoningTokens != null ? ' (about ' + tc.reasoningTokens + ' tokens)' : '';
    label += tc.held === false ? ' \u00b7 the model server did not end the reasoning at it' + spent : ' \u00b7 the reasoning reached it' + spent;
  }
  return label;
}

function renderGovernance() {
  var gov = state.governance;
  var badgeEl = document.getElementById('govHealthBadge');

  if (!gov) {
    badgeEl.innerHTML = '<span class="health-badge healthy">Healthy</span>';
    return;
  }

  var health = (gov.health || 'healthy').toLowerCase();
  var cls = 'healthy';
  if (health.includes('warning') || health.includes('amber')) cls = 'warning';
  else if (health.includes('critical') || health.includes('red')) cls = 'critical';

  badgeEl.innerHTML = '<span class="health-badge ' + cls + '">' + escHtml(gov.health) + '</span>';

  // S3/S4 Balance — color by state
  var balEl = document.getElementById('govBalance');
  var bal = gov.s3s4Balance || 'balanced';
  balEl.textContent = bal;
  balEl.style.color = bal === 'balanced' ? '#4ec9b0' : bal === 'critical' ? '#f44747' : '#dcdcaa';

  // Tool Success — green >90%, yellow 70-90%, red <70%
  var tsEl = document.getElementById('govToolSuccess');
  if (gov.toolSuccessRate != null) {
    var pct = Math.round(gov.toolSuccessRate * 100);
    tsEl.textContent = pct + '%';
    tsEl.style.color = pct >= 90 ? '#4ec9b0' : pct >= 70 ? '#dcdcaa' : '#f44747';
  } else { tsEl.textContent = '\u2014'; }

  // Stuck Turns — green 0, yellow 1-2, orange 3-4, red 5+
  var stEl = document.getElementById('govStuck');
  var stuck = gov.stuckTurns || 0;
  var stuckLabel = stuck === 0 ? '0 \u2014 flowing' : stuck <= 2 ? stuck + ' \u2014 minor' : stuck <= 4 ? stuck + ' \u2014 warning' : stuck + ' \u2014 stuck!';
  stEl.textContent = stuckLabel;
  stEl.style.color = stuck === 0 ? '#4ec9b0' : stuck <= 2 ? '#dcdcaa' : stuck <= 4 ? '#ce9178' : '#f44747';

  // Thinking cap: what the last model call was given to reason with and why. Green at the
  // profile's budget, yellow under it, red when the model server did not hold a cap.
  var tcEl = document.getElementById('govThinkCap');
  tcEl.textContent = thinkingCapLabel(gov.thinkingCap);
  var tc = gov.thinkingCap;
  tcEl.style.color = !tc ? '' : tc.held === false ? '#f44747' : tc.cap < tc.ceiling ? '#dcdcaa' : '#4ec9b0';

  // Variety Ratio — target is ~1.0 (balanced), high = overload, low = underload
  var vrEl = document.getElementById('govVariety');
  if (gov.varietyRatio != null) {
    var vr = gov.varietyRatio;
    var vrLabel = vr.toFixed(2);
    var vBal = gov.varietyBalance || '';
    if (vBal) vrLabel += ' (' + vBal + ')';
    vrEl.textContent = vrLabel;
    vrEl.style.color = vBal === 'balanced' ? '#4ec9b0' : vBal === 'overload' ? '#f44747' : vBal === 'underload' ? '#dcdcaa' : (vr >= 0.7 && vr <= 1.5 ? '#4ec9b0' : vr > 3 ? '#f44747' : '#dcdcaa');
  } else { vrEl.textContent = '\u2014'; }

  // Algedonic Alerts — green 0, yellow 1-2, red 3+
  var alEl = document.getElementById('govAlgedonic');
  var alerts = gov.algedonicAlerts || 0;
  var alertLabel = alerts === 0 ? '0 \u2014 no pain' : alerts <= 2 ? alerts + ' \u2014 mild' : alerts + ' \u2014 distress';
  alEl.textContent = alertLabel;
  alEl.style.color = alerts === 0 ? '#4ec9b0' : alerts <= 2 ? '#dcdcaa' : '#f44747';

  // Axiom Health — green all holding, yellow partial, red none
  var axEl = document.getElementById('govAxioms');
  if (gov.axiomHealth && gov.axiomHealth.total > 0) {
    var h = gov.axiomHealth.holding;
    var t = gov.axiomHealth.total;
    var v = gov.axiomHealth.violations || [];
    var axLabel = h + '/' + t + ' holding';
    if (v.length > 0) axLabel += ' \u2014 ' + v.length + ' violation' + (v.length > 1 ? 's' : '');
    axEl.textContent = axLabel;
    axEl.style.color = h === t ? '#4ec9b0' : h >= t / 2 ? '#dcdcaa' : '#f44747';
    // Tooltip with violation details
    axEl.title = v.length > 0 ? v.join('\n') : 'All axioms holding';
  } else {
    axEl.textContent = 'awaiting data (turn 5+)';
    axEl.style.color = '#555';
  }

  // Invariants (vsm/missionInvariants.ts InvariantSnapshot; null outside
  // mission mode). denialsByInvariant keys are the invariant ids themselves
  // ('edit-gap'/'commit-gap'/'revert'), not camelCase — read as written.
  var invEl = document.getElementById('govInvariants');
  var inv = gov.invariants;
  if (inv) {
    var caps = inv.caps || {};
    var byInv = inv.denialsByInvariant || {};
    invEl.textContent = inv.configuration +
      ' · since edit ' + inv.callsSinceSourceEdit + '/' + caps.editGapCap +
      ' · since commit ' + inv.callsSinceCommit + '/' + caps.commitGapCap +
      ' · denials ' + (inv.denialCount || 0) +
      ' (edit-gap ' + (byInv['edit-gap'] || 0) + ', commit-gap ' + (byInv['commit-gap'] || 0) + ', revert ' + (byInv.revert || 0) + ')';
  } else {
    invEl.textContent = '—';
  }

  // POSIWID, live — vsm/constraintChecks.ts checkToolClassAlignment, one
  // reading per turn against the session's stated purpose model.
  var posEl = document.getElementById('govPosiwidLive');
  posEl.textContent = gov.posiwidLive ? gov.posiwidLive.verdict : '—';

  // The legacy ultrastable instance's viability margin (Plan 1).
  var ultraEl = document.getElementById('govUltrastable');
  ultraEl.textContent = (gov.ultrastable && gov.ultrastable.margin != null) ? gov.ultrastable.margin.toFixed(3) : '—';

  // Its retained-configuration table and stored version (vsm/retainedConfigStore.ts,
  // `session-feedback`). textContent: nothing here is parsed as markup.
  document.getElementById('govRetained').textContent = retainedConfigsText(gov.ultrastable);

  // Brain-tier layer convergence + tool-token entropy digest (engine/brain).
  // null whenever no brain consumer is wired (Ollama, or one that never
  // started); layerConvergence is null until the first sample lands.
  var brainEl = document.getElementById('govLayerConvergence');
  var brain = gov.brain;
  if (brain && brain.layerConvergence) {
    var lc = brain.layerConvergence;
    brainEl.textContent = 'agree ' + (lc.meanAgree != null ? lc.meanAgree.toFixed(2) : '—') +
      ' · depth ' + (lc.meanDepth != null ? lc.meanDepth.toFixed(1) : '—') + ' (' + lc.n + ' positions)' +
      ' · ' + brain.tier;
  } else if (brain) {
    brainEl.textContent = brain.tier + ' — no convergence samples yet';
  } else {
    brainEl.textContent = '—';
  }

  // Verify-first routing (Phase 2b-ii). null whenever the session cannot
  // route at all — interactive, no mission invariants, or no KEEP-GREEN
  // assertion to run.
  var routeEl = document.getElementById('govRouting');
  var routing = gov.routing;
  if (routing) {
    var byKind = routing.byKind || {};
    var byOutcome = routing.byOutcome || {};
    routeEl.textContent = (routing.count || 0) +
      ' (revert ' + (byKind.revert || 0) + ' / low-confidence ' + (byKind['low-confidence-edit'] || 0) + ')' +
      ' · pass ' + (byOutcome.passed || 0) + ' / fail ' + (byOutcome.failed || 0);
  } else {
    routeEl.textContent = '—';
  }
}

/**
 * S5's recommendation in words (`governance.recommendation`): what it would do, why, and that
 * nothing did it. Display only, by the owner's decision of 2026-11-17: a recommendation is
 * advice, and executing a revert is authority to change files that nobody gave. A revert also
 * gets a chat line, because it is the one recommendation about the owner's files.
 */
function recommendationEntry(event) {
  var action = event.action || {};
  var signal = event.signal || '?';
  var parts = [];
  if (action.revert) parts.push('revert the last change');
  if (action.model) parts.push('switch model to ' + action.model);
  if (action.tools && action.tools.length) parts.push('restrict tools to ' + [].concat(action.tools).join(', '));
  if (action.contextAction && action.contextAction !== 'none') parts.push('context: ' + action.contextAction);
  var reason = String(event.description || '');
  var chatLine = null;
  if (action.revert) {
    var said = reason.trim();
    if (said && said.charAt(said.length - 1) !== '.') said += '.';
    chatLine = 'S5 recommends a revert (' + signal + '): ' + said + ' Nothing was reverted: this is advice, and acting on it is yours.';
  }
  return {
    decision: 'recommends (' + signal + '): ' + (parts.length ? parts.join(', ') : 'no action named') + ' · not applied',
    reason: reason,
    chatLine: chatLine,
  };
}

function renderS5() {
  var el = document.getElementById('s5List');
  if (state.s5Decisions.length === 0) {
    el.innerHTML = '<div class="empty-text">No decisions yet</div>';
    return;
  }
  var html = '';
  for (var i = 0; i < state.s5Decisions.length; i++) {
    var d = state.s5Decisions[i];
    var ts = d.ts instanceof Date ? formatTime(d.ts) : '';
    html += '<div class="decision-entry">' +
      '<span class="decision-ts">' + ts + '</span>' +
      '<span class="decision-arrow">\u2192</span>' +
      '<span class="decision-type">' + escHtml(d.decision) + '</span>' +
      '<span class="decision-reason">' + escHtml(d.reason) + '</span>' +
      '</div>';
  }
  el.innerHTML = html;
}

function renderToolChart() {
  var el = document.getElementById('toolBarChart');
  var names = Object.keys(state.tools);
  if (names.length === 0) {
    el.innerHTML = '<div class="empty-text">No tool calls yet</div>';
    return;
  }

  // Build ordered list: TOOL_ORDER first, then any others
  var ordered = [];
  for (var i = 0; i < TOOL_ORDER.length; i++) {
    if (state.tools[TOOL_ORDER[i]]) ordered.push(TOOL_ORDER[i]);
  }
  for (var j = 0; j < names.length; j++) {
    if (ordered.indexOf(names[j]) === -1) ordered.push(names[j]);
  }

  // Find max height
  var maxCount = 0;
  for (var k = 0; k < ordered.length; k++) {
    var t = state.tools[ordered[k]];
    var total = t.success + t.failure;
    if (total > maxCount) maxCount = total;
  }
  if (maxCount === 0) maxCount = 1;

  var barMaxPx = 130;
  var html = '';
  for (var m = 0; m < ordered.length; m++) {
    var tool = state.tools[ordered[m]];
    var sH = Math.round((tool.success / maxCount) * barMaxPx);
    var fH = Math.round((tool.failure / maxCount) * barMaxPx);
    if (sH === 0 && tool.success > 0) sH = 2;
    if (fH === 0 && tool.failure > 0) fH = 2;

    html += '<div class="bar-col">' +
      '<div class="bar-stack">';
    if (tool.success > 0) {
      html += '<div class="bar-segment bar-success" style="height:' + sH + 'px" title="' + tool.success + ' success"></div>';
    }
    if (tool.failure > 0) {
      html += '<div class="bar-segment bar-failure" style="height:' + fH + 'px" title="' + tool.failure + ' failure"></div>';
    }
    html += '</div>' +
      '<div class="bar-label">' + escHtml(ordered[m]) + '</div>' +
      '<div class="bar-count">' + (tool.success + tool.failure) + '</div>' +
      '</div>';
  }
  el.innerHTML = html;
}

function renderToolFeed() {
  var el = document.getElementById('toolFeed');
  if (state.toolFeed.length === 0) {
    el.innerHTML = '<div class="empty-text">Live feed \u2014 waiting for tool calls</div>';
    return;
  }
  var html = '';
  for (var i = 0; i < state.toolFeed.length; i++) {
    var f = state.toolFeed[i];
    var ts = f.ts instanceof Date ? formatTime(f.ts) : '';
    var iconCls = f.status === 'success' ? 'feed-icon-ok' :
                  f.status === 'error' ? 'feed-icon-err' : 'feed-icon-run';
    var icon = f.status === 'success' ? '\u2713' :
               f.status === 'error' ? '\u2717' : '\u25cc';
    // An in-flight call shows how long it has been running. A 22-minute
    // pytest under a 25-minute cap used to sit here as a bare hollow circle
    // while the brain went idle at its 3-minute watchdog -- read from the
    // browser as "totally idle" (F143). The ticker below re-renders this
    // every second while anything is running.
    var latency = f.latency != null ? f.latency + 'ms'
      : (f.status === 'running' && f.startTime ? 'running ' + formatDuration(Date.now() - f.startTime) : '');

    html += '<div class="feed-entry">' +
      '<span class="feed-ts">' + ts + '</span>' +
      '<span class="' + iconCls + '">' + icon + '</span>' +
      '<span class="feed-tool">' + escHtml(f.toolName) + '</span>' +
      '<span class="feed-target">' + escHtml(f.target) + '</span>' +
      '<span class="feed-latency">' + latency + '</span>' +
      '</div>';
  }
  el.innerHTML = html;
}

function renderContract() {
  var el = document.getElementById('contractContent');
  if (!state.contract) {
    el.innerHTML = '<div class="empty-text">No active contract</div>';
    return;
  }

  // state.contract is the text status from getStatus()
  // Parse it into structured data
  var lines = state.contract.split('\n');
  var html = '';
  var title = '';
  var brief = '';
  var assertions = [];
  var summary = '';

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (line.startsWith('Contract: ')) title = line.slice(10);
    else if (line.startsWith('Brief: ')) brief = line.slice(7);
    else if (line.startsWith('Summary: ')) summary = line;
    else if (line.trim().match(/^\d+\.\s+\[/)) assertions.push(line.trim());
  }

  if (title) html += '<div class="contract-title">' + escHtml(title) + '</div>';
  if (brief) html += '<div class="contract-brief">' + escHtml(brief) + '</div>';

  if (assertions.length > 0) {
    html += '<ul class="assertion-list">';
    for (var j = 0; j < assertions.length; j++) {
      var a = assertions[j];
      var cls = 'assert-pending';
      var icon = '\u25cc';
      if (a.includes('[PASS]')) { cls = 'assert-pass'; icon = '\u2713'; }
      else if (a.includes('[FAIL]')) { cls = 'assert-fail'; icon = '\u2717'; }
      var text = a.replace(/^\d+\.\s+\[\w*\s*\]\s*/, '');
      html += '<li><span class="' + cls + '">' + icon + '</span> ' + escHtml(text) + '</li>';
    }
    html += '</ul>';
  }

  if (summary) html += '<div class="contract-summary">' + escHtml(summary) + '</div>';

  el.innerHTML = html;
}

function renderPredictions() {
  var el = document.getElementById('predBody');
  var ids = ['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'H8'];
  var html = '';

  for (var i = 0; i < ids.length; i++) {
    var id = ids[i];
    var name = HYPOTHESIS_NAMES[id] || id;
    var stat = null;

    if (state.predictions && Array.isArray(state.predictions)) {
      for (var j = 0; j < state.predictions.length; j++) {
        if (state.predictions[j].hypothesis === id) {
          stat = state.predictions[j];
          break;
        }
      }
    }

    if (stat && stat.total > 0) {
      var pct = Math.round(stat.hitRate * 100);
      var nullPct = Math.round(stat.nullBaselineRate * 100);
      var diff = pct - nullPct;
      var cls = stat.significantlyBetter ? 'pred-above' : (pct < nullPct ? 'pred-below' : 'pred-none');
      // Three outcomes, not two. "Not significantly better" is NOT "worse" —
      // collapsing them printed H7 (73% vs a 64% null, CI [61.5, 82.3]) in red
      // as "worse than null" while the hit-rate cell beside it read "+9".
      // A hypothesis is only worse when the whole interval sits below the null;
      // when the interval straddles it, the honest answer is that we cannot
      // tell yet.
      var ci = stat.confidenceInterval || [0, 1];
      var significantlyWorse = ci[1] < stat.nullBaselineRate;
      var verdict = stat.total < 10 ? 'need more data'
        : stat.significantlyBetter ? 'better than null'
        : significantlyWorse ? 'worse than null'
        : 'inconclusive';
      var verdictCls = stat.total < 10 ? 'pred-none'
        : stat.significantlyBetter ? 'pred-above'
        : significantlyWorse ? 'pred-below'
        : 'pred-none';
      // An "assumed" null is a hand-written constant nobody measured, so a
      // verdict against one is a guess. The CLI report says so; this panel used
      // to render it identically to a measured baseline.
      var nullNote = stat.nullBaselineSource === 'measured'
        ? 'measured null, n=' + stat.nullBaselineSamples
        : 'ASSUMED null — hand-written constant, not measured';
      html += '<tr title="' + escHtml(name) + ': ' + pct + '% hit rate vs ' + nullPct + '% null baseline (' + (diff >= 0 ? '+' : '') + diff + '%), 95% CI [' + Math.round(ci[0] * 100) + ', ' + Math.round(ci[1] * 100) + ']. ' + verdict + ' (' + nullNote + ')">' +
        '<td>' + id + '</td>' +
        '<td>' + escHtml(name) + '</td>' +
        '<td class="' + cls + '">' + pct + '% <span style="font-size:9px;color:#555">(' + (diff >= 0 ? '+' : '') + diff + ')</span></td>' +
        '<td>' + stat.total + '</td>' +
        '<td>' + nullPct + '%' + (stat.nullBaselineSource === 'measured' ? '' : '<span style="font-size:9px;color:#a80" title="assumed, not measured">*</span>') + '</td>' +
        '<td class="' + verdictCls + '" style="font-size:10px">' + verdict + '</td>' +
        '</tr>';
    } else {
      html += '<tr title="Not yet triggered — waiting for ' + escHtml(name) + ' condition">' +
        '<td>' + id + '</td>' +
        '<td>' + escHtml(name) + '</td>' +
        '<td class="pred-none" style="color:#555">waiting</td>' +
        '<td class="pred-none" style="color:#555">\u2014</td>' +
        '<td class="pred-none" style="color:#555">\u2014</td>' +
        '<td class="pred-none" style="color:#555;font-size:10px">not triggered</td>' +
        '</tr>';
    }
  }

  el.innerHTML = html;
}

