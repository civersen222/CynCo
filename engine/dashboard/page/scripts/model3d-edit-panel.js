/** The editor under a model: what is picked and what can be done to it, the staged list, and the last Apply with its Undo. */
function genuiModelEditPanel(v) {
  var box = v.edPanel;
  if (!box) return;
  genuiClear(box);
  var view = v.parts;
  if (!view || !view.current || !view.sha256 || !v.mesh) return;
  var button = function(label, fn, disabled) {
    var b = genuiEl('button', 'genui-ed-btn', label);
    b.type = 'button';
    if (disabled) b.disabled = true;
    b.addEventListener('click', fn);
    return b;
  };
  var line = function(items) { var l = genuiEl('div', 'genui-ed-line'); items.forEach(function(x) { if (x) l.appendChild(x); }); return l; };
  var field = function(cls, value, label) {
    var i = genuiEl('input', 'genui-ed-field ' + cls);
    i.type = 'text';
    i.setAttribute('inputmode', 'decimal');
    if (label) i.setAttribute('aria-label', label);
    i.value = value;
    return i;
  };
  var choose = function(cls, options, value) {
    var sel = genuiEl('select', 'genui-ed-field ' + cls);
    options.forEach(function(o) { var op = genuiEl('option', '', o[1]); op.value = o[0]; sel.appendChild(op); });
    sel.value = value;
    return sel;
  };
  var note = function(text, bad) { return genuiEl('div', 'genui-part-note' + (bad ? ' genui-model-bad' : ''), text); };
  var plural = function(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); };

  if (v.edStale.length) {
    var store = genuiEdStore(), n = 0;
    v.edStale.forEach(function(k) { try { var l = JSON.parse(store.getItem(k) || '[]'); n += Array.isArray(l) ? l.length : 0; } catch (e) { console.warn('[genui] a kept list could not be read: ' + (e && e.message ? e.message : e)); } });
    box.appendChild(note('Your ' + plural(n, 'staged edit') + ' were made on an earlier version of the design: clear them, and stage them again on the model as it is now.'));
    box.appendChild(line([button('Clear', function() {
      v.edStale.forEach(function(k) { try { store.removeItem(k); } catch (e) { console.warn('[genui] a kept list was not removed: ' + (e && e.message ? e.message : e)); } });
      v.edStale = [];
      genuiModelEditPanel(v);
    })]));
    return;
  }

  var rows = genuiEdRows(view, v.edits);
  if (v.edApplying) {
    box.appendChild(note('Applying: CynCo is on it. The view loads the model again when its turn ends.'));
    rows.forEach(function(r) { var row = genuiEl('div', 'genui-ed-row'); row.appendChild(genuiEl('span', '', r)); box.appendChild(row); });
    return;
  }

  var target = genuiEdTarget(v);
  var part = typeof target === 'number' ? view.byId[target] : null;
  var editable = target !== null && (typeof target === 'string' ? /^[cs]\d+$/.test(target) : !!part && part.own >= 0);
  if (target === null) box.appendChild(genuiEl('div', 'genui-model-hint', 'Click a part to move, turn, stretch or copy it, or add a piece; edits are staged here and sent to CynCo together.'));
  else box.appendChild(genuiEl('div', 'genui-part-head', 'Edit ' + genuiEdLabel(view, target) + (editable ? ':' : '')));
  if (target !== null && !editable) box.appendChild(note(typeof target === 'number' ? 'This part is made inside a file the design includes: it cannot be edited here.' : 'A described piece is designed by CynCo: take it back and describe it again to change it.'));
  // A copy turns and stretches as its original does; a shape added here turns about its middle.
  var copyEdit = typeof target === 'string' ? v.edits.filter(function(e) { return e.kind === 'copy' && e.handle === target; })[0] : null;
  var base = typeof target === 'number' ? part : copyEdit ? view.byId[copyEdit.of] : null;
  var oldTable = !!base && !base.hingeKnown;
  var ownText = base && base.own >= 0 && view.statements[base.own] ? view.statements[base.own].text : '';
  var canTurn = editable && !oldTable && !(base && !base.hinge && /\brotate\s*\(/.test(ownText));
  var canStretch = editable && !oldTable && !(base && !base.frame);
  if (editable && oldTable) box.appendChild(note('This model was built before parts carried where they turn: ask CynCo to build it again, then Rotate and Resize work. Move works now.'));
  else if (editable && !canTurn) box.appendChild(note('Its rotate cannot be read (a mirror or a scale around it): describe a turn to CynCo instead.'));
  if ((v.edMode === 'rotate' && !canTurn) || (v.edMode === 'resize' && !canStretch)) v.edMode = '';
  var mode = function(m) { return function() { v.edMode = v.edMode === m ? '' : m; v.edDescribe = false; v.edSaid = ''; genuiModelEdRefresh(v); genuiModelEditPanel(v); }; };
  box.appendChild(line([
    button('Move', mode('move'), !editable), button('Rotate', mode('rotate'), !canTurn), button('Resize', mode('resize'), !canStretch),
    button('Copy', function() {
      var h = genuiEdNextHandle(v.edits, 'c');
      genuiModelEdStage(v, [{ kind: 'copy', of: target, handle: h }, { kind: 'move', target: h, by: [10, 0, 0] }], h);
    }, !editable || typeof target !== 'number'),
  ]));

  var bad = function(text) { v.edSaid = '"' + text + '" is not a number'; v.edSaidBad = true; genuiModelEditPanel(v); };
  if (editable && v.edMode) {
    var st = genuiModelEdState(v, target);
    if (v.edMode === 'move') {
      var xs = [0, 1, 2].map(function(a) { var i = field('genui-ed-in', '', 'along ' + GENUI_ED_AXES[a] + ' in mm'); i.setAttribute('data-axis', String(a)); return i; });
      box.appendChild(line([genuiEl('span', '', 'Move by'), genuiEl('span', '', 'X'), xs[0], genuiEl('span', '', 'Y'), xs[1], genuiEl('span', '', 'Z'), xs[2], genuiEl('span', '', 'mm'),
        button('Stage', function() {
          var by = [0, 0, 0];
          for (var a = 0; a < 3; a++) {
            var t = String(xs[a].value || '').trim();
            if (!t) continue;
            var n = genuiEdNum(t);
            if (n === null || Math.abs(n) > 1000) { bad(t); return; }
            by[a] = n;
          }
          if (!by[0] && !by[1] && !by[2]) { v.edSaid = 'Type how far to move it, or drag an arrow.'; v.edSaidBad = true; genuiModelEditPanel(v); return; }
          genuiModelEdStage(v, [{ kind: 'move', target: target, by: by }]);
        })]));
      box.appendChild(genuiEl('div', 'genui-model-hint', 'Or drag an arrow on the model (1 mm steps; Shift for 0.1 mm).'));
    } else if (v.edMode === 'rotate') {
      var axis = choose('genui-ed-axis', [['0', 'X'], ['1', 'Y'], ['2', 'Z']], '2'), deg = field('genui-ed-deg', '', 'degrees');
      box.appendChild(line([genuiEl('span', '', 'Turn about'), axis, deg, genuiEl('span', '', '°'),
        button('Stage', function() {
          var t = String(deg.value || '').trim(), n = genuiEdNum(t);
          if (n === null || Math.abs(n) > 360 || n === 0) { bad(t || '(nothing)'); return; }
          genuiModelEdStage(v, [{ kind: 'rotate', target: target, axis: parseInt(axis.value, 10) || 0, degrees: n }]);
        })]));
      box.appendChild(genuiEl('div', 'genui-model-hint', st && st.hinge ? 'It turns about its hinge, where its design turns it (the white cross); drag a ring for 15° steps, Shift for 1°.'
        : 'This part has no hinge in the design yet: it turns about its middle, and CynCo adds the turn. Drag a ring for 15° steps, Shift for 1°.'));
    } else if (v.edMode === 'resize') {
      var ownAxis = choose('genui-ed-axis', [['0', 'its own X'], ['1', 'its own Y'], ['2', 'its own Z']], '2');
      var len = st ? st.ownBox.max[2] - st.ownBox.min[2] : 0;
      var size = field('genui-ed-size', len ? (Math.round(len * 10) / 10).toFixed(1) : '', 'size in mm');
      var keep = choose('genui-ed-keep', [['min', 'keeping its low end'], ['max', 'keeping its high end']], 'min');
      box.appendChild(line([genuiEl('span', '', 'Make it'), size, genuiEl('span', '', 'mm along'), ownAxis, keep,
        button('Stage', function() {
          var t = String(size.value || '').trim(), n = genuiEdNum(t);
          if (n === null || n < 0.2 || n > 1000) { bad(t || '(nothing)'); return; }
          genuiModelEdStage(v, [{ kind: 'resize', target: target, axis: parseInt(ownAxis.value, 10) || 0, size: n, keep: keep.value === 'max' ? 'max' : 'min' }]);
        })]));
      box.appendChild(genuiEl('div', 'genui-model-hint', 'Or drag a stub on one of its faces (1 mm steps; Shift for 0.1 mm).'));
    }
  }

  // Add a piece: a plain shape, solid or hole, standing on the spot last clicked; or one described in words.
  var shape = choose('genui-ed-shape', [['box', 'Box'], ['cylinder', 'Cylinder'], ['wedge', 'Wedge']], 'box');
  var hole = choose('genui-ed-hole', [['solid', 'Solid'], ['hole', 'Hole']], 'solid');
  var sx = field('genui-ed-sx', '10', 'size X (a cylinder: its diameter)'), sy = field('genui-ed-sy', '10', 'size Y'), sz = field('genui-ed-sz', '10', 'size Z (a cylinder: its height)');
  box.appendChild(line([genuiEl('span', '', 'Add'), shape, hole, sx, genuiEl('span', '', '×'), sy, genuiEl('span', '', '×'), sz, genuiEl('span', '', 'mm'),
    button('Add', function() {
      var size = [];
      for (var i = 0, ins = [sx, sy, sz]; i < 3; i++) {
        var t = String(ins[i].value || '').trim(), n = genuiEdNum(t);
        if (n === null || n < 0.2 || n > 1000) { bad(t || '(nothing)'); return; }
        size.push(n);
      }
      if (shape.value === 'cylinder') size[1] = size[0];
      var spot = v.edLastHit ? v.edLastHit.at : [(v.mesh.min[0] + v.mesh.max[0]) / 2, (v.mesh.min[1] + v.mesh.max[1]) / 2, v.mesh.min[2]];
      var at = [Math.round((spot[0] - size[0] / 2) * 10) / 10, Math.round((spot[1] - size[1] / 2) * 10) / 10, spot[2]];
      var h = genuiEdNextHandle(v.edits, 's');
      genuiModelEdStage(v, [{ kind: 'add', handle: h, shape: shape.value === 'cylinder' || shape.value === 'wedge' ? shape.value : 'box', size: size, at: at, hole: hole.value === 'hole' }], h);
    }),
    button('Describe…', function() { v.edDescribe = true; v.edSpot = null; v.edMode = ''; genuiModelEditPanel(v); }),
  ]));
  if (v.edDescribe) {
    var cancel = button('Cancel', function() { v.edDescribe = false; v.edSpot = null; genuiModelEditPanel(v); });
    if (!v.edSpot) box.appendChild(line([note('Click the spot on the model where it goes.'), cancel]));
    else {
      var words = genuiEl('textarea', 'genui-ed-field genui-ed-words');
      words.setAttribute('aria-label', 'what goes here');
      box.appendChild(note('Here (' + v.edSpot.at.map(function(n) { return n.toFixed(1); }).join(', ') + '): say what goes there.'));
      box.appendChild(line([words]));
      box.appendChild(line([button('Stage', function() {
        var w = String(words.value || '').trim();
        if (!w || w.length > 500) { v.edSaid = 'Say what goes there, in at most 500 characters.'; v.edSaidBad = true; genuiModelEditPanel(v); return; }
        var spot = v.edSpot, h = genuiEdNextHandle(v.edits, 'd');
        v.edDescribe = false; v.edSpot = null;
        genuiModelEdStage(v, [{ kind: 'describe', handle: h, at: spot.at.slice(), normal: spot.normal.slice(), words: w }]);
      }), cancel]));
    }
  }

  if (v.edSaid) box.appendChild(note(v.edSaid, v.edSaidBad));
  if (v.edits.length) {
    box.appendChild(genuiEl('div', 'genui-part-head', 'Staged (' + v.edits.length + '):'));
    rows.forEach(function(r, i) {
      var row = genuiEl('div', 'genui-ed-row');
      var label = genuiEl('span', '', r);
      label.addEventListener('click', function() {
        var e = v.edits[i], t = e.kind === 'copy' || e.kind === 'add' || e.kind === 'describe' ? e.handle : e.target;
        if (typeof t === 'number') { v.sel = t; v.edTarget = null; } else { v.sel = 0; v.edTarget = t; }
        genuiModelEdRefresh(v);
        genuiModelPanel(v);
      });
      row.appendChild(label);
      row.appendChild(button('undo', function() { genuiModelEdUndoRow(v, i); }));
      box.appendChild(row);
    });
    var n2 = v.edits.length;
    box.appendChild(line([button('Apply ' + plural(n2, 'change'), function() { genuiModelApply(v); }),
      button('Clear', function() { v.edits = []; v.edTarget = null; v.edSaid = ''; genuiModelEdSave(v); genuiModelEdRefresh(v); genuiModelPanel(v); })]));
  }

  var last = view.edits;
  if (last) {
    var o = last.outcome;
    var landed = o ? o.verdicts.filter(function(x) { return x.state === 'landed'; }).length : 0;
    box.appendChild(genuiEl('div', 'genui-part-head', 'Last apply (' + last.id + ')' + (o ? ': ' + landed + ' of ' + o.verdicts.length + ' landed' : '')));
    if (!o && last.open) box.appendChild(note('Applied; no build has checked these edits yet.'));
    if (o) {
      o.verdicts.forEach(function(x) {
        var what = typeof x.target === 'number' ? 'part ' + x.target : genuiEdLabel(view, x.target);
        box.appendChild(genuiEl('div', x.state === 'landed' ? 'genui-ed-landed' : 'genui-ed-missed',
          what + ': ' + (x.state === 'landed' ? 'landed (within ' + x.error.toFixed(1) + ' mm)' : x.state === 'missed' ? 'missed: ' + x.detail : 'could not tell where it went')));
      });
      if (o.came.length) box.appendChild(note(plural(o.came.length, 'part') + ' came along (tied to what was moved): shown in yellow.'));
      if (o.gone) box.appendChild(note(plural(o.gone, 'part') + (o.gone === 1 ? ' is' : ' are') + ' gone (no edit removed them).', true));
      if (o.print.length) box.appendChild(note('Print checks now: ' + o.print.join('; '), true));
      if (o.printFiles.length) box.appendChild(note('Print files to build: ' + o.printFiles.join(', ')));
    }
    if (last.undo && last.undo.label) box.appendChild(line([button(last.undo.label, function() { genuiModelUndoApply(v); })]));
    else if (last.undo && last.undo.reason) box.appendChild(genuiEl('div', 'genui-model-hint', 'Undo is not available: ' + last.undo.reason));
  }
}

/** Apply: the staged list to the engine, which sends it to CynCo as the owner's next turn in this chat. */
function genuiModelApply(v) {
  if (v.edApplying || !v.edits.length) return;
  var payload = genuiEdPayload(v);
  if (!payload.chat) { v.edSaid = 'Open this model\'s chat first: the edits go to the chat it was shown in.'; v.edSaidBad = true; genuiModelEditPanel(v); return; }
  if (projectChatUnsettled()) return;
  var n = payload.edits.length;
  fetch('/api/projects/' + v.slug + '/models/edits', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }).then(function(res) {
    return res.json().then(function(body) { return { ok: res.ok, status: res.status, body: body }; }, function() { return { ok: false, status: res.status, body: null }; });
  }).then(function(r) {
    if (!r.ok || !r.body || r.body.ok !== true) { v.edSaid = (r.body && genuiStr(r.body.error)) || 'The edits were not applied (HTTP ' + r.status + ').'; v.edSaidBad = true; genuiModelEditPanel(v); return; }
    v.edApplying = typeof r.body.id === 'string' && /^[0-9a-f]{8}$/.test(r.body.id) ? r.body.id : 'applying';
    v.edMode = ''; v.edDescribe = false; v.edSaid = '';
    // The list is in the engine's record now, and the design will change under it: the browser keeps it no longer.
    var keep = v.edits;
    v.edits = [];
    genuiModelEdSave(v);
    v.edits = keep;
    if (typeof clearChatCitations === 'function') clearChatCitations();
    appendChatMsg('action', genuiStr(r.body.echo) || '▶ Apply ' + n + ' change' + (n === 1 ? '' : 's') + ' from the 3D view');
    if (typeof chatTurnOpens === 'function') chatTurnOpens();
    genuiModelEdRefresh(v);
    genuiModelEditPanel(v);
  }).catch(function(e) {
    console.warn('[genui] applying edits to ' + v.path + ': ' + (e && e.message ? e.message : e));
    v.edSaid = 'The edits were not applied (' + (e && e.message ? e.message : 'network error') + ').'; v.edSaidBad = true;
    genuiModelEditPanel(v);
  });
}

/** Undo last apply: the engine puts the design back as it was before it, builds it and tells CynCo. */
function genuiModelUndoApply(v) {
  var last = v.parts && v.parts.edits;
  if (!last || !last.undo || !last.undo.label || v.edUndoing) return;
  var sure = typeof confirm === 'function' ? confirm('Put the design back as it was before your last Apply? Anything changed since, by you or CynCo, is undone too.') : true;
  if (!sure) return;
  v.edUndoing = true;
  v.edSaid = 'Undoing: putting the design back and building it again …'; v.edSaidBad = false;
  genuiModelEditPanel(v);
  fetch('/api/projects/' + v.slug + '/models/undo-edits', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: v.path }) }).then(function(res) {
    return res.json().then(function(body) { return { ok: res.ok, status: res.status, body: body }; }, function() { return { ok: false, status: res.status, body: null }; });
  }).then(function(r) {
    v.edUndoing = false;
    if (!r.ok || !r.body || r.body.ok !== true) { v.edSaid = (r.body && genuiStr(r.body.error)) || 'Nothing was undone (HTTP ' + r.status + ').'; v.edSaidBad = true; genuiModelEditPanel(v); return; }
    v.edSaid = 'Undone: the design is back as it was before that Apply, and CynCo is told at its next turn.'; v.edSaidBad = false;
    genuiModelReloadAll(v.slug, v.path);
  }).catch(function(e) {
    v.edUndoing = false;
    console.warn('[genui] undoing edits of ' + v.path + ': ' + (e && e.message ? e.message : e));
    v.edSaid = 'Nothing was undone (' + (e && e.message ? e.message : 'network error') + ').'; v.edSaidBad = true;
    genuiModelEditPanel(v);
  });
}

/** A turn ended: every view whose edits were applied in it loads its model again, with the outcome. */
function genuiModelAfterTurn() {
  var figs = document.querySelectorAll ? document.querySelectorAll('.genui-model') : [];
  var done = {};
  for (var i = 0; i < figs.length; i++) {
    var o = figs[i].__genuiModel;
    var unchecked = o && o.parts && o.parts.edits && o.parts.edits.open && !o.parts.edits.outcome;
    if (!o || (!o.edApplying && !unchecked) || done[o.slug + '/' + o.path]) continue;
    done[o.slug + '/' + o.path] = true;
    genuiModelReloadAll(o.slug, o.path);
  }
}

// Column-major 4×4 matrices, as WebGL takes them.
function genuiMat4Mul(a, b) {
  var o = new Float32Array(16);
  for (var c = 0; c < 4; c++) for (var r = 0; r < 4; r++) {
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return o;
}
function genuiMat4Persp(fov, aspect, near, far) {
  var f = 1 / Math.tan(fov / 2), o = new Float32Array(16);
  o[0] = f / aspect; o[5] = f; o[10] = (far + near) / (near - far); o[11] = -1; o[14] = 2 * far * near / (near - far);
  return o;
}
function genuiMat4Look(eye, at, up) {
  var z = [eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]];
  var zl = Math.sqrt(z[0] * z[0] + z[1] * z[1] + z[2] * z[2]) || 1;
  z = [z[0] / zl, z[1] / zl, z[2] / zl];
  var x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
  var xl = Math.sqrt(x[0] * x[0] + x[1] * x[1] + x[2] * x[2]) || 1;
  x = [x[0] / xl, x[1] / xl, x[2] / xl];
  var y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  var o = new Float32Array(16);
  o[0] = x[0]; o[4] = x[1]; o[8] = x[2];
  o[1] = y[0]; o[5] = y[1]; o[9] = y[2];
  o[2] = z[0]; o[6] = z[1]; o[10] = z[2];
  o[12] = -(x[0] * eye[0] + x[1] * eye[1] + x[2] * eye[2]);
  o[13] = -(y[0] * eye[0] + y[1] * eye[1] + y[2] * eye[2]);
  o[14] = -(z[0] * eye[0] + z[1] * eye[1] + z[2] * eye[2]);
  o[15] = 1;
  return o;
}

