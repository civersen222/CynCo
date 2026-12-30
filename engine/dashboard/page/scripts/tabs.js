function switchTab(name) {
  var tabs = document.querySelectorAll('.tab-content');
  var btns = document.querySelectorAll('.tab-bar > .tab-btn');
  for (var i = 0; i < tabs.length; i++) tabs[i].classList.remove('active');
  for (var i = 0; i < btns.length; i++) btns[i].classList.remove('active');
  var el = document.getElementById('tab-' + name);
  if (el) el.classList.add('active');
  for (var i = 0; i < btns.length; i++) {
    if (btns[i].textContent.trim().toLowerCase() === name) btns[i].classList.add('active');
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
    if (!ph) location.hash = '#projects';
    else if (ph.chat !== undefined) location.hash = '#projects/' + encodeURIComponent(ph.slug);
    else projectsRoute();
  }
}
window.addEventListener('resize', drawSparkline);
if (location.hash === '#missions') switchTab('missions');

