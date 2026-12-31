/**
 * The model's AskUser question as a card: the question, one button per
 * suggested option, and a free-text answer. askBroker is single-emitter, so at
 * most one card is open at a time.
 */
function appendAskCard(event) {
  if (!event.requestId) return;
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
      '<span class="ap-what">the model asks</span>' +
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
  dockCard(card);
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
}

/** Collapse a card to one status line, which stays in the conversation; it can no longer be answered. */
function resolveAskCard(card, status) {
  card.setAttribute('data-open', '0');
  card.classList.add('resolved');
  var parts = card.querySelectorAll('.ap-btns, .ask-free');
  for (var i = 0; i < parts.length; i++) parts[i].parentNode.removeChild(parts[i]);
  var line = document.createElement('div');
  line.className = 'ap-status';
  line.textContent = status;
  card.appendChild(line);
  if (typeof undockCard === 'function') undockCard(card.getAttribute('data-ask'), status);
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
    div.innerHTML = '<div class="bubble">' + escHtml(text) + '</div>';
  } else if (role === 'fault') {
    // The model server's own critical word: a system line that is not to be read over.
    div.className = 'chat-msg chat-msg-system bad';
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
  if (typeof chatFollow !== 'function') return;
  if (role === 'user') chatToEnd(); else chatFollow();
}

