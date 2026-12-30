// ── Session Transcript ────────────────────────────────────
/**
 * The journal's records as rows a person reads: who said it and the first 300 characters. The journal wraps each
 * message (`{ type, data }`, engine/session/jsonlStore.ts); a record with a `role` of its own is read as it is.
 * Pure; lifted by engine/__tests__/dashboard/transcriptViewer.test.ts (F339).
 */
function transcriptRows(entries) {
  var rows = [];
  function cut(text) { return text.length > 300 ? text.slice(0, 300) + '\u2026' : text; }
  function wordsOf(content) {
    if (typeof content === 'string') return content;
    return (Array.isArray(content) ? content : []).map(function(b) {
      if (!b) return '';
      if (b.type === 'tool_use') return '[calls ' + (b.name || 'a tool') + ']';
      if (b.type === 'tool_result') return wordsOf(b.content);
      return typeof b.text === 'string' ? b.text : '';
    }).filter(Boolean).join(' ');
  }
  (Array.isArray(entries) ? entries : []).forEach(function(e) {
    if (!e || typeof e !== 'object') return;
    if (e.type === 'compaction' && e.data) {
      rows.push({ who: 'summary', text: cut('Everything before this was summarized: ' + (e.data.summary || '')) });
      return;
    }
    var m = e.type === 'message' ? e.data : e;
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return;
    var words = wordsOf(m.content);
    if (!words) return;
    var answers = m.role === 'user' && Array.isArray(m.content) && m.content.length > 0 && m.content[0] && m.content[0].type === 'tool_result';
    rows.push({ who: answers ? 'tool' : m.role, text: cut(words) });
  });
  return rows;
}

function loadSessionTranscript() {
  var sid = document.getElementById('sessionSelect').value;
  if (!sid) return;
  fetch('/api/sessions/' + sid + '/transcript').then(function(r) { return r.json(); }).then(function(entries) {
    var el = document.getElementById('transcriptViewer');
    if (!entries.length) { el.innerHTML = '<div style="color:#808080">No transcript data</div>'; return; }
    var colors = { user: '#4ec9b0', assistant: '#d4d4d4', tool: '#808080', summary: '#dcdcaa' };
    var html = transcriptRows(entries).map(function(r) {
      return '<div style="color:' + colors[r.who] + ';margin-bottom:4px"><b>' + r.who + ':</b> ' + escHtml(r.text) + '</div>';
    }).join('');
    el.innerHTML = html || '<div style="color:#808080">No messages found</div>';
  }).catch(function(err) { console.warn('[brain] load session transcript:', err); });
}

/* ══════════════════════════════════════════════════════════════
   Projects view (projects mode)
   A project is a folder with instructions, knowledge, chats and artifacts.
   Routes: #projects → list, #projects/<slug> → project,
           #projects/<slug>/chat/<file> → that chat on the Chat tab.
   Every action writes its outcome (or the server's { error }) next to it.
   ══════════════════════════════════════════════════════════════ */

var projectsState = {
  routing: false,        // projectsRoute → switchTab('projects') must not re-route
  slug: null,            // the project shown on the Projects tab
  meta: null,            // GET /api/projects/<slug>
  names: {},             // slug → name, for the chat strip
  paths: {},             // slug → project folder, shown read-only in the CWD box while bound
  codingCwd: null,       // the CWD box's coding value, kept while a project holds the box
  knowledge: {},         // name → FileRecord
  artifacts: {},         // name → FileRecord
  active: null,          // { slug, chat, title } — the chat the engine is bound to
  renderedChat: null,    // '<slug>/<file>' whose transcript the Chat pane shows (openProjectChat or onProjectOpened drew it)
  openedSeq: 0,          // bumps per project.opened; a transcript fetch for an older frame draws nothing
  replyCount: 0,         // assistant replies given a "Save as artifact" link
  chatToasted: {},       // chat filePath + reason → true (one toast per cause, not per turn)
  connectSeq: 0,         // bumps per socket open; a /api/session answer from an earlier connect reconciles nothing
  reconciled: true,      // this connect knows which chat the engine holds (its frame or /api/session said); false gates every project send
  rebind: null,          // { seq, slug, chat, title } — the project.open this connect sent to a restarted engine, until it is answered
};

/** fetch + JSON + the server's { error } turned into a thrown Error with that text. */
function projFetch(path, opts) {
  return fetch(path, opts || {}).then(function(res) {
    return res.text().then(function(t) {
      var data = null;
      if (t) {
        try { data = JSON.parse(t); } catch (e) {
          console.warn('[projects] non-JSON reply from ' + path + ': ' + e.message);
          data = { error: t.slice(0, 200) };
        }
      }
      if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
      return data || {};
    });
  });
}

function projJson(method, path, body) {
  return projFetch(path, { method: method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
}

function projUrl(slug) { return '/api/projects/' + encodeURIComponent(slug); }

/** kind: 'ok' | 'warn' | 'err' | 'busy' */
function projStatus(id, kind, text) {
  var el = document.getElementById(id);
  if (!el) return;
  var cls = kind === 'ok' ? 'proj-ok' : kind === 'warn' ? 'proj-warn' : kind === 'err' ? 'proj-err' : 'proj-muted';
  // Built from nodes, not innerHTML: the text may be a file name or a server
  // error (CodeQL js/xss-through-dom on PR #191; escHtml was already applied).
  while (el.firstChild) el.removeChild(el.firstChild);
  if (text) { var span = document.createElement('span'); span.className = cls; span.textContent = text; el.appendChild(span); }
}

function projToast(text) {
  var t = document.createElement('div');
  t.className = 'proj-toast';
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(function() { if (t.parentNode) t.parentNode.removeChild(t); }, 6000);
}

/** "indexed (3 chunks)" or "kept but not indexed: <reason>" */
function indexedLabel(rec) {
  if (!rec) return '';
  if (rec.indexed) return 'indexed' + (typeof rec.chunks === 'number' ? ' (' + rec.chunks + ' chunks)' : '');
  // An image upload answers before the image box has looked (PENDING_REASON in engine/vision/lookRunner.ts).
  if (rec.reason === 'looking at the picture…') return 'kept, looking…';
  return 'kept but not indexed: ' + (rec.reason || 'no reason given');
}

function indexedHtml(rec) {
  return '<span class="' + (rec && rec.indexed ? 'proj-ok' : 'proj-warn') + '">' + escHtml(indexedLabel(rec)) + '</span>';
}

