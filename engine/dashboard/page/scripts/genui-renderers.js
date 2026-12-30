var GENUI_RENDERERS = {
  // ── Layout ──
  Card: function(el, ctx, id, inh, depth) {
    var p = el.props || {};
    var card = genuiEl('div', 'genui-card');
    if (p.title) card.appendChild(genuiEl('div', 'genui-card-title', p.title));
    if (p.description) card.appendChild(genuiEl('div', 'genui-card-desc', p.description));
    card.appendChild(genuiChildren(el, ctx, id, inh, depth, 'genui-children genui-card-body'));
    return card;
  },
  Stack: function(el, ctx, id, inh, depth) {
    var p = el.props || {};
    var cls = 'genui-stack genui-stack-' + (genuiStr(p.direction) === 'row' ? 'row' : 'column') +
      ' genui-gap-' + (genuiStr(p.gap) || 'md') +
      (p.align ? ' genui-align-' + genuiStr(p.align) : '') +
      (p.justify ? ' genui-justify-' + genuiStr(p.justify) : '') +
      (genuiBool(p.wrap) ? ' genui-wrap' : '');
    return genuiChildren(el, ctx, id, inh, depth, cls);
  },
  Grid: function(el, ctx, id, inh, depth) {
    var p = el.props || {};
    var cols = Math.max(1, Math.min(6, Math.round(genuiNum(p.columns, 2))));
    var grid = genuiChildren(el, ctx, id, inh, depth, 'genui-grid genui-gap-' + (genuiStr(p.gap) || 'md'));
    grid.setAttribute('data-columns', String(cols));
    grid.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
    return grid;
  },
  Section: function(el, ctx, id, inh, depth) {
    var p = el.props || {};
    var collapsible = genuiBool(p.collapsible), open = p.open === undefined || p.open === null ? true : genuiBool(p.open);
    var sec = genuiEl('div', 'genui-section');
    var body = genuiChildren(el, ctx, id, inh, depth, 'genui-children genui-section-body');
    if (collapsible) {
      var key = '__open:' + id;
      var isOpen = genuiInit(ctx, key, open);
      var btn = genuiControl(ctx, genuiEl('button', 'genui-section-toggle'));
      btn.type = 'button';
      var caret = genuiEl('span', 'genui-caret', isOpen ? '▾' : '▸');
      btn.appendChild(caret);
      btn.appendChild(genuiEl('span', 'genui-section-title', genuiStr(p.title)));
      btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      btn.addEventListener('click', function() {
        ctx.state[key] = !ctx.state[key];
        genuiToggleClass(body, 'genui-hidden', !ctx.state[key]);
        caret.textContent = ctx.state[key] ? '▾' : '▸';
        btn.setAttribute('aria-expanded', ctx.state[key] ? 'true' : 'false');
      });
      sec.appendChild(btn);
      genuiToggleClass(body, 'genui-hidden', !isOpen);
    } else {
      sec.appendChild(genuiEl('div', 'genui-section-title', genuiStr(p.title)));
    }
    sec.appendChild(body);
    return sec;
  },
  Tabs: function(el, ctx, id, inh, depth) {
    var p = el.props || {};
    var tabs = genuiArr(p.tabs).map(function(t) {
      if (t && typeof t === 'object') return { label: genuiStr(t.label !== undefined ? t.label : t.value), value: genuiStr(t.value !== undefined ? t.value : t.label) };
      return { label: genuiStr(t), value: genuiStr(t) };
    });
    var key = '__tab:' + id;
    var def = p.value !== undefined && p.value !== null ? genuiStr(p.value) : (tabs.length ? tabs[0].value : '');
    genuiInit(ctx, key, def);
    var wrap = genuiEl('div', 'genui-tabs');
    var strip = genuiEl('div', 'genui-tab-strip');
    var panels = genuiEl('div', 'genui-tab-panels');
    var btns = [], kids = [];
    tabs.forEach(function(t) {
      var b = genuiControl(ctx, genuiEl('button', 'genui-tab', t.label));
      b.type = 'button';
      b.setAttribute('data-tab', t.value);
      b.addEventListener('click', function() { ctx.state[key] = t.value; genuiRefresh(ctx); });
      btns.push(b);
      strip.appendChild(b);
    });
    genuiArr(el.children).forEach(function(cid) {
      var child = ctx.spec.elements[cid];
      var node = genuiRenderNode(String(cid), ctx, inh, depth + 1);
      if (!node) return;
      var tab = child && child.tab !== undefined && child.tab !== null ? genuiStr(child.tab) : (child && child.props && child.props.tab !== undefined ? genuiStr(child.props.tab) : (tabs.length ? tabs[0].value : ''));
      var panel = genuiEl('div', 'genui-tab-panel');
      panel.setAttribute('data-tab', tab);
      panel.appendChild(node);
      panels.appendChild(panel);
      kids.push(panel);
    });
    ctx.refreshers.push(function() {
      // A remembered tab that this render no longer has falls back to the default.
      var active = genuiStr(genuiView(ctx)[key]);
      if (!tabs.some(function(t) { return t.value === active; })) active = def;
      btns.forEach(function(b) { genuiToggleClass(b, 'active', b.getAttribute('data-tab') === active); });
      kids.forEach(function(pn) { genuiToggleClass(pn, 'genui-hidden', pn.getAttribute('data-tab') !== active); });
    });
    wrap.appendChild(strip);
    wrap.appendChild(panels);
    return wrap;
  },
  Separator: function() { return genuiEl('hr', 'genui-sep'); },
  Spacer: function(el) { var p = el.props || {}; return genuiEl('div', 'genui-spacer genui-spacer-' + (genuiStr(p.size) || 'md')); },

  // ── Content ──
  Heading: function(el, ctx, id) {
    var p = el.props || {};
    var level = Math.max(1, Math.min(4, Math.round(genuiNum(p.level, 2))));
    var h = genuiEl('h' + level, 'genui-heading');
    h.innerHTML = genuiRich(escHtml(genuiStr(p.text)), ctx, id);
    return h;
  },
  Text: function(el, ctx, id) {
    var p = el.props || {};
    var para = genuiEl('p', 'genui-text genui-text-' + (genuiStr(p.variant) || 'body'));
    para.innerHTML = genuiRich(mdInline(escHtml(genuiStr(p.text))), ctx, id);
    return para;
  },
  Markdown: function(el, ctx, id) {
    var p = el.props || {};
    var box = genuiEl('div', 'genui-md');
    box.innerHTML = genuiRich(mdToHtml(genuiStr(p.text)), ctx, id);
    return box;
  },
  Code: function(el) {
    var p = el.props || {};
    var box = genuiEl('div', 'genui-code');
    if (p.title) box.appendChild(genuiEl('div', 'genui-code-title', p.title));
    var pre = genuiEl('pre');
    var code = genuiEl('code', p.language ? 'lang-' + genuiStr(p.language).toLowerCase().replace(/[^a-z0-9+#-]/g, '') : '', genuiStr(p.code));
    pre.appendChild(code);
    box.appendChild(pre);
    return box;
  },
  Callout: function(el) {
    var p = el.props || {};
    var type = genuiStr(p.type) || 'info';
    var box = genuiEl('div', 'genui-callout genui-callout-' + type);
    if (p.title) box.appendChild(genuiEl('div', 'genui-callout-title', p.title));
    box.appendChild(genuiEl('div', 'genui-callout-msg', genuiStr(p.message)));
    return box;
  },
  Badge: function(el) {
    var p = el.props || {};
    return genuiEl('span', 'genui-badge genui-badge-' + (genuiStr(p.variant) || 'default'), genuiStr(p.text));
  },
  Tags: function(el) {
    var p = el.props || {};
    var row = genuiEl('div', 'genui-tags');
    genuiStrs(p.items).forEach(function(t) { row.appendChild(genuiEl('span', 'genui-tag', t)); });
    return row;
  },
  Link: function(el) {
    var p = el.props || {};
    var href = safeUrl(p.href);
    if (!href) {
      var bad = genuiEl('span', 'genui-link-bad', genuiStr(p.label) || genuiStr(p.href));
      bad.title = 'link withheld: only http(s) addresses are opened';
      return bad;
    }
    var a = genuiEl('a', 'genui-link', genuiStr(p.label) || href);
    a.href = href;
    a.setAttribute('href', href);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
    return a;
  },
  // A "prompt" is a picture the engine paints (F174): genuiGeneratedImage
  // draws it from the engine's own annotation and never reads `src`. So is
  // a file in the project (a src that was a path): the engine's annotation
  // names it and the path is no longer in props; without an annotation (a
  // partial frame, or no engine annotator) such a src is a placeholder.
  // A remote image is fetched only after a click. The model chose the URL,
  // and a URL can carry anything the model has read (a prompt-injected page
  // asking it to put .env into a query string): loading it unasked would make
  // the dashboard the exfiltration channel. An inline data: image and a URL
  // the user already loaded on this surface draw at once. While the call
  // streams, the URL may be half a host: a neutral placeholder, no button.
  Image: function(el, ctx) {
    var p = el.props || {};
    if (typeof p.prompt === 'string' && p.prompt.trim()) return genuiGeneratedImage(el, ctx);
    if (el.image && typeof el.image === 'object' && !(ctx && ctx.partial)) return genuiGeneratedImage(el, ctx);
    var remote = safeUrl(p.src);
    var inline = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+\/=]+$/.test(genuiStr(p.src)) ? genuiStr(p.src) : '';
    var fig = genuiEl('figure', 'genui-image');
    var alt = genuiStr(p.alt);
    var caption = function() { if (p.caption) fig.appendChild(genuiEl('figcaption', 'genui-image-caption', p.caption)); };
    var placeholder = function() {
      genuiClear(fig);
      fig.appendChild(genuiEl('div', 'genui-image-ph', alt || 'image unavailable'));
      caption();
    };
    var load = function(src) {
      genuiClear(fig);
      var img = genuiEl('img', 'genui-img');
      img.setAttribute('alt', alt);
      img.setAttribute('referrerpolicy', 'no-referrer');
      img.addEventListener('error', placeholder);
      img.setAttribute('src', src);
      fig.appendChild(img);
      caption();
    };
    if (ctx && ctx.partial) {
      fig.appendChild(genuiEl('div', 'genui-image-ph', alt || 'image'));
      caption();
      return fig;
    }
    if (inline) { load(inline); return fig; }
    if (!remote) { placeholder(); return fig; }
    if (ctx && ctx.loadedImages && ctx.loadedImages[remote]) { load(remote); return fig; }
    var host = remote.replace(/^https?:\/\//i, '').split(/[\/?#]/)[0];
    var ph = genuiEl('div', 'genui-image-ph', alt || 'image');
    var btn = genuiEl('button', 'genui-image-load', 'Load image from ' + host);
    btn.type = 'button';
    btn.title = remote;
    if (ctx) genuiControl(ctx, btn);
    btn.addEventListener('click', function() { if (ctx && ctx.loadedImages) ctx.loadedImages[remote] = true; load(remote); });
    ph.appendChild(btn);
    fig.appendChild(ph);
    caption();
    return fig;
  },
  Model3D: function(el, ctx) { return genuiModel3D(el, ctx); },
  // The engine turns a Gallery into a grid of its batch's pictures in the final frame (engine/imagegen/batch.ts);
  // what reaches the page as a Gallery is a frame still streaming, or a chat the engine could not draw it in.
  Gallery: function(el) {
    var p = el.props || {};
    return genuiEl('div', 'genui-text genui-text-muted', 'Pictures of batch ' + genuiTrunc(genuiStr(p.batch), 40) + (p.caption ? ' — ' + genuiTrunc(genuiStr(p.caption), 120) : '') + ' (drawn when the reply is complete)');
  },

  // ── Data display ──
  Table: function(el) {
    var p = el.props || {};
    var cols = genuiStrs(p.columns);
    var wrap = genuiEl('div', 'genui-table-wrap');
    var table = genuiEl('table', 'genui-table');
    if (p.caption) table.appendChild(genuiEl('caption', 'genui-table-caption', p.caption));
    var thead = genuiEl('thead'), hr = genuiEl('tr');
    cols.forEach(function(c) { hr.appendChild(genuiEl('th', '', c)); });
    thead.appendChild(hr);
    table.appendChild(thead);
    var tbody = genuiEl('tbody');
    genuiArr(p.rows).forEach(function(row) {
      var cells = Array.isArray(row) ? row
        : (row && typeof row === 'object' ? cols.map(function(c) { return row[c] !== undefined ? row[c] : row[c.toLowerCase()]; }) : [row]);
      var tr = genuiEl('tr');
      var n = cols.length || cells.length;
      for (var i = 0; i < n; i++) tr.appendChild(genuiEl('td', mdIsNumber(genuiStr(cells[i])) ? 'num' : '', genuiStr(cells[i])));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  },
  List: function(el, ctx) {
    var p = el.props || {};
    var variant = genuiStr(p.variant) || 'bullet';
    var list = genuiEl(variant === 'number' ? 'ol' : 'ul', 'genui-list genui-list-' + variant);
    genuiArr(p.items).forEach(function(item) {
      var it = item && typeof item === 'object' ? item : { title: genuiStr(item) };
      var li = genuiEl('li', 'genui-list-item');
      if (variant === 'check') li.appendChild(genuiEl('span', 'genui-list-check', '✓'));
      var body = genuiEl('span', 'genui-list-body');
      if (it.action) {
        var b = genuiControl(ctx, genuiEl('button', 'genui-list-btn', genuiStr(it.title)));
        b.type = 'button';
        b.addEventListener('click', function() { sendUiAction(ctx.surfaceId, genuiStr(it.action), genuiStr(it.title)); });
        body.appendChild(b);
      } else {
        body.appendChild(genuiEl('span', 'genui-list-title', genuiStr(it.title)));
      }
      if (it.subtitle) body.appendChild(genuiEl('span', 'genui-list-sub', genuiStr(it.subtitle)));
      li.appendChild(body);
      list.appendChild(li);
    });
    return list;
  },
  KeyValue: function(el) {
    var p = el.props || {};
    var box = genuiEl('div', 'genui-kv');
    if (p.title) box.appendChild(genuiEl('div', 'genui-kv-title', p.title));
    genuiArr(p.rows).forEach(function(r) {
      var row = genuiEl('div', 'genui-kv-row');
      var it = r && typeof r === 'object' ? r : { label: genuiStr(r), value: '' };
      row.appendChild(genuiEl('span', 'genui-kv-label', genuiStr(it.label)));
      row.appendChild(genuiEl('span', 'genui-kv-value', genuiStr(it.value)));
      box.appendChild(row);
    });
    return box;
  },
  Metric: function(el) {
    var p = el.props || {};
    var box = genuiEl('div', 'genui-metric');
    box.appendChild(genuiEl('div', 'genui-metric-label', genuiStr(p.label)));
    var val = genuiEl('div', 'genui-metric-value', genuiStr(p.value));
    if (p.unit) val.appendChild(genuiEl('span', 'genui-metric-unit', ' ' + genuiStr(p.unit)));
    box.appendChild(val);
    if (p.change) box.appendChild(genuiEl('div', 'genui-metric-change genui-change-' + (genuiStr(p.changeType) || 'neutral'), genuiStr(p.change)));
    return box;
  },
  Progress: function(el) {
    var p = el.props || {};
    var v = Math.max(0, Math.min(100, genuiNum(p.value, 0)));
    var box = genuiEl('div', 'genui-progress');
    var head = genuiEl('div', 'genui-progress-head');
    head.appendChild(genuiEl('span', 'genui-progress-label', genuiStr(p.label)));
    head.appendChild(genuiEl('span', 'genui-progress-pct', Math.round(v) + '%'));
    box.appendChild(head);
    var bar = genuiEl('div', 'genui-progress-bar');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuenow', String(Math.round(v)));
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    var fill = genuiEl('div', 'genui-progress-fill');
    fill.style.width = v + '%';
    bar.appendChild(fill);
    box.appendChild(bar);
    return box;
  },
  Timeline: function(el) {
    var p = el.props || {};
    var box = genuiEl('div', 'genui-timeline');
    genuiArr(p.items).forEach(function(item) {
      var it = item && typeof item === 'object' ? item : { title: genuiStr(item) };
      var row = genuiEl('div', 'genui-timeline-item');
      row.appendChild(genuiEl('span', 'genui-timeline-dot'));
      var body = genuiEl('div', 'genui-timeline-body');
      var head = genuiEl('div', 'genui-timeline-head');
      head.appendChild(genuiEl('span', 'genui-timeline-title', genuiStr(it.title)));
      if (it.time) head.appendChild(genuiEl('span', 'genui-timeline-time', genuiStr(it.time)));
      body.appendChild(head);
      if (it.details) body.appendChild(genuiEl('div', 'genui-timeline-details', genuiStr(it.details)));
      row.appendChild(body);
      box.appendChild(row);
    });
    return box;
  },
  Steps: function(el) {
    var p = el.props || {};
    var box = genuiEl('div', 'genui-steps');
    genuiArr(p.items).forEach(function(item) {
      var it = item && typeof item === 'object' ? item : { title: genuiStr(item) };
      var status = GENUI_STEP_GLYPHS.hasOwnProperty(genuiStr(it.status)) ? genuiStr(it.status) : 'todo';
      var row = genuiEl('div', 'genui-step genui-step-' + status);
      row.appendChild(genuiEl('span', 'genui-step-glyph', GENUI_STEP_GLYPHS[status]));
      var body = genuiEl('div', 'genui-step-body');
      body.appendChild(genuiEl('div', 'genui-step-title', genuiStr(it.title)));
      if (it.details) body.appendChild(genuiEl('div', 'genui-step-details', genuiStr(it.details)));
      row.appendChild(body);
      box.appendChild(row);
    });
    return box;
  },

  // ── Charts (inline SVG) ──
  BarChart: function(el) {
    var p = el.props || {};
    var labels = genuiStrs(p.labels), series = genuiSeries(p.series), stacked = genuiBool(p.stacked);
    var wrap = genuiChartFrame(p, 'genui-bar');
    if (!labels.length || !series.length) { wrap.appendChild(genuiEl('div', 'genui-unknown', 'no data')); return wrap; }
    var lo = 0, hi = 0, i, j;
    for (i = 0; i < labels.length; i++) {
      var pos = 0, neg = 0;
      for (j = 0; j < series.length; j++) {
        var v = genuiNum(series[j].values[i], 0);
        if (stacked) { if (v >= 0) pos += v; else neg += v; }
        else { if (v > hi) hi = v; if (v < lo) lo = v; }
      }
      if (stacked) { if (pos > hi) hi = pos; if (neg < lo) lo = neg; }
    }
    if (hi <= lo) hi = lo + 1;
    var g = genuiPlotRect(p);
    var svg = genuiSvg('svg', { viewBox: '0 0 ' + g.W + ' ' + g.H, role: 'img', 'class': 'genui-svg' });
    svg.appendChild(genuiSvg('title', null, genuiStr(p.title) || 'bar chart'));
    genuiAxes(svg, g, lo, hi, labels, p.yLabel);
    var sy = function(v) { return g.y0 + g.h - (v - lo) / (hi - lo) * g.h; };
    var groupW = g.w / labels.length, barW = stacked ? groupW * 0.6 : groupW * 0.7 / series.length;
    for (i = 0; i < labels.length; i++) {
      var upTop = 0, downTop = 0;
      for (j = 0; j < series.length; j++) {
        var val = genuiNum(series[j].values[i], 0);
        var x = stacked ? g.x0 + i * groupW + groupW * 0.2 : g.x0 + i * groupW + groupW * 0.15 + j * barW;
        var y1, y2;
        if (stacked) {
          if (val >= 0) { y1 = sy(upTop + val); y2 = sy(upTop); upTop += val; }
          else { y1 = sy(downTop); y2 = sy(downTop + val); downTop += val; }
        } else { y1 = sy(Math.max(val, 0)); y2 = sy(Math.min(val, 0)); }
        var rect = genuiSvg('rect', { x: genuiR2(x), y: genuiR2(Math.min(y1, y2)), width: genuiR2(Math.max(barW - 1, 1)), height: genuiR2(Math.max(Math.abs(y2 - y1), 0.5)), fill: GENUI_PALETTE[j % GENUI_PALETTE.length], rx: 1 });
        rect.appendChild(genuiSvg('title', null, (series[j].name ? series[j].name + ' · ' : '') + labels[i] + ': ' + genuiFmtNum(val)));
        svg.appendChild(rect);
      }
    }
    wrap.appendChild(svg);
    if (series.length > 1) wrap.appendChild(genuiLegend(series.map(function(s, k) { return s.name || ('series ' + (k + 1)); })));
    return wrap;
  },
  LineChart: function(el) {
    var p = el.props || {};
    var labels = genuiStrs(p.labels), series = genuiSeries(p.series), area = genuiBool(p.area);
    var wrap = genuiChartFrame(p, 'genui-line');
    if (!labels.length || !series.length) { wrap.appendChild(genuiEl('div', 'genui-unknown', 'no data')); return wrap; }
    var lo = Infinity, hi = -Infinity;
    series.forEach(function(s) { s.values.forEach(function(v) { if (v < lo) lo = v; if (v > hi) hi = v; }); });
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    if (lo >= 0 && lo <= hi * 0.5) lo = 0;
    if (hi <= lo) hi = lo + 1;
    var g = genuiPlotRect(p);
    var svg = genuiSvg('svg', { viewBox: '0 0 ' + g.W + ' ' + g.H, role: 'img', 'class': 'genui-svg' });
    svg.appendChild(genuiSvg('title', null, genuiStr(p.title) || 'line chart'));
    genuiAxes(svg, g, lo, hi, labels, p.yLabel);
    var n = labels.length;
    var sx = function(i) { return n > 1 ? g.x0 + (i + 0.5) * g.w / n : g.x0 + g.w / 2; };
    var sy = function(v) { return g.y0 + g.h - (v - lo) / (hi - lo) * g.h; };
    series.forEach(function(s, k) {
      var colour = GENUI_PALETTE[k % GENUI_PALETTE.length];
      var pts = [];
      for (var i = 0; i < n; i++) if (s.values[i] !== undefined) pts.push({ x: genuiR2(sx(i)), y: genuiR2(sy(genuiNum(s.values[i], 0))), i: i });
      if (!pts.length) return;
      var points = pts.map(function(q) { return q.x + ',' + q.y; }).join(' ');
      if (area) {
        var base = genuiR2(sy(lo >= 0 ? lo : 0)); // the floor, or the zero line when values go negative
        svg.appendChild(genuiSvg('polygon', { points: pts[0].x + ',' + base + ' ' + points + ' ' + pts[pts.length - 1].x + ',' + base, fill: colour, 'fill-opacity': 0.15, stroke: 'none' }));
      }
      svg.appendChild(genuiSvg('polyline', { points: points, fill: 'none', stroke: colour, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      pts.forEach(function(q) {
        var c = genuiSvg('circle', { cx: q.x, cy: q.y, r: 2.5, fill: colour });
        c.appendChild(genuiSvg('title', null, (s.name ? s.name + ' · ' : '') + labels[q.i] + ': ' + genuiFmtNum(genuiNum(s.values[q.i], 0))));
        svg.appendChild(c);
      });
    });
    wrap.appendChild(svg);
    if (series.length > 1) wrap.appendChild(genuiLegend(series.map(function(s, k) { return s.name || ('series ' + (k + 1)); })));
    return wrap;
  },
  PieChart: function(el) {
    var p = el.props || {};
    var labels = genuiStrs(p.labels), values = genuiNums(p.values), donut = genuiBool(p.donut);
    var wrap = genuiChartFrame(p, 'genui-pie-chart');
    var total = 0;
    values.forEach(function(v) { if (v > 0) total += v; });
    if (!total) { wrap.appendChild(genuiEl('div', 'genui-unknown', 'no data')); return wrap; }
    var W = 200, cx = 100, cy = 100, r = 92, ri = donut ? 52 : 0;
    var row = genuiEl('div', 'genui-pie');
    var svg = genuiSvg('svg', { viewBox: '0 0 ' + W + ' ' + W, role: 'img', 'class': 'genui-svg genui-pie-svg' });
    svg.appendChild(genuiSvg('title', null, genuiStr(p.title) || 'pie chart'));
    var a0 = -Math.PI / 2;
    var legend = [];
    values.forEach(function(v, i) {
      var label = labels[i] !== undefined ? labels[i] : 'slice ' + (i + 1);
      var pct = Math.round(v / total * 1000) / 10;
      legend.push(label + ' — ' + genuiFmtNum(v) + ' (' + pct + '%)');
      if (v <= 0) return;
      var colour = GENUI_PALETTE[i % GENUI_PALETTE.length];
      var mark;
      if (v >= total) {
        mark = donut ? genuiSvg('circle', { cx: cx, cy: cy, r: (r + ri) / 2, fill: 'none', stroke: colour, 'stroke-width': r - ri })
          : genuiSvg('circle', { cx: cx, cy: cy, r: r, fill: colour });
      } else {
        var a1 = a0 + v / total * 2 * Math.PI;
        var large = a1 - a0 > Math.PI ? 1 : 0;
        var x0 = genuiR2(cx + r * Math.cos(a0)), y0 = genuiR2(cy + r * Math.sin(a0));
        var x1 = genuiR2(cx + r * Math.cos(a1)), y1 = genuiR2(cy + r * Math.sin(a1));
        var d;
        if (donut) {
          var xi0 = genuiR2(cx + ri * Math.cos(a0)), yi0 = genuiR2(cy + ri * Math.sin(a0));
          var xi1 = genuiR2(cx + ri * Math.cos(a1)), yi1 = genuiR2(cy + ri * Math.sin(a1));
          d = 'M' + x0 + ' ' + y0 + ' A' + r + ' ' + r + ' 0 ' + large + ' 1 ' + x1 + ' ' + y1 +
            ' L' + xi1 + ' ' + yi1 + ' A' + ri + ' ' + ri + ' 0 ' + large + ' 0 ' + xi0 + ' ' + yi0 + ' Z';
        } else {
          d = 'M' + cx + ' ' + cy + ' L' + x0 + ' ' + y0 + ' A' + r + ' ' + r + ' 0 ' + large + ' 1 ' + x1 + ' ' + y1 + ' Z';
        }
        mark = genuiSvg('path', { d: d, fill: colour, 'class': 'genui-slice' });
        a0 = a1;
      }
      mark.appendChild(genuiSvg('title', null, label + ': ' + genuiFmtNum(v) + ' (' + pct + '%)'));
      svg.appendChild(mark);
    });
    row.appendChild(svg);
    row.appendChild(genuiLegend(legend));
    wrap.appendChild(row);
    return wrap;
  },
  Sparkline: function(el) {
    var p = el.props || {};
    var values = genuiNums(p.values);
    var wrap = genuiEl('span', 'genui-sparkline');
    if (values.length) {
      var W = 120, H = 28, pad = 2, lo = Infinity, hi = -Infinity;
      values.forEach(function(v) { if (v < lo) lo = v; if (v > hi) hi = v; });
      if (hi <= lo) hi = lo + 1;
      var n = values.length;
      var pts = values.map(function(v, i) {
        var x = n > 1 ? pad + i * (W - 2 * pad) / (n - 1) : W / 2;
        var y = pad + (H - 2 * pad) - (v - lo) / (hi - lo) * (H - 2 * pad);
        return genuiR2(x) + ',' + genuiR2(y);
      });
      var svg = genuiSvg('svg', { viewBox: '0 0 ' + W + ' ' + H, width: W, height: H, role: 'img', 'class': 'genui-svg genui-spark-svg' });
      svg.appendChild(genuiSvg('title', null, (genuiStr(p.label) ? genuiStr(p.label) + ': ' : '') + values.map(genuiFmtNum).join(', ')));
      svg.appendChild(genuiSvg('polyline', { points: pts.join(' '), fill: 'none', stroke: GENUI_PALETTE[0], 'stroke-width': 1.5, 'stroke-linejoin': 'round' }));
      var last = pts[pts.length - 1].split(',');
      svg.appendChild(genuiSvg('circle', { cx: last[0], cy: last[1], r: 2, fill: GENUI_PALETTE[0] }));
      wrap.appendChild(svg);
    }
    if (p.label) wrap.appendChild(genuiEl('span', 'genui-sparkline-label', p.label));
    return wrap;
  },

  // ── Coding-agent report ──
  FileChange: function(el) {
    var p = el.props || {};
    var kind = genuiStr(p.kind) || 'modified';
    var box = genuiEl('div', 'genui-filechange genui-filechange-' + kind);
    var head = genuiEl('div', 'genui-filechange-head');
    head.appendChild(genuiEl('span', 'genui-badge genui-filechange-kind', kind));
    head.appendChild(genuiEl('span', 'genui-filechange-path', genuiStr(p.path)));
    var adds = genuiNum(p.additions, NaN), dels = genuiNum(p.deletions, NaN);
    if (isFinite(adds)) head.appendChild(genuiEl('span', 'genui-add', '+' + genuiFmtNum(adds)));
    if (isFinite(dels)) head.appendChild(genuiEl('span', 'genui-del', '-' + genuiFmtNum(dels)));
    box.appendChild(head);
    if (p.summary) box.appendChild(genuiEl('div', 'genui-filechange-summary', p.summary));
    return box;
  },
  Terminal: function(el) {
    var p = el.props || {};
    var box = genuiEl('div', 'genui-terminal');
    var cmd = genuiEl('div', 'genui-terminal-cmd');
    cmd.appendChild(genuiEl('span', 'genui-terminal-prompt', '$ '));
    cmd.appendChild(genuiEl('span', 'genui-terminal-text', genuiStr(p.command)));
    var code = genuiNum(p.exitCode, NaN);
    if (isFinite(code)) cmd.appendChild(genuiEl('span', 'genui-terminal-exit ' + (code === 0 ? 'ok' : 'bad'), 'exit ' + code));
    box.appendChild(cmd);
    if (p.output !== undefined && p.output !== null && genuiStr(p.output) !== '') box.appendChild(genuiEl('pre', 'genui-terminal-out', genuiStr(p.output)));
    return box;
  },
  TestResults: function(el) {
    var p = el.props || {};
    var passed = genuiNum(p.passed, 0), failed = genuiNum(p.failed, 0), skipped = genuiNum(p.skipped, NaN);
    var box = genuiEl('div', 'genui-tests ' + (failed > 0 ? 'genui-tests-bad' : 'genui-tests-ok'));
    var head = genuiEl('div', 'genui-tests-head');
    head.appendChild(genuiEl('span', 'genui-tests-passed', genuiFmtNum(passed) + ' passed'));
    head.appendChild(genuiEl('span', 'genui-tests-failed', genuiFmtNum(failed) + ' failed'));
    if (isFinite(skipped)) head.appendChild(genuiEl('span', 'genui-tests-skipped', genuiFmtNum(skipped) + ' skipped'));
    if (p.runner) head.appendChild(genuiEl('span', 'genui-tests-runner', genuiStr(p.runner)));
    box.appendChild(head);
    var failures = genuiArr(p.failures);
    if (failures.length) {
      var list = genuiEl('ul', 'genui-tests-failures');
      failures.forEach(function(f) {
        var it = f && typeof f === 'object' ? f : { name: genuiStr(f) };
        var li = genuiEl('li');
        li.appendChild(genuiEl('span', 'genui-tests-name', genuiStr(it.name)));
        if (it.message) li.appendChild(genuiEl('span', 'genui-tests-msg', genuiStr(it.message)));
        list.appendChild(li);
      });
      box.appendChild(list);
    }
    return box;
  },

  // ── Forms ──
  Form: function(el, ctx, id, inh, depth) {
    var p = el.props || {};
    var form = genuiEl('div', 'genui-form');
    if (p.title) form.appendChild(genuiEl('div', 'genui-form-title', p.title));
    if (p.description) form.appendChild(genuiEl('div', 'genui-form-desc', p.description));
    form.appendChild(genuiChildren(el, ctx, id, { formAction: genuiStr(p.action) || 'submit' }, depth, 'genui-children genui-form-body'));
    return form;
  },
  Input: function(el, ctx, id) {
    var p = el.props || {}, name = genuiName(p, id);
    var input = genuiControl(ctx, genuiEl('input', 'genui-input'));
    input.type = genuiStr(p.type) || 'text';
    if (p.placeholder) input.placeholder = genuiStr(p.placeholder);
    if (genuiBool(p.required)) input.required = true;
    input.value = genuiStr(genuiInit(ctx, name, p.value !== undefined && p.value !== null ? genuiStr(p.value) : ''));
    input.addEventListener('input', function() { ctx.state[name] = input.value; genuiRefresh(ctx); });
    return genuiField(p, name, input);
  },
  Textarea: function(el, ctx, id) {
    var p = el.props || {}, name = genuiName(p, id);
    var ta = genuiControl(ctx, genuiEl('textarea', 'genui-textarea'));
    ta.rows = Math.max(1, Math.min(20, Math.round(genuiNum(p.rows, 3))));
    if (p.placeholder) ta.placeholder = genuiStr(p.placeholder);
    ta.value = genuiStr(genuiInit(ctx, name, p.value !== undefined && p.value !== null ? genuiStr(p.value) : ''));
    ta.addEventListener('input', function() { ctx.state[name] = ta.value; genuiRefresh(ctx); });
    return genuiField(p, name, ta);
  },
  Select: function(el, ctx, id) {
    var p = el.props || {}, name = genuiName(p, id), opts = genuiOptions(p.options);
    var initial = p.value !== undefined && p.value !== null ? genuiStr(p.value) : (p.placeholder || !opts.length ? '' : opts[0].value);
    var current = genuiStr(genuiInit(ctx, name, initial));
    var sel = genuiControl(ctx, genuiEl('select', 'genui-select'));
    if (p.placeholder) {
      var ph = genuiEl('option', '', genuiStr(p.placeholder));
      ph.value = '';
      ph.disabled = true;
      ph.selected = current === '';
      sel.appendChild(ph);
    }
    opts.forEach(function(o) {
      var opt = genuiEl('option', '', o.label);
      opt.value = o.value;
      opt.selected = o.value === current;
      sel.appendChild(opt);
    });
    sel.value = current;
    sel.addEventListener('change', function() { ctx.state[name] = sel.value; genuiRefresh(ctx); });
    return genuiField(p, name, sel);
  },
  Radio: function(el, ctx, id) {
    var p = el.props || {}, name = genuiName(p, id), opts = genuiOptions(p.options), chips = genuiStr(p.display) === 'chips';
    var current = genuiStr(genuiInit(ctx, name, p.value !== undefined && p.value !== null ? genuiStr(p.value) : ''));
    var group = genuiEl('div', 'genui-choice' + (chips ? ' genui-chips' : ''));
    var items = [];
    var sync = function() { items.forEach(function(it) { genuiToggleClass(it.label, 'on', genuiStr(ctx.state[name]) === it.value); }); };
    opts.forEach(function(o) {
      var lab = genuiEl('label', 'genui-option');
      var r = genuiControl(ctx, genuiEl('input', 'genui-radio'));
      r.type = 'radio';
      r.name = 'genui-' + ctx.surfaceId + '-' + name;
      r.value = o.value;
      r.checked = o.value === current;
      r.addEventListener('change', function() { if (r.checked) { ctx.state[name] = o.value; sync(); genuiRefresh(ctx); } });
      lab.appendChild(r);
      lab.appendChild(genuiEl('span', 'genui-option-text', o.label));
      items.push({ label: lab, value: o.value });
      group.appendChild(lab);
    });
    sync();
    return genuiGroup(p, name, group);
  },
  Checkbox: function(el, ctx, id) {
    var p = el.props || {}, name = genuiName(p, id);
    var lab = genuiEl('label', 'genui-field genui-check');
    var cb = genuiControl(ctx, genuiEl('input', 'genui-checkbox'));
    cb.type = 'checkbox';
    cb.checked = !!genuiInit(ctx, name, genuiBool(p.checked));
    cb.addEventListener('change', function() { ctx.state[name] = !!cb.checked; genuiRefresh(ctx); });
    lab.appendChild(cb);
    lab.appendChild(genuiEl('span', 'genui-option-text', genuiStr(p.label) || name));
    return lab;
  },
  CheckboxGroup: function(el, ctx, id) {
    var p = el.props || {}, name = genuiName(p, id), opts = genuiOptions(p.options), chips = genuiStr(p.display) === 'chips';
    var current = genuiInit(ctx, name, genuiArr(p.value).map(function(v) { return genuiStr(v); }));
    if (!Array.isArray(current)) { current = [genuiStr(current)]; ctx.state[name] = current; }
    var group = genuiEl('div', 'genui-choice' + (chips ? ' genui-chips' : ''));
    var items = [];
    var sync = function() {
      var chosen = [];
      items.forEach(function(it) { if (it.input.checked) chosen.push(it.value); genuiToggleClass(it.label, 'on', !!it.input.checked); });
      ctx.state[name] = chosen;
    };
    opts.forEach(function(o) {
      var lab = genuiEl('label', 'genui-option');
      var cb = genuiControl(ctx, genuiEl('input', 'genui-checkbox'));
      cb.type = 'checkbox';
      cb.value = o.value;
      cb.checked = current.indexOf(o.value) >= 0;
      cb.addEventListener('change', function() { sync(); genuiRefresh(ctx); });
      lab.appendChild(cb);
      lab.appendChild(genuiEl('span', 'genui-option-text', o.label));
      items.push({ input: cb, label: lab, value: o.value });
      group.appendChild(lab);
    });
    items.forEach(function(it) { genuiToggleClass(it.label, 'on', !!it.input.checked); });
    return genuiGroup(p, name, group);
  },
  Switch: function(el, ctx, id) {
    var p = el.props || {}, name = genuiName(p, id);
    var lab = genuiEl('label', 'genui-field genui-switch');
    var cb = genuiControl(ctx, genuiEl('input', 'genui-switch-input'));
    cb.type = 'checkbox';
    cb.setAttribute('role', 'switch');
    cb.checked = !!genuiInit(ctx, name, genuiBool(p.checked));
    var track = genuiEl('span', 'genui-switch-track');
    var sync = function() { genuiToggleClass(track, 'on', !!cb.checked); cb.setAttribute('aria-checked', cb.checked ? 'true' : 'false'); };
    cb.addEventListener('change', function() { ctx.state[name] = !!cb.checked; sync(); genuiRefresh(ctx); });
    sync();
    lab.appendChild(cb);
    lab.appendChild(track);
    lab.appendChild(genuiEl('span', 'genui-option-text', genuiStr(p.label) || name));
    return lab;
  },
  Slider: function(el, ctx, id) {
    var p = el.props || {}, name = genuiName(p, id);
    var min = genuiNum(p.min, 0), max = genuiNum(p.max, 100), step = genuiNum(p.step, 1);
    if (max < min) { var t = max; max = min; min = t; }
    var current = genuiNum(genuiInit(ctx, name, p.value !== undefined && p.value !== null ? genuiNum(p.value, min) : min), min);
    var wrap = genuiEl('label', 'genui-field genui-slider');
    var head = genuiEl('span', 'genui-label');
    head.appendChild(genuiEl('span', '', genuiStr(p.label) || name));
    var val = genuiEl('span', 'genui-slider-val', genuiFmtNum(current));
    head.appendChild(val);
    wrap.appendChild(head);
    var input = genuiControl(ctx, genuiEl('input', 'genui-range'));
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step > 0 ? step : 1);
    input.value = String(current);
    input.addEventListener('input', function() {
      ctx.state[name] = genuiNum(input.value, min);
      val.textContent = genuiFmtNum(ctx.state[name]);
      genuiRefresh(ctx);
    });
    wrap.appendChild(input);
    return wrap;
  },

  // ── Actions ──
  Button: function(el, ctx, id, inh) {
    var p = el.props || {};
    var label = genuiStr(p.label) || genuiStr(p.action) || 'OK';
    var btn = genuiEl('button', 'genui-btn genui-btn-' + (genuiStr(p.variant) || 'secondary'), label);
    btn.type = 'button';
    var action = genuiStr(p.action) || (inh && inh.formAction) || genuiActionId(label);
    var context = p.context && typeof p.context === 'object' && !Array.isArray(p.context) ? p.context : undefined;
    if (genuiBool(p.disabled)) btn.disabled = true; else genuiControl(ctx, btn);
    btn.addEventListener('click', function() { sendUiAction(ctx.surfaceId, action, label, context); });
    return btn;
  },
  ButtonRow: function(el, ctx, id, inh, depth) {
    var p = el.props || {};
    return genuiChildren(el, ctx, id, inh, depth, 'genui-btnrow genui-justify-' + (genuiStr(p.align) || 'start'));
  },
  FollowUps: function(el, ctx) {
    var p = el.props || {};
    var row = genuiEl('div', 'genui-followups');
    genuiStrs(p.items).forEach(function(text) {
      if (!text) return;
      var chip = genuiControl(ctx, genuiEl('button', 'genui-chip', text));
      chip.type = 'button';
      // A chip rides the ui.action queue: a user.message sent while the turn
      // that drew it is still running would be dropped by the busy guard.
      chip.addEventListener('click', function() { sendUiAction(ctx.surfaceId, 'followup', text, undefined, text); });
      row.appendChild(chip);
    });
    return row;
  },
};

