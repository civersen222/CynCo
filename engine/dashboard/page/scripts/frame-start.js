// ── Starting the frame: the page's last part, when every other part's values are there ──

window.addEventListener('popstate', onFrameBack);
window.addEventListener('hashchange', addressRoute);
document.addEventListener('keydown', onFrameKey);
document.addEventListener('pointerdown', onFramePress);
// Crossing 900px turns the drawer into the open list and a sheet into a panel: whatever is open closes.
window.matchMedia('(min-width: 900px)').addEventListener('change', function() { closeOverlays(); menuExpanded(); });
if (window.visualViewport) window.visualViewport.addEventListener('resize', fitVisibleArea);
menuExpanded();
startChatView();
openAtAddress();
