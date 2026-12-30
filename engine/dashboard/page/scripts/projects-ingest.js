// ── project.ingest ────────────────────────────────────────

function onProjectIngest(event) {
  var fp = String(event.filePath || '');
  var rec = { indexed: !!event.indexed, reason: event.reason, chunks: event.chunks };
  var isPicture = /\.(png|jpe?g|webp|gif)$/i.test(fp);
  // A picture's look landed (image box): say so in the chat it was attached to.
  if (isPicture && event.indexed && event.kind === 'knowledge' && projectsState.active && projectsState.active.slug === event.slug) {
    appendChatMsg('system', 'Looked at ' + fp + ' — ' + indexedLabel(rec));
  }
  if (!event.indexed && event.reason !== 'looking at the picture…') {
    var key = fp + '|' + (event.reason || '');
    if (event.kind !== 'chat' || !projectsState.chatToasted[key]) {
      projectsState.chatToasted[key] = true;
      projToast(fp + ' — kept but not indexed: ' + (event.reason || 'no reason given'));
    }
  }
  if (event.kind === 'artifact' && projectsState.active && projectsState.active.slug === event.slug) {
    appendChatMsg('system', 'Saved artifact ' + fp + ' — ' + indexedLabel(rec));
  }
  if (event.kind === 'chat') {
    // A new chat has no file until its first turn is written; the first chat
    // ingest names it, so the strip, the hash and the Chats list catch up.
    var a = projectsState.active;
    var chatFile = fp.indexOf('chats/') === 0 ? fp.slice('chats/'.length) : '';
    if (a && a.slug === event.slug && !a.chat && chatFile) {
      a.chat = chatFile;
      // The pane shows exactly this chat now, drawn live: a later frame for it
      // (a reconnect, the answer to a re-open) is label-only, not a redraw.
      projectsState.renderedChat = a.slug + '/' + chatFile;
      if (typeof screenShown !== 'function' || screenShown() === 'chat') history.replaceState(null, '', '#projects/' + encodeURIComponent(a.slug) + '/chat/' + encodeURIComponent(chatFile));
      if (typeof addressMoved === 'function') addressMoved();
      projFetch(projUrl(a.slug) + '/chats').then(function(data) {
        if (typeof menuChatsHear === 'function') menuChatsHear(a.slug, data.chats || []);
        var c = (data.chats || []).filter(function(x) { return x.file === chatFile; })[0];
        if (c && projectsState.active === a) {
          a.title = c.title;
          document.getElementById('chatProjectLabel').textContent = 'Project: ' + (projectsState.names[a.slug] || a.slug) + ' › ' + c.title;
          showConnProject(a);
        }
      }).catch(function(err) { console.warn('[projects] chat title for strip: ' + err.message); });
    }
    if (projectsState.slug === event.slug) loadProjectChats(event.slug);
    return;
  }
  if (projectsState.slug !== event.slug) return;
  var area = fp.indexOf('knowledge/') === 0 ? 'knowledge' : fp.indexOf('artifacts/') === 0 ? 'artifacts' : null;
  if (!area) return;
  var name = fp.slice(area.length + 1);
  var map = projectsState[area];
  // Own entries only: a file named `__proto__` or `constructor` must not reach Object.prototype (code scanning, 2026-12-14).
  if (Object.prototype.hasOwnProperty.call(map, name) && map[name]) {
    map[name].indexed = rec.indexed;
    map[name].reason = rec.reason;
    map[name].chunks = rec.chunks;
    if (area === 'knowledge') renderKnowledgeList(); else renderArtifactsList();
  } else if (area === 'knowledge') {
    loadKnowledge(event.slug);
  } else {
    loadArtifacts(event.slug);
  }
}

// ── Init ──────────────────────────────────────────────────

(function initProjectsView() {
  var drop = document.getElementById('knowledgeDrop');
  if (drop) {
    drop.addEventListener('dragover', function(e) { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', function() { drop.classList.remove('over'); });
    drop.addEventListener('drop', function(e) {
      e.preventDefault();
      drop.classList.remove('over');
      if (!projectsState.slug) { projStatus('knowledgeStatus', 'err', 'Open a project first.'); return; }
      uploadKnowledgeFiles(e.dataTransfer && e.dataTransfer.files);
    });
  }
  window.addEventListener('hashchange', projectsRoute);
  projectsRoute();
})();
