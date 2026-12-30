// ── Model3D editing: move, turn, stretch, copy and add, staged and applied (2026-12-10) ──
// The owner edits parts in the view; the page shows the result at once and keeps a list; Apply sends the list to
// POST …/models/edits, which hands it to CynCo as one turn of the chat (engine/print3d/editsApi.ts). The arithmetic
// below is engine/print3d/edits.ts's, line for line: genui.test.ts holds the two to the same boxes, and the rows
// to editRow's words. Everything a route answers is checked and only ever becomes text.
var GENUI_ED_MAX = 20;
var GENUI_ED_AXES = ['X', 'Y', 'Z'];
var GENUI_ED_PLATE = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

function genuiEdVec(v) {
  return Array.isArray(v) && v.length === 3 && v.every(function(n) { return typeof n === 'number' && isFinite(n); }) ? [v[0], v[1], v[2]] : null;
}
function genuiEdFrame(f) {
  if (!Array.isArray(f) || f.length !== 3) return null;
  var out = f.map(genuiEdVec);
  if (out.some(function(a) { return !a || Math.abs(Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]) - 1) > 1e-3; })) return null;
  return out;
}
function genuiEdHinge(h) {
  if (!h || typeof h !== 'object') return null;
  var at = genuiEdVec(h.at), axes = genuiEdFrame(h.axes);
  return at && axes ? { at: at, axes: axes } : null;
}

/** A number typed in a box: a comma for the point (a phone's keyboard) is a point; anything else that is not a plain number is null. */
function genuiEdNum(text) {
  var t = String(text === undefined || text === null ? '' : text).trim().replace(',', '.');
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  var n = parseFloat(t);
  return isFinite(n) ? n : null;
}
function genuiEdSnap(value, step) {
  return parseFloat((Math.round(value / step) * step).toFixed(6));
}

/** The triangles of a plain shape whose box is at .. at + size (engine/print3d/edits.ts shapeTriangles). */
function genuiEdShape(shape, size, at) {
  var x0 = at[0], y0 = at[1], z0 = at[2], x1 = x0 + size[0], y1 = y0 + size[1], z1 = z0 + size[2];
  var out = [];
  var tri = function(a, b, c) { out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); };
  var quad = function(a, b, c, d) { tri(a, b, c); tri(a, c, d); };
  if (shape === 'box') {
    quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]);
    quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
    quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
    quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]);
    quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
    quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]);
  } else if (shape === 'wedge') {
    quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]);
    quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]);
    quad([x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0]);
    tri([x0, y0, z0], [x1, y0, z0], [x1, y0, z1]);
    tri([x0, y1, z0], [x1, y1, z1], [x1, y1, z0]);
  } else {
    var r = size[0] / 2, cx = x0 + r, cy = y0 + r, sides = 48, q = sides / 4;
    var ring = function(k) {
      var a = 2 * Math.PI * k / sides;
      var c = k % q === 0 ? [1, 0, -1, 0][(k / q) % 4] : Math.cos(a), s2 = k % q === 0 ? [0, 1, 0, -1][(k / q) % 4] : Math.sin(a);
      return [cx + r * c, cy + r * s2];
    };
    for (var k = 0; k < sides; k++) {
      var a = ring(k), b = ring(k + 1);
      quad([a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1]);
      tri([cx, cy, z0], [b[0], b[1], z0], [a[0], a[1], z0]);
      tri([cx, cy, z1], [a[0], a[1], z1], [b[0], b[1], z1]);
    }
  }
  return new Float32Array(out);
}

function genuiEdBox(t) {
  var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (var i = 0; i < t.length; i++) { var a = i % 3; if (t[i] < min[a]) min[a] = t[i]; if (t[i] > max[a]) max[a] = t[i]; }
  return { min: min, max: max };
}
function genuiEdOwnBox(t, frame) {
  var f = frame || GENUI_ED_PLATE, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (var i = 0; i < t.length; i += 3) for (var a = 0; a < 3; a++) {
    var v = f[a][0] * t[i] + f[a][1] * t[i + 1] + f[a][2] * t[i + 2];
    if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v;
  }
  return { min: min, max: max };
}
/** Turn points by degrees about a unit axis through a pivot (Rodrigues), in place. */
function genuiEdTurn(t, axis, pivot, degrees) {
  var th = degrees * Math.PI / 180, c = Math.cos(th), s = Math.sin(th), kx = axis[0], ky = axis[1], kz = axis[2];
  for (var i = 0; i < t.length; i += 3) {
    var x = t[i] - pivot[0], y = t[i + 1] - pivot[1], z = t[i + 2] - pivot[2];
    var kd = kx * x + ky * y + kz * z, cx = ky * z - kz * y, cy = kz * x - kx * z, cz = kx * y - ky * x;
    t[i] = pivot[0] + x * c + cx * s + kx * kd * (1 - c);
    t[i + 1] = pivot[1] + y * c + cy * s + ky * kd * (1 - c);
    t[i + 2] = pivot[2] + z * c + cz * s + kz * kd * (1 - c);
  }
}
function genuiEdStretch(t, axis, lo, hi, size, keep) {
  var f = size / (hi - lo);
  for (var i = 0; i < t.length; i += 3) {
    var v = axis[0] * t[i] + axis[1] * t[i + 1] + axis[2] * t[i + 2];
    var to = keep === 'min' ? lo + (v - lo) * f : hi - (hi - v) * f;
    t[i] += axis[0] * (to - v); t[i + 1] += axis[1] * (to - v); t[i + 2] += axis[2] * (to - v);
  }
}
function genuiEdCopy(st) {
  return { tri: new Float32Array(st.tri), hinge: st.hinge ? { at: st.hinge.at.slice(), axes: st.hinge.axes.map(function(a) { return a.slice(); }) } : null,
    frame: st.frame ? st.frame.map(function(a) { return a.slice(); }) : null, hole: st.hole, point: st.point ? st.point.slice() : null };
}

/**
 * Every edit applied in order (engine/print3d/edits.ts placeEdits): where each target ends up, keyed by its part
 * number or handle as text; or { error } naming the edit.
 */
function genuiEdPlace(view, mesh, edits) {
  var states = {};
  var stateOf = function(t) {
    var key = String(t);
    if (states[key]) return states[key];
    if (typeof t !== 'number') return t + ' is not made by an earlier edit';
    var part = view && view.byId[t];
    if (!part || !mesh || !mesh.ids) return 'part ' + t + ' is not in this model';
    var tri = [];
    for (var i = 0; i < mesh.count; i++) if (mesh.ids[i] === t) for (var k = 0; k < 9; k++) tri.push(mesh.pos[i * 9 + k]);
    states[key] = genuiEdCopy({ tri: new Float32Array(tri), hinge: part.hinge, frame: part.frame, hole: false, point: null });
    return states[key];
  };
  for (var i = 0; i < edits.length; i++) {
    var e = edits[i];
    if (e.kind === 'copy') { var from = stateOf(e.of); if (typeof from === 'string') return { error: 'edit ' + (i + 1) + ': ' + from }; states[e.handle] = genuiEdCopy(from); continue; }
    if (e.kind === 'add') { states[e.handle] = { tri: genuiEdShape(e.shape, e.size, e.at), hinge: null, frame: GENUI_ED_PLATE.map(function(a) { return a.slice(); }), hole: e.hole === true, point: null }; continue; }
    if (e.kind === 'describe') { states[e.handle] = { tri: new Float32Array(e.at), hinge: null, frame: null, hole: false, point: e.at.slice() }; continue; }
    var st = stateOf(e.target);
    if (typeof st === 'string') return { error: 'edit ' + (i + 1) + ': ' + st };
    if (e.kind === 'move') {
      for (var k = 0; k < st.tri.length; k++) st.tri[k] += e.by[k % 3];
      if (st.hinge) for (var a = 0; a < 3; a++) st.hinge.at[a] += e.by[a];
    } else if (e.kind === 'rotate') {
      var axis = st.hinge ? st.hinge.axes[e.axis] : GENUI_ED_PLATE[e.axis];
      var b = genuiEdBox(st.tri);
      var pivot = st.hinge ? st.hinge.at : [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
      genuiEdTurn(st.tri, axis, pivot, e.degrees);
      if (st.frame) st.frame.forEach(function(f) { genuiEdTurn(f, axis, [0, 0, 0], e.degrees); });
    } else if (e.kind === 'resize') {
      var fr = st.frame || GENUI_ED_PLATE, own = genuiEdOwnBox(st.tri, fr), lo = own.min[e.axis], hi = own.max[e.axis];
      if (!(hi - lo > 1e-9)) return { error: 'edit ' + (i + 1) + ': it has no length along that axis to stretch' };
      genuiEdStretch(st.tri, fr[e.axis], lo, hi, e.size, e.keep);
      if (st.hinge) genuiEdStretch(st.hinge.at, fr[e.axis], lo, hi, e.size, e.keep);
    }
  }
  var placed = {};
  Object.keys(states).forEach(function(key) {
    var s = states[key];
    var box = s.point ? { min: s.point.slice(), max: s.point.slice() } : genuiEdBox(s.tri);
    placed[key] = { tri: s.tri, hinge: s.hinge, frame: s.frame, hole: s.hole, box: box, ownBox: s.point ? box : genuiEdOwnBox(s.tri, s.frame) };
  });
  return { placed: placed };
}

/** An edited thing as the owner knows it (engine/print3d/editsApi.ts labelOf). */
function genuiEdLabel(view, t) {
  if (typeof t === 'string') return t.charAt(0) === 'c' ? 'the copy ' + t : t.charAt(0) === 's' ? 'the new shape ' + t : 'the described piece ' + t;
  var p = view && view.byId[t];
  var st = p && p.own >= 0 ? view.statements[p.own] : null;
  return st ? 'part ' + t + ' (line ' + st.line + ')' : 'part ' + t;
}
/** The staged edits in words (engine/print3d/editsApi.ts editRow). */
function genuiEdRows(view, edits) {
  var short = function(n) { return String(Math.round(n * 10) / 10); };
  var one = function(n) { return (Math.round(n * 10) / 10).toFixed(1); };
  return edits.map(function(e) {
    if (e.kind === 'move') {
      var said = [0, 1, 2].filter(function(a) { return e.by[a] !== 0; }).map(function(a) { return short(e.by[a]) + ' mm along ' + GENUI_ED_AXES[a]; }).join(', ');
      return genuiEdLabel(view, e.target) + ': ' + (said || 'not moved');
    }
    if (e.kind === 'rotate') return genuiEdLabel(view, e.target) + ': ' + short(e.degrees) + '° about ' + GENUI_ED_AXES[e.axis];
    if (e.kind === 'resize') return genuiEdLabel(view, e.target) + ': ' + short(e.size) + ' mm along its own ' + GENUI_ED_AXES[e.axis];
    if (e.kind === 'copy') return genuiEdLabel(view, e.handle) + ': a copy of ' + genuiEdLabel(view, e.of);
    if (e.kind === 'add') return genuiEdLabel(view, e.handle) + ': ' + (e.shape === 'cylinder' ? 'cylinder ⌀' + short(e.size[0]) + ' × ' + short(e.size[2]) : e.shape + ' ' + e.size.map(short).join(' × ')) +
      (e.hole ? ' (hole)' : '') + ' at ' + e.at.map(short).join(', ');
    var w = e.words.length > 80 ? e.words.slice(0, 79) + '…' : e.words;
    return genuiEdLabel(view, e.handle) + ': here (' + e.at.map(one).join(', ') + '): ' + w;
  });
}

/** Where a model's staged edits are kept in the browser: per project, model and design version. */
function genuiEdKey(slug, path, sha) {
  return 'cynco.edits.' + slug + '/' + path + '@' + sha;
}
/** What Apply sends: the model, the chat the page shows, the design version the edits were made on, at most 20 edits. */
function genuiEdPayload(v) {
  var active = projectsState && projectsState.active;
  return { model: v.path, chat: active ? active.chat : null, sha256: v.edSha, edits: (v.edits || []).slice(0, GENUI_ED_MAX) };
}

/** The route's last Apply of a model, checked: its rows, its outcome, whether a build has checked it, its Undo. */
function genuiEdView(e) {
  if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !/^[0-9a-f]{8}$/.test(e.id)) return null;
  var strs = function(a) { return Array.isArray(a) ? a.slice(0, 40).map(function(x) { return genuiStr(x).slice(0, 300); }) : []; };
  var ints = function(a) { return Array.isArray(a) ? a.filter(function(n) { return typeof n === 'number' && n >= 1 && n <= 65535 && n === Math.floor(n); }).slice(0, 4000) : []; };
  var o = e.outcome && typeof e.outcome === 'object' && Array.isArray(e.outcome.verdicts) ? e.outcome : null;
  var outcome = null;
  if (o) {
    outcome = {
      verdicts: o.verdicts.slice(0, 40).filter(function(x) { return x && (typeof x.target === 'number' || typeof x.target === 'string') && ['landed', 'missed', 'unfollowed'].indexOf(x.state) >= 0; })
        .map(function(x) { return { target: typeof x.target === 'number' ? x.target : genuiStr(x.target).slice(0, 4), state: x.state, error: typeof x.error === 'number' && isFinite(x.error) ? x.error : 0, detail: genuiStr(x.detail).slice(0, 300) }; }),
      came: ints(o.cameAlong), gone: ints(o.gone).length, print: strs(o.print), printFiles: strs(o.printFiles),
    };
  }
  var u = e.undo && typeof e.undo === 'object' ? e.undo : null;
  return {
    id: e.id, rows: strs(e.rows), open: e.open === true, outcome: outcome,
    undo: u && typeof u.label === 'string' ? { label: genuiStr(u.label).slice(0, 80) } : u && typeof u.reason === 'string' ? { reason: genuiStr(u.reason).slice(0, 300) } : null,
  };
}

/** A clicked triangle as a spot: its middle and the way it looks. */
function genuiEdSpotOf(pos, hit) {
  var o = hit * 9;
  var at = [0, 1, 2].map(function(a) { return Math.round((pos[o + a] + pos[o + 3 + a] + pos[o + 6 + a]) / 3 * 10) / 10; });
  var ux = pos[o + 3] - pos[o], uy = pos[o + 4] - pos[o + 1], uz = pos[o + 5] - pos[o + 2];
  var wx = pos[o + 6] - pos[o], wy = pos[o + 7] - pos[o + 1], wz = pos[o + 8] - pos[o + 2];
  var nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  return { at: at, normal: [Math.round(nx / l * 100) / 100, Math.round(ny / l * 100) / 100, Math.round(nz / l * 100) / 100] };
}

function genuiEdStore() {
  try { return typeof localStorage !== 'undefined' && localStorage ? localStorage : null; } catch (e) { return null; }
}
function genuiModelEdSave(v) {
  var store = genuiEdStore();
  if (!store || !v.edSha) return;
  var key = genuiEdKey(v.slug, v.path, v.edSha);
  try { if (v.edits.length) store.setItem(key, JSON.stringify(v.edits)); else store.removeItem(key); }
  catch (e) { console.warn('[genui] the staged edits were not kept in this browser: ' + (e && e.message ? e.message : e)); }
}

/** With the parts: the design's version, the staged list kept for it (and lists kept for earlier versions), an Apply that landed. */
function genuiModelEdLoad(v) {
  var view = v.parts;
  v.edSha = view && view.current ? view.sha256 : '';
  if (v.edApplying && view && view.edits && (view.edits.id === v.edApplying || v.edApplying === 'applying')) { v.edApplying = ''; v.edits = []; v.edTarget = null; }
  v.edCame = {};
  if (view && view.edits && view.edits.outcome) view.edits.outcome.came.forEach(function(id) { v.edCame[id] = true; });
  v.edStale = [];
  var store = genuiEdStore();
  if (store && v.edSha && !v.edApplying) {
    var prefix = 'cynco.edits.' + v.slug + '/' + v.path + '@', current = genuiEdKey(v.slug, v.path, v.edSha);
    try {
      for (var i = 0; i < store.length; i++) { var k = store.key(i); if (k && k.indexOf(prefix) === 0 && k !== current) v.edStale.push(k); }
      var raw = store.getItem(current);
      var list = raw ? JSON.parse(raw) : null;
      if (Array.isArray(list)) v.edits = list.filter(function(e) { return e && typeof e === 'object' && typeof e.kind === 'string'; }).slice(0, GENUI_ED_MAX);
    } catch (e) { console.warn('[genui] the staged edits kept in this browser could not be read: ' + (e && e.message ? e.message : e)); }
  }
  genuiModelEdRefresh(v);
}

/** The staged edits (and the one being dragged) placed, and the preview made from them: the edited parts' triangles moved, the rest as they are. */
function genuiModelEdRefresh(v) {
  var view = v.parts, mesh = v.mesh;
  v.edPos = null; v.edPlaced = null; v.edEdited = {};
  if (view && mesh && mesh.ids) {
    var list = v.edits.concat(v.edPending ? [v.edPending] : []);
    if (list.length) {
      var r = genuiEdPlace(view, mesh, list);
      if (r.error) { v.edSaid = r.error; v.edSaidBad = true; }
      else {
        v.edPlaced = r.placed;
        list.forEach(function(e) { if ((e.kind === 'move' || e.kind === 'rotate' || e.kind === 'resize') && typeof e.target === 'number') v.edEdited[e.target] = true; });
        var pos = new Float32Array(mesh.pos), at = {};
        for (var t = 0; t < mesh.count; t++) {
          var id = mesh.ids[t];
          if (!v.edEdited[id]) continue;
          var src = r.placed[String(id)].tri, k = at[id] || 0;
          for (var j = 0; j < 9; j++) pos[t * 9 + j] = src[k + j];
          at[id] = k + 9;
        }
        v.edPos = pos;
      }
    }
  }
  genuiModelEdUpload(v);
  genuiModelMark(v);
  genuiModelDraw(v);
}

