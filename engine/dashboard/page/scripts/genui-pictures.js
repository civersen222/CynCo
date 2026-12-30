// ── Generated pictures (engine/imagegen, F174) ──
// An Image with a "prompt" is painted by the engine on the operator's
// ComfyUI. Its final frame carries the engine's own annotation (`el.image`:
// off with a reason, or queued/running/done/failed with a key, slug and
// size), and `ui.image` events keyed on the image key — never on a surface —
// say when that changes. `genuiImages` outlives every re-render of every
// surface, so each picture is fetched once. A picture is its project's slug
// AND its key: the key hashes how it was made, not where, so two projects
// asking for the same prompt run two jobs under one key, and an event from
// the other project must never fill (or fail) this one's card. The URL is
// built here from a checked key and slug, never taken from the spec, and
// fetched through the injected fetch wrapper (it adds the token) into a blob
// URL: a bare <img src="/api/…"> carries no token and would be refused.
//
// An Image whose src was a path in the project (a template the model wrote)
// arrives with `{ status: 'file', slug, path }` instead and is treated as a
// done picture under "<slug>/file:<path>": fetched from the file route with
// the token into a blob URL — only ever into an <img>, where an SVG runs no
// script and loads nothing — and fetched again on every new frame that shows
// it, since the file can change. The path is checked here against the
// engine's own rule (engine/genui/spec.ts PROJECT_IMAGE_PATH_RE, copied
// verbatim) before a URL is built from it, segment by segment encoded.
var GENUI_IMAGE_KEY_RE = /^[0-9a-f]{32}$/;
var GENUI_IMAGE_SLUG_RE = /^[a-z0-9-]{1,64}$/;
var GENUI_IMAGE_PATH_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.()-]*(?: [A-Za-z0-9_.()-]+)*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.()-]*(?: [A-Za-z0-9_.()-]+)*)*\.(?:png|jpe?g|gif|webp|svg)$/i;
var GENUI_IMAGE_PATH_MAX = 200;
// queued < running < failed < done: a picture that exists outranks a failure,
// so a `done` after the page's own failed load (an event, a recheck, a
// re-render) fetches it again.
var GENUI_IMAGE_RANK = { queued: 1, running: 2, failed: 3, done: 4 };
var genuiImages = {};   // "<slug>/<key>" → { status, reason, slug, key, url (blob), loading }; a file: key "file:<path>", path, stale
var genuiLightboxShows = '';   // the "<slug>/<key>" the open lightbox shows ('' when closed)

/** The map's name for a picture: both parts pattern-checked, and a slug holds no "/". */
function genuiImageId(slug, key) { return slug + '/' + key; }

/** The engine's annotation on an Image, checked: a replayed transcript spec is otherwise unvalidated here. */
function genuiImageAnnotation(el) {
  var im = el && el.image;
  if (!im || typeof im !== 'object') return null;
  if (im.status === 'off') return { status: 'off', reason: genuiStr(im.reason) || 'picture not generated' };
  if (im.status === 'file') {
    if (typeof im.slug !== 'string' || !GENUI_IMAGE_SLUG_RE.test(im.slug) || typeof im.path !== 'string' || im.path.length > GENUI_IMAGE_PATH_MAX ||
        im.path.indexOf('..') >= 0 || !GENUI_IMAGE_PATH_RE.test(im.path)) return { status: 'off', reason: 'bad file reference' };
    return { status: 'file', key: 'file:' + im.path, slug: im.slug, path: im.path, reason: '', w: 0, h: 0 };
  }
  if (typeof im.status !== 'string' || !Object.prototype.hasOwnProperty.call(GENUI_IMAGE_RANK, im.status) ||
      typeof im.key !== 'string' || !GENUI_IMAGE_KEY_RE.test(im.key) ||
      typeof im.slug !== 'string' || !GENUI_IMAGE_SLUG_RE.test(im.slug)) return { status: 'off', reason: 'bad picture reference' };
  var w = typeof im.w === 'number' && isFinite(im.w) && im.w > 0 ? im.w : 0;
  var h = typeof im.h === 'number' && isFinite(im.h) && im.h > 0 ? im.h : 0;
  return { status: im.status, key: im.key, slug: im.slug, reason: genuiStr(im.reason), w: w && h ? w : 1, h: w && h ? h : 1 };
}

/**
 * Fold a picture state (an annotation, an event, a recheck) into genuiImages.
 * done never goes back (only the page's own failed load turns it failed); a
 * queued/running state over a failed one is a fresh attempt and replaces it;
 * otherwise the more advanced status wins, and done outranks failed.
 */
function genuiMergeImage(key, slug, status, reason) {
  var id = genuiImageId(slug, key);
  var m = genuiImages[id];
  if (!m) {
    m = genuiImages[id] = { status: status, reason: reason || '', slug: slug, key: key, url: '', loading: false };
    return m;
  }
  if (m.status === 'done') return m;
  var retry = m.status === 'failed' && (status === 'queued' || status === 'running');
  if (retry || GENUI_IMAGE_RANK[status] > GENUI_IMAGE_RANK[m.status]) {
    m.status = status;
    m.reason = reason || '';
  }
  return m;
}

/** The file route for a checked slug and path, each segment encoded (a space, a parenthesis). */
function genuiFileUrl(slug, path) {
  return '/api/projects/' + slug + '/files/' + path.split('/').map(encodeURIComponent).join('/');
}

/** The last segment of a checked path: the Download name and the "Loading …" line. */
function genuiBaseName(path) {
  return path.split('/').pop() || path;
}

/**
 * Fold a file Image into genuiImages as a done picture under
 * "<slug>/file:<path>". The file can change between frames (the model
 * rewrites a template and shows it again), so a frame that finds it shown —
 * or still being read — marks it stale: it is fetched again (once the read
 * in flight has answered), and the old picture stays up until the new one
 * is in. A failed load is tried again.
 */
function genuiMergeFile(slug, path) {
  var key = 'file:' + path, id = genuiImageId(slug, key);
  var m = genuiImages[id];
  if (!m) return genuiImages[id] = { status: 'done', reason: '', slug: slug, key: key, path: path, url: '', loading: false, stale: false };
  if (m.status === 'failed') { m.status = 'done'; m.reason = ''; }
  else if (m.url || m.loading) m.stale = true;
  return m;
}

/** The Image renderer's generated branch — and its file branch: a box the shape of the picture, filled by genuiFillImage. */
function genuiGeneratedImage(el, ctx) {
  var p = el.props || {};
  var alt = genuiStr(p.alt);
  var fig = genuiEl('figure', 'genui-image genui-image-gen');
  var box = genuiEl('div', 'genui-image-box');
  var altLine = genuiEl('div', 'genui-image-alt', alt);
  fig.appendChild(box);
  fig.appendChild(altLine);
  if (p.caption) fig.appendChild(genuiEl('figcaption', 'genui-image-caption', p.caption));
  // pending: drawn from a partial frame, so it promises a picture the final frame decides.
  var g = { box: box, altLine: altLine, alt: alt, prompt: genuiStr(p.prompt), key: '', slug: '', path: '', note: '', named: false, pending: false };
  fig.__genuiImage = g;
  var partial = !!(ctx && ctx.partial);
  var a = partial ? null : genuiImageAnnotation(el);
  var ratio = '1 / 1';
  // No picture is ever started, fetched or promised from a partial frame.
  if (partial) {
    g.note = 'Picture comes when the card is finished';
    g.pending = true;
  } else if (!a || a.status === 'off') {
    g.note = (alt ? alt + ' — ' : '') + (a ? a.reason : 'picture not generated');
    g.named = !!alt;
  } else if (a.status === 'file') {
    // A file in the project: its own shape, fetched (again) from the file route.
    g.key = a.key;
    g.slug = a.slug;
    g.path = a.path;
    ratio = 'auto';
    fig.setAttribute('data-image-key', a.key);
    fig.setAttribute('data-image-slug', a.slug);
    genuiMergeFile(a.slug, a.path);
  } else {
    g.key = a.key;
    g.slug = a.slug;
    ratio = a.w + ' / ' + a.h;
    fig.setAttribute('data-image-key', a.key);
    fig.setAttribute('data-image-slug', a.slug);
    genuiMergeImage(a.key, a.slug, a.status, a.reason);
  }
  box.style.aspectRatio = ratio;
  genuiFillImage(fig);
  return fig;
}

/** Redraw one generated figure's box from genuiImages, or from its fixed note when it has no key. */
function genuiFillImage(fig) {
  var g = fig && fig.__genuiImage;
  if (!g) return;
  var box = g.box;
  var m = g.key ? genuiImages[genuiImageId(g.slug, g.key)] : null;
  var status = m ? m.status : '';
  genuiClear(box);
  genuiToggleClass(box, 'genui-image-pulse', status === 'queued' || status === 'running');
  genuiToggleClass(box, 'genui-image-failed', status === 'failed');
  genuiToggleClass(box, 'genui-image-has', status === 'done' && !!m.url);
  // A box that names the alt itself (why there is no picture) needs no second line saying it.
  genuiToggleClass(g.altLine, 'genui-hidden', !g.alt || g.named);
  var say = function(text) { box.appendChild(genuiEl('div', 'genui-image-msg', text)); };
  if (!m) { say(g.note); return; }
  // Not shown yet, or a file shown from a frame before this one: fetch it (once; the load keeps its own guard).
  if (status === 'done' && (!m.url || m.stale)) genuiLoadImage(g.slug, g.key);
  if (status === 'done' && m.url) {
    var open = genuiEl('button', 'genui-image-open');
    open.type = 'button';
    open.title = 'Enlarge';
    var img = genuiEl('img', 'genui-img');
    img.setAttribute('alt', g.alt);
    img.addEventListener('error', function() { genuiClear(box); say(g.path ? g.path + ' could not be shown' : 'Picture failed: the picture could not be shown'); });
    img.setAttribute('src', m.url);
    open.appendChild(img);
    open.addEventListener('click', function() { genuiOpenLightbox(g.slug, g.key, g.alt, g.prompt || g.path); });
    box.appendChild(open);
  } else if (status === 'done') say(g.path ? 'Loading ' + genuiBaseName(g.path) + '…' : 'Loading picture…');
  else if (status === 'queued') say('Picture queued…');
  else if (status === 'running') say('Painting the picture…');
  else if (g.path) say(m.reason || g.path + ' could not be loaded');
  else say('Picture failed: ' + (m.reason || 'no reason given'));
}

/** Every figure in the page showing `key` from project `slug` (both validated, so safe in a selector). */
function genuiFillImages(slug, key) {
  var nodes = document.querySelectorAll('[data-image-key="' + key + '"]');
  for (var i = 0; i < nodes.length; i++) if (nodes[i].getAttribute('data-image-slug') === slug) genuiFillImage(nodes[i]);
}

/**
 * Fetch a done picture once (a file: once per frame that shows it, since it
 * may have changed). Same-origin, so the fetch wrapper adds the token; the
 * reply must be 200 image/png (a file: 200 and any image type); a raster is
 * shown as a blob URL, an SVG as a data: URL (F175 review): a blob: URL has
 * the dashboard's origin, and "Open image in new tab" on a model-written SVG
 * would run its <script> there, where it can fetch the served page and read
 * the token in it; a data: document has an opaque origin and can reach
 * nothing. Any failure marks the picture failed with the HTTP status —
 * the one way a done goes back, and a later done fetches it again. A file
 * that fails names itself: "<path> could not be loaded (HTTP n)". One read
 * at a time: a frame that shows the file while a read is in flight marks
 * it stale, and that frame's own read goes out once this one has answered,
 * whatever the answer — the last frame's read is always the last one made.
 */
function genuiLoadImage(slug, key) {
  var id = genuiImageId(slug, key);
  var m = genuiImages[id];
  if (!m || m.status !== 'done' || (m.url && !m.stale) || m.loading) return;
  m.loading = true;
  m.stale = false;   // this read is as fresh as any frame so far; a frame that lands while it runs marks it stale again
  var name = m.path || key.slice(0, 8);
  var failed = function(why) {
    m.loading = false;
    if (genuiImages[id] !== m) return;
    if (m.stale) { genuiLoadImage(slug, key); return; }   // a newer frame's read is owed; its answer is the one that counts
    m.status = 'failed';
    if (m.url) { genuiRevoke(m.url, name); m.url = ''; }
    m.reason = m.path ? m.path + ' could not be loaded (' + why + ')' : 'could not load the picture (' + why + ')';
    genuiFillImages(slug, key);
  };
  var res = m.path ? fetch(genuiFileUrl(m.slug, m.path)) : fetch('/api/projects/' + m.slug + '/images/' + key + '.png');
  res.then(function(res) {
    var type = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').split(';')[0].trim().toLowerCase();
    var typeOk = m.path ? type.indexOf('image/') === 0 : type === 'image/png';
    if (!res.ok || !typeOk) {
      console.warn('[genui] picture ' + name + ': HTTP ' + res.status + ' ' + (type || 'no content-type'));
      failed('HTTP ' + res.status + (res.ok ? ', ' + (type || 'no content-type') : ''));
      return null;
    }
    var shown = type === 'image/svg+xml'
      ? res.arrayBuffer().then(function(buf) { return 'data:image/svg+xml;base64,' + genuiBase64(new Uint8Array(buf)); })
      : res.blob().then(function(blob) { return URL.createObjectURL(blob); });
    return shown.then(function(url) {
      m.loading = false;
      if (genuiImages[id] !== m) { genuiRevoke(url, name); return; }   // the chat was cleared while it loaded
      var old = m.url;   // a file read again: the picture this one replaces
      m.url = url;
      genuiLightboxShow(id, url);   // an open lightbox on this picture moves to the new one before the old is freed
      if (old) genuiRevoke(old, name);
      genuiFillImages(slug, key);
      if (m.stale) genuiLoadImage(slug, key);   // a frame showed the file while this read ran: read it again for that frame
    });
  }).catch(function(e) {
    console.warn('[genui] loading picture ' + name + ': ' + (e && e.message ? e.message : e));
    failed(e && e.message ? e.message : 'network error');
  });
}

/** Free one blob URL (a data: URL holds nothing to free); a failure is logged, never thrown. */
function genuiRevoke(url, name) {
  if (typeof url !== 'string' || !(url.indexOf('blob:') === 0)) return;
  try { URL.revokeObjectURL(url); } catch (e) { console.warn('[genui] freeing picture ' + name + ': ' + (e && e.message ? e.message : e)); }
}

/** Base64 of raw bytes, in chunks: String.fromCharCode.apply has an argument cap, and an SVG file may be up to 2 MB. */
function genuiBase64(bytes) {
  var s = '';
  for (var i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return btoa(s);
}

/** The open lightbox, if it shows this picture, moves to a URL that replaced the one it was opened on. */
function genuiLightboxShow(id, url) {
  if (genuiLightboxShows !== id) return;
  var open = document.querySelectorAll('.genui-lightbox');
  for (var i = 0; i < open.length; i++) {
    var img = open[i].querySelector('img.genui-lightbox-img');
    if (img) img.setAttribute('src', url);
    var dl = open[i].querySelector('.genui-lightbox-actions a');
    if (dl) dl.setAttribute('href', url);
  }
}

/** The `ui.image` arm: fold the event in and refill every figure showing that picture (key and project); with none showing it, only the map changes. */
function applyUiImage(event) {
  if (!event || typeof event !== 'object') return;
  var key = event.key, slug = event.slug, status = event.status;
  if (typeof key !== 'string' || !GENUI_IMAGE_KEY_RE.test(key) || typeof slug !== 'string' || !GENUI_IMAGE_SLUG_RE.test(slug) ||
      typeof status !== 'string' || !Object.prototype.hasOwnProperty.call(GENUI_IMAGE_RANK, status)) return;
  genuiMergeImage(key, slug, status, typeof event.reason === 'string' ? event.reason : '');
  genuiFillImages(slug, key);
}

/**
 * After a reconnect: a `ui.image` sent while the socket was down is gone (the
 * engine keeps no replay), so ask the record of every picture still queued
 * or running and apply what it says.
 */
function genuiRecheckImages() {
  Object.keys(genuiImages).forEach(function(id) {
    var m = genuiImages[id];
    if (m.status !== 'queued' && m.status !== 'running') return;
    fetch('/api/projects/' + m.slug + '/images/' + m.key + '.json').then(function(res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function(rec) {
      if (rec && typeof rec === 'object') applyUiImage({ key: m.key, slug: m.slug, status: rec.status, reason: rec.reason });
    }).catch(function(e) {
      console.warn('[genui] rechecking picture ' + m.key.slice(0, 8) + ': ' + (e && e.message ? e.message : e));
    });
  });
}

/** Drop one picture (by its "<slug>/<key>") from the map, freeing its blob URL. */
function genuiFreeImage(id) {
  var m = genuiImages[id];
  if (m.url) genuiRevoke(m.url, m.path || m.key.slice(0, 8));
  delete genuiImages[id];
}

/** The chat pane was cleared: no figure shows these any more, so every blob URL is freed and the map emptied (in place). */
function genuiForgetImages() {
  genuiCloseLightbox();
  Object.keys(genuiImages).forEach(genuiFreeImage);
}

/**
 * The pane was redrawn for another conversation: free every picture no figure
 * shows any more. Not a forget — a state that landed while the transcript
 * loaded is newer than the record the server read, and the live turn's
 * pictures are still shown; both stay.
 */
function genuiPruneImages() {
  var shown = Object.create(null);
  var nodes = document.querySelectorAll('[data-image-key]');
  for (var i = 0; i < nodes.length; i++) shown[genuiImageId(nodes[i].getAttribute('data-image-slug'), nodes[i].getAttribute('data-image-key'))] = true;
  if (genuiLightboxShows && !shown[genuiLightboxShows]) genuiCloseLightbox();
  Object.keys(genuiImages).forEach(function(id) { if (!shown[id]) genuiFreeImage(id); });
}

/** The download name: the alt as a slug of at most 40 characters, then the key's first 8. */
function genuiImageFileName(alt, key) {
  var s = genuiStr(alt).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 40).replace(/-+$/, '');
  return (s || 'picture') + '-' + key.slice(0, 8) + '.png';
}

/** A click on a done picture: one overlay with the full picture, its alt and prompt (a file: its path), Download and Close. Escape or the backdrop closes it. */
function genuiOpenLightbox(slug, key, alt, prompt) {
  var id = genuiImageId(slug, key);
  var m = genuiImages[id];
  if (!m || !m.url) return null;
  genuiCloseLightbox();
  var back = genuiEl('div', 'genui-lightbox');
  back.setAttribute('role', 'dialog');
  back.setAttribute('aria-modal', 'true');
  back.setAttribute('aria-label', alt || 'Picture');
  var panel = genuiEl('div', 'genui-lightbox-panel');
  var img = genuiEl('img', 'genui-lightbox-img');
  img.setAttribute('alt', alt);
  img.setAttribute('src', m.url);
  panel.appendChild(img);
  if (alt) panel.appendChild(genuiEl('div', 'genui-lightbox-alt', alt));
  if (prompt) panel.appendChild(genuiEl('div', 'genui-lightbox-prompt', prompt));
  var row = genuiEl('div', 'genui-lightbox-actions');
  var dl = genuiEl('a', 'genui-lightbox-btn', 'Download');
  dl.setAttribute('href', m.url);
  dl.setAttribute('download', m.path ? genuiBaseName(m.path) : genuiImageFileName(alt, key));
  var close = genuiEl('button', 'genui-lightbox-btn', 'Close');
  close.type = 'button';
  close.addEventListener('click', genuiCloseLightbox);
  row.appendChild(dl);
  row.appendChild(close);
  panel.appendChild(row);
  back.appendChild(panel);
  back.addEventListener('click', function(ev) { if (ev && ev.target === back) genuiCloseLightbox(); });
  document.body.appendChild(back);
  genuiLightboxShows = id;
  if (typeof framePicture === 'function') framePicture(true);   // Back closes it (scripts/frame.js)
  document.addEventListener('keydown', genuiLightboxKey);
  if (typeof close.focus === 'function') close.focus();
  return back;
}
function genuiLightboxKey(ev) { if (ev && ev.key === 'Escape') genuiCloseLightbox(); }
function genuiCloseLightbox() {
  genuiLightboxShows = '';
  if (typeof framePicture === 'function') framePicture(false);
  document.removeEventListener('keydown', genuiLightboxKey);
  var open = document.querySelectorAll('.genui-lightbox');
  for (var i = 0; i < open.length; i++) if (open[i].parentNode) open[i].parentNode.removeChild(open[i]);
}

