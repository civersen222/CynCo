// ── Notices: what CynCo itself has to tell the owner (engine/notices.ts) ──
// Another process may write one at any time (the daemon's build check does), so the page asks: when it connects,
// once a minute, and when the tab is opened. Reading is the read token's, so the phone has the section and the
// count; an answer is taken at the CynCo PC only, which the engine decides (`canAnswer`) and holds whatever a page sends.
var noticesState = { view: null, error: null, busy: null, said: {}, drawn: '' };

/** The count on the tab, visible from every other tab. Pure; lifted by engine/__tests__/dashboard/notices.test.ts. */
function noticeBadge(view) {
  var open = view && view.open ? view.open : 0;
  return { count: open > 9 ? '9+' : open ? String(open) : '', label: open ? 'Notices, ' + open + ' not answered' : 'Notices' };
}

/** One notice in words and buttons. Pure; lifted by the same test. `busy` is the id an answer is on its way for. */
function noticeModel(n, canAnswer, busy, nowIso) {
  var open = !n.closed;
  var answers = n.question ? n.question.answers : [{ id: 'seen', label: 'Seen' }];
  var ended = '';
  if (n.closed) {
    ended = 'withdrawn' in n.closed ? 'Over since ' + whenText(n.closed.at, nowIso) + ': ' + n.closed.withdrawn
      : n.question ? 'You answered "' + n.closed.label + '", ' + whenText(n.closed.at, nowIso) + '.'
      : 'Seen ' + whenText(n.closed.at, nowIso) + '.';
  }
  return {
    title: n.title,
    meta: n.from + ' · ' + whenText(n.at, nowIso) + (n.firstAt !== n.at ? ' · first said ' + whenText(n.firstAt, nowIso) : ''),
    body: n.body,
    question: n.question ? n.question.text + (open && !canAnswer ? ' (Answered at the CynCo PC.)' : '') : '',
    buttons: open && canAnswer && !busy ? answers : [],
    ended: ended,
    open: open
  };
}

function loadNotices() {
  return fetch('/api/notices')
    .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function(data) { noticesState.view = data; noticesState.error = null; renderNotices(); })
    .catch(function(err) { noticesState.error = err.message; renderNotices(); });
}

/** Everything is set with textContent: a notice quotes other people's words (a release's, a commit's). */
function noticeElement(n, view) {
  var m = noticeModel(n, !!view.canAnswer, noticesState.busy, new Date().toISOString());
  var el = document.createElement('div'); el.className = m.open ? 'card notice open' : 'notice';
  function part(text, cls, into) {
    if (!text) return;
    var d = document.createElement('div'); d.className = cls; d.textContent = text; (into || el).appendChild(d);
  }
  if (m.open) {
    part(m.title, 'notice-title');
    part(m.meta, 'notice-meta');
    part(m.body, 'notice-body');
    part(m.question, 'notice-question');
  } else {
    // One that is over keeps its words behind its title; an open one is read before it is answered.
    var more = document.createElement('details');
    var label = document.createElement('summary');
    part(m.title, 'notice-title', label);
    part(m.ended, 'notice-meta', label);
    more.appendChild(label);
    part(m.meta, 'notice-meta', more);
    part(m.body, 'notice-body', more);
    part(m.question, 'notice-question', more);
    el.appendChild(more);
  }
  if (m.buttons.length) {
    var row = document.createElement('div'); row.className = 'stack-btns';
    m.buttons.forEach(function(a, i) {
      var b = document.createElement('button'); b.className = n.question && i === 0 ? 'btn btn-go' : 'btn'; b.textContent = a.label;
      b.onclick = function() { answerNotice(n, a.id); };
      row.appendChild(b);
    });
    el.appendChild(row);
  }
  part(noticesState.said[n.id], 'notice-said');
  return el;
}

/**
 * What the drawn list is made from: what was read, and the day. A time is written as "today 5:03 PM", so a list left
 * open over midnight said "today" of yesterday until something else changed (F343). Pure; lifted by notices.test.ts.
 */
function noticesDrawnKey(s, day) {
  return JSON.stringify([s.view, s.error, s.busy, s.said, day]);
}

function renderNotices() {
  var v = noticesState.view;
  var tab = document.getElementById('tabNotices');
  if (tab) {
    var badge = noticeBadge(v);
    if (badge.count) tab.setAttribute('data-count', badge.count); else tab.removeAttribute('data-count');
    tab.setAttribute('aria-label', badge.label);
  }
  // The menu button carries it too: on a phone the menu is closed.
  var menu = document.getElementById('menuBtn');
  if (menu) {
    var onMenu = noticeBadge(v);
    if (onMenu.count) menu.setAttribute('data-count', onMenu.count); else menu.removeAttribute('data-count');
    menu.setAttribute('aria-label', onMenu.count ? 'Menu. ' + onMenu.label : 'Menu');
  }
  var body = document.getElementById('noticesBody');
  if (!body) return;
  // Asked every minute: the list is drawn again only when it changed, so one being read, or its text selected, stays put.
  var now = noticesDrawnKey(noticesState, new Date().toDateString());
  if (now === noticesState.drawn) return;
  noticesState.drawn = now;
  while (body.firstChild) body.removeChild(body.firstChild);
  function line(text, cls) { var d = document.createElement('div'); d.className = cls || 'stack-note'; d.textContent = text; body.appendChild(d); }
  if (noticesState.error) line('Could not be read: ' + noticesState.error, 'stack-note bad');
  if (!v) return;
  if (!v.notices.length && !v.errors.length) line('Nothing to tell you.');
  var open = v.notices.filter(function(n) { return !n.closed; }), over = v.notices.filter(function(n) { return n.closed; });
  if (open.length) line('Waiting for you', 'sec');
  open.forEach(function(n) { body.appendChild(noticeElement(n, v)); });
  if (over.length) {
    line('Earlier', 'sec');
    var card = document.createElement('div'); card.className = 'card';
    over.forEach(function(n) { card.appendChild(noticeElement(n, v)); });
    body.appendChild(card);
  }
  if (v.olderClosed) line(v.olderClosed + ' older ones are kept in the notices folder of the CynCo home.');
  v.errors.forEach(function(e) { line(e, 'stack-note bad'); });
}

/** Sends the answer with the time of the words it answers; the engine refuses one to words that have changed since. */
function answerNotice(n, answer) {
  if (noticesState.busy) return;
  noticesState.busy = n.id; noticesState.said = {}; renderNotices();
  fetch('/api/notices/' + encodeURIComponent(n.id) + '/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer: answer, at: n.at }) })
    .then(function(r) { return r.json().then(function(j) { if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status)); return j; }); })
    .then(function(data) { noticesState.busy = null; noticesState.view = data; noticesState.error = null; renderNotices(); })
    .catch(function(err) { noticesState.busy = null; noticesState.said[n.id] = 'Not kept: ' + err.message + '.'; loadNotices(); });
}
setInterval(loadNotices, 60000);

