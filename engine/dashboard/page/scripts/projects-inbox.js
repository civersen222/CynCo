// ── Artifacts ─────────────────────────────────────────────

// ── Inbox: drafts of work done while nobody was in the chat ──────────
// A scheduled run whose working folder is this project files its answer in
// inbox/ (engine/projects/inbox.ts). A draft is not knowledge and not an
// artifact until it is accepted here. The three builders below are pure and
// pinned by engine/__tests__/dashboard/inboxView.test.ts.

function inboxTabLabel(n) {
  return n > 0 ? 'Inbox (' + n + ')' : 'Inbox';
}

/** A count for the project list; nothing when no draft waits. */
function draftBadgeHtml(n) {
  return n > 0 ? ' <span class="chip warn">' + n + ' draft' + (n === 1 ? '' : 's') + '</span>' : '';
}

/** The Inbox tab's rows. Names, sources and summaries are a run's or a hand's words: escaped, every one. */
function inboxListHtml(data) {
  var drafts = (data && data.drafts) || [];
  if (!drafts.length) {
    return '<span class="proj-muted">No drafts. Work a scheduled run does for this project while you were away lands here for you to accept or discard.</span>';
  }
  var out = data.full ? '<div class="proj-warn">The inbox is full: accept or discard drafts to let new work in.</div>' : '';
  for (var i = 0; i < drafts.length; i++) {
    var d = drafts[i];
    var name = escHtml(d.name);
    var when = d.addedAt ? new Date(d.addedAt).toLocaleString() : '';
    var button = function(cls, fn, label) {
      return '<button class="btn ' + cls + '" data-name="' + name + '" onclick="' + fn + '(this.getAttribute(\'data-name\'))">' + label + '</button>';
    };
    out += '<div class="inbox-row" data-dname="' + name + '">' +
      '<div class="inbox-name">' + name + '</div>' +
      '<div class="inbox-meta">' + escHtml(when) + ' &middot; ' + escHtml(d.from || '') + ' &middot; ' + Math.max(1, Math.round((d.bytes || 0) / 1024)) + ' KB</div>' +
      (d.summary ? '<div class="inbox-summary">' + escHtml(d.summary) + '</div>' : '') +
      '<div class="inbox-actions">' +
        (d.readable ? button('btn-grey', 'readDraft', 'Read') : '') +
        button('btn-go', 'acceptDraft', 'Accept') +
        button('btn-grey', 'discardDraft', 'Discard') +
      '</div></div>';
  }
  return out;
}

function loadInbox(slug) {
  return projFetch(projUrl(slug) + '/inbox').then(function(data) {
    if (projectsState.slug !== slug) return;
    document.getElementById('inboxList').innerHTML = inboxListHtml(data);
    document.getElementById('projectInboxTab').textContent = inboxTabLabel((data.drafts || []).length);
  }).catch(function(err) {
    console.warn('[projects] inbox: ' + err.message);
    document.getElementById('inboxList').innerHTML = '<span class="proj-err">Could not list the inbox: ' + escHtml(err.message) + '</span>';
  });
}

/** Show a text draft under the list. Its words are set as text, never as markup: a run wrote them. */
function readDraft(name) {
  var slug = projectsState.slug;
  var reader = document.getElementById('inboxReader');
  projStatus('inboxStatus', 'busy', 'opening ' + name + '…');
  projFetch(projUrl(slug) + '/inbox/' + encodeURIComponent(name)).then(function(r) {
    while (reader.firstChild) reader.removeChild(reader.firstChild);
    var head = document.createElement('div');
    head.className = 'proj-muted';
    head.textContent = name + (r.truncated ? ' (the first part; the whole draft is in the project folder)' : '');
    var pre = document.createElement('pre');
    pre.textContent = r.text || '';
    reader.appendChild(head);
    reader.appendChild(pre);
    projStatus('inboxStatus', '', '');
  }).catch(function(err) {
    console.warn('[projects] read draft: ' + err.message);
    projStatus('inboxStatus', 'err', 'Could not open ' + name + ': ' + err.message);
  });
}

function acceptDraft(name) {
  var slug = projectsState.slug;
  projStatus('inboxStatus', 'busy', 'accepting ' + name + '…');
  projFetch(projUrl(slug) + '/inbox/' + encodeURIComponent(name) + '/accept', { method: 'POST' }).then(function(r) {
    var rec = r.event || {};
    projStatus('inboxStatus', rec.indexed ? 'ok' : 'warn', 'Accepted: now artifacts/' + r.artifact + ' — ' + indexedLabel(rec));
    document.getElementById('inboxReader').innerHTML = '';
    loadInbox(slug);
    loadArtifacts(slug);
    loadProjectMeta(slug);
  }).catch(function(err) {
    console.warn('[projects] accept draft: ' + err.message);
    projStatus('inboxStatus', 'err', 'Not accepted: ' + err.message);
  });
}

function discardDraft(name) {
  var slug = projectsState.slug;
  if (!window.confirm('Discard ' + name + '? The draft is deleted.')) return;
  projFetch(projUrl(slug) + '/inbox/' + encodeURIComponent(name), { method: 'DELETE' }).then(function() {
    projStatus('inboxStatus', 'ok', 'Discarded ' + name);
    document.getElementById('inboxReader').innerHTML = '';
    loadInbox(slug);
  }).catch(function(err) {
    console.warn('[projects] discard draft: ' + err.message);
    projStatus('inboxStatus', 'err', 'Not discarded: ' + err.message);
  });
}

function loadArtifacts(slug) {
  return projFetch(projUrl(slug) + '/artifacts').then(function(data) {
    if (projectsState.slug !== slug) return;
    projectsState.artifacts = data.files || {};
    renderArtifactsList();
  }).catch(function(err) {
    console.warn('[projects] artifacts: ' + err.message);
    document.getElementById('artifactsList').innerHTML = '<span class="proj-err">Could not list artifacts: ' + escHtml(err.message) + '</span>';
  });
}

function renderArtifactsList() {
  var el = document.getElementById('artifactsList');
  var names = Object.keys(projectsState.artifacts).sort();
  if (!names.length) { el.innerHTML = '<span class="proj-muted">No artifacts yet &mdash; use "Save as artifact" under a reply in a project chat.</span>'; return; }
  el.innerHTML = names.map(function(n) {
    var r = projectsState.artifacts[n];
    var day = escHtml(String(r.addedAt || '').slice(0, 10));
    return '<div class="row proj-row" data-aname="' + escHtml(n) + '"><span class="grow"><span class="proj-name file">' + escHtml(n) + '</span>' +
      '<span class="proj-sub">' + (day ? day + ' &middot; ' : '') + indexedHtml(r) + '</span></span>' +
      '<button class="btn" title="Copy into knowledge" data-name="' + escHtml(n) + '" onclick="promoteArtifact(this.getAttribute(\'data-name\'))">Promote</button></div>';
  }).join('');
}

function promoteArtifact(name) {
  var slug = projectsState.slug;
  projStatus('artifactsStatus', 'busy', 'promoting ' + name + '…');
  projFetch(projUrl(slug) + '/artifacts/' + encodeURIComponent(name) + '/promote', { method: 'POST' }).then(function(r) {
    var rec = r.event || {};
    projStatus('artifactsStatus', rec.indexed ? 'ok' : 'warn', 'Promoted ' + r.promoted + ' to knowledge — ' + indexedLabel(rec));
    loadKnowledge(slug);
  }).catch(function(err) {
    console.warn('[projects] promote: ' + err.message);
    projStatus('artifactsStatus', 'err', 'Not promoted: ' + err.message);
  });
}

// ── History ───────────────────────────────────────────────

// The button is on the Knowledge, Artifacts and History tabs: a file's "kept but not indexed" line shows in
// the first two, and until 2026-11-25 the only button was on History, where the owner did not find it. The
// answer is written where the button was pressed (`statusId`; History's when none is named).
function rescanProjectFiles(statusId) {
  var slug = projectsState.slug;
  var where = statusId || 'historyStatus';
  projStatus(where, 'busy', 'rescanning…');
  projFetch(projUrl(slug) + '/rescan', { method: 'POST' }).then(function(counts) {
    var parts = Object.keys(counts || {}).map(function(k) { return k + ' ' + (typeof counts[k] === 'object' ? JSON.stringify(counts[k]) : counts[k]); });
    projStatus(where, 'ok', 'Rescanned: ' + (parts.join(', ') || 'nothing to do'));
    loadProjectMeta(slug);
    loadKnowledge(slug);
    loadArtifacts(slug);
  }).catch(function(err) {
    console.warn('[projects] rescan: ' + err.message);
    projStatus(where, 'err', 'Rescan failed: ' + err.message);
  });
}

