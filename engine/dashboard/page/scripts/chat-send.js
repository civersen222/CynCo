// ── Chat: what the owner sends, and the approval card ──────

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
      : ' Here the model is switched with the model list: it is open in the chat\'s sheet now (the chat\'s name at the top opens it), and it is on the Config screen.';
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
  // Not connected: nothing is drawn as sent. The text stays in the box and the top bar says why.
  if (!ws || ws.readyState !== 1) { sayNotConnected('Your message stays in the box.'); return; }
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
      ws.send(JSON.stringify({ type: 'command', command: cmd, args: args }));
      appendChatMsg('system', 'Sent command: ' + cmd + (args ? ' ' + args : ''));
      if (typeof chatComposerChanged === 'function') chatComposerChanged();
      return;
    }
    // A terminal command is not a message for the model: say so, and send nothing (F258).
    var notSent = chatSlashNotSent(text, !!projectsState.active, !!window.__CYNCO_REMOTE);
    if (notSent) {
      appendChatMsg('system', notSent);
      chatComposerChanged();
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
  ws.send(JSON.stringify(frame));
  // A new turn: the last answer's Sources line is no longer this answer's (a
  // surface-only turn opens no prose bubble to clear it).
  clearChatCitations();
  appendChatMsg('user', text);
  if (typeof chatTurnOpens === 'function') { chatTurnOpens(); chatComposerChanged(); }
}

function appendApprovalCard(event) {
  if (!event.requestId) return;
  // One card a request: /api/session's list and the engine's own message can both bring it.
  if (document.querySelector('.chat-approval[data-req="' + event.requestId + '"]')) return;
  closeChatThinking();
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
      '<span class="ap-what">wants approval</span>' +
      '<span class="ap-risk ' + riskClass + '">' + escHtml(risk) + '</span>' +
    '</div>' +
    '<div class="ap-desc">' + escHtml(event.description || '') + '</div>' +
    '<div class="ap-btns">' +
      '<button class="ap-no">Deny</button>' +
      '<button class="ap-yes">Approve</button>' +
    '</div>';
  card.querySelector('.ap-yes').onclick = function() { respondApproval(event.requestId, true); };
  card.querySelector('.ap-no').onclick = function() { respondApproval(event.requestId, false); };
  dockCard(card);
}

function respondApproval(requestId, approved) {
  var card = document.querySelector('.chat-approval[data-req="' + requestId + '"]');
  if (!card || card.classList.contains('resolved')) return;
  if (!ws || ws.readyState !== 1) {
    appendChatMsg('system', 'Not connected to the engine \u2014 the answer was not sent.');
    return;
  }
  ws.send(JSON.stringify({ type: 'approval.response', requestId: requestId, approved: approved }));
  card.classList.add('resolved');
  undockCard(requestId, approvalMark(approved ? 'Approved' : 'Denied', card), approved ? 'yes' : 'no');
  turnToolResumes(card.getAttribute('data-tool'));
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
      if (typeof undockCard === 'function') undockCard(card.getAttribute('data-req'), toolName + ': ' + line.textContent);
    }
  }
}

// ── Run control for a page that may be a phone (docs/decisions/2026-10-22-phone-access.md) ──

// ── The model is silent (work order D4f) ──
// The engine waits up to twenty minutes for a first token and ten between tokens before it
// cuts a request (F235). The chat showed nothing for all of that. /api/session carries
// `modelSilence` (the request in flight, how long its server has sent nothing, the limit),
// and while a turn is open the page asks every five seconds and says it at the end of the answer.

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

// `over`: how often in a row the engine said that no turn runs while this page thinks one does (pollModelWait).
var modelWait = { silence: null, at: 0, over: 0 };
function renderModelWait() {
  var el = document.getElementById('chatModelWait');
  if (!el) return;
  var line = modelWait.silence ? modelWaitLine(modelWait.silence, Date.now() - modelWait.at) : null;
  el.hidden = line === null;
  el.textContent = line === null ? '' : line;
  renderChatStatus();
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
    // A turn whose end this page never heard. Said once it may only be a message the engine has not begun yet;
    // said twice, five seconds apart with no word of a turn between, there is none.
    modelWait.over = d && d.processing === false && !(d.pending || []).length ? modelWait.over + 1 : 0;
    if (modelWait.over >= 2 && chatTurnRunning()) { settleTurnOver(); closeCardsNotPending([], true); }
  }).catch(function() {});
}

/** On a touch-only device Enter inserts a newline and the Send button sends: a phone keyboard has no Shift+Enter. */
function chatEnterInsertsNewline() {
  try { return window.matchMedia('(hover: none) and (pointer: coarse)').matches; } catch (e) { return false; }
}

/**
 * Stop the running turn. The engine ends it with message.complete
 * { stopReason: 'aborted' } once it has really stopped: the model's request
 * is cut, and a command that is running is ended with all it started (F201).
 * That frame closes the turn here. Pressed
 * when nothing runs, abort is a no-op and nothing arrives, so the page asks
 * /api/session a moment later and settles from the answer.
 */
function abortTurn() {
  if (!ws || ws.readyState !== 1) { appendChatMsg('system', 'Not connected to the engine; nothing was stopped.'); return; }
  ws.send(JSON.stringify({ type: 'abort' }));
  appendChatMsg('system', "Stop requested. CynCo ends the model's answer, and a command that is running with it.");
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
    settleTurnOver();
    if (wasBusy) appendChatMsg('system', 'The turn ended while this page was away; anything streamed meanwhile is not shown here.');
  } else if (data.processing === true) {
    chatTurnOpens(true);
    // Since when, by the PC's clock: at the desk that is this page's clock too. A phone has its own, and is told no number.
    var turn = (data.activity || []).filter(function(a) { return a && a.kind === 'turn'; })[0];
    if (turn && typeof turn.since === 'number' && !window.__CYNCO_REMOTE) turnState.since = turn.since;
    renderModelWait();
  }
  // No turn and nothing waited for: a card would send an answer nobody waits for, whichever connect it came on.
  if (Array.isArray(data.pending)) { closeCardsNotPending(data.pending, data.processing === false && !data.pending.length); replayPendingDecisions(data.pending); }
}

/** No turn runs any more, by the engine's word: close what was still being drawn. */
function settleTurnOver() {
  closeChatThinking(); mdFlushStream(); finalizeGenuiSurfaces();
  chatTurnEnds();
}

function replayPendingDecisions(pending) {
  for (var i = 0; i < pending.length; i++) {
    var d = pending[i];
    if (!d || !d.requestId) continue;
    if (d.kind === 'approval') {
      appendApprovalCard({ requestId: d.requestId, toolName: d.toolName, description: d.description, risk: d.risk });
    } else if (d.kind === 'ask') {
      appendAskCard({ requestId: d.requestId, question: d.question, options: d.options });
    }
  }
  if (typeof refreshNeedsYou === 'function') refreshNeedsYou();
}

