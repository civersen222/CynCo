// ── Citations + save-as-artifact on the Chat tab ─────────

function clearChatCitations() {
  var el = document.getElementById('chatCitations');
  if (el) el.innerHTML = '';
}

function renderChatCitations(event) {
  var el = document.getElementById('chatCitations');
  if (!el) return;
  var cites = event.citations || [];
  if (!cites.length) { el.innerHTML = ''; return; }
  el.innerHTML = 'Sources: ' + cites.map(function(c) {
    return '[' + Number(c.n) + '] ' + escHtml(c.filePath) + (c.heading ? ' &rsaquo; ' + escHtml(c.heading) : '') + ' (' + Number(c.ordinal) + ')';
  }).join(' &nbsp; ');
  if (typeof chatFollow === 'function') chatFollow();
}

/** Give every finished assistant reply in a project chat "Save as artifact" and "Show as UI" links. */
function markSaveableReplies() {
  if (!projectsState.active) return;
  var replies = document.querySelectorAll('#chatMessages .chat-msg-assistant:not([data-reply])');
  for (var i = 0; i < replies.length; i++) {
    var div = replies[i];
    var rawReply = div.getAttribute('data-raw');
    if (rawReply === null) rawReply = div.textContent;
    if (!rawReply.trim()) continue;
    var idx = projectsState.replyCount++;
    div.setAttribute('data-reply', String(idx));
    var link = document.createElement('div');
    link.className = 'chat-save-artifact';
    link.innerHTML = '<a class="proj-link" onclick="saveAsArtifact(' + idx + ')">Save as artifact</a>' +
      ' &middot; <a class="proj-link" onclick="showReplyAsUi(' + idx + ')">Show as UI</a>';
    div.insertAdjacentElement('afterend', link);
  }
  if (typeof chatFollow === 'function') chatFollow();
}

function saveAsArtifact(msgIndex) {
  if (!projectsState.active) { appendChatMsg('system', 'Save as artifact needs an open project chat.'); return; }
  if (projectChatUnsettled()) return;
  if (!ws || ws.readyState !== 1) { appendChatMsg('system', 'Not connected to the engine — nothing was saved.'); return; }
  var name = window.prompt('Artifact name', 'reply-' + (msgIndex + 1));
  if (name === null) return;
  name = name.trim();
  if (!name) { appendChatMsg('system', 'An artifact needs a name — nothing was saved.'); return; }
  var text = 'Save the previous reply as an artifact named "' + name.replace(/["“”]/g, "'") + '" using SaveArtifact.' + replyReference(msgIndex, 'save');
  // A project chat works in its own folder: no cwd on the frame.
  ws.send(JSON.stringify({ type: 'user.message', text: text }));
  clearChatCitations();
  appendChatMsg('user', text);
  appendChatMsg('system', 'Waiting for the artifact "' + name + '" to be saved…');
  if (typeof chatTurnOpens === 'function') chatTurnOpens();
}

/**
 * Ask for a reply to be redrawn as a RenderUI surface. "as UI" is a request the
 * engine forces (engine/genui/intent.ts): the turn's model calls go out with
 * tool_choice 'required' until a surface draws, so this works even when the
 * model wrote options as prose (F171).
 */
function showReplyAsUi(msgIndex) {
  if (!projectsState.active) { appendChatMsg('system', 'Show as UI needs an open project chat.'); return; }
  if (projectChatUnsettled()) return;
  if (!ws || ws.readyState !== 1) { appendChatMsg('system', 'Not connected to the engine — nothing was sent.'); return; }
  var text = 'Show your previous reply as UI with RenderUI: the same content, no new facts.' + replyReference(msgIndex, 'show');
  // Sent the way a FollowUps chip is: a click that lands while a turn runs is
  // queued by the engine (handleUiAction) and delivered when it ends, where a
  // user.message would meet the busy guard and be dropped.
  ws.send(JSON.stringify({ type: 'ui.action', surfaceId: 'show-as-ui', action: 'followup', label: 'Show as UI', userMessage: text }));
  clearChatCitations();
  appendChatMsg('user', text);
  if (typeof chatTurnOpens === 'function') chatTurnOpens();
}

/**
 * How a "Save as artifact" / "Show as UI" message names its reply: always by
 * its opening words — "the previous reply" alone is wrong once a turn drew
 * only a surface (no prose bubble), or while another turn runs. Quotes in the
 * excerpt become apostrophes so they cannot end the quote early, and the
 * engine's classifier cuts the excerpt off at this lead-in (intent.ts).
 */
function replyReference(msgIndex, verb) {
  var div = document.querySelector('#chatMessages .chat-msg-assistant[data-reply="' + msgIndex + '"]');
  if (!div) return '';
  var raw = div.getAttribute('data-raw');
  if (raw === null) raw = div.textContent;
  return ' The reply to ' + verb + ' is the one that begins: "' + raw.trim().slice(0, 120).replace(/["“”]/g, "'") + '".';
}

