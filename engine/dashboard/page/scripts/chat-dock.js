// ── A decision the engine waits for ────────────────────────
// Its card is docked above the message box until it is answered, whatever the conversation does behind it. More than one:
// the oldest is shown, marked "1 of 2". Answered, by this page or by the engine itself, it leaves one line in the
// conversation where that happened. The cards are drawn in chat-send.js (an approval) and chat-draw.js (a question).

/** request id → the connect (projectsState.connectSeq) it was answered on: older news of it does not dock it again. */
var dockAnswered = Object.create(null);

function cardRequest(card) { return card.getAttribute('data-req') || card.getAttribute('data-ask') || ''; }
function dockedCards() { return Array.prototype.slice.call(document.getElementById('chatDock').children); }

/** Dock a card. False when it was answered on this connect already: the news of it was on its way. */
function dockCard(card) {
  if (dockAnswered[cardRequest(card)] === projectsState.connectSeq) return false;
  card.setAttribute('data-seq', String(projectsState.connectSeq));
  var count = document.createElement('span');
  count.className = 'ap-count';
  card.querySelector('.ap-head').appendChild(count);
  document.getElementById('chatDock').appendChild(card);
  // Nothing lies over it, on any width: it could not be seen, or a press meant for it would go elsewhere.
  if (screenShown() === 'chat') closeAllOverlays();
  refreshDock();
  return true;
}

/** The oldest card is shown and the rest wait behind it; the turn waits for what it asks. */
function refreshDock() {
  var cards = dockedCards();
  cards.forEach(function(card, i) {
    card.hidden = i > 0;
    var count = card.querySelector('.ap-count');
    count.textContent = '1 of ' + cards.length;
    count.hidden = cards.length < 2;
  });
  turnState.waiting = !cards.length ? null : cards[0].classList.contains('chat-ask') ? 'question' : 'approval';
  if (cards.length) chatTurnOpens();
  chatTurnChanged();
  refreshNeedsYou();
}

/** A card is answered: it leaves the dock, and `mark` stays in the conversation as one line of text. */
function undockCard(requestId, mark, kind) {
  dockedCards().forEach(function(card) {
    if (cardRequest(card) !== requestId) return;
    var typing = card.contains(document.activeElement);
    dockAnswered[requestId] = projectsState.connectSeq;
    card.parentNode.removeChild(card);
    if (mark) appendChatMark(mark, kind);
    // At a keyboard the place goes to the message box; on a phone that would bring the keyboard up.
    if (typing && !chatEnterInsertsNewline()) document.getElementById('chatInput').focus();
  });
  refreshDock();
}

/** The line an answered card leaves. Written as text: it quotes the model and the owner. */
function appendChatMark(text, kind) {
  var line = document.createElement('div');
  line.className = 'chat-mark' + (kind ? ' ' + kind : '');
  line.textContent = text;
  document.getElementById('chatMessages').appendChild(line);
  chatFollow();
}

/**
 * "Approved: Bash npm test", from the card, whose text is the tool's name and a line for each part of its input
 * (`formatToolDescription`, engine/bridge): the first part, on one line. The whole of it is in the step.
 */
function approvalMark(word, card) {
  var tool = card.getAttribute('data-tool') || 'tool';
  var lines = card.querySelector('.ap-desc').textContent.split('\n').map(function(l) { return l.trim(); }).filter(Boolean);
  var what = (lines[0] === tool ? lines[1] || '' : lines[0] || '').replace(/^\w+: /, '');
  return word + ': ' + tool + (what ? ' ' + (what.length > 100 ? what.slice(0, 100) + '\u2026' : what) : '');
}

/**
 * The cards the engine no longer waits for, by its own list. One drawn on this very connect may be newer than the list
 * and stays, unless `ended`: the turn is over, and nothing waits any more.
 */
function closeCardsNotPending(pending, ended) {
  var open = pending.map(function(d) { return d && d.requestId; });
  dockedCards().forEach(function(card) {
    if (open.indexOf(cardRequest(card)) >= 0) return;
    if (!ended && card.getAttribute('data-seq') === String(projectsState.connectSeq)) return;
    undockCard(cardRequest(card), (card.getAttribute('data-tool') || 'The question') + (card.getAttribute('data-tool') ? ': ' : ' was ') + 'answered without this page');
  });
}

/** The conversation was left: its cards went with it, and so did its turn (the engine ends one on any project.open). */
function chatConversationLeft() {
  dockedCards().forEach(function(card) { card.parentNode.removeChild(card); });
  chatTurnEnds();
  refreshNeedsYou();
}
