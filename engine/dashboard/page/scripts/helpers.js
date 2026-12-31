// ── Helpers ──────────────────────────────────────────────────

function formatTime(d) {
  return String(d.getHours()).padStart(2, '0') + ':' +
         String(d.getMinutes()).padStart(2, '0') + ':' +
         String(d.getSeconds()).padStart(2, '0');
}

/** Call `fn` when the media query list `list` changes. A browser from before its addEventListener has addListener; one with neither does not follow a change. */
function onMediaChange(list, fn) {
  if (list.addEventListener) list.addEventListener('change', fn);
  else if (list.addListener) list.addListener(fn);
}

function escHtml(s) {
  if (!s) return '';
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escAttr(s) {
  return escHtml(s).replace(/'/g, '&#39;');
}

