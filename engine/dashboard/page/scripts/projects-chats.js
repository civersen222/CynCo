// ── Chats ─────────────────────────────────────────────────

function loadProjectChats(slug) {
  var el = document.getElementById('projectChats');
  return projFetch(projUrl(slug) + '/chats').then(function(data) {
    if (projectsState.slug !== slug) return;
    var chats = data.chats || [];
    menuChatsHear(slug, chats);
    if (!chats.length) { el.innerHTML = '<span class="proj-muted">No chats yet &mdash; start one with New chat.</span>'; return; }
    el.innerHTML = chats.map(function(c) {
      return '<div class="row proj-row">' +
        '<a class="proj-open grow" href="#projects/' + encodeURIComponent(slug) + '/chat/' + encodeURIComponent(c.file) + '" onclick="event.preventDefault();goProjectsHash(this.getAttribute(\'href\'))"><span class="proj-name">' + escHtml(c.title || c.file) + '</span>' +
        '<span class="proj-sub">' + c.messages + ' messages &middot; ' + escHtml(String(c.createdAt || '').slice(0, 16).replace('T', ' ')) + '</span></a>' +
        '<button class="btn btn-quiet" title="Rename" aria-label="Rename" data-file="' + escHtml(c.file) + '" data-title="' + escHtml(c.title || '') + '" onclick="renameProjectChat(this.getAttribute(\'data-file\'), this.getAttribute(\'data-title\'))">&#9998;</button></div>';
    }).join('');
  }).catch(function(err) {
    console.warn('[projects] chats: ' + err.message);
    el.innerHTML = '<span class="proj-err">Could not list chats: ' + escHtml(err.message) + '</span>';
  });
}

function renameProjectChat(file, current) {
  var slug = projectsState.slug;
  var title = window.prompt('Rename chat', current || '');
  if (title === null) return;
  if (!title.trim()) { projStatus('projectsStatus', 'err', 'A chat title cannot be empty.'); return; }
  projJson('PATCH', projUrl(slug) + '/chats/' + encodeURIComponent(file), { title: title }).then(function(r) {
    projStatus('projectsStatus', 'ok', 'Renamed ' + r.file + ' to "' + r.title + '"');
    loadProjectChats(slug);
  }).catch(function(err) {
    console.warn('[projects] rename chat: ' + err.message);
    projStatus('projectsStatus', 'err', 'Rename failed: ' + err.message);
  });
}

/**
 * Bind the engine's conversation to a project chat (file null = a new chat),
 * then show the Chat tab. An existing chat's transcript is fetched and drawn
 * into the pane FIRST, so the user sees the turns the model is resuming from.
 * It ends a turn that is running (the engine does, on any project.open), so it
 * asks first; `asked` when that question has been put, or cannot arise.
 */
function openProjectChat(slug, file, asked) {
  if (!slug) { projStatus('projectsStatus', 'err', 'Open a project first.'); return; }
  if (!asked && typeof confirmLeaveTurn === 'function' && !confirmLeaveTurn(file ? 'Opening another chat' : 'Starting a new chat')) return;
  // A new chat OMITS `chat`: the command schema accepts a transcript file
  // name or no field at all, and refuses `chat: null`.
  var msg = { type: 'project.open', slug: slug };
  if (file) msg.chat = file;
  if (!ws || ws.readyState !== 1) {
    // On a page load straight onto a chat hash the socket is still opening.
    var tries = 0;
    var timer = setInterval(function() {
      tries++;
      if (ws && ws.readyState === 1) { clearInterval(timer); openProjectChat(slug, file, true); }
      else if (tries >= 40) {
        clearInterval(timer);
        projStatus('projectsStatus', 'err', 'Not connected to the engine — could not open the chat.');
        appendChatMsg('system', 'Not connected to the engine — could not open project chat ' + slug + (file ? '/' + file : '') + '.');
      }
    }, 250);
    return;
  }
  switchTab('chat');
  if (!file) {
    projectsState.renderedChat = null;
    ws.send(JSON.stringify(msg));
    appendChatMsg('system', 'Opening ' + (projectsState.names[slug] || slug) + ' › new chat…');
    return;
  }
  // The chat the engine holds may still be loading into the pane; what it draws is not wanted any more.
  projectsState.openedSeq++;
  clearChatPane();
  appendChatMsg('system', 'Loading ' + (projectsState.names[slug] || slug) + ' › ' + file + '…');
  return fetchTranscript(slug, file).then(function(t) {
    // The first clear freed the last chat's pictures. This one keeps the
    // picture map: a ui.image that landed while the transcript loaded is newer
    // than the record the server read. The prune then frees whatever was drawn
    // meanwhile and is not shown now.
    clearChatPane(true);
    renderTranscript(t);
    genuiPruneImages();
    projectsState.renderedChat = slug + '/' + file;
  }).catch(function(err) {
    console.warn('[projects] transcript ' + file + ': ' + err.message);
    projectsState.renderedChat = null;
    appendChatMsg('system', 'Could not load the earlier messages of ' + file + ': ' + err.message);
  }).then(function() {
    if (!ws || ws.readyState !== 1) { appendChatMsg('system', 'Not connected to the engine — the chat was not opened.'); return; }
    ws.send(JSON.stringify(msg));
  });
}

/** One project chat's stored transcript — the reopen path and the reconnect path both draw from it. */
function fetchTranscript(slug, file) {
  return projFetch(projUrl(slug) + '/chats/' + encodeURIComponent(file));
}

/** Empty the Chat pane and free its pictures; `keepPictures` when the same chat is about to be redrawn into it. */
function clearChatPane(keepPictures) {
  var msgs = document.getElementById('chatMessages');
  if (msgs) msgs.innerHTML = '';
  if (typeof chatBarSteps === 'function') chatBarSteps();
  clearChatCitations();
  if (!keepPictures) genuiForgetImages();
  if (typeof chatToEnd === 'function') chatToEnd();
}

/**
 * Draw a stored transcript the way the live chat draws it: user and assistant
 * text as messages, each tool call as a step (✓/✗ and what it answered, from
 * its result), folded by the code that folds a live one; thinking is skipped.
 */
function renderTranscript(t) {
  var messages = (t && t.messages) || [];
  var failed = {}, answered = {};
  messages.forEach(function(m) {
    (m.content || []).forEach(function(b) {
      if (!b || b.type !== 'tool_result') return;
      if (b.is_error) failed[b.tool_use_id] = true;
      answered[b.tool_use_id] = typeof b.content === 'string' ? b.content
        : (Array.isArray(b.content) ? b.content : []).map(function(c) { return c && typeof c.text === 'string' ? c.text : ''; }).filter(Boolean).join('\n');
    });
  });
  var shown = 0;
  messages.forEach(function(m) {
    var blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content || '') }];
    var text = blocks.filter(function(b) { return b && b.type === 'text' && b.text; }).map(function(b) { return b.text; }).join('\n');
    if (!text.trim()) text = ''; // a blank between two calls is no piece of an answer (as in the stream.token arm)
    if (m.role === 'user' && text) { appendChatMsg('user', text); shown++; }
    if (m.role === 'assistant') {
      if (text) { appendChatMsg('assistant', text + (m.aborted ? '\n(interrupted)' : '')); shown++; }
      blocks.forEach(function(b) {
        if (!b || b.type !== 'tool_use') return;
        var rowId = appendChatTool(b.name || 'tool', summarizeInput(b.name, b.input), failed[b.id] ? 'error' : 'success', null, b.input);
        var got = answered[b.id] && typeof document !== 'undefined' ? document.getElementById(rowId + '-detail') : null;
        if (got && got.querySelector) got.querySelector('.step-result').textContent = answered[b.id].slice(0, 2000);
        // A stored RenderUI call: the chat route serves the spec validateSpec made
        // of it (projects/api.ts), so it redraws as it showed live. A call that
        // failed live, or whose spec drew nothing, comes back withdrawn, never as
        // live controls; unknown types still draw a muted box.
        if (b.name === 'RenderUI' && b.input && typeof b.input === 'object' && typeof upsertSurface === 'function') {
          var tid = typeof b.id === 'string' && b.id ? b.id : 'transcript-' + rowId;
          var drawable = !failed[b.id] && b.input.spec && typeof b.input.spec === 'object';
          var sid = drawable && typeof b.input.surface === 'string' && GENUI_ID_RE.test(b.input.surface) ? b.input.surface : tid;
          genuiToolRows[tid] = rowId;
          upsertSurface({ type: 'ui.render', toolId: tid, surfaceId: sid, partial: false,
            spec: drawable ? b.input.spec : null,
            errors: drawable ? [] : [failed[b.id] ? 'this call failed when it ran' : 'nothing could be drawn'] });
        }
      });
    }
  });
  if (!shown) appendChatMsg('system', 'This chat has no messages yet.');
  return shown;
}

function leaveProject() {
  if (!confirmLeaveTurn('Leaving the project')) return;
  switchTab('chat'); // from the menu or the chat's sheet: what follows is said in the chat
  if (!ws || ws.readyState !== 1) { appendChatMsg('system', 'Not connected to the engine — cannot leave the project.'); return; }
  ws.send(JSON.stringify({ type: 'project.open', slug: null }));
  appendChatMsg('system', 'Leaving the project…');
}

/* The CWD box while a project is bound: it shows the project folder, read-only,
   and no user.message carries a cwd (the engine refuses one in a project chat;
   sending the launch dir only made the box lie). The coding value is kept and
   put back when the project is left. */
function showProjectCwd(slug) {
  var box = document.getElementById('chatCwd');
  if (!box) return;
  if (!box.readOnly) projectsState.codingCwd = box.value;
  box.readOnly = true;
  box.value = projectsState.paths[slug] || ('project folder: ' + (projectsState.names[slug] || slug));
  box.title = 'A project chat works in its own project folder; leave the project to change this.';
}
function restoreCodingCwd() {
  var box = document.getElementById('chatCwd');
  if (!box || !box.readOnly) return;
  box.readOnly = false;
  // A page loaded while a project was bound learned the PROJECT folder as its
  // cwd; sending that back would pull the coding session into the project.
  var kept = projectsState.codingCwd || '';
  var norm = function(p) { return String(p).replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase(); };
  Object.keys(projectsState.paths).forEach(function(s) { if (kept && norm(projectsState.paths[s]) === norm(kept)) kept = ''; });
  box.value = kept;
  box.title = '';
  projectsState.codingCwd = null;
  // The engine is back in its launch directory; ask it which that is.
  fetch('/api/session').then(function(r) { return r.json(); }).then(function(data) {
    if (data && data.projectPath && !projectsState.active && !box.readOnly) box.value = data.projectPath;
  }).catch(function(err) { console.warn('[projects] coding cwd after leaving: ' + err.message); });
}
/** The engine's coding working directory: into the box, or kept for later while a project holds it. */
function setCodingCwd(path) {
  var box = document.getElementById('chatCwd');
  if (!box) return;
  if (box.readOnly) projectsState.codingCwd = path; else box.value = path;
}

/**
 * What /api/session said the engine holds, against the chat this pane shows.
 * After an engine restart (or a dispatch swap, F141) the server sends no
 * project.opened on connect — a restarted engine holds no project — and the
 * pane kept its strip while every message went, with no cwd, to the coding
 * session: no project memory, no project tools, no pictures (F175; dashboard
 * transcript, 2026-10-11). `session` is /api/session's answer: `project` is
 * the engine's binding (null: none), `processing` and `turns` its coding
 * session's state; undefined when the answer did not say (`failure` is why).
 * Runs once per connect (`seq`), and never after a project.opened frame
 * settled this connect — a frame is the engine's word, and this page never
 * sends a project.open in reply to one.
 *   - the engine holds nothing and is idle with no coding turn taken (a
 *     restart; or another client left the chat while this socket was down —
 *     the answer cannot tell, so the line says neither) and the pane shows a
 *     project chat: send project.open for it (a new chat omits `chat`, as
 *     openProjectChat does) and say so; the engine reloads the transcript and
 *     answers project.opened, which onProjectOpened takes as the chat already
 *     shown, or session.error, which onProjectOpenRefused takes;
 *   - the engine holds nothing but a coding turn is running, or turns have
 *     been taken: another client is in the coding session, and main.ts runs a
 *     project.open through startProjectSession, which aborts that turn and
 *     swaps its conversation out. Nothing is sent; the pane becomes the coding
 *     session and says so — only a deliberate open from the Projects tab may
 *     displace a conversation someone is in;
 *   - the engine holds the chat shown: settled, nothing to send;
 *   - the engine holds another chat: its on-connect frame redraws the pane and
 *     settles the connect; until then the pane sends nothing.
 * Until the connect is settled every project send is refused, not queued
 * (projectChatUnsettled): a queued message would have to be sent, or dropped,
 * once the answer came, and a refused re-open leaves it with no right place to
 * go; a refusal keeps the text in the box and says why.
 */
function reconcileProjectBinding(seq, session, failure) {
  if (seq !== projectsState.connectSeq || projectsState.reconciled || projectsState.rebind) return;
  var a = projectsState.active;
  if (!a) { projectsState.reconciled = true; return; }
  var name = (projectsState.names[a.slug] || a.slug) + ' › ' + (a.title || 'new chat');
  var project = session ? session.project : undefined;
  if (project === undefined) {
    console.warn('[projects] could not reconcile project chat ' + a.slug + ': ' + (failure || '/api/session did not name the project'));
    appendChatMsg('system', 'Could not check which chat the engine holds' + (failure ? ' (' + failure + ')' : '') +
      ' — project chat ' + name + ' is not reconnected; reload the page or reopen it from the Projects tab.');
    return;
  }
  if (project && project.slug) {
    if (project.slug === a.slug && (project.chat || null) === (a.chat || null)) projectsState.reconciled = true;
    return;
  }
  var busy = session.processing === true ? 'a turn is running'
    : session.turns > 0 ? session.turns + (session.turns === 1 ? ' turn' : ' turns') + ' so far' : '';
  if (busy) {
    console.warn('[projects] project chat ' + a.slug + ' not reopened: the engine is in the coding session (' + busy + ')');
    unbindProjectPane('The engine is in the coding session (' + busy + ') — project chat ' + name +
      ' was not reopened; this pane is the coding session now; reopen the chat from the Projects tab.');
    return;
  }
  if (!ws || ws.readyState !== 1) {
    // The socket closed again meanwhile; the next open reconciles afresh.
    console.warn('[projects] socket closed before project chat ' + a.slug + ' could be reopened');
    return;
  }
  var msg = { type: 'project.open', slug: a.slug };
  if (a.chat) msg.chat = a.chat;
  projectsState.rebind = { seq: seq, slug: a.slug, chat: a.chat || null, title: a.title || null };
  ws.send(JSON.stringify(msg));
  // The connection panel's Project row went with /api/session's `project: null`
  // (seedSessionCounters); while the re-open is pending it shows what the strip shows.
  showConnProject(a);
  appendChatMsg('system', 'The engine holds no project chat (a restart, or another client left it) — reopening ' + name);
}

/**
 * The pane stops showing a project chat the engine does not hold: strip and
 * Project row off, the coding cwd back in the box, the hash off the chat,
 * `line` said. Settles the connect, so the next send is a coding turn.
 */
function unbindProjectPane(line) {
  projectsState.rebind = null;
  projectsState.reconciled = true;
  projectsState.active = null;
  projectsState.renderedChat = null;
  restoreCodingCwd();
  showConnProject(null);
  document.getElementById('chatProjectStrip').classList.remove('visible'); if (typeof showChatAttach === 'function') showChatAttach(false);
  appendChatMsg('system', line);
  var ph = parseProjectsHash();
  if (ph && ph.chat !== undefined) { history.replaceState(null, '', '#chat'); if (typeof addressMoved === 'function') addressMoved(); }
}

/**
 * A session.error for a project.open: ours, if a re-open to an engine holding
 * no project is pending (reconcileProjectBinding) and the refusal does not name
 * another chat or project — main.ts broadcasts every refusal to every socket,
 * so another tab's click on a chat that is gone lands here too, and must not
 * drop this pane to the coding session while its own re-open is still being
 * answered. openBinding's refusals end with the name of what was refused
 * (`no such project: <slug>`, `no such chat: <chat>`); any other shape is taken
 * as ours. The engine holds no project, so the pane must not keep its strip
 * and send the next message to the coding session as if it were the chat —
 * back to the coding session, said so. Any other refusal is shown where it
 * was sent.
 */
function onProjectOpenRefused(error) {
  var r = projectsState.rebind;
  var err = String(error || '');
  if (!r || err.indexOf('project.open') < 0) return;
  var named = /no such (chat|project): (.+)$/.exec(err);
  if (named && named[2] !== (named[1] === 'chat' ? r.chat : r.slug)) return;
  unbindProjectPane('Could not reopen project chat ' + (projectsState.names[r.slug] || r.slug) + ' › ' + (r.title || 'new chat') +
    ' (' + error + ') — this pane is the coding session now; reopen the chat from the Projects tab.');
}

/** True, and said so, while this connect has not settled which chat the engine holds — a project send now could land in the coding session. */
function projectChatUnsettled() {
  if (!projectsState.active || projectsState.reconciled !== false) return false;
  appendChatMsg('system', 'Reconnecting the project chat — try again in a moment.');
  return true;
}

/**
 * `project.opened` — from this page's own project.open, or the frame the server
 * sends every socket that connects while a project is bound (a reload, a
 * reconnect, a second tab). Never sends anything: an on-connect frame must not
 * turn into a project.open. Any frame is the engine's word on what it holds:
 * it settles the connect (reconcileProjectBinding) and answers a pending re-open.
 *   - the chat this pane already shows (a reconnect of this page, or the
 *     re-open after an engine restart — a chat begun as a new chat here is
 *     "shown" from the project.ingest that named it): refresh the strip
 *     label, nothing else;
 *   - an existing chat the pane does not show (a page load into a bound chat):
 *     fetch its transcript and draw it, THEN the "Opened …" line — so a reload
 *     is not a blank pane with only the next thinking streaming in;
 *   - a new chat: a fresh pane — unless it answers this page's re-open of a
 *     chat the engine lost before project.ingest named it (its first turn was
 *     in flight): the turn drawn stays, and where its record went is said.
 */
function onProjectOpened(event) {
  // The re-open this page sent to an engine holding no project, if this frame answers it.
  var rebind = projectsState.rebind;
  projectsState.reconciled = true;
  projectsState.rebind = null;
  var strip = document.getElementById('chatProjectStrip');
  var setLabel = function() {
    document.getElementById('chatProjectLabel').textContent =
      'Project: ' + (projectsState.names[event.slug] || event.slug) + ' › ' + (event.title || 'new chat');
    showConnProject(event.slug ? event : null);
  };
  var key = event.slug && event.chat ? event.slug + '/' + event.chat : null;
  var prev = projectsState.active;
  if (key && prev && prev.slug === event.slug && prev.chat === event.chat && projectsState.renderedChat === key) {
    projectsState.active = { slug: event.slug, chat: event.chat, title: event.title };
    setLabel();
    strip.classList.add('visible'); if (typeof showChatAttach === 'function') showChatAttach(true);
    return;
  }
  var seq = ++projectsState.openedSeq;
  clearChatCitations();
  if (!event.slug) {
    projectsState.active = null;
    projectsState.renderedChat = null;
    restoreCodingCwd();
    showConnProject(null);
    strip.classList.remove('visible'); if (typeof showChatAttach === 'function') showChatAttach(false);
    appendChatMsg('system', 'Left the project — back to the coding session.');
    var ph = parseProjectsHash();
    if (ph && ph.chat !== undefined) { history.replaceState(null, '', '#chat'); if (typeof addressMoved === 'function') addressMoved(); }
    return;
  }
  projectsState.active = { slug: event.slug, chat: event.chat, title: event.title };
  showProjectCwd(event.slug);
  if (!projectsState.paths[event.slug]) {
    projFetch('/api/projects').then(function(data) {
      (data.projects || []).forEach(function(p) { if (p.path) projectsState.paths[p.slug] = p.path; });
      if (projectsState.active && projectsState.active.slug === event.slug) showProjectCwd(event.slug);
    }).catch(function(err) { console.warn('[projects] folder for the CWD box: ' + err.message); });
  }
  setLabel();
  strip.classList.add('visible'); if (typeof showChatAttach === 'function') showChatAttach(true);
  if (!projectsState.names[event.slug]) {
    projFetch(projUrl(event.slug)).then(function(meta) { projectsState.names[event.slug] = meta.name; setLabel(); })
      .catch(function(err) { console.warn('[projects] name for strip: ' + err.message); });
  }
  // On another screen the address is that screen's: the engine says which chat it holds on every connect.
  if (event.chat && (typeof screenShown !== 'function' || screenShown() === 'chat')) history.replaceState(null, '', '#projects/' + encodeURIComponent(event.slug) + '/chat/' + encodeURIComponent(event.chat));
  else if (!event.chat && (parseProjectsHash() || {}).chat !== undefined) history.replaceState(null, '', '#chat'); // the address is the chat's before it; this one has no name yet
  if (typeof addressMoved === 'function') addressMoved();
  projStatus('projectsStatus', '', '');
  if (projectsState.slug === event.slug) loadProjectChats(event.slug);
  var opened = function(note) {
    appendChatMsg('system', 'Opened ' + (projectsState.names[event.slug] || event.slug) + ' › ' + (event.title || 'new chat') + (note || ''));
    markSaveableReplies();
  };
  var msgs = document.getElementById('chatMessages');
  // openProjectChat already drew this chat's transcript; keep it.
  if (key && projectsState.renderedChat === key) { opened(''); return; }
  if (!key) {
    projectsState.renderedChat = null;
    if (rebind && rebind.slug === event.slug && !rebind.chat) {
      // The answer to this page's re-open of an unnamed chat: the engine names
      // a chat's file at the start of its first turn and tells the page
      // (project.ingest) only at the turn's natural end, so a turn cut off
      // between the two left the pane holding a chat it has no name for. The
      // engine opened a fresh one; what was drawn stays, with its whereabouts.
      var cut = msgs && msgs.querySelector('.chat-msg-user');
      opened(cut ? ' — the turn drawn above was cut off before its chat was named; look for it under the project\'s Chats list; this is a fresh chat' : '');
      return;
    }
    // A new chat: anything in the pane belongs to the conversation the engine left.
    clearChatPane();
    opened('');
    return;
  }
  // A page load / reconnect into a bound chat. What the pane holds now belongs
  // to another conversation and goes; whatever streams in while the transcript
  // loads is this chat's live turn and stays, after the stored turns.
  projectsState.renderedChat = null;
  var stale = msgs ? Array.prototype.slice.call(msgs.children) : [];
  var settle = function(draw) {
    if (seq !== projectsState.openedSeq || !msgs) return;
    stale.forEach(function(n) { if (n.parentNode === msgs) msgs.removeChild(n); });
    var live = Array.prototype.slice.call(msgs.children);
    live.forEach(function(n) { msgs.removeChild(n); });
    draw();
    if (typeof chatBarSteps === 'function') chatBarSteps();
    live.forEach(function(n) { msgs.appendChild(n); });
    // The stale conversation's pictures went with its nodes.
    genuiPruneImages();
    if (typeof chatToEnd === 'function') chatToEnd();
  };
  return fetchTranscript(event.slug, event.chat).then(function(t) {
    settle(function() {
      renderTranscript(t);
      projectsState.renderedChat = key;
      opened('');
    });
  }).catch(function(err) {
    console.warn('[projects] transcript on connect ' + event.chat + ': ' + err.message);
    settle(function() {
      appendChatMsg('system', 'Could not load the earlier messages of ' + event.chat + ': ' + err.message);
      opened(' (' + event.chat + ')');
    });
  });
}

