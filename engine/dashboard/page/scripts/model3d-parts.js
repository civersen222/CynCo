// ── Model3D parts: click a part, see the line that made it, remove it or bring it back ──
// MakeModel traces which statement of the design made which faces (engine/print3d/parts.ts) and writes, beside
// the .stl, a parts mesh (the same solid; each triangle's two attribute bytes are its part number) and a table.
// GET /api/projects/:slug/models/parts?model=<stl> answers the table, the mesh's path and whether the design is
// still the text the table was made from; POST …/models/part switches one statement off or back on and builds
// the model again (engine/print3d/partsApi.ts). The owner asked for this after a chat in which two stray cubes
// could not be pointed at for seven hours (F258). Everything from the route is checked here: it is JSON this
// page did not make, and its text only ever becomes textContent.
var GENUI_PARTS_MAX = 4000;   // the engine traces no more solids than this

function genuiModelPartsUrl(slug, path) {
  return '/api/projects/' + slug + '/models/parts?model=' + encodeURIComponent(path);
}

/** The route's answer as the viewer uses it, or null when it is not a parts view. */
function genuiPartsView(body) {
  var p = body && body.parts;
  if (!p || typeof p !== 'object' || !Array.isArray(p.statements) || !Array.isArray(p.parts) || !Array.isArray(p.disabled)) return null;
  if (p.parts.length > GENUI_PARTS_MAX || p.statements.length > GENUI_PARTS_MAX * 4) return null;
  var statement = function(s) {
    s = s && typeof s === 'object' ? s : {};
    return { line: s.line | 0, ord: s.ord | 0, text: genuiStr(s.text).slice(0, 200), module: typeof s.module === 'string' ? s.module.slice(0, 80) : '', parts: s.parts | 0 };
  };
  var statements = p.statements.map(statement);
  var okIndex = function(i) { return typeof i === 'number' && i >= 0 && i < statements.length && i === Math.floor(i); };
  var byId = {}, parts = [];
  for (var i = 0; i < p.parts.length; i++) {
    var q = p.parts[i];
    if (!q || typeof q.id !== 'number' || q.id < 1 || q.id > 65535 || q.id !== Math.floor(q.id)) continue;
    var part = { id: q.id, what: genuiStr(q.what).slice(0, 40), cutter: q.cutter === true, own: okIndex(q.own) ? q.own : -1,
      targets: Array.isArray(q.targets) ? q.targets.filter(okIndex) : [], within: Array.isArray(q.within) ? q.within.filter(okIndex) : [],
      // For the editor (2026-12-10): where the part is, how many triangles it has, and where and how it turns; a
      // parts.json written before hinges has none, and anything that is not one reads as none.
      min: genuiEdVec(q.min), max: genuiEdVec(q.max), triangles: typeof q.triangles === 'number' && q.triangles >= 0 ? q.triangles | 0 : 0,
      hinge: genuiEdHinge(q.hinge), frame: genuiEdFrame(q.frame),
      // A table written before hinges were traced has neither field: such a part is moved, not turned or stretched.
      hingeKnown: Object.prototype.hasOwnProperty.call(q, 'hinge') && Object.prototype.hasOwnProperty.call(q, 'frame') };
    byId[q.id] = part;
    parts.push(part);
  }
  return {
    current: body.current === true,
    sha256: typeof body.sha256 === 'string' && /^[0-9a-f]{64}$/.test(body.sha256) ? body.sha256 : '',
    edits: genuiEdView(body.edits),
    mesh: genuiModelPathOk(body.mesh) && /\.stl$/i.test(body.mesh) ? body.mesh : '',
    source: genuiStr(p.source).slice(0, 300),
    statements: statements, parts: parts, byId: byId,
    disabled: p.disabled.slice(0, 200).map(statement),
  };
}

function genuiPartWhere(s) {
  return 'line ' + s.line + (s.module ? ' in ' + s.module + '()' : '');
}

/**
 * The triangle a ray from the eye through a point of the view meets first: its index, or -1.
 * `nx`, `ny` are the point in the view from -1 to 1 (y up); the camera is the one genuiModelPaint draws with.
 */
function genuiModelPick(pos, count, eye, at, aspect, nx, ny) {
  var fx = at[0] - eye[0], fy = at[1] - eye[1], fz = at[2] - eye[2];
  var fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
  fx /= fl; fy /= fl; fz /= fl;
  var rx = fy, ry = -fx, rl = Math.sqrt(rx * rx + ry * ry) || 1;   // right = forward × up, up being +Z
  rx /= rl; ry /= rl;
  var ux = ry * fz, uy = -rx * fz, uz = rx * fy - ry * fx;         // up = right × forward
  var t = Math.tan(GENUI_MODEL_FOV / 2);
  var dx = fx + rx * nx * t * aspect + ux * ny * t, dy = fy + ry * nx * t * aspect + uy * ny * t, dz = fz + uz * ny * t;
  var best = -1, bestT = Infinity;
  for (var i = 0; i < count; i++) {
    var o = i * 9;
    var e1x = pos[o + 3] - pos[o], e1y = pos[o + 4] - pos[o + 1], e1z = pos[o + 5] - pos[o + 2];
    var e2x = pos[o + 6] - pos[o], e2y = pos[o + 7] - pos[o + 1], e2z = pos[o + 8] - pos[o + 2];
    var px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    var det = e1x * px + e1y * py + e1z * pz;
    if (det > -1e-12 && det < 1e-12) continue;
    var inv = 1 / det;
    var tx = eye[0] - pos[o], ty = eye[1] - pos[o + 1], tz = eye[2] - pos[o + 2];
    var u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    var qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    var w = (dx * qx + dy * qy + dz * qz) * inv;
    if (w < 0 || u + w > 1) continue;
    var d = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (d > 1e-9 && d < bestT) { bestT = d; best = i; }
  }
  return best;
}

/** A click on the model (not the end of a drag): pick the part under it. */
function genuiModelClick(v, ev) {
  var s = v.view, c = v.canvas, mesh = v.mesh;
  if (!s || !c || !mesh || !mesh.ids || !v.parts || v.partsBusy) return;
  var rect = typeof c.getBoundingClientRect === 'function' ? c.getBoundingClientRect() : null;
  if (!rect || !rect.width || !rect.height) return;
  var nx = (ev.clientX - rect.left) / rect.width * 2 - 1, ny = 1 - (ev.clientY - rect.top) / rect.height * 2;
  var cp = Math.cos(s.pitch);
  var dir = [cp * Math.cos(s.yaw), cp * Math.sin(s.yaw), Math.sin(s.pitch)];
  var eye = [s.center[0] + dir[0] * s.dist, s.center[1] + dir[1] * s.dist, s.center[2] + dir[2] * s.dist];
  var hit = genuiModelPick(v.edPos || mesh.pos, mesh.count, eye, s.center, rect.width / rect.height, nx, ny);
  if (hit >= 0) v.edLastHit = genuiEdSpotOf(v.edPos || mesh.pos, hit);
  if (v.edDescribe) {
    // Placing a described piece: the click names its spot and picks nothing.
    if (hit >= 0) { v.edSpot = v.edLastHit; genuiModelEditPanel(v); }
    return;
  }
  v.edTarget = null;
  var id = hit >= 0 ? mesh.ids[hit] : 0;
  v.sel = id && v.parts.byId[id] ? id : 0;
  v.scope = -1;
  v.partsSaid = hit >= 0 && !v.sel ? 'That face belongs to no single part of the design (OpenSCAD made it new, as a hull does).' : '';
  v.partsSaidBad = false;
  genuiModelMark(v);
  genuiModelPanel(v);
}

/** Colour the picked part, and what the Remove button under the pointer would take away. */
function genuiModelMark(v) {
  var s = v.view, gl = v.gl, mesh = v.mesh;
  if (!s || !gl || !mesh || !mesh.ids || !s.markBuf) return;
  var view = v.parts, marks = s.marks;
  for (var t = 0; t < mesh.count; t++) {
    var id = mesh.ids[t], m = 0;
    if (id && (id === v.sel || (v.edEdited && v.edEdited[id]))) m = 1;
    else if (id && v.edCame && v.edCame[id]) m = 2;
    else if (id && view && v.scope >= 0) {
      var p = view.byId[id];
      if (p && p.within.indexOf(v.scope) >= 0) m = 2;
    }
    marks[t * 3] = m; marks[t * 3 + 1] = m; marks[t * 3 + 2] = m;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, s.markBuf);
  gl.bufferData(gl.ARRAY_BUFFER, marks, gl.DYNAMIC_DRAW);
  genuiModelDraw(v);
}

/** What a Remove button says: the first takes the picked part's own statement away, the others a module call it was made inside. */
function genuiPartRemoveLabel(part, statement, index, isOwn) {
  var n = statement.parts;
  if (index > 0) return 'Remove everything ' + genuiPartWhere(statement) + ' makes (' + n + ' part' + (n === 1 ? '' : 's') + ')';
  if (!isOwn) return 'Remove it with what is cut from it (' + genuiPartWhere(statement) + ')';
  if (n > 1) return 'Remove all ' + n + ' parts that line makes';
  return part.cutter ? 'Remove this hole' : 'Remove this part';
}

/** Both boxes under a model: the parts panel and the editor. */
function genuiModelPanel(v) {
  genuiModelPartsPanel(v);
  genuiModelEditPanel(v);
}

/** The panel under a model: the picked part with its line and what can be done to it, and what is switched off. */
function genuiModelPartsPanel(v) {
  var panel = v.panel;
  if (!panel) return;
  genuiClear(panel);
  if (v.partsBusy) { panel.appendChild(genuiEl('div', 'genui-part-note', v.partsBusy)); return; }
  if (v.partsSaid) panel.appendChild(genuiEl('div', 'genui-part-note' + (v.partsSaidBad ? ' genui-model-bad' : ''), v.partsSaid));
  var view = v.parts;
  if (!view) return;
  var part = v.sel ? view.byId[v.sel] : null;
  if (!part) panel.appendChild(genuiEl('div', 'genui-model-hint', 'Click a part of the model to see the line of the design that made it; from there you can remove it or ask for a change to it.'));
  if (part) {
    var own = part.own >= 0 ? view.statements[part.own] : null;
    panel.appendChild(genuiEl('div', 'genui-part-head', (part.cutter ? 'A hole cut by a ' : 'A ') + part.what +
      (own ? ', made by ' + genuiPartWhere(own) + ' of ' + genuiBaseName(view.source) + ':' : ', made inside a file the design includes.')));
    if (own) panel.appendChild(genuiEl('code', 'genui-part-line', own.text));
    part.targets.forEach(function(t, i) {
      var st = view.statements[t];
      var row = genuiEl('div', 'genui-part-off');
      var b = genuiEl('button', 'genui-model-btn genui-part-remove', genuiPartRemoveLabel(part, st, i, t === part.own));
      b.type = 'button';
      b.title = st.text;
      b.addEventListener('click', function() { genuiModelSwitch(v, st, false); });
      b.addEventListener('mouseenter', function() { v.scope = t; genuiModelMark(v); });
      b.addEventListener('mouseleave', function() { v.scope = -1; genuiModelMark(v); });
      row.appendChild(b);
      if (i > 0 || t !== part.own) row.appendChild(genuiEl('code', 'genui-part-line', st.text));
      panel.appendChild(row);
    });
    if (own) {
      var askRow = genuiEl('div', 'genui-part-off');
      var ask = genuiEl('button', 'genui-model-btn', 'Ask CynCo to change it');
      ask.type = 'button';
      ask.title = 'Puts the part and its line in the message box; you type what to change';
      ask.addEventListener('click', function() { genuiModelAsk(view, part, own); });
      askRow.appendChild(ask);
      panel.appendChild(askRow);
    }
  }
  if (view.disabled.length) {
    panel.appendChild(genuiEl('div', 'genui-part-head', 'Removed (switched off in the design, not deleted):'));
    view.disabled.forEach(function(d) {
      var line = genuiEl('div', 'genui-part-off');
      var back = genuiEl('button', 'genui-model-btn', 'Bring it back');
      back.type = 'button';
      back.addEventListener('click', function() { genuiModelSwitch(v, d, true); });
      line.appendChild(back);
      line.appendChild(genuiEl('code', 'genui-part-line', genuiPartWhere(d) + ': ' + d.text));
      panel.appendChild(line);
    });
  }
}

/** Put the picked part into the message box, for the owner to say what to change about it. */
function genuiModelAsk(view, part, own) {
  var input = document.getElementById('chatInput');
  if (!input) return;
  var text = 'In ' + view.source + ', the ' + part.what + ' made by ' + genuiPartWhere(own) + ' (' + own.text + '): ';
  input.value = text;
  if (typeof chatComposerChanged === 'function') chatComposerChanged();
  if (typeof input.focus === 'function') input.focus();
  if (typeof input.setSelectionRange === 'function') input.setSelectionRange(text.length, text.length);
}

/** Switch one statement off (Remove) or back on (Bring it back): the engine edits the design and builds the model again. */
function genuiModelSwitch(v, statement, on) {
  if (v.partsBusy) return;
  v.partsBusy = (on ? 'Bringing it back' : 'Removing it') + ' and building the model again …';
  genuiModelPanel(v);
  var failed = function(why) { v.partsBusy = ''; v.partsSaid = why; v.partsSaidBad = true; genuiModelPanel(v); };
  fetch('/api/projects/' + v.slug + '/models/part', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: v.path, line: statement.line, ord: statement.ord, on: on }),
  }).then(function(res) {
    return res.json().then(function(body) { return { ok: res.ok, status: res.status, body: body }; }, function() { return { ok: false, status: res.status, body: null }; });
  }).then(function(r) {
    if (!r.ok || !r.body || r.body.ok !== true) { failed((r.body && genuiStr(r.body.error)) || 'The change was not made (HTTP ' + r.status + ').'); return; }
    v.partsBusy = '';
    v.sel = 0;
    v.scope = -1;
    v.partsSaid = (on ? 'Brought back: ' : 'Removed: ') + 'line ' + (r.body.line | 0) + '. The model was built again, and CynCo is told at its next turn.';
    v.partsSaidBad = false;
    genuiModelReloadAll(v.slug, v.path);
  }).catch(function(e) {
    console.warn('[genui] switching a part of ' + v.path + ': ' + (e && e.message ? e.message : e));
    failed('The change was not made (' + (e && e.message ? e.message : 'network error') + ').');
  });
}

/** Every view of this model on the page loads it again, looking from where it looked. */
function genuiModelReloadAll(slug, path) {
  var figs = document.querySelectorAll ? document.querySelectorAll('.genui-model') : [];
  for (var i = 0; i < figs.length; i++) {
    var o = figs[i].__genuiModel;
    if (!o || o.slug !== slug || o.path !== path) continue;
    if (o.view) o.keep = { yaw: o.view.yaw, pitch: o.view.pitch, dist: o.view.dist };
    genuiModelLoad(o);
  }
}

