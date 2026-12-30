// ── Missions (the outcome ledger, GET /api/mission-history) ──
// Pure string builders over the endpoint's rows; every value off disk goes
// through escHtml. Lifted by engine/__tests__/dashboard/missionHistoryView.test.ts.
function missionDurationText(s) {
  if (typeof s !== 'number' || !isFinite(s) || s < 0) return '—';
  var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  if (h) return h + 'h ' + m + 'm';
  if (m) return m + 'm ' + sec + 's';
  return sec + 's';
}
// Local time, minutes: when a mission was dispatched, as the owner reads a clock.
function missionWhenText(iso) {
  if (!iso) return '—';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  var two = function(n) { return String(n).padStart(2, '0'); };
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
}
function missionFileName(p) {
  if (!p) return '—';
  var parts = String(p).split(/[\\/]/);
  return parts[parts.length - 1] || String(p);
}
function missionVerifiedHtml(v) {
  if (v === true) return '<span class="mh-ok">verified</span>';
  if (v === false) return '<span class="mh-bad">not verified</span>';
  return '<span class="mh-sub">verified —</span>';
}
// A runner campaign links to its block in the Campaign panel; a campaign id with
// no campaign folder (a hand-run series, an authoring run) is named, not linked.
function missionCampaignHtml(m) {
  if (m.campaignLink) {
    return '<a href="#" class="mh-campaign" data-campaign="' + escAttr(m.campaignLink) + '" title="open this campaign in the Campaign panel">' + escHtml(m.campaignId) + '</a>' +
      (m.campaignFrom === 'waves' ? ' <span class="mh-sub">(named by its waves)</span>' : '');
  }
  if (m.campaignId) return escHtml(m.campaignId) + ' <span class="mh-sub">(no campaign folder)</span>';
  return '<span class="mh-sub">no campaign</span>';
}
function missionHistoryRowHtml(m) {
  var range = m.commitRange ? String(m.commitRange.base || '?').slice(0, 7) + '..' + String(m.commitRange.head || '?').slice(0, 7) : '—';
  var gp = m.graderProbes
    ? (m.graderProbes.probes != null ? m.graderProbes.probes : '?') + ' of ' + (m.graderProbes.total != null ? m.graderProbes.total : '?')
    : '—';
  var check = m.check ? 'check <code>' + escHtml(m.check.command || '?') + '</code> → ' + escHtml(m.check.result) : 'no check';
  return '<div class="mh-row" data-mission="' + escAttr(m.missionId) + '">' +
    '<div><span class="mh-id">' + escHtml(m.missionId) + '</span> · ' + missionCampaignHtml(m) + ' · ' + escHtml(m.outcome || '—') + ' · ' +
      missionVerifiedHtml(m.verified) + (m.exitReason ? ' · ' + escHtml(m.exitReason) : '') + '</div>' +
    '<div class="mh-sub">repo ' + escHtml(m.cwd || '—') + ' · brief <span title="' + escAttr(m.briefFile || '') + '">' + escHtml(missionFileName(m.briefFile)) + '</span>' +
      ' · dispatched ' + escHtml(missionWhenText(m.dispatchedAt)) + ' · ran ' + escHtml(missionDurationText(m.durationS)) + '</div>' +
    '<div class="mh-sub">commits ' + escHtml(range) + ' · turns ' + (m.turns != null ? m.turns : '—') + ' · grader probes ' + escHtml(gp) +
      ' · <span title="' + escAttr(m.check ? m.check.tail : '') + '">' + check + '</span> · ledger ' + escHtml(m.ledger) + '</div>' +
    '</div>';
}
// The mission running now (/api/mission): not in the ledger until its driver writes the row.
function missionLiveRowHtml(live) {
  if (!live || !live.active) return '';
  var tools = live.toolCalls != null ? String(live.toolCalls) + (live.maxIterations ? ' of ' + live.maxIterations : '') : '—';
  return '<div class="mh-row mh-live">' +
    '<div><span class="mh-id">LIVE</span> · marker "' + escHtml(live.marker) + '" ' + (live.markerSeen ? '<span class="mh-ok">seen</span>' : 'not seen yet') + ' · tool calls ' + escHtml(tools) + '</div>' +
    '<div class="mh-sub">repo ' + escHtml(live.cwd) + ' · ' + Number(live.commitsSinceBase || 0) + ' commit(s) since ' + escHtml(String(live.base || '?').slice(0, 7)) +
      (live.gitStale ? ' (git slow, last known)' : '') + ' · ' + (live.checkCmd ? 'check <code>' + escHtml(live.checkCmd) + '</code> at the close' : 'no check') + '</div>' +
    '<div class="mh-sub">reaches the list below when its driver writes the ledger row</div>' +
    '</div>';
}
function missionHistoryHtml(page, live) {
  var out = missionLiveRowHtml(live);
  var rows = (page && page.missions) || [];
  if (!rows.length) out += '<div class="empty-text">No missions in the ledger' + (page && page.campaign ? ' for ' + escHtml(page.campaign === 'none' ? 'no campaign' : page.campaign) : '') + '</div>';
  for (var i = 0; i < rows.length; i++) out += missionHistoryRowHtml(rows[i]);
  var errors = (page && page.errors) || [];
  if (errors.length) out += '<div class="empty-text">' + errors.map(escHtml).join('<br>') + '</div>';
  return out;
}
function missionHistoryRangeText(page) {
  if (!page || !page.total) return '0 missions';
  return (page.offset + 1) + '–' + Math.min(page.offset + page.missions.length, page.total) + ' of ' + page.total;
}
// The campaign filter: every campaign id among the missions with its count; `none` = no campaign.
function missionHistoryFilterHtml(groups, selected) {
  var opts = ['<option value=""' + (!selected ? ' selected' : '') + '>all campaigns</option>'];
  (groups || []).forEach(function(g) {
    var v = g.campaignId === null ? 'none' : g.campaignId;
    opts.push('<option value="' + escAttr(v) + '"' + (selected === v ? ' selected' : '') + '>' +
      escHtml(g.campaignId === null ? 'no campaign' : g.campaignId) + ' (' + g.count + ')</option>');
  });
  return opts.join('');
}
// The Campaign panel's Spec row: which spec file the panel read, and why that one.
function campaignSpecText(spec) {
  var gone = spec && spec.missing ? 'the runner recorded ' + spec.missing + ', which is gone' : '';
  if (!spec || !spec.path) return { text: 'none found', title: gone };
  return { text: spec.path + (spec.from === 'state' ? ' (recorded by the runner)' : ' (CivKings briefs folder: state.json predates the recorded path)'), title: gone };
}

// The Missions panel's state, at page level and wired once (wireMissionHistory,
// called beside connectWS): fetchSessionState runs again on every reconnect,
// and listeners added there would stack. `lastLiveMission` is pollMission's last
// /api/mission answer; `campaignFocus` is the campaign a row's link opened,
// which pollCampaign re-outlines on each rebuild until it lapses.
var lastLiveMission = null;
var campaignFocus = null;
var missionHistory = { offset: 0, limit: 25, campaign: '', page: null };
function focusCampaign(id) {
  campaignFocus = id;
  var el = document.getElementById('campaign-' + id);
  if (el) { el.classList.add('campaign-focus'); el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  setTimeout(function() {
    if (campaignFocus !== id) return;
    campaignFocus = null;
    var again = document.getElementById('campaign-' + id);
    if (again) again.classList.remove('campaign-focus');
  }, 6000);
}
function renderMissionHistory() {
  var list = document.getElementById('missionHistoryList');
  if (!list) return;
  var p = missionHistory.page;
  list.innerHTML = missionHistoryHtml(p, lastLiveMission);
  document.getElementById('missionHistoryRange').textContent = missionHistoryRangeText(p);
  document.getElementById('missionHistoryNewer').disabled = !p || p.offset <= 0;
  document.getElementById('missionHistoryOlder').disabled = !p || p.offset + p.missions.length >= p.total;
  var sel = document.getElementById('missionHistoryFilter');
  if (p && document.activeElement !== sel) sel.innerHTML = missionHistoryFilterHtml(p.groups, missionHistory.campaign);
}
function pollMissionHistory() {
  var q = '?offset=' + missionHistory.offset + '&limit=' + missionHistory.limit +
    (missionHistory.campaign ? '&campaign=' + encodeURIComponent(missionHistory.campaign) : '');
  fetch('/api/mission-history' + q).then(function(r) { return r.json(); }).then(function(page) {
    missionHistory.page = page;
    renderMissionHistory();
  }).catch(function(e) { console.warn('mission history poll failed', e); });
}
// Polled every 30 s (a row reaches the ledger once per mission); the filter and
// the pager ask at once; a campaign link opens that campaign's block.
function wireMissionHistory() {
  document.getElementById('missionHistoryFilter').addEventListener('change', function(ev) {
    missionHistory.campaign = ev.target.value;
    missionHistory.offset = 0;
    pollMissionHistory();
  });
  document.getElementById('missionHistoryNewer').addEventListener('click', function() {
    missionHistory.offset = Math.max(0, missionHistory.offset - missionHistory.limit);
    pollMissionHistory();
  });
  document.getElementById('missionHistoryOlder').addEventListener('click', function() {
    missionHistory.offset += missionHistory.limit;
    pollMissionHistory();
  });
  document.getElementById('missionHistoryList').addEventListener('click', function(ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('.mh-campaign') : null;
    if (!a) return;
    ev.preventDefault();
    var campaign = a.getAttribute('data-campaign');
    // The phone has no Campaign panel to open (it is on the Governance tab): there the link
    // narrows this list to the campaign, which is the same id the filter above it uses.
    if (window.__CYNCO_REMOTE) {
      missionHistory.campaign = campaign;
      missionHistory.offset = 0;
      pollMissionHistory();
      return;
    }
    focusCampaign(campaign);
  });
  pollMissionHistory();
  setInterval(pollMissionHistory, 30000);
}

