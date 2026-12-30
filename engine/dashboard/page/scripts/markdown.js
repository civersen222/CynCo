// ── Markdown (assistant prose) ───────────────────────────────
// A small, escape-first markdown renderer for the chat pane. The input is
// escaped BEFORE any markup is recognised, so the only tags that can appear in
// the output are the ones this file writes. Links keep only http(s) hrefs
// (safeUrl); everything else stays literal text. Unclosed emphasis and
// brackets stay literal while a reply is still streaming; an unclosed code
// fence renders as an open code block (what a reader expects mid-stream).

function safeUrl(value) {
  var s = String(value || '').trim();
  if (!/^https?:\/\/[^\s<>"']+$/i.test(s)) return '';
  return s;
}

function mdInline(s) {
  // `s` is already HTML-escaped. Code spans are protected first so their
  // contents see no further markup.
  var codes = [];
  s = s.replace(/`([^`\n]+)`/g, function(_, c) { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
  // [label](https://url) — label is escaped text; href must pass safeUrl.
  // An escaped entity for " < > ends a URL: `&quot;` is the quote the model
  // typed, never part of the address (an `&amp;` is a real `&` and stays).
  var URL_CHAR = '(?:(?!&(?:quot|lt|gt|#39);)[^\\s<>"\')])';
  var LINK_RE = new RegExp('\\[([^\\]\\n]+)\\]\\((' + URL_CHAR + '+)\\)', 'g');
  // Pre-context: start, whitespace, or an opening paren that is NOT the `](`
  // of a link still being typed (that one stays literal until it closes).
  var AUTO_RE = new RegExp('(^\\(?|\\s\\(?|[^\\]\\s]\\()((?:https?:\\/\\/)' + URL_CHAR + '*(?:(?!&(?:quot|lt|gt|#39);)[^\\s<>"\'),.;:!?]))', 'g');
  // Every anchor this function writes goes behind a \u0001 placeholder until
  // the last pass: the autolink and emphasis passes must never see generated
  // markup. Run over a finished href="…", the autolinker once wrote a second
  // anchor inside the first one's attribute (attribute injection, so script),
  // and `_…_` turned target="_blank" into markup.
  var tags = [];
  var stash = function(t) { tags.push(t); return '\u0001' + (tags.length - 1) + '\u0001'; };
  s = s.replace(LINK_RE, function(m, label, url) {
    var href = safeUrl(url.replace(/&amp;/g, '&'));
    if (!href) return m;
    return stash('<a href="' + escHtml(href) + '" target="_blank" rel="noopener noreferrer">' + mdEmphasis(label) + '</a>');
  });
  s = s.replace(AUTO_RE, function(_, pre, url) {
    var href = safeUrl(url.replace(/&amp;/g, '&'));
    if (!href) return pre + url;
    return pre + stash('<a href="' + escHtml(href) + '" target="_blank" rel="noopener noreferrer">' + url + '</a>');
  });
  s = mdEmphasis(s);
  s = s.replace(/\u0001(\d+)\u0001/g, function(_, i) { return tags[Number(i)]; });
  s = s.replace(/\u0000(\d+)\u0000/g, function(_, i) { return '<code>' + codes[Number(i)] + '</code>'; });
  return s;
}

/** Bold, italics and strike over escaped text that holds no generated tags. */
function mdEmphasis(s) {
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  return s;
}

function mdTableRow(line) {
  var t = line.trim();
  if (t.charAt(0) === '|') t = t.slice(1);
  if (t.charAt(t.length - 1) === '|') t = t.slice(0, -1);
  return t.split('|').map(function(c) { return c.trim(); });
}

/** Whether a table's cell is a number, with a sign, a currency or a short unit: set in the code font, so a column lines up. */
function mdIsNumber(cell) {
  return /^[+\-−]?[$€£]?\d[\d.,:]*\s?(?:%|[A-Za-z°µ²³]{1,3})?$/.test(String(cell).trim());
}

// `escaped` is true only for a blockquote's body, which is already escaped text: it is not escaped twice.
// (Until 2026-12-14 the body was rendered with the page's escHtml swapped for a function that escapes nothing,
// which wrote a link in a quote differently from the same link outside one: code scanning review of that day.)
function mdToHtml(src, escaped) {
  var raw = String(src == null ? '' : src);
  var text = (escaped === true ? raw : escHtml(raw)).replace(/\r\n?/g, '\n');
  var out = [];
  var lines = text.split('\n');
  var i = 0, n = lines.length;
  var para = [];
  function flushPara() {
    if (para.length) { out.push('<p>' + para.map(mdInline).join('<br>') + '</p>'); para = []; }
  }
  while (i < n) {
    var line = lines[i];
    var fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      flushPara();
      var lang = fence[1] ? ' class="lang-' + fence[1].toLowerCase() + '"' : '';
      var body = [];
      i++;
      while (i < n && !/^\s*```\s*$/.test(lines[i])) { body.push(lines[i]); i++; }
      if (i < n) i++; // closing fence; an unclosed fence consumes to the end
      out.push('<pre><code' + lang + '>' + body.join('\n') + '</code></pre>');
      continue;
    }
    if (/^\s*$/.test(line)) { flushPara(); i++; continue; }
    var h = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) { flushPara(); out.push('<h' + h[1].length + '>' + mdInline(h[2]) + '</h' + h[1].length + '>'); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushPara(); out.push('<hr>'); i++; continue; }
    if (/^\s*&gt;\s?/.test(line)) {
      flushPara();
      var q = [];
      while (i < n && /^\s*&gt;\s?/.test(lines[i])) { q.push(lines[i].replace(/^\s*&gt;\s?/, '')); i++; }
      out.push('<blockquote>' + mdToHtml(q.join('\n'), true) + '</blockquote>');
      continue;
    }
    // table: a header row, then a |---| separator row
    if (/^\s*\|/.test(line) && i + 1 < n && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      flushPara();
      var head = mdTableRow(line);
      i += 2;
      var rows = [];
      while (i < n && /^\s*\|/.test(lines[i])) { rows.push(mdTableRow(lines[i])); i++; }
      var t = '<table><thead><tr>' + head.map(function(c) { return '<th>' + mdInline(c) + '</th>'; }).join('') + '</tr></thead>';
      if (rows.length) t += '<tbody>' + rows.map(function(r) { return '<tr>' + r.map(function(c) { return (mdIsNumber(c) ? '<td class="num">' : '<td>') + mdInline(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody>';
      out.push(t + '</table>');
      continue;
    }
    var li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      flushPara();
      var ordered = /\d/.test(li[2].charAt(0));
      var tag = ordered ? 'ol' : 'ul';
      var items = [];
      var baseIndent = li[1].length;
      while (i < n) {
        var m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (!m || m[1].length < baseIndent) break;
        if (m[1].length > baseIndent) {
          // one nested level: collect until indentation returns
          var sub = [];
          var subTag = /\d/.test(m[2].charAt(0)) ? 'ol' : 'ul';
          while (i < n) {
            var sm = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
            if (!sm || sm[1].length <= baseIndent) break;
            sub.push('<li>' + mdInline(sm[3]) + '</li>'); i++;
          }
          if (items.length) items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, function() { return '<' + subTag + '>' + sub.join('') + '</' + subTag + '></li>'; });
          else items.push('<li><' + subTag + '>' + sub.join('') + '</' + subTag + '></li>');
          continue;
        }
        var task = /^\[([ xX])\]\s+(.*)$/.exec(m[3]);
        if (task) items.push('<li class="task' + (task[1] === ' ' ? '' : ' done') + '"><span class="box">' + (task[1] === ' ' ? '☐' : '☑') + '</span> ' + mdInline(task[2]) + '</li>');
        else items.push('<li>' + mdInline(m[3]) + '</li>');
        i++;
      }
      out.push('<' + tag + '>' + items.join('') + '</' + tag + '>');
      continue;
    }
    para.push(line);
    i++;
  }
  flushPara();
  return out.join('');
}

// Streaming assistant prose: the raw text lives in data-raw, the markdown
// render is redone at most once per animation frame (a frame that is still
// queued when the next token lands is reused). message.complete flushes.
var mdStream = { pending: [], queued: false };

function mdRenderDiv(div) {
  div.innerHTML = mdToHtml(div.getAttribute('data-raw') || '');
}

function mdScheduleRender(div) {
  // Every div touched since the last frame is rendered by that frame: a second
  // bubble that starts within the same frame must not eat the first one's tail.
  if (mdStream.pending.indexOf(div) < 0) mdStream.pending.push(div);
  if (mdStream.queued) return;
  mdStream.queued = true;
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(mdFlushStream); else mdFlushStream();
}

function mdStreamAppend(div, text) {
  div.setAttribute('data-raw', (div.getAttribute('data-raw') || '') + text);
  mdScheduleRender(div);
}

function mdFlushStream() {
  var list = mdStream.pending, pane = null;
  mdStream.pending = [];
  mdStream.queued = false;
  for (var i = 0; i < list.length; i++) {
    mdRenderDiv(list[i]);
    if (list[i].parentNode) pane = list[i].parentNode;
  }
  if (pane && typeof chatFollow === 'function') chatFollow();
}

