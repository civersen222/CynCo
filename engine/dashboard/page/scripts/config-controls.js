// ── Slider Logic ─────────────────────────────────────────────

function setupSliders() {
  var sliders = document.querySelectorAll('input[type="range"]');
  for (var i = 0; i < sliders.length; i++) {
    (function(slider) {
      var row = slider.closest('.slider-row');
      if (!row) return;
      var key = row.getAttribute('data-key');
      var valSpan = slider.nextElementSibling;

      slider.addEventListener('input', function() {
        var v = parseFloat(slider.value);
        if (valSpan) {
          valSpan.textContent = slider.step && parseFloat(slider.step) < 1 ? v.toFixed(2) : String(v);
        }
        if (key) {
          state.pendingChanges[key] = v;
          row.classList.add('changed');
        }
      });
    })(sliders[i]);
  }

  // Toggles
  var toggles = document.querySelectorAll('.toggle-row input[type="checkbox"]');
  for (var j = 0; j < toggles.length; j++) {
    (function(toggle) {
      var row = toggle.closest('.toggle-row');
      if (!row) return;
      var key = row.getAttribute('data-key');
      var statusSpan = row.querySelector('.toggle-status');

      toggle.addEventListener('change', function() {
        if (statusSpan) statusSpan.textContent = toggle.checked ? 'ON' : 'OFF';
        if (key) {
          // ablation is inverted: toggle ON = governance ON = ablation false
          if (key === 'ablation') {
            state.pendingChanges[key] = !toggle.checked;
          } else {
            state.pendingChanges[key] = toggle.checked;
          }
        }
      });
    })(toggles[j]);
  }
}

// The Tool Routing switch shows the engine's effective routing state from /api/session (F270).
// Absent or not a boolean, the switch keeps its static default (OFF, the 131072 default context).
function seedToolRouting(on) {
  if (typeof on !== 'boolean') return;
  var box = document.getElementById('toggleToolRouting');
  var label = document.getElementById('statusToolRouting');
  if (box) box.checked = on;
  if (label) label.textContent = on ? 'ON' : 'OFF';
}

function syncConfigToSliders(cfg) {
  if (!cfg) return;
  if (cfg.temperature != null) setSlider('sliderTemp', 'valTemp', cfg.temperature);
  if (cfg.contextLength != null) setSlider('sliderCtxLen', 'valCtxLen', cfg.contextLength);
  if (cfg.timeout != null) setSlider('sliderTimeout', 'valTimeout', cfg.timeout);
}

function setSlider(sliderId, valId, value) {
  var s = document.getElementById(sliderId);
  var v = document.getElementById(valId);
  if (s) {
    s.value = value;
    if (v) v.textContent = s.step && parseFloat(s.step) < 1 ? parseFloat(value).toFixed(2) : String(value);
  }
}

function enableControls(enabled) {
  var inputs = document.querySelectorAll('.control-panel input, .advanced-body input');
  for (var i = 0; i < inputs.length; i++) {
    inputs[i].disabled = !enabled;
  }
  document.getElementById('btnApply').disabled = !enabled;
  document.getElementById('btnReset').disabled = !enabled;
}

// ── Advanced Params ──────────────────────────────────────────

function buildAdvancedTabs() {
  var systems = ['variety', 'homeostat', 'feedback', 'algedonic', 'metrics', 'global'];
  var tabBar = document.getElementById('advTabBar');
  var content = document.getElementById('advTabContent');

  tabBar.innerHTML = '';
  content.innerHTML = '';

  for (var i = 0; i < systems.length; i++) {
    var sys = systems[i];
    var btn = document.createElement('button');
    btn.className = 'adv-tab-btn' + (i === 0 ? ' active' : '');
    btn.textContent = sys.charAt(0).toUpperCase() + sys.slice(1);
    btn.setAttribute('data-adv-tab', sys);
    btn.onclick = function() { switchAdvTab(this.getAttribute('data-adv-tab')); };
    tabBar.appendChild(btn);

    var div = document.createElement('div');
    div.className = 'adv-tab-content' + (i === 0 ? ' active' : '');
    div.id = 'adv-tab-' + sys;
    content.appendChild(div);
  }

  renderAdvancedSliders();
}

function renderAdvancedSliders() {
  var systems = ['variety', 'homeostat', 'feedback', 'algedonic', 'metrics', 'global'];

  for (var s = 0; s < systems.length; s++) {
    var sys = systems[s];
    var div = document.getElementById('adv-tab-' + sys);
    if (!div) continue;

    var params = state.paramMeta.filter(function(p) { return p.system === sys; });
    if (params.length === 0) {
      div.innerHTML = '<div class="empty-text">No parameters loaded</div>';
      continue;
    }

    var html = '';
    for (var i = 0; i < params.length; i++) {
      var p = params[i];
      var step = (p.max - p.min) <= 2 ? 0.01 : (p.max - p.min) <= 20 ? 0.1 : 1;
      // Use integer step for integer-valued params
      if (Number.isInteger(p.min) && Number.isInteger(p.max) && Number.isInteger(p.default)) step = 1;
      var valText = step < 1 ? p.value.toFixed(2) : String(p.value);

      html += '<div class="slider-row" data-key="' + escAttr(p.name) + '" title="' + escAttr(p.description) + '">' +
        '<label>' + escHtml(p.name) + '</label>' +
        '<input type="range" class="blue-slider" min="' + p.min + '" max="' + p.max + '" step="' + step + '" value="' + p.value + '">' +
        '<span class="slider-val adv-slider-val">' + valText + '</span>' +
        '</div>';
    }
    div.innerHTML = html;
  }

  // Bind input events for advanced sliders
  var advSliders = document.querySelectorAll('.advanced-body input[type="range"]');
  for (var j = 0; j < advSliders.length; j++) {
    (function(slider) {
      var row = slider.closest('.slider-row');
      if (!row) return;
      var key = row.getAttribute('data-key');
      var valSpan = slider.nextElementSibling;

      slider.addEventListener('input', function() {
        var v = parseFloat(slider.value);
        if (valSpan) {
          valSpan.textContent = parseFloat(slider.step) < 1 ? v.toFixed(2) : String(v);
        }
        if (key) {
          state.pendingChanges[key] = v;
          row.classList.add('changed');
        }
      });
    })(advSliders[j]);
  }
}

function switchAdvTab(tabName) {
  var btns = document.querySelectorAll('#advTabBar .adv-tab-btn');
  for (var i = 0; i < btns.length; i++) {
    btns[i].classList.toggle('active', btns[i].getAttribute('data-adv-tab') === tabName);
  }
  var tabs = document.querySelectorAll('#advTabContent .adv-tab-content');
  for (var j = 0; j < tabs.length; j++) {
    tabs[j].classList.toggle('active', tabs[j].id === 'adv-tab-' + tabName);
  }
}

function toggleAdvanced() {
  var header = document.getElementById('advHeader');
  var body = document.getElementById('advBody');
  header.classList.toggle('open');
  body.classList.toggle('open');
}

// ── Config POST Logic ────────────────────────────────────────

function applyChanges() {
  var keys = Object.keys(state.pendingChanges);
  if (keys.length === 0) {
    showApplyStatus('No changes to apply', false);
    return;
  }

  var groups = {
    engine: {},
    governance: {},
    tools: {},
    system: {},
  };

  var engineKeys = new Set(['temperature', 'contextLength', 'timeout', 'maxOutputTokens']);
  var toolKeys = new Set(['trustDecayThreshold', 'toolRouting']);
  var systemKeys = new Set(['ablation', 'contractEnforcement', 's4ReflectionFrequency']);

  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var v = state.pendingChanges[k];
    if (engineKeys.has(k)) groups.engine[k] = v;
    else if (toolKeys.has(k)) groups.tools[k] = v;
    else if (systemKeys.has(k)) groups.system[k] = v;
    else groups.governance[k] = v; // governance param (variety.*, homeostat.*, etc.)
  }

  var endpoints = [];
  if (Object.keys(groups.engine).length > 0) endpoints.push({ url: '/config/engine', body: groups.engine });
  if (Object.keys(groups.governance).length > 0) endpoints.push({ url: '/config/governance', body: groups.governance });
  if (Object.keys(groups.tools).length > 0) endpoints.push({ url: '/config/tools', body: groups.tools });
  if (Object.keys(groups.system).length > 0) endpoints.push({ url: '/config/system', body: groups.system });

  var completed = 0;
  var totalErrors = [];

  for (var j = 0; j < endpoints.length; j++) {
    (function(ep) {
      fetch(ep.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ep.body),
      })
      .then(function(r) { return r.json(); })
      .then(function(data) {
        // Clear successfully applied changes
        if (data.applied) {
          var appliedKeys = Object.keys(data.applied);
          for (var a = 0; a < appliedKeys.length; a++) {
            delete state.pendingChanges[appliedKeys[a]];
            var row = document.querySelector('[data-key="' + appliedKeys[a] + '"]');
            if (row) row.classList.remove('changed');
          }
        }
        if (data.errors && data.errors.length > 0) {
          for (var e = 0; e < data.errors.length; e++) {
            totalErrors.push(data.errors[e]);
            showSliderError(data.errors[e].field, data.errors[e].message);
          }
        }
        completed++;
        if (completed === endpoints.length) {
          if (totalErrors.length > 0) {
            showApplyStatus(totalErrors.length + ' error(s)', true);
          } else {
            showApplyStatus('Applied ' + keys.length + ' change(s)', false);
          }
        }
      })
      .catch(function(err) {
        completed++;
        totalErrors.push({ field: '', message: err.message || 'Network error' });
        if (completed === endpoints.length) {
          showApplyStatus('Error: ' + (err.message || 'Network error'), true);
        }
      });
    })(endpoints[j]);
  }
}

function showSliderError(field, message) {
  var row = document.querySelector('[data-key="' + field + '"]');
  if (!row) return;
  // Remove existing error
  var existing = row.querySelector('.slider-error');
  if (existing) existing.remove();
  var span = document.createElement('span');
  span.className = 'slider-error';
  span.style.cssText = 'color:#f44747;font-size:10px;margin-left:4px;';
  span.textContent = message;
  row.appendChild(span);
  setTimeout(function() { if (span.parentNode) span.remove(); }, 5000);
}

function showApplyStatus(text, isError) {
  var el = document.getElementById('applyStatus');
  el.textContent = text;
  el.style.color = isError ? '#f44747' : '#4ec9b0';
  setTimeout(function() { el.textContent = ''; }, 4000);
}

function resetToDefaults() {
  fetch('/api/params')
    .then(function(r) { return r.json(); })
    .then(function(params) {
      state.paramMeta = params;
      // Reset advanced sliders to defaults
      for (var i = 0; i < params.length; i++) {
        var p = params[i];
        state.pendingChanges[p.name] = p.default;
      }
      renderAdvancedSliders();

      // Reset primary sliders
      setSlider('sliderTemp', 'valTemp', 0.7);
      state.pendingChanges['temperature'] = 0.7;
      setSlider('sliderCtxLen', 'valCtxLen', 40960);
      state.pendingChanges['contextLength'] = 40960;
      setSlider('sliderTimeout', 'valTimeout', 300000);
      state.pendingChanges['timeout'] = 300000;

      // Reset system controls
      setSlider('sliderKill', 'valKill', 5);
      state.pendingChanges['algedonic.kill_threshold'] = 5;
      setSlider('sliderTrust', 'valTrust', 0.5);
      state.pendingChanges['trustDecayThreshold'] = 0.5;
      setSlider('sliderS4Freq', 'valS4Freq', 5);
      state.pendingChanges['s4ReflectionFrequency'] = 5;

      showApplyStatus('Sliders reset to defaults \u2014 click Apply to send', false);
    })
    .catch(function(err) {
      showApplyStatus('Reset failed: ' + err.message, true);
    });
}

