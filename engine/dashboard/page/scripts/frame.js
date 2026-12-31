// ── The frame every screen sits in ──────────────────────────
// The menu, the top bar, what opens over a screen, and a screen's address. How it is laid out follows the window's
// width; what a page may show follows who asks (remoteTabSet). The statements that start it are in frame-start.js,
// the page's last part: a function here may be called from any part, and reads only what is declared above it.

/** Every screen: its name (`data-screen`, `#tab-<name>`, its address), what the top bar calls it, who sees it, and whether it has an explanation. */
var SCREENS = [
  { name: 'chat', title: 'Chat', who: 'both', about: false },
  { name: 'projects', title: 'Projects', who: 'both', about: false },
  { name: 'notices', title: 'Notices', who: 'both', about: true },
  { name: 'away', title: 'Away', who: 'phone', about: false },
  { name: 'missions', title: 'Missions', who: 'both', about: true },
  { name: 'windows', title: 'Windows and services', who: 'both', about: true },
  { name: 'governance', title: 'Governance', who: 'desk', about: false },
  { name: 'brain', title: 'Brain', who: 'desk', about: false },
  { name: 'history', title: 'History', who: 'desk', about: false },
  { name: 'learning', title: 'Learning', who: 'desk', about: true },
  { name: 'config', title: 'Config', who: 'desk', about: true }
];

var frameState = {
  screen: 'chat',   // the screen shown
  drawer: false,    // the menu is open over a narrow window
  sheet: null,      // the id of the open sheet
  picture: false,   // a picture is enlarged over everything (scripts/genui-pictures.js tells: framePicture)
  anchor: null,     // what opened it, and gets the keyboard back
  pushed: false,    // an entry of the browser's history stands for what is open, so Back closes it
  pushedAt: '',     // the address that entry was made at
  beneath: null,    // the mark the entry beneath it carries: Back lands on that one, a new address on none
  backing: false,   // that entry is being taken back; the browser does it later
  next: null        // an address asked for meanwhile
};

function screenShown() { return frameState.screen; }

/** The screen an address names, or null for a bare or an unknown one. `#projects/<slug>/chat/...` is the chat. Pure. */
function screenForAddress(hash) {
  var h = String(hash || '');
  if (h.indexOf('#projects/') === 0) return h.split('/')[2] === 'chat' ? 'chat' : 'projects';
  for (var i = 0; i < SCREENS.length; i++) if (h === '#' + SCREENS[i].name) return SCREENS[i].name;
  return null;
}

/**
 * The address of a screen for a page at `hash`: the one it has when that names the screen already. The chat screen's is
 * `own`, the address of the project chat it shows, so a reload comes back to it; an address that names a chat already is
 * that chat's, or that of the one being opened, and stays. Pure.
 */
function addressFor(name, hash, own) {
  if (name === 'chat' && own && hash.indexOf('#projects/') !== 0) return own;
  if (screenForAddress(hash) === name || (name === 'chat' && hash.length < 2)) return hash;
  return (name === 'chat' && own) || '#' + name;
}
/** The address of the project chat that is open, or null. Its page part is chat-open.js. */
function ownAddress() { return typeof chatAddress === 'function' ? chatAddress() : null; }
/** The address was rewritten where the page stands. Under an open drawer or sheet, or one whose entry the browser has yet to take back, that is the entry made for it, and the one beneath must follow when it closes (onFrameBack). */
function addressMoved() { if (frameState.pushed || frameState.backing) frameState.pushedAt = location.hash; }

/** Go to an address. One picked in an open drawer or sheet takes the place of the entry that stood for it. */
function goAddress(hash) {
  var s = frameState;
  if (s.backing) { s.next = hash; return; }
  var over = s.pushed && location.hash === s.pushedAt;
  s.pushed = false;
  if (hash === location.hash) {
    if (over) { s.backing = true; history.back(); }
  } else if (over) location.replace(hash);
  else location.hash = hash;
}

/** switchTab's last step: the top bar, what was open over the screen before, and the address (Projects sets its own). */
function frameShows(name) {
  frameState.screen = name;
  var about = false, title = name;
  for (var i = 0; i < SCREENS.length; i++) if (SCREENS[i].name === name) { about = SCREENS[i].about; title = SCREENS[i].title; }
  var el = document.getElementById('screenTitle');
  el.textContent = title;
  el.hidden = name === 'chat';
  document.getElementById('chatNameBtn').hidden = name !== 'chat';
  document.getElementById('topAction').hidden = !about;
  if (typeof chatTopAction === 'function') chatTopAction(name === 'chat'); // on the chat it is the bar's
  hideOverlays();
  if (name !== 'projects') goAddress(addressFor(name, location.hash, ownAddress()));
  refreshNeedsYou();
}

/** The address changed: Back, a link, an address typed. Projects' own addresses are its router's (projectsRoute). */
function addressRoute() {
  var h = location.hash, s = frameState;
  // It came while something was open, in a browser that did not say so first (onFrameBack).
  if (s.pushed && h !== s.pushedAt) leaveOverlays();
  if (h.indexOf('#projects') === 0) return;
  if (typeof openingWaits === 'function') openingWaits();
  var name = screenForAddress(h);
  // The desk starts on the chat with no address; a phone's bare address is behind its first screen.
  if (name === null && h.length < 2 && !window.__CYNCO_REMOTE) name = 'chat';
  // Back to where the coding chat was, with a project chat open: the screen is the same, and the address is the chat's.
  if (name === 'chat' && name === s.screen && ownAddress()) history.replaceState(null, '', ownAddress());
  if (name === null || name === s.screen || remoteTabSet(!!window.__CYNCO_REMOTE).indexOf(name) === -1) return;
  switchTab(name);
}

/** The screen a loaded page opens on, from its address. A phone's is openingHears' to say, once it is connected. */
function openAtAddress() {
  var h = location.hash;
  if (h.indexOf('#projects') === 0 || (window.__CYNCO_REMOTE && h !== '#missions')) return;
  var name = screenForAddress(h);
  if (name !== null && remoteTabSet(!!window.__CYNCO_REMOTE).indexOf(name) !== -1) switchTab(name);
}

// ── What opens over a screen ──

/** From 900px the menu stays open and a sheet is a panel. */
function frameWide() { return window.matchMedia('(min-width: 900px)').matches; }

/** What Back closes before it goes back: an enlarged picture, else an open sheet, else the open drawer, else nothing (null). Pure. */
function backCloses(state) { return state.picture ? 'picture' : state.sheet ? 'sheet' : state.drawer ? 'drawer' : null; }

/**
 * A picture was enlarged, or its enlargement closed (scripts/genui-pictures.js says which). Open, it gets the history
 * entry Back takes, as a sheet does: on a phone Back with a picture enlarged used to leave the chat. Closed by its own
 * button, Escape or a tap outside, that entry is taken back, unless a sheet or the drawer is still open and needs it.
 */
function framePicture(open) {
  var s = frameState;
  if (open) { s.picture = true; pushOverlay(); return; }
  if (!s.picture) return;
  s.picture = false;
  if (!s.sheet && !s.drawer) goAddress(location.hash);
}

function pushOverlay() {
  var s = frameState;
  if (s.pushed) return;
  s.beneath = String(Math.random());
  history.replaceState({ beneath: s.beneath }, '');
  history.pushState(null, '');
  s.pushed = true;
  s.pushedAt = location.hash;
}

/** Take down whatever is open; its history entry is the caller's to settle. */
function hideOverlays() {
  var s = frameState, app = document.getElementById('app');
  if (!s.drawer && !s.sheet) return;
  var sheet = s.sheet ? document.getElementById(s.sheet) : null;
  if (sheet) sheet.hidden = true;
  app.classList.remove('drawer');
  app.classList.remove('has-sheet');
  var to = s.anchor || document.getElementById('menuBtn');
  s.drawer = false; s.sheet = null; s.anchor = null;
  menuExpanded();
  if (to && to.getClientRects().length) to.focus();
}

/** Close the open drawer or sheet: Escape, a tap outside, a button in it. */
function closeOverlays() {
  var what = backCloses(frameState);
  if (!what) return;
  // The picture settles its own entry when it closes (framePicture).
  if (what === 'picture') { if (typeof genuiCloseLightbox === 'function') genuiCloseLightbox(); return; }
  hideOverlays();
  goAddress(location.hash);
}

/** Close an enlarged picture and what lies under it: nothing may be over what has just come (dockCard). */
function closeAllOverlays() {
  if (frameState.picture) closeOverlays();
  closeOverlays();
}

/** What is open goes, and its history entry stays: another address stands on that now. */
function leaveOverlays() {
  var s = frameState;
  s.pushed = false;
  if (s.picture) {
    s.picture = false;
    if (typeof genuiCloseLightbox === 'function') genuiCloseLightbox();
  }
  hideOverlays();
}

/**
 * popstate: the browser went back, or took back an entry that closeOverlays no longer needed, or a new address came. A
 * browser fires it for a link and a typed address too, before it says hashchange (Edge, measured 2026-12-30), so the
 * entry beneath what is open carries a mark: landing on that is Back, anything else is an address to show.
 */
function onFrameBack(e) {
  var s = frameState, mark = e && e.state && e.state.beneath;
  if (!mark || mark !== s.beneath) {
    // While an entry is still being taken back the browser goes there after this: the address is asked for again then.
    if (s.backing) s.next = location.hash;
    else if (backCloses(s)) leaveOverlays();
    return; // what it names is shown by addressRoute
  }
  // The entry beneath still has the address from before one was rewritten above it (addressMoved).
  if ((s.backing || s.pushed) && location.hash !== s.pushedAt) history.replaceState(e.state, '', s.pushedAt);
  if (s.backing) {
    var next = s.next;
    s.backing = false; s.next = null;
    if (next !== null && next !== location.hash) location.hash = next;
    return;
  }
  if (!backCloses(s)) return;
  s.pushed = false;
  if (s.picture) {
    // The picture goes first; a sheet or the drawer under it stays open and gets an entry of its own again.
    s.picture = false;
    if (typeof genuiCloseLightbox === 'function') genuiCloseLightbox();
    if (s.sheet || s.drawer) pushOverlay();
    return;
  }
  hideOverlays();
}

/**
 * Open the sheet `id`: on a narrow window from the bottom, on a wide one under `anchorEl` (or at the top right). One at a
 * time; the same call again closes it. The keyboard goes into it and comes back to `anchorEl`.
 */
function openSheet(id, anchorEl) {
  var el = document.getElementById(id);
  if (!el) return;
  if (frameState.sheet === id) { closeOverlays(); return; }
  hideOverlays();
  frameState.sheet = id;
  frameState.anchor = anchorEl || null;
  el.hidden = false;
  document.getElementById('app').classList.add('has-sheet');
  placeSheet(el, anchorEl);
  pushOverlay();
  el.focus();
}

/** On a wide window: under its anchor or above it, inside the page, whichever side has the room. */
function placeSheet(el, anchorEl) {
  el.style.left = el.style.right = el.style.top = el.style.bottom = '';
  if (!anchorEl || !frameWide() || !el.offsetParent) return;
  var a = anchorEl.getBoundingClientRect(), box = el.offsetParent.getBoundingClientRect();
  el.style.top = Math.round(a.bottom - box.top + 4) + 'px';
  if (a.left + el.offsetWidth + 12 <= box.right) { el.style.left = Math.round(a.left - box.left) + 'px'; el.style.right = 'auto'; }
  else el.style.right = Math.round(Math.max(12, box.right - a.right)) + 'px';
  // One opened from the foot of the page (the message box) stands above it.
  if (a.bottom + el.offsetHeight + 12 > box.bottom) { el.style.top = 'auto'; el.style.bottom = Math.round(box.bottom - a.top + 8) + 'px'; }
}

function menuExpanded() {
  var open = frameWide() ? !document.getElementById('app').classList.contains('closed') : frameState.drawer;
  document.getElementById('menuBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
}

/** The menu button: the drawer on a narrow window, hiding and showing the open list on a wide one. */
function toggleMenu() {
  var app = document.getElementById('app');
  if (frameWide()) app.classList.toggle('closed');
  else if (frameState.drawer) closeOverlays();
  else {
    hideOverlays();
    frameState.drawer = true;
    app.classList.add('drawer');
    pushOverlay();
    var here = document.getElementById('side').querySelector('.nav.active');
    if (here) here.focus();
  }
  menuExpanded();
}

/** While something is open: Escape closes it, and Tab goes round inside it. */
function onFrameKey(e) {
  var what = backCloses(frameState);
  if (!what) return;
  if (e.key === 'Escape') { e.preventDefault(); closeOverlays(); return; }
  if (e.key !== 'Tab') return;
  var box = what === 'picture' ? document.querySelector('.genui-lightbox') : document.getElementById(what === 'sheet' ? frameState.sheet : 'side');
  if (!box) return;
  var stops = Array.prototype.filter.call(box.querySelectorAll('button, a[href], input, select, textarea, [tabindex="0"]'), function(x) {
    return !x.disabled && x.getClientRects().length > 0;
  });
  var at = stops.indexOf(document.activeElement);
  if (at !== -1 && at !== (e.shiftKey ? 0 : stops.length - 1)) return;
  if (at === -1 && box.contains(document.activeElement) && !e.shiftKey && stops.length) return;
  e.preventDefault();
  if (stops.length) stops[e.shiftKey ? stops.length - 1 : 0].focus();
}

/** A press outside an open panel on a wide window closes it; a narrow one has the scrim for that. */
function onFramePress(e) {
  var s = frameState, el = s.sheet ? document.getElementById(s.sheet) : null;
  if (!el || !frameWide() || el.contains(e.target) || (s.anchor && s.anchor.contains(e.target))) return;
  closeOverlays();
}

/** The explanation of the screen shown, copied from where it stands in the screen: the words are kept once. */
function openAbout(anchorEl) {
  var to = document.getElementById('aboutText');
  while (to.firstChild) to.removeChild(to.firstChild);
  var from = document.querySelectorAll('.screen-about[data-about="' + frameState.screen + '"]');
  for (var i = 0; i < from.length; i++) {
    var of = from[i].getAttribute('data-about-title');
    if (of) { var h = document.createElement('div'); h.className = 'sec'; h.textContent = of; to.appendChild(h); }
    var p = from[i].cloneNode(true);
    p.className = '';
    p.removeAttribute('data-about');
    to.appendChild(p);
  }
  openSheet('aboutSheet', anchorEl);
}

// ── What waits for the owner ──

/** The "Needs you" pill: on while a card waits and another screen is shown. */
function needsYou(on) {
  document.getElementById('needsYou').hidden = !on || frameState.screen === 'chat';
}
/** The approvals and questions in the chat that nobody has answered (an ask card is a .chat-approval too). */
function openCards() { return document.querySelectorAll('.chat-approval:not(.resolved)').length; }
function refreshNeedsYou() { needsYou(openCards() > 0); }
/** The pill pressed: the chat, at the card that waits (one drawn while the chat was hidden was not scrolled to). */
function showOpenCard() {
  switchTab('chat');
  var card = document.querySelector('.chat-approval:not(.resolved)');
  if (card) card.scrollIntoView({ block: 'nearest' });
}

/** Does leaving the conversation end something? Pure. */
function frameNeedsConfirm(running, pendingCards) { return !!running || pendingCards > 0; }

/** Ask once before `what` ("Opening another chat") ends the turn that is open; true when there is none, or on a yes. */
function confirmLeaveTurn(what) {
  var cards = openCards();
  if (!frameNeedsConfirm(chatTurnRunning(), cards)) return true;
  return window.confirm(what + ' ends the turn that is ' + (cards > 0 ? 'waiting for your answer' : 'running') + '. Go on?');
}

// ── An open keyboard ──

/**
 * The height the page has to itself when something covers its bottom, or null when nothing does. An iPhone lays its
 * keyboard over the page and shrinks only the visual viewport; Android shrinks the page (`interactive-widget`). Pure.
 */
function visibleHeight(layoutH, visibleH, scale) {
  return scale > 1.01 || layoutH - visibleH < 80 ? null : Math.round(visibleH);
}
function fitVisibleArea() {
  var app = document.getElementById('app');
  var h = visibleHeight(window.innerHeight, window.visualViewport.height, window.visualViewport.scale);
  app.classList.toggle('covered', h !== null);
  if (h === null) { app.style.removeProperty('--app-h'); return; }
  app.style.setProperty('--app-h', h + 'px');
  window.scrollTo(0, 0); // the browser pans the page to the field; the page has already made room
}
// ── End of the frame ──
