// ── Standalone Mode ──────────────────────────────────────────

function enterStandaloneMode() {
  if (state.sessionActive) return;

  document.getElementById('connLabel').textContent = 'No active session \u2014 showing historical data';
  enableControls(false);

  // Fetch historical events
  fetch('/api/history')
    .then(function(r) { return r.json(); })
    .then(function(events) {
      if (!Array.isArray(events)) return;
      for (var i = 0; i < events.length; i++) {
        var e = events[i];
        if (!e || !e.data) continue;
        var evt = e.data || e;
        if (evt.type === 'tool.start') {
          var name = evt.toolName || 'unknown';
          if (!state.tools[name]) state.tools[name] = { success: 0, failure: 0 };
        }
        if (evt.type === 'tool.complete') {
          var tName = evt.toolName || 'unknown';
          if (!state.tools[tName]) state.tools[tName] = { success: 0, failure: 0 };
          if (evt.isError) state.tools[tName].failure++;
          else state.tools[tName].success++;
        }
      }
      render();
    })
    .catch(function() { /* no history available */ });

  // Fetch params
  fetchParams();

  // Fetch predictions
  fetch('/api/predictions')
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (data) state.predictions = data;
      render();
    })
    .catch(function() {});

  // Fetch contracts
  fetch('/api/contracts')
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (data && data.active) state.contract = data.status || null;
      render();
    })
    .catch(function() {});
}

function fetchPredictions() {
  fetch('/api/predictions')
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (data) { state.predictions = data; render(); }
    })
    .catch(function() {});
}

function fetchContracts() {
  fetch('/api/contracts')
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (data) { state.contract = data.status || null; }
      else { state.contract = null; }
      render();
    })
    .catch(function() {});
}

/**
 * Seed the Governance tab's connection panel and the project strip from
 * /api/session, so a reload shows the live conversation (turns, context, the
 * bound project) instead of `Turns: 0` and `0 / 0 tokens` until the next
 * event. The turns are the engine's count and nothing else (readTurnCount asks
 * for them again as they change); a live context.status frame is never
 * overwritten by the snapshot. contextUsed null
 * means nothing measured yet — the gauge stays empty, not a made-up 0 (F16).
 */
function seedSessionCounters(data) {
  if (typeof data.turns === 'number') state.turnCount = data.turns;
  if (!state.context && typeof data.contextUsed === 'number' && data.contextLength) {
    var util = Math.min(1, data.contextUsed / data.contextLength);
    state.context = { estimatedTokens: data.contextUsed, contextLength: data.contextLength,
      utilization: util, action: util > 0.8 ? 'compact' : 'proceed' };
  }
  var p = data.project;
  showConnProject(p);
  // The strip, before the on-connect project.opened frame draws the pane.
  if (p && p.slug && !projectsState.active) {
    document.getElementById('chatProjectLabel').textContent =
      'Project: ' + (projectsState.names[p.slug] || p.slug) + ' › ' + (p.title || 'new chat');
    document.getElementById('chatProjectStrip').classList.add('visible'); if (typeof showChatAttach === 'function') showChatAttach(true);
  }
}

/** The connection panel's Project row: the bound project chat, or hidden in the coding session. */
function showConnProject(p) {
  // An older answer of /api/session may say no project after the engine's own frame has named one.
  if (typeof showChatName === 'function') showChatName(p && p.slug ? p : projectsState.active);
  var row = document.getElementById('connProjectRow');
  if (!row) return;
  if (p && p.slug) {
    document.getElementById('connProject').textContent = (projectsState.names[p.slug] || p.slug) + ' › ' + (p.title || 'new chat');
    row.classList.remove('hidden');
  } else {
    row.classList.add('hidden');
  }
}

function fetchSessionState() {
  // Hydrate full dashboard state from REST — handles reload, late connect, reconnect
  var seq = projectsState.connectSeq;
  // This runs again on every reconnect. Each read below happens every time; each repeating timer
  // is started by the first run only. Started every time and never cleared, N reconnects left
  // N+1 copies of all five polls running (F234 follow-up e).
  var firstRun = !fetchSessionState.timersStarted;
  fetchSessionState.timersStarted = true;
  fetch('/api/session')
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (data && data.model) {
        // Engine has a session — activate immediately, don't wait for WS events
        state.model = data.model;
        if (data.contextLength) setSlider('sliderCtxLen', 'valCtxLen', data.contextLength);
        if (data.tier) state.tier = data.tier;
        if (data.projectPath) setCodingCwd(data.projectPath);
        activateSession(data.contextLength);
      }
      if (data) {
        seedSessionCounters(data);
        // Tests lift this function alone, hence the typeof guard (as for brainOffNotice below).
        if (typeof seedToolRouting === 'function') seedToolRouting(data.toolRouting);
        // The model that answers, in the Chat header (and the list, on the desk).
        if (typeof loadModels === 'function') loadModels();
        render();
      }
      // Brain tab: say when the brain or the lens is off for this engine (tests
      // lift this function alone, hence the typeof guard, as for applyRunState).
      if (data && typeof brainOffNotice === 'function') {
        var bn = document.getElementById('brainOffNotice');
        var notice = brainOffNotice(data.brain, data.lens);
        if (bn) { bn.hidden = notice === null; bn.textContent = notice || ''; }
      }
      // Is a turn running, and what is it waiting on? Applied after the frames
      // this page missed (whenReplayed), so a turn that ended meanwhile has
      // ended from its own message.complete; decisions still open are never
      // replayed and are drawn from `pending` here.
      if (typeof applyRunState === 'function') {
        if (typeof whenReplayed === 'function') whenReplayed(function() { applyRunState(data); });
        else applyRunState(data);
      }
      // What the engine holds — `project` (null: none, as after a restart) and
      // whether it is busy in the coding session — against the chat this pane shows.
      reconcileProjectBinding(seq, data || undefined);
      // A page that has just loaded chooses what it opens on from the same answer (chat-open.js).
      if (data && typeof openingHears === 'function') openingHears(data.project === undefined ? undefined : data.project, data.processing === true || (data.pending || []).length > 0);
    })
    .catch(function(err) {
      console.warn('[session] /api/session: ' + err.message);
      reconcileProjectBinding(seq, undefined, err.message);
      // Whether a turn runs is not known, so none is put at risk.
      if (typeof openingHears === 'function') openingHears(undefined, true);
    });

  // Hydrate + poll governance every 3 seconds (tok/s, stuck, health).
  // MERGE, never replace: /api/governance serves CyberneticsGovernance.getReport(),
  // which carries none of `invariants`, `routing`, `brain`, `posiwidLive` or
  // `ultrastable` — those ride only the per-model-call `governance.status` frame.
  // Replacing blanked all five Governance rows from the first poll after each
  // frame until the next one, i.e. for the whole of any tool call over 3s.
  function pollGovernance() {
    fetch('/api/governance').then(function(r) { return r.json(); }).then(function(data) {
      if (data && data.status) { state.governance = Object.assign({}, state.governance || {}, data); render(); }
    }).catch(function() {});
  }
  pollGovernance();
  if (firstRun) setInterval(pollGovernance, 3000);

  // The model being waited for: asked every five seconds while a turn is open (pollModelWait).
  if (firstRun) setInterval(function() { pollModelWait(); }, 5000);

  // F143: while a tool call is in flight the engine streams nothing, so
  // without this the feed freezes. Tick the elapsed time there, and in the
  // chat's status line and its running steps (tickChatTurn).
  if (firstRun) setInterval(function() {
    var running = false;
    for (var i = 0; i < state.toolFeed.length; i++) {
      if (state.toolFeed[i].status === 'running') { running = true; break; }
    }
    if (running) renderToolFeed();
    if (typeof tickChatTurn === 'function') tickChatTurn();
  }, 1000);

  // Mission mode: when dispatch launched this engine, show the Mission panel
  // and hide the panels that carry no signal during an unattended run.
  // `lastLiveMission` (page level, below the Missions panel's builders): the
  // Missions panel draws the live mission on top from this poll's last answer.
  function pollMission() {
    fetch('/api/mission').then(function(r) { return r.json(); }).then(function(m) {
      var wasLive = !!(lastLiveMission && lastLiveMission.active);
      lastLiveMission = m;
      if (wasLive || (m && m.active)) renderMissionHistory();
      // No mission (an interactive chat, a project): no Mission panel.
      if (!m || !m.active) {
        document.body.classList.remove('mission-mode');
        document.getElementById('panelMission').classList.add('hidden');
        return;
      }
      document.body.classList.add('mission-mode');
      document.getElementById('panelMission').classList.remove('hidden');
      document.getElementById('missionMarker').textContent = '"' + m.marker + '"';
      var seen = document.getElementById('missionMarkerSeen');
      seen.textContent = m.markerSeen ? 'YES' : 'not yet';
      seen.style.color = m.markerSeen ? 'var(--ok)' : '';
      document.getElementById('missionCommits').textContent =
        m.commitsSinceBase + ' (baseline ' + String(m.base).slice(0, 7) + ')' +
        (m.gitStale ? ' — git slow, showing last known' : '');
      document.getElementById('missionBudget').textContent =
        m.toolCalls != null && m.maxIterations
          ? m.toolCalls + ' / ' + m.maxIterations + ' (' + Math.round(100 * m.toolCalls / m.maxIterations) + '%)'
          : (m.toolCalls != null ? String(m.toolCalls) : '—');
      document.getElementById('missionCheck').textContent =
        m.checkCmd ? 'driver runs: ' + m.checkCmd : 'no check-cmd';
      var list = document.getElementById('missionCommitList');
      list.innerHTML = '';
      (m.recentCommits || []).forEach(function(line) {
        var div = document.createElement('div');
        div.textContent = line;
        list.appendChild(div);
      });
    }).catch(function() {});
  }
  pollMission();
  if (firstRun) setInterval(pollMission, 10000);

  // Campaign panel (Phase 2c-ii): every campaign under ~/.cynco/campaigns,
  // independent of Mission mode — the panel is useful between waves too, when
  // no engine session is a mission at all. Rebuilt from scratch each poll: the
  // set of campaigns, their proposals and their wave counts can all change
  // between polls and there is no stable id to patch a single row against.
  // Phase 4 ruling 4: the campaign checklist off the last GRADED wave — the
  // reading is campaign-to-date already. A stop or fault record written after
  // it carries no reading and is skipped (the --autopoiesis verb reads the same
  // wave); no wave with a reading at all prints a dash.
  function campaignAutopoiesisText(waves) {
    var a = null;
    for (var i = (waves ? waves.length : 0) - 1; i >= 0; i--) {
      if (waves[i] && waves[i].autopoiesis) { a = waves[i].autopoiesis; break; }
    }
    if (!a) return '—';
    if (a.assessError) return 'unassessed — ' + a.assessError;
    var missing = a.missing || [];
    return (6 - missing.length) + '/6' + (missing.length ? ' — missing ' + missing.join(', ') : '');
  }

  // Phase 7 ruling 5: one wave's gate progress off /api/campaign's
  // waves[].progress — the readings and shadow decisions the runner wrote to
  // the WAVE RECORD at verdict (never a live probe: a wave in flight has none).
  // Fails over the wave clock, from (0, start count); a fault reading is no
  // measurement and is left off the line; each fired shadow decision is a
  // filled circle on the curve. Only numbers reach the markup — the rule name
  // in a circle's <title> is escaped. '' when there is nothing to draw.
  // A measured reading is one with a count and no fault (T7-M2: a reading
  // whose clock was unknown still counts and is listed); only one with an
  // elapsedFraction has an x to be drawn at, clamped to [0, 1] (T7-M3).
  function campaignProgressMeasured(p) {
    return ((p && p.readings) || []).filter(function(r) {
      return r && !r.fault && typeof r.fails === 'number';
    });
  }
  function campaignProgressSvg(p) {
    var measured = campaignProgressMeasured(p).filter(function(r) { return typeof r.elapsedFraction === 'number'; });
    if (!measured.length) return '';
    var start = typeof p.startFails === 'number' ? p.startFails : null;
    var scale = Math.max(start || 0, 1);
    measured.forEach(function(r) { scale = Math.max(scale, r.fails); });
    var n = function(v) { return String(Math.round(v * 100) / 100); };
    var y = function(f) { return n(24 - 24 * f / scale); };
    var x = function(at) { return n(Math.min(1, Math.max(0, at)) * 100); };
    var pts = [];
    if (start !== null && measured[0].elapsedFraction > 0) pts.push('0,' + y(start));
    measured.forEach(function(r) { pts.push(x(r.elapsedFraction) + ',' + y(r.fails)); });
    var esc = function(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
    var circles = '';
    var decisions = p.decisions || {};
    Object.keys(decisions).forEach(function(rule) {
      (decisions[rule].firedAt || []).forEach(function(at) {
        if (typeof at !== 'number') return;
        // The count in force at that tick: the last reading at or before it.
        var f = start !== null ? start : measured[0].fails;
        measured.forEach(function(r) { if (r.elapsedFraction <= at) f = r.fails; });
        circles += '<circle cx="' + x(at) + '" cy="' + y(f) + '" r="1.5" fill="currentColor"><title>' +
          esc(rule) + ' fired at ' + Math.round(at * 100) + '%</title></circle>';
      });
    });
    return '<svg viewBox="0 0 100 24" xmlns="http://www.w3.org/2000/svg" width="100" height="24" preserveAspectRatio="none" style="vertical-align:middle;overflow:visible">' +
      '<polyline fill="none" stroke="currentColor" stroke-width="1" points="' + pts.join(' ') + '"/>' + circles + '</svg>';
  }

  // The curve's label, { text, title }: start → last count, how many readings
  // measured and faulted, each rule's fired/decided; per-reading sha7s and
  // fault reasons on the tooltip.
  function campaignProgressText(p) {
    if (!p) return { text: 'no gate curve (wave predates Phase 6, or the runner did not wait on it)', title: '' };
    var readings = p.readings || [];
    var measured = campaignProgressMeasured(p);
    var faults = readings.filter(function(r) { return r && r.fault; }).length;
    var start = typeof p.startFails === 'number' ? p.startFails : (measured.length ? measured[0].fails : null);
    var parts = [measured.length ? (start === null ? '?' : start) + ' → ' + measured[measured.length - 1].fails + ' fails' : 'no measured reading'];
    parts.push(measured.length + ' reading' + (measured.length === 1 ? '' : 's') + (faults ? ', ' + faults + ' fault' + (faults === 1 ? '' : 's') : ''));
    var decisions = p.decisions || {};
    Object.keys(decisions).forEach(function(rule) {
      parts.push(rule + ' ' + decisions[rule].fired + '/' + decisions[rule].n + ' fired');
    });
    var title = readings.map(function(r) {
      if (!r) return '';
      if (r.fault) return 'fault: ' + r.fault;
      return (typeof r.elapsedFraction === 'number' ? Math.round(r.elapsedFraction * 100) : '?') + '% ' + (r.sha7 || '?') + ' ' + r.fails + ' fails';
    }).join('\n');
    return { text: parts.join(' · '), title: title };
  }

  // Governance POSIWID: v1 alone for a wave that predates v2 (Phase 7 ruling
  // 4); 'v1 <verdict> | v2 <verdict> (e of t earned)' when v2 exists. Works on
  // the campaign's raw last-wave reading and on a wave's reduced one alike.
  function campaignGovernanceText(g) {
    if (!g) return '—';
    var v1 = g.verdict + (g.onsetWave ? ' (drift onset wave ' + g.onsetWave + ')' : '');
    if (!g.v2) return v1;
    var s = g.v2.stated;
    return 'v1 ' + v1 + ' | v2 ' + (g.v2.verdict || 'unmeasured') +
      (s && typeof s.earned === 'number' && typeof s.total === 'number' ? ' (' + s.earned + ' of ' + s.total + ' earned)' : '');
  }

  // Phase 5 ruling 2: the scoreboard (scripts/cynco-scoreboard.mjs). Unmeasured
  // is null with its reason — printed as a dash, the reason on the row's
  // tooltip, never as 0 (F16).
  function scoreboardNum(v, digits) {
    if (typeof v !== 'number' || !isFinite(v)) return '—';
    // No digits: a count (waves per campaign) — whole as-is, a pooled mean to one place.
    if (digits == null) return v % 1 === 0 ? String(v) : v.toFixed(1);
    return v.toFixed(digits);
  }

  // A PASS/GPU-h whose hours include a fault's wall-clock upper bound is a
  // floor: printed with '≥ ', the per-wave reason on the tooltip (review I2).
  function scoreboardFloor(b) {
    return b && b.passRatePerGpuHourIsLowerBound === true && typeof b.passRatePerGpuHour === 'number' && isFinite(b.passRatePerGpuHour) ? '≥ ' : '';
  }

  // One campaign's row, off /api/campaign's campaigns[].scoreboard: the five
  // headline numbers; { text, title } so the reasons ride the tooltip.
  function campaignScoreboardText(sb) {
    if (!sb) return { text: '—', title: 'no wave record carries a scoreboard yet' };
    var gl = sb.gateLinesFixedPerLandedWave, hi = sb.humanInterventionsPerWave, rp = sb.perRulePrecision;
    var rules = '—';
    if (rp && typeof rp.predictive === 'number' && typeof rp.total === 'number') {
      rules = rp.predictive + '/' + rp.total;
      if (rp.best && typeof rp.best.precision === 'number') rules += ' (best ' + rp.best.id + ' ' + Math.round(rp.best.precision * 100) + '%)';
      // The learner's best M1.* row (not a rule; not in the count).
      if (rp.learner && typeof rp.learner.precision === 'number') rules += ' · learner ' + rp.learner.id + ' ' + Math.round(rp.learner.precision * 100) + '%';
    }
    // Which wave record the numbers were read off: a stop or fault written
    // after it carries no board, so the row says how current it is.
    var text = (typeof sb.wave === 'number' ? 'wave ' + sb.wave + ': ' : '') +
      'PASS/GPU-h ' + scoreboardFloor(sb) + scoreboardNum(sb.passRatePerGpuHour, 3) +
      ' · waves/campaign ' + scoreboardNum(sb.wavesPerCampaign) +
      ' · lines fixed/landed wave ' + scoreboardNum(gl ? gl.value : null, 2) +
      ' · human acts/wave ' + scoreboardNum(hi ? hi.value : null, 2) +
      ' · rules predictive ' + rules;
    return { text: text, title: (sb.unmeasured || []).join('\n') };
  }

  // The pooled line at the top of the panel, off /api/campaign's `pooled`
  // (pooledScoreboard). Exclusions and unmeasured reasons on the tooltip.
  function pooledScoreboardText(p) {
    if (!p) return { text: '—', title: '' };
    if (p.error) return { text: 'unmeasured — ' + p.error, title: '' };
    var gl = p.gateLinesFixedPerLandedWave, hi = p.humanInterventionsPerWave;
    var text = p.campaigns + ' campaigns, ' + p.decided + ' decided, ' + p.waves + ' waves — ' +
      'PASS/GPU-h ' + scoreboardFloor(p) + scoreboardNum(p.passRatePerGpuHour, 3) +
      ' · waves/campaign ' + scoreboardNum(p.wavesPerCampaign) +
      ' · lines fixed/landed wave ' + scoreboardNum(gl ? gl.value : null, 2) +
      ' · human acts/wave ' + scoreboardNum(hi ? hi.value : null, 2) +
      ' · supervision $/wave ' + scoreboardNum(p.supervisionDollarsPerWave, 2);
    // A campaign left out of the pool is named on the line itself (its id),
    // with the reason on the tooltip — never silently missing (F16).
    var excluded = p.excluded || [];
    if (excluded.length) text += ' · excluded ' + excluded.map(function(e) { return String(e).split(':')[0]; }).join(', ');
    var notes = (p.unmeasured || []).concat(excluded.map(function(e) { return 'excluded: ' + e; }));
    return { text: text, title: notes.join('\n') };
  }

  // One "Label: value" row, built with textContent — the values come off disk.
  function campaignRowEl(label, value, title) {
    var row = document.createElement('div');
    var l = document.createElement('span');
    l.className = 'label';
    l.textContent = label + ': ';
    var v = document.createElement('span');
    v.className = 'value';
    v.textContent = String(value);
    row.appendChild(l);
    row.appendChild(v);
    if (title) row.title = title;
    return row;
  }

  function pollCampaign() {
    fetch('/api/campaign').then(function(r) { return r.json(); }).then(function(data) {
      var panel = document.getElementById('panelCampaign');
      var list = document.getElementById('campaignList');
      // Shown whenever a campaign exists — operators watch it between waves too;
      // hidden only when there are no campaigns at all.
      if (!data || !data.campaigns || !data.campaigns.length) { panel.classList.add('hidden'); return; }
      panel.classList.remove('hidden');
      list.innerHTML = '';
      // Phase 5 ruling 2: the pooled scoreboard, one line at the top — the
      // harness's headline numbers over every runner-driven campaign.
      var pooled = pooledScoreboardText(data.pooled);
      var pooledBlock = document.createElement('div');
      pooledBlock.className = 'gov-stats';
      pooledBlock.style.marginTop = '4px';
      pooledBlock.appendChild(campaignRowEl('Scoreboard (pooled)', pooled.text, pooled.title));
      list.appendChild(pooledBlock);
      // Roadmap is a single top-level line, not per campaign — skip it
      // entirely when the roadmap file could not be read (null), rather than
      // rendering a line that claims every campaign is in some unknown state.
      if (data.roadmap) {
        var roadmapBlock = document.createElement('div');
        roadmapBlock.className = 'gov-stats';
        roadmapBlock.style.marginTop = '4px';
        var roadmapText = data.roadmap.map(function(r) { return r.id + ' ' + r.status; }).join(' · ');
        roadmapBlock.appendChild(campaignRowEl('Roadmap', roadmapText));
        list.appendChild(roadmapBlock);
      }
      data.campaigns.forEach(function(c) {
        var block = document.createElement('div');
        block.className = 'gov-stats';
        block.style.marginTop = '4px';
        // Spec r9: the last FAIL lines verbatim, not a count. One fail prints
        // its whole line; several print the count and the first, with all of
        // them on the row's tooltip — a dozen gate lines would otherwise push
        // every other row off the panel.
        var fails = c.lastFails || [];
        var failText = fails.length === 0 ? 'none'
          : (fails.length === 1 ? fails[0] : fails.length + ' — ' + fails[0]);
        // Authoring: same "verbatim on the row, detail in the title" split as
        // Last fails above — the problems list can run to several lines and
        // must not push every other row off the panel.
        var authoring = c.authoring;
        var authoringText = (authoring && authoring.missionId ? authoring.missionId : '—') +
          ' · verified ' + (authoring && authoring.verified != null ? (authoring.verified ? 'yes' : 'no') : '—') +
          ' · check ' + (authoring && authoring.lastCheck ? (authoring.lastCheck.ok ? 'ok' : 'failing') : '—') +
          ' · sealed ' + (authoring && authoring.sealedAt ? authoring.sealedAt : '—');
        var authoringProblems = (authoring && authoring.lastCheck && authoring.lastCheck.problems) ? authoring.lastCheck.problems : [];
        var board = campaignScoreboardText(c.scoreboard);
        // The anchor a mission row's campaign link scrolls to (focusCampaign).
        block.id = 'campaign-' + c.id;
        if (campaignFocus === c.id) block.classList.add('campaign-focus');
        var home = c.home || {};
        var specRow = campaignSpecText(c.spec);
        var rows = [
          ['Campaign', c.id + (c.id === data.active ? ' (ACTIVE)' : '')],
          // Where it works: the spec's own home, CivKings' values where the spec names none.
          ['Repository', home.repo || '—'],
          ['Held-out family', home.heldoutFamily || '—'],
          ['Spec', specRow.text, specRow.title],
          ['Roadmap line', c.roadmapLine ? c.roadmapLine.id + ' ' + c.roadmapLine.status + (c.roadmapLine.name ? ' — ' + c.roadmapLine.name : '') : (home.roadmap ? 'not on ' + home.roadmap : 'no roadmap')],
          ['Wave', c.waveCount + (c.budgetWaves != null ? ' / ' + c.budgetWaves : '')],
          ['Last decision', c.lastDecision ? (c.lastDecision.kind + ' — ' + c.lastDecision.why) : '—'],
          ['Last fails', failText, fails.join('\n')],
          ['Ideation authority', Number(c.ideationAuthority || 0).toFixed(2)],
          ['Invariant overrides', Object.keys(c.invariantOverrides || {}).length
            ? Object.keys(c.invariantOverrides).map(function(k) { return k + ' ' + c.invariantOverrides[k]; }).join(', ')
            : 'none'],
          ['Governance POSIWID', campaignGovernanceText(c.governancePosiwid)],
          ['Autopoiesis', campaignAutopoiesisText(c.waves)],
          ['Scoreboard', board.text, board.title],
          ['In flight', c.inFlight ? ('wave ' + c.inFlight.wave + ' dispatched ' + (c.inFlight.dispatchedAt || '')) : 'no'],
          ['Seat authority', Number(c.gateAuthorAuthority || 0).toFixed(2)],
          ['Authoring', authoringText, authoringProblems.join('\n')],
        ];
        rows.forEach(function(pair) {
          block.appendChild(campaignRowEl(pair[0], pair[1], pair[2]));
        });
        list.appendChild(block);

        var entries = document.createElement('div');
        entries.className = 'decision-list';
        (c.pendingProposals || []).forEach(function(p) {
          var d = document.createElement('div');
          var label = (p.type ? p.type + ' ' : '') + p.name;
          d.textContent = 'PROPOSAL ' + label + ' ' + p.currentValue + ' → ' + p.newValue + ' (max ' + p.max + ') — approve: ' + p.approveCommand;
          entries.appendChild(d);
        });
        (c.waves || []).slice(-5).forEach(function(w) {
          var d = document.createElement('div');
          var verifiedLabel = w.verified === null ? '—' : (w.verified ? 'yes' : 'no');
          d.textContent = 'wave ' + w.wave + ': ' + (w.decision ? w.decision.kind + ' — ' + w.decision.why : '?') +
            ' (verified ' + verifiedLabel + (w.posiwid ? ', POSIWID ' + w.posiwid.verdict : '') +
            (w.governancePosiwid ? ', governance ' + campaignGovernanceText(w.governancePosiwid) : '') + ')';
          entries.appendChild(d);
          // Phase 7 ruling 5: the wave's gate curve, off the wave record only.
          var curve = document.createElement('div');
          curve.style.paddingLeft = '12px';
          var svg = campaignProgressSvg(w.progress);
          if (svg) {
            // Parsed as SVG, not assigned as markup: numbers only, and the one
            // string (a rule name in a <title>) is escaped by the builder.
            // T7-M4: DOMParser returns a <parsererror> document instead of
            // throwing, so a curve that does not parse is never inserted.
            var parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
            if (parsed.getElementsByTagName('parsererror').length === 0) curve.appendChild(document.importNode(parsed.documentElement, true));
            else svg = '';
          }
          var label = campaignProgressText(w.progress);
          var cap = document.createElement('span');
          cap.textContent = (svg ? ' ' : '') + label.text;
          curve.appendChild(cap);
          if (label.title) curve.title = label.title;
          entries.appendChild(curve);
        });
        // A wave in flight has no curve yet: the mid-wave readings reach the
        // wave record at its verdict, never this panel live.
        if (c.inFlight) {
          var pending = document.createElement('div');
          pending.className = 'empty-text';
          pending.textContent = 'wave ' + c.inFlight.wave + ' in flight — its gate curve appears at its verdict (readings are written to the wave record then, never read live)';
          entries.appendChild(pending);
        }
        if (!entries.children.length) {
          var empty = document.createElement('div');
          empty.className = 'empty-text';
          empty.textContent = 'No proposals or graded waves yet';
          entries.appendChild(empty);
        }
        list.appendChild(entries);
      });
    }).catch(function(e) { console.warn('campaign poll failed', e); });
  }
  pollCampaign();
  if (firstRun) setInterval(pollCampaign, 10000);

  fetchPredictions();
  fetchContracts();

  // Hydrate subsystem state
  fetch('/api/subsystems').then(function(r) { return r.json(); }).then(function(data) {
    if (data) {
      state.subsystems = data;
      // Sync trajectory task ID from REST
      if (data.trajectory && data.trajectory.activeTaskId) {
        state.trajectoryTaskId = data.trajectory.activeTaskId;
      }
      renderSubsystems();
    }
  }).catch(function() {});

  // Hydrate + poll training data every 30 seconds
  fetchTrainingData();
  if (firstRun) setInterval(fetchTrainingData, 30000);
}

function fetchParams() {
  fetch('/api/params')
    .then(function(r) { return r.json(); })
    .then(function(params) {
      if (Array.isArray(params)) {
        state.paramMeta = params;
        buildAdvancedTabs();
      }
    })
    .catch(function() {});
}

// ── Session Timer ────────────────────────────────────────────

function startSessionTimer() {
  if (sessionTimer) clearInterval(sessionTimer);
  sessionTimer = setInterval(function() {
    if (state.sessionStart) {
      var elapsed = Date.now() - state.sessionStart.getTime();
      document.getElementById('connDuration').textContent = formatDuration(elapsed);
    }
  }, 1000);
}

