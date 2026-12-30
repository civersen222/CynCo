// ── Knowledge ─────────────────────────────────────────────

function loadKnowledge(slug) {
  return projFetch(projUrl(slug) + '/knowledge').then(function(data) {
    if (projectsState.slug !== slug) return;
    projectsState.knowledge = data.files || {};
    renderKnowledgeList();
  }).catch(function(err) {
    console.warn('[projects] knowledge: ' + err.message);
    document.getElementById('knowledgeList').innerHTML = '<span class="proj-err">Could not list knowledge: ' + escHtml(err.message) + '</span>';
  });
}

function renderKnowledgeList() {
  var el = document.getElementById('knowledgeList');
  var names = Object.keys(projectsState.knowledge).sort();
  if (!names.length) { el.innerHTML = '<span class="proj-muted">No knowledge yet &mdash; paste text or upload a file.</span>'; return; }
  el.innerHTML = names.map(function(n) {
    var r = projectsState.knowledge[n];
    return '<div class="row proj-row" data-kname="' + escHtml(n) + '"><span class="grow"><span class="proj-name file">' + escHtml(n) + '</span>' +
      '<span class="proj-sub">' + (r.origin ? escHtml(r.origin) + ' &middot; ' : '') + indexedHtml(r) + '</span></span>' +
      '<button class="btn" data-name="' + escHtml(n) + '" onclick="removeKnowledge(this.getAttribute(\'data-name\'))">Remove</button></div>';
  }).join('');
}

function reportAdded(statusId, r) {
  var rec = r.event || r;
  projStatus(statusId, rec.indexed ? 'ok' : 'warn', 'Added ' + r.name + ' — ' + indexedLabel(rec));
}

function addKnowledgePaste() {
  var slug = projectsState.slug;
  var text = document.getElementById('knowledgePaste').value;
  if (!text.trim()) { projStatus('knowledgeStatus', 'err', 'Paste some text first.'); return; }
  var name = document.getElementById('knowledgePasteName').value.trim();
  if (!name) name = 'pasted-' + new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '') + '.md';
  projStatus('knowledgeStatus', 'busy', 'adding ' + name + '…');
  projJson('POST', projUrl(slug) + '/knowledge', { name: name, text: text }).then(function(r) {
    reportAdded('knowledgeStatus', r);
    document.getElementById('knowledgePaste').value = '';
    document.getElementById('knowledgePasteName').value = '';
    loadKnowledge(slug);
  }).catch(function(err) {
    console.warn('[projects] paste: ' + err.message);
    projStatus('knowledgeStatus', 'err', 'Not added: ' + err.message);
  });
}

