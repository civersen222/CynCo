// ── What a loaded page opens on ────────────────────────────
// The engine ends a running turn on any project.open, one for the chat it already holds included. So the page learns
// first what the engine holds, then it chooses: `project.opened` comes to every page that connects while a project is
// open, and /api/session says `project: null` when none is. Whichever comes first is enough, but for the address of
// another chat, where it matters whether the engine is busy, which /api/session alone says.

/** The chat an address names, { slug, chat } (chat null: a new one), or null. Pure. */
function chatOfAddress(hash) {
  var m = /^#projects\/([^/]+)\/chat(?:\/([^/]*))?$/.exec(String(hash || ''));
  if (!m) return null;
  try { return { slug: decodeURIComponent(m[1]), chat: m[2] ? decodeURIComponent(m[2]) : null }; } catch (e) { return null; }
}

/**
 * What a page loaded at `address` opens on. `held`: the project chat the engine holds, null for none, undefined when it
 * has not said. `busy`: a turn runs or a card waits. `open` names the chat to show, `send` whether the engine is asked to
 * open it, `say` a line for the owner. Pure, with remoteTabSet, screenForAddress and chatOfAddress.
 */
function openingMove(o) {
  var named = chatOfAddress(o.address), screen = screenForAddress(o.address);
  if (named) {
    if (o.held === undefined) return { screen: 'chat', send: false, say: 'CynCo could not say which chat it holds, so the chat of this address was not opened: a turn may be running.' };
    if (o.held && o.held.slug === named.slug && (o.held.chat || null) === named.chat) return { screen: 'chat', open: named, send: false };
    if (o.busy) return { screen: 'chat', send: false, say: 'CynCo is busy in this conversation, so the chat of this address was not opened.' };
    return { screen: 'chat', open: named, send: true };
  }
  if (screen && remoteTabSet(o.remote).indexOf(screen) !== -1) return { screen: screen, send: false };
  if (!o.remote) return { screen: 'chat', send: false };
  // A phone with a bare address (the home-screen icon, a push): where the owner left off.
  if (o.held) return { screen: 'chat', open: { slug: o.held.slug, chat: o.held.chat || null }, send: false };
  return { screen: 'projects', send: false };
}

/** The address the page was loaded at, or the one chosen since, until the first move is made. */
var openingState = { address: location.hash, held: undefined, busy: null };

/** True until the page has chosen what it opens on. The routers ask; an address that comes meanwhile is the one that counts. */
function openingWaits() {
  if (remoteState.routed) return false;
  openingState.address = location.hash;
  return true;
}

/** What the engine holds (`held`) or whether it is busy became known; undefined for what this news does not say. */
function openingHears(held, busy) {
  if (remoteState.routed) return;
  var s = openingState;
  if (held !== undefined) s.held = held;
  if (busy !== undefined) s.busy = busy;
  var move = openingMove({ remote: !!window.__CYNCO_REMOTE, address: s.address, held: s.held, busy: !!s.busy });
  if (chatOfAddress(s.address) && s.busy === null && !(move.open && !move.send)) return; // busy or not decides this one
  if (!remoteRouteOnce(remoteState)) return;
  if (move.send) {
    // The chat the engine held on connect may have put its own address here meanwhile.
    if (location.hash !== s.address) history.replaceState(null, '', s.address);
    openProjectChat(move.open.slug, move.open.chat, true);
    return;
  }
  if (screenShown() !== move.screen) switchTab(move.screen);
  if (!move.say) return;
  sayNotOpened(move.say, s.address);
  history.replaceState(null, '', chatAddress() || '#chat');
}

/** The line that says a chat was not opened, with the way to it: a tap, which asks first. */
function sayNotOpened(text, address) {
  appendChatMsg('system', text + ' ');
  var open = document.createElement('button');
  open.type = 'button';
  open.className = 'chat-line-btn';
  open.textContent = 'Open it';
  open.onclick = function() { goProjectsHash(address); };
  document.getElementById('chatMessages').lastElementChild.appendChild(open);
}

/** The address of the project chat this page shows, or null: the coding chat, and a new chat until it has a name, are at #chat. */
function chatAddress() {
  var a = projectsState.active;
  return a && a.chat ? '#projects/' + encodeURIComponent(a.slug) + '/chat/' + encodeURIComponent(a.chat) : null;
}

/** An address was asked for and refused (the owner said no): put back the one of what is shown. */
function addressBack() {
  var at = screenShown();
  history.replaceState(null, '', at === 'chat' ? chatAddress() || '#chat' : at === 'projects' && projectsState.slug ? '#projects/' + encodeURIComponent(projectsState.slug) : '#' + at);
}
