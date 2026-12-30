// ── Config → Phone access: the pairing code, the phone URL, the paired devices ──
// Two reads. The code and where the phone connects are the read token's, on this PC
// and nowhere else (GET /api/phone/code): the code grants what this page already
// holds, and the owner should not need the engine log to pair a phone. The devices,
// a new code and a revocation are management (the fetch wrapper asks for the token
// on 403).

function loadPairingCode() {
  // The panel is hidden on a phone and the engine refuses one; asking would only be a refusal.
  if (window.__CYNCO_REMOTE) return;
  fetch('/api/phone/code')
    .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function(data) { renderPairingCode(data, null); })
    .catch(function(err) { renderPairingCode(null, err.message); });
}

// A code is single-use: the engine replaces it when a phone pairs. A page left on the
// Config tab would go on showing the used one, and typing it counts as a wrong code.
var pairingCodeTimer = null;
function startPairingCodePoll() {
  stopPairingCodePoll();
  if (window.__CYNCO_REMOTE) return;
  loadPairingCode();
  pairingCodeTimer = setInterval(loadPairingCode, 10000);
}
function stopPairingCodePoll() {
  if (pairingCodeTimer) { clearInterval(pairingCodeTimer); pairingCodeTimer = null; }
}

/** The code and the addresses in words, one row each. Both reads carry these four fields. */
function pairingRows(data) {
  var rows = [{ k: 'Pairing code', v: data.lockedForMs > 0
    ? 'locked for ' + Math.ceil(data.lockedForMs / 60000) + ' min after wrong codes'
    : String(data.code) + '   (single-use)' }];
  var extras = (data.listeners || []).filter(function(l) { return !l.primary; });
  if (!extras.length) rows.push({ k: 'Phone URL', v: 'none. Set LOCALCODE_DASHBOARD_HOST=127.0.0.1,<your Tailscale IP> and restart the engine.' });
  for (var i = 0; i < extras.length; i++) {
    rows.push({ k: 'Phone URL', v: 'http://' + extras[i].host + ':' + extras[i].port + (extras[i].bound ? '' : '   (not bound: is Tailscale up?)') });
  }
  // The listener `tailscale serve` forwards to for the https name (README, Phone access → HTTPS).
  if (data.proxy) {
    rows.push({ k: 'HTTPS proxy target', v: 'http://' + data.proxy.host + ':' + data.proxy.port +
      (data.proxy.bound ? '   (tailscale serve points here; every client on it must be paired)' : '   (not bound: is another process on that port?)') });
  }
  return rows;
}

/** Set with textContent, as everything in this panel is. */
function renderPairingCode(data, error) {
  var box = document.getElementById('phoneCode');
  if (!box) return;
  while (box.firstChild) box.removeChild(box.firstChild);
  var rows = data ? pairingRows(data) : [{ k: 'Pairing code', v: 'unavailable: ' + (error || 'no answer') }];
  for (var i = 0; i < rows.length; i++) {
    var r = document.createElement('div'); r.className = 'access-row';
    var k = document.createElement('span'); k.className = 'access-k'; k.textContent = rows[i].k;
    var v = document.createElement('span'); v.className = 'access-v code'; v.textContent = rows[i].v;
    r.appendChild(k); r.appendChild(v); box.appendChild(r);
  }
}

function loadPhoneAccess() {
  fetch('/api/phone')
    .then(function(r) { if (!r.ok) throw new Error(r.status === 403 ? 'management token required' : 'HTTP ' + r.status); return r.json(); })
    .then(function(data) { renderPhoneAccess(data, null); })
    .catch(function(err) { renderPhoneAccess(null, err.message); });
}

function rotatePairingCode() {
  fetch('/api/phone/rotate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    .then(function() { loadPhoneAccess(); }).catch(function(err) { renderPhoneAccess(null, err.message); });
}

function revokePhone(name) {
  if (!window.confirm('Revoke ' + name + '? Its page stops working at once.')) return;
  fetch('/api/phone/revoke', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name }) })
    .then(function(r) { return r.json().then(function(j) { return { ok: r.ok, body: j }; }); })
    .then(function(res) {
      loadPhoneAccess();
      // A revoke the engine could not write to disk is said, not swallowed.
      if (!res.ok && res.body && res.body.error) window.alert('Revoke: ' + res.body.error);
    })
    .catch(function(err) { renderPhoneAccess(null, err.message); });
}

/** Everything is set with textContent: device labels are typed on the phone and are data, not markup. */
function renderPhoneAccess(data, error) {
  var body = document.getElementById('phoneBody');
  if (!body) return;
  while (body.firstChild) body.removeChild(body.firstChild);
  var rotate = document.getElementById('phoneRotate');
  function row(label, value) {
    var r = document.createElement('div'); r.className = 'access-row';
    var k = document.createElement('span'); k.className = 'access-k'; k.textContent = label;
    var v = document.createElement('span'); v.className = 'access-v'; v.textContent = value;
    r.appendChild(k); r.appendChild(v); body.appendChild(r);
    return r;
  }
  if (!data) {
    if (rotate) rotate.style.display = 'none';
    row('Unavailable', error || 'no answer');
    return;
  }
  if (rotate) rotate.style.display = '';
  // The management read carries the code too: after "New code" this is what shows the new one.
  renderPairingCode(data, null);
  row('Last phone request', data.lastRemoteRequestAt
    ? new Date(data.lastRemoteRequestAt).toLocaleString()
    : 'none yet. If the phone cannot connect: Tailscale on the phone, then Windows Firewall for bun.exe.');
  var devs = data.devices || [];
  if (!devs.length) row('Paired devices', 'none');
  for (var j = 0; j < devs.length; j++) {
    (function(d) {
      var r = row(d.label || d.name, phoneDeviceLine(d, Date.now()));
      var b = document.createElement('button'); b.className = 'btn'; b.textContent = 'Revoke';
      b.onclick = function() { revokePhone(d.name); };
      r.appendChild(b);
    })(devs[j]);
  }
  if (devs.length) {
    var all = row('All devices', 'A device unseen for ' + (data.idleExpiryDays || 30) + ' days is forgotten on its own.');
    var ba = document.createElement('button'); ba.className = 'btn'; ba.textContent = 'Revoke all';
    ba.onclick = function() { revokeAllPhones(devs.length); };
    all.appendChild(ba);
  }
}

/**
 * One paired device in words: its record name, when it paired, when a request
 * last came from it, and how long it has before it is forgotten if nothing
 * does. `now` is passed in so the wording can be pinned by a test.
 */
function phoneDeviceLine(d, now) {
  var parts = [d.name];
  if (d.createdAt) parts.push('paired ' + new Date(d.createdAt).toLocaleDateString());
  var seen = d.lastSeenAt ? Date.parse(d.lastSeenAt) : NaN;
  if (isNaN(seen)) {
    parts.push('not seen since last-seen was recorded');
  } else {
    var min = Math.floor((now - seen) / 60000);
    parts.push('seen ' + (min < 5 ? 'just now'
      : min < 60 ? min + ' min ago'
      : min < 1440 ? Math.floor(min / 60) + ' h ago'
      : Math.floor(min / 1440) + ' day' + (min < 2880 ? '' : 's') + ' ago'));
  }
  var exp = d.expiresAt ? Date.parse(d.expiresAt) : NaN;
  if (!isNaN(exp)) {
    var days = Math.floor((exp - now) / 86400000);
    parts.push('expires ' + (days < 1 ? 'today' : 'in ' + days + ' day' + (days === 1 ? '' : 's')) + ' if unused');
  }
  return parts.join('   ');
}

function revokeAllPhones(count) {
  if (!window.confirm('Revoke all ' + count + ' paired device' + (count === 1 ? '' : 's') + '? Every phone page stops working at once and must pair again with a new code.')) return;
  fetch('/api/phone/revoke-all', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    .then(function(r) { return r.json().then(function(j) { return { ok: r.ok, body: j }; }); })
    .then(function(res) {
      loadPhoneAccess();
      if (!res.ok && res.body && res.body.error) window.alert('Revoke all: ' + res.body.error);
    })
    .catch(function(err) { renderPhoneAccess(null, err.message); });
}

