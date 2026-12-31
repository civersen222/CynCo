// ── Steps, folded ─────────────────────────────────────────
// What CynCo did between two pieces of its answer (its thinking, tool calls and changes of files) is one line in plain
// words, which opens to the steps; a step opens to what it did. A step is drawn here whether it arrives live, is replayed
// after a lost connection, or comes from a stored chat, so the same turn folds the same way each time: a step joins the
// line that stands last in the conversation, and starts one when something else does. No clock has a say in it.

/** What a tool did, as [verb, thing]: "read 3 files". A thing of null is counted in times: "searched 2 times". */
var STEP_WORDS = {
  Read: ['read', 'file'], ImageView: ['looked at', 'picture'], LookAt: ['looked at', 'picture'], Ls: ['listed', 'folder'],
  Write: ['wrote', 'file'], Edit: ['edited', 'file'], MultiEdit: ['edited', 'file'], ApplyPatch: ['edited', 'file'], NotebookEdit: ['edited', 'file'], ReplaceFunction: ['edited', 'file'],
  Bash: ['ran', 'command'], Git: ['ran', 'git command'],
  Glob: ['searched', null], Grep: ['searched', null], CodeIndex: ['searched', null], ProjectSearch: ['searched', null],
  WebSearch: ['searched the web', null], WebFetch: ['opened', 'web page'],
  SubAgent: ['started', 'sub-agent'], Agent: ['started', 'sub-agent'], AskUser: ['asked', 'question'],
  RenderUI: ['drew', 'view'], MakeModel: ['built', '3D model'], MakePictures: ['started', 'set of pictures'],
  SaveArtifact: ['saved', 'artifact'], AddToKnowledge: ['saved', 'note']
};

/**
 * The folded line for a run of steps, in the order things were first done: "Read 3 files, ran 1 command". One under way is
 * not yet counted (the status line names it), a file read twice is one file, and thinking is said when there is nothing
 * else. Pure.
 */
function stepSummary(steps) {
  var said = [], running = 0, failed = 0, edits = false, diffs = [];
  function count(verb, thing, key) {
    var at = said.filter(function(s) { return s.verb === verb && s.thing === thing; })[0];
    if (!at) { at = { verb: verb, thing: thing, n: 0, seen: [] }; said.push(at); }
    if (key && at.seen.indexOf(key) >= 0) return;
    if (key) at.seen.push(key);
    at.n++;
  }
  steps.forEach(function(s) {
    if (s.kind === 'diff') { diffs.push(s); return; }
    if (s.kind !== 'tool') return;
    var name = String(s.name || 'a tool');
    if (s.running) { running++; return; }
    if (s.failed) failed++;
    var words = Object.prototype.hasOwnProperty.call(STEP_WORDS, name) ? STEP_WORDS[name] : ['used ' + name, null];
    if (words[1] === 'file' && words[0] !== 'read') edits = true;
    count(words[0], words[1], words[1] === 'file' ? s.file : null);
  });
  // The engine sends a change beside the edit that made it; it is counted only when no edit stands here.
  if (!edits) diffs.forEach(function(s) { count('changed', 'file', s.file); });
  var parts = said.map(function(s) {
    if (s.thing) return s.verb + ' ' + s.n + ' ' + (s.n === 1 ? s.thing : s.thing === 'set of pictures' ? 'sets of pictures' : s.thing + 's');
    if (s.verb.indexOf('used ') === 0 && s.n === 1) return s.verb;
    return s.verb + (s.n === 1 ? ' once' : ' ' + s.n + ' times');
  });
  if (failed) parts.push(failed + ' failed');
  if (!parts.length && running) parts.push(running + (running === 1 ? ' step' : ' steps') + ' under way');
  if (!parts.length && steps.length) parts.push('thought');
  var line = parts.join(', ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** How long something took: "62 ms", "4.1 s", "1m 20s". Pure, with spanWords. */
function tookWords(ms) {
  if (ms < 1000) return Math.round(ms) + ' ms';
  if (ms < 10000) return String(Math.round(ms / 100) / 10) + ' s';
  return spanWords(ms);
}

/** What a step was about, short: what was searched for, a path by its last two names, anything else as summarizeInput cut it. Pure. */
function stepTarget(target, input) {
  if (!input || typeof input !== 'object') return target;
  if (typeof input.pattern === 'string') return input.pattern;
  var path = input.file_path || input.path;
  if (typeof path !== 'string') return target;
  return path.split(/[\\/]/).filter(Boolean).slice(-2).join('/') || target;
}

/** A tool call's input as lines a person reads, "command: npm test"; long ones are cut and say so. Pure. */
function stepInputText(input) {
  if (input === null || input === undefined) return '';
  var text = typeof input === 'string' ? input : Array.isArray(input) || typeof input !== 'object' ? JSON.stringify(input)
    : Object.keys(input).map(function(k) { return k + ': ' + (typeof input[k] === 'string' ? input[k] : JSON.stringify(input[k])); }).join('\n');
  return text.length > 4000 ? text.slice(0, 4000) + '\n\u2026 ' + (text.length - 4000) + ' more characters not shown' : text;
}

/** The line of steps that stands last in the conversation; a new one when something else does. */
function stepsAtEnd() {
  var msgs = document.getElementById('chatMessages');
  var last = msgs.lastElementChild;
  // The partial frames of a view arrive before the call that draws it: the view is moved under the line afterwards.
  while (last && last.classList.contains('genui-partial')) last = last.previousElementSibling;
  if (last && last.classList.contains('chat-steps')) return last;
  var group = document.createElement('div');
  group.className = 'chat-steps';
  group.steps = [];
  var line = document.createElement('button');
  line.type = 'button';
  line.className = 'steps-line';
  line.setAttribute('aria-expanded', 'false');
  line.innerHTML = '<span class="steps-words"></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  var list = document.createElement('div');
  list.className = 'steps-list';
  list.hidden = true;
  line.onclick = function() {
    list.hidden = !list.hidden;
    line.setAttribute('aria-expanded', list.hidden ? 'false' : 'true');
    chatScrolled(); // the reader opened something: where the end is has changed under them
  };
  group.appendChild(line);
  group.appendChild(list);
  msgs.appendChild(group);
  return group;
}

/** Put a step on the line that stands last: `step` is what stepSummary counts, `parts` the elements it is drawn with. */
function addChatStep(step, parts) {
  var group = stepsAtEnd();
  group.steps.push(step);
  parts[0].step = step;
  parts.forEach(function(p) { group.lastElementChild.appendChild(p); });
  sayChatSteps(group);
  chatFollow();
}
/** Every change of a step comes by here: its line follows, and so does what the bar says the chat made (chat-bar.js). */
function sayChatSteps(group) {
  group.querySelector('.steps-words').textContent = stepSummary(group.steps);
  chatBarSteps();
}

/** A step's row and what it opens to. `cells`: the mark, the name, what it was about, how long; each [text, class]. */
function stepRow(id, cells) {
  var row = document.createElement('button');
  row.type = 'button';
  row.className = 'chat-tool';
  row.setAttribute('data-id', id);
  row.setAttribute('aria-expanded', 'false');
  cells.forEach(function(c) {
    var cell = document.createElement('span');
    cell.className = c[1];
    cell.textContent = c[0];
    row.appendChild(cell);
  });
  var detail = document.createElement('div');
  detail.className = 'chat-tool-detail';
  detail.id = id + '-detail';
  row.onclick = function() {
    var open = !detail.classList.contains('visible');
    detail.classList.toggle('visible', open);
    row.setAttribute('aria-expanded', open ? 'true' : 'false');
    chatScrolled();
  };
  return [row, detail];
}

var STEP_MARKS = { success: ['\u2713', 'step-mark ok'], error: ['\u2717', 'step-mark bad'], running: ['\u25cc', 'step-mark'] };

/** A tool call as a step; `status` is 'running', 'success' or 'error', `latency` milliseconds or null. Gives back its id. */
function appendChatTool(toolName, target, status, latency, input) {
  var id = 'ct-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
  var mark = STEP_MARKS[status] || STEP_MARKS.running;
  var parts = stepRow(id, [mark, [toolName || 'tool', 'step-name'], [stepTarget(target || '', input), 'step-what'], [typeof latency === 'number' ? tookWords(latency) : '', 'step-took']]);
  var asked = document.createElement('div');
  asked.className = 'step-input';
  asked.textContent = stepInputText(input);
  var got = document.createElement('div');
  got.className = 'step-result';
  parts[1].appendChild(asked);
  parts[1].appendChild(got);
  var file = input && typeof input === 'object' && typeof input.file_path === 'string' ? input.file_path : undefined;
  addChatStep({ kind: 'tool', name: toolName, file: file, input: input, running: status === 'running', failed: status === 'error' }, parts);
  return id;
}

/** A running step is over: its mark, and `ms` when it is known. Gives back the place of its result, or null. */
function finishChatTool(id, failed, ms) {
  var row = document.querySelector('.chat-tool[data-id="' + id + '"]');
  if (!row) return null;
  var mark = failed ? STEP_MARKS.error : STEP_MARKS.success;
  row.children[0].textContent = mark[0];
  row.children[0].className = mark[1];
  row.children[3].textContent = typeof ms === 'number' ? tookWords(ms) : '';
  row.step.running = false;
  row.step.failed = !!failed;
  sayChatSteps(row.parentNode.parentNode);
  return row.nextElementSibling.querySelector('.step-result');
}

/** A step whose end this page never hears (its turn is over): no longer running, and nothing is said of how it went. */
function dropChatTool(id) {
  var row = document.querySelector('.chat-tool[data-id="' + id + '"]');
  if (!row) return;
  row.children[3].textContent = 'no result seen';
  row.step.running = false;
  row.step.unseen = true;
  sayChatSteps(row.parentNode.parentNode);
}

/** How long a running step has run, on its own row; nothing when `text` is ''. */
function tickChatTool(id, text) {
  var row = document.querySelector('.chat-tool[data-id="' + id + '"]');
  if (row) row.children[3].textContent = text;
}

// A structured file.diff as a step. The engine has emitted these since Phase 6
// (bridge/conversationLoop.ts); a single runaway edit must not be able to fill
// the conversation, so the render is capped and says so.
var DIFF_MAX_LINES = 300;

function appendChatDiff(path, changeType, hunks) {
  var id = 'cd-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
  var adds = 0, dels = 0, html = '', shown = 0, dropped = 0;
  hunks.forEach(function(h) {
    html += '<div class="diff-at">@@ -' + Number(h.oldStart) + ',' + Number(h.oldLines) + ' +' + Number(h.newStart) + ',' + Number(h.newLines) + ' @@</div>';
    h.lines.forEach(function(ln) {
      if (ln.kind === 'add') adds++; else if (ln.kind === 'del') dels++;
      if (shown >= DIFF_MAX_LINES) { dropped++; return; }
      var kind = ln.kind === 'add' ? ['+', 'diff-add'] : ln.kind === 'del' ? ['-', 'diff-del'] : [' ', 'diff-same'];
      html += '<div class="' + kind[1] + '">' + escHtml(kind[0] + ln.text) + '</div>';
      shown++;
    });
  });
  if (dropped > 0) html += '<div class="diff-same">\u2026 ' + dropped + ' more lines not shown</div>';
  var parts = stepRow(id, [['\u00b1', 'step-mark ok'], [changeType, 'step-name'], [stepTarget(path, { path: path }), 'step-what'], ['+' + adds + ' -' + dels, 'step-took']]);
  parts[1].classList.add('diff');
  parts[1].innerHTML = '<div class="diff-path">' + escHtml(path) + '</div>' + html;
  addChatStep({ kind: 'diff', name: changeType, file: path, adds: adds, dels: dels }, parts);
  return id;
}

/**
 * The model's thinking, a step like another: a label, and its text behind it until it is opened. It is not the answer and
 * must not read as part of it (F299). Frames of one thought join the step that is open.
 */
function appendChatThinking(text) {
  if (!text) return;
  var group = document.getElementById('chatMessages').lastElementChild;
  var open = group && group.classList.contains('chat-steps') ? group.lastElementChild.lastElementChild : null;
  if (open && open.classList.contains('chat-thinking') && !open.dataset.closed) {
    open.lastChild.textContent += text;
    chatFollow();
    return;
  }
  var div = document.createElement('div');
  div.className = 'chat-thinking';
  var label = document.createElement('button');
  label.type = 'button';
  label.className = 'chat-thinking-label';
  label.textContent = 'Thinking';
  label.setAttribute('aria-expanded', 'false');
  var body = document.createElement('div');
  body.className = 'chat-thinking-text';
  body.textContent = text;
  label.onclick = function() {
    var on = !div.classList.contains('expanded');
    div.classList.toggle('expanded', on);
    label.setAttribute('aria-expanded', on ? 'true' : 'false');
    chatScrolled();
  };
  div.appendChild(label);
  div.appendChild(body);
  addChatStep({ kind: 'thinking' }, [div]);
}

function closeChatThinking() {
  var all = document.getElementById('chatMessages').querySelectorAll('.chat-thinking');
  for (var i = 0; i < all.length; i++) all[i].dataset.closed = 'true';
}
// ── End of the steps ──
