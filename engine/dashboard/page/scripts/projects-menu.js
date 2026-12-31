// ── The menu's part for an open project: New chat, and that project's chats ──

/** The project whose chat is open, and what the menu lists for it: `chats` null while not known, `error` when the list could not be read. */
var menuChats = { slug: null, chat: null, chats: null, error: '', drawn: '' };

/** The open conversation changed, or its name did (showChatName): `p` is the project chat, or null for the coding chat. */
function showMenuChats(p) {
  var m = menuChats, slug = p && p.slug ? p.slug : null;
  if (slug !== m.slug) { m.slug = slug; m.chats = null; m.error = ''; }
  m.chat = (slug && p.chat) || null;
  drawMenuChats();
  if (!slug || (m.chats && (!m.chat || menuChatOpen()))) return;
  projFetch(projUrl(slug) + '/chats').then(function(data) { menuChatsHear(slug, data.chats || []); }).catch(function(err) {
    console.warn('[projects] chats for the menu: ' + err.message);
    if (menuChats.slug !== slug || menuChats.chats) return;
    menuChats.error = err.message;
    drawMenuChats();
  });
}

/** A project's chats became known, whoever asked for them; newest first, as the route gives them. */
function menuChatsHear(slug, chats) {
  if (menuChats.slug !== slug) return;
  menuChats.chats = chats;
  menuChats.error = '';
  drawMenuChats();
}

/** The open chat's entry in the list, or undefined: a new chat has none until its first turn has named it. */
function menuChatOpen() {
  return (menuChats.chats || []).filter(function(c) { return c.file === menuChats.chat; })[0];
}

function drawMenuChats() {
  var m = menuChats, box = document.getElementById('menuChats'), head = document.getElementById('menuChatsHead'), own = document.getElementById('chatRow');
  document.getElementById('menuNewChat').hidden = head.hidden = box.hidden = !m.slug;
  head.textContent = m.slug ? 'Chats in ' + (projectsState.names[m.slug] || m.slug) : '';
  var open = menuChatOpen(), now = new Date();
  var html = !m.slug ? '' : m.error ? '<span class="proj-err">Could not list chats: ' + escHtml(m.error) + '</span>' : (m.chats || []).map(function(c) {
    var title = escHtml(c.title || c.file);
    return '<button class="nav"' + (c === open ? ' data-open' : '') + ' title="' + title + '" data-file="' + escHtml(c.file) + '" onclick="openMenuChat(this.getAttribute(\'data-file\'))">' +
      '<span class="grow">' + title + '</span><span class="sidenote">' + (c === open ? 'open' : escHtml(chatWhen(c.createdAt, now))) + '</span></button>';
  }).join('');
  // Drawn again only when it changed: the reader's place in it, and the keyboard's, stay.
  var changed = html !== m.drawn;
  if (changed) { m.drawn = html; box.innerHTML = html; }
  // One row stands for the open chat, and switchTab marks it: its row in the list, else the chat's own.
  own.hidden = !!open;
  var row = open ? box.querySelector('[data-open]') : own, here = screenShown() === 'chat';
  own.removeAttribute('data-screen');
  row.setAttribute('data-screen', 'chat');
  [own, row].forEach(function(r) {
    var on = here && r === row;
    r.classList.toggle('active', on);
    if (on) r.setAttribute('aria-current', 'page'); else r.removeAttribute('aria-current');
  });
  if (changed && open && row.offsetTop + row.offsetHeight > box.clientHeight) box.scrollTop = row.offsetTop;
}

/** A chat pressed in the menu. Another one than the open one ends a turn that is running, so openProjectChat asks. */
function openMenuChat(file) {
  if (file === menuChats.chat) { switchTab('chat'); return; }
  openProjectChat(menuChats.slug, file);
}

/** When a chat was begun, short enough for the end of a row: today its time, in the last week its day, else its date. Pure. */
function chatWhen(createdAt, now) {
  var d = new Date(createdAt || '');
  if (isNaN(d.getTime())) return '';
  var days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
  if (days === 0) return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  if (days > 0 && days < 7) return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()];
  var month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  return d.getDate() + ' ' + month + (d.getFullYear() === now.getFullYear() ? '' : ' ' + d.getFullYear());
}
