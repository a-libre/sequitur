/* A report as a PDF that looks like the page.
 *
 * The browser's own print is not available where Sequitur runs inside Claude, so the PDF is made in the page:
 * the report is laid out in sheets, with boxes that a page break would cut moved to the next sheet, drawn onto canvases by html2canvas,
 * and the page images are put into a PDF by jsPDF. Both libraries are loaded only when a PDF is asked for.
 * The text of such a PDF is part of a picture, so it cannot be selected or searched.
 *
 * paper(), cutAt(), pushable() and slug() are pure, so they are tested without a browser. */
var SEQ_PDF = (function () {
  'use strict';

  // Page sizes in CSS pixels at 96 to the inch, and in points for the PDF itself.
  var PAPERS = {
    a4: { name: 'a4', w: 794, h: 1123, wpt: 595.28, hpt: 841.89 },
    letter: { name: 'letter', w: 816, h: 1056, wpt: 612, hpt: 792 }
  };
  var COLUMN = 680;          // the width of the report on the page, as on the site
  var TOP = 52, BOTTOM = 58; // the margins above and below the report on every sheet
  var CHUNK = 4600;          // the tallest slice drawn in one go, which keeps the canvas within what phones allow

  // Letter where letter is the habit, A4 everywhere else.
  function paper(lang) {
    return /^(en|es|fr)-(US|CA|MX|PH|CO|CL|VE|PR|GT|CR|PA|DO)\b/i.test(String(lang || '')) ? PAPERS.letter : PAPERS.a4;
  }

  /* The lowest place at or above `target`, and above `floor`, where a cut crosses no line of text.
   * lines: [top, bottom] spans that must stay whole. With nowhere safe, the cut falls at `target`. */
  function cutAt(target, floor, lines) {
    var near = (lines || []).filter(function (s) { return s[1] > floor && s[0] < target; });
    for (var c = Math.floor(target); c > floor; c--) {
      var hit = false;
      for (var i = 0; i < near.length; i++) if (near[i][0] + 0.5 < c && c < near[i][1] - 0.5) { hit = true; break; }
      if (!hit) return c;
    }
    return Math.floor(target);
  }

  /* Whether a box from `top` to `bottom` should move to the next sheet, when this sheet runs from `pageTop` to `target`.
   * It moves when the foot of the sheet would cut it, it does not begin the sheet, and it fits on one sheet. */
  function pushable(top, bottom, pageTop, target, room) {
    return top > pageTop + 0.5 && top < target - 0.5 && bottom > target + 0.5 && bottom - top <= room * 0.92;
  }

  function slug(t) {
    return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'report';
  }

  // ------------------------------------------------------------------ in the browser
  // The two libraries, pinned. The fingerprints are those of the published files, so a changed file is refused by the browser.
  var LIBS = [
    { file: 'html2canvas-pro.min.js', cdn: 'https://cdn.jsdelivr.net/npm/html2canvas-pro@2.6.9/dist/html2canvas-pro.min.js', integrity: 'sha384-35NJVMBprtcAuKmtLzOeJbAfJmp1qJQOnJycyahqzeOjBkxuJq8yQOP001mQfY4W' },
    { file: 'jspdf.umd.min.js', cdn: 'https://cdn.jsdelivr.net/npm/jspdf@4.2.1/dist/jspdf.umd.min.js', integrity: 'sha384-qovJwSBbRDPP5cEjCp8S0UP66wrvnjaa60XMOGzTNanrThcrGfXfnZkvgY8N1KT3' }
  ];
  var libs = null;
  function addScript(src, integrity) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = src; s.integrity = integrity; s.crossOrigin = 'anonymous';
      s.onload = res; s.onerror = function () { rej(new Error('load')); };
      document.head.appendChild(s);
    });
  }
  // base: the folder that holds the two files on the site; empty where the page is one file and takes them from the CDN
  function load(base) {
    if (!libs) {
      libs = Promise.all(LIBS.map(function (l) { return addScript(base ? base + l.file : l.cdn, l.integrity); })).then(function () {
        if (typeof window.html2canvas !== 'function' || !window.jspdf || !window.jspdf.jsPDF) throw new Error('load');
      });
      libs.then(null, function () { libs = null; });
    }
    return libs;
  }

  /* Make the copy of the page that html2canvas draws from into a document: only the report, at a fixed width,
   * with a heading above it and without the controls that do nothing on paper. */
  function dress(doc, el, opts) {
    doc.documentElement.classList.add('pdf-export');
    for (var n = el; n && n !== doc.body && n.parentNode; n = n.parentNode) {
      Array.prototype.forEach.call(n.parentNode.children, function (sib) { if (sib !== n && sib.tagName !== 'STYLE' && sib.tagName !== 'LINK') sib.style.display = 'none'; });
      if (n !== el) { n.style.maxWidth = 'none'; n.style.width = 'auto'; n.style.margin = '0'; n.style.padding = '0'; n.style.border = '0'; }
    }
    doc.body.style.margin = '0'; doc.body.style.padding = '0';
    el.style.cssText += ';display:block!important;width:' + COLUMN + 'px;max-width:none;margin:0;padding:0;box-sizing:border-box';
    // what cannot be used on paper
    Array.prototype.forEach.call(el.querySelectorAll('button, textarea, .viewswitch, .export, .brief-copy, .dg-jump, [role="status"]'), function (x) {
      // an opened line of the tree keeps its label, as plain text
      if (x.classList.contains('branch-toggle') && x.getAttribute('aria-expanded') === 'true') { var s = doc.createElement('p'); s.className = 'branch-label'; s.textContent = x.textContent; x.parentNode.replaceChild(s, x); return; }
      if (x.classList.contains('dg-open')) { var t = doc.createElement('span'); t.className = 'dg-t'; t.textContent = (x.firstChild && x.firstChild.textContent) || x.textContent; x.parentNode.replaceChild(t, x); return; }
      x.parentNode.removeChild(x);
    });
    // a slider becomes the number it shows
    Array.prototype.forEach.call(el.querySelectorAll('.conf'), function (c) {
      var out = c.querySelector('output'), p = doc.createElement('p');
      p.className = 'conf-fixed'; p.textContent = 'Confidence in this line: ' + (out ? out.textContent : '');
      c.parentNode.replaceChild(p, c);
    });
    // a closed fold cannot be opened on paper, so its handle goes
    Array.prototype.forEach.call(el.querySelectorAll('details:not([open])'), function (d) { d.parentNode.removeChild(d); });
    var head = doc.createElement('div');
    head.className = 'pdf-head';
    head.innerHTML = '<div class="pdf-brand"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="6" r="2.6"/><circle cx="5.5" cy="17.5" r="2.6"/><circle cx="18.5" cy="17.5" r="2.6"/></svg><span>Sequitur</span></div><p class="pdf-meta"></p>';
    // a drawing is copied without the page's style sheet, so its colour is written into it
    var accent = (doc.defaultView.getComputedStyle(doc.documentElement).getPropertyValue('--accent') || '').trim() || '#CBDDC5';
    Array.prototype.forEach.call(head.querySelectorAll('circle'), function (c) { c.setAttribute('fill', accent); });
    head.querySelector('.pdf-meta').textContent = [opts.kind, opts.date, opts.site].filter(Boolean).join(' \u00B7 ');
    el.insertBefore(head, el.firstChild);
  }

  // Boxes that stay whole across a page break when they fit on a sheet, and headings that stay with what follows them.
  var KEEP = '.pdf-head, .banner, .verdict, .dg-thesis, .thesis, .dg-card, .dg-clash, .dg-vs, .clash-line, .bbrief, .brief-text, .crux, .pair, .sheet, .line, .num, .assess, .step, .tstep, .claim, .vocab, .proof, .branch, .quote, blockquote, li, tr, p, pre';
  var HEADS = 'h2, h3, h4, .kicker, .lbl, .step-head, .sheet-head, .phead, .vhead, .num-head, .bbrief-title, .dg-side, .branch-label, .sec-lead';

  function textSpans(doc, el, base, from, to) {
    var out = [], walker = doc.createTreeWalker(el, 4, null), node, range = doc.createRange();
    var add = function (r) { var t = r.top - base, b = r.bottom - base; if (r.height > 0.5 && r.width > 0.5 && b > from && t < to) out.push([t, b]); };
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      range.selectNodeContents(node);
      Array.prototype.forEach.call(range.getClientRects(), add);
    }
    Array.prototype.forEach.call(el.querySelectorAll('.chip, .prov, .tag, .btag, .banner-tag, svg, .dg-dot, .sglyph, .vglyph, .ln, mark, .dg-flag'), function (x) { add(x.getBoundingClientRect()); });
    return out;
  }

  /* Lay the dressed copy out in sheets. A box that the foot of a sheet would cut is moved to the next sheet by a top margin,
   * which leaves the other column of a two-column part where it was. Returns the y of every sheet edge and the margins set,
   * so that the same layout can be made again in each copy that is drawn. */
  function paginate(doc, el, room) {
    var win = doc.defaultView, list = el.querySelectorAll(KEEP + ', ' + HEADS), pushes = [], edges = [0], y = 0, guard = 0;
    var index = new Map(); Array.prototype.forEach.call(el.querySelectorAll('*'), function (x, n) { index.set(x, n); });
    var rectOf = function (x) { var base = el.getBoundingClientRect().top, r = x.getBoundingClientRect(); return { t: r.top - base, b: r.bottom - base, h: r.height }; };
    var total = function () { return Math.ceil(el.getBoundingClientRect().height); };
    // the element just before this one, looking out of any box that this one opens
    var before = function (x) { var p = x.previousElementSibling; while (!p && x.parentNode && x.parentNode !== el) { x = x.parentNode; p = x.previousElementSibling; } return p; };
    while (total() > y + room + 0.5 && guard++ < 400) {
      var target = y + room;
      for (var i = 0; i < list.length; i++) {
        var x = list[i], r = rectOf(x);
        if (!r.h || r.t >= target || r.b <= y) continue;
        var bottom = r.b;
        if (x.matches(HEADS)) {
          // a heading needs what it heads beside it: the whole of a short next part, or a few lines of a long one
          var sib = x.nextElementSibling, sr = sib ? rectOf(sib) : null;
          bottom = !sr || !sr.h ? r.b + 60 : (sr.b - r.t <= room * 0.45 ? sr.b : Math.max(r.b, sr.t) + 96);
        }
        if (!pushable(r.t, bottom, y, target, room)) continue;
        // the headings just above it go with it, and so does a box that it opens
        var lead = x, prev, par;
        for (;;) {
          prev = lead.previousElementSibling;
          if (prev && !rectOf(prev).h) { lead = prev; continue; }
          if (prev && prev.matches(HEADS) && rectOf(prev).t > y + 0.5) { lead = prev; continue; }
          par = lead.parentNode;
          if (!prev && par && par !== el && rectOf(par).t > y + 0.5 && rectOf(lead).t - rectOf(par).t < 80) { lead = par; continue; }
          break;
        }
        while (lead !== x && !rectOf(lead).h) lead = lead.nextElementSibling || x;
        // all of them, or none: half a sheet is the most that is left empty for this
        if (lead !== x && r.t - rectOf(lead).t < room * 0.5) x = lead;
        var need = target - rectOf(x).t, m = parseFloat(win.getComputedStyle(x).marginTop) || 0;
        x.style.marginTop = (m + need) + 'px';
        var short = target - rectOf(x).t;           // margins can collapse into a neighbour's
        if (short > 0.5) x.style.marginTop = (m + need + short) + 'px';
        pushes.push([index.get(x), x.style.marginTop]);
      }
      var base = el.getBoundingClientRect().top, floor = y + room * 0.4;
      var cut = cutAt(target, floor, textSpans(doc, el, base, floor, target + 1));
      edges.push(cut); y = cut;
    }
    edges.push(total());
    return { edges: edges, pushes: pushes };
  }
  function replay(el, pushes) {
    var list = el.querySelectorAll('*');
    pushes.forEach(function (p) { if (list[p[0]]) list[p[0]].style.marginTop = p[1]; });
  }

  /* opts: node (the report on the page), title, kind (a few words for the heading), site, lang, base, onProgress(text).
   * Resolves { blob, pages, filename }. */
  function make(opts) {
    var el = opts.node, P = paper(opts.lang), room = P.h - TOP - BOTTOM, scale = 2;
    var say = opts.onProgress || function () {};
    var bg = getComputedStyle(document.body).backgroundColor || '#1C1B1A';
    var ink = getComputedStyle(document.documentElement).getPropertyValue('--soft').trim() || '#A39D96';
    var date = new Date().toLocaleDateString(opts.lang || undefined, { year: 'numeric', month: 'long', day: 'numeric' });
    var dressOpts = { kind: opts.kind, date: date, site: opts.site };
    var common = function (extra) {
      var o = { scale: scale, backgroundColor: bg, logging: false, windowWidth: 1100, windowHeight: 1400, scrollX: 0, scrollY: 0, useCORS: false,
        ignoreElements: function (x) { return x.tagName === 'SCRIPT' || x.tagName === 'DIALOG' || x.tagName === 'IFRAME'; } };
      for (var k in extra) o[k] = extra[k];
      return o;
    };
    say('Getting ready.');
    return load(opts.base).then(function () {
      return document.fonts && document.fonts.ready ? document.fonts.ready : null;
    }).then(function () {
      // a first pass only to lay the document out in sheets
      var found = null;
      return window.html2canvas(el, common({ x: 0, y: 0, width: 2, height: 2, scale: 1, onclone: function (doc, copy) { dress(doc, copy, dressOpts); found = paginate(doc, copy, room); } }))
        .then(function () { if (!found || found.edges.length < 2) throw new Error('layout'); return found; });
    }).then(function (found) {
      var edges = found.edges, pages = [];
      for (var i = 0; i < edges.length - 1; i++) if (edges[i + 1] - edges[i] > 1) pages.push([edges[i], edges[i + 1]]);
      // neighbouring pages are drawn together, as far as one canvas allows
      var chunks = [], cur = null;
      pages.forEach(function (pg, n) {
        if (!cur || pg[1] - cur.top > CHUNK) { cur = { top: pg[0], bottom: pg[1], pages: [n] }; chunks.push(cur); } else { cur.bottom = pg[1]; cur.pages.push(n); }
      });
      var doc = new window.jspdf.jsPDF({ unit: 'pt', format: P.name, compress: true, orientation: 'portrait' });
      doc.setProperties({ title: opts.title || 'Sequitur report', subject: opts.kind || '', creator: 'Sequitur', author: 'Sequitur' });
      var sheet = document.createElement('canvas');
      sheet.width = P.w * scale; sheet.height = P.h * scale;
      var ctx = sheet.getContext('2d'), done = 0;
      var chain = Promise.resolve();
      chunks.forEach(function (ch) {
        chain = chain.then(function () {
          say('Drawing page ' + (done + 1) + ' of ' + pages.length + '.');
          return window.html2canvas(el, common({ x: 0, y: ch.top, width: COLUMN, height: Math.ceil(ch.bottom - ch.top), onclone: function (d, copy) { dress(d, copy, dressOpts); replay(copy, found.pushes); } }));
        }).then(function (canvas) {
          ch.pages.forEach(function (n) {
            var pg = pages[n], h = pg[1] - pg[0];
            ctx.fillStyle = bg; ctx.fillRect(0, 0, sheet.width, sheet.height);
            ctx.drawImage(canvas, 0, Math.round((pg[0] - ch.top) * scale), COLUMN * scale, Math.round(h * scale),
              Math.round((P.w - COLUMN) / 2 * scale), TOP * scale, COLUMN * scale, Math.round(h * scale));
            // the foot of every sheet: where it came from, and which sheet it is
            ctx.fillStyle = ink; ctx.textBaseline = 'alphabetic';
            ctx.font = '400 ' + (9.5 * scale) + 'px "Geist Mono", ui-monospace, Menlo, monospace';
            var footY = (P.h - 26) * scale, left = (P.w - COLUMN) / 2 * scale, right = (P.w + COLUMN) / 2 * scale;
            ctx.textAlign = 'left'; ctx.fillText(('Sequitur' + (opts.site ? '  \u00B7  ' + opts.site : '')).toUpperCase(), left, footY);
            ctx.textAlign = 'right'; ctx.fillText((n + 1) + ' / ' + pages.length, right, footY);
            if (n > 0) doc.addPage(P.name, 'portrait');
            doc.addImage(sheet.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, P.wpt, P.hpt, undefined, 'FAST');
            done++;
          });
          canvas.width = canvas.height = 0;   // give the memory back before the next slice
        });
      });
      return chain.then(function () {
        say('Putting the pages together.');
        var blob = new Blob([doc.output('arraybuffer')], { type: 'application/pdf' });
        return { blob: blob, pages: pages.length, filename: 'sequitur-' + slug(opts.title) + '.pdf' };
      });
    });
  }

  return { paper: paper, cutAt: cutAt, pushable: pushable, slug: slug, make: make, LIBS: LIBS, PAPERS: PAPERS, COLUMN: COLUMN, TOP: TOP, BOTTOM: BOTTOM };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = SEQ_PDF;
