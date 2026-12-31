// ── Attach from the chat (wakefulness slice 5) ───────────────────────────────
// The same upload route the Projects tab uses; shown only while a project is
// bound (showChatAttach moves with the project strip). The accept list is the
// extractors' set plus images. Pinned by engine/__tests__/dashboard/chatAttach.test.ts.
function chatAttachAccept() {
  return '.md,.markdown,.txt,.pdf,.epub,.docx,.xlsx,image/*';
}
function showChatAttach(bound) {
  var btn = document.getElementById('chatAttachBtn');
  if (btn) btn.hidden = !bound;
}
function chatAttachStatus(kind, text) {
  appendChatMsg('system', (kind === 'err' ? 'attach failed: ' : kind === 'warn' ? 'attached (not indexed): ' : kind === 'busy' ? '' : 'attached: ') + text);
}

function uploadKnowledgeFiles(files, onStatus, slugOverride) {
  // The Projects tab uploads to the project it shows (projectsState.slug); the
  // chat's Attach passes the project the CHAT is bound to (projectsState.active.slug)
  // — a phone that never opened the Projects tab has no tab project at all
  // (review of slice 5, critical #1).
  var slug = slugOverride || projectsState.slug;
  var status = onStatus || function(kind, text) { projStatus('knowledgeStatus', kind, text); };
  if (!files || !files.length) return;
  if (!slug) { status('err', 'no project bound — open a project chat first'); return; }
  var list = Array.prototype.slice.call(files);
  var results = [];
  var next = function() {
    if (!list.length) {
      var ku = document.getElementById('knowledgeUpload'); if (ku) ku.value = '';
      var ca = document.getElementById('chatAttach'); if (ca) ca.value = '';
      var bad = results.filter(function(r) { return r.kind !== 'ok'; });
      status(bad.some(function(r) { return r.kind === 'err'; }) ? 'err' : bad.length ? 'warn' : 'ok',
        results.map(function(r) { return r.text; }).join(' · '));
      loadKnowledge(slug);
      return;
    }
    var f = list.shift();
    status('busy', 'uploading ' + f.name + '…');
    // A phone photo can be 50 MP: shrink it here, where the bytes already are, before it crosses the tailnet (image box §3).
    var prepared = (f.type && String(f.type).indexOf('image/') === 0 && typeof downscaleImage === 'function') ? downscaleImage(f) : Promise.resolve(f);
    prepared.then(function(g) {
      var form = new FormData();
      form.append('file', g, g.name);
      return projFetch(projUrl(slug) + '/knowledge', { method: 'POST', body: form });
    }).then(function(r) {
      var rec = r.event || r;
      var pending = rec.reason === 'looking at the picture…';
      results.push({ kind: rec.indexed || pending ? 'ok' : 'warn', text: 'Added ' + r.name + ' — ' + indexedLabel(rec) });
    }).catch(function(err) {
      console.warn('[projects] upload ' + f.name + ': ' + err.message);
      results.push({ kind: 'err', text: f.name + ' not added: ' + err.message });
    }).then(next);
  };
  next();
}

/** Over 16 MP or 20 MB a photo is shrunk before upload (image box design §3). A 12 MP phone photo arrives whole: the box keeps ~4 MP of one look (F190 fixed the window), and the zoom (F192) cuts a large picture into full-detail tiles, so the pixels must reach the engine. */
function needsDownscale(width, height, bytes) {
  return width * height > 16000000 || bytes > 20 * 1024 * 1024;
}

/** The photo as a JPEG under the cap, or the file itself when it is small enough or cannot be decoded. Never rejects. */
function downscaleImage(file) {
  return new Promise(function(resolve) {
    var url = null;
    try {
      url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function() {
        URL.revokeObjectURL(url);
        if (!needsDownscale(img.width, img.height, file.size)) { resolve(file); return; }
        var scale = Math.min(1, Math.sqrt(16000000 / (img.width * img.height)));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        c.toBlob(function(b) {
          resolve(b ? new File([b], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' }) : file);
        }, 'image/jpeg', 0.9);
      };
      img.onerror = function() { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    } catch (e) {
      console.warn('[projects] downscale skipped for ' + file.name + ': ' + e.message);
      if (url) { try { URL.revokeObjectURL(url); } catch (e2) { console.warn('[projects] revoke failed: ' + e2.message); } }
      resolve(file);
    }
  });
}

function removeKnowledge(name) {
  var slug = projectsState.slug;
  if (!window.confirm('Remove ' + name + ' from this project\'s knowledge?')) return;
  projFetch(projUrl(slug) + '/knowledge/' + encodeURIComponent(name), { method: 'DELETE' }).then(function(r) {
    projStatus('knowledgeStatus', 'ok', 'Removed ' + r.removed);
    loadKnowledge(slug);
  }).catch(function(err) {
    console.warn('[projects] remove: ' + err.message);
    projStatus('knowledgeStatus', 'err', 'Not removed: ' + err.message);
  });
}

