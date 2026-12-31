// ── Subsystem Renderers ──────────────────────────────────────

function renderControlSignals() {
  var cs = state.controlSignals;
  var sub = state.subsystems;

  // Temperature
  var tempEl = document.getElementById('vcTemp');
  var adjEl = document.getElementById('vcAdjust');
  var toolSetEl = document.getElementById('vcToolSet');
  var bonEl = document.getElementById('vcBestOfN');

  if (cs) {
    var temp = typeof cs.temperature === 'number' ? cs.temperature.toFixed(2) : '0.70';
    var adj = typeof cs.temperatureAdjust === 'number' ? cs.temperatureAdjust : 0;
    tempEl.textContent = temp;
    tempEl.className = 'sub-value ' + (adj !== 0 ? 'yellow' : 'green');
    var adjSign = adj > 0 ? '+' : '';
    adjEl.textContent = adjSign + (typeof adj === 'number' ? adj.toFixed(1) : '0.0');
    adjEl.className = 'sub-value ' + (adj !== 0 ? 'yellow' : 'green');
    toolSetEl.textContent = cs.widenToolSet ? 'widened' : 'normal';
    toolSetEl.className = 'sub-value ' + (cs.widenToolSet ? 'yellow' : 'green');
    bonEl.textContent = typeof cs.bestOfNBudget === 'number' ? String(cs.bestOfNBudget) : '2';
  }

  // Entropy from governance state
  var entropyEl = document.getElementById('vcEntropy');
  if (state.governance && state.governance.varietyRatio != null) {
    entropyEl.textContent = state.governance.varietyRatio.toFixed(3);
    entropyEl.className = 'sub-value ' + (state.governance.varietyBalance === 'balanced' ? 'green' : 'yellow');
  }

  // Variety control enabled from subsystems
  if (sub && sub.varietyControl) {
    var vcEnabled = sub.varietyControl.enabled;
    if (!vcEnabled) {
      tempEl.className = 'sub-value gray';
      adjEl.textContent = 'disabled';
      adjEl.className = 'sub-value gray';
    }
  }
}

function renderTrajectory() {
  var statusEl = document.getElementById('trajStatus');
  var sub = state.subsystems;

  var enabled = !sub || (sub.trajectory && sub.trajectory.enabled !== false);
  var taskId = state.trajectoryTaskId || (sub && sub.trajectory && sub.trajectory.activeTaskId) || null;
  var recording = enabled && taskId != null;

  if (recording) {
    statusEl.innerHTML = '<span class="recording-pulse">&#9679;</span> recording';
    statusEl.className = 'sub-value green';
  } else if (enabled) {
    statusEl.textContent = 'idle';
    statusEl.className = 'sub-value gray';
  } else {
    statusEl.textContent = 'disabled';
    statusEl.className = 'sub-value gray';
  }

  // Training data stats from /api/training
  if (state.trainingData) {
    var td = state.trainingData;
    var tasksEl = document.getElementById('trainTasks');
    var turnsEl = document.getElementById('trainTurns');
    var usableEl = document.getElementById('trainUsable');
    var negEl = document.getElementById('trainNegative');
    var avgEl = document.getElementById('trainAvgReward');
    var legacyEl = document.getElementById('trainLegacy');
    var targetEl = document.getElementById('trainTarget');
    var barEl = document.getElementById('trainProgressBar');
    var condEl = document.getElementById('trainConditions');
    // null means the corpus could not be read. That is not the same as zero,
    // and rendering it as 0 would report a count nobody took.
    function count(v) { return v == null ? 'unavailable' : String(v); }
    if (tasksEl) tasksEl.textContent = count(td.tasks);
    if (turnsEl) turnsEl.textContent = count(td.turns);
    if (usableEl) {
      usableEl.textContent = count(td.usableExamples);
      usableEl.className = 'sub-value ' + (td.readyForSFT ? 'green' : 'yellow');
    }
    if (negEl) negEl.textContent = count(td.negativeExamples);
    // A mean over zero rows is not 0.000, it is nothing. Say so.
    if (avgEl) avgEl.textContent = (td.avgReward == null ? 'not measured' : Number(td.avgReward).toFixed(3));
    if (legacyEl) legacyEl.textContent = count(td.legacyExcluded);
    if (targetEl) targetEl.textContent = count(td.usableExamples) + ' / ' + (td.targetExamples || 150);
    if (barEl) barEl.style.width = Math.min(100, (td.progress || 0) * 100).toFixed(1) + '%';
    if (condEl) {
      if (td.error) {
        condEl.innerHTML = '<div>&#10008; corpus unreadable: ' + escHtml(td.error) + '</div>';
      } else {
        condEl.innerHTML = (td.conditions || []).map(function(c) {
          // The reason carries the shortfall in real numbers. Dropping it left
          // the UI able to say no without ever saying why.
          var why = (!c.ok && c.reason) ? '<div class="sub-note">' + escHtml(c.reason) + '</div>' : '';
          return '<div>' + (c.ok ? '&#10004;' : '&#10008;') + ' ' + escHtml(c.name) + ': ' +
            escHtml(c.display != null ? c.display : String(c.actual)) + ' (need ' + escHtml(c.required) + ')' +
            why + '</div>';
        }).join('');
      }
    }
  }
}

function fetchTrainingData() {
  fetch('/api/training').then(function(r) { return r.json(); }).then(function(data) {
    state.trainingData = data;
    renderTrajectory();
  }).catch(function() {});
}

function renderGrammar() {
  var statusEl = document.getElementById('grammarStatus');
  var providerEl = document.getElementById('grammarProvider');
  var sub = state.subsystems;

  if (sub && sub.grammar) {
    var enabled = sub.grammar.enabled;
    statusEl.textContent = enabled ? 'active' : 'disabled';
    statusEl.className = 'sub-value ' + (enabled ? 'green' : 'gray');
    providerEl.textContent = sub.grammar.provider || 'llama-cpp';
  }
}

function renderBestOfN() {
  var statusEl = document.getElementById('bonStatus');
  var nEl = document.getElementById('bonN');
  var frameworkEl = document.getElementById('bonFramework');
  var sub = state.subsystems;
  var bon = state.bestOfN;

  var enabled = (sub && sub.bestOfN && sub.bestOfN.enabled) || (bon && bon.enabled);
  var count = (bon && bon.count) || (sub && sub.bestOfN && sub.bestOfN.count) || 2;
  var framework = (bon && bon.framework) || '\u2014';

  statusEl.textContent = enabled ? 'enabled' : 'disabled';
  statusEl.className = 'sub-value ' + (enabled ? 'green' : 'gray');
  nEl.textContent = String(count);
  frameworkEl.textContent = String(framework);
}

function renderSubsystems() {
  renderControlSignals();
  renderTrajectory();
  renderGrammar();
  renderBestOfN();
}

