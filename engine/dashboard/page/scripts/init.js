// ── Init ─────────────────────────────────────────────────────

setupSliders();
fetchParams();
renderPredictions();
connectWS();
// The Missions panel (the outcome ledger): once per page, not per reconnect.
wireMissionHistory();
startSessionTimer();
brainViz.init();
// A phone's screen lock suspends the socket; on wake, reconnect now rather than
// at the end of the backoff (up to 30 s). CLOSED only: a CONNECTING socket is left alone.
// A phone's page with a doorman asks the PC first and wakes it if it sleeps ("Waking the PC").
document.addEventListener('visibilitychange', function() {
  if (document.visibilityState !== 'visible') return;
  if (wakeConfigured()) { wakeIfAsleep(true); return; }
  if (ws && ws.readyState === 3) { clearTimeout(reconnectTimer); reconnectDelay = 1000; connectWS(); }
});
// The page that answers a phone while the PC sleeps (engine/dashboard/wake.ts), and its way back in:
// `?direct=1` is dropped from the address, so a later reload goes through the worker again.
registerWakeWorker(navigator, location, window.__CYNCO_REMOTE, window.__CYNCO_WAKE_URL, typeof caches !== 'undefined' ? caches : null);
if (/[?&]direct=1(&|$)/.test(location.search)) history.replaceState(null, '', location.pathname + location.hash);
if (window.__CYNCO_REMOTE) { var phonePanelEl = document.getElementById('phonePanel'); if (phonePanelEl) phonePanelEl.style.display = 'none'; }
// On a touch-only device Enter inserts a newline; say so where the desk's hint said the opposite.
if (chatEnterInsertsNewline()) { var chatInputEl = document.getElementById('chatInput'); if (chatInputEl) chatInputEl.placeholder = 'Type a message... (/plan, /tdd, /debug for workflows)' + String.fromCharCode(10) + String.fromCharCode(10) + 'The Send button sends'; }

// Enter standalone mode after 2 seconds if no session arrives
standaloneTimeout = setTimeout(function() {
  if (!state.sessionActive) enterStandaloneMode();
}, 2000);
