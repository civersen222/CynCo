// ── Showing a screen ──────────────────────────────────────
/** Show the screen called `name`: found, with its row in the menu, by `data-screen`, never by what they say. */
function switchTab(name) {
  var tabs = document.querySelectorAll('.tab-content');
  var rows = document.querySelectorAll('.nav');
  for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle('active', tabs[i].getAttribute('data-screen') === name);
  for (var i = 0; i < rows.length; i++) {
    var here = rows[i].getAttribute('data-screen') === name;
    rows[i].classList.toggle('active', here);
    if (here) rows[i].setAttribute('aria-current', 'page'); else rows[i].removeAttribute('aria-current');
  }
  if (name === 'brain') drawSparkline();
  if (name === 'away') loadAway();
  if (name === 'notices') loadNotices();
  if (name === 'learning') loadLearning();
  if (name === 'missions') startMissionsPoll();
  else stopMissionsPoll();
  if (name === 'windows') startWindowsPoll();
  else stopWindowsPoll();
  if (name === 'config') { startPairingCodePoll(); loadModels(); }
  else stopPairingCodePoll();
  if (name === 'projects' && !projectsState.routing) {
    // A chat hash would re-open the chat and bounce back to the Chat tab, so
    // the Projects tab lands on that chat's project instead.
    var ph = parseProjectsHash();
    if (!ph) goAddress('#projects');
    else if (ph.chat !== undefined) goAddress('#projects/' + encodeURIComponent(ph.slug));
    else { goAddress(location.hash); projectsRoute(); }
  }
  frameShows(name);
}
window.addEventListener('resize', drawSparkline);

