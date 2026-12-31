// ── Brain "thinking" visualization ───────────────────────────
// A stylized brain that crackles with electricity rays while a turn runs
// (chatTurnChanged), and stands still otherwise. It follows the turn and has
// no say over it: its own three-minute watchdog used to hide the Stop button.
var brainViz = (function() {
  var canvas, ctx, raf, W, H, cx, cy, dpr, t = 0;
  var intensity = 0;   // eased 0..1 (current visual energy)
  var target = 0;      // 0 = idle, 1 = working
  var still = false;   // the reader asked their device for less motion

  function init() {
    canvas = document.getElementById('brainCanvas');
    if (!canvas || !canvas.getContext) return;
    ctx = canvas.getContext('2d');
    if (!ctx) return;
    var less = window.matchMedia('(prefers-reduced-motion: reduce)');
    still = less.matches;
    var follow = function() { still = less.matches; wake(); };
    if (less.addEventListener) less.addEventListener('change', follow); else if (less.addListener) less.addListener(follow); // the older name
    resize();
    window.addEventListener('resize', function() { resize(); wake(); });
    wake();
  }

  function resize() {
    dpr = window.devicePixelRatio || 1;
    var cssW = canvas.clientWidth || 40, cssH = canvas.clientHeight || 30;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    W = cssW; H = cssH; cx = W / 2; cy = H / 2;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function setActive(on) {
    var to = on ? 1 : 0;
    if (to === target) return;
    target = to;
    wake();
  }

  /** Move until there is nothing left to move; for a reader who asked for less motion, one still picture. */
  function wake() {
    if (!ctx) return;
    if (still) { intensity = target; frame(); return; }
    if (!raf) raf = requestAnimationFrame(loop);
  }

  // Jagged lightning bolt from (x0,y0) outward along angle a; returns tip [x,y]
  function bolt(x0, y0, a, len, segs, jitter, width, color, glow) {
    var nx = Math.cos(a), ny = Math.sin(a), ox = -ny, oy = nx;
    var px = x0, py = y0;
    ctx.save();
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round';
    ctx.shadowColor = color; ctx.shadowBlur = glow;
    ctx.beginPath(); ctx.moveTo(x0, y0);
    for (var i = 1; i <= segs; i++) {
      var f = i / segs;
      var off = (Math.random() - 0.5) * jitter * (1 - Math.abs(f - 0.5) * 2 + 0.3);
      px = x0 + nx * len * f + ox * off;
      py = y0 + ny * len * f + oy * off;
      ctx.lineTo(px, py);
    }
    ctx.stroke(); ctx.restore();
    return [px, py];
  }

  function drawBrain(pulse) {
    var size = Math.min(W, H) * 0.6;
    ctx.save();
    ctx.font = size + 'px serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = intensity > 0.05
      ? 'rgba(127,212,255,' + (0.35 + 0.65 * intensity) + ')'
      : 'rgba(120,140,180,0.2)';
    ctx.shadowBlur = 5 + 16 * intensity * pulse;
    ctx.globalAlpha = 0.5 + 0.5 * intensity;
    ctx.fillText('\uD83E\uDDE0', cx, cy + size * 0.04);
    ctx.restore();
  }

  var HUES = ['rgba(130,220,255,', 'rgba(180,140,255,', 'rgba(120,255,230,'];

  function loop() {
    raf = null;
    if (still) { wake(); return; }
    t += 0.05;
    intensity += (target - intensity) * 0.08;
    if (target === 0 && intensity < 0.02) intensity = 0;
    frame();
    if (target !== 0 || intensity !== 0) raf = requestAnimationFrame(loop);
  }

  function frame() {
    ctx.clearRect(0, 0, W, H);

    var pulse = 0.7 + 0.3 * Math.sin(t * 2.2);
    drawBrain(pulse);
    if (still || intensity < 0.02) return; // idle, or no motion wanted: just the brain

    var rays = Math.round(3 + intensity * 8);
    var baseR = Math.min(W, H) * 0.28;
    for (var k = 0; k < rays; k++) {
      if (Math.random() > 0.4 + 0.55 * intensity) continue; // flicker
      var a = (Math.PI * 2) * (k / rays) + (Math.random() - 0.5) * 0.6 + t * 0.12;
      var sx = cx + Math.cos(a) * baseR, sy = cy + Math.sin(a) * baseR;
      var len = (Math.min(W, H) * (0.35 + Math.random() * 0.5)) * (0.5 + intensity);
      var hue = HUES[k % 3];
      var alpha = (0.5 + 0.5 * Math.random()) * intensity;
      bolt(sx, sy, a, len, 5, 8, 2.0, hue + (alpha * 0.5) + ')', 9 * intensity);      // glow
      var tip = bolt(sx, sy, a, len, 5, 6, 0.8, 'rgba(255,255,255,' + alpha + ')', 5); // core
      if (Math.random() < 0.5) {
        ctx.save();
        ctx.fillStyle = 'rgba(255,255,255,' + alpha + ')';
        ctx.shadowColor = hue + '1)'; ctx.shadowBlur = 7;
        ctx.beginPath(); ctx.arc(tip[0], tip[1], 1.1, 0, 7); ctx.fill();
        ctx.restore();
      }
    }
  }

  return { init: init, setActive: setActive };
})();

