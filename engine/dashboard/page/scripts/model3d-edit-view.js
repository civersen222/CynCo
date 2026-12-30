function genuiEdNormals(pos) {
  var norm = new Float32Array(pos.length);
  for (var o = 0; o + 8 < pos.length; o += 9) {
    var ux = pos[o + 3] - pos[o], uy = pos[o + 4] - pos[o + 1], uz = pos[o + 5] - pos[o + 2];
    var wx = pos[o + 6] - pos[o], wy = pos[o + 7] - pos[o + 1], wz = pos[o + 8] - pos[o + 2];
    var nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    for (var c = 0; c < 3; c++) { norm[o + c * 3] = nx / l; norm[o + c * 3 + 1] = ny / l; norm[o + c * 3 + 2] = nz / l; }
  }
  return norm;
}
function genuiEdBoxLines(min, max, out) {
  var c = function(i) { return [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]; };
  [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]].forEach(function(e) { out.push.apply(out, c(e[0]).concat(c(e[1]))); });
}
function genuiEdEdges(tri, out) {
  for (var o = 0; o + 8 < tri.length; o += 9) for (var k = 0; k < 3; k++) {
    var a = o + k * 3, b = o + ((k + 1) % 3) * 3;
    out.push(tri[a], tri[a + 1], tri[a + 2], tri[b], tri[b + 1], tri[b + 2]);
  }
}
function genuiEdCross(p, r, out) {
  for (var a = 0; a < 3; a++) { var lo = p.slice(), hi = p.slice(); lo[a] -= r; hi[a] += r; out.push.apply(out, lo.concat(hi)); }
}

/** The preview into the viewer's buffers: the moved triangles, the new solids, the outlines and the handles. */
function genuiModelEdUpload(v) {
  var gl = v.gl, s = v.view, mesh = v.mesh;
  if (!gl || !s || !mesh) return;
  // A view nobody edits keeps the buffers its start made; one that was edited is put back once.
  var show = !!(v.edPos || v.edPlaced || (v.edMode && genuiEdTarget(v) !== null));
  if (!show) {
    s.edLines = []; s.edExtraCount = 0;
    if (!s.edDirty) return;
    s.edDirty = false;
    gl.bindBuffer(gl.ARRAY_BUFFER, s.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.pos, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.normBuf);
    gl.bufferData(gl.ARRAY_BUFFER, genuiEdNormals(mesh.pos), gl.DYNAMIC_DRAW);
    return;
  }
  s.edDirty = true;
  var pos = v.edPos || mesh.pos;
  gl.bindBuffer(gl.ARRAY_BUFFER, s.posBuf);
  gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, s.normBuf);
  gl.bufferData(gl.ARRAY_BUFFER, genuiEdNormals(pos), gl.DYNAMIC_DRAW);
  var extra = [], lines = { was: [], hole: [], pin: [], hinge: [], x: [], y: [], z: [] };
  var placed = v.edPlaced || {};
  Object.keys(placed).forEach(function(key) {
    var p = placed[key];
    if (/^[cs]\d+$/.test(key) && !p.hole) { for (var i = 0; i < p.tri.length; i++) extra.push(p.tri[i]); }
    else if (/^s\d+$/.test(key)) genuiEdEdges(p.tri, lines.hole);
    else if (/^d\d+$/.test(key)) genuiEdCross(p.box.min, s.radius * 0.04, lines.pin);
  });
  Object.keys(v.edEdited || {}).forEach(function(id) { var part = v.parts && v.parts.byId[id]; if (part && part.min && part.max) genuiEdBoxLines(part.min, part.max, lines.was); });
  genuiModelGizmoLines(v, lines);
  if (!s.edExtraBuf) { s.edExtraBuf = gl.createBuffer(); s.edExtraNormBuf = gl.createBuffer(); s.edLineBufs = {}; }
  var ex = new Float32Array(extra);
  gl.bindBuffer(gl.ARRAY_BUFFER, s.edExtraBuf); gl.bufferData(gl.ARRAY_BUFFER, ex, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, s.edExtraNormBuf); gl.bufferData(gl.ARRAY_BUFFER, genuiEdNormals(ex), gl.DYNAMIC_DRAW);
  s.edExtraCount = ex.length / 3;
  var colours = { was: [0.6, 0.6, 0.6], hole: [0.95, 0.3, 0.28], pin: [0.98, 0.85, 0.3], hinge: [1, 1, 1], x: [0.95, 0.3, 0.3], y: [0.35, 0.85, 0.35], z: [0.35, 0.55, 1] };
  s.edLines = [];
  Object.keys(lines).forEach(function(k) {
    if (!lines[k].length) return;
    if (!s.edLineBufs[k]) s.edLineBufs[k] = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, s.edLineBufs[k]);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(lines[k]), gl.DYNAMIC_DRAW);
    s.edLines.push({ buf: s.edLineBufs[k], count: lines[k].length / 3, colour: colours[k] });
  });
}

/** After the model: the new solids in the highlight colour, then outlines and handles over everything. */
function genuiModelEdPaint(v, gl, s) {
  if (s.edExtraCount) {
    if (s.aMark >= 0) { gl.disableVertexAttribArray(s.aMark); gl.vertexAttrib1f(s.aMark, 1); }
    gl.bindBuffer(gl.ARRAY_BUFFER, s.edExtraBuf);
    gl.vertexAttribPointer(s.aPos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.edExtraNormBuf);
    gl.vertexAttribPointer(s.aNorm, 3, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, s.edExtraCount);
  }
  if (s.edLines && s.edLines.length) {
    gl.disable(gl.DEPTH_TEST);
    gl.uniform1f(s.uFlat, 1);
    if (s.aNorm >= 0) { gl.disableVertexAttribArray(s.aNorm); gl.vertexAttrib3f(s.aNorm, 0, 0, 1); }
    if (s.aMark >= 0) { gl.disableVertexAttribArray(s.aMark); gl.vertexAttrib1f(s.aMark, 0); }
    s.edLines.forEach(function(l) {
      gl.uniform3f(s.uColor, l.colour[0], l.colour[1], l.colour[2]);
      gl.bindBuffer(gl.ARRAY_BUFFER, l.buf);
      gl.vertexAttribPointer(s.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.LINES, 0, l.count);
    });
    gl.enable(gl.DEPTH_TEST);
  }
}

/** What the editor works on: a staged copy or shape, else the picked part. */
function genuiEdTarget(v) {
  return v.edTarget !== null && v.edTarget !== undefined ? v.edTarget : (v.sel || null);
}
/** The target as it stands after the staged edits. */
function genuiModelEdState(v, target) {
  if (target === null || !v.parts || !v.mesh) return null;
  var r = genuiEdPlace(v.parts, v.mesh, v.edits.concat([{ kind: 'move', target: target, by: [0, 0, 0] }]));
  return r.placed ? r.placed[String(target)] || null : null;
}

/** The handles of the edit being made: arrows to move, rings round the hinge to turn, stubs on the part's own faces to stretch. */
function genuiModelGizmo(v) {
  var target = genuiEdTarget(v);
  if (!v.edMode || target === null || v.edApplying) return null;
  var st = genuiModelEdState(v, target);
  if (!st) return null;
  var b = st.box, c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  var diag = Math.sqrt(Math.pow(b.max[0] - b.min[0], 2) + Math.pow(b.max[1] - b.min[1], 2) + Math.pow(b.max[2] - b.min[2], 2));
  var L = Math.max(5, diag * 0.6), handles = [];
  var add = function(p, d, k) { return [p[0] + d[0] * k, p[1] + d[1] * k, p[2] + d[2] * k]; };
  if (v.edMode === 'move') {
    GENUI_ED_PLATE.forEach(function(e, a) { handles.push({ kind: 'move', axis: a, dir: e, from: c, len: L, pts: [c, add(c, e, L)] }); });
  } else if (v.edMode === 'rotate') {
    var pivot = st.hinge ? st.hinge.at : c, axes = st.hinge ? st.hinge.axes : GENUI_ED_PLATE, R = L * 0.5;
    axes.forEach(function(n, a) {
      var u = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      var w = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]], wl = Math.sqrt(w[0] * w[0] + w[1] * w[1] + w[2] * w[2]);
      w = [w[0] / wl, w[1] / wl, w[2] / wl];
      u = [w[1] * n[2] - w[2] * n[1], w[2] * n[0] - w[0] * n[2], w[0] * n[1] - w[1] * n[0]];
      var pts = [];
      for (var k = 0; k <= 32; k++) { var t = 2 * Math.PI * k / 32; pts.push([pivot[0] + R * (u[0] * Math.cos(t) + w[0] * Math.sin(t)), pivot[1] + R * (u[1] * Math.cos(t) + w[1] * Math.sin(t)), pivot[2] + R * (u[2] * Math.cos(t) + w[2] * Math.sin(t))]); }
      handles.push({ kind: 'rotate', axis: a, dir: n, pivot: pivot, pts: pts });
    });
  } else if (v.edMode === 'resize') {
    var f = st.frame || GENUI_ED_PLATE, ob = st.ownBox;
    var world = function(own) { return [0, 1, 2].map(function(i) { return f[0][i] * own[0] + f[1][i] * own[1] + f[2][i] * own[2]; }); };
    for (var a = 0; a < 3; a++) [-1, 1].forEach(function(end) {
      var own = [(ob.min[0] + ob.max[0]) / 2, (ob.min[1] + ob.max[1]) / 2, (ob.min[2] + ob.max[2]) / 2];
      own[a] = end > 0 ? ob.max[a] : ob.min[a];
      var p = world(own);
      handles.push({ kind: 'resize', axis: a, end: end, dir: f[a], from: p, len: L * 0.25, length: ob.max[a] - ob.min[a], pts: [p, add(p, f[a], end * L * 0.25)] });
    });
  }
  return { target: target, state: st, handles: handles };
}
function genuiModelGizmoLines(v, lines) {
  var g = genuiModelGizmo(v);
  if (!g) return;
  var names = ['x', 'y', 'z'];
  g.handles.forEach(function(h) { for (var i = 0; i + 1 < h.pts.length; i++) lines[names[h.axis]].push.apply(lines[names[h.axis]], h.pts[i].concat(h.pts[i + 1])); });
  if (v.edMode === 'rotate' && g.state.hinge) genuiEdCross(g.state.hinge.at, (v.view ? v.view.radius : 10) * 0.03, lines.hinge);
}
/** A point of the plate where the last drawn frame put it on the page. */
function genuiEdProject(v, p) {
  var s = v.view, m = s && s.lastMvp, c = v.canvas;
  var rect = c && typeof c.getBoundingClientRect === 'function' ? c.getBoundingClientRect() : null;
  if (!m || !rect || !rect.width) return null;
  var x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  if (!(w > 1e-9)) return null;
  return { x: rect.left + (x / w + 1) / 2 * rect.width, y: rect.top + (1 - y / w) / 2 * rect.height };
}
/** A press on a handle starts an edit by dragging; any other press turns the view. */
function genuiModelGizmoGrab(v, ev) {
  var g = genuiModelGizmo(v);
  if (!g) return false;
  var best = null, bestD = 12;
  g.handles.forEach(function(h) {
    for (var i = 0; i + 1 < h.pts.length; i++) {
      var a = genuiEdProject(v, h.pts[i]), b = genuiEdProject(v, h.pts[i + 1]);
      if (!a || !b) continue;
      var dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, ((ev.clientX - a.x) * dx + (ev.clientY - a.y) * dy) / l2)) : 0;
      var d = Math.sqrt(Math.pow(ev.clientX - a.x - t * dx, 2) + Math.pow(ev.clientY - a.y - t * dy, 2));
      if (d < bestD) { bestD = d; best = h; }
    }
  });
  if (!best) return false;
  v.view.edDrag = { h: best, target: g.target, x0: ev.clientX, y0: ev.clientY };
  v.edPending = null;
  return true;
}
/** Along a handle's direction, in millimetres, as far as the pointer moved along its line on the page. */
function genuiEdAlong(v, from, dir, len, ev, drag) {
  var a = genuiEdProject(v, from), b = genuiEdProject(v, [from[0] + dir[0] * len, from[1] + dir[1] * len, from[2] + dir[2] * len]);
  if (!a || !b) return 0;
  var dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  return l2 ? ((ev.clientX - drag.x0) * dx + (ev.clientY - drag.y0) * dy) / l2 * len : 0;
}
function genuiModelGizmoDrag(v, ev) {
  var drag = v.view && v.view.edDrag;
  if (!drag) return;
  var h = drag.h, fine = !!ev.shiftKey, pending = null;
  if (h.kind === 'move') {
    var along = genuiEdSnap(genuiEdAlong(v, h.from, h.dir, h.len, ev, drag), fine ? 0.1 : 1);
    var by = [0, 0, 0]; by[h.axis] = along;
    if (along) pending = { kind: 'move', target: drag.target, by: by };
  } else if (h.kind === 'rotate') {
    var c = genuiEdProject(v, h.pivot);
    if (c) {
      var turn = Math.atan2(ev.clientY - c.y, ev.clientX - c.x) - Math.atan2(drag.y0 - c.y, drag.x0 - c.x);
      var deg = -turn * 180 / Math.PI;
      while (deg > 180) deg -= 360;
      while (deg <= -180) deg += 360;
      var eye = v.view.lastDir || [0, 0, 1];
      if (h.dir[0] * eye[0] + h.dir[1] * eye[1] + h.dir[2] * eye[2] < 0) deg = -deg;
      deg = genuiEdSnap(deg, fine ? 1 : 15);
      if (deg) pending = { kind: 'rotate', target: drag.target, axis: h.axis, degrees: deg };
    }
  } else {
    var d = genuiEdAlong(v, h.from, h.dir, h.len, ev, drag) * h.end;
    var size = genuiEdSnap(Math.max(0.2, h.length + d), fine ? 0.1 : 1);
    if (Math.abs(size - h.length) >= 0.05) pending = { kind: 'resize', target: drag.target, axis: h.axis, size: size, keep: h.end > 0 ? 'min' : 'max' };
  }
  v.edPending = pending;
  genuiModelEdRefresh(v);
}
function genuiModelGizmoDrop(v, keep) {
  if (v.view) v.view.edDrag = null;
  var p = v.edPending;
  v.edPending = null;
  if (keep && p && v.edits.length < GENUI_ED_MAX) { v.edits.push(p); genuiModelEdSave(v); }
  genuiModelEdRefresh(v);
  genuiModelEditPanel(v);
}

/** The next free handle of a kind: c1, c2 … for copies, s1 … for shapes, d1 … for descriptions. */
function genuiEdNextHandle(edits, letter) {
  var n = 0;
  edits.forEach(function(e) { var h = e.handle; if (typeof h === 'string' && h.charAt(0) === letter) n = Math.max(n, parseInt(h.slice(1), 10) || 0); });
  return letter + (n + 1);
}
function genuiModelEdStage(v, edits, select) {
  if (v.edits.length + edits.length > GENUI_ED_MAX) { v.edSaid = 'At most ' + GENUI_ED_MAX + ' edits are applied at once: apply these first.'; v.edSaidBad = true; genuiModelEditPanel(v); return; }
  v.edits = v.edits.concat(edits);
  v.edSaid = ''; v.edSaidBad = false; v.edMode = '';
  if (select !== undefined) { v.edTarget = select; if (typeof select === 'string') v.sel = 0; }
  genuiModelEdSave(v);
  genuiModelEdRefresh(v);
  genuiModelPanel(v);
}
/** Take one staged edit back; when it made a copy or a shape, the edits of that copy or shape go with it. */
function genuiModelEdUndoRow(v, i) {
  var e = v.edits[i];
  var made = e && (e.kind === 'copy' || e.kind === 'add' || e.kind === 'describe') ? e.handle : null;
  v.edits = v.edits.filter(function(x, j) { return j !== i && !(made && x.target === made); });
  if (made && v.edTarget === made) v.edTarget = null;
  genuiModelEdSave(v);
  genuiModelEdRefresh(v);
  genuiModelPanel(v);
}

