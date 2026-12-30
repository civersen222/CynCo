// ── Chat ──────────────────────────────────────────────────
var chatActiveTools = {};

/**
 * The engine's terminal commands this page never sends (server.ts, DASHBOARD_ALLOWED_SLASH, says why each is
 * absent). Typed in the chat box they used to go to the model as an ordinary message, and the model played along:
 * six "/reset"s in one project chat got "Reset acknowledged" six times and reset nothing (F258). What the owner is
 * told instead, or null when the text is not one of them. Pure; lifted by engine/__tests__/dashboard/chatSlash.test.ts.
 */
function chatSlashNotSent(text, inProject, remote) {
  var notSent = ['/reset', '/compact', '/undo', '/model', '/approve-all', '/quit', '/exit', '/commit', '/export', '/analyze', '/skill',
    '/audit-start', '/audit-summary', '/audit-result', '/audit-status'];
  var cmd = String(text || '').trim().split(/\s+/)[0].toLowerCase();
  if (notSent.indexOf(cmd) < 0) return null;
  var said = cmd + ' is a command of the terminal app. This page does not send it, and it was not sent to the model as a message.';
  if (cmd === '/reset') {
    said += ' It never cleared a conversation: in the terminal it clears a governance stop.';
    if (inProject) said += ' To start over, press New chat on the Projects tab; what the project knows, and the notes file of each 3D model, stay.';
  }
  // The model is switched from this page all the same, by its own list (F292).
  if (cmd === '/model') {
    said += remote ? ' The model is switched at the CynCo PC, with the model list of its dashboard.'
      : ' Here the model is switched with the model list: it is open above the chat now, and it is on the Config tab.';
  }
  return said;
}

function sendChatMessage() {
  var input = document.getElementById('chatInput');
  var cwd = document.getElementById('chatCwd').value.trim();
  var text = input.value.trim();
  if (!text) return;
  // A phone's page whose socket may be talking to a PC asleep: the text stays in
  // the box and goes once the PC answers ("Waking the PC").
  if (typeof wakeHoldsSend === 'function' && wakeHoldsSend(text)) return;
  input.value = '';

  // A reconnect whose project binding is not settled yet: a frame sent now — a
  // message, or a slash command whose workflow runs its task as a turn — could
  // land in the coding session. The text stays in the box.
  if (projectChatUnsettled()) { input.value = text; return; }

  if (text.startsWith('/')) {
    var parts = text.split(' ');
    var cmd = parts[0];
    var args = parts.slice(1).join(' ');
    if (['/plan','/tdd','/debug','/cancel','/brainstorm','/critique','/review','/research'].indexOf(cmd) >= 0) {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'command', command: cmd, args: args }));
      appendChatMsg('system', 'Sent command: ' + cmd + (args ? ' ' + args : ''));
      return;
    }
    // A terminal command is not a message for the model: say so, and send nothing (F258).
    var notSent = chatSlashNotSent(text, !!projectsState.active, !!window.__CYNCO_REMOTE);
    if (notSent) {
      appendChatMsg('system', notSent);
      if (cmd.toLowerCase() === '/model') toggleModelList(true);
      return;
    }
  }

  // A turn is running (or the engine waits on a card): the engine would refuse
  // this with `busy:` and the text would look sent. Keep it in the box.
  if (typeof chatTurnRunning === 'function' && chatTurnRunning()) { input.value = text; appendChatMsg('system', 'A turn is still running. Press Stop, or wait for it to finish.'); return; }

  // While a project is bound the box shows the project folder read-only and the
  // frame carries no cwd; only a coding turn sends one.
  var frame = { type: 'user.message', text: text };
  if (!projectsState.active) frame.cwd = cwd;
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(frame));
  // A new turn: the last answer's Sources line is no longer this answer's (a
  // surface-only turn opens no prose bubble to clear it).
  clearChatCitations();
  appendChatMsg('user', text);
  brainViz.setActive(true);
}

function appendApprovalCard(event) {
  var msgs = document.getElementById('chatMessages');
  if (!msgs || !event.requestId) return;
  var risk = String(event.risk || 'medium').toLowerCase();
  // The class is one of the three risks the style sheet knows, whatever the frame carries.
  var riskClass = risk === 'low' || risk === 'high' ? risk : 'medium';
  var card = document.createElement('div');
  card.className = 'chat-approval';
  card.setAttribute('data-req', event.requestId);
  card.setAttribute('data-tool', event.toolName || '');
  card.innerHTML =
    '<div class="ap-head">' +
      '<span class="ap-tool">' + escHtml(event.toolName || 'tool') + '</span>' +
      '<span class="ap-risk ' + riskClass + '">' + escHtml(risk) + '</span>' +
      '<span style="color:#808080">wants approval</span>' +
    '</div>' +
    '<div class="ap-desc">' + escHtml(event.description || '') + '</div>' +
    '<div class="ap-btns">' +
      '<button class="ap-yes">Approve</button>' +
      '<button class="ap-no">Deny</button>' +
    '</div>';
  card.querySelector('.ap-yes').onclick = function() { respondApproval(event.requestId, true); };
  card.querySelector('.ap-no').onclick = function() { respondApproval(event.requestId, false); };
  msgs.appendChild(card);
  msgs.scrollTop = msgs.scrollHeight;
}

function respondApproval(requestId, approved) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: 'approval.response', requestId: requestId, approved: approved }));
  }
  var card = document.querySelector('.chat-approval[data-req="' + requestId + '"]');
  if (card) {
    card.classList.add('resolved');
    var btns = card.querySelector('.ap-btns');
    if (btns) btns.innerHTML = '<span class="ap-status">' + (approved ? '\u2713 approved' : '\u2717 denied') + '</span>';
  }
  if (approved) brainViz.setActive(true); // work resumes
}

/**
 * A tool.complete for a tool whose approval card is still open here: the engine answered the
 * card without this page (no answer within five minutes, a Stop, or another page's click), so
 * the card must not stay answerable; its buttons would send an answer nobody waits for (F287).
 * tool.complete carries no requestId, so every open card of that tool closes, with the result.
 */
function closeOpenApprovalCards(toolName, output) {
  var cards = document.querySelectorAll('.chat-approval[data-req]');
  for (var i = 0; i < cards.length; i++) {
    var card = cards[i];
    if (card.classList.contains('resolved') || card.getAttribute('data-tool') !== toolName) continue;
    card.classList.add('resolved');
    var btns = card.querySelector('.ap-btns');
    if (btns) {
      var line = document.createElement('span');
      line.className = 'ap-status';
      line.textContent = 'answered without this page: ' + String(output).slice(0, 200);
      btns.innerHTML = '';
      btns.appendChild(line);
    }
  }
}

// ── Run control for a page that may be a phone (docs/decisions/2026-10-22-phone-access.md) ──

// ── The model is silent (work order D4f) ──
// The engine waits up to twenty minutes for a first token and ten between tokens before it
// cuts a request (F235). The chat showed nothing for all of that. /api/session carries
// `modelSilence` (the request in flight, how long its server has sent nothing, the limit),
// and while a turn is open the page asks every five seconds and says it under the chat.

/**
 * The line, or null when there is nothing worth saying: no request in flight, or a silence
 * under fifteen seconds, which reading a long prompt takes on every turn. `agoMs` is how long
 * ago the page was told, so the count moves between two answers.
 */
function modelWaitLine(silence, agoMs) {
  if (!silence || typeof silence.silentMs !== 'number' || typeof silence.limitMs !== 'number') return null;
  var ms = silence.silentMs + (agoMs > 0 ? agoMs : 0);
  if (ms < 15000) return null;
  function span(t) {
    var s = Math.floor(t / 1000), m = Math.floor(s / 60);
    return m > 0 ? m + 'm' + (s % 60 ? ' ' + (s % 60) + 's' : '') : s + 's';
  }
  var named = silence.server && silence.server !== 'llama-server' ? silence.server : null;
  var end = ' The engine ends the request after ' + span(silence.limitMs) + ' of silence.';
  if (silence.phase === 'first-byte') {
    return 'Waiting for ' + (named ? named + "'s" : "the model's") + ' first token: ' + span(ms) + ' so far.' + end;
  }
  return (named || 'The model') + ' has sent nothing for ' + span(ms) + '.' + end;
}

var modelWait = { silence: null, at: 0 };
function renderModelWait() {
  var el = document.getElementById('chatModelWait');
  if (!el) return;
  var line = modelWait.silence ? modelWaitLine(modelWait.silence, Date.now() - modelWait.at) : null;
  el.hidden = line === null;
  el.textContent = line === null ? '' : line;
}
/** The model spoke, or the turn is over: the line comes down at once, not at the next answer. */
function clearModelWait() {
  if (modelWait.silence === null) return;
  modelWait.silence = null;
  renderModelWait();
}
function pollModelWait() {
  if (!chatTurnRunning()) { clearModelWait(); return; }
  fetch('/api/session').then(function(r) { return r.json(); }).then(function(d) {
    modelWait.silence = d && d.modelSilence ? d.modelSilence : null;
    modelWait.at = Date.now();
    renderModelWait();
  }).catch(function() {});
}

/** The Stop button follows the working indicator: shown while a turn runs or the engine waits on a card. */
function showChatStop(on) {
  var b = document.getElementById('chatStop');
  if (b) b.classList.toggle('visible', !!on);
}

/** True while this page believes a turn is open (the Stop button is showing). */
function chatTurnRunning() {
  var b = document.getElementById('chatStop');
  return !!(b && b.classList.contains('visible'));
}

/** On a touch-only device Enter inserts a newline and the Send button sends: a phone keyboard has no Shift+Enter. */
function chatEnterInsertsNewline() {
  try { return window.matchMedia('(hover: none) and (pointer: coarse)').matches; } catch (e) { return false; }
}

/**
 * Stop the running turn. The engine ends it with message.complete
 * { stopReason: 'aborted' } once it has really stopped — a tool already
 * executing finishes first — and that frame closes the turn here. Pressed
 * when nothing runs, abort is a no-op and nothing arrives, so the page asks
 * /api/session a moment later and settles from the answer.
 */
function abortTurn() {
  if (!ws || ws.readyState !== 1) { appendChatMsg('system', 'Not connected to the engine; nothing was stopped.'); return; }
  ws.send(JSON.stringify({ type: 'abort' }));
  appendChatMsg('system', 'Stop requested. The engine stops at its next step; a tool already running finishes first.');
  setTimeout(function() {
    fetch('/api/session').then(function(r) { return r.json(); }).then(function(d) {
      // The engine's session-end tail may still hold `processing` for a moment
      // after it said "aborted": a turn this page has already closed is not
      // reopened by the re-sync.
      if (d && d.processing === true && !chatTurnRunning()) d.processing = null;
      applyRunState(d);
    }).catch(function() {});
  }, 1500);
}

/**
 * Settle the page's idea of the run from /api/session (on connect, on
 * reconnect, after Stop). processing:false while this page still shows a
 * turn means it ended while the page was away: close what is open and say
 * so. The decisions the engine is waiting on are drawn if this page has no
 * card for them — the request frames are broadcast once, never replayed.
 */
function applyRunState(data) {
  if (!data) return;
  if (data.processing === false) {
    var wasBusy = chatTurnRunning();
    state.engineProcessing = false;
    closeChatThinking(); mdFlushStream(); finalizeGenuiSurfaces();
    brainViz.setActive(false);
    if (wasBusy) appendChatMsg('system', 'The turn ended while this page was away; anything streamed meanwhile is not shown here.');
  } else if (data.processing === true) {
    brainViz.setActive(true);
  }
  if (Array.isArray(data.pending)) replayPendingDecisions(data.pending);
}

function replayPendingDecisions(pending) {
  for (var i = 0; i < pending.length; i++) {
    var d = pending[i];
    if (!d || !d.requestId) continue;
    if (d.kind === 'approval') {
      if (!document.querySelector('.chat-approval[data-req="' + d.requestId + '"]')) {
        appendApprovalCard({ requestId: d.requestId, toolName: d.toolName, description: d.description, risk: d.risk });
      }
    } else if (d.kind === 'ask') {
      appendAskCard({ requestId: d.requestId, question: d.question, options: d.options });
    }
  }
  if (pending.length) { brainViz.setActive(false); showChatStop(true); }
  if (typeof refreshNeedsYou === 'function') refreshNeedsYou();
}

