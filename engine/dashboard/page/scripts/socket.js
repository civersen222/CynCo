// ── WebSocket ────────────────────────────────────────────────

let ws = null;
let reconnectDelay = 1000;
let reconnectTimer = null;
let sessionTimer = null;
let standaloneTimeout = null;

/**
 * The socket's address for the page at `loc`: wss behind the HTTPS name
 * (`tailscale serve`), ws on the desk and on the plain tailnet address.
 * `loc.host` carries the port only when the page has one, so the https name
 * does not get a dangling colon. The token rides in the query string because a
 * browser cannot set headers on a WebSocket handshake; everywhere else it is an
 * Authorization header, added by the fetch wrapper the server injects.
 */
function wsUrl(loc, token, query) {
  return (loc.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + loc.host + '/ws?token=' + encodeURIComponent(token || '') + (query || '');
}

/**
 * One message from the engine. Text that is not JSON is no message and is ignored. An error the page's own code
 * throws while it handles a message or redraws is said in the console, with the message's type, and the page goes
 * on with the next one. Until 2026-12-30 one empty catch took both, so a handler that was broken showed nowhere:
 * not in the console, not in the preview's count of page errors, not in the look check.
 */
function onSocketMessage(data) {
  var event;
  try { event = JSON.parse(data); } catch (e) { return; }
  try {
    if (typeof replayAccept === 'function') {
      replayTouch();
      if (event.type === 'replay.state') { onReplayState(event); return; }
      // A numbered frame at or before the cursor has been drawn already.
      if (!replayAccept(replayCursor, event)) return;
    }
    handleEvent(event);
    render();
  } catch (e) {
    console.error('[page] the page\'s own code failed on a ' + (event && event.type) + ' message from the engine: ' + (e && e.message ? e.message : e));
  }
}

function connectWS() {
  // A page that was connected before also says how far it got, and the engine
  // sends what it missed before any live frame (engine/dashboard/replay.ts).
  ws = new WebSocket(wsUrl(location, window.__CYNCO_TOKEN, typeof replayQuery === 'function' ? replayQuery(replayCursor) : ''));

  ws.onopen = function() {
    state.connected = true;
    reconnectDelay = 1000;
    document.getElementById('reconnectBanner').classList.remove('visible');
    if (typeof wakeOnOpen === 'function') wakeOnOpen();
    // The run state (/api/session, below) settles only once the missed frames
    // have been applied: a turn that ended meanwhile ends from its own frames.
    if (typeof replayOnOpen === 'function') replayOnOpen();
    // Which chat the engine holds is unknown until its on-connect project.opened
    // frame or /api/session says. A pane showing a project chat sends nothing
    // until then: a restarted engine holds none, and a user.message sent to it
    // with no cwd is a coding turn (reconcileProjectBinding).
    projectsState.connectSeq++;
    projectsState.reconciled = !projectsState.active;
    projectsState.rebind = null;
    // Proactively check for active session on every connect (handles reload + late connect)
    if (typeof applyRemoteLayout === 'function') applyRemoteLayout();
    fetchSessionState();
    if (typeof loadNotices === 'function') loadNotices();
    // A picture that finished while the socket was down sent its ui.image to nobody.
    genuiRecheckImages();
    render();
  };

  ws.onclose = function() {
    state.connected = false;
    render();
    document.getElementById('reconnectBanner').classList.add('visible');
    // While CynCo's PC is being woken, the wake reconnects when it answers ("Waking the PC", below).
    if (typeof wakeState !== 'undefined' && wakeState.waking) return;
    reconnectTimer = setTimeout(connectWS, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 30000);
    // A revoked device's socket closes and would retry forever: one HTTP ask,
    // whose 401 sends this page back to pair (the injected fetch wrapper).
    if (window.__CYNCO_REMOTE) fetch('/api/session').catch(function() {});
    // A phone's page in view whose PC went to sleep: woken now, not found asleep at the next send.
    if (typeof wakeIfAsleep === 'function' && document.visibilityState === 'visible') wakeIfAsleep(false);
  };

  ws.onerror = function() {
    // onclose will fire after this
  };

  ws.onmessage = function(evt) {
    if (typeof wakeState !== 'undefined') wakeState.lastFrameAt = Date.now();
    onSocketMessage(evt.data);
  };
}

