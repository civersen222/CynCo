// ── The conversation's place, its name, and its two sheets ──

/** True while the reader is at the conversation's end: only then does it follow new text. */
var chatView = { atEnd: true };

/** Something was added: stay at the end, or leave the reader where they read. */
function chatFollow() {
  if (chatView.atEnd) chatToEnd();
}
function chatToEnd() {
  var s = document.getElementById('chatScroll');
  chatView.atEnd = true;
  s.scrollTop = s.scrollHeight;
  document.getElementById('chatLatest').hidden = true;
}
/** The reader scrolled, or opened something that moved the end. A screen that is not shown has no size, and says nothing. */
function chatScrolled() {
  var s = document.getElementById('chatScroll');
  if (!s.clientHeight) return;
  chatView.atEnd = s.scrollHeight - s.scrollTop - s.clientHeight < 40;
  document.getElementById('chatLatest').hidden = chatView.atEnd;
}

/**
 * The open conversation's name, wherever it stands: the top bar, the menu's first row, the chat's sheet. `p` is the
 * project chat, or null for the coding chat, and then the menu has no second row to leave a project by.
 */
function showChatName(p) {
  var name = p ? p.title || 'New chat' : 'Coding chat';
  var project = p ? projectsState.names[p.slug] || p.slug : '';
  var btn = document.getElementById('chatNameBtn');
  btn.querySelector('.t0').textContent = project ? project + ' \u203a' : '';
  btn.querySelector('.t1').textContent = name;
  document.getElementById('chatRow').textContent = name;
  document.getElementById('codingChatRow').hidden = !p;
  document.getElementById('chatSheetProject').textContent = project;
  document.getElementById('chatSheetChat').textContent = name;
  showMenuChats(p);
}

/** The project row of the chat's sheet: that project's page. */
function openChatProject() {
  if (projectsState.active) openProject(projectsState.active.slug);
}

/** A workflow row of the plus sheet: its command goes in front of what is typed, in place of another one, and the owner sends. */
function pickWorkflow(command) {
  closeOverlays();
  var input = document.getElementById('chatInput');
  input.value = command + ' ' + input.value.replace(/^\s*(\/(plan|tdd|debug|cancel|brainstorm|critique|review|research)(\s+|$))?/, '');
  chatComposerChanged();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

/** Cancel workflow: what typing /cancel does, without touching what is in the box. */
function cancelWorkflow() {
  closeOverlays();
  if (!ws || ws.readyState !== 1) { sayNotConnected('Nothing was cancelled.'); return; }
  if (projectChatUnsettled()) return;
  ws.send(JSON.stringify({ type: 'command', command: '/cancel', args: '' }));
  appendChatMsg('system', 'Sent command: /cancel');
}

/** The top bar's second line says why something did not go (wakeOnOpen puts its own words back). */
function sayNotConnected(what) {
  var banner = document.getElementById('reconnectBanner');
  if (!wakeState.waking) banner.textContent = WAKE_BANNER_TEXT + ' ' + what;
  banner.classList.add('visible');
}

/** Called once, when the page starts: a conversation whose place shrinks (a card docked, a keyboard open) keeps its end in view. An old browser has no ResizeObserver, and there it does not. */
function startChatView() {
  if (typeof ResizeObserver === 'function') new ResizeObserver(chatFollow).observe(document.getElementById('chatScroll'));
  chatComposerChanged();
  startChatBar();
}
