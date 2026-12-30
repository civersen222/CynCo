// ── Hash router ───────────────────────────────────────────

/** null when the hash is not a projects hash; else { slug?, chat? } (chat '' = a new chat). */
function parseProjectsHash() {
  var h = location.hash || '';
  if (h !== '#projects' && h.indexOf('#projects/') !== 0) return null;
  var parts = h.slice('#projects'.length).split('/').filter(function(p) { return p !== ''; });
  var out = {};
  try {
    if (parts[0]) out.slug = decodeURIComponent(parts[0]);
    if (parts[1] === 'chat') out.chat = parts[2] ? decodeURIComponent(parts[2]) : '';
  } catch (e) {
    console.warn('[projects] bad hash ' + h + ': ' + e.message);
    return {};
  }
  return out;
}

function projectsRoute() {
  var ph = parseProjectsHash();
  if (!ph) return;
  // A page that has just loaded opens no chat before it knows what the engine holds (openingHears).
  if (openingWaits() && ph.slug && ph.chat !== undefined) return;
  if (ph.slug && ph.chat !== undefined) {
    var a = projectsState.active;
    if (a && a.slug === ph.slug && (a.chat || '') === ph.chat) { switchTab('chat'); return; }
    // A link, or Back to an older chat: it ends a turn that is running, so it asks, and a no puts the address back.
    if (!confirmLeaveTurn(ph.chat ? 'Opening another chat' : 'Starting a new chat')) { addressBack(); return; }
    openProjectChat(ph.slug, ph.chat || null, true);
    return;
  }
  if (!document.getElementById('tab-projects').classList.contains('active')) {
    projectsState.routing = true;
    try { switchTab('projects'); } finally { projectsState.routing = false; }
  }
  if (ph.slug) showProject(ph.slug);
  else showProjectsHome();
}

/** Set the hash, or re-route when it is already that hash (no hashchange would fire). */
function goProjectsHash(target) {
  if (location.hash === target) projectsRoute();
  else if (typeof goAddress === 'function') goAddress(target);
  else location.hash = target;
}

function openProject(slug) {
  goProjectsHash('#projects/' + encodeURIComponent(slug));
}

// ── Home: list, global search, new project ───────────────

function showProjectsHome() {
  projectsState.slug = null;
  document.getElementById('projectsHome').style.display = '';
  document.getElementById('projectView').style.display = 'none';
  loadProjectsList();
}

function loadProjectsList() {
  var el = document.getElementById('projectsList');
  return projFetch('/api/projects').then(function(data) {
    var list = data.projects || [];
    list.forEach(function(p) { projectsState.names[p.slug] = p.name; if (p.path) projectsState.paths[p.slug] = p.path; });
    if (projectsState.active) showProjectCwd(projectsState.active.slug);
    if (!list.length) { el.innerHTML = '<span class="proj-muted">No projects yet &mdash; create one with the form.</span>'; toggleProjectForm(document.getElementById('projectNewOpen'), true); return; }
    el.innerHTML = list.map(function(p) {
      var chips = projectTagsHtml(p.tags) + draftBadgeHtml(p.drafts);
      return '<a class="row proj-row proj-open" href="#projects/' + encodeURIComponent(p.slug) + '"><span class="grow">' +
        '<span class="proj-name">' + escHtml(p.name) + '</span>' +
        (p.description ? '<span class="proj-sub">' + escHtml(p.description) + '</span>' : '') +
        (chips ? '<span class="proj-tags">' + chips + '</span>' : '') +
        '</span><span class="proj-when">' + escHtml(p.lastOpenedAt ? 'opened ' + p.lastOpenedAt.slice(0, 10) : 'created ' + String(p.createdAt || '').slice(0, 10)) + '</span>' +
        '<svg class="proj-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></a>';
    }).join('') + (data.rebuilt ? '<div class="proj-muted">(project list rebuilt from the folders on disk)</div>' : '');
  }).catch(function(err) {
    console.warn('[projects] list: ' + err.message);
    el.innerHTML = '<span class="proj-err">Could not list projects: ' + escHtml(err.message) + '</span>';
  });
}

function projectTagsHtml(tags) {
  return (tags || []).map(function(t) { return '<span class="chip">' + escHtml(t) + '</span>'; }).join(' ');
}

/** New project, Add knowledge: the button opens its form (`aria-controls`) and closes it again; `open` says which, without taking the keyboard there. */
function toggleProjectForm(btn, open) {
  var form = document.getElementById(btn.getAttribute('aria-controls'));
  form.hidden = open === undefined ? !form.hidden : !open;
  btn.setAttribute('aria-expanded', form.hidden ? 'false' : 'true');
  if (open === undefined && !form.hidden) form.querySelector('.field').focus();
}

function renderSearchHits(el, data, showProject) {
  var hits = data.hits || [];
  var html = '<div class="proj-muted">' + hits.length + ' result' + (hits.length === 1 ? '' : 's') + ' (' + escHtml(data.mode || '') + ' search)</div>';
  html += hits.map(function(h) {
    return '<div class="proj-hit">' +
      (showProject ? '<a class="proj-link" href="#projects/' + encodeURIComponent(h.slug) + '">' + escHtml(h.projectName || h.slug) + '</a> &middot; ' : '') +
      escHtml(h.filePath) + (h.heading ? ' &rsaquo; ' + escHtml(h.heading) : '') + ' <span class="proj-muted">(' + escHtml(h.kind) + ', ' + h.ordinal + ')</span>' +
      '<div class="passage">' + escHtml(String(h.passage || '').slice(0, 300)) + '</div></div>';
  }).join('');
  (data.skipped || []).forEach(function(s) {
    html += '<div class="proj-warn">skipped ' + escHtml(s.slug) + ': ' + escHtml(s.reason) + '</div>';
  });
  el.innerHTML = html;
}

function projectsGlobalSearch() {
  var q = document.getElementById('projectsSearch').value.trim();
  var el = document.getElementById('projectsSearchResults');
  if (!q) { el.innerHTML = '<span class="proj-warn">Type something to search for.</span>'; return; }
  el.innerHTML = '<span class="proj-muted">searching…</span>';
  projFetch('/api/project-search?q=' + encodeURIComponent(q)).then(function(data) {
    renderSearchHits(el, data, true);
  }).catch(function(err) {
    console.warn('[projects] global search: ' + err.message);
    el.innerHTML = '<span class="proj-err">Search failed: ' + escHtml(err.message) + '</span>';
  });
}

function createProjectFromForm() {
  var name = document.getElementById('projectNewName').value.trim();
  if (!name) { projStatus('projectNewStatus', 'err', 'A project needs a name.'); return; }
  projStatus('projectNewStatus', 'busy', 'creating…');
  projJson('POST', '/api/projects', {
    name: name,
    description: document.getElementById('projectNewDesc').value.trim(),
    instructions: document.getElementById('projectNewInstr').value,
  }).then(function(meta) {
    projStatus('projectNewStatus', 'ok', 'Created ' + meta.name + ' (' + meta.slug + ')');
    document.getElementById('projectNewName').value = '';
    document.getElementById('projectNewDesc').value = '';
    document.getElementById('projectNewInstr').value = '';
    toggleProjectForm(document.getElementById('projectNewOpen'), false);
    projectsState.names[meta.slug] = meta.name;
    openProject(meta.slug);
  }).catch(function(err) {
    console.warn('[projects] create: ' + err.message);
    projStatus('projectNewStatus', 'err', 'Could not create the project: ' + err.message);
  });
}

// ── One project ───────────────────────────────────────────

function showProject(slug) {
  projectsState.slug = slug;
  document.getElementById('projectsHome').style.display = 'none';
  document.getElementById('projectView').style.display = '';
  ['projectInstructionsStatus', 'knowledgeStatus', 'artifactsStatus', 'historyStatus', 'inboxStatus'].forEach(function(id) { projStatus(id, '', ''); });
  document.getElementById('projectSearchResults').innerHTML = '';
  document.getElementById('projectName').textContent = projectsState.names[slug] || slug;
  document.getElementById('projectDesc').textContent = 'loading…';
  loadProjectMeta(slug);
  loadProjectChats(slug);
  loadKnowledge(slug);
  loadArtifacts(slug);
  loadInbox(slug);
}

function loadProjectMeta(slug) {
  return projFetch(projUrl(slug)).then(function(meta) {
    if (projectsState.slug !== slug) return;
    projectsState.meta = meta;
    projectsState.names[slug] = meta.name;
    document.getElementById('projectName').textContent = meta.name;
    document.getElementById('projectDesc').textContent = meta.description || '';
    document.getElementById('projectTags').innerHTML = projectTagsHtml(meta.tags);
    document.getElementById('projectInstructions').value = meta.instructions || '';
    document.getElementById('planView').textContent = meta.plan || 'No plan.md yet — ask CynCo in a chat to plan the project.';
    var journal = meta.journal || [];
    document.getElementById('historyList').innerHTML = journal.length ? journal.map(function(j) {
      return '<div class="row proj-row"><span class="grow"><b class="proj-name">' + escHtml(j.event) + '</b><span class="proj-sub">' + escHtml(j.detail) + '</span></span><span class="proj-when">' + escHtml(j.at) + '</span></div>';
    }).join('') : '<span class="proj-muted">No history yet.</span>';
  }).catch(function(err) {
    console.warn('[projects] open ' + slug + ': ' + err.message);
    document.getElementById('projectDesc').textContent = '';
    projStatus('projectsStatus', 'err', 'Could not open project ' + slug + ': ' + err.message);
  });
}

function switchProjectTab(name) {
  var btns = document.querySelectorAll('#projectTabs [data-ptab]');
  for (var i = 0; i < btns.length; i++) {
    var on = btns[i].getAttribute('data-ptab') === name;
    btns[i].classList.toggle('active', on);
    btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  var panels = document.querySelectorAll('#projectView [data-ppanel]');
  for (var j = 0; j < panels.length; j++) panels[j].classList.toggle('active', panels[j].getAttribute('data-ppanel') === name);
}

function saveProjectInstructions() {
  var slug = projectsState.slug;
  if (!slug) return;
  projStatus('projectInstructionsStatus', 'busy', 'saving…');
  projJson('PATCH', projUrl(slug), { instructions: document.getElementById('projectInstructions').value }).then(function() {
    projStatus('projectInstructionsStatus', 'ok', 'Saved — the next turn in this project uses them.');
  }).catch(function(err) {
    console.warn('[projects] save instructions: ' + err.message);
    projStatus('projectInstructionsStatus', 'err', 'Not saved: ' + err.message);
  });
}

function projectLocalSearch() {
  var slug = projectsState.slug;
  var q = document.getElementById('projectSearch').value.trim();
  var el = document.getElementById('projectSearchResults');
  if (!slug) return;
  if (!q) { el.innerHTML = '<span class="proj-warn">Type something to search for.</span>'; return; }
  el.innerHTML = '<span class="proj-muted">searching…</span>';
  projFetch(projUrl(slug) + '/search?q=' + encodeURIComponent(q)).then(function(data) {
    renderSearchHits(el, data, false);
  }).catch(function(err) {
    console.warn('[projects] project search: ' + err.message);
    el.innerHTML = '<span class="proj-err">Search failed: ' + escHtml(err.message) + '</span>';
  });
}

