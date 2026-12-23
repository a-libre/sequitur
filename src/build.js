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
  var BRIEF = typeof SEQ_BRIEF !== 'undefined' ? SEQ_BRIEF : (typeof require !== 'undefined' ? require('./brief.js') : null);
  var KINDS = ['fact', 'principle', 'value', 'definition'];
  var RATINGS = ['uncontroversial', 'plausible', 'contestable', 'doubtful'];
  var VERDICTS = ['holds', 'contestable', 'fails'];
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
    var prem = normPremises(a.premises, id, clean, 6);
    if (!prem.length) return null;
    return { id: id, side: side, title: s(a.title) || (side === 'for' ? 'An argument for the thesis' : 'An argument against the thesis'), idea: s(a.idea), premises: prem };
  }
  function normPremises(xs, prefix, clean, max) {
    return list(xs).slice(0, max || 6).map(function (p, k) {
      var o = { id: prefix + '.' + (k + 1), reading: s(p && p.reading), short: s(p && p.short).slice(0, 120), formula: (clean || s)(p && p.formula), kind: pick(p && p.kind, KINDS, 'principle'),
        rating: pick(p && p.rating, RATINGS, 'contestable'), objection: s(p && p.objection) };
      // a worked example carries the argument under a line with it
      var sub = p && p.support ? normSupport(p.support, o.id, clean) : null;
      if (sub) o.sub = sub;
      return o;
    }).filter(function (p) { return p.reading && p.formula; });
  }
  /* The argument under one line, as the model gave it: a leaf, or a few premises. Returns null if it is neither. */
  function normSupport(x, pid, clean) {
    if (!x || typeof x !== 'object') return null;
    if (x.leaf === true) return { leaf: true, basis: s(x.basis) };
    var prem = normPremises(x.premises, pid, clean, 4);
    if (!prem.length) return null;
    return { leaf: false, idea: s(x.idea), premises: prem };
  }
  /* Calls fn on every line of the tree under these premises, top lines included. */
  function walk(premises, fn) {
    list(premises).forEach(function (p) { fn(p); if (p.sub && p.sub.premises) walk(p.sub.premises, fn); });
  }
  function lowerFirst(t) { t = s(t); return /^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t; }
  /* What the brief of one built argument has to say: every line that does work, then the conclusion.
   * It has the shape that the brief module expects, so the same writer, second reader and prover test serve both modes.
   * idle lists the ids of lines that the prover found to do no work. */
  function briefPlan(B, a, idle) {
    var claims = [], byId = {}, prem = [];
    a.premises.forEach(function (p, k) {
      if (list(idle).indexOf(p.id) >= 0) return;
      var c = { id: a.id + '.P' + (k + 1), arg: a.id, line: 'P' + (k + 1), role: 'stated', text: p.reading, formula: p.formula };
      claims.push(c); byId[c.id] = c; prem.push(c.id);
    });
    var end = { id: a.id + '.C', arg: a.id, line: 'C', role: 'conclusion', formula: conclusionOf(B, a), from: prem,
      text: a.side === 'for' ? B.thesis.reading : (B.thesis.denial || 'It is false that ' + lowerFirst(B.thesis.reading)) };
    claims.push(end); byId[end.id] = end;
    return { ok: true, thesis: B.thesis.reading, claims: claims, byId: byId, main: end.id, vocabulary: B.vocabulary, modal: null,
      names: BRIEF ? BRIEF.names(claims.map(function (c) { return c.formula; })) : [],
      args: [{ id: a.id, title: a.title, system: 'S5', premises: prem, conclusion: end.id, main: true }] };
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

  /* The referee is a second reading that looks for false lines. An argument with a line that fails is set apart. */
  function rejected(a) { return list(a && a.premises).some(function (p) { return p.verdict === 'fails'; }); }
  /* Writes the referee's findings onto the lines of these arguments. Returns how many lines it judged. */
  function applyReferee(raw, args) {
    var by = {}, n = 0;
    list(raw && raw.lines).forEach(function (x) { if (x && x.id) by[s(x.id)] = x; });
    list(args).forEach(function (a) {
      a.premises.forEach(function (p) {
        var x = by[p.id]; if (!x) return;
        var v = pick(x.verdict, VERDICTS, 'contestable'), r = pick(x.rating, RATINGS, v === 'holds' ? 'plausible' : 'contestable');
        if (v === 'fails') r = 'doubtful';
        else if (v === 'contestable' && (r === 'uncontroversial' || r === 'plausible')) r = 'contestable';
        p.verdict = v; p.rating = r; p.by = 'referee';
        // a counterexample is shown as one only where the line falls; otherwise it is an objection like any other
        p.counter = v === 'fails' ? s(x.counterexample) : ''; p.repair = v === 'fails' ? s(x.repair) : '';
        if (s(x.objection)) p.objection = s(x.objection);
        else if (v !== 'fails' && s(x.counterexample)) p.objection = s(x.counterexample);
        n++;
      });
    });
    return n;
  }
  function needsMending(st) { return st === 'invalid' || st === 'syntax' || st === 'inconsistent' || st === 'disguise' || st === 'idle' || st === 'connective' || st === 'unknown'; }

  // ------------------------------------------------------------------ the page
  function init(core) {
    var $ = core.$, esc = core.esc, S = core.S, LS_KEY = 'sequitur.v1.build';
    var VIEW_KEY = 'sequitur.v1.bview';
    var V = { B: null, checks: {}, crux: {}, stages: [], saved: null, open: {}, tick: null, view: 'summary', growing: {}, briefChecks: {} };
    try { if (localStorage.getItem(VIEW_KEY) === 'detail') V.view = 'detail'; } catch (e) { /* storage is optional */ }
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
    function keptArgs(side) { var k = sideArgs(side).filter(function (a) { return !rejected(a); }); return k.length ? k : sideArgs(side); }
    // an argument with a rejected line is set apart only while another argument on its side stands
    function setApart(a) { return rejected(a) && sideArgs(a.side).some(function (x) { return !rejected(x); }); }
    function argName(a) {
      var xs = setApart(a) ? sideArgs(a.side) : keptArgs(a.side), i = xs.indexOf(a);
      if (i < 0) { xs = sideArgs(a.side); i = xs.indexOf(a); }
      return (xs.length > 1 ? 'the ' + ordinal(i) + ' argument ' : 'the argument ') + (a.side === 'for' ? 'for' : 'against');
    }
    function lineNo(pid) { return pid.split('.')[1]; }
    function premise(pid) {
      var found = null;
      V.B.args.forEach(function (a) { walk(a.premises, function (p) { if (p.id === pid) found = p; }); });
      return found;
    }
    function subKey(p) { return 'sub:' + p.id; }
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
    function checkSub(p) {
      var B = V.B;
      return core.logic('checkBuilt', { premises: p.sub.premises.map(function (q) { return { id: q.id, formula: q.formula }; }), conclusion: p.formula, system: 'S5', timeMs: 3000 }, 60000)
        .then(function (r) { if (V.B === B) V.checks[subKey(p)] = r; }, function (e) { if (V.B === B) V.checks[subKey(p)] = { error: String(e && e.message || e) }; });
    }
    function checkSubs(ps) {
      var chain = Promise.resolve();
      ps.forEach(function (p) { if (p.sub && p.sub.premises) chain = chain.then(function () { return checkSub(p); }); });
      return chain;
    }
    function checkTree() {
      var all = [];
      V.B.args.forEach(function (a) { walk(a.premises, function (p) { if (p.sub && p.sub.premises) all.push(p); }); });
      return checkSubs(all);
    }
    function validArgs(side) { return sideArgs(side).filter(function (a) { return passes(statusOf(V.checks[a.id])); }); }
    // the arguments that the report relies on: valid, and with no line knocked down by the referee
    function standing(side) { return validArgs(side).filter(function (a) { return !rejected(a); }); }
    // where no argument on a side stands, the valid ones are used all the same, so that the report is never empty
    function passing(side) { var st = standing(side); return st.length ? st : validArgs(side); }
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
      { k: 'referee', label: 'Challenge every line, and rewrite an argument if a line falls', whoFn: function () { return who() + ', in a second reading'; } },
      { k: 'cross', label: 'Find where the two sides collide', whoFn: function () { return 'this page'; } },
      { k: 'brief', label: 'Write each argument in plain language', whoFn: function () { return who() + ', tested by the prover'; } },
      { k: 'support', label: 'Build the argument under each line', whoFn: function () { return who() + ', tested by this page'; } }
    ];
    function setStage(k, state, note) {
      var st = V.stages.filter(function (x) { return x.k === k; })[0];
      if (!st) return;
      if (state === 'run') st.t0 = Date.now();
      if (state === 'done' || state === 'fail' || state === 'stop' || state === 'skip') st.t1 = Date.now();
      st.state = state; st.note = note || '';
      renderProgress();
    }
    function noteStage(k, note) { var st = V.stages.filter(function (x) { return x.k === k; })[0]; if (st) { st.note = note; renderProgress(); } }
    function refereeData(args) {
      var B = V.B;
      return {
        thesis: B.thesis.reading,
        arguments: args.map(function (a) {
          return { id: a.id, side: a.side === 'for' ? 'for the thesis' : 'against the thesis', concludes: a.side === 'for' ? B.thesis.reading : (B.thesis.denial || 'It is not the case that: ' + B.thesis.reading),
            lines: a.premises.map(function (p) { return { id: p.id, kind: p.kind, says: p.reading }; }) };
        })
      };
    }
    function reviseData(weak) {
      var B = V.B;
      return {
        thesis: { reading: B.thesis.reading, formula: B.thesis.formula },
        vocabulary: B.vocabulary,
        arguments: weak.map(function (a) {
          var bad = a.premises.filter(function (p) { return p.verdict === 'fails'; });
          return { id: a.id, side: a.side, must_entail: conclusionOf(B, a), title: a.title, premises: a.premises.map(function (p) { return { reading: p.reading, formula: p.formula }; }),
            problem: 'The prover accepts this argument, but the referee rejected it. ' + bad.map(function (p) {
              return 'Line ' + lineNo(p.id) + ' fails' + (p.counter ? ': ' + p.counter : '.') + (p.objection && p.objection !== p.counter ? ' ' + p.objection : '') + (p.repair ? ' Suggested repair: ' + p.repair : '');
            }).join(' ') };
        })
      };
    }
    // ---------------------------------------------------------------- the plain-language brief of each argument
    function planFor(a) { return briefPlan(V.B, a, list((V.checks[a.id] || {}).idle)); }
    // The prover's verdict on a brief is never stored. It is worked out again whenever a build is shown.
    function recheckBriefs(B) {
      var chain = Promise.resolve();
      B.args.forEach(function (a) {
        if (!a.brief || !list(a.brief.sentences).length || !passes(statusOf(V.checks[a.id]))) return;
        chain = chain.then(function () { return BRIEF.check(planFor(a), a.brief, core.logic); }).then(function (c) { if (V.B === B) V.briefChecks[a.id] = c; }, function () { /* an untested brief says so */ });
      });
      return chain;
    }
    /* Write one argument as prose, then test the prose itself: a second call turns the sentences back into logic
     * without seeing the argument, and the prover runs on that. One rewrite is allowed, for a draft that breaks the
     * writing rules or that the prover does not confirm. A draft that still leaves a line out is replaced by the lines themselves. */
    function writeBriefFor(a, tier, alive) {
      var plan = planFor(a);
      var settle = function (b, c) { a.brief = b; V.briefChecks[a.id] = c; };
      var attempt = function (n, previous) {
        return core.ask('brief', [BRIEF.writerData(plan, previous)], { tier: tier }).then(function (raw) {
          alive();
          var b = BRIEF.normalize(raw, plan), found = BRIEF.problems(b, plan);
          var draft = function (problems) { return { sentences: b.sentences.map(function (x) { return { text: x.text, says: x.says }; }), problems: problems }; };
          if (n === 1 && (found.hard.length || found.soft.length)) return attempt(2, draft(found.hard.concat(found.soft)));
          b = BRIEF.strip(b, plan);
          if (!b.sentences.length || BRIEF.problems(b, plan).hard.length) {
            var plain = BRIEF.assemble(plan);
            return BRIEF.check(plan, plain, core.logic).then(function (c) { alive(); settle(plain, c); });
          }
          return core.ask('readback', [BRIEF.readerData(plan, b)], { tier: tier }).then(function (rb) {
            alive();
            BRIEF.applyReadback(b, rb);
            return BRIEF.check(plan, b, core.logic);
          }).then(function (c) {
            alive();
            if (c.valid || n > 1) { settle(b, c); return null; }
            return attempt(2, draft([c.read ? 'When the sentences were read back into logic, the conclusion could not be derived from the sentences that state its reasons. State each claim in full and at its full strength.'
              : 'The sentences could not all be read back into logic. Write each sentence so that it states its claim exactly.']));
          });
        });
      };
      return attempt(1, null);
    }
    // The arguments are written at the same time, since none depends on another. A failure here leaves the build whole.
    function writeBriefs(B, tier, alive) {
      var args = passing('for').concat(passing('against'));
      if (!args.length) { setStage('brief', 'skip', 'There is no valid argument to write out.'); return Promise.resolve(); }
      setStage('brief', 'run');
      var stopped = null;
      return Promise.all(args.map(function (a) {
        return writeBriefFor(a, tier, alive).then(null, function (e) { if (core.isCancel(e) || (e && e.code === 'cancelled')) stopped = e; });
      })).then(function () {
        if (stopped) throw stopped;
        alive();
        var written = args.filter(function (a) { return a.brief; }), ok = written.filter(function (a) { return (V.briefChecks[a.id] || {}).valid; }).length;
        if (!written.length) setStage('brief', 'fail', 'The arguments could not be written as prose. The line-by-line versions are not affected.');
        else setStage('brief', written.length < args.length ? 'fail' : 'done', (written.length < args.length ? plural(args.length - written.length, 'argument', 'arguments') + ' could not be written as prose. ' : '') +
          (ok === written.length ? 'The prover confirmed ' + (ok === 1 ? 'the brief.' : 'all ' + ok + ' briefs.') : 'The prover confirmed ' + ok + ' of ' + written.length + ' briefs.'));
        render();
      });
    }
    var BRIEF_FAIL = { invalid: 'did not follow from the sentences that state its reasons', unknown: 'could not be settled by the prover', syntax: 'could not be read as logic',
      missing: 'was not stated in full', merged: 'was stated in the same sentence as one of its reasons', clash: 'rested on sentences that contradict each other' };
    function briefNote(a) {
      var b = a.brief, c = V.briefChecks[a.id];
      if (b.assembled) return [true, 'These sentences are the lines of the argument themselves, because a freer wording could not be confirmed.'];
      if (!c) return [true, 'The prover is testing this brief.'];
      if (!c.read) return [false, 'This brief has not been tested, because its sentences could not all be read back into logic. The line-by-line version is the one the prover checked.'];
      if (c.valid) return [true, 'A second reading turned these sentences back into logic without seeing the argument, and the prover derived the conclusion from them.' +
        (c.same === true ? ' The last sentence is logically equivalent to the conclusion tested.' : c.same === false ? ' The prover could not confirm that the last sentence says exactly what the conclusion tested says, so compare the two.' : '')];
      var k = (c.steps[0] || {}).k;
      return [false, 'The prover did not confirm this brief. When a second reading turned the sentences back into logic, the conclusion ' + (BRIEF_FAIL[k] || BRIEF_FAIL.unknown) + '. The line-by-line version is the one the prover checked.'];
    }
    function briefed() { return V.B.args.filter(function (a) { return a.brief && list(a.brief.sentences).length && passes(statusOf(V.checks[a.id])); }); }
    function briefText(a) { return BRIEF.text(planFor(a), a.brief); }
    function renderBriefs() {
      var xs = briefed();
      if (!xs.length) return '';
      var h = '<section class="block briefs" id="bbriefs"><h2 class="sec-title">The arguments in plain language</h2>' +
        '<p class="sec-lead">Each argument is written here as ordinary prose. It states every line the conclusion needs and nothing more.</p>';
      // when the prover confirmed every brief in the same way, the page says so once, under the last of them
      var notes = xs.map(briefNote), shared = notes.every(function (n) { return n[0] && n[1] === notes[0][1]; }) && xs.length > 1;
      ['for', 'against'].forEach(function (side) {
        xs.filter(function (a) { return a.side === side; }).forEach(function (a) {
          var plan = planFor(a), note = briefNote(a);
          h += '<article class="bbrief"><div class="step-head">' + chip('muted', side === 'for' ? 'For the thesis' : 'Against the thesis') + (rejected(a) ? chip('bad', 'A line did not survive the second reading') : '') + '</div>' +
            '<h3 class="bbrief-title">' + esc(a.title) + '</h3><div class="brief-text"><p>' + a.brief.sentences.map(function (x) { return '<span class="bs">' + esc(BRIEF.sentenceText(x, plan)) + '</span>'; }).join(' ') + '</p></div>' +
            (shared ? '' : '<p class="bbrief-note' + (note[0] ? '' : ' unconfirmed') + '">' + prov('machine') + ' ' + esc(note[1]) + '</p>') + '</article>';
        });
      });
      if (shared) h += '<p class="bbrief-note all">' + prov('machine') + ' ' + esc(notes[0][1].replace('these sentences', 'the sentences of each brief').replace('derived the conclusion from them', 'derived each conclusion from them').replace('The last sentence is', 'Each last sentence is')) + '</p>';
      return h + '<p class="brief-copy"><button type="button" class="btn ghost" data-build="copy-briefs">Copy the briefs</button><span id="bbrief-msg" class="fine" role="status"></span></p></section>';
    }
    function briefsText() {
      return briefed().map(function (a) { return (a.side === 'for' ? 'For the thesis: ' : 'Against the thesis: ') + a.title + '\n\n' + briefText(a); }).join('\n\n');
    }

    // ---------------------------------------------------------------- the tree under the lines
    function supportData(targets) {
      var B = V.B;
      return { thesis: B.thesis.reading, vocabulary: B.vocabulary, targets: targets.map(function (p) { return { id: p.id, says: p.reading, formula: p.formula, kind: p.kind }; }) };
    }
    function addVocab(v) { var B = V.B; normVocab(v).forEach(function (x) { if (!B.vocabulary.some(function (w) { return w.symbol === x.symbol; })) B.vocabulary.push(x); }); }
    /* Builds the argument under each of these lines: one call to write them, the prover on each, one call to
       rewrite the ones it rejects, and one second reading. Lines the model skipped stay open to a later click. */
    function growMany(targets, tier, alive) {
      var built = [];
      return core.ask('support', [supportData(targets)], { tier: tier }).then(function (raw) {
        alive();
        var by = {};
        list(raw && raw.supports).forEach(function (x) { if (x && x.id) by[s(x.id)] = x; });
        targets.forEach(function (p) {
          var n = normSupport(by[p.id], p.id, core.cleanFormula);
          if (!n) return;
          p.sub = n; delete V.checks[subKey(p)];
          if (!n.leaf) built.push(p);
        });
        if (!targets.some(function (p) { return p.sub; })) throw { code: 'invalid_json' };
        addVocab(raw && raw.vocabulary);
        return checkSubs(built);
      }).then(function () {
        alive();
        var failing = built.filter(function (p) { return !passes(statusOf(V.checks[subKey(p)])); });
        if (!failing.length) return null;
        var data = { thesis: { reading: V.B.thesis.reading, formula: V.B.thesis.formula }, vocabulary: V.B.vocabulary, arguments: failing.map(function (p) {
          var c = V.checks[subKey(p)] || {}, st = statusOf(c);
          var o = { id: p.id, side: 'in support of one line of a larger argument', must_entail: p.formula, title: 'Support for: ' + p.reading,
            premises: p.sub.premises.map(function (q) { return { reading: q.reading, formula: q.formula }; }), problem: STATUS[st][3] };
          if (c.countermodel && c.countermodel.lines) o.counterexample = c.countermodel.lines;
          return o;
        }) };
        var drop = function () { failing.forEach(function (p) { if (!passes(statusOf(V.checks[subKey(p)]))) { p.sub = { failed: true }; delete V.checks[subKey(p)]; } }); };
        return core.ask('mend', [data], { tier: tier }).then(function (raw) {
          alive();
          var by = {};
          list(raw && raw.arguments).forEach(function (x) { if (x && x.id) by[s(x.id)] = x; });
          failing.forEach(function (p) {
            var x = by[p.id], prem = x ? normPremises(x.premises, p.id, core.cleanFormula, 4) : [];
            if (prem.length) { p.sub = { leaf: false, idea: s(x.idea) || p.sub.idea, premises: prem }; delete V.checks[subKey(p)]; }
          });
          addVocab(raw && raw.vocabulary);
          return checkSubs(failing);
        }).then(function () { alive(); drop(); }, function (e) { if (core.isCancel(e) || (e && e.code === 'cancelled')) throw e; drop(); });
      }).then(function () {
        alive();
        var live = built.filter(function (p) { return p.sub && p.sub.premises; });
        if (!live.length) return null;
        var data = { thesis: V.B.thesis.reading, arguments: live.map(function (p) {
          return { id: p.id, side: 'in support of one line of a larger argument', concludes: p.reading, lines: p.sub.premises.map(function (q) { return { id: q.id, kind: q.kind, says: q.reading }; }) };
        }) };
        // the second reading of these lines is worth having, but the tree stands without it
        return core.ask('referee', [data], { tier: tier }).then(function (raw) { alive(); applyReferee(raw, live.map(function (p) { return p.sub; })); },
          function (e) { if (core.isCancel(e) || (e && e.code === 'cancelled')) throw e; });
      });
    }
    function prebuild(B, tier, alive) {
      var targets = [];
      passing('for').concat(passing('against')).forEach(function (a) { a.premises.forEach(function (p) { if (!p.sub && p.verdict !== 'fails') targets.push(p); }); });
      if (!targets.length) { setStage('support', 'skip', 'There are no lines to go under.'); return Promise.resolve(); }
      setStage('support', 'run', 'You can read the result below while this runs.');
      var chunks = [];
      for (var i = 0; i < targets.length; i += 12) chunks.push(targets.slice(i, i + 12));
      var chain = Promise.resolve();
      chunks.forEach(function (ch) { chain = chain.then(function () { return growMany(ch, tier, alive); }).then(function () { renderReport(); }); });
      return chain.then(function () {
        var leaves = targets.filter(function (p) { return p.sub && p.sub.leaf; }).length, subs = targets.filter(function (p) { return p.sub && p.sub.premises; }).length;
        setStage('support', 'done', plural(subs, 'line has', 'lines have') + ' an argument under ' + (subs === 1 ? 'it' : 'them') + ', and ' + plural(leaves, 'line is a leaf', 'lines are leaves') + '.');
      }, function (e) {
        if (core.isCancel(e) || (e && e.code === 'cancelled')) throw e;
        setStage('support', 'fail', 'The arguments under the lines were not all built. Open a line to build the argument under it.');
      });
    }
    /* A click on a line that has nothing under it yet. */
    function grow(p) {
      var B = V.B;
      if (S.running || V.growing[p.id]) return;
      V.growing[p.id] = true; V.open['sub-' + p.id] = true; delete p.subError;
      renderReport();
      var alive = function () { if (V.B !== B) throw { code: 'cancelled' }; };
      var tier = B.tier || (core.depth() === 'quick' ? 'default' : 'complex');
      growMany([p], tier, alive).then(null, function (e) {
        if (V.B === B && !(e && e.code === 'cancelled')) p.subError = core.errorCopy(e && e.code);
      }).then(function () {
        delete V.growing[p.id];
        if (V.B !== B) return;
        if (B.source === 'live' && p.sub) save();
        renderReport();
      });
    }
    function toggleSub(pid) {
      var p = premise(pid); if (!p) return;
      if (p.sub) { V.open['sub-' + pid] = !V.open['sub-' + pid]; renderReport(); return; }
      grow(p);
    }

    /* The second reading. A failure here is not fatal: the arguments stand with the ratings their writer gave them. */
    function challenge(B, tier, alive) {
      var cands = B.args.filter(function (a) { return passes(statusOf(V.checks[a.id])); });
      if (!cands.length) { setStage('referee', 'skip', 'No argument passed the prover, so there was nothing to challenge.'); return Promise.resolve(); }
      setStage('referee', 'run');
      return core.ask('referee', [refereeData(cands)], { tier: tier }).then(function (raw) {
        alive();
        if (!applyReferee(raw, cands)) throw { code: 'invalid_json' };
        B.refereed = true; render();
        var weak = cands.filter(rejected);
        if (!weak.length) { setStage('referee', 'done', 'No line was knocked down.'); return null; }
        noteStage('referee', plural(weak.length, 'argument has', 'arguments have') + ' a line with a clear counterexample. Rewriting.');
        var before = {};
        weak.forEach(function (a) { before[a.id] = { arg: a, check: V.checks[a.id] }; });
        var restore = function (id) { var now = B.args.filter(function (x) { return x.id === id; })[0]; B.args[B.args.indexOf(now)] = before[id].arg; V.checks[id] = before[id].check; };
        return core.ask('mend', [reviseData(weak)], { tier: tier }).then(function (raw2) {
          alive();
          var changed = applyMend(raw2, weak);
          return checkAll(changed).then(function () {
            alive();
            // a rewrite that the prover does not accept is thrown away, and the first version stays, set apart
            var fresh = [];
            changed.forEach(function (id) {
              if (statusOf(V.checks[id]) === 'ok') fresh.push(B.args.filter(function (x) { return x.id === id; })[0]);
              else restore(id);
            });
            render();
            if (!fresh.length) return null;
            return core.ask('referee', [refereeData(fresh)], { tier: tier }).then(function (raw3) {
              alive();
              // a rewrite is kept only if it was read a second time and every line of it survived;
              // otherwise the first version comes back, which is the shorter and plainer of the two
              var judged = applyReferee(raw3, fresh);
              fresh.forEach(function (a) { if (!judged || rejected(a)) restore(a.id); });
              B.revised = fresh.some(function (a) { return B.args.indexOf(a) >= 0; });
            });
          });
        }).catch(function (e) {
          if (core.isCancel(e) || (e && e.code === 'cancelled')) throw e;
          Object.keys(before).forEach(function (id) { var now = B.args.filter(function (x) { return x.id === id; })[0]; if (now !== before[id].arg && !now.premises.some(function (p) { return p.by === 'referee'; })) restore(id); });
        }).then(function () {
          var out = B.args.filter(function (a) { return passes(statusOf(V.checks[a.id])) && rejected(a); }).length;
          setStage('referee', 'done', (B.revised ? 'At least one argument was rewritten and now survives. ' : '') + (out ? plural(out, 'argument', 'arguments') + ' ' + (out === 1 ? 'rests' : 'rest') + ' on a line with a counterexample, and ' + (out === 1 ? 'is' : 'are') + ' marked.' : 'Every argument now survives the challenge.'));
        });
      }).catch(function (e) {
        if (core.isCancel(e) || (e && e.code === 'cancelled')) throw e;
        setStage('referee', 'fail', 'The second reading did not finish. The lines carry the ratings their writer gave them.');
      });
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
      V.B = B; V.checks = {}; V.crux = {}; V.open = {}; V.briefChecks = {};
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
        return challenge(B, tier, alive);
      }).then(function () {
        alive();
        setStage('cross', 'run'); render();
        return findCruxes();
      }).then(function () {
        alive();
        setStage('cross', 'done'); render();
        // the result is readable from here on; the tree fills in underneath it
        V.shown = B; host.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return writeBriefs(B, tier, alive);
      }).then(function () {
        alive();
        return prebuild(B, tier, alive);
      }).then(function () {
        alive();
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
      if (!e && V.shown !== B) host.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
      V.B = B; V.checks = {}; V.crux = {}; V.open = {}; V.stages = []; V.briefChecks = {};
      B.conf = B.conf || {};
      if (!quiet) S.error = null;
      core.refresh(); render();
      return checkAll().then(function () { if (V.B === B) render(); return findCruxes(); }).then(function () { if (V.B === B && !S.running) render(); return checkTree(); })
        .then(function () { if (V.B === B && !S.running) renderReport(); return recheckBriefs(B); })
        .then(function () { if (V.B === B && !S.running) renderReport(); });
    }
    function showExample(quiet) {
      var ex = typeof SEQ_BUILD_EXAMPLE !== 'undefined' ? SEQ_BUILD_EXAMPLE : null;
      if (!ex) return Promise.resolve();
      var n = normalize(core.clone(ex), core.cleanFormula);
      // the worked example carries a brief for each argument, read here as a model's draft would be
      ['for', 'against'].forEach(function (side) {
        list(ex[side]).forEach(function (raw, i) {
          var a = n.args.filter(function (x) { return x.side === side; })[i];
          if (!a || !raw.brief) return;
          var b = BRIEF.normalize(raw.brief, briefPlan(n, a, []));
          if (b.sentences.length) a.brief = b;
        });
      });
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
      var h = '<div class="phead"><h2 class="sec-title">' + (S.running ? 'Building the arguments' : B.finishedAt ? 'This build finished, but one step did not' : 'This build did not finish') + '</h2>' + (S.running ? '<button type="button" class="btn small ghost" data-build="stop">Stop</button>' : '') + '</div><ol class="stages">';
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
      host.innerHTML = renderBanner(B) + renderSwitch() +
        (V.view === 'summary' ? renderDigest(B) + renderBriefs() : renderThesis(B) + renderBriefs() + renderSide(B, 'for') + renderSide(B, 'against') + renderCruxes(B) + renderCaveats(B)) + renderExport();
    }
    function renderSwitch() {
      var b = function (k, label) { return '<button type="button" class="seg" data-view-to="' + k + '" aria-pressed="' + (V.view === k ? 'true' : 'false') + '">' + label + '</button>'; };
      return '<div class="viewswitch"><div class="segs" role="group" aria-label="How much of the result to show">' + b('summary', 'Summary') + b('detail', 'Full detail') + '</div></div>';
    }
    function setView(k, argId) {
      V.view = k === 'detail' ? 'detail' : 'summary';
      try { localStorage.setItem(VIEW_KEY, V.view); } catch (e) { /* storage is optional */ }
      if (argId) { var a = V.B.args.filter(function (x) { return x.id === argId; })[0]; if (a && setApart(a)) V.open['out-' + a.side] = true; }
      renderReport();
      var target = argId ? document.getElementById('b-' + argId) : host;
      if (target) target.scrollIntoView({ behavior: argId ? 'auto' : 'smooth', block: 'start' });
    }

    // ---------------------------------------------------------------- the summary: one small diagram per argument
    var RANK = { uncontroversial: 0, plausible: 1, contestable: 2, doubtful: 3 };
    function brief(p) { return p.short || p.reading; }
    function digestCard(B, a) {
      var c = V.checks[a.id], st = statusOf(c), ok = passes(st), gone = setApart(a), weak = rejected(a), idle = c ? list(c.idle) : [];
      var worst = -1, weakest = null;
      a.premises.forEach(function (p) { if (RANK[p.rating] > worst) { worst = RANK[p.rating]; weakest = p; } });
      if (worst < 2 || a.premises.length < 2) weakest = null;
      var h = '<article class="dg-card' + (gone ? ' gone' : !ok && st !== 'pending' ? ' failed' : '') + '"><h4>' + esc(a.title) + '</h4><ol class="dg-lines">';
      a.premises.forEach(function (p) {
        h += digestItem(p, (p === weakest && !gone && p.verdict !== 'fails' ? '<span class="dg-flag">weakest line</span>' : '') + (idle.indexOf(p.id) >= 0 ? '<span class="dg-flag">does no work</span>' : ''), ok);
      });
      h += '</ol><p class="dg-so"><span class="dg-mark" aria-hidden="true">\u2234</span><span>' + (a.side === 'for' ? 'The thesis is true.' : 'The thesis is false.') + '</span></p>';
      var verdict = st === 'pending' ? chip('muted', 'Checking') : weak && ok ? chip('bad', 'Valid, but a line falls') : ok ? chip('ok', 'Valid') : chip(STATUS[st][0], STATUS[st][1]);
      return h + '<div class="dg-foot">' + verdict + '<button type="button" class="dg-more" data-view-to="detail" data-arg="' + a.id + '">Detail</button></div></article>';
    }
    /* One line of a summary card. A line that has an argument under it, or could have one, opens in place. */
    function digestItem(p, flags, canOpen) {
      var r = RATE[p.rating], fell = p.verdict === 'fails', open = !!V.open['sub-' + p.id] && !!p.sub, busy = V.growing[p.id];
      var text = esc(brief(p)) + '<span class="sr"> (' + esc(fell ? 'does not survive' : r[1].toLowerCase()) + ')</span>';
      var h = '<li class="' + (fell ? 'bad' : r[0]) + (p.sub && p.sub.leaf ? ' leafline' : '') + '"><span class="dg-dot" aria-hidden="true"></span>' +
        (canOpen ? '<button type="button" class="dg-t dg-open' + (p.sub ? '' : ' todo') + '" data-sub="' + p.id + '" aria-expanded="' + (open ? 'true' : 'false') + '"' + (busy || (!p.sub && S.running) ? ' disabled' : '') + ' title="' + esc(branchLabel(p)) + '">' + text + '<span class="cw">\u00A0<span class="caret" aria-hidden="true"></span></span></button>'
          : '<span class="dg-t">' + text + '</span>') +
        (fell ? '<span class="dg-flag bad">falls</span>' : '') + (flags || '') + (busy ? '<span class="dg-flag">building\u2026</span>' : '') +
        (fell && p.counter ? '<span class="dg-counter">' + esc(p.counter) + '</span>' : '') +
        (p.subError && !p.sub ? '<span class="dg-counter">' + esc(p.subError) + '</span>' : '');
      if (open) {
        var sb = p.sub;
        if (sb.leaf) h += '<span class="dg-leaf">Leaf. ' + esc(sb.basis || 'The tree stops here.') + '</span>';
        else if (sb.failed) h += '<span class="dg-leaf">No argument for this line passed the prover.</span>';
        else {
          var st = statusOf(V.checks[subKey(p)]);
          h += '<ol class="dg-lines dg-sub">' + sb.premises.map(function (q) { return digestItem(q, '', true); }).join('') + '</ol>' +
            (st !== 'ok' && st !== 'pending' ? '<span class="dg-leaf">' + esc(STATUS[st][1]) + '.</span>' : '');
        }
      }
      return h + '</li>';
    }
    function digestClashes() {
      var seen = {}, out = [], wholes = 0, pairs = 0;
      passing('for').forEach(function (f) {
        passing('against').forEach(function (g) {
          var r = V.crux[f.id + '|' + g.id]; if (!r || r.together !== 'valid') return;
          pairs++;
          if (r.clashes.length) r.clashes.forEach(function (pr) { var k = pr.join('|'); if (!seen[k]) { seen[k] = 1; out.push({ kind: 'pair', ids: pr }); } });
          else if (r.core && r.core.length < f.premises.length + g.premises.length) { var k2 = r.core.join('|'); if (!seen[k2]) { seen[k2] = 1; out.push({ kind: 'core', ids: r.core }); } }
          else wholes++;
        });
      });
      return { items: out.slice(0, 3), wholes: wholes, pairs: pairs };
    }
    function digestLine(pid) {
      var p = premise(pid), a = argOf(pid);
      return '<div class="dg-vs-side ' + a.side + '"><span class="lbl">' + (a.side === 'for' ? 'For' : 'Against') + ' \u00B7 ' + esc(a.title) + '</span><p>' + esc(brief(p)) + '</p></div>';
    }
    function renderDigest(B) {
      var c = counts(B);
      var col = function (side) {
        var xs = sideArgs(side), kept = xs.filter(function (a) { return !rejected(a); }), out = xs.filter(rejected);
        return '<div class="dg-col ' + side + '"><h3 class="dg-side">' + (side === 'for' ? 'For' : 'Against') + '</h3>' +
          (xs.length ? kept.concat(out).map(function (a) { return digestCard(B, a); }).join('') : '<p class="dg-none">No argument was written for this side.</p>') + '</div>';
      };
      var h = '<section class="digest" aria-label="Summary"><div class="dg-thesis"><p class="kicker">Thesis</p><h2 class="vlabel">' + esc(B.thesis.reading) + '</h2>' +
        '<p class="vhead"><mark>A valid argument shows what a thesis costs. It does not show that the thesis is true.</mark></p>' +
        (briefed().length ? '<p class="dg-jump"><button type="button" class="dg-more" data-jump="bbriefs">Read the arguments as plain prose</button></p>' : '') + '</div>' +
        '<div class="dg-cols">' + col('for') + col('against') + '</div>';
      var k = digestClashes();
      h += '<div class="dg-clash"><p class="kicker">Where the two sides clash</p>';
      if (c.pending || (c.vf && c.vg && !k.pairs && S.running)) h += '<p class="dg-note">The prover is still working.</p>';
      else if (!c.vf || !c.vg) h += '<p class="dg-note">There is no valid argument on ' + (!c.vf && !c.vg ? 'either side' : !c.vf ? 'the side for the thesis' : 'the side against the thesis') + ', so nothing collides.</p>';
      else if (!k.items.length) h += '<p class="dg-note">No single pair of lines clashes. Each argument for the thesis rules out each argument against it only as a whole.</p>';
      else {
        k.items.forEach(function (it) {
          h += it.kind === 'pair' ? '<div class="dg-vs">' + digestLine(it.ids[0]) + '<span class="dg-x">cannot both be true</span>' + digestLine(it.ids[1]) + '</div>'
            : '<div class="dg-vs many"><span class="dg-x">These ' + it.ids.length + ' lines cannot all be true</span>' + it.ids.map(digestLine).join('') + '</div>';
        });
        h += '<p class="dg-note">' + prov('machine') + ' Whoever is right about ' + (k.items.length === 1 && k.items[0].kind === 'pair' ? 'this pair' : 'these lines') + ' wins the exchange, so this is where evidence matters most.</p>';
      }
      h += '</div><p class="dg-key"><span class="k ok"><span class="dg-dot"></span>few would dispute it</span><span class="k warn"><span class="dg-dot"></span>contestable</span><span class="k bad"><span class="dg-dot"></span>doubtful</span><span class="k leafkey"><span class="dg-dot"></span>a leaf, where the tree stops</span>' +
        '<span class="k-note"><span class="screen-only">Open a line to see the argument under it. </span>Validity is machine-checked. The colour of a line is a judgment by ' + esc(who()) + '.</span></p></section>';
      return h;
    }
    function renderBanner(B) {
      if (B.source === 'example') return '<div class="banner"><span class="banner-tag">Worked example</span><p>Claude wrote these arguments in advance for the thesis below. The prover and the arithmetic ran in your browser just now.</p></div>';
      var bits = ['Built for your thesis'];
      if (B.finishedAt && B.startedAt) bits.push('in ' + core.secs(B.finishedAt - B.startedAt));
      bits.push(B.via === 'free' || B.via === 'key' ? 'written by ' + who() : B.tier === 'complex' ? 'thorough setting' : 'quicker setting');
      return '<div class="banner"><span class="banner-tag mine">Your build</span><p>' + esc(bits.join(', ')) + '.' + (B.mended ? ' At least one argument was rewritten after the prover rejected its first version.' : '') +
        (B.revised ? ' At least one argument was rewritten after the second reading found a counterexample to one of its lines.' : '') + '</p></div>';
    }
    function counts(B) {
      var f = standing('for').length, g = standing('against').length, ft = sideArgs('for').length, gt = sideArgs('against').length;
      var out = validArgs('for').length + validArgs('against').length - f - g;
      return { f: f, g: g, ft: ft, gt: gt, out: out, vf: validArgs('for').length, vg: validArgs('against').length, failed: ft + gt - f - g - out, pending: B.args.some(function (a) { return !V.checks[a.id]; }) };
    }
    function renderThesis(B) {
      var c = counts(B), c0 = V.checks[(B.args[0] || {}).id] || {};
      var tf = B.args[0] && B.args[0].side === 'for' && c0.pretty && c0.pretty.__conclusion__ ? c0.pretty.__conclusion__ : B.thesis.formula;
      var line = c.pending ? 'The prover is testing the arguments.'
        : plural(c.f, 'argument', 'arguments') + ' for the thesis and ' + c.g + ' against it passed the prover' + (B.refereed ? ' and survived a challenge to every line. ' : '. ') +
          (c.f + c.g ? 'Each of those is valid, and none of them assumes its own conclusion.' : c.out ? 'None of them came through both.' : 'None of the arguments passed, so there is nothing here to rely on.') +
          (c.out ? ' ' + plural(c.out, 'argument is', 'arguments are') + ' valid but ' + (c.out === 1 ? 'rests' : 'rest') + ' on a line that the second reading rejected, and ' + (c.out === 1 ? 'is' : 'are') + ' marked below.' : '') +
          (c.failed ? ' ' + plural(c.failed, 'argument', 'arguments') + ' did not pass the prover, and ' + (c.failed === 1 ? 'is' : 'are') + ' shown as failed.' : '');
      var vocab = B.vocabulary.length ? details('vocab', 'What the symbols mean', '<dl class="vocab">' + B.vocabulary.map(function (v) { return '<div><dt>' + esc(v.symbol) + '</dt><dd>' + esc(v.meaning) + '</dd></div>'; }).join('') + '</dl>') : '';
      return '<section class="verdict thesis" aria-label="Thesis"><div class="vglyph" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="6.2" r="2.7"/><circle cx="5.4" cy="17.6" r="2.7"/><circle cx="18.6" cy="17.6" r="2.7"/></svg></div><div>' +
        '<p class="kicker">Thesis</p><h2 class="vlabel">' + esc(B.thesis.reading) + '</h2>' +
        '<p class="formula">' + esc(tf) + '</p>' +
        '<p class="vhead"><mark>A valid argument shows what a thesis costs. It does not show that the thesis is true.</mark></p>' +
        '<p class="vexp">' + esc(line) + '</p>' +
        '<dl class="tally"><div><dt>' + prov('machine') + '</dt><dd>Validity, whether each line is needed, consistency, where the sides collide, and the confidence arithmetic.</dd></div>' +
        '<div><dt>' + prov('judged') + '</dt><dd>' + (B.refereed ? 'The lines themselves, written by ' + esc(who()) + '. Their ratings, objections and counterexamples come from a second reading by ' + esc(who()) + ', which was told to knock the lines down.'
          : 'The lines themselves, their ratings and the objections, written by ' + esc(who()) + '.') + '</dd></div></dl>' +
        vocab + '</div></section>';
    }
    function renderSide(B, side) {
      var xs = sideArgs(side);
      if (!xs.length) return '';
      var h = '<section class="block"><h2 class="sec-title">' + (side === 'for' ? 'The case for the thesis' : 'The case against the thesis') + '</h2><p class="sec-lead">' +
        (side === 'for' ? 'To accept the thesis by one of these routes, you have to accept every numbered line of it.' : 'These arguments conclude that the thesis is false. To reject the thesis by one of these routes, you have to accept every numbered line of it.') + '</p>';
      var kept = xs.filter(function (a) { return !rejected(a); }), out = xs.filter(rejected);
      kept.forEach(function (a, i) { h += renderArg(B, a, i, kept.length); });
      if (out.length) {
        var body = '<p class="sec-lead">' + (out.length === 1 ? 'This argument is' : 'These arguments are') + ' valid, but the second reading rejected a line, and a rewrite did not fix it. A valid argument with a false line shows nothing, so ' + (out.length === 1 ? 'it is' : 'they are') + ' left out of the collisions below.</p>' +
          out.map(function (a, i) { return renderArg(B, a, i, out.length); }).join('');
        h += kept.length ? details('out-' + side, plural(out.length, 'argument', 'arguments') + ' that did not survive the challenge', body)
          : '<p class="sec-lead"><b>No argument on this side survived the challenge.</b> The report uses ' + (out.length === 1 ? 'this one' : 'these') + ' all the same, with the rejected lines marked.</p>' + out.map(function (a, i) { return renderArg(B, a, i, out.length); }).join('');
      }
      return h + '</section>';
    }
    function renderArg(B, a, idx, total) {
      var c = V.checks[a.id], st = statusOf(c), S0 = STATUS[st], ok = passes(st);
      var cls = S0[0] === 'muted' ? '' : S0[0];
      var errs = {}; if (c && c.ok === false) list(c.errors).forEach(function (e) { errs[e.id] = e.message; });
      var idle = c ? list(c.idle) : [], conn = c ? list(c.connective).concat(list(c.hollow)) : [], alone = c ? list(c.alone) : [];
      var gone = setApart(a), weak = rejected(a);
      var h = '<article class="sheet ' + cls + '" id="b-' + a.id + '"><div class="sheet-head"><p class="kicker">' + (gone ? 'Set apart: argument ' : 'Argument ') + (a.side === 'for' ? 'for' : 'against') + ' the thesis' + (total > 1 ? ', ' + (idx + 1) + ' of ' + total : '') + '</p><h3>' + esc(a.title) + '</h3>' +
        '<div class="sheet-verdict"><span class="sglyph" aria-hidden="true">' + S0[2] + '</span>' + chip(S0[0], S0[1]) + (st === 'pending' ? '' : prov('machine')) + '</div>' +
        (weak ? '<div class="sheet-verdict second">' + chip('bad', 'A line did not survive the second reading') + prov('judged') + '</div>' : '') +
        (a.idea ? '<p class="sheet-sum">' + esc(a.idea) + '</p>' : '') + '<p class="sheet-note">' + esc(S0[3]) + '</p></div><ol class="lines">';
      a.premises.forEach(function (p, k) {
        var pretty = c && c.pretty && c.pretty[p.id] ? c.pretty[p.id] : p.formula, r = RATE[p.rating], tags = '<span class="tag">' + KIND_LABEL[p.kind] + '</span>';
        if (idle.indexOf(p.id) >= 0) tags += '<span class="tag idle">does no work</span>';
        if (conn.indexOf(p.id) >= 0) tags += '<span class="tag idle">only links the rest to the conclusion</span>';
        if (alone.indexOf(p.id) >= 0) tags += '<span class="tag idle">gives the conclusion by itself</span>';
        h += '<li class="line"><span class="ln">' + (k + 1) + '</span><div><p class="reading">' + esc(p.reading) + '</p>' +
          '<p class="formula' + (errs[p.id] ? ' err' : '') + '">' + (errs[p.id] ? '<span class="raw">' + esc(p.formula) + '</span>' : esc(pretty)) + '</p>' +
          (errs[p.id] ? '<p class="ferr">' + esc(errs[p.id]) + '.</p>' : '') + '<p class="tags">' + tags + '</p>' +
          '<div class="assess' + (p.verdict === 'fails' ? ' fails' : '') + '">' + chip(r[0], r[1]) + (p.verdict === 'fails' ? chip('bad', 'Does not survive') : '') + prov('judged') +
          (p.counter ? '<p><span class="lbl">Counterexample</span>' + esc(p.counter) + '</p>' : '') +
          (p.objection && p.objection !== p.counter ? '<p><span class="lbl">Strongest objection</span>' + esc(p.objection) + '</p>' : '') + '</div>' +
          (ok && idle.indexOf(p.id) < 0 ? '<div class="conf"><label for="conf-' + p.id + '">Your confidence in this line</label><input type="range" id="conf-' + p.id + '" min="0" max="100" step="5" value="' + conf(p) + '" data-conf="' + p.id + '"><output for="conf-' + p.id + '">' + conf(p) + '%</output></div>' : '') +
          (ok ? branchHtml(p) : '') + '</div></li>';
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
    /* The argument under one line. Every line of it can be opened in the same way, so the tree has no fixed depth. */
    function branchLabel(p) {
      return V.growing[p.id] ? 'Building the argument for this line\u2026' : !p.sub ? 'Build the argument for this line'
        : p.sub.leaf ? 'Why the tree stops at this line' : p.sub.failed ? 'No argument was found for this line' : 'The argument for this line';
    }
    function branchHtml(p) {
      var open = !!V.open['sub-' + p.id] && !!p.sub;
      var h = '<div class="branch' + (open ? ' open' : '') + (p.sub ? '' : ' todo') + '"><button type="button" class="branch-toggle" data-sub="' + p.id + '" aria-expanded="' + (open ? 'true' : 'false') + '"' + (V.growing[p.id] || (!p.sub && S.running) ? ' disabled' : '') + '>' +
        '<span class="caret" aria-hidden="true"></span>' + esc(branchLabel(p)) + '</button>';
      if (p.subError && !p.sub) h += '<p class="ferr">' + esc(p.subError) + '</p>';
      if (open) h += '<div class="branch-body">' + subHtml(p) + '</div>';
      return h + '</div>';
    }
    function subHtml(p) {
      var sb = p.sub;
      if (sb.leaf) return '<p class="leaf"><span class="tag">Leaf</span>The tree stops here, because a further argument would add nothing.' + (sb.basis ? '<span class="lbl">What this line rests on</span>' + esc(sb.basis) : '') + '</p>';
      if (sb.failed) return '<p class="leaf">The arguments written for this line did not pass the prover, so none is shown.</p>';
      var c = V.checks[subKey(p)], st = statusOf(c), S0 = STATUS[st];
      var h = (sb.idea ? '<p class="sheet-sum">' + esc(sb.idea) + '</p>' : '') + '<ol class="lines sub">';
      sb.premises.forEach(function (q, k) {
        var pretty = c && c.pretty && c.pretty[q.id] ? c.pretty[q.id] : q.formula, r = RATE[q.rating];
        h += '<li class="line"><span class="ln">' + (k + 1) + '</span><div><p class="reading">' + esc(q.reading) + '</p><p class="formula">' + esc(pretty) + '</p>' +
          '<div class="assess' + (q.verdict === 'fails' ? ' fails' : '') + '">' + chip(r[0], r[1]) + (q.verdict === 'fails' ? chip('bad', 'Does not survive') : '') + prov('judged') +
          (q.counter ? '<p><span class="lbl">Counterexample</span>' + esc(q.counter) + '</p>' : '') +
          (q.objection && q.objection !== q.counter ? '<p><span class="lbl">Strongest objection</span>' + esc(q.objection) + '</p>' : '') + '</div>' +
          branchHtml(q) + '</div></li>';
      });
      return h + '<li class="line therefore"><span class="ln" aria-label="Therefore">\u2234</span><div><p class="reading">' + esc(p.reading) + '</p>' +
        '<div class="sheet-verdict">' + chip(S0[0], S0[1]) + (st === 'pending' ? '' : prov('machine')) + '</div></div></li></ol>';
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
      if (!fs.length || !gs.length) return h + '<p class="sec-lead">This needs at least one argument on each side that is valid and has no line knocked down. ' + (!fs.length && !gs.length ? 'Neither side has one.' : !fs.length ? 'The case for has none.' : 'The case against has none.') + '</p></section>';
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
        (B.refereed ? '<li>The second reading is a judgment too. It can miss a counterexample, and it can reject a line that is in fact true. Read the counterexamples and decide for yourself.</li>' : '') +
        '<li>The confidence figures are floors. They say how low the conclusion can go, given your numbers. They do not say how likely it is.</li></ul></section>';
    }
    function renderExport() {
      return '<section class="block export"><button type="button" class="btn small ghost" data-build="copy">Copy this as Markdown</button>' + core.pdfButton('data-build="pdf"', 'Download this as a PDF', 'btn small ghost') + '<span class="fine" id="bcopy-msg" role="status"></span></section>';
    }
    function markdown(B) {
      B = B || V.B; if (!B || !B.thesis) return '';
      var L = ['# Arguments for and against a thesis', '', '**Thesis.** ' + B.thesis.reading, '', '`' + B.thesis.formula + '`', '',
        'A valid argument shows what a thesis costs. It does not show that the thesis is true.', '',
        '[machine] marks what the prover or arithmetic established. [judged] marks what ' + who() + ' wrote.', ''];
      if (briefed().length) {
        L.push('## The arguments in plain language', '');
        briefed().forEach(function (a) { var note = briefNote(a); L.push('**' + (a.side === 'for' ? 'For the thesis: ' : 'Against the thesis: ') + a.title + '.** ' + briefText(a).replace(/\n+/g, ' '), '', '[machine] ' + note[1], ''); });
      }
      ['for', 'against'].forEach(function (side) {
        var xs = sideArgs(side); if (!xs.length) return;
        L.push('## The case ' + side + ' the thesis', '');
        xs.forEach(function (a, i) {
          var c = V.checks[a.id], st = statusOf(c);
          L.push('### ' + (i + 1) + '. ' + a.title, '', '[machine] ' + STATUS[st][1] + '. ' + STATUS[st][3], '');
          if (rejected(a)) L.push('[judged] A line of this argument did not survive the second reading.', '');
          if (a.idea) L.push(a.idea, '');
          a.premises.forEach(function (p, k) {
            L.push((k + 1) + '. ' + p.reading, '   - `' + (c && c.pretty && c.pretty[p.id] ? c.pretty[p.id] : p.formula) + '`', '   - [judged] ' + RATE[p.rating][1] + '.' + (p.verdict === 'fails' ? ' Does not survive.' : '') + (p.counter ? ' Counterexample: ' + p.counter : '') + (p.objection && p.objection !== p.counter ? ' Strongest objection: ' + p.objection : ''));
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
      var j = e.target.closest ? e.target.closest('[data-jump]') : null;
      if (j) { var to = document.getElementById(j.getAttribute('data-jump')); if (to) to.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      var t = e.target.closest ? e.target.closest('[data-sub]') : null;
      if (t) { toggleSub(t.getAttribute('data-sub')); return; }
      var v = e.target.closest ? e.target.closest('[data-view-to]') : null;
      if (v) { setView(v.getAttribute('data-view-to'), v.getAttribute('data-arg')); return; }
      var pb = e.target.closest ? e.target.closest('[data-build="pdf"]') : null;
      if (pb) { core.exportPdf({ node: host, title: V.B && V.B.thesis && V.B.thesis.reading, kind: V.view === 'summary' ? 'Arguments for and against, in summary' : 'Arguments for and against, in full', button: pb, msg: $('#bcopy-msg') }); return; }
      var b = e.target.closest ? e.target.closest('[data-build="copy"], [data-build="copy-briefs"]') : null; if (!b) return;
      var briefs = b.getAttribute('data-build') === 'copy-briefs';
      var text = briefs ? briefsText() : markdown(), msg = $(briefs ? '#bbrief-msg' : '#bcopy-msg');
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
    return { run: run, stop: stop, show: show, showExample: showExample, start: function () { return showStart(true); }, markdown: markdown, state: V, limits: { min: MIN_THESIS, max: MAX_THESIS }, setView: setView };
  }

  return { floorOf: floorOf, jointIfIndependent: jointIfIndependent, coherent: coherent, normalize: normalize, statusOf: statusOf, passes: passes,
    needsMending: needsMending, conclusionOf: conclusionOf, START_CONF: START_CONF, rejected: rejected, applyReferee: applyReferee, normSupport: normSupport, walk: walk, briefPlan: briefPlan, init: init };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = SEQ_BUILD;
