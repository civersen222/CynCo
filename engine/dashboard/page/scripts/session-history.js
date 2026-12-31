// ── Session History ────────────────────────────────────────
function fetchSessions() {
  fetch('/api/sessions').then(function(r) { return r.json(); }).then(function(sessions) {
    var sel = document.getElementById('sessionSelect');
    if (!sessions || !sessions.length) {
      sel.innerHTML = '<option value="">No sessions found</option>';
      return;
    }
    // Rebuilding the list must not yank the selection out from under someone
    // reading a session, now that it rebuilds on a timer.
    var wasSelected = sel.value;
    sel.innerHTML = '';
    sessions.forEach(function(s) {
      var opt = document.createElement('option');
      opt.value = s.sessionId;
      var mark = s.outcome === 'running' ? '* ' : '';
      // The whole id: it is `session-` and a time in milliseconds, so two made weeks apart are alike in their first 12 characters.
      var label = mark + s.sessionId + ' | ' + s.outcome + ' | ' + s.totalTurns + ' turns | ' + Math.round(s.toolSuccessRate * 100) + '% success';
      opt.textContent = label;
      sel.appendChild(opt);
    });
    if (wasSelected) sel.value = wasSelected;
  }).catch(function() {});
}

function loadSessionHistory() {
  var sel = document.getElementById('sessionSelect');
  var sid = sel.value;
  if (!sid) return;

  // Show summary
  var opt = sel.options[sel.selectedIndex];
  document.getElementById('sessionSummary').textContent = opt.textContent;

  // Fetch measurements
  fetch('/api/sessions/' + sid + '/measurements').then(function(r) { return r.json(); }).then(function(data) {
    if (!data || !data.length) {
      document.getElementById('sessionSummary').textContent += ' (no measurements)';
      return;
    }
    drawHistoryChart(data);
  }).catch(function() {});

  // Also load transcript
  loadSessionTranscript();
}

function drawHistoryChart(measurements) {
  var canvas = document.getElementById('histCanvas');
  var ctx = canvas.getContext('2d');
  var w = canvas.parentElement.clientWidth - 8;
  var h = canvas.parentElement.clientHeight - 8;
  canvas.width = w;
  canvas.height = h;
  ctx.clearRect(0, 0, w, h);

  var n = measurements.length;
  if (n === 0) return;

  var xStep = w / Math.max(n - 1, 1);

  // Tool success rate (green, 0-1 scaled to 0-h)
  ctx.strokeStyle = '#4ec9b0';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (var i = 0; i < n; i++) {
    var y = h - (1 - measurements[i].toolErrorRate) * h;
    if (i === 0) ctx.moveTo(0, y); else ctx.lineTo(i * xStep, y);
  }
  ctx.stroke();

  // Stuck turns (orange, 0-15 scaled to 0-h)
  ctx.strokeStyle = '#ce9178';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (var i = 0; i < n; i++) {
    var y = h - (measurements[i].stuckTurns / 15) * h;
    if (i === 0) ctx.moveTo(0, y); else ctx.lineTo(i * xStep, y);
  }
  ctx.stroke();

  // Context utilization (blue, 0-1 scaled to 0-h)
  ctx.strokeStyle = '#569cd6';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (var i = 0; i < n; i++) {
    var y = h - measurements[i].contextUtilization * h;
    if (i === 0) ctx.moveTo(0, y); else ctx.lineTo(i * xStep, y);
  }
  ctx.stroke();
}

// Load sessions on startup, then keep the list current. It used to be fetched
// exactly once, so a dashboard left open — which is how it is actually used,
// while a mission runs for hours — never showed the mission that started after
// the page did.
fetchSessions();
setInterval(fetchSessions, 15000);

