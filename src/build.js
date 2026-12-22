/* Build mode. A person gives a thesis. The language model writes arguments for it and against it.
 * This page then tests each one with the prover, finds where the two sides collide, and does the
 * confidence arithmetic. The model's part is labelled "judged". The page's part is "machine-checked".
 */
var SEQ_BUILD = (function () {
  'use strict';

  // ------------------------------------------------------------------ arithmetic
  /* A valid argument cannot be less likely than this, whatever else is true: the uncertainties of the
   * premises add up, and the conclusion can be no more uncertain than their sum. */
  function floorOf(ps) {
    var u = 0;
    ps.forEach(function (p) { u += 1 - Math.min(1, Math.max(0, p)); });
    return Math.max(0, 1 - u);
  }
  /* If the premises are independent of each other, they are all true together this often. */
  function jointIfIndependent(ps) { return ps.reduce(function (a, p) { return a * Math.min(1, Math.max(0, p)); }, 1); }
  /* A thesis and its denial cannot both be more than half likely: the two floors must not pass 100% together. */
  function coherent(floorFor, floorAgainst) { return floorFor + floorAgainst <= 1 + 1e-9; }
  function pct(x) { return Math.round(x * 100) + '%'; }

  // ------------------------------------------------------------------ shapes
  var KINDS = ['fact', 'principle', 'value', 'definition'];
  var RATINGS = ['uncontroversial', 'plausible', 'contestable', 'doubtful'];
  var RATE = { uncontroversial: ['ok', 'Uncontroversial'], plausible: ['ok', 'Plausible'], contestable: ['warn', 'Contestable'], doubtful: ['bad', 'Doubtful'] };
  var START_CONF = { uncontroversial: 95, plausible: 80, contestable: 60, doubtful: 35 };
  var KIND_LABEL = { fact: 'Fact', principle: 'Principle', value: 'Value', definition: 'Definition' };
  var MAX_THESIS = 600, MIN_THESIS = 8, MAX_NOTES = 4000;

  function s(x) { return x === null || x === undefined ? '' : String(x).trim(); }
  function list(x) { return Array.isArray(x) ? x : []; }
  function pick(v, allowed, fallback) { v = s(v).toLowerCase(); return allowed.indexOf(v) >= 0 ? v : fallback; }

  /* Turns the model's reply into the shape the page uses. Returns null if there is nothing to show. */
  function normalize(raw, clean) {
    clean = clean || s;
    if (!raw || typeof raw !== 'object') return null;
    if (raw.refused === true) return { refused: true, reason: s(raw.reason) || 'The thesis cannot be argued for as it stands.' };
    var t = raw.thesis || {};
    var thesis = { reading: s(t.reading), formula: clean(t.formula), denial: s(t.denial) };
    if (/^[~(\[]/.test(thesis.denial) || thesis.denial.indexOf(' ') < 0) thesis.denial = '';   // a formula is not a sentence
    if (!thesis.reading || !thesis.formula) return null;
    var out = { thesis: thesis, vocabulary: normVocab(raw.vocabulary), args: [] };
    out.args = normArgs(raw['for'], 'for', 3, clean).concat(normArgs(raw.against, 'against', 2, clean));
    if (!out.args.length) return null;
    return out;
  }
  function normVocab(v) {
    return list(v).map(function (x) { return { symbol: s(x && x.symbol), meaning: s(x && x.meaning) }; }).filter(function (x) { return x.symbol; }).slice(0, 40);
  }
  function normArgs(xs, side, max, clean) {
    var letter = side === 'for' ? 'F' : 'A';
    return list(xs).slice(0, max).map(function (a, i) { return normArg(a, letter + (i + 1), side, clean); }).filter(Boolean);
  }
  function normArg(a, id, side, clean) {
    if (!a || typeof a !== 'object') return null;
    var prem = list(a.premises).slice(0, 6).map(function (p, k) {
      return { id: id + '.' + (k + 1), reading: s(p && p.reading), formula: (clean || s)(p && p.formula), kind: pick(p && p.kind, KINDS, 'principle'),
        rating: pick(p && p.rating, RATINGS, 'contestable'), objection: s(p && p.objection) };
    }).filter(function (p) { return p.reading && p.formula; });
    if (!prem.length) return null;
    return { id: id, side: side, title: s(a.title) || (side === 'for' ? 'An argument for the thesis' : 'An argument against the thesis'), idea: s(a.idea), premises: prem };
  }
  function conclusionOf(B, a) { return a.side === 'for' ? B.thesis.formula : '~(' + B.thesis.formula + ')'; }

  /* What the prover's result means for one built argument. */
  var STATUS = {
    pending: ['muted', 'Checking', '\u2026', 'The prover is working on this argument.'],
    ok: ['ok', 'Valid, and every line is needed', '\u22A2', 'The conclusion follows from the numbered lines, and it stops following if any one of them is removed.'],
    idle: ['warn', 'Valid, but a line does no work', '\u22A2', 'The conclusion follows, but it would still follow without the line marked below.'],
    connective: ['warn', 'Valid, but one line only links the rest to the conclusion', '\u22A2', 'The line marked below is not a general principle. It only says that the conclusion holds if the other lines do. The argument is valid, but that line carries the whole dispute.'],
    invalid: ['bad', 'Does not follow', '\u22AC', 'The prover found a situation in which every line is true and the conclusion is false.'],
    unknown: ['muted', 'Not settled', '?', 'The prover could not settle this argument within its limits.'],
    syntax: ['bad', 'A formula could not be read', '!', 'At least one formula is not well formed, so the prover could not test this argument.'],
    inconsistent: ['bad', 'Its lines contradict each other', '\u22A5', 'The numbered lines cannot all be true together. Anything follows from a contradiction, so this proves nothing.'],
    disguise: ['bad', 'A line is the conclusion in disguise', '\u22AC', 'One line gives the conclusion all by itself, so the argument assumes what it sets out to show.'],
    error: ['muted', 'Not checked', '?', 'The prover stopped before it finished this argument.']
  };
  function statusOf(c) {
    if (!c) return 'pending';
    if (c.error) return 'error';
    if (c.ok === false) return 'syntax';
    if (c.verdict === 'invalid') return 'invalid';
    if (c.verdict !== 'valid') return 'unknown';
    if (c.premisesConsistent === false) return 'inconsistent';
    if (list(c.alone).length) return 'disguise';
    if (list(c.idle).length) return 'idle';
    if (list(c.connective).length || list(c.hollow).length) return 'connective';
    return 'ok';
  }
  function passes(st) { return st === 'ok' || st === 'idle' || st === 'connective'; }
  function needsMending(st) { return st === 'invalid' || st === 'syntax' || st === 'inconsistent' || st === 'disguise' || st === 'idle' || st === 'connective' || st === 'unknown'; }

  // ------------------------------------------------------------------ the page
  function init(core) {
    var $ = core.$, esc = core.esc, S = core.S, LS_KEY = 'sequitur.v1.build';
    var V = { B: null, checks: {}, crux: {}, stages: [], saved: null, open: {}, tick: null };
    var host = $('#breport'), tabs = $('#btabs'), prog = $('#bprogress');

    function chip(cls, text) { return core.chip(cls, text); }
    function who() { return (V.B && V.B.reader) || (core.HOSTED ? 'the model' : 'Claude'); }
    function prov(kind) {
      return kind === 'machine' ? '<span class="prov machine" title="Computed on this page by the prover or by arithmetic">machine-checked</span>'
        : '<span class="prov judged" title="Written by ' + esc(who()) + '">judged</span>';
    }
    function details(key, summary, body) {
      return '<details class="more" data-key="' + esc(key) + '"' + (V.open[key] ? ' open' : '') + '><summary>' + summary + '</summary><div class="more-body">' + body + '</div></details>';
    }
    function ordinal(n) { return ['first', 'second', 'third', 'fourth'][n] || String(n + 1); }
    function sideArgs(side) { return V.B.args.filter(function (a) { return a.side === side; }); }
    function argName(a) {
      var xs = sideArgs(a.side), i = xs.indexOf(a);
      return (xs.length > 1 ? 'the ' + ordinal(i) + ' argument ' : 'the argument ') + (a.side === 'for' ? 'for' : 'against');
    }
    function lineNo(pid) { return pid.split('.')[1]; }
    function premise(pid) {
      var found = null;
      V.B.args.forEach(function (a) { a.premises.forEach(function (p) { if (p.id === pid) found = p; }); });
      return found;
    }
    function argOf(pid) { var id = pid.split('.')[0]; return V.B.args.filter(function (a) { return a.id === id; })[0]; }
    function conf(p) { var v = V.B.conf && V.B.conf[p.id]; return typeof v === 'number' ? v : START_CONF[p.rating]; }
    function neededPremises(a) {
      var c = V.checks[a.id], idle = c ? list(c.idle) : [];
      return a.premises.filter(function (p) { return idle.indexOf(p.id) < 0; });
    }
    function floorFor(a) { return floorOf(neededPremises(a).map(function (p) { return conf(p) / 100; })); }
    function jointFor(a) { return jointIfIndependent(neededPremises(a).map(function (p) { return conf(p) / 100; })); }

    // ---------------------------------------------------------------- machine checks
    function checkArg(a) {
      var B = V.B;
      return core.logic('checkBuilt', { premises: a.premises.map(function (p) { return { id: p.id, formula: p.formula }; }), conclusion: conclusionOf(B, a), system: 'S5', timeMs: 3000 }, 60000)
        .then(function (r) { if (V.B === B) V.checks[a.id] = r; }, function (e) { if (V.B === B) V.checks[a.id] = { error: String(e && e.message || e) }; });
    }
    function checkAll(only) {
      var chain = Promise.resolve();
      V.B.args.forEach(function (a) { if (!only || only.indexOf(a.id) >= 0) chain = chain.then(function () { return checkArg(a); }); });
      return chain;
    }
    function passing(side) { return sideArgs(side).filter(function (a) { return passes(statusOf(V.checks[a.id])); }); }
    function findCruxes() {
      var B = V.B, chain = Promise.resolve();
      V.crux = {};
      passing('for').forEach(function (f) {
        passing('against').forEach(function (g) {
          chain = chain.then(function () {
            var as = function (a) { return a.premises.map(function (p) { return { id: p.id, formula: p.formula }; }); };
            return core.logic('findCruxes', { pro: as(f), con: as(g), system: 'S5' }, 90000)
              .then(function (r) { if (V.B === B) V.crux[f.id + '|' + g.id] = r; }, function () { if (V.B === B) V.crux[f.id + '|' + g.id] = { together: 'error' }; });
          });
        });
      });
      return chain;
    }

    // ---------------------------------------------------------------- running a build
    var STAGES = [
      { k: 'write', label: 'Write arguments for and against', whoFn: function () { return who(); } },
      { k: 'test', label: 'Test each argument with the prover', whoFn: function () { return 'this page'; } },
      { k: 'mend', label: 'Rewrite the arguments that failed, up to twice', whoFn: function () { return who() + ', tested again by this page'; } },
      { k: 'cross', label: 'Find where the two sides collide', whoFn: function () { return 'this page'; } }
    ];
    function setStage(k, state, note) {
      var st = V.stages.filter(function (x) { return x.k === k; })[0];
      if (!st) return;
      if (state === 'run') st.t0 = Date.now();
      if (state === 'done' || state === 'fail' || state === 'stop' || state === 'skip') st.t1 = Date.now();
      st.state = state; st.note = note || '';
      renderProgress();
    }
    function problemText(a) {
      var c = V.checks[a.id], st = statusOf(c), bits = [STATUS[st][3]];
      if (st === 'syntax') list(c.errors).forEach(function (e) { bits.push((e.id === '__conclusion__' ? 'The thesis formula' : 'Line ' + lineNo(e.id)) + ': ' + e.message + '.'); });
      if (st === 'idle') bits.push('Lines that do no work: ' + list(c.idle).map(lineNo).join(', ') + '. Remove them, or change the argument so that they are needed.');
      if (st === 'disguise') bits.push('Line ' + list(c.alone).map(lineNo).join(', ') + ' entails the conclusion by itself.');
      if (st === 'connective') bits.push('Line ' + list(c.connective).concat(list(c.hollow)).map(lineNo).join(', ') + ' is not a general principle. Replace it with a principle whose variable appears in its "if" part and which does not mention the named thing, and add the particular facts that the principle needs.');
      return bits.join(' ');
    }
    function mendData(failing) {
      var B = V.B;
      return {
        thesis: { reading: B.thesis.reading, formula: B.thesis.formula },
        vocabulary: B.vocabulary,
        arguments: failing.map(function (a) {
          var c = V.checks[a.id] || {};
          var o = { id: a.id, side: a.side, must_entail: conclusionOf(B, a), title: a.title, premises: a.premises.map(function (p) { return { reading: p.reading, formula: p.formula }; }), problem: problemText(a) };
          if (c.countermodel && c.countermodel.lines) o.counterexample = c.countermodel.lines;
          return o;
        })
      };
    }
    function applyMend(raw, failing) {
      var B = V.B, by = {};
      list(raw && raw.arguments).forEach(function (x) { if (x && x.id) by[s(x.id)] = x; });
      var changed = [];
      failing.forEach(function (a) {
        var x = by[a.id]; if (!x) return;
        var n = normArg(x, a.id, a.side, core.cleanFormula); if (!n) return;
        B.args[B.args.indexOf(a)] = n; delete V.checks[a.id]; changed.push(a.id);
      });
      normVocab(raw && raw.vocabulary).forEach(function (v) { if (!B.vocabulary.some(function (w) { return w.symbol === v.symbol; })) B.vocabulary.push(v); });
      return changed;
    }
    function run(thesis, notes) {
      if (S.running) return;
      var msg = $('#input-msg');
      thesis = s(thesis).replace(/\s+/g, ' '); notes = s(notes).slice(0, MAX_NOTES);
      if (thesis.length < MIN_THESIS) { msg.textContent = 'State a thesis in a sentence. For example: Schools should start later in the morning for teenagers.'; msg.hidden = false; return; }
      if (thesis.length > MAX_THESIS) { msg.textContent = 'A thesis can be at most ' + MAX_THESIS + ' characters. Put the claim itself here, and any background under \u201cAdd detail\u201d.'; msg.hidden = false; return; }
      msg.hidden = true;
      var tier = core.depth() === 'quick' ? 'default' : 'complex';
      var B = { source: 'live', startedAt: Date.now(), finishedAt: 0, tier: tier, input: thesis, notes: notes, thesis: null, vocabulary: [], args: [], conf: {}, mended: false };
      V.B = B; V.checks = {}; V.crux = {}; V.open = {};
      V.stages = STAGES.map(function (d) { return { k: d.k, state: 'todo', note: '', t0: 0, t1: 0 }; });
      S.error = null; S.running = true; S.abort = new AbortController();
      clearInterval(V.tick); V.tick = setInterval(renderProgress, 1000);
      core.refresh(); render();
      prog.scrollIntoView({ behavior: 'smooth', block: 'start' });
      var alive = function () { if (V.B !== B) throw { code: 'cancelled' }; if (S.abort && S.abort.signal.aborted) throw { code: 'cancelled' }; };

      core.provider().then(function (pv) {
        if (!pv) throw { code: 'unavailable' };
        B.reader = pv.label(tier); B.via = pv.kind;
        setStage('write', 'run', 'This usually takes under a minute.');
        return core.ask('construct', [thesis, notes], { tier: tier });
      }).then(function (raw) {
        alive();
        var n = normalize(raw, core.cleanFormula);
        if (!n) throw { code: 'invalid_json' };
        if (n.refused) { B.refused = n.reason; throw { code: 'refused_thesis' }; }
        B.thesis = n.thesis; B.vocabulary = n.vocabulary; B.args = n.args;
        setStage('write', 'done', plural(sideArgs('for').length, 'argument', 'arguments') + ' for and ' + sideArgs('against').length + ' against.');
        setStage('test', 'run'); render();
        return checkAll();
      }).then(function () {
        alive();
        var failing = B.args.filter(function (a) { return needsMending(statusOf(V.checks[a.id])); });
        setStage('test', 'done', failing.length ? plural(failing.length, 'argument', 'arguments') + ' did not pass.' : 'Every argument passed.');
        render();
        if (!failing.length) { setStage('mend', 'skip', 'Not needed.'); return null; }
        setStage('mend', 'run');
        // the model gets two chances to rewrite what the prover rejected
        var round = function (n, todo) {
          return core.ask('mend', [mendData(todo)], { tier: tier }).then(function (raw) {
            alive();
            var changed = applyMend(raw, todo);
            B.mended = true;
            return checkAll(changed).then(function () {
              alive();
              var still = B.args.filter(function (a) { return needsMending(statusOf(V.checks[a.id])); });
              render();
              if (still.length && n < 2) return round(n + 1, still);
              setStage('mend', 'done', still.length ? plural(still.length, 'argument', 'arguments') + ' still did not pass, and ' + (still.length === 1 ? 'is' : 'are') + ' shown as failed.' : 'The rewritten arguments passed.');
            });
          });
        };
        return round(1, failing).catch(function (e) {
          if (core.isCancel(e) || (e && e.code === 'cancelled')) throw e;
          // the drafts stand, with their failures shown
          setStage('mend', 'fail', 'The rewrite did not finish. The arguments are shown with their results.');
        });
      }).then(function () {
        alive();
        setStage('cross', 'run'); render();
        return findCruxes();
      }).then(function () {
        alive();
        setStage('cross', 'done');
        finish(B, null);
      }).catch(function (e) { finish(B, e || {}); });
    }
    function plural(n, one, many) { return core.plural(n, one, many); }
    function finish(B, e) {
      if (V.B !== B) return;
      S.running = false; S.abort = null;
      clearInterval(V.tick); V.tick = null;
      if (e) {
        var cancelled = core.isCancel(e) || e.code === 'cancelled';
        V.stages.forEach(function (st) { if (st.state === 'run') { st.state = cancelled ? 'stop' : 'fail'; st.t1 = Date.now(); st.note = cancelled ? 'Stopped before it finished.' : 'This step did not finish.'; } });
        if (e.code === 'unavailable' || e.code === 'not_granted' || e.code === 'sampling_disabled') S.unavailable = true;
        core.hostedFailure(e.code);
        S.error = cancelled ? 'The build was stopped. Nothing was kept. You can start it again.'
          : e.code === 'refused_thesis' ? 'No arguments were built. ' + (B.refused || '')
          : core.errorCopy(e.code) + ' Nothing was kept. You can start the build again.';
        if (!B.thesis) { V.B = null; core.refresh(); showStart(true); return; }
      }
      if (B.thesis && B.args.length && !e) { B.finishedAt = Date.now(); save(); }
      core.refresh(); render();
      if (!e) host.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    function stop() { if (S.running && S.abort) S.abort.abort(); }

    // ---------------------------------------------------------------- saving and showing
    function save() {
      V.saved = core.clone(V.B);
      try { localStorage.setItem(LS_KEY, JSON.stringify(V.B)); } catch (e) { /* storage is optional */ }
    }
    function loadSaved() {
      try {
        var B = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
        if (B && B.source === 'live' && B.thesis && Array.isArray(B.args) && B.args.length) return B;
      } catch (e) { /* storage is optional */ }
      return null;
    }
    function show(B, quiet) {
      V.B = B; V.checks = {}; V.crux = {}; V.open = {}; V.stages = [];
      B.conf = B.conf || {};
      if (!quiet) S.error = null;
      core.refresh(); render();
      return checkAll().then(function () { if (V.B === B) render(); return findCruxes(); }).then(function () { if (V.B === B && !S.running) render(); });
    }
    function showExample(quiet) {
      var ex = typeof SEQ_BUILD_EXAMPLE !== 'undefined' ? SEQ_BUILD_EXAMPLE : null;
      if (!ex) return Promise.resolve();
      var n = normalize(core.clone(ex), core.cleanFormula);
      return show({ source: 'example', reader: 'Claude', input: ex.input, notes: '', thesis: n.thesis, vocabulary: n.vocabulary, args: n.args, conf: {} }, quiet);
    }
    function showStart(quiet) { return V.saved ? show(core.clone(V.saved), quiet) : showExample(quiet); }

    // ---------------------------------------------------------------- rendering
    function render() { renderTabs(); renderProgress(); renderReport(); }
    function renderTabs() {
      var off = S.running ? ' disabled' : '', B = V.B;
      var onEx = B && B.source === 'example', h = '<button type="button" class="tab' + (onEx ? ' on' : '') + '" data-build="example" aria-pressed="' + (onEx ? 'true' : 'false') + '"' + off + '>Later school start</button>';
      if (V.saved) { var onMine = B && B.source === 'live'; h += '<button type="button" class="tab mine' + (onMine ? ' on' : '') + '" data-build="saved" aria-pressed="' + (onMine ? 'true' : 'false') + '"' + off + '>Your last build</button>'; }
      tabs.innerHTML = h;
    }
    function renderProgress() {
      var B = V.B, shown = B && B.source === 'live' && V.stages.length && (S.running || V.stages.some(function (x) { return x.state === 'fail' || x.state === 'stop'; }));
      prog.hidden = !shown;
      if (!shown) { prog.innerHTML = ''; return; }
      var h = '<div class="phead"><h2 class="sec-title">' + (S.running ? 'Building the arguments' : 'This build did not finish') + '</h2>' + (S.running ? '<button type="button" class="btn small ghost" data-build="stop">Stop</button>' : '') + '</div><ol class="stages">';
      V.stages.forEach(function (st, i) {
        var d = STAGES[i], cls = st.state === 'skip' ? 'done' : st.state, mark = st.state === 'done' || st.state === 'skip' ? '\u2713' : st.state === 'fail' ? '!' : st.state === 'stop' ? '\u2013' : st.state === 'run' ? '' : String(i + 1);
        var time = st.state === 'run' ? core.secs(Date.now() - st.t0) : (st.t1 && st.t0 ? core.secs(st.t1 - st.t0) : '');
        h += '<li class="stage ' + cls + '"><span class="smark" aria-hidden="true">' + mark + '</span><div><span class="slabel">' + esc(d.label) + '</span> <span class="swho">' + esc(d.whoFn()) + '</span>' +
          (st.note ? '<div class="snote">' + esc(st.note) + '</div>' : '') + '</div><span class="stime">' + esc(time) + '</span></li>';
      });
      prog.innerHTML = h + '</ol>';
    }
    function renderReport() {
      var B = V.B;
      if (!B || !B.thesis) { host.innerHTML = ''; return; }
      host.innerHTML = renderBanner(B) + renderThesis(B) + renderSide(B, 'for') + renderSide(B, 'against') + renderCruxes(B) + renderCaveats(B) + renderExport();
    }
    function renderBanner(B) {
      if (B.source === 'example') return '<div class="banner"><span class="banner-tag">Worked example</span><p>Claude wrote these arguments in advance for the thesis below. The prover and the arithmetic ran in your browser just now.</p></div>';
      var bits = ['Built for your thesis'];
      if (B.finishedAt && B.startedAt) bits.push('in ' + core.secs(B.finishedAt - B.startedAt));
      bits.push(B.via === 'free' || B.via === 'key' ? 'written by ' + who() : B.tier === 'complex' ? 'thorough setting' : 'quicker setting');
      return '<div class="banner"><span class="banner-tag mine">Your build</span><p>' + esc(bits.join(', ')) + '.' + (B.mended ? ' At least one argument was rewritten after the prover rejected its first version.' : '') + '</p></div>';
    }
    function counts(B) {
      var f = passing('for').length, g = passing('against').length, ft = sideArgs('for').length, gt = sideArgs('against').length;
      return { f: f, g: g, ft: ft, gt: gt, pending: B.args.some(function (a) { return !V.checks[a.id]; }) };
    }
    function renderThesis(B) {
      var c = counts(B), c0 = V.checks[(B.args[0] || {}).id] || {};
      var tf = B.args[0] && B.args[0].side === 'for' && c0.pretty && c0.pretty.__conclusion__ ? c0.pretty.__conclusion__ : B.thesis.formula;
      var line = c.pending ? 'The prover is testing the arguments.'
        : plural(c.f, 'argument', 'arguments') + ' for the thesis and ' + c.g + ' against it passed the prover. ' +
          (c.f + c.g ? 'Each of those is valid, and none of them assumes its own conclusion.' : 'None of the arguments passed, so there is nothing here to rely on.') +
          (c.f < c.ft || c.g < c.gt ? ' ' + plural((c.ft - c.f) + (c.gt - c.g), 'argument', 'arguments') + ' did not pass, and ' + ((c.ft - c.f) + (c.gt - c.g) === 1 ? 'is' : 'are') + ' shown as failed.' : '');
      var vocab = B.vocabulary.length ? details('vocab', 'What the symbols mean', '<dl class="vocab">' + B.vocabulary.map(function (v) { return '<div><dt>' + esc(v.symbol) + '</dt><dd>' + esc(v.meaning) + '</dd></div>'; }).join('') + '</dl>') : '';
      return '<section class="verdict thesis" aria-label="Thesis"><div class="vglyph" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="6.2" r="2.7"/><circle cx="5.4" cy="17.6" r="2.7"/><circle cx="18.6" cy="17.6" r="2.7"/></svg></div><div>' +
        '<p class="kicker">Thesis</p><h2 class="vlabel">' + esc(B.thesis.reading) + '</h2>' +
        '<p class="formula">' + esc(tf) + '</p>' +
        '<p class="vhead"><mark>A valid argument shows what a thesis costs. It does not show that the thesis is true.</mark></p>' +
        '<p class="vexp">' + esc(line) + '</p>' +
        '<dl class="tally"><div><dt>' + prov('machine') + '</dt><dd>Validity, whether each line is needed, consistency, where the sides collide, and the confidence arithmetic.</dd></div>' +
        '<div><dt>' + prov('judged') + '</dt><dd>The lines themselves, their ratings and the objections, written by ' + esc(who()) + '.</dd></div></dl>' +
        vocab + '</div></section>';
    }
    function renderSide(B, side) {
      var xs = sideArgs(side);
      if (!xs.length) return '';
      var h = '<section class="block"><h2 class="sec-title">' + (side === 'for' ? 'The case for the thesis' : 'The case against the thesis') + '</h2><p class="sec-lead">' +
        (side === 'for' ? 'To accept the thesis by one of these routes, you have to accept every numbered line of it.' : 'These arguments conclude that the thesis is false. To reject the thesis by one of these routes, you have to accept every numbered line of it.') + '</p>';
      xs.forEach(function (a, i) { h += renderArg(B, a, i, xs.length); });
      return h + '</section>';
    }
    function renderArg(B, a, idx, total) {
      var c = V.checks[a.id], st = statusOf(c), S0 = STATUS[st], ok = passes(st);
      var cls = S0[0] === 'muted' ? '' : S0[0];
      var errs = {}; if (c && c.ok === false) list(c.errors).forEach(function (e) { errs[e.id] = e.message; });
      var idle = c ? list(c.idle) : [], conn = c ? list(c.connective).concat(list(c.hollow)) : [], alone = c ? list(c.alone) : [];
      var h = '<article class="sheet ' + cls + '" id="b-' + a.id + '"><div class="sheet-head"><p class="kicker">Argument ' + (a.side === 'for' ? 'for' : 'against') + ' the thesis' + (total > 1 ? ', ' + (idx + 1) + ' of ' + total : '') + '</p><h3>' + esc(a.title) + '</h3>' +
        '<div class="sheet-verdict"><span class="sglyph" aria-hidden="true">' + S0[2] + '</span>' + chip(S0[0], S0[1]) + (st === 'pending' ? '' : prov('machine')) + '</div>' +
        (a.idea ? '<p class="sheet-sum">' + esc(a.idea) + '</p>' : '') + '<p class="sheet-note">' + esc(S0[3]) + '</p></div><ol class="lines">';
      a.premises.forEach(function (p, k) {
        var pretty = c && c.pretty && c.pretty[p.id] ? c.pretty[p.id] : p.formula, r = RATE[p.rating], tags = '<span class="tag">' + KIND_LABEL[p.kind] + '</span>';
        if (idle.indexOf(p.id) >= 0) tags += '<span class="tag idle">does no work</span>';
        if (conn.indexOf(p.id) >= 0) tags += '<span class="tag idle">only links the rest to the conclusion</span>';
        if (alone.indexOf(p.id) >= 0) tags += '<span class="tag idle">gives the conclusion by itself</span>';
        h += '<li class="line"><span class="ln">' + (k + 1) + '</span><div><p class="reading">' + esc(p.reading) + '</p>' +
          '<p class="formula' + (errs[p.id] ? ' err' : '') + '">' + (errs[p.id] ? '<span class="raw">' + esc(p.formula) + '</span>' : esc(pretty)) + '</p>' +
          (errs[p.id] ? '<p class="ferr">' + esc(errs[p.id]) + '.</p>' : '') + '<p class="tags">' + tags + '</p>' +
          '<div class="assess">' + chip(r[0], r[1]) + prov('judged') + (p.objection ? '<p><span class="lbl">Strongest objection</span>' + esc(p.objection) + '</p>' : '') + '</div>' +
          (ok && idle.indexOf(p.id) < 0 ? '<div class="conf"><label for="conf-' + p.id + '">Your confidence in this line</label><input type="range" id="conf-' + p.id + '" min="0" max="100" step="5" value="' + conf(p) + '" data-conf="' + p.id + '"><output for="conf-' + p.id + '">' + conf(p) + '%</output></div>' : '') +
          '</div></li>';
      });
      var cpretty = c && c.pretty && c.pretty.__conclusion__ ? c.pretty.__conclusion__ : conclusionOf(B, a);
      h += '<li class="line therefore"><span class="ln" aria-label="Therefore">\u2234</span><div><p class="reading">' + esc(a.side === 'for' ? B.thesis.reading : (B.thesis.denial || 'It is not the case that: ' + B.thesis.reading)) + '</p>' +
        '<p class="formula' + (errs.__conclusion__ ? ' err' : '') + '">' + esc(cpretty) + '</p>' + (errs.__conclusion__ ? '<p class="ferr">' + esc(errs.__conclusion__) + '.</p>' : '') +
        (ok ? '<p class="qed">\u220E Follows from the lines above.</p><p class="floor" data-floor="' + a.id + '">' + floorHtml(a) + '</p>' : '') + '</div></li></ol>';
      if (st === 'invalid' && c.countermodel && c.countermodel.lines) {
        h += details('cm-' + a.id, 'The counterexample ' + prov('machine'), '<p>In this situation every line is true and the conclusion is false.</p><ul class="cm">' + c.countermodel.lines.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('') + '</ul>');
      }
      if (ok && c.proof && c.proof.length) {
        h += details('pf-' + a.id, 'How the prover established this ' + prov('machine'), '<p>This is the prover\u2019s own derivation. It assumes that the conclusion is false and derives a contradiction.</p><ol class="proof">' +
          c.proof.map(function (step) { return '<li><span class="pf">' + esc(step.text || step.formula || '') + '</span>' + (step.why || step.from ? '<span class="pw">' + esc(step.why || ('from ' + list(step.from).join(', '))) + '</span>' : '') + '</li>'; }).join('') + '</ol>');
      }
      return h + '</article>';
    }
    function floorHtml(a) {
      var f = floorFor(a), j = jointFor(a), n = neededPremises(a).length;
      return prov('machine') + ' With the confidence shown on each line, logic alone guarantees at least <b>' + pct(f) + '</b> for this conclusion.' +
        (n > 1 && Math.round(j * 100) > Math.round(f * 100) ? ' If the lines were independent of each other, it would be at least ' + pct(j) + '.' : '');
    }
    function lineRef(pid) { var a = argOf(pid); return 'line ' + lineNo(pid) + ' of ' + argName(a); }
    function quoteLine(pid) { var p = premise(pid), a = argOf(pid); return '<div class="clash-line"><span class="lbl">' + esc(cap(argName(a)) + ', line ' + lineNo(pid)) + '</span><p>' + esc(p.reading) + '</p></div>'; }
    function cap(x) { return core.cap(x); }
    function renderCruxes(B) {
      var fs = passing('for'), gs = passing('against');
      var h = '<section class="block"><h2 class="sec-title">Where the two sides collide</h2>';
      if (B.args.some(function (a) { return !V.checks[a.id]; })) return h + '<p class="sec-lead">The prover is still testing the arguments.</p></section>';
      if (!fs.length || !gs.length) return h + '<p class="sec-lead">This needs at least one passing argument on each side. ' + (!fs.length && !gs.length ? 'Neither side has one.' : !fs.length ? 'The case for has none.' : 'The case against has none.') + '</p></section>';
      h += '<p class="sec-lead">An argument for the thesis and an argument against it cannot both have all their lines true. The prover finds the smallest group of lines that cannot stand together. That group is what the disagreement is about.</p><ul class="over">';
      var wholes = [], shown = 0;
      fs.forEach(function (f) {
        gs.forEach(function (g) {
          var key = f.id + '|' + g.id, r = V.crux[key], all = f.premises.length + g.premises.length;
          // pairs with nothing smaller than the whole to report are gathered into one block at the end
          if (r && r.together === 'valid' && !r.clashes.length && !(r.core && r.core.length < all)) { wholes.push([f, g, key]); return; }
          shown++;
          h += '<li class="crux"><div class="step-head">' + chip('muted', cap(argName(f))) + chip('muted', cap(argName(g))) + (r && r.together === 'valid' ? prov('machine') : '') + '</div>';
          if (!r) h += '<p>The prover is comparing these two arguments.</p>';
          else if (r.together !== 'valid') h += '<p>The prover could not show that these two arguments contradict each other, so it has no collision to report here.</p>';
          else if (r.clashes.length) {
            r.clashes.forEach(function (pair) {
              h += '<p class="claim">These two lines contradict each other directly.</p>' + quoteLine(pair[0]) + '<p class="versus">against</p>' + quoteLine(pair[1]);
            });
            h += '<p>Nobody can accept both. Whoever is right about ' + (r.clashes.length === 1 ? 'this pair' : 'these pairs') + ' wins this exchange, so this is where the evidence matters most.</p>';
          } else {
            h += '<p class="claim">These ' + r.core.length + ' lines cannot all be true.</p>' + r.core.map(quoteLine).join('') + '<p>No two of them contradict each other directly, but together they do. Anyone who accepts all but one of them has to reject the last.</p>';
          }
          h += '<p class="coh" data-coh="' + key + '">' + cohHtml(f, g) + '</p></li>';
        });
      });
      if (wholes.length) {
        var one = wholes.length === 1;
        h += '<li class="crux"><div class="step-head">' + prov('machine') + '</div><p class="claim">' + (one ? (shown ? 'One other pair of arguments collides only as a whole.' : 'These two arguments collide only as wholes.') : (shown ? 'The other ' + wholes.length + ' pairs of arguments collide only as wholes.' : 'These arguments collide only as wholes.')) + '</p>' +
          '<p>In ' + (one ? 'this pair' : 'each of these pairs') + ', each argument, taken complete, rules the other out. No smaller group of their lines is contradictory. To reject one of them you have to give up at least one of its lines, and logic does not say which.</p>';
        wholes.forEach(function (w) {
          h += '<div class="pair"><div class="step-head">' + chip('muted', cap(argName(w[0]))) + chip('muted', cap(argName(w[1]))) + '</div><p class="coh" data-coh="' + w[2] + '">' + cohHtml(w[0], w[1]) + '</p></div>';
        });
        h += '</li>';
      }
      return h + '</ul></section>';
    }
    function cohHtml(f, g) {
      var a = floorFor(f), b = floorFor(g);
      if (coherent(a, b)) return prov('machine') + ' Your confidences give at least ' + pct(a) + ' to the thesis and at least ' + pct(b) + ' to its denial. Those can both hold.';
      return prov('machine') + ' <b>Your confidences do not fit together.</b> They give at least ' + pct(a) + ' to the thesis and at least ' + pct(b) + ' to its denial, which adds up to more than 100%. At least one line deserves less confidence than you gave it.';
    }
    function renderCaveats(B) {
      return '<section class="block"><h2 class="sec-title">How far to trust this</h2><ul class="plain">' +
        '<li>The prover\u2019s results are exact for the formulas shown. Whether a formula says what its sentence says is a judgment, which is why both are displayed.</li>' +
        '<li>A valid argument can have false lines. These arguments show what follows from what. They do not show which side is right.</li>' +
        '<li>' + esc(cap(who())) + ' wrote the lines, and could have written others. A stronger argument for either side may exist.</li>' +
        '<li>The confidence figures are floors. They say how low the conclusion can go, given your numbers. They do not say how likely it is.</li></ul></section>';
    }
    function renderExport() {
      return '<section class="block export"><button type="button" class="btn small ghost" data-build="copy">Copy this as Markdown</button><span class="fine" id="bcopy-msg" role="status"></span></section>';
    }
    function markdown(B) {
      B = B || V.B; if (!B || !B.thesis) return '';
      var L = ['# Arguments for and against a thesis', '', '**Thesis.** ' + B.thesis.reading, '', '`' + B.thesis.formula + '`', '',
        'A valid argument shows what a thesis costs. It does not show that the thesis is true.', '',
        '[machine] marks what the prover or arithmetic established. [judged] marks what ' + who() + ' wrote.', ''];
      ['for', 'against'].forEach(function (side) {
        var xs = sideArgs(side); if (!xs.length) return;
        L.push('## The case ' + side + ' the thesis', '');
        xs.forEach(function (a, i) {
          var c = V.checks[a.id], st = statusOf(c);
          L.push('### ' + (i + 1) + '. ' + a.title, '', '[machine] ' + STATUS[st][1] + '. ' + STATUS[st][3], '');
          if (a.idea) L.push(a.idea, '');
          a.premises.forEach(function (p, k) {
            L.push((k + 1) + '. ' + p.reading, '   - `' + (c && c.pretty && c.pretty[p.id] ? c.pretty[p.id] : p.formula) + '`', '   - [judged] ' + RATE[p.rating][1] + '. ' + (p.objection ? 'Strongest objection: ' + p.objection : ''));
          });
          L.push('', 'Therefore: ' + (side === 'for' ? B.thesis.reading : (B.thesis.denial || 'It is not the case that: ' + B.thesis.reading)), '');
          if (passes(st)) L.push('[machine] With confidences of ' + neededPremises(a).map(function (p) { return conf(p) + '%'; }).join(', ') + ' in the lines, logic alone guarantees at least ' + pct(floorFor(a)) + ' for this conclusion.', '');
        });
      });
      var fs = passing('for'), gs = passing('against');
      if (fs.length && gs.length) {
        L.push('## Where the two sides collide', '');
        fs.forEach(function (f) { gs.forEach(function (g) {
          var r = V.crux[f.id + '|' + g.id]; if (!r || r.together !== 'valid') return;
          var head = cap(argName(f)) + ' and ' + argName(g) + ': ';
          if (r.clashes.length) L.push('[machine] ' + head + r.clashes.map(function (pr) { return lineRef(pr[0]) + ' contradicts ' + lineRef(pr[1]); }).join('; ') + '.', '');
          else if (r.core && r.core.length < f.premises.length + g.premises.length) L.push('[machine] ' + head + 'these lines cannot all be true: ' + r.core.map(lineRef).join('; ') + '.', '');
          else L.push('[machine] ' + head + 'they collide only as wholes.', '');
        }); });
      }
      return L.join('\n');
    }

    // ---------------------------------------------------------------- events
    host.addEventListener('input', function (e) {
      var t = e.target, pid = t && t.getAttribute && t.getAttribute('data-conf');
      if (!pid || !V.B) return;
      var v = Math.max(0, Math.min(100, Number(t.value) || 0));
      V.B.conf[pid] = v;
      var out = t.parentNode.querySelector('output'); if (out) out.textContent = v + '%';
      var a = argOf(pid), fl = host.querySelector('[data-floor="' + a.id + '"]'); if (fl) fl.innerHTML = floorHtml(a);
      [].forEach.call(host.querySelectorAll('[data-coh]'), function (el) {
        var ids = el.getAttribute('data-coh').split('|'), f = V.B.args.filter(function (x) { return x.id === ids[0]; })[0], g = V.B.args.filter(function (x) { return x.id === ids[1]; })[0];
        if (f && g) el.innerHTML = cohHtml(f, g);
      });
    });
    host.addEventListener('change', function (e) { if (e.target && e.target.getAttribute && e.target.getAttribute('data-conf') && V.B && V.B.source === 'live') save(); });
    host.addEventListener('toggle', function (e) { var k = e.target && e.target.getAttribute && e.target.getAttribute('data-key'); if (k) V.open[k] = e.target.open; }, true);
    host.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-build="copy"]') : null; if (!b) return;
      var text = markdown(), msg = $('#bcopy-msg');
      var done = function (ok) { msg.textContent = ok ? 'Copied.' : 'Copying is blocked here. Select the text of the page instead.'; };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); }); else done(false);
    });
    tabs.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-build]') : null; if (!b || S.running) return;
      if (b.getAttribute('data-build') === 'saved') { if (V.saved) show(core.clone(V.saved)); } else showExample();
      host.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    prog.addEventListener('click', function (e) { var b = e.target.closest ? e.target.closest('[data-build="stop"]') : null; if (b) stop(); });

    V.saved = loadSaved();
    return { run: run, stop: stop, show: show, showExample: showExample, start: function () { return showStart(true); }, markdown: markdown, state: V, limits: { min: MIN_THESIS, max: MAX_THESIS } };
  }

  return { floorOf: floorOf, jointIfIndependent: jointIfIndependent, coherent: coherent, normalize: normalize, statusOf: statusOf, passes: passes,
    needsMending: needsMending, conclusionOf: conclusionOf, START_CONF: START_CONF, init: init };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = SEQ_BUILD;
