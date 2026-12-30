/**
 * The model's AskUser question as a card: the question, one button per
 * suggested option, and a free-text answer. askBroker is single-emitter, so at
 * most one card is open at a time.
 */
function appendAskCard(event) {
  var msgs = document.getElementById('chatMessages');
  if (!msgs || !event.requestId) return;
  // A repeated ask.request for a question already on the pane draws nothing.
  if (document.querySelector('.chat-ask[data-ask="' + event.requestId + '"]')) return;
  closeChatThinking();
  var card = document.createElement('div');
  card.className = 'chat-approval chat-ask';
  card.setAttribute('data-ask', event.requestId);
  card.setAttribute('data-open', '1');
  var options = Array.isArray(event.options) ? event.options.filter(function(o) { return typeof o === 'string' && o; }) : [];
  card.innerHTML =
    '<div class="ap-head">' +
      '<span class="ap-tool">AskUser</span>' +
      '<span style="color:#808080">the model asks</span>' +
    '</div>' +
    '<div class="ap-desc">' + escHtml(event.question || '') + '</div>' +
    (options.length ? '<div class="ap-btns">' + options.map(function(o, i) {
      return '<button class="ap-opt" data-opt="' + i + '">' + escHtml(o) + '</button>';
    }).join('') + '</div>' : '') +
    '<div class="ask-free">' +
      '<input class="ask-input" type="text" placeholder="Type your answer…">' +
      '<button class="ask-send">Send</button>' +
    '</div>';
  var optBtns = card.querySelectorAll('.ap-opt');
  for (var i = 0; i < optBtns.length; i++) {
    (function(btn) {
      btn.onclick = function() { answerAsk(event.requestId, options[Number(btn.getAttribute('data-opt'))]); };
    })(optBtns[i]);
  }
  var input = card.querySelector('.ask-input');
  var sendFree = function() {
    var text = (input.value || '').trim();
    if (text) answerAsk(event.requestId, text);
  };
  card.querySelector('.ask-send').onclick = sendFree;
  input.onkeydown = function(e) { if (e.key === 'Enter') { e.preventDefault(); sendFree(); } };
  msgs.appendChild(card);
  msgs.scrollTop = msgs.scrollHeight;
}

/**
 * A tool.complete frame's result as text. The frame carries `result`
 * (protocol.ts ToolCompleteEvent), not `output`: usually a string, otherwise
 * JSON.
 */
function toolResultText(event) {
  var r = event.result;
  if (r == null) return '';
  if (typeof r === 'string') return r;
  try { return JSON.stringify(r); } catch (e) { return String(r); }
}

function answerAsk(requestId, answer) {
  var card = document.querySelector('.chat-ask[data-ask="' + requestId + '"]');
  if (!card || card.getAttribute('data-open') !== '1') return;
  if (!ws || ws.readyState !== 1) {
    appendChatMsg('system', 'Not connected to the engine — the answer was not sent.');
    return;
  }
  ws.send(JSON.stringify({ type: 'ask.answer', requestId: requestId, answer: answer }));
  resolveAskCard(card, 'You answered: ' + answer);
  brainViz.setActive(true); // work resumes
}

/** Collapse a card to one status line; it can no longer be answered. */
function resolveAskCard(card, status) {
  card.setAttribute('data-open', '0');
  card.classList.add('resolved');
  var parts = card.querySelectorAll('.ap-btns, .ask-free');
  for (var i = 0; i < parts.length; i++) parts[i].parentNode.removeChild(parts[i]);
  var line = document.createElement('div');
  line.className = 'ap-status';
  line.textContent = status;
  card.appendChild(line);
}

/**
 * An AskUser tool.complete while a card is still open: the engine withdrew the
 * question (the tool result reads "Question withdrawn before the user answered
 * (…)") or the broker timed it out. tool.complete carries no requestId, so
 * every open card closes — there is only ever one.
 */
function closeOpenAskCards(output) {
  var open = document.querySelectorAll('.chat-ask[data-open="1"]');
  var withdrawn = String(output).indexOf('Question withdrawn') === 0;
  for (var i = 0; i < open.length; i++) {
    resolveAskCard(open[i], withdrawn
      ? 'withdrawn — ' + String(output)
      : 'withdrawn — the model stopped waiting: ' + String(output).slice(0, 200));
  }
}

function appendChatMsg(role, text) {
  var el = document.getElementById('chatMessages');
  var div = document.createElement('div');
  div.className = 'chat-msg chat-msg-' + role;
  if (role === 'user') {
    div.innerHTML = '<span>you</span> ' + escHtml(text);
  } else if (role === 'system') {
    div.style.color = '#808080';
    div.style.fontStyle = 'italic';
    div.textContent = text;
  } else if (role === 'assistant') {
    // Markdown; the raw text stays in data-raw for Save-as-artifact and the stream arm.
    div.setAttribute('data-raw', String(text == null ? '' : text));
    div.innerHTML = mdToHtml(text);
  } else if (role === 'action') {
    // The echo of a click on a generated surface (design A9) — not the `you` bubble.
    div.textContent = text;
  } else {
    div.textContent = text;
  }
  el.appendChild(div);
  el.scrollTop = el.scrollHeight;
}

function appendChatTool(toolName, target, status, latency) {
  var el = document.getElementById('chatMessages');
  var id = 'ct-' + Date.now() + '-' + Math.random().toString(36).slice(2,6);
  var icon = status === 'success' ? '\u2713' : status === 'error' ? '\u2717' : '\u25cc';
  var iconColor = status === 'success' ? '#4ec9b0' : status === 'error' ? '#f44747' : '#dcdcaa';
  var toolColors = {Read:'#569cd6',Edit:'#dcdcaa',Write:'#dcdcaa',Bash:'#ce9178',Grep:'#569cd6',Glob:'#569cd6',Git:'#ce9178'};
  var toolColor = toolColors[toolName] || '#808080';
  var lat = latency ? latency + 'ms' : '';

  var row = document.createElement('div');
  row.className = 'chat-tool';
  row.dataset.id = id;
  row.innerHTML = '<span style="color:' + iconColor + '">' + icon + '</span>' +
    '<span style="color:' + toolColor + ';font-weight:600">' + escHtml(toolName) + '</span>' +
    '<span style="color:#808080;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escHtml(target) + '</span>' +
    '<span style="color:#808080;font-size:10px">' + lat + '</span>' +
    '<span style="color:#555">\u25bc</span>';
  row.onclick = function() {
    var d = document.getElementById(id + '-detail');
    if (d) d.classList.toggle('visible');
  };
  el.appendChild(row);

  var detail = document.createElement('div');
  detail.className = 'chat-tool-detail';
  detail.id = id + '-detail';
  el.appendChild(detail);
  el.scrollTop = el.scrollHeight;
  return id;
}

// Render a structured file.diff into the chat feed. The engine has emitted
// these since Phase 6 (bridge/conversationLoop.ts) and the Textual TUI renders
// them, but this dashboard had no handler, so a watcher saw Edit tools fire
// without ever seeing what changed.
var DIFF_MAX_LINES = 300;

function appendChatDiff(path, changeType, hunks) {
  var el = document.getElementById('chatMessages');
  var id = 'cd-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
  var adds = 0, dels = 0, i, j;
  for (i = 0; i < hunks.length; i++) {
    for (j = 0; j < hunks[i].lines.length; j++) {
      if (hunks[i].lines[j].kind === 'add') adds++;
      else if (hunks[i].lines[j].kind === 'del') dels++;
    }
  }

  var row = document.createElement('div');
  row.className = 'chat-tool';
  row.dataset.id = id;
  row.innerHTML = '<span style="color:#4ec9b0">\u00b1</span>' +
    '<span style="color:#dcdcaa;font-weight:600">' + escHtml(changeType) + '</span>' +
    '<span style="color:#808080;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left">' +
    escHtml(path) + '</span>' +
    '<span style="color:#4ec9b0;font-size:10px">+' + adds + '</span>' +
    '<span style="color:#f44747;font-size:10px">-' + dels + '</span>' +
    '<span style="color:#555">\u25bc</span>';
  row.onclick = function() {
    var d = document.getElementById(id + '-detail');
    if (d) d.classList.toggle('visible');
  };
  el.appendChild(row);

  var detail = document.createElement('div');
  detail.className = 'chat-tool-detail visible';
  detail.id = id + '-detail';

  // A single runaway edit must not be able to push the whole session out of the
  // feed, so the render is capped and says so rather than truncating silently.
  var html = '', shown = 0, dropped = 0;
  for (i = 0; i < hunks.length; i++) {
    var h = hunks[i];
    html += '<div style="color:#569cd6">@@ -' + Number(h.oldStart) + ',' + Number(h.oldLines) +
      ' +' + Number(h.newStart) + ',' + Number(h.newLines) + ' @@</div>';
    for (j = 0; j < h.lines.length; j++) {
      if (shown >= DIFF_MAX_LINES) { dropped++; continue; }
      var ln = h.lines[j];
      var mark = ln.kind === 'add' ? '+' : ln.kind === 'del' ? '-' : ' ';
      var color = ln.kind === 'add' ? '#4ec9b0' : ln.kind === 'del' ? '#f44747' : '#808080';
      html += '<div style="color:' + color + ';white-space:pre">' +
        escHtml(mark + ln.text) + '</div>';
      shown++;
    }
  }
  if (dropped > 0) {
    html += '<div style="color:#555">\u2026 ' + dropped + ' more lines not shown</div>';
  }
  detail.innerHTML = html;
  el.appendChild(detail);
  el.scrollTop = el.scrollHeight;
  return id;
}

function appendChatThinking(text) {
  var el = document.getElementById('chatMessages');
  var existing = el.querySelector('.chat-thinking:last-child');
  if (existing && !existing.dataset.closed) {
    existing.lastChild.textContent += text;
  } else {
    // Thinking is not the answer, and must not read as part of it (F299). The
    // block used to be its own text, dim and cut to one line: a model that
    // thinks in one short line ("Summarize in two sentences, including the
    // URL.") put that line between a tool row and its answer. Now the block is
    // a label, and its text is a child the style sheet hides until a click.
    var div = document.createElement('div');
    div.className = 'chat-thinking';
    var label = document.createElement('span');
    label.className = 'chat-thinking-label';
    label.textContent = 'Thinking';
    var body = document.createElement('div');
    body.className = 'chat-thinking-text';
    body.textContent = text;
    div.appendChild(label);
    div.appendChild(body);
    div.onclick = function() { this.classList.toggle('expanded'); };
    el.appendChild(div);
  }
  el.scrollTop = el.scrollHeight;
}

function closeChatThinking() {
  var el = document.getElementById('chatMessages');
  var all = el.querySelectorAll('.chat-thinking');
  for (var i = 0; i < all.length; i++) all[i].dataset.closed = 'true';
}

