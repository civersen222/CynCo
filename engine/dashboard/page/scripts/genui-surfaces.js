/**
 * Draw `spec` into `surfaceEl`. `ctx` carries the surface's state between
 * renders ({ state, wordsShown, partial, surfaceId }); input values survive a
 * re-render by name. Returns the ctx. Unknown types draw a muted box: the
 * engine already replaced them for live frames, a stored transcript may still
 * hold one.
 */
function renderUiSpec(spec, surfaceEl, ctx) {
  ctx = ctx || {};
  if (!ctx.state) ctx.state = {};
  if (!ctx.wordsShown) ctx.wordsShown = {};
  ctx.partial = !!ctx.partial;
  ctx.spec = spec && typeof spec === 'object' && spec.elements && typeof spec.elements === 'object' ? spec : { root: '', elements: {} };
  ctx.controls = [];
  ctx.refreshers = [];
  ctx.seen = {};
  ctx.drawn = 0;
  ctx.draft = {};
  if (!ctx.loadedImages) ctx.loadedImages = {};
  ctx.surfaceId = ctx.surfaceId || surfaceEl.getAttribute('data-surface') || '';
  surfaceEl.__genui = ctx;
  if (ctx.surfaceId) genuiSurfaces[ctx.surfaceId] = surfaceEl;
  genuiClear(surfaceEl);
  var body = genuiEl('div', 'genui-body');
  var rootId = ctx.spec.root === undefined || ctx.spec.root === null ? '' : String(ctx.spec.root);
  var root = rootId ? genuiRenderNode(rootId, ctx, { formAction: null }, 0) : null;
  body.appendChild(root || genuiUnknown(rootId || undefined, 'nothing to draw'));
  surfaceEl.appendChild(body);
  genuiRefresh(ctx);
  genuiSetPartial(surfaceEl, ctx.partial);
  return ctx;
}

/** Partial: every control disabled and the surface marked; final: enabled. */
function genuiSetPartial(surfaceEl, partial) {
  genuiToggleClass(surfaceEl, 'genui-partial', !!partial);
  var ctx = surfaceEl.__genui;
  if (!ctx) return;
  ctx.partial = !!partial;
  for (var i = 0; i < (ctx.controls || []).length; i++) ctx.controls[i].disabled = !!partial;
}

/** A terminal frame with no spec: keep what was drawn, muted, drop its controls, show the reason; a promised picture says it was not made. */
function genuiWithdraw(surfaceEl, reason) {
  var ctx = surfaceEl.__genui;
  if (ctx) {
    for (var i = 0; i < (ctx.controls || []).length; i++) {
      var c = ctx.controls[i];
      if (c.parentNode) c.parentNode.removeChild(c);
    }
    ctx.controls = [];
    ctx.refreshers = [];
    ctx.partial = false;
  }
  genuiToggleClass(surfaceEl, 'genui-partial', false);
  genuiToggleClass(surfaceEl, 'genui-withdrawn', true);
  // No final frame follows a withdrawal, so a picture a partial frame promised will never come.
  var figs = surfaceEl.querySelectorAll('figure.genui-image-gen');
  for (var j = 0; j < figs.length; j++) {
    var g = figs[j].__genuiImage;
    if (!g || !g.pending) continue;
    g.pending = false;
    g.note = (g.alt ? g.alt + ' — ' : '') + 'picture not generated (the card was not finished)';
    g.named = !!g.alt;
    genuiFillImage(figs[j]);
  }
  var old = surfaceEl.querySelector('.genui-withdrawn-note');
  if (old && old.parentNode) old.parentNode.removeChild(old);
  surfaceEl.appendChild(genuiEl('div', 'genui-withdrawn-note', 'UI withdrawn' + (reason ? ' — ' + genuiStr(reason) : '')));
}

/** The final frame's `errors`: a muted "n issues" toggle that lists them (the model saw the same list). */
function genuiIssues(errors) {
  var box = genuiEl('div', 'genui-issues');
  var btn = genuiEl('button', 'genui-issues-btn', errors.length + (errors.length === 1 ? ' issue' : ' issues'));
  btn.type = 'button';
  var list = genuiEl('ul', 'genui-issues-list genui-hidden');
  errors.forEach(function(e) { list.appendChild(genuiEl('li', '', genuiStr(e))); });
  btn.addEventListener('click', function() { genuiToggleClass(list, 'genui-hidden'); });
  box.appendChild(btn);
  box.appendChild(list);
  return box;
}

/** Put the surface right after its RenderUI tool row (and that row's detail) when the row exists, else at the end. */
function genuiPlaceSurface(el, toolId, surfaceId, msgs) {
  var rowId = genuiToolRows[toolId];
  var row = rowId ? msgs.querySelector('.chat-tool[data-id="' + genuiCssId(rowId) + '"]') : null;
  var detail = rowId ? document.getElementById(rowId + '-detail') : null;
  if (row && row.children && row.children[2]) row.children[2].textContent = 'surface ' + surfaceId;
  // The row stands in a folded line of steps: the view goes under that line.
  var anchor = detail || row;
  while (anchor && anchor.parentNode !== msgs) anchor = anchor.parentNode;
  if (anchor) {
    if (anchor.nextSibling !== el) msgs.insertBefore(el, anchor.nextSibling);
  } else if (el.parentNode !== msgs) {
    msgs.appendChild(el);
  }
}

/**
 * The `ui.render` arm (design A1/A2). Partial frames key on toolId. A final
 * frame whose surfaceId names a surface from an EARLIER call renders into
 * that element (input state kept by name) and drops this call's transient
 * element; otherwise the transient element is relabelled. `spec: null`
 * withdraws the surface with the first error as the reason.
 */
function upsertSurface(event) {
  var msgs = document.getElementById('chatMessages');
  if (!msgs || !event) return null;
  var toolId = genuiStr(event.toolId);
  var surfaceId = genuiStr(event.surfaceId) || toolId;
  var partial = !!event.partial;
  var byTool = toolId ? msgs.querySelector('.genui-surface[data-tool-id="' + genuiCssId(toolId) + '"]') : null;
  var el = byTool;
  if (!partial && event.spec) {
    // Only a frame with something to draw takes over an earlier surface of
    // that name; a failed call must not withdraw a working one.
    var older = msgs.querySelector('.genui-surface[data-surface="' + genuiCssId(surfaceId) + '"]');
    if (older && older !== byTool) {
      if (byTool && byTool.parentNode) byTool.parentNode.removeChild(byTool);
      el = older;
    }
  }
  if (!el) {
    el = genuiEl('div', 'genui-surface');
    el.__genui = { state: {}, wordsShown: {} };
  }
  var prevId = el.getAttribute('data-surface');
  if (prevId && prevId !== surfaceId && genuiSurfaces[prevId] === el) delete genuiSurfaces[prevId];
  el.setAttribute('data-tool-id', toolId);
  el.setAttribute('data-surface', surfaceId);
  var ctx = el.__genui || (el.__genui = { state: {}, wordsShown: {} });
  ctx.surfaceId = surfaceId;
  ctx.toolId = toolId;
  ctx.partial = partial;
  genuiSurfaces[surfaceId] = el;
  genuiPlaceSurface(el, toolId, surfaceId, msgs);
  if (event.spec) {
    genuiToggleClass(el, 'genui-withdrawn', false);
    renderUiSpec(event.spec, el, ctx);
    if (!partial && event.errors && event.errors.length) el.appendChild(genuiIssues(event.errors));
  } else {
    genuiWithdraw(el, event.errors && event.errors.length ? event.errors[0] : '');
  }
  if (typeof chatFollow === 'function') chatFollow();
  return el;
}

/** message.complete / session.error: a surface still partial is finalized (its controls enabled). */
function finalizeGenuiSurfaces() {
  var list = document.querySelectorAll('.genui-surface.genui-partial');
  for (var i = 0; i < list.length; i++) genuiSetPartial(list[i], false);
}

/**
 * A Button (or an actionable List item) click: `ui.action` with the surface's
 * current input values, echoed in the pane as the user's click (design A9).
 */
function sendUiAction(surfaceId, action, label, context, userMessage) {
  if (!ws || ws.readyState !== 1) { appendChatMsg('system', 'Not connected to the engine — the click was not sent.'); return false; }
  // A click is a user turn (handleUiAction) on the surfaces still drawn after
  // a reconnect; until the connect settles which chat the engine holds it
  // could land in the coding session, like a typed message.
  if (projectChatUnsettled()) return false;
  var el = genuiSurfaces[surfaceId];
  var ctx = el && el.__genui;
  // The socket's bounds (commandSchema.ts): short ids, 2,000-char text, 8 KB objects.
  var frame = { type: 'ui.action', surfaceId: genuiActionId(surfaceId), action: genuiActionId(action || 'submit') };
  if (label) frame.label = genuiStr(label).slice(0, 2000);
  if (context && typeof context === 'object' && JSON.stringify(context).length <= 8192) frame.context = context;
  frame.state = ctx ? genuiInputState(ctx) : {};
  if (JSON.stringify(frame.state).length > 8192) {
    appendChatMsg('system', 'The values on this surface are over 8 KB, too long to send with a click — shorten them and click again.');
    return false;
  }
  if (userMessage) frame.userMessage = genuiStr(userMessage).slice(0, 2000);
  ws.send(JSON.stringify(frame));
  if (typeof clearChatCitations === 'function') clearChatCitations();
  appendChatMsg('action', userMessage ? genuiStr(userMessage) : '▶ ' + (genuiStr(label) || frame.action));
  if (typeof chatTurnOpens === 'function') { chatToEnd(); chatTurnOpens(); }
  return true;
}

// ── end generative UI ────────────────────────────────────────

