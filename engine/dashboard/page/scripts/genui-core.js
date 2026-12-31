// ── Generative UI (RenderUI surfaces) ────────────────────────
// The model draws tables, plans, charts, forms and buttons through the
// RenderUI tool; the engine validates the spec (engine/genui/spec.ts) and
// emits `ui.render` frames — partial while the call streams, final after it
// ran (design §5, §8 A1/A2/A7/A9). Everything here is built with
// createElement/textContent; the only innerHTML is the escape-first markdown
// above. A click goes back over the socket as `ui.action` with the surface's
// input values; a FollowUps chip is an ordinary user.message.
var GENUI_SVG_NS = 'http://www.w3.org/2000/svg';
var GENUI_PALETTE = ['#4ec9b0', '#569cd6', '#dcdcaa', '#ce9178', '#c586c0', '#f44747'];
var GENUI_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
var GENUI_STEP_GLYPHS = { todo: '○', active: '◐', done: '●', failed: '✕', skipped: '—' };
var genuiSurfaces = {};   // surfaceId → its .genui-surface element (sendUiAction reads the state off it)
var genuiToolRows = {};   // RenderUI toolId → the chat tool row id the surface sits under

function genuiEl(tag, cls, text) {
  var el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}
function genuiStr(v, dflt) {
  if (v === undefined || v === null) return dflt === undefined ? '' : dflt;
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}
function genuiNum(v, dflt) {
  var n = typeof v === 'number' ? v : parseFloat(v);
  return isFinite(n) ? n : dflt;
}
function genuiBool(v) { return v === true || v === 'true' || v === 1 || v === '1' || v === 'yes' || v === 'on'; }
function genuiArr(v) { return Array.isArray(v) ? v : (v === undefined || v === null ? [] : [v]); }
function genuiNums(v) {
  return genuiArr(v).map(function(x) { return genuiNum(x && typeof x === 'object' ? x.value : x, 0); });
}
function genuiStrs(v) { return genuiArr(v).map(function(x) { return genuiStr(x && typeof x === 'object' ? (x.label !== undefined ? x.label : x.title) : x); }); }
function genuiOptions(v) {
  return genuiArr(v).map(function(o) {
    if (o && typeof o === 'object') {
      var label = o.label !== undefined ? o.label : o.value, value = o.value !== undefined ? o.value : o.label;
      return { label: genuiStr(label), value: genuiStr(value) };
    }
    return { label: genuiStr(o), value: genuiStr(o) };
  });
}
function genuiSeries(v) {
  var arr = genuiArr(v);
  if (arr.length && arr.every(function(x) { return typeof x === 'number' || typeof x === 'string'; })) return [{ name: '', values: genuiNums(arr) }];
  return arr.map(function(s) {
    if (Array.isArray(s)) return { name: '', values: genuiNums(s) };
    if (s && typeof s === 'object') return { name: genuiStr(s.name), values: genuiNums(s.values !== undefined ? s.values : s.data) };
    return null;
  }).filter(function(s) { return s && s.values.length; });
}
function genuiClear(el) { while (el.lastChild) el.removeChild(el.lastChild); }
function genuiToggleClass(el, cls, on) {
  if (on === undefined) on = !el.classList.contains(cls);
  if (on) el.classList.add(cls); else el.classList.remove(cls);
}
function genuiCssId(s) { return String(s).replace(/["\\\]]/g, ''); }
function genuiTrunc(s, n) { s = genuiStr(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function genuiR2(n) { return Math.round(n * 100) / 100; }
/** Compact number text for axis ticks and marks: 1234 → 1.2k, 2 → 2, 0.456 → 0.46. */
function genuiFmtNum(n) {
  if (!isFinite(n)) return '';
  var a = Math.abs(n), s;
  if (a >= 1e9) s = (n / 1e9).toFixed(1) + 'B';
  else if (a >= 1e6) s = (n / 1e6).toFixed(1) + 'M';
  else if (a >= 1e4) s = (n / 1e3).toFixed(1) + 'k';
  else if (a >= 100 || n === Math.round(n)) s = String(Math.round(n));
  else s = String(Math.round(n * 100) / 100);
  return s.replace(/\.0([kMB])$/, '$1');
}

// Surface state: `{ [name]: value }` for every input, plus `__tab:<id>` and
// `__open:<id>` for Tabs and collapsible Sections. Only the input values go
// back to the model.
function genuiInit(ctx, name, init) {
  if (Object.prototype.hasOwnProperty.call(ctx.state, name)) return ctx.state[name];
  // A partial frame draws a value but never seeds the state: what it carries
  // may be half-written (a tab value "pla" on its way to "plan"), and the
  // final frame's value must win. Its controls are disabled meanwhile.
  if (ctx.partial) { ctx.draft[name] = init; return init; }
  ctx.state[name] = init;
  return init;
}
/** The state `visible` reads: the real values, over a partial frame's drafts. */
function genuiView(ctx) {
  var v = {};
  Object.keys(ctx.draft || {}).forEach(function(k) { v[k] = ctx.draft[k]; });
  Object.keys(ctx.state).forEach(function(k) { v[k] = ctx.state[k]; });
  return v;
}
/** A name the socket accepts (letters, digits, - and _; at most 128). */
function genuiActionId(s) {
  s = genuiStr(s);
  if (/^[A-Za-z0-9_-]{1,128}$/.test(s)) return s;
  s = s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return s || 'click';
}
function genuiInputState(ctx) {
  var out = {};
  Object.keys(ctx.state).forEach(function(k) { if (k.indexOf('__') !== 0) out[k] = ctx.state[k]; });
  return out;
}
function genuiRefresh(ctx) { for (var i = 0; i < ctx.refreshers.length; i++) ctx.refreshers[i](); }
function genuiName(p, id) { return genuiStr(p.name) || id; }

function genuiVisibleOf(el) {
  var v = el.visible !== undefined ? el.visible : (el.props && el.props.visible);
  if (typeof v === 'string') return { name: v, neq: '' };
  return v && typeof v === 'object' && typeof v.name === 'string' ? v : null;
}
function genuiVisibleOk(vis, state) {
  var v = state[vis.name];
  var s = v === undefined || v === null ? '' : String(v);
  if (vis.eq !== undefined) return s === String(vis.eq);
  if (vis.neq !== undefined) return s !== String(vis.neq);
  if (Array.isArray(v)) return v.length > 0;
  return !!v;
}

// Word fade while a surface is partial: words beyond the count the previous
// frame showed get a .genui-w span (the keyframe runs once on insertion).
// Escaped text never holds a raw `<`, so splitting on tags is exact.
function genuiFadeWords(html, ctx, id) {
  var parts = html.split(/(<[^>]+>)/), out = '', idx = 0, shown = ctx.wordsShown[id] || 0;
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    if (!part) continue;
    if (part.charAt(0) === '<') { out += part; continue; }
    out += part.replace(/\S+/g, function(w) { var k = idx++; return k >= shown ? '<span class="genui-w">' + w + '</span>' : w; });
  }
  ctx.wordsShown[id] = idx;
  return out;
}
function genuiRich(html, ctx, id) { return ctx.partial ? genuiFadeWords(html, ctx, id) : html; }

function genuiUnknown(type, note) {
  return genuiEl('div', 'genui-unknown', 'unknown component' + (type !== undefined && type !== null ? ' "' + genuiTrunc(type, 40) + '"' : '') + (note ? ' — ' + note : ''));
}
function genuiResolveType(type) {
  if (typeof type !== 'string') return null;
  if (Object.prototype.hasOwnProperty.call(GENUI_RENDERERS, type)) return type;
  var lower = type.trim().toLowerCase(), keys = Object.keys(GENUI_RENDERERS);
  for (var i = 0; i < keys.length; i++) if (keys[i].toLowerCase() === lower) return keys[i];
  return null;
}

/** One element: its renderer's node, tagged with data-el, with its `visible` rule registered. */
function genuiRenderNode(id, ctx, inh, depth) {
  if (!Object.prototype.hasOwnProperty.call(ctx.spec.elements, id)) return null;
  var el = ctx.spec.elements[id];
  // The engine caps live specs; a stored transcript is replayed unvalidated,
  // so the page keeps its own bounds: no revisits, depth 32, 400 elements.
  if (!el || typeof el !== 'object' || ctx.seen[id] || depth > 32 || ctx.drawn >= 400) return null;
  ctx.seen[id] = true;
  ctx.drawn++;
  var type = genuiResolveType(el.type);
  var node = null;
  if (!type) node = genuiUnknown(el.type);
  else {
    try { node = GENUI_RENDERERS[type](el, ctx, id, inh, depth); }
    catch (e) { node = genuiUnknown(type, 'could not draw: ' + (e && e.message ? e.message : e)); }
  }
  if (!node) return null;
  node.setAttribute('data-el', id);
  var vis = genuiVisibleOf(el);
  if (vis) ctx.refreshers.push(function() { genuiToggleClass(node, 'genui-hidden', !genuiVisibleOk(vis, genuiView(ctx))); });
  return node;
}
function genuiChildren(el, ctx, id, inh, depth, cls) {
  var wrap = genuiEl('div', cls || 'genui-children');
  genuiArr(el.children).forEach(function(cid) {
    var node = genuiRenderNode(String(cid), ctx, inh, depth + 1);
    if (node) wrap.appendChild(node);
  });
  return wrap;
}
function genuiField(p, name, control, cls) {
  var wrap = genuiEl('label', 'genui-field' + (cls ? ' ' + cls : ''));
  wrap.appendChild(genuiEl('span', 'genui-label', genuiStr(p.label) || name));
  wrap.appendChild(control);
  return wrap;
}
function genuiGroup(p, name, group) {
  var wrap = genuiEl('div', 'genui-field');
  wrap.appendChild(genuiEl('span', 'genui-label', genuiStr(p.label) || name));
  wrap.appendChild(group);
  return wrap;
}
function genuiControl(ctx, control) { ctx.controls.push(control); return control; }

// ── SVG charts ──
function genuiSvg(tag, attrs, text) {
  var e = document.createElementNS(GENUI_SVG_NS, tag);
  if (attrs) for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, String(attrs[k]));
  if (text !== undefined && text !== null) e.textContent = String(text);
  return e;
}
function genuiTicks(lo, hi, n) {
  if (hi <= lo) hi = lo + 1;
  var raw = (hi - lo) / n, mag = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10)), norm = raw / mag;
  var step = (norm >= 5 ? 5 : norm >= 2 ? 2 : 1) * mag;
  var out = [], v = Math.ceil(lo / step) * step;
  for (; v <= hi + step / 1000 && out.length < 20; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}
function genuiChartFrame(p, cls) {
  var wrap = genuiEl('div', 'genui-chart ' + cls);
  if (p.title) wrap.appendChild(genuiEl('div', 'genui-chart-title', p.title));
  return wrap;
}
function genuiLegend(items) {
  var leg = genuiEl('div', 'genui-legend');
  items.forEach(function(it, i) {
    var item = genuiEl('span', 'genui-legend-item');
    var sw = genuiEl('span', 'genui-legend-swatch');
    sw.style.background = GENUI_PALETTE[i % GENUI_PALETTE.length];
    item.appendChild(sw);
    item.appendChild(genuiEl('span', '', it));
    leg.appendChild(item);
  });
  return leg;
}
/** Axes and grid for a cartesian chart; `g` is the plot rectangle. */
function genuiAxes(svg, g, lo, hi, labels, yLabel) {
  genuiTicks(lo, hi, 4).forEach(function(t) {
    var y = g.y0 + g.h - (t - lo) / (hi - lo) * g.h;
    svg.appendChild(genuiSvg('line', { x1: g.x0, x2: g.x0 + g.w, y1: genuiR2(y), y2: genuiR2(y), stroke: '#333', 'stroke-width': 1 }));
    svg.appendChild(genuiSvg('text', { x: g.x0 - 6, y: genuiR2(y + 3), 'text-anchor': 'end', 'font-size': 10, fill: '#808080' }, genuiFmtNum(t)));
  });
  svg.appendChild(genuiSvg('line', { x1: g.x0, x2: g.x0 + g.w, y1: g.y0 + g.h, y2: g.y0 + g.h, stroke: '#444', 'stroke-width': 1 }));
  labels.forEach(function(lab, i) {
    var x = g.x0 + (i + 0.5) * g.w / labels.length;
    svg.appendChild(genuiSvg('text', { x: genuiR2(x), y: g.y0 + g.h + 14, 'text-anchor': 'middle', 'font-size': 10, fill: '#808080' }, genuiTrunc(lab, 10)));
  });
  if (yLabel) {
    var ym = genuiR2(g.y0 + g.h / 2);
    svg.appendChild(genuiSvg('text', { x: 11, y: ym, 'text-anchor': 'middle', 'font-size': 10, fill: '#808080', transform: 'rotate(-90 11 ' + ym + ')' }, genuiTrunc(yLabel, 24)));
  }
}
function genuiPlotRect(p) {
  var W = 420, H = 220, x0 = p.yLabel ? 54 : 42, y0 = 10;
  return { W: W, H: H, x0: x0, y0: y0, w: W - x0 - 12, h: H - y0 - 30 };
}

