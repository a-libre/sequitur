/* Sequitur app: pipeline, rendering and interaction. */
(function () {
  'use strict';
  var MAX_TEXT = 120000;
  var LS_KEY = 'sequitur.v1.last';
  var MODE_KEY = 'sequitur.v1.mode';
  var Logic = window.SequiturLogic, Stats = window.SequiturStats, P = window.SEQ_PROMPTS, EXAMPLES = window.SEQ_EXAMPLES, BRIEF = window.SEQ_BRIEF, VERDICT_RULE = window.SEQ_VERDICT;

  var $ = function (s, r) { return (r || document).querySelector(s); };
  // the depth of a check is a pair of pressed-state buttons
  function depth() { var b = $('#depth-wrap [aria-pressed="true"]'); return b && b.getAttribute('data-depth') === 'quick' ? 'quick' : 'thorough'; }
  function setDepth(v) {
    [].forEach.call(document.querySelectorAll('#depth-wrap [data-depth]'), function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-depth') === v ? 'true' : 'false'); });
  }
  // "How it works" is a drawer on the right, so the reader keeps their place on the page
  function initDrawer() {
    var dlg = $('#how'), opener = $('#how-open'), timer = null;
    if (!dlg || !opener || !dlg.showModal) return;
    var open = function () { if (dlg.open) return; dlg.classList.remove('closing'); dlg.showModal(); opener.setAttribute('aria-expanded', 'true'); };
    var close = function () {
      if (!dlg.open || timer) return;
      var done = function () { timer = null; dlg.classList.remove('closing'); dlg.close(); opener.setAttribute('aria-expanded', 'false'); };
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return done();
      dlg.classList.add('closing'); timer = setTimeout(done, 200);
    };
    opener.addEventListener('click', open);
    $('#how-close').addEventListener('click', close);
    dlg.addEventListener('cancel', function (e) { e.preventDefault(); close(); });
    dlg.addEventListener('click', function (e) { if (e.target === dlg) close(); });
    if (location.hash === '#how') open();
  }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function str(x) { return x === null || x === undefined ? '' : String(x).trim(); }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  // ------------------------------------------------------------------ state
  var S = {
    R: null,            // the analysis being shown
    checks: {},         // argument id -> machine results
    numChecks: {},      // claim id -> recomputation
    briefCheck: null,   // the prover's result on the plain-language brief, read back into logic
    running: false, fetching: false, abort: null, stages: [], error: null,
    open: {}, tick: null, savedR: null, confirm: null, progOpen: false,
    mode: 'check', texts: { check: '', build: '' }   // which of the two jobs the page is doing, and each one's text
  };
  var BUILD = null;   // build mode, set up at start

  // ------------------------------------------------------------------ prover in a worker
  var worker = null, workerBroken = false, job = null, jobSeq = 0;
  function makeWorker() {
    if (workerBroken || typeof Worker === 'undefined') return null;
    try {
      var w, workerUrl = document.documentElement.getAttribute('data-worker');
      if (workerUrl) w = new Worker(workerUrl);
      else {
        var src = document.getElementById('engine').textContent +
          '\nself.onmessage=function(e){var d=e.data,o;try{o={id:d.id,ok:true,value:SequiturLogic[d.fn](d.arg)};}catch(x){o={id:d.id,ok:false,error:String(x&&x.message||x)};}self.postMessage(o);};';
        w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      }
      w.onmessage = function (e) {
        if (!job || e.data.id !== job.id) return;
        var j = job; job = null; clearTimeout(j.timer);
        if (e.data.ok) j.resolve(e.data.value); else j.reject(new Error(e.data.error));
      };
      w.onerror = function () {
        // the worker could not start: run on the page instead
        workerBroken = true; worker = null;
        if (job) { var j = job; job = null; clearTimeout(j.timer); runInline(j.fn, j.arg, j.resolve, j.reject); }
      };
      return w;
    } catch (e) { workerBroken = true; return null; }
  }
  function runInline(fn, arg, resolve, reject) {
    setTimeout(function () { try { resolve(Logic[fn](arg)); } catch (e) { reject(e); } }, 0);
  }
  var logicChain = Promise.resolve();
  function logic(fn, arg, timeoutMs) {
    // one job at a time
    var run = function () {
      return new Promise(function (resolve, reject) {
        if (!worker) worker = makeWorker();
        if (!worker) { runInline(fn, arg, resolve, reject); return; }
        var id = ++jobSeq;
        var timer = setTimeout(function () {
          if (job && job.id === id) { job = null; try { worker.terminate(); } catch (e) { /* ignore */ } worker = null; reject(new Error('timeout')); }
        }, timeoutMs || 45000);
        job = { id: id, fn: fn, arg: arg, resolve: resolve, reject: reject, timer: timer };
        worker.postMessage({ id: id, fn: fn, arg: arg });
      });
    };
    var p = logicChain.then(run, run);
    logicChain = p.catch(function () { /* keep the chain alive */ });
    return p;
  }

  // ------------------------------------------------------------------ who answers the model calls
  // Inside Claude, the page uses the viewer's own Claude account. On the hosted site it uses the
  // site's free allowance, or the visitor's own Anthropic key, which goes from this browser to Anthropic only.
  // The build marks the hosted site. The single-file copy made for Claude never takes the hosted paths.
  var HOSTED = document.documentElement.getAttribute('data-mode') === 'site';
  var RETRY = '\n\nYour previous reply could not be read as JSON. Reply again with the JSON object only, with no text before or after it.';
  var KEY_STORE = 'sequitur.key';
  var KEY_MODELS = {
    complex: { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6' },
    'default': { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }
  };
  var H = { status: null, statusP: null, key: '', exhausted: false };

  var samplePromise = null;
  function getSample() {
    if (!samplePromise) {
      samplePromise = (window.claude && typeof window.claude.use === 'function')
        ? Promise.resolve(window.claude.use('sample')).catch(function () { return null; })
        : Promise.resolve(null);
    }
    return samplePromise;
  }
  function getStatus() {
    if (!H.statusP) {
      H.statusP = fetch('/api/status', { headers: { 'x-sequitur': '1' } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { H.status = j && j.model && typeof j.model.label === 'string' ? j : null; return H.status; })
        .catch(function () { H.status = null; return null; });
    }
    return H.statusP;
  }
  // POST JSON and read a JSON answer. A stopped check aborts the request.
  function postJson(url, body, headers) {
    var init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    Object.keys(headers || {}).forEach(function (k) { init.headers[k] = headers[k]; });
    if (S.abort) init.signal = S.abort.signal;
    return fetch(url, init).then(function (r) {
      return r.text().then(function (t) {
        var j = null;
        try { j = JSON.parse(t); } catch (e) { /* not JSON */ }
        return { ok: r.ok, status: r.status, json: j };
      });
    }, function (e) {
      if (e && e.name === 'AbortError') throw e;
      throw { code: 'network' };
    });
  }
  function claudeProvider(sample) {
    return {
      kind: 'claude',
      label: function () { return 'Claude'; },
      call: function (stage, args, retry, opts, first) {
        var o = {
          modelTier: opts.tier,
          onText: function (u) { if (opts.stage) stageNote(opts.stage, 'Claude is writing: ' + u.text.length.toLocaleString() + ' characters so far.'); }
        };
        if (S.abort) o.signal = S.abort.signal;
        if (first && opts.fresh) o.cache = { refresh: true };
        return sample(P[stage].apply(null, args) + (retry ? RETRY : ''), o);
      }
    };
  }
  // The site's free allowance. The server builds the prompt, so this route can only run Sequitur's own stages.
  function freeProvider(status) {
    return {
      kind: 'free',
      label: function () { return status.model.label; },
      call: function (stage, args, retry, opts) {
        // the quicker setting asks the same model to think less before it answers
        return postJson('/api/ask', { stage: stage, args: args, retry: !!retry, quick: !!(opts && opts.tier === 'default') }, { 'x-sequitur': '1' }).then(function (r) {
          if (r.ok && r.json && typeof r.json.text === 'string') return { text: r.json.text, truncated: !!r.json.truncated };
          var code = r.json && typeof r.json.code === 'string' ? r.json.code : '';
          throw { code: code || (r.status === 429 ? 'rate_limited' : r.status === 402 ? 'budget_exhausted' : r.status === 413 ? 'prompt_too_large' : 'upstream_error') };
        });
      }
    };
  }
  // The visitor's own Anthropic key. The request goes from this browser to Anthropic and nowhere else.
  function keyProvider(key) {
    return {
      kind: 'key',
      label: function (tier) { return (KEY_MODELS[tier] || KEY_MODELS['default']).label; },
      call: function (stage, args, retry, opts) {
        var m = KEY_MODELS[opts.tier] || KEY_MODELS['default'];
        // these models think before they answer, and the thinking counts toward the limit, so the limit leaves room for it
        var body = { model: m.id, max_tokens: 21000, messages: [{ role: 'user', content: P[stage].apply(null, args) + (retry ? RETRY : '') }] };
        var headers = { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' };
        return postJson('https://api.anthropic.com/v1/messages', body, headers).then(function (r) {
          var j = r.json || {};
          if (r.ok && Array.isArray(j.content)) {
            var text = j.content.filter(function (x) { return x && x.type === 'text' && typeof x.text === 'string'; }).map(function (x) { return x.text; }).join('');
            if (!text) throw { code: j.stop_reason === 'refusal' ? 'refused' : 'empty_completion' };
            return { text: text, truncated: j.stop_reason === 'max_tokens' };
          }
          var type = j.error && j.error.type, msg = String(j.error && j.error.message || '');
          var code = r.status === 401 || r.status === 403 ? 'bad_key'
            : r.status === 429 ? 'key_rate_limited'
            : r.status === 413 || type === 'request_too_large' ? 'prompt_too_large'
            : r.status === 529 || type === 'overloaded_error' ? 'overloaded'
            : /credit balance|billing/i.test(msg) ? 'key_no_credit'
            : 'upstream_error';
          throw { code: code };
        });
      }
    };
  }
  function provider() {
    if (!HOSTED) return getSample().then(function (s) { return s ? claudeProvider(s) : null; });
    return getStatus().then(function (st) {
      if (H.key) return keyProvider(H.key);
      if (st && st.free) return freeProvider(st);
      return null;
    });
  }
  function parseJSON(text) {
    if (typeof text !== 'string') return undefined;
    var tries = [text.trim()];
    var m = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
    if (m) tries.push(m[1].trim());
    var a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a >= 0 && b > a) tries.push(text.slice(a, b + 1));
    for (var i = 0; i < tries.length; i++) {
      try { var v = JSON.parse(tries[i]); if (v && typeof v === 'object') return v; } catch (e) { /* try the next form */ }
    }
    return undefined;
  }
  // Ask the model to run one stage and return a JSON object. One bounded retry if the reply cannot be read.
  function ask(stage, args, opts) {
    return provider().then(function (pv) {
      if (!pv) throw { code: 'unavailable' };
      return pv.call(stage, args, false, opts, true).then(function (res) {
        var v = parseJSON(res.text);
        if (v !== undefined) return v;
        if (res.truncated) throw { code: 'truncated' };
        return pv.call(stage, args, true, opts, false).then(function (res2) {
          var v2 = parseJSON(res2.text);
          if (v2 === undefined) throw { code: res2.truncated ? 'truncated' : 'invalid_json' };
          return v2;
        });
      });
    });
  }
  // The name of whatever read the text for an analysis.
  function who(R) { return (R && R.reader) || (HOSTED ? 'the model' : 'Claude'); }
  var ERROR_COPY = {
    unavailable: 'Checking your own text needs this page to be open inside Claude. The worked examples below still run in full.',
    not_granted: 'Claude was not allowed to run for this page, so your text was not checked. The worked examples below still run in full.',
    sampling_disabled: 'Claude is not available for this account, so your text was not checked.',
    not_declared: 'This page is not set up to call Claude yet.',
    capability_disabled: 'Claude cannot be used from this view of the page.',
    capability_removed: 'Claude cannot be used from this view of the page.',
    rate_limited: 'Claude has reached a usage limit. Wait a while before you continue.',
    session_expired: 'Your Claude session has expired. Sign in again before you continue.',
    refused: 'Claude declined to analyse this text.',
    prompt_too_large: 'The text is too long to send. Shorten it and run the check again.',
    truncated: 'Claude\u2019s answer was cut short because the text is long. Try a shorter passage, such as the abstract and conclusion.',
    invalid_json: 'Claude\u2019s answer could not be read.',
    empty_completion: 'Claude returned an empty answer.',
    no_argument: 'No argument was found in this text. Paste a passage that gives reasons for a conclusion.',
    upstream_error: 'The connection to Claude failed.'
  };
  var HOSTED_COPY = {
    unavailable: 'Free checks are not available on this site right now. You can check your own text with your own Anthropic API key. The worked examples below still run in full.',
    free_off: 'Free checks are not available on this site right now. You can check your own text with your own Anthropic API key.',
    budget_exhausted: 'The free checks for this month have been used up. You can continue with your own Anthropic API key.',
    rate_limited: 'You have reached the limit for free checks for now. Wait a while before you continue, or use your own Anthropic API key.',
    busy: 'The model is busy at the moment. Wait a little before you continue.',
    too_long: 'The text is longer than a free check allows. Shorten it, or use your own Anthropic API key.',
    bad_key: 'Anthropic did not accept that API key. Check the key before you continue.',
    key_rate_limited: 'Your Anthropic account has reached a rate limit. Wait a while before you continue.',
    key_no_credit: 'Your Anthropic account has no credit left for API calls.',
    overloaded: 'Anthropic is overloaded at the moment. Wait a little before you continue.',
    network: 'The connection failed. Check your network before you continue.',
    refused: 'The model declined to analyse this text.',
    prompt_too_large: 'The text is too long to send. Shorten it and run the check again.',
    truncated: 'The model\u2019s answer was cut short because the text is long. Try a shorter passage, such as the abstract and conclusion.',
    invalid_json: 'The model\u2019s answer could not be read.',
    empty_completion: 'The model returned an empty answer.',
    upstream_error: 'The connection to the model failed.'
  };
  function errorCopy(code) {
    if (HOSTED) return HOSTED_COPY[code] || (code === 'no_argument' ? ERROR_COPY.no_argument : HOSTED_COPY.upstream_error);
    return ERROR_COPY[code] || ERROR_COPY.upstream_error;
  }

  // ------------------------------------------------------------------ normalizing Claude's output
  var ROLES = ['premise', 'evidence', 'intermediate', 'conclusion'];
  var KINDS = ['deductive', 'causal', 'generalization', 'statistical', 'testimony', 'analogy', 'explanation', 'normative', 'other'];
  var LOGICS = ['classical', 'K', 'D', 'T', 'S4', 'S5'];
  function cleanFormula(s) {
    s = str(s).replace(/^`+|`+$/g, '').replace(/^\$+|\$+$/g, '').replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'").trim();
    s = s.replace(/[.;]\s*$/, '');
    return s;
  }
  function normalizeMap(m) {
    m = m && typeof m === 'object' ? m : {};
    var out = { title: str(m.title) || 'Untitled text', genre: ['philosophy', 'empirical', 'everyday'].indexOf(m.genre) >= 0 ? m.genre : 'everyday', thesis: str(m.thesis), summary: str(m.summary), nodes: [], steps: [], has_statistics: !!m.has_statistics };
    var ids = {};
    arr(m.nodes).slice(0, 24).forEach(function (n, i) {
      if (!n || typeof n !== 'object') return;
      var id = str(n.id) || 'n' + (i + 1);
      if (ids[id] || !str(n.text)) return;
      ids[id] = true;
      out.nodes.push({ id: id, role: ROLES.indexOf(n.role) >= 0 ? n.role : 'premise', text: str(n.text), quote: str(n.quote).slice(0, 300) });
    });
    arr(m.steps).slice(0, 40).forEach(function (s, i) {
      if (!s || typeof s !== 'object') return;
      var from = arr(s.from).map(str).filter(function (x) { return ids[x]; }), to = str(s.to);
      if (!from.length || !ids[to]) return;
      out.steps.push({ id: str(s.id) || 's' + (i + 1), from: from, to: to, kind: KINDS.indexOf(s.kind) >= 0 ? s.kind : 'other', note: str(s.note) });
    });
    var mc = str(m.main_conclusion);
    if (!ids[mc]) {
      var concl = out.nodes.filter(function (n) { return n.role === 'conclusion'; });
      mc = concl.length ? concl[concl.length - 1].id : (out.nodes.length ? out.nodes[out.nodes.length - 1].id : '');
    }
    out.main_conclusion = mc;
    return out;
  }
  function normVocab(v) {
    return arr(v).slice(0, 40).map(function (x) { return x && typeof x === 'object' ? { symbol: str(x.symbol), meaning: str(x.meaning) } : null; })
      .filter(function (x) { return x && x.symbol; });
  }
  function normalizeFormal(f) {
    var out = { arguments: [] };
    arr(f && f.arguments).slice(0, 4).forEach(function (a, i) {
      if (!a || typeof a !== 'object' || !a.conclusion) return;
      var arg = {
        id: 'A' + (out.arguments.length + 1), title: str(a.title) || 'Argument ' + (i + 1), target: str(a.target),
        logic: LOGICS.indexOf(a.logic) >= 0 ? a.logic : 'classical',
        vocabulary: normVocab(a.vocabulary),
        premises: arr(a.premises).slice(0, 14).map(function (p) { return p && typeof p === 'object' ? { node: str(p.node), formula: cleanFormula(p.formula), reading: str(p.reading) } : null; }).filter(function (p) { return p && p.formula; }),
        conclusion: { node: str(a.conclusion.node), formula: cleanFormula(a.conclusion.formula), reading: str(a.conclusion.reading) },
        choices: arr(a.choices).map(str).filter(Boolean).slice(0, 8),
        meaning_shifts: arr(a.meaning_shifts).map(function (x) { return x && typeof x === 'object' ? { term: str(x.term), sense_a: str(x.sense_a), sense_b: str(x.sense_b), where: str(x.where) } : null; }).filter(function (x) { return x && x.term; }).slice(0, 6),
        bridges: [], repairNote: ''
      };
      if (arg.conclusion.formula) out.arguments.push(arg);
    });
    return out;
  }
  function applyRepairs(rep, R) {
    arr(rep && rep.repairs).forEach(function (r) {
      if (!r || typeof r !== 'object') return;
      var a = R.formal.arguments.filter(function (x) { return x.id === str(r.argument); })[0];
      if (!a) return;
      var bridges = arr(r.bridges).slice(0, 8).map(function (b) { return b && typeof b === 'object' ? { formula: cleanFormula(b.formula), reading: str(b.reading), why: str(b.why) } : null; }).filter(function (b) { return b && b.formula; });
      if (!bridges.length) return;
      a.bridges = bridges; a.repairNote = str(r.note);
      var have = {}; a.vocabulary.forEach(function (v) { have[v.symbol] = true; });
      normVocab(r.vocabulary).forEach(function (v) { if (!have[v.symbol]) a.vocabulary.push(v); });
    });
  }
  function normalizeNumbers(n) {
    var out = { claims: [] }, seen = {};
    arr(n && n.claims).slice(0, 30).forEach(function (c, i) {
      if (!c || typeof c !== 'object' || !c.type) return;
      var copy = clone(c);
      copy.id = 'c' + (i + 1); copy.quote = str(c.quote).slice(0, 300); copy.what = str(c.what);
      var key = JSON.stringify([c.type, c.kind, c.op, c.value, c.reported, c.a, c.b, c.df1, c.estimate, c.mean, c.t, c.df]);
      if (seen[key]) return; seen[key] = true;
      out.claims.push(copy);
    });
    return out;
  }
  var BRIDGE_RATINGS = ['uncontroversial', 'plausible', 'contestable', 'doubtful', 'contradicted'];
  var STEP_RATINGS = ['strong', 'moderate', 'weak', 'unsupported'];
  var VERDICTS = ['follows', 'follows_with_reasonable_assumptions', 'depends_on_contestable_assumptions', 'does_not_follow'];
  // The two scales match level for level, so a word from the wrong scale is read as its counterpart.
  var TO_BRIDGE = { strong: 'uncontroversial', moderate: 'plausible', weak: 'contestable', unsupported: 'doubtful' };
  var TO_STEP = { uncontroversial: 'strong', plausible: 'moderate', contestable: 'weak', doubtful: 'unsupported', contradicted: 'unsupported' };
  function onScale(x, list, other) {
    if (!x || typeof x !== 'object') return null;
    var r = str(x.rating).toLowerCase();
    r = list.indexOf(r) >= 0 ? r : other[r];
    return r ? Object.assign({}, x, { rating: r }) : null;
  }
  // A low rating has to name a rival and give a reason to think that it holds. A bare possibility does not lower a rating.
  function heldTo(x, low, floor) {
    if (typeof x.because !== 'string' || low.indexOf(x.rating) < 0) return x.rating;
    return x.because.trim() ? x.rating : floor;
  }
  function normalizeAppraisal(a) {
    a = a && typeof a === 'object' ? a : {};
    return {
      verdict: VERDICTS.indexOf(a.verdict) >= 0 ? a.verdict : null,   // only results saved before the page worked the verdict out carry one
      headline: str(a.headline), explanation: str(a.explanation),
      bridges: arr(a.bridges).map(function (b) { b = onScale(b, BRIDGE_RATINGS, TO_BRIDGE); return b ? { argument: str(b.argument), id: str(b.id), rating: heldTo(b, ['contestable', 'doubtful'], 'plausible'), reason: str(b.reason), rival: str(b.rival), because: str(b.because), answer: str(b.answer) } : null; }).filter(Boolean),
      steps: arr(a.steps).map(function (s) { s = onScale(s, STEP_RATINGS, TO_STEP); return s ? { step: str(s.step), rating: heldTo(s, ['weak', 'unsupported'], 'moderate'), standard: str(s.standard), reason: str(s.reason), would_need: str(s.would_need), rival: str(s.rival), because: str(s.because), answer: str(s.answer) } : null; }).filter(Boolean),
      overreach: arr(a.overreach).map(function (o) { return o && typeof o === 'object' && str(o.claim) ? { claim: str(o.claim), issue: str(o.issue), explanation: str(o.explanation) } : null; }).filter(Boolean).slice(0, 8),
      fidelity: arr(a.fidelity).map(str).filter(Boolean).slice(0, 8)
    };
  }

  // ------------------------------------------------------------------ machine checks
  function systemOf(a) { return a.logic && a.logic !== 'classical' ? a.logic : 'S5'; }
  function checkArg(a) {
    var prem = a.premises.map(function (p, i) { return { id: 'P' + (i + 1), formula: p.formula }; });
    var out = { stated: null, repaired: null, bridgeInfo: null, error: null };
    var sys = systemOf(a);
    return logic('checkArgument', { premises: prem, conclusion: a.conclusion.formula, system: sys, timeMs: 3000 }).then(function (r) {
      out.stated = r;
      if (!a.bridges || !a.bridges.length) return out;
      var br = a.bridges.map(function (b, i) { return { id: 'H' + (i + 1), formula: b.formula }; });
      return logic('checkArgument', { premises: prem.concat(br), conclusion: a.conclusion.formula, system: sys, timeMs: 3000 }).then(function (r2) {
        out.repaired = r2;
        if (!r.ok || !r2.ok) return out;
        return logic('checkBridges', { premises: prem, bridges: br, conclusion: a.conclusion.formula, system: sys }).then(function (bi) { out.bridgeInfo = bi; return out; });
      });
    }).catch(function (e) { out.error = String(e && e.message || e); return out; });
  }
  function checkAll() {
    var R = S.R, chain = Promise.resolve();
    R.formal.arguments.forEach(function (a) {
      chain = chain.then(function () { return checkArg(a); }).then(function (c) { if (S.R === R) S.checks[a.id] = c; });
    });
    return chain;
  }
  function computeNumbers() {
    S.numChecks = {};
    var R = S.R;
    if (!R || !R.numbers) return;
    R.numbers.claims.forEach(function (c) { S.numChecks[c.id] = Stats.check(c); });
  }
  // status of one argument: valid | repaired | invalid | unknown | inconsistent | syntax | error | pending
  function argStatus(a) {
    var c = S.checks[a.id];
    if (!c) return { k: 'pending' };
    if (c.error || !c.stated) return { k: 'error' };
    if (!c.stated.ok) return { k: 'syntax' };
    var st = c.stated;
    if (st.premisesConsistent === false) return { k: 'inconsistent' };
    if (st.verdict === 'valid') return { k: 'valid' };
    if (c.repaired) {
      if (!c.repaired.ok) return { k: st.verdict === 'invalid' ? 'invalid' : 'unknown', bridgeSyntax: true };
      if (c.repaired.premisesConsistent === false) return { k: 'invalid', bridgeClash: true };
      if (c.repaired.verdict === 'valid') return { k: 'repaired' };
      return { k: st.verdict === 'invalid' ? 'invalid' : 'unknown', bridgeFailed: true };
    }
    return { k: st.verdict === 'invalid' ? 'invalid' : 'unknown' };
  }
  var STATUS = {
    valid: { label: 'Valid as stated', cls: 'ok', glyph: '\u22A2' },
    repaired: { label: 'Valid only with added premises', cls: 'warn', glyph: '\u22A2' },
    invalid: { label: 'Does not follow', cls: 'bad', glyph: '\u22AC' },
    unknown: { label: 'Not settled by the prover', cls: 'muted', glyph: '?' },
    inconsistent: { label: 'Premises contradict each other', cls: 'bad', glyph: '\u22A5' },
    syntax: { label: 'A formula could not be read', cls: 'muted', glyph: '?' },
    error: { label: 'The check did not complete', cls: 'muted', glyph: '?' },
    pending: { label: 'Checking', cls: 'muted', glyph: '\u2026' }
  };

  // ------------------------------------------------------------------ stages
  // "redo" lists the later stages whose results are built on this one.
  var STAGE_DEFS = [
    { k: 'map', label: 'Map the argument', who: '%s', redo: ['formal', 'check', 'repair', 'appraise', 'brief'] },
    { k: 'formal', label: 'Translate it into logic', who: '%s', redo: ['check', 'repair', 'appraise', 'brief'] },
    { k: 'check', label: 'Run the prover', who: 'this page' },
    { k: 'repair', label: 'Find the missing premises', who: '%s, verified by the prover', redo: ['appraise', 'brief'] },
    { k: 'numbers', label: 'Recompute the numbers', who: '%s extracts, this page computes', redo: ['appraise'] },
    { k: 'appraise', label: 'Judge what logic cannot settle', who: '%s', redo: [] },
    { k: 'brief', label: 'Write it in plain language', who: '%s, tested by the prover', redo: [] }
  ];
  function stageDef(k) { return STAGE_DEFS.filter(function (d) { return d.k === k; })[0]; }
  // What a finished stage left behind in the analysis, as a state and a one-sentence note.
  // Every stage's result is stored in R, so a check can stop anywhere and continue later.
  function derive(R, k) {
    var args = R.formal ? R.formal.arguments : [];
    switch (k) {
      case 'map':
        return R.map ? { state: 'done', note: 'Found ' + plural(R.map.nodes.length, 'claim', 'claims') + ' and ' + plural(R.map.steps.length, 'step', 'steps') + '.' } : null;
      case 'formal':
        return R.formal ? { state: 'done', note: 'Wrote ' + plural(args.length, 'argument', 'arguments') + ' in formal logic.' } : null;
      case 'check': {
        if (!R.formal || !args.every(function (a) { return S.checks[a.id]; })) return null;
        var counts = {}, order = [];
        args.forEach(function (a) { var s = argStatus(a).k; if (!counts[s]) order.push(s); counts[s] = (counts[s] || 0) + 1; });
        return { state: 'done', note: cap(order.map(function (s) { return counts[s] + ' ' + STATUS[s].label.toLowerCase(); }).join(', ')) + '.' };
      }
      case 'repair': {
        if (!R.formal || !R.repairDone) return null;
        var fixed = args.filter(function (a) { return argStatus(a).k === 'repaired'; }).length;
        var open = args.filter(function (a) { return argStatus(a).k === 'invalid'; }).length;
        if (fixed) return { state: 'done', note: cap(plural(fixed, 'argument becomes', 'arguments become')) + ' valid once premises are added.' + (open ? ' ' + cap(plural(open, 'argument', 'arguments')) + ' could not be repaired.' : '') };
        if (open) return { state: 'done', note: 'No verified repair was found.' };
        return { state: 'skip', note: 'No argument needed added premises.' };
      }
      case 'numbers': {
        if (!R.numbers) return null;
        if (R.numbers.failed) return { state: 'fail', note: 'The figures could not be extracted.' };
        if (R.numbers.skipped) return { state: 'skip', note: 'The text reports no statistics.' };
        var n = R.numbers.claims.length;
        var bad = R.numbers.claims.filter(function (c) { return S.numChecks[c.id] && S.numChecks[c.id].status === 'bad'; }).length;
        return { state: 'done', note: n ? 'Recomputed ' + plural(n, 'figure', 'figures') + '. ' + (bad ? cap(plural(bad, 'figure does', 'figures do')) + ' not match.' : 'None is contradicted.') : 'No figures could be recomputed.' };
      }
      case 'appraise':
        if (R.appraisal) return { state: 'done', note: 'Rated the added premises and the steps that are not deductive.' };
        return R.appraisalFailed ? { state: 'fail', note: 'The judging step did not complete. The machine-checked results are unaffected.' } : null;
      case 'brief': {
        var b = R.brief;
        if (b && b.skipped) return { state: 'skip', note: b.why };
        if (b) {
          var wrote = 'Wrote ' + plural(b.sentences.length, 'sentence', 'sentences') + '.';
          if (b.assembled) return { state: 'done', note: wrote + ' They are the checked lines themselves, because a freer wording could not be confirmed.' };
          var bc = S.briefCheck;
          return { state: 'done', note: wrote + (!bc ? '' : bc.valid ? ' The prover confirmed the brief when it was read back into logic.' : ' The prover did not confirm the brief when it was read back into logic.') };
        }
        return R.briefFailed ? { state: 'fail', note: 'The brief was not written. The rest of the report is unaffected.' } : null;
      }
    }
    return null;
  }
  function stagesFor(R) {
    return STAGE_DEFS.map(function (d) {
      var x = derive(R, d.k);
      return { k: d.k, label: d.label, who: d.who.replace('%s', cap(who(R))), state: x ? x.state : 'todo', note: x ? x.note : '', t0: 0, t1: 0 };
    });
  }
  function stage(k) { return S.stages.filter(function (s) { return s.k === k; })[0]; }
  function setStage(k, state, note) {
    var s = stage(k); if (!s) return;
    if (state === 'run' && s.state !== 'run') { s.t0 = Date.now(); s.t1 = 0; }
    if (state !== 'run' && s.state === 'run') s.t1 = Date.now();
    s.state = state; s.note = note || '';
    renderProgress();
  }
  function syncStage(R, k) {
    var x = derive(R, k);
    setStage(k, x ? x.state : 'todo', x ? x.note : '');
  }
  function stageNote(k, note) {
    var s = stage(k); if (!s || s.state !== 'run') return;
    s.note = note;
    var el = document.querySelector('#progress [data-note="' + k + '"]');
    if (el) el.textContent = note;
  }
  // What is still to do for an analysis.
  function needs(R) {
    return { map: !R.map, formal: !R.formal, repair: !R.repairDone, numbers: !R.numbers || !!R.numbers.failed, appraise: !R.appraisal, brief: !R.brief };
  }
  function isComplete(R) { var n = needs(R); return !(n.map || n.formal || n.repair || n.numbers || n.appraise || n.brief); }
  // Discard one stage's result and everything that was built on it.
  function invalidate(R, k) {
    if (k === 'map') { R.map = null; R.formal = null; }
    if (k === 'map' || k === 'formal') { R.formal = null; R.fixTried = false; R.edited = {}; }
    if (k === 'map' || k === 'formal' || k === 'repair') {
      if (R.formal) R.formal.arguments.forEach(function (a) { a.bridges = []; a.repairNote = ''; });
      R.repairDone = false;
    }
    if (k === 'numbers') R.numbers = null;
    // the verdict rests on every earlier stage; the brief rests on the logic alone
    if (k !== 'brief') { R.appraisal = null; R.appraisalFailed = false; }
    if (k !== 'numbers' && k !== 'appraise') { R.brief = null; R.briefFailed = false; S.briefCheck = null; }
    R.finishedAt = 0;
  }

  // ------------------------------------------------------------------ the pipeline
  function looksNumeric(t) { return /\bp\s*[<=>]\s*\.?\d|\b[tFr]\s*\(\s*\d|\u03C7|\bCI\b|\d\s*%|\bn\s*=\s*\d|\bSD\b/i.test(t); }
  function isCancel(e) { return e && (e.code === 'cancelled' || e.name === 'AbortError'); }
  function digestArgs(R, forRepair, previous) {
    return R.formal.arguments.map(function (a) {
      var c = S.checks[a.id] || {}, st = argStatus(a);
      var o = {
        id: a.id, title: a.title, logic: a.logic,
        vocabulary: a.vocabulary,
        premises: a.premises.map(function (p, i) { return { line: 'P' + (i + 1), formula: p.formula, reading: p.reading }; }),
        conclusion: { formula: a.conclusion.formula, reading: a.conclusion.reading }
      };
      if (forRepair) {
        if (c.stated && c.stated.countermodel) o.counterexample = c.stated.countermodel.lines;
        if (previous && previous[a.id]) o.previous_attempt = previous[a.id];
        return o;
      }
      o.machine_result = STATUS[st.k].label;
      if (c.stated && c.stated.idle && c.stated.idle.length) o.premises_not_needed = c.stated.idle;
      if (c.stated && c.stated.modal) o.valid_in_modal_systems = (c.repaired && c.repaired.ok ? c.repaired : c.stated).systems;
      if (a.bridges.length) {
        o.added_premises = a.bridges.map(function (b, i) {
          return { id: 'H' + (i + 1), formula: b.formula, reading: b.reading };
        });
        o.added_premises_make_it_valid = st.k === 'repaired';
      }
      if (a.meaning_shifts.length) o.meaning_shifts = a.meaning_shifts;
      return o;
    });
  }
  function syntaxProblems(R) {
    var out = [];
    R.formal.arguments.forEach(function (a) {
      var c = S.checks[a.id]; if (!c) return;
      [c.stated, c.repaired].forEach(function (res) {
        if (!res || res.ok) return;
        res.errors.forEach(function (e) {
          var line = e.id === '__conclusion__' ? 'C' : e.id, formula;
          if (line === 'C') formula = a.conclusion.formula;
          else if (line.charAt(0) === 'P') formula = (a.premises[Number(line.slice(1)) - 1] || {}).formula;
          else formula = (a.bridges[Number(line.slice(1)) - 1] || {}).formula;
          if (!out.some(function (x) { return x.argument === a.id && x.line === line; })) {
            out.push({ argument: a.id, line: line, formula: formula, error: e.message, all_lines_of_this_argument: a.premises.map(function (p, i) { return 'P' + (i + 1) + ': ' + p.formula; }).concat(a.bridges.map(function (b, i) { return 'H' + (i + 1) + ': ' + b.formula; })).concat(['C: ' + a.conclusion.formula]) });
          }
        });
      });
    });
    return out;
  }
  function applyFixes(fx, R) {
    arr(fx && fx.fixes).forEach(function (f) {
      if (!f || typeof f !== 'object') return;
      var a = R.formal.arguments.filter(function (x) { return x.id === str(f.argument); })[0];
      var line = str(f.line), formula = cleanFormula(f.formula);
      if (!a || !formula) return;
      if (line === 'C') a.conclusion.formula = formula;
      else if (/^P\d+$/.test(line) && a.premises[Number(line.slice(1)) - 1]) a.premises[Number(line.slice(1)) - 1].formula = formula;
      else if (/^H\d+$/.test(line) && a.bridges[Number(line.slice(1)) - 1]) a.bridges[Number(line.slice(1)) - 1].formula = formula;
    });
  }
  function fixSyntaxOnce(R, tier) {
    var broken = syntaxProblems(R);
    if (!broken.length) return Promise.resolve();
    return ask('fix', [broken], { tier: tier, stage: 'check' }).then(function (fx) { applyFixes(fx, R); return checkAll(); })
      .catch(function (e) { if (isCancel(e)) throw e; });
  }

  function checkpoint(R) { if (S.R === R && R.map) save(); }
  function failureNote(a) {
    var c = S.checks[a.id] || {}, st = argStatus(a);
    return {
      added_premises_tried: a.bridges.map(function (b) { return b.formula; }),
      outcome: st.bridgeSyntax ? 'A formula could not be read: ' + ((c.repaired && c.repaired.errors[0] || {}).message || '') : st.bridgeClash ? 'The added premises contradict the stated premises.' : 'The conclusion still does not follow.',
      counterexample_with_added_premises: c.repaired && c.repaired.countermodel ? c.repaired.countermodel.lines : undefined
    };
  }
  // What the judging step left without a rating: added premises, and steps that are not deductive.
  function unrated(R, ap) {
    var out = [];
    R.formal.arguments.forEach(function (a) {
      a.bridges.forEach(function (b, i) {
        var id = 'H' + (i + 1);
        if (!ap.bridges.some(function (x) { return x.argument === a.id && x.id === id; })) out.push({ argument: a.id, id: id });
      });
    });
    R.map.steps.forEach(function (s) { if (s.kind !== 'deductive' && !ap.steps.some(function (x) { return x.step === s.id; })) out.push({ step: s.id }); });
    return out;
  }
  /* Rate everything once. If a rating is missing, ask for the missing ones a single time.
   * The page works the verdict out, whatever the reply says. */
  function appraise(R, text, o) {
    var digest = appraisalDigest(R);
    return ask('appraise', [text, digest], o).then(function (raw) {
      var ap = normalizeAppraisal(raw), left = unrated(R, ap);
      ap.verdict = null;
      if (!left.length) return ap;
      return ask('appraise', [text, Object.assign({}, digest, { still_to_rate: left })], { tier: o.tier, stage: 'appraise' }).then(function (again) {
        var more = normalizeAppraisal(again);
        left.forEach(function (x) {
          var got = (x.step ? more.steps : more.bridges).filter(function (y) { return x.step ? y.step === x.step : y.argument === x.argument && y.id === x.id; })[0];
          if (got) (x.step ? ap.steps : ap.bridges).push(got);
        });
        return ap;
      }, function (e) { if (isCancel(e)) throw e; return ap; });
    });
  }
  function appraisalDigest(R) {
    var byId = {}; R.map.nodes.forEach(function (n) { byId[n.id] = n.text; });
    return {
      thesis: R.map.thesis,
      arguments: digestArgs(R, false),
      steps_to_judge: R.map.steps.filter(function (s) { return s.kind !== 'deductive'; }).map(function (s) {
        return { step: s.id, kind: s.kind, from: s.from.map(function (id) { return byId[id]; }), to: byId[s.to] };
      }),
      recomputed_numbers: (R.numbers ? R.numbers.claims : []).map(function (c) {
        var r = S.numChecks[c.id] || {};
        return { quote: c.quote, result: r.status === 'ok' ? 'matches' : r.status === 'bad' ? 'does not match' : r.status === 'warn' ? 'questionable' : 'not checkable', detail: r.detail };
      })
    };
  }

  // ------------------------------------------------------------------ the plain-language brief
  function briefPlan(R) { return BRIEF.plan(R, S.checks, argStatus); }
  // The prover's verdict on the brief is never stored. It is worked out again whenever an analysis is shown.
  function recheckBrief(R) {
    S.briefCheck = null;
    if (!R.brief || !R.brief.sentences) return Promise.resolve();
    var plan = briefPlan(R);
    if (!plan.ok) return Promise.resolve();
    return BRIEF.check(plan, R.brief, logic).then(function (c) { if (S.R === R) S.briefCheck = c; });
  }
  /* Write the brief from the lines the prover accepted, then test the prose itself:
   * a second call turns the sentences back into logic without seeing the proof, and the prover runs on that.
   * One rewrite is allowed, either for a draft that breaks the writing rules or for one the prover does not confirm. */
  function writeBrief(R, o) {
    var plan = briefPlan(R);
    if (!plan.ok) { R.brief = { skipped: true, why: plan.why }; S.briefCheck = null; return Promise.resolve(); }
    var settle = function (B, c) { R.brief = B; S.briefCheck = c; };
    var attempt = function (n, previous) {
      stageNote('brief', n === 1 ? 'Writing the argument as prose.' : 'Rewriting the brief to fix what the first draft got wrong.');
      return ask('brief', [BRIEF.writerData(plan, previous)], n === 1 ? o : { tier: o.tier, stage: 'brief' }).then(function (raw) {
        var B = BRIEF.normalize(raw, plan), found = BRIEF.problems(B, plan);
        var draft = function (list) { return { sentences: B.sentences.map(function (s) { return { text: s.text, says: s.says }; }), problems: list }; };
        if (n === 1 && (found.hard.length || found.soft.length)) return attempt(2, draft(found.hard.concat(found.soft)));
        B = BRIEF.strip(B, plan);
        if (!B.sentences.length || BRIEF.problems(B, plan).hard.length) {
          // the draft still leaves out a line or blurs which lines were added, so the checked lines are shown as they are
          var plain = BRIEF.assemble(plan);
          return BRIEF.check(plan, plain, logic).then(function (c) { settle(plain, c); });
        }
        stageNote('brief', 'Reading the brief back into logic.');
        return ask('readback', [BRIEF.readerData(plan, B)], { tier: o.tier, stage: 'brief' }).then(function (rb) {
          BRIEF.applyReadback(B, rb);
          stageNote('brief', 'The prover is testing the brief.');
          return BRIEF.check(plan, B, logic);
        }).then(function (c) {
          if (c.valid || n > 1) { settle(B, c); return null; }
          var failed = c.steps.filter(function (s) { return s.k !== 'valid'; }).map(function (s) {
            return 'When the sentences were read back into logic, the conclusion of the step "' + s.title + '" could not be derived from the sentences that state its claims. State each of those claims in full and at its full strength.';
          });
          if (!c.read) failed = ['The sentences could not all be read back into logic. Write each sentence so that it states its claim exactly.'];
          return attempt(2, draft(failed));
        });
      });
    };
    return attempt(1, null);
  }

  // Run every stage that has no result yet. "fresh" names stages whose Claude call must not reuse a cached answer.
  function pipeline(R, fresh) {
    var text = R.text, tier = R.tier;
    S.error = null; S.running = true; S.abort = new AbortController(); S.confirm = null;
    R.finishedAt = 0; R.appraisalFailed = false; R.briefFailed = false;
    S.stages = stagesFor(R);
    renderAll();
    clearInterval(S.tick); S.tick = setInterval(tickProgress, 1000);
    var numbersP = null, softError = null;
    var opts = function (k, tierOverride, quiet) {
      var o = { tier: tierOverride || tier };
      if (!quiet) o.stage = k;
      if (fresh[k]) { o.fresh = true; fresh[k] = false; }
      return o;
    };

    provider().then(function (pv) {
      // the analysis records what read the text, and a resumed check may be read by something else
      if (pv) { R.reader = pv.label(tier); R.via = pv.kind; S.stages = stagesFor(R); }
      if (R.map) return null;
      setStage('map', 'run');
      return ask('map', [text], opts('map')).then(function (m) {
        var map = normalizeMap(m);
        if (map.nodes.length < 2 || !map.main_conclusion) throw { code: 'no_argument' };
        R.map = map; checkpoint(R);
      });
    }).then(function () {
      syncStage(R, 'map'); renderReport();
      // the numbers are extracted while the logic is being written
      if (!R.numbers || R.numbers.failed) {
        if (R.map.has_statistics || looksNumeric(text)) {
          setStage('numbers', 'run', 'Extracting the reported figures.');
          var hadVerdict = !!R.appraisal;
          // the result is stored the moment it arrives, even if another stage fails meanwhile
          numbersP = ask('numbers', [text], opts('numbers', 'default', true)).then(normalizeNumbers).then(function (n) {
            R.numbers = n; computeNumbers();
            // a verdict written without these figures is out of date
            if (hadVerdict) R.appraisal = null;
            checkpoint(R); syncStage(R, 'numbers');
          }, function (e) {
            if (isCancel(e)) throw e;
            softError = softError || e;
            R.numbers = { claims: [], failed: true }; computeNumbers(); syncStage(R, 'numbers');
          });
          numbersP.catch(function () { /* a stop is handled when the result is awaited */ });
        } else { R.numbers = { claims: [], skipped: true }; syncStage(R, 'numbers'); }
      }
      if (R.formal) return null;
      setStage('formal', 'run');
      return ask('formal', [text, R.map], opts('formal')).then(function (f) {
        var formal = normalizeFormal(f);
        if (!formal.arguments.length) throw { code: 'invalid_json' };
        R.formal = formal; R.fixTried = false; R.repairDone = false; checkpoint(R);
      });
    }).then(function () {
      syncStage(R, 'formal');
      setStage('check', 'run', 'Searching for derivations and counterexamples.');
      renderReport();
      return checkAll();
    }).then(function () {
      if (R.fixTried) return null;
      R.fixTried = true;
      return fixSyntaxOnce(R, tier);
    }).then(function () {
      checkpoint(R); syncStage(R, 'check'); renderReport();
      if (R.repairDone) { syncStage(R, 'repair'); return null; }
      var failing = R.formal.arguments.filter(function (a) { return argStatus(a).k === 'invalid'; });
      if (!failing.length) { R.repairDone = true; checkpoint(R); syncStage(R, 'repair'); return null; }
      setStage('repair', 'run');
      // an earlier, interrupted attempt may have left premises that did not work
      var previous = {};
      failing.forEach(function (a) { if (a.bridges.length) previous[a.id] = failureNote(a); });
      var round = function (n) {
        var ids = {}; failing.forEach(function (a) { ids[a.id] = true; });
        var payload = digestArgs(R, true, previous).filter(function (o) { return ids[o.id]; });
        return ask('repair', [text, payload, Object.keys(previous).length ? 2 : 1], opts('repair')).then(function (rep) {
          applyRepairs(rep, R);
          stageNote('repair', 'The prover is verifying the added premises.');
          var chain = Promise.resolve();
          failing.forEach(function (a) { chain = chain.then(function () { return checkArg(a); }).then(function (c) { S.checks[a.id] = c; }); });
          return chain;
        }).then(function () { return fixSyntaxOnce(R, tier); }).then(function () {
          checkpoint(R); renderReport();
          failing = failing.filter(function (a) { return argStatus(a).k !== 'repaired'; });
          if (failing.length && n < 2) {
            failing.forEach(function (a) { previous[a.id] = failureNote(a); });
            return round(n + 1);
          }
          return null;
        });
      };
      return round(1).then(function () { R.repairDone = true; checkpoint(R); syncStage(R, 'repair'); syncStage(R, 'check'); });
    }).then(function () {
      renderReport();
      if (!numbersP) { if (R.numbers) syncStage(R, 'numbers'); return null; }
      return numbersP;
    }).then(function () {
      renderReport();
      if (R.appraisal) { syncStage(R, 'appraise'); return null; }
      setStage('appraise', 'run');
      return appraise(R, text, opts('appraise')).then(function (a) {
        R.appraisal = a; R.edited = {}; checkpoint(R); syncStage(R, 'appraise');
      }, function (e) {
        if (isCancel(e)) throw e;
        softError = e;
        R.appraisalFailed = true; syncStage(R, 'appraise');
      });
    }).then(function () {
      renderReport();
      if (R.brief) return recheckBrief(R).then(function () { syncStage(R, 'brief'); });
      setStage('brief', 'run');
      return writeBrief(R, opts('brief')).then(function () { checkpoint(R); syncStage(R, 'brief'); }, function (e) {
        if (isCancel(e)) throw e;
        softError = softError || e;
        R.brief = null; R.briefFailed = true; S.briefCheck = null; syncStage(R, 'brief');
      });
    }).then(function () { finish(R, null, softError); }, function (e) {
      // let a figure extraction that is still in flight land before the run is closed
      var end = function () { finish(R, e, null); };
      if (numbersP && !isCancel(e)) numbersP.then(end, end); else end();
    });
  }
  var KEEP = ' The finished steps are kept, and you can resume from where it stopped.';
  function finish(R, e, softError) {
    if (S.R !== R) return;
    S.running = false; S.abort = null;
    clearInterval(S.tick); S.tick = null;
    if (e) {
      var cancelled = isCancel(e);
      S.stages.forEach(function (s) {
        if (s.state !== 'run') return;
        s.state = cancelled ? 'stop' : 'fail'; s.t1 = Date.now();
        s.note = cancelled ? 'Stopped before it finished.' : 'This step did not finish.';
      });
      if (e.code === 'unavailable' || e.code === 'not_granted' || e.code === 'sampling_disabled') S.unavailable = true;
      hostedFailure(e.code);
      S.error = cancelled ? 'The check was stopped.' + KEEP : errorCopy(e.code) + (S.unavailable ? '' : KEEP);
    } else if (softError) {
      hostedFailure(softError.code);
      S.error = errorCopy(softError.code) + ' One step did not complete. Resume the check to run it again.';
    }
    if (isComplete(R) && !R.finishedAt) R.finishedAt = Date.now();
    if (R.map) save();
    if (!R.map && S.unavailable) { S.R = null; showExample(S.lastExample || 'everyday', true); return; }
    renderAll();
  }
  // On the hosted site, a spent allowance or a rejected key changes what can answer the next call.
  function hostedFailure(code) {
    if (!HOSTED) return;
    if (code === 'budget_exhausted' || code === 'free_off') {
      if (H.status) H.status.free = false;
      H.exhausted = code === 'budget_exhausted';
      if (!H.key) S.unavailable = true;
    }
    if (code === 'budget_exhausted' || code === 'free_off' || code === 'rate_limited' || code === 'too_long' || code === 'bad_key') openKeyBox();
    renderHosted();
  }

  // Start a new check from the text box.
  function startNew(text, url) {
    var msg = $('#input-msg');
    if (text.length < 60) { msg.textContent = 'Paste at least a short paragraph that argues for something, or a link to a page.'; msg.hidden = false; return; }
    var max = maxText(), truncated = text.length > max;
    if (truncated) text = text.slice(0, max);
    var tier = depth() === 'quick' ? 'default' : 'complex';
    var R = { source: 'live', startedAt: Date.now(), finishedAt: 0, tier: tier, text: text, textLen: text.length, truncated: truncated, maxChars: max, sourceUrl: url || '', map: null, formal: null, numbers: null, appraisal: null, brief: null, repairDone: false, fixTried: false, edited: {} };
    S.R = R; S.checks = {}; S.numChecks = {}; S.briefCheck = null; S.open = {}; S.progOpen = false;
    pipeline(R, {});
    $('#progress').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function canContinue(R) {
    if (R && R.source === 'live' && R.text) return true;
    S.error = 'The original text of this check is no longer stored in this browser. Paste it again and start a new check.';
    renderControls();
    return false;
  }
  // Continue an interrupted check: only the stages without a result are run.
  function resume() {
    var R = S.R;
    if (S.running || !canContinue(R)) return;
    useDepthShown(R);
    pipeline(R, {});
  }
  // on the site the reader can change between a first run and a later one (a free run, then the visitor's own key),
  // so a check that is continued uses the setting the page shows now
  function useDepthShown(R) { if (HOSTED) R.tier = depth() === 'quick' ? 'default' : 'complex'; }
  // Run one stage again, with a new answer from Claude, and then whatever depends on it.
  function rerun(k) {
    var R = S.R;
    if (S.running || !canContinue(R)) return;
    invalidate(R, k);
    useDepthShown(R);
    if (k === 'numbers') S.numChecks = {}; else if (k !== 'appraise' && k !== 'brief') S.checks = {};
    var fresh = {}; fresh[k] = true;
    pipeline(R, fresh);
  }

  // ------------------------------------------------------------------ reading a link through the viewer's connector
  var URL_RE = /^https?:\/\/[^\s<>"']+$/i;
  var mcpPromise = null;
  function getMcp() {
    if (!mcpPromise) {
      mcpPromise = (window.claude && typeof window.claude.use === 'function')
        ? Promise.resolve(window.claude.use('mcp')).catch(function () { return null; })
        : Promise.resolve(null);
    }
    return mcpPromise;
  }
  var PASTE = ' You can still open the page yourself, copy its text and paste it here.';
  var LINK_COPY = {
    mcp_unavailable: 'Reading a link needs the Exa connector, and connectors cannot be used from this view of the page.' + PASTE,
    server_not_connected: 'Reading a link needs the Exa connector, and it is not connected to your Claude account. You can add it under Connectors in Claude\u2019s settings.' + PASTE,
    needs_reauth: 'Your Exa connector needs to be reconnected under Connectors in Claude\u2019s settings.' + PASTE,
    selection_required: 'You have more than one Exa connector, and Claude needs you to choose one before this page can use it.' + PASTE,
    not_in_manifest: 'Reading links through Exa was not allowed for this page.' + PASTE,
    not_granted: 'Reading links through Exa was not allowed for this page.' + PASTE,
    approval_required: 'Reading this link needs your approval, and none was given.' + PASTE,
    consent_required: 'Reading this link needs your approval, and none was given.' + PASTE,
    blocked_by_policy: 'The Exa page reader is not available to this page on your account.' + PASTE,
    capability_disabled: 'Connectors cannot be used from this view of the page.' + PASTE,
    capability_removed: 'Connectors cannot be used from this view of the page.' + PASTE,
    server_unavailable: 'Exa did not answer. Try the link again in a moment.' + PASTE,
    tool_error: 'Exa could not read that page. Some sites block readers, and some need a login.' + PASTE,
    thin: 'Almost no text came back from that link, which usually means that the site blocked the reader or needs a login.' + PASTE,
    other: 'The link could not be read.' + PASTE
  };
  function parseFetched(raw) {
    // Exa answers in Markdown: a title line, a "URL:" line, the text, and a note when more text remains.
    var next = null, title = '';
    var m = /\s*\[Showing characters \d+ to \d+\.[^\]]*offset=(\d+)[^\]]*\]\s*$/.exec(raw);
    if (m) { next = Number(m[1]); raw = raw.slice(0, m.index); }
    var h = /^\s*# ([^\n]*)\n(?:URL: [^\n]*\n)(?:[A-Z][A-Za-z ]{2,20}: [^\n]*\n)*\n?/.exec(raw);
    if (h) { title = h[1].trim(); raw = raw.slice(h[0].length); }
    return { title: title, body: raw, next: next };
  }
  function tidyFetched(t) {
    return t.replace(/<sup>[\s\S]*?<\/sup>/gi, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\((?:https?:|\/|#)[^)\s]*\)/g, '$1')
      .replace(/<\/?[a-zA-Z][^>]*>/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function resultText(res) {
    var blocks = arr(res && res.content).filter(function (b) { return b && b.type === 'text' && typeof b.text === 'string'; }).map(function (b) { return b.text; });
    var text = blocks.join('\n');
    // some readers answer in JSON
    try {
      var j = JSON.parse(text);
      var item = j && (arr(j.results)[0] || j);
      if (item && typeof item.text === 'string') return (item.title ? '# ' + item.title + '\nURL: \n\n' : '') + item.text;
    } catch (e) { /* plain text, as expected */ }
    return text;
  }
  var READ_COPY = {
    bad_url: 'That does not look like a link this site can read. Paste the text instead.',
    blocked: 'That page refused to be read. Some sites block readers, and some need a login.' + PASTE,
    not_found: 'That page was not found. Check the link.' + PASTE,
    unsupported: 'That link does not lead to a web page or a PDF that can be read here.' + PASTE,
    too_large: 'That page or file is too large to read here.' + PASTE,
    timeout: 'That page took too long to answer.' + PASTE,
    rate_limited: 'Too many links have been read from this connection for now. Wait a while.' + PASTE,
    thin: 'Almost no text came back from that link, which usually means that the site blocked the reader or needs a login.' + PASTE,
    network: 'The connection failed. Check your network and try the link again.',
    other: 'The link could not be read.' + PASTE
  };
  // On the hosted site, the site's own server fetches the page and returns its text. A PDF comes back as a file and is read here.
  function fetchUrlHosted(url) {
    return postJson('/api/read', { url: url }, { 'x-sequitur': '1' }).then(function (r) {
      var j = r.json || {};
      if (r.ok && j.kind === 'pdf' && typeof j.data === 'string') {
        var bin = atob(j.data), buf = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
        return readPdfData(buf.buffer).then(function (text) {
          if (text.length < 300) throw { code: 'thin' };
          return { text: text, title: '' };
        }, function (e) { throw e && e.code ? e : { code: 'unsupported' }; });
      }
      if (r.ok && typeof j.text === 'string') {
        var text = tidyFetched(j.text);
        if (text.length < 300) throw { code: 'thin' };
        return { text: text, title: str(j.title) };
      }
      throw { code: (typeof j.code === 'string' && j.code) || (r.status === 429 ? 'rate_limited' : 'other') };
    });
  }
  function fetchUrl(url) {
    if (HOSTED) return fetchUrlHosted(url);
    return getMcp().then(function (mcp) {
      if (!mcp) throw { code: 'mcp_unavailable' };
      var parts = [], calls = 0, title = '', size = 40000;
      var once = function (offset, retried) {
        var input = { urls: [url], maxCharacters: size };
        if (offset) input.offset = offset;
        return mcp.callTool('Exa', 'web_fetch_exa', input).catch(function (e) {
          // a read may be repeated once when the platform says that is safe
          if (e && e.code === 'response_too_large' && size > 15000) { size = 15000; return once(offset, retried); }
          if (e && e.retryable === true && !retried) {
            var wait = Math.min(8000, (e.retryAfterMs || 1200) + Math.random() * 600);
            return new Promise(function (res) { setTimeout(res, wait); }).then(function () { return once(offset, true); });
          }
          throw e;
        });
      };
      var page = function (offset) {
        calls++;
        return once(offset, false).then(function (res) {
          var p = parseFetched(resultText(res));
          if (!title) title = p.title;
          parts.push(p.body);
          var total = parts.join('').length;
          if (p.next !== null && p.next > offset && total < MAX_TEXT && calls < 4) return page(p.next);
          return null;
        });
      };
      return page(0).then(function () {
        var text = tidyFetched(parts.join(''));
        if (text.length < 300) throw { code: 'thin' };
        return { text: text, title: title };
      });
    });
  }
  function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
  function fetchThenRun(url) {
    var msg = $('#input-msg');
    S.fetching = true; S.error = null; renderControls();
    msg.textContent = HOSTED ? 'Reading the page.' : 'Reading the page through your Exa connector.'; msg.hidden = false;
    fetchUrl(url).then(function (r) {
      S.fetching = false;
      $('#src').value = r.text; updateCount();
      msg.textContent = 'Loaded ' + r.text.length.toLocaleString() + ' characters from ' + (hostOf(url) || 'the link') + '. The text is now in the box, and the check has started.';
      startNew(r.text, url);
    }, function (e) {
      S.fetching = false; renderControls();
      var copy = HOSTED ? READ_COPY : LINK_COPY;
      msg.textContent = copy[e && e.code] || copy.other; msg.hidden = false;
    });
  }
  function run() {
    if (S.running || S.fetching) return;
    if (S.mode === 'build') { if (BUILD) BUILD.run($('#src').value, $('#notes').value); return; }
    var text = $('#src').value.replace(/\r\n/g, '\n').trim();
    $('#input-msg').hidden = true;
    if (URL_RE.test(text)) { fetchThenRun(text); return; }
    startNew(text, '');
  }
  function save() {
    S.savedR = clone(S.R);
    try { localStorage.setItem(LS_KEY, JSON.stringify(S.R)); }
    catch (e) {
      // the text may be too large to store: keep the results without it
      try { var slim = clone(S.R); slim.text = ''; localStorage.setItem(LS_KEY, JSON.stringify(slim)); } catch (e2) { /* storage is optional */ }
    }
  }
  function loadSaved() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return null;
      var R = JSON.parse(raw);
      if (R && R.source === 'live' && R.map && R.map.nodes) return R;
    } catch (e) { /* storage is optional */ }
    return null;
  }

  // ------------------------------------------------------------------ showing an analysis
  function showExample(key, quiet) {
    var ex = EXAMPLES.filter(function (x) { return x.key === key; })[0] || EXAMPLES[0];
    S.lastExample = ex.key;
    var R = { source: 'example', reader: 'Claude', exampleKey: ex.key, label: ex.label, text: ex.text, textLen: ex.text.length, map: normalizeMap(clone(ex.map)), formal: normalizeFormal(clone(ex.formal)), numbers: normalizeNumbers(clone(ex.numbers)), appraisal: normalizeAppraisal(clone(ex.appraisal)), brief: ex.brief ? clone(ex.brief) : null, repairDone: true, edited: {} };
    applyRepairs(clone(ex.repairs), R);
    return show(R, quiet);
  }
  function show(R, quiet) {
    R.edited = R.edited || {};
    // results saved by the first version of this page have no record of the repair stage
    if (R.source === 'live' && R.repairDone === undefined) R.repairDone = !!(R.appraisal || R.finishedAt);
    S.R = R; S.checks = {}; S.numChecks = {}; S.briefCheck = null; S.open = {}; S.confirm = null; S.progOpen = false;
    if (!quiet) S.error = null;
    computeNumbers();
    S.stages = stagesFor(R);
    renderAll();
    if (!R.formal) return Promise.resolve();
    return checkAll().then(function () { return S.R === R ? recheckBrief(R) : null; }).then(function () { if (S.R === R && !S.running) { S.stages = stagesFor(R); renderProgress(); renderReport(); } });
  }

  // ------------------------------------------------------------------ rendering: chrome
  function renderAll() { renderControls(); renderProgress(); renderReport(); }
  function renderControls() {
    var run = $('#run');
    run.disabled = S.running || !!S.fetching || !!S.unavailable;
    run.textContent = S.mode === 'build' ? (S.running ? 'Building\u2026' : 'Build the arguments') : S.fetching ? 'Reading the page\u2026' : S.running ? 'Checking\u2026' : 'Check this argument';
    [].forEach.call(document.querySelectorAll('#modes .mode'), function (b) { b.disabled = S.running || !!S.fetching; });
    var tabs = $('#tabs'), h = '', off = S.running ? ' disabled' : '';
    EXAMPLES.forEach(function (ex) {
      var on = S.R && S.R.source === 'example' && S.R.exampleKey === ex.key;
      h += '<button type="button" class="tab' + (on ? ' on' : '') + '" data-example="' + esc(ex.key) + '" aria-pressed="' + (on ? 'true' : 'false') + '"' + off + '>' + esc(ex.label) + '</button>';
    });
    if (S.savedR) {
      var on2 = S.R && S.R.source === 'live';
      h += '<button type="button" class="tab mine' + (on2 ? ' on' : '') + '" data-example="__saved__" aria-pressed="' + (on2 ? 'true' : 'false') + '"' + off + '>Your last check</button>';
    }
    tabs.innerHTML = h;
    var err = $('#run-error');
    err.hidden = !S.error; err.textContent = S.error || '';
    $('#unavailable').hidden = !S.unavailable || HOSTED;
  }

  // ------------------------------------------------------------------ the hosted site: free checks, or your own key
  function maxText() {
    return HOSTED && !H.key && H.status && H.status.free && H.status.maxChars ? Math.min(MAX_TEXT, H.status.maxChars) : MAX_TEXT;
  }
  function openKeyBox() { var k = $('#keybox'); if (k) k.open = true; }
  function renderHosted() {
    if (!HOSTED) return;
    var st = H.status, via = $('#via'), free = !!(st && st.free);
    // a free run starts on the quicker setting, which takes about a minute; a visitor's own key starts on the thorough one
    if (!H.depthChosen) setDepth(H.key ? 'thorough' : 'quick');
    var tier = depth() === 'quick' ? 'default' : 'complex';
    var t, building = S.mode === 'build';
    if (building) {
      t = H.key ? 'Your builds use your own Anthropic API key, and the arguments are written by ' + KEY_MODELS[tier].label + '.'
        : free ? 'Free builds on this site are written by ' + st.model.label + '. The free allowance is limited each month.'
        : H.exhausted ? 'The free allowance for this month has been used up. Add your own Anthropic API key to build arguments.'
        : 'Free builds are not available on this site right now. Add your own Anthropic API key to build arguments.';
    }
    else if (H.key) t = 'Your checks use your own Anthropic API key and are read by ' + KEY_MODELS[tier].label + '.';
    else if (free) t = 'Free checks on this site are read by ' + st.model.label + '. The free allowance is limited each month, and a free check reads up to ' + maxText().toLocaleString() + ' characters.';
    else if (H.exhausted) t = 'The free checks for this month have been used up. Add your own Anthropic API key to check your own text.';
    else t = 'Free checks are not available on this site right now. Add your own Anthropic API key to check your own text.';
    via.textContent = t;
    var link = st && typeof st.artifactUrl === 'string' && /^https:\/\/claude\.ai\//.test(st.artifactUrl) ? st.artifactUrl : '';
    var alt = $('#via-claude');
    alt.hidden = !link;
    if (link) alt.querySelector('a').href = link;
    $('#depth-wrap').hidden = !(H.key || free);
    $('#key-forget').hidden = !H.key;
    $('#key-use').textContent = H.key ? 'Replace the key' : 'Use this key';
    $('#privacy').textContent = building ? (H.key
      ? 'Your thesis is sent from your browser to Anthropic under your own key, and this site never receives it.'
      : free ? 'Your thesis is sent to ' + st.model.label + ' through Vercel so that the arguments can be written, and this site does not store it.'
      : '') + ' A copy of your last build is kept in this browser and nowhere else.'
      : (H.key
      ? 'A link is read by this site. Your text is sent from your browser to Anthropic under your own key, and this site never receives it.'
      : free ? 'A link is read by this site. Your text is sent to ' + st.model.label + ' through Vercel so that it can be analysed, and this site does not store it.'
      : 'A link is read by this site.') +
      ' A copy of your last check is kept in this browser and nowhere else.';
    updateCount();
  }
  // Work out what can answer a check right now, and show it.
  function refreshAvailability() {
    return provider().then(function (pv) {
      S.unavailable = !pv;
      renderControls(); renderHosted();
      return pv;
    });
  }
  function useKey() {
    var input = $('#key'), v = input.value.trim(), msg = $('#key-msg');
    if (v.length < 20 || /\s/.test(v)) { msg.textContent = 'That does not look like an API key. Paste the whole key, with no spaces.'; msg.hidden = false; return; }
    H.key = v; input.value = '';
    try { if ($('#key-keep').checked) sessionStorage.setItem(KEY_STORE, v); else sessionStorage.removeItem(KEY_STORE); } catch (e) { /* storage is optional */ }
    msg.textContent = 'The key is in use for this tab. It has not been checked yet: Anthropic checks it when you run a check.'; msg.hidden = false;
    S.error = null;
    refreshAvailability();
  }
  function forgetKey() {
    H.key = '';
    try { sessionStorage.removeItem(KEY_STORE); } catch (e) { /* storage is optional */ }
    var msg = $('#key-msg'); msg.textContent = 'The key has been forgotten.'; msg.hidden = false;
    refreshAvailability();
  }
  function initHosted() {
    $('#hosted').hidden = false;
    $('#unavailable').hidden = true;
    try { H.key = sessionStorage.getItem(KEY_STORE) || ''; if (H.key) $('#key-keep').checked = true; } catch (e) { H.key = ''; }
    $('#key-use').addEventListener('click', useKey);
    $('#key-forget').addEventListener('click', forgetKey);
    $('#key').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); useKey(); } });
    $('#how-who').textContent = 'On this site, free checks are read by the model named above the Check button. With your own Anthropic API key, the text is read by Claude.';
    $('#how-links').textContent = 'You can paste a link in place of the text. This site fetches the page and extracts its text, and it reads PDF links as well. If the site blocks readers or needs a login, paste the text.';
    $('#legend-judged').textContent = ' is the language model\u2019s assessment against a named standard. It can be disputed.';
  }
  function secs(ms) { var s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min ' + (s % 60) + ' s'; }
  function stageTime(s) { return s.state === 'run' ? secs(Date.now() - s.t0) : (s.t1 && s.t0 ? secs(s.t1 - s.t0) : ''); }
  function tickProgress() {
    // only the clocks change between stages, so the buttons are left in place
    S.stages.forEach(function (s) {
      if (s.state !== 'run') return;
      var el = document.querySelector('#progress [data-time="' + s.k + '"]');
      if (el) el.textContent = stageTime(s);
    });
  }
  function renderProgress() {
    var host = $('#progress'), R = S.R;
    var show = !!(R && R.source === 'live');
    host.hidden = !show;
    if (!show) { host.innerHTML = ''; return; }
    if (!S.stages.length) S.stages = stagesFor(R);
    var complete = !S.running && isComplete(R);
    var rows = '<ol class="stages">';
    S.stages.forEach(function (s, i) {
      var def = stageDef(s.k);
      var mark = s.state === 'done' ? '\u2713' : s.state === 'run' ? '' : s.state === 'fail' ? '!' : s.state === 'skip' || s.state === 'stop' ? '\u2013' : String(i + 1);
      rows += '<li class="stage ' + s.state + '"><span class="smark" aria-hidden="true">' + mark + '</span><div><div class="slabel">' + esc(s.label) + ' <span class="swho">' + esc(s.who) + '</span></div>' +
        '<div class="snote" data-note="' + s.k + '">' + esc(s.note || (s.state === 'run' ? 'Working.' : s.state === 'todo' && !S.running ? 'Not run yet.' : '')) + '</div>';
      if (!S.running && def.redo && s.state === 'done') {
        if (S.confirm === s.k) {
          var later = def.redo.filter(function (k) { var x = stage(k); return x && (x.state === 'done' || x.state === 'fail'); }).map(function (k) { return stageDef(k).label.toLowerCase(); });
          rows += '<div class="confirm"><p>Running this step again asks ' + esc(who(R)) + ' for a new answer. It also redoes these later steps: ' + esc(later.join('; ')) + '.' +
            (R.edited && Object.keys(R.edited).length && (s.k === 'map' || s.k === 'formal') ? ' Your edits to the formulas will be replaced.' : '') + '</p>' +
            '<button type="button" class="btn small" data-act="rerun-yes" data-stage="' + s.k + '">Run it again</button><button type="button" class="btn small ghost" data-act="rerun-no">Cancel</button></div>';
        } else {
          rows += '<button type="button" class="linkbtn" data-act="rerun" data-stage="' + s.k + '">Run this step again</button>';
        }
      }
      rows += '</div><span class="stime" data-time="' + s.k + '">' + esc(stageTime(s)) + '</span></li>';
    });
    rows += '</ol>';
    var h;
    if (S.running) {
      h = '<div class="phead"><h2 class="sec-title">Checking your text</h2><button type="button" class="btn small ghost" data-act="stop">Stop</button></div>' +
        '<p class="fine">A thorough check can take several minutes. Results appear below as each step finishes. If the check is interrupted, the finished steps are kept.</p>' + rows;
    } else if (!complete) {
      h = '<h2 class="sec-title">This check is not finished</h2><div class="resume"><p>The finished steps are kept. Resuming runs only the steps that are left.</p>' +
        '<button type="button" class="btn" data-act="resume">Resume the check</button></div>' + rows;
    } else {
      h = '<details class="ran"' + (S.progOpen ? ' open' : '') + '><summary>How this check ran, and how to run a step again</summary>' + rows + '</details>';
    }
    host.innerHTML = h;
  }
  function onProgressClick(e) {
    var t = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!t) return;
    var act = t.getAttribute('data-act'), k = t.getAttribute('data-stage');
    if (act === 'stop') { if (S.abort) S.abort.abort(); return; }
    if (act === 'resume') { resume(); return; }
    if (act === 'rerun-no') { S.confirm = null; renderProgress(); return; }
    if (act === 'rerun-yes') { rerun(k); return; }
    if (act === 'rerun') {
      var def = stageDef(k);
      var later = def.redo.filter(function (x) { var s = stage(x); return s && (s.state === 'done' || s.state === 'fail'); });
      if (!later.length) { rerun(k); return; }
      S.confirm = k; S.progOpen = true; renderProgress();
    }
  }

  // ------------------------------------------------------------------ rendering: report
  function chip(cls, text) { return '<span class="chip ' + cls + '">' + esc(text) + '</span>'; }
  function prov(kind) { return kind === 'machine' ? '<span class="prov machine" title="Computed on this page by the prover or by arithmetic">machine-checked</span>' : '<span class="prov judged" title="An assessment made by ' + esc(who(S.R)) + '">judged</span>'; }
  function details(key, summary, body, cls) {
    return '<details class="more ' + (cls || '') + '" data-key="' + esc(key) + '"' + (S.open[key] ? ' open' : '') + '><summary>' + summary + '</summary><div class="more-body">' + body + '</div></details>';
  }
  function nodeById(R) { var m = {}; R.map.nodes.forEach(function (n) { m[n.id] = n; }); return m; }

  var VERDICT = {
    follows: { glyph: '\u22A2', cls: 'ok', label: 'The conclusion follows' },
    follows_with_reasonable_assumptions: { glyph: '\u22A2', cls: 'ok', label: 'It follows, given reasonable unstated premises' },
    depends_on_contestable_assumptions: { glyph: '\u22A2?', cls: 'warn', label: 'It depends on contestable unstated premises' },
    does_not_follow: { glyph: '\u22AC', cls: 'bad', label: 'The conclusion does not follow' }
  };
  function overall(R) {
    var args = R.formal ? R.formal.arguments : [];
    var ks = args.map(function (a) { return argStatus(a).k; });
    var pending = !R.formal || ks.indexOf('pending') >= 0;
    var hard = ks.some(function (k) { return k === 'invalid' || k === 'inconsistent'; });
    var soft = ks.some(function (k) { return k === 'unknown' || k === 'syntax' || k === 'error'; });
    var repaired = ks.some(function (k) { return k === 'repaired'; });
    if (R.appraisal && !pending) {
      // a result saved before the page worked the verdict out keeps the verdict it was given, because its explanation was written for it
      var w = R.source !== 'example' && R.appraisal.verdict ? { verdict: hard ? 'does_not_follow' : R.appraisal.verdict } : VERDICT_RULE.work(R, S.checks, argStatus);
      if (w) return { judged: true, v: w.verdict, spec: VERDICT[w.verdict], by: w.by || null };
    }
    if (pending) return { judged: false, spec: S.running ? { glyph: '\u2026', cls: 'muted', label: 'Working on it' } : { glyph: '?', cls: 'muted', label: 'The check did not finish' } };
    if (hard) return { judged: false, spec: { glyph: '\u22AC', cls: 'bad', label: 'As stated, the conclusion does not follow' } };
    if (soft) return { judged: false, spec: { glyph: '?', cls: 'muted', label: 'The prover could not settle every step' } };
    if (repaired) return { judged: false, spec: { glyph: '\u22A2', cls: 'warn', label: 'Valid only with added premises' } };
    return { judged: false, spec: { glyph: '\u22A2', cls: 'ok', label: 'Every formal step is valid as stated' } };
  }

  var UNRATED = 'It was not rated, so the verdict treats it as contestable.';
  /* The one line or step that sets the verdict, in words. Nothing is said when the conclusion follows outright. */
  function turnsOn(R, o) {
    var by = o.by;
    if (!by || o.v === 'follows') return null;
    var arg = by.arg && R.formal.arguments.filter(function (a) { return a.id === by.arg; })[0];
    if (by.type === 'bridge') {
      var i = Number(by.id.slice(1)) - 1, r = R.appraisal.bridges.filter(function (b) { return b.argument === by.arg && b.id === by.id; })[0];
      return { lead: 'It turns on this unstated premise', text: arg.bridges[i].reading, rating: by.rating && RATE_BRIDGE[by.rating], reason: r ? r.reason : UNRATED };
    }
    if (by.type === 'step') {
      var s = R.map.steps.filter(function (x) { return x.id === by.step; })[0], q = R.appraisal.steps.filter(function (x) { return x.step === by.step; })[0], to = nodeById(R)[s.to];
      return { lead: 'It turns on the step to this claim', text: to ? to.text : '', rating: by.rating && RATE_STEP[by.rating], reason: q ? q.reason : UNRATED };
    }
    return { lead: by.type === 'inconsistent' ? 'The premises of this argument contradict each other' : 'No added premises were found that make this argument valid', text: arg ? arg.title + '.' : '', rating: null, reason: '' };
  }

  function renderReport() {
    var host = $('#report'), R = S.R;
    if (!R || !R.map) { host.innerHTML = ''; return; }
    var h = renderBanner(R) + renderVerdict(R) + renderBrief(R);
    if (R.formal) h += renderArguments(R);
    h += renderNumbers(R) + renderSteps(R) + renderOverreach(R) + renderTree(R) + renderCaveats(R) + renderExport(R);
    host.innerHTML = h;
  }
  function renderBanner(R) {
    if (R.source === 'example') {
      return '<div class="banner"><span class="banner-tag">Worked example</span><p>This text was written for this page, and Claude prepared its analysis in advance. The prover and the arithmetic ran in your browser just now.</p>' +
        details('extext', 'Read the example text', '<div class="extext">' + esc(R.text).replace(/\n\n/g, '</p><p>').replace(/^/, '<p>').replace(/$/, '</p>') + '</div>') + '</div>';
    }
    var host = R.sourceUrl ? hostOf(R.sourceUrl) : '';
    var bits = [(host ? 'Text from ' + host : 'Your text') + ', ' + R.textLen.toLocaleString() + ' characters'];
    if (R.finishedAt && R.startedAt) bits.push('checked in ' + secs(R.finishedAt - R.startedAt));
    bits.push(R.via === 'free' || R.via === 'key' ? 'read by ' + who(R) : R.tier === 'complex' ? 'thorough setting' : 'quicker setting');
    var link = /^https:\/\//i.test(R.sourceUrl || '') ? ' <a href="' + esc(R.sourceUrl) + '" rel="noopener noreferrer">Open the source page.</a>' : '';
    return '<div class="banner"><span class="banner-tag mine">Your check</span><p>' + esc(cap(bits.join(', '))) + '.' + (R.truncated ? ' Only the first ' + (R.maxChars || MAX_TEXT).toLocaleString() + ' characters were analysed.' : '') + link + '</p></div>';
  }
  function renderVerdict(R) {
    var o = overall(R), ap = R.appraisal;
    var args = R.formal ? R.formal.arguments : [];
    var nBridges = args.reduce(function (s, a) { return s + a.bridges.length; }, 0);
    var nNums = R.numbers ? R.numbers.claims.length : 0;
    var nSteps = ap ? ap.steps.length : 0;
    var h = '<section class="verdict ' + o.spec.cls + '" aria-label="Verdict"><div class="vglyph" aria-hidden="true">' + esc(o.spec.glyph) + '</div><div class="vbody">';
    h += '<p class="kicker">' + (o.judged ? 'Verdict' : 'Provisional result from the machine checks') + '</p>';
    h += '<h2 class="vlabel">' + esc(o.spec.label) + '</h2>';
    h += '<p class="thesis"><span class="thesis-tag">Conclusion tested</span> ' + esc(R.map.thesis) + '</p>';
    if (ap && ap.headline) h += '<p class="vhead"><mark>' + esc(ap.headline) + '</mark></p>';
    if (ap && ap.explanation) h += '<p class="vexp">' + esc(ap.explanation) + '</p>';
    var t = o.judged ? turnsOn(R, o) : null;
    if (t) h += '<p class="vturn"><span class="lbl">' + esc(t.lead) + '</span> ' + esc(t.text) + (t.rating ? ' ' + chip(t.rating[0], t.rating[1]) : '') + (t.reason ? '<span class="vwhy">' + esc(t.reason) + '</span>' : '') + '</p>';
    if (ap && (ap.headline || ap.explanation)) h += '<p class="vprov">' + prov('judged') + (ap.verdict && R.source !== 'example' ? ' The verdict and its explanation are ' + esc(who(R)) + '\u2019s reading of the checked results.' : ' ' + esc(cap(who(R))) + ' rated each added premise and each step that is not deductive. The page works the verdict out from those ratings and the prover\u2019s results by a fixed rule: the main conclusion is as secure as the weakest thing it needs.') + '</p>';
    h += '<dl class="tally"><div><dt>' + prov('machine') + '</dt><dd>' + esc(plural(args.length, 'argument', 'arguments') + (nNums ? ' and ' + plural(nNums, 'figure', 'figures') : '')) + '</dd></div>' +
      '<div><dt>' + prov('judged') + '</dt><dd>' + esc(plural(nBridges, 'added premise', 'added premises') + ' and ' + plural(nSteps, 'inferential step', 'inferential steps')) + '</dd></div></dl>';
    if (R.source === 'live' && !ap && !S.running && R.formal) h += '<p class="note-edit">The judging step has not run, so the added premises and the steps that are not deductive are unrated. Resume the check above to run it. The machine-checked results are complete.</p>';
    if (R.edited && Object.keys(R.edited).length) h += '<p class="note-edit">You edited the formal version of at least one argument. The machine results are current. The judged ratings were written for the original version. To bring them up to date, open the list of steps above and run the judging step again.</p>';
    h += '</div></section>';
    return h;
  }

  // ------------------------------------------------------------------ rendering: the plain-language brief
  var BRIEF_FAIL = {
    invalid: 'did not follow from the sentences that state its reasons', unknown: 'could not be settled by the prover', syntax: 'could not be read as logic',
    missing: 'was not stated in full', merged: 'was stated in the same sentence as one of its reasons', clash: 'rested on sentences that contradict each other'
  };
  function briefRating(R, c) {
    if (!R.appraisal || (R.edited && R.edited[c.arg])) return null;
    return R.appraisal.bridges.filter(function (x) { return x.argument === c.arg && x.id === c.line; })[0] || null;
  }
  // The added claim that a sentence states, if it states one.
  function briefAdded(s, plan) {
    var ids = s.says.filter(function (id) { return plan.byId[id] && plan.byId[id].role === 'added'; });
    return ids.length ? plan.byId[ids[0]] : null;
  }
  /* The two things a reader has to know about a brief, as plain sentences:
   * what the prover found when the prose was read back, and which sentences the author never wrote. */
  function briefNotes(R, plan) {
    var b = R.brief, bc = S.briefCheck, out = { machine: '', machineOk: true, added: '', rated: '', stale: false };
    if (R.edited && Object.keys(R.edited).length) out.stale = true;
    else if (b.assembled) out.machine = 'These sentences are the checked lines themselves, in the words the formal version gives them, because a freer wording could not be confirmed.';
    else if (bc && !bc.read) { out.machineOk = false; out.machine = 'This brief has not been tested, because its sentences could not all be read back into logic. The line-by-line version below is the one the prover checked.'; }
    else if (bc && bc.valid) {
      out.machine = 'A second reading turned these sentences back into logic without seeing the proof, and the prover derived each conclusion from the sentences that state its reasons.' +
        (bc.same === true ? ' The final sentence is logically equivalent to the conclusion tested.' : bc.same === false ? ' The prover could not confirm that the final sentence says exactly what the conclusion tested says, so compare the two.' : '');
    } else if (bc) {
      out.machineOk = false;
      var bad = bc.steps.filter(function (x) { return x.k !== 'valid'; }).map(function (x) { return 'the conclusion of \u201C' + x.title + '\u201D ' + (BRIEF_FAIL[x.k] || BRIEF_FAIL.unknown); });
      out.machine = 'The prover did not confirm this brief. When a second reading turned the sentences back into logic, ' + bad.join(', and ') + '. The line-by-line version below is the one the prover checked.';
    }
    var counts = {}, order = [], n = 0;
    b.sentences.forEach(function (s) {
      var c = briefAdded(s, plan); if (!c) return;
      var r = briefRating(R, c), key = r ? r.rating : '';
      n++;
      if (key) { if (!counts[key]) order.push(key); counts[key] = (counts[key] || 0) + 1; }
    });
    if (!n) out.added = 'Every sentence states something the author said. Nothing had to be added.';
    else {
      out.added = cap(plural(n, 'sentence states a premise', 'sentences state premises')) + ' that the author did not give. ' +
        (n === 1 ? 'It is marked \u201Cadded\u201D, and the conclusion follows only once it is granted.' : 'They are marked \u201Cadded\u201D, and the conclusion follows only once they are granted.');
      if (order.length) {
        var weak = order.some(function (k) { return k === 'contestable' || k === 'doubtful' || k === 'contradicted'; });
        out.rated = cap(who(R)) + ' rated ' + (n === 1 ? 'it ' + order[0] : 'them as follows: ' + order.map(function (k) { return counts[k] + ' ' + k; }).join(', ')) + '.' +
          (weak ? ' A valid argument can still rest on a premise that is false, so read the marked sentences with care.' : '');
      }
    }
    return out;
  }
  function renderBrief(R) {
    var b = R.brief;
    if (!b || !R.formal) return '';
    var h = '<section class="block brief" id="brief"><h2 class="sec-title">The argument in plain language</h2>';
    if (b.skipped) return h + '<p class="sec-lead">' + esc(b.why) + '</p></section>';
    var plan = briefPlan(R);
    if (!plan.ok) {
      if (plan.pending) return '';
      return h + '<p class="note-edit">The brief was written for an earlier version of the formal argument, and that version has changed. To write a new brief, open the list of steps above and run the brief step again.</p></section>';
    }
    var notes = briefNotes(R, plan);
    var anyAdded = b.sentences.some(function (s) { return briefAdded(s, plan); });
    h += '<p class="sec-lead">' + (anyAdded ? 'This is the shortest version of the argument that is formally valid, written as ordinary prose. It includes the premises that had to be added.' : 'This is the argument written as ordinary prose. It states every line the conclusion needs and nothing more.') + '</p>';
    h += '<div class="brief-text">' + BRIEF.paragraphs(plan, b).map(function (para) {
      return '<p>' + para.map(function (i) {
        var s = b.sentences[i], c = briefAdded(s, plan), t = esc(BRIEF.sentenceText(s, plan));
        if (!c) return '<span class="bs">' + t + '</span>';
        var r = briefRating(R, c), spec = r ? RATE_BRIDGE[r.rating] : null;
        return '<span class="bs added">' + t + ' <span class="btag ' + (spec ? spec[0] : 'warn') + '"' + (r && r.reason ? ' title="' + esc(r.reason) + '"' : '') + '>added' + (spec ? ', ' + esc(spec[1].toLowerCase()) : '') + '</span></span>';
      }).join(' ') + '</p>';
    }).join('') + '</div>';
    h += '<ul class="plain brief-notes">';
    if (notes.stale) h += '<li>You edited the formal version of at least one argument. This brief was written for the original version. To bring it up to date, open the list of steps above and run the brief step again.</li>';
    else if (notes.machine) h += '<li' + (notes.machineOk ? '' : ' class="unconfirmed"') + '>' + prov('machine') + ' ' + esc(notes.machine) + '</li>';
    h += '<li>' + esc(notes.added) + (notes.rated ? ' ' + prov('judged') + ' ' + esc(notes.rated) : '') + '</li>';
    h += '</ul>';
    h += '<p class="brief-copy"><button type="button" class="btn ghost" data-act="copy-brief">Copy the brief</button><span id="brief-msg" class="fine" role="status"></span></p><textarea id="brief-area" class="copy-area" hidden readonly aria-label="The brief as plain text"></textarea>';
    return h + '</section>';
  }

  var RATE_BRIDGE = { uncontroversial: ['ok', 'Uncontroversial'], plausible: ['ok', 'Plausible'], contestable: ['warn', 'Contestable'], doubtful: ['bad', 'Doubtful'], contradicted: ['bad', 'Contradicted'] };
  var RATE_STEP = { strong: ['ok', 'Strong'], moderate: ['mid', 'Moderate'], weak: ['warn', 'Weak'], unsupported: ['bad', 'Unsupported'] };
  function lineErr(res, id) {
    if (!res || res.ok) return null;
    var e = res.errors.filter(function (x) { return x.id === id; })[0];
    return e ? e.message : null;
  }
  function formulaHtml(res, id, raw) {
    var err = lineErr(res, id);
    if (err) return '<p class="formula err"><span class="raw">' + esc(raw) + '</span></p><p class="ferr">The prover could not read this formula: ' + esc(err) + '.</p>';
    var txt = res && res.pretty && res.pretty[id] ? res.pretty[id] : raw;
    return '<p class="formula">' + esc(txt) + '</p>';
  }
  function listLines(nums) {
    if (nums.length === 1) return 'Line ' + nums[0] + ' is';
    return 'Lines ' + nums.slice(0, -1).join(', ') + ' and ' + nums[nums.length - 1] + ' are';
  }
  function renderArguments(R) {
    var args = R.formal.arguments, byId = nodeById(R);
    var h = '<section class="block" id="arguments"><h2 class="sec-title">The argument, line by line</h2><p class="sec-lead">Each inference is written out with numbered premises. A line marked with a plus sign was not stated by the author. It had to be added before the conclusion would follow.</p>';
    args.forEach(function (a, idx) { h += renderArg(R, a, idx, args.length, byId); });
    return h + '</section>';
  }
  function renderArg(R, a, idx, total, byId) {
    var c = S.checks[a.id], st = argStatus(a), spec = STATUS[st.k];
    var stated = c && c.stated, rep = c && c.repaired;
    var n = a.premises.length;
    var shown = st.k === 'repaired' ? rep : stated;         // the result whose bookkeeping we show
    var idle = shown && shown.idle ? shown.idle : [];
    var target = byId[a.target];
    var h = '<article class="sheet ' + spec.cls + '" id="arg-' + esc(a.id) + '">';
    h += '<header class="sheet-head"><p class="kicker">Argument ' + (idx + 1) + ' of ' + total + '</p><h3>' + esc(a.title) + '</h3>';
    h += '<div class="sheet-verdict"><span class="sglyph" aria-hidden="true">' + esc(spec.glyph) + '</span>' + chip(spec.cls, st.k === 'repaired' ? 'Valid only with ' + plural(a.bridges.length, 'added premise', 'added premises') : spec.label) + (st.k === 'pending' ? '' : prov('machine')) + '</div>';
    h += '<p class="sheet-sum">' + esc(resultSentence(a, c, st, idle)) + '</p></header>';

    h += '<ol class="lines">';
    a.premises.forEach(function (p, i) {
      var id = 'P' + (i + 1), node = byId[p.node];
      h += '<li class="line"><span class="ln">' + (i + 1) + '</span><div class="lbody"><p class="reading">' + esc(p.reading || (node && node.text) || '') + '</p>' + formulaHtml(stated, id, p.formula);
      if (node && node.quote) h += '<p class="quote">\u201C' + esc(node.quote) + '\u201D</p>';
      if (idle.indexOf(id) >= 0) h += '<p class="tags"><span class="tag idle">not needed for the conclusion</span></p>';
      h += '</div></li>';
    });
    a.bridges.forEach(function (b, j) {
      var id = 'H' + (j + 1), info = c && c.bridgeInfo && c.bridgeInfo.bridges[id];
      var rating = R.appraisal && !R.edited[a.id] ? R.appraisal.bridges.filter(function (x) { return x.argument === a.id && x.id === id; })[0] : null;
      h += '<li class="line bridge"><span class="ln">+' + (n + j + 1) + '</span><div class="lbody"><p class="reading">' + esc(b.reading || 'A premise added during editing.') + '</p>' + formulaHtml(rep, id, b.formula);
      if (b.why) h += '<p class="why"><span class="lbl">Why it is needed</span> ' + esc(b.why) + '</p>';
      if (rating) {
        var rr = RATE_BRIDGE[rating.rating];
        h += '<div class="assess">' + chip(rr[0], rr[1]) + prov('judged') + '<p>' + esc(rating.reason) + '</p></div>';
      }
      if (info && st.k === 'repaired') {
        var facts = [];
        if (info.aloneEntails) facts.push('This premise yields the conclusion with no help from the stated premises, so the stated premises do no work.');
        else if (info.followsFromStated) facts.push('This premise already follows from the stated ones, so it adds nothing.');
        else if (!info.needed) facts.push('The conclusion follows without this premise once the other additions are made.');
        else facts.push('This line is needed. Without it, the conclusion does not follow.');
        h += '<p class="mfact">' + prov('machine') + ' ' + esc(facts.join(' ')) + '</p>';
      }
      h += '<p class="tags"><span class="tag added">not stated by the author</span>' + (idle.indexOf(id) >= 0 ? '<span class="tag idle">not needed for the conclusion</span>' : '') + '</p></div></li>';
    });
    h += '<li class="line therefore"><span class="ln" aria-label="Therefore">\u2234</span><div class="lbody"><p class="reading">' + esc(a.conclusion.reading || (target && target.text) || '') + '</p>' + formulaHtml(stated, '__conclusion__', a.conclusion.formula);
    if (st.k === 'valid' || st.k === 'repaired') h += '<p class="qed"><span aria-hidden="true">\u220E</span> ' + (st.k === 'valid' ? 'Follows from the lines above.' : 'Follows only when the added lines are included.') + '</p>';
    h += '</div></li></ol>';

    // meaning shifts
    a.meaning_shifts.forEach(function (m) {
      h += '<div class="shift">' + chip('warn', 'A word changes meaning') + prov('judged') + '<p><strong>\u201C' + esc(m.term) + '\u201D</strong> is used in two senses. In one place it means ' + esc(m.sense_a.replace(/\.$/, '')) + '. In another it means ' + esc(m.sense_b.replace(/\.$/, '')) + '. ' + esc(m.where) + '</p></div>';
    });
    // modal systems
    var modalRes = rep && rep.ok && rep.modal ? rep : stated;
    if (modalRes && modalRes.ok && modalRes.modal && modalRes.systems) {
      h += '<div class="modal"><p class="modal-lead">' + prov('machine') + ' This argument uses necessity or possibility. Its validity depends on which logic of necessity is assumed. The verdict above uses ' + esc(modalRes.system) + '.</p><div class="systems">';
      Logic.SYSTEMS.forEach(function (s) {
        var v = modalRes.systems[s];
        h += '<span class="sys ' + (v === 'valid' ? 'ok' : v === 'invalid' ? 'bad' : 'muted') + (s === modalRes.system ? ' chosen' : '') + '"><b>' + s + '</b> ' + (v === 'valid' ? 'valid' : v === 'invalid' ? 'invalid' : 'unsettled') + '</span>';
      });
      h += '</div></div>';
    }
    // counterexample
    if (stated && stated.ok && stated.verdict === 'invalid') {
      var cm = stated.countermodel;
      var body = cm ? '<p>In this situation every stated premise is true and the conclusion is false. One such situation is enough to show that the conclusion does not follow.</p><ul class="cm">' + cm.lines.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('') + '</ul>'
        : '<p>The prover exhausted every way of deriving the conclusion and found none. It did not find a small situation to display.</p>';
      h += details('cm-' + a.id, 'The counterexample ' + prov('machine'), body);
    }
    if (rep && rep.ok && rep.verdict === 'invalid' && rep.countermodel) {
      h += details('cm2-' + a.id, 'A counterexample that survives the added premises ' + prov('machine'), '<ul class="cm">' + rep.countermodel.lines.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('') + '</ul>');
    }
    // derivation
    if (shown && shown.ok && shown.verdict === 'valid') {
      var dv;
      if (shown.proof && shown.proof.length) {
        dv = '<p>This is the prover\u2019s own derivation. It assumes that the conclusion is false and derives a contradiction, which shows that the conclusion cannot be false while the premises are true.</p><ol class="proof">' + shown.proof.map(function (s) {
          var why = s.rule === 'input' ? (s.goal ? 'the conclusion, denied' : s.label ? 'from ' + (s.label.charAt(0) === 'P' ? 'line ' + s.label.slice(1) : 'added line ' + (n + Number(s.label.slice(1)))) : s.axiom ? 'a law of identity' : 'a background rule of the logic') : (s.rule === 'factor' ? 'simplifying ' + s.from.join(', ') : 'combining ' + s.from.join(' and '));
          return '<li><span class="pf">' + esc(s.text) + '</span><span class="pw">' + esc(why) + '</span></li>';
        }).join('') + '</ol>';
      } else {
        dv = '<p>The prover checked every possible case for the terms in this argument. In none of them are the premises true and the conclusion false.</p>';
      }
      h += details('pf-' + a.id, 'How the prover established this ' + prov('machine'), dv);
    }
    // symbols and notes
    if (a.vocabulary.length) {
      h += details('voc-' + a.id, 'What the symbols mean', '<dl class="vocab">' + a.vocabulary.map(function (v) { return '<div><dt>' + esc(v.symbol) + '</dt><dd>' + esc(v.meaning) + '</dd></div>'; }).join('') + '</dl>');
    }
    if (a.choices.length || a.repairNote) {
      h += details('ch-' + a.id, 'Choices made in the translation ' + prov('judged'), '<ul class="plain">' + a.choices.concat(a.repairNote ? [a.repairNote] : []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>');
    }
    h += details('ed-' + a.id, 'Edit the formulas and re-check', renderEditor(a, c), 'editor');
    return h + '</article>';
  }
  function resultSentence(a, c, st, idle) {
    var n = a.premises.length;
    var idleNums = idle.map(function (id) { return id.charAt(0) === 'P' ? Number(id.slice(1)) : n + Number(id.slice(1)); }).sort(function (x, y) { return x - y; });
    var idleTxt = idleNums.length ? ' ' + listLines(idleNums) + ' not needed: the conclusion follows without ' + (idleNums.length === 1 ? 'it' : 'them') + '.' : '';
    switch (st.k) {
      case 'pending': return 'The prover is working on this argument.';
      case 'valid': return (n ? 'The conclusion follows from the stated premises.' : 'The conclusion is a truth of logic and needs no premises.') + idleTxt;
      case 'repaired': return 'As stated, the conclusion does not follow. It does follow once ' + (a.bridges.length === 1 ? 'one premise is' : a.bridges.length + ' premises are') + ' added.' + idleTxt;
      case 'invalid':
        if (st.bridgeClash) return 'As stated, the conclusion does not follow. The premises proposed to fill the gap contradict the stated ones, so they do not repair it.';
        if (st.bridgeSyntax) return 'As stated, the conclusion does not follow. A proposed added premise could not be read by the prover.';
        if (st.bridgeFailed) return 'As stated, the conclusion does not follow, and it still does not follow with the premises proposed so far.';
        return 'The conclusion does not follow from the stated premises.';
      case 'unknown': return 'The prover found neither a derivation nor a counterexample within its limits, so this argument is left unsettled.';
      case 'inconsistent': return 'The stated premises contradict each other. Anything at all follows from a contradiction, so this argument establishes nothing as written.';
      case 'syntax': return 'A formula in this argument could not be read by the prover. Open the editor below to correct it.';
      default: return 'The check on this argument did not complete' + (c && c.error === 'timeout' ? ' because the prover ran out of time' : '') + '.';
    }
  }
  function renderEditor(a, c) {
    var h = '<p>Edit any formula, then run the prover again. No language model is called. The syntax is described at the end of the page.</p><div class="ed" data-arg="' + esc(a.id) + '">';
    a.premises.forEach(function (p, i) { h += edRow('P' + (i + 1), 'Line ' + (i + 1) + ', stated', p.formula, a.id); });
    a.bridges.forEach(function (b, j) { h += edRow('H' + (j + 1), 'Line ' + (a.premises.length + j + 1) + ', added', b.formula, a.id, true); });
    h += edRow('C', 'Conclusion', a.conclusion.formula, a.id);
    h += '<label class="edrow"><span class="edlab">Logic of necessity</span><select id="ed-' + esc(a.id) + '-logic" data-field="logic">' + ['classical', 'K', 'D', 'T', 'S4', 'S5'].map(function (l) { return '<option value="' + l + '"' + (a.logic === l ? ' selected' : '') + '>' + (l === 'classical' ? 'No modal operators (classical)' : l) + '</option>'; }).join('') + '</select></label>';
    h += '<div class="edbtns"><button type="button" class="btn small" data-act="recheck" data-arg="' + esc(a.id) + '">Run the prover again</button><button type="button" class="btn small ghost" data-act="addline" data-arg="' + esc(a.id) + '">Add a premise</button></div></div>';
    return h;
  }
  function edRow(line, label, value, argId, removable) {
    var id = 'ed-' + argId + '-' + line;
    return '<label class="edrow" for="' + esc(id) + '"><span class="edlab">' + esc(label) + '</span><input type="text" id="' + esc(id) + '" data-field="' + esc(line) + '" value="' + esc(value) + '" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off">' +
      (removable ? '<span class="edhint">Clear this box to remove the line.</span>' : '') + '</label>';
  }

  var NUM_STATUS = { bad: ['bad', 'Does not match'], warn: ['warn', 'Needs a look'], ok: ['ok', 'Matches'], info: ['muted', 'Recomputed'], skip: ['muted', 'Not checkable'] };
  function renderNumbers(R) {
    if (!R.numbers || !R.numbers.claims.length) return '';
    var order = { bad: 0, warn: 1, ok: 2, info: 3, skip: 4 };
    var claims = R.numbers.claims.slice().sort(function (x, y) { return order[S.numChecks[x.id].status] - order[S.numChecks[y.id].status]; });
    var bad = claims.filter(function (c) { return S.numChecks[c.id].status === 'bad'; }).length;
    var h = '<section class="block" id="numbers"><h2 class="sec-title">The numbers, recomputed</h2><p class="sec-lead">Each figure below was recalculated from other numbers printed in the same text. ' +
      (bad ? esc(plural(bad, 'figure does', 'figures do')) + ' not match.' : 'No figure is contradicted.') + ' ' + esc(cap(who(R))) + ' picked out the figures, and this page did the arithmetic.</p><ul class="nums">';
    claims.forEach(function (c) {
      var r = S.numChecks[c.id], sp = NUM_STATUS[r.status] || NUM_STATUS.skip;
      h += '<li class="num ' + sp[0] + '"><div class="num-head">' + chip(sp[0], sp[1]) + prov('machine') + (r.flipsSignificance ? chip('bad', 'Changes the significance') : '') + '</div>' +
        (c.what ? '<p class="num-what">' + esc(c.what) + '</p>' : '') + '<p class="num-detail">' + esc(r.detail || '') + '</p>' + (c.quote ? '<p class="quote">\u201C' + esc(c.quote) + '\u201D</p>' : '') + '</li>';
    });
    return h + '</ul></section>';
  }

  var KIND_LABEL = { deductive: 'by logic alone', causal: 'as a causal inference', generalization: 'as a generalization', statistical: 'from a statistical test', testimony: 'on someone\u2019s word', analogy: 'by analogy', explanation: 'as the best explanation', normative: 'as a claim about what should be done', other: 'as support' };
  function renderSteps(R) {
    var ap = R.appraisal;
    if (!ap || !ap.steps.length) return '';
    var byId = nodeById(R), steps = {};
    R.map.steps.forEach(function (s) { steps[s.id] = s; });
    var order = { unsupported: 0, weak: 1, moderate: 2, strong: 3 };
    var list = ap.steps.filter(function (x) { return steps[x.step]; }).sort(function (x, y) { return order[x.rating] - order[y.rating]; });
    if (!list.length) return '';
    var h = '<section class="block" id="steps"><h2 class="sec-title">Steps that logic cannot settle</h2><p class="sec-lead">These steps move from evidence to a wider claim. No prover can certify them, so each is rated against a named standard of reasoning.</p><ul class="steps">';
    list.forEach(function (x) {
      var s = steps[x.step], rr = RATE_STEP[x.rating];
      h += '<li class="step ' + rr[0] + '"><div class="step-head">' + chip(rr[0], rr[1]) + prov('judged') + '</div>';
      h += '<div class="flow"><div class="from">' + s.from.map(function (id) { return '<p>' + esc(byId[id] ? byId[id].text : '') + '</p>'; }).join('') + '</div><div class="arrow" aria-hidden="true">\u2193 <span>' + esc(KIND_LABEL[s.kind] || 'as support') + '</span></div><div class="to"><p>' + esc(byId[s.to] ? byId[s.to].text : '') + '</p></div></div>';
      if (x.standard) h += '<p class="std"><span class="lbl">Standard applied</span> ' + esc(x.standard) + '</p>';
      h += '<p>' + esc(x.reason) + '</p>';
      if (x.would_need) h += '<p class="need"><span class="lbl">What would strengthen it</span> ' + esc(x.would_need) + '</p>';
      h += '</li>';
    });
    return h + '</ul></section>';
  }
  var ISSUE_LABEL = { scope: 'Scope', causation: 'Causation', certainty: 'Certainty', magnitude: 'Size of the effect' };
  function renderOverreach(R) {
    var ap = R.appraisal;
    if (!ap || !ap.overreach.length) return '';
    var h = '<section class="block" id="overreach"><h2 class="sec-title">Where the conclusion outruns its support</h2><ul class="over">';
    ap.overreach.forEach(function (o) {
      h += '<li><div class="step-head">' + chip('warn', ISSUE_LABEL[o.issue] || 'Overreach') + prov('judged') + '</div><p class="claim">\u201C' + esc(o.claim.replace(/^["\u201C]|["\u201D]$/g, '')) + '\u201D</p><p>' + esc(o.explanation) + '</p></li>';
    });
    return h + '</ul></section>';
  }
  var TREE_LABEL = { deductive: 'Meant to follow by logic alone from:', causal: 'Inferred as a cause from:', generalization: 'Generalized from:', statistical: 'Read off a statistical test:', testimony: 'Taken on the word of:', analogy: 'Argued by analogy from:', explanation: 'Offered as the best explanation of:', normative: 'Drawn as what should be done from:', other: 'Supported by:' };
  var ROLE_LABEL = { premise: 'Premise', evidence: 'Evidence', intermediate: 'Step', conclusion: 'Conclusion' };
  function renderTree(R) {
    var byId = nodeById(R), incoming = {}, seen = {};
    R.map.steps.forEach(function (s) { (incoming[s.to] = incoming[s.to] || []).push(s); });
    var argFor = {};
    if (R.formal) R.formal.arguments.forEach(function (a, i) { argFor[a.target] = { a: a, i: i }; });
    function stepBadge(s) {
      if (s.kind === 'deductive' && argFor[s.to]) {
        var st = argStatus(argFor[s.to].a), sp = STATUS[st.k];
        return chip(sp.cls, 'Argument ' + (argFor[s.to].i + 1) + ': ' + sp.label.toLowerCase());
      }
      var x = R.appraisal && R.appraisal.steps.filter(function (y) { return y.step === s.id; })[0];
      if (x) return chip(RATE_STEP[x.rating][0], RATE_STEP[x.rating][1].toLowerCase());
      return '';
    }
    function node(id, depth) {
      var n = byId[id]; if (!n) return '';
      var again = seen[id]; seen[id] = true;
      var h = '<li><div class="tn r-' + n.role + '"><span class="trole">' + ROLE_LABEL[n.role] + '</span><span class="ttext">' + esc(n.text) + '</span></div>';
      if (!again && depth < 10 && incoming[id]) {
        incoming[id].forEach(function (s) {
          h += '<div class="tstep"><p class="tkind">' + esc(TREE_LABEL[s.kind] || TREE_LABEL.other) + ' ' + stepBadge(s) + '</p><ul class="tree">' + s.from.map(function (f) { return node(f, depth + 1); }).join('') + '</ul></div>';
        });
      }
      return h + '</li>';
    }
    var body = '<ul class="tree root">' + node(R.map.main_conclusion, 0) + '</ul>';
    var orphans = R.map.nodes.filter(function (n) { return !seen[n.id]; });
    if (orphans.length) body += '<p class="fine">Other claims in the text that do not feed the main conclusion:</p><ul class="tree">' + orphans.map(function (n) { return '<li><div class="tn r-' + n.role + '"><span class="trole">' + ROLE_LABEL[n.role] + '</span><span class="ttext">' + esc(n.text) + '</span></div></li>'; }).join('') + '</ul>';
    return '<section class="block" id="map"><h2 class="sec-title">The shape of the argument</h2><p class="sec-lead">' + esc(R.map.summary) + '</p>' + body + '</section>';
  }
  function renderCaveats(R) {
    var items = (R.appraisal ? R.appraisal.fidelity : []).slice();
    var h = '<section class="block" id="caveats"><h2 class="sec-title">How far to trust this report</h2><ul class="plain">';
    h += '<li>The prover\u2019s results are exact for the formulas shown. Whether those formulas say what the author meant is a judgment, which is why every formula is displayed and can be edited.</li>';
    h += '<li>A valid argument can still have false premises. This report tests whether the conclusion follows, not whether the stated premises are true.</li>';
    items.forEach(function (x) { h += '<li>' + prov('judged') + ' ' + esc(x) + '</li>'; });
    return h + '</ul></section>';
  }
  function renderExport() {
    return '<section class="block export"><button type="button" class="btn ghost" data-act="copy">Copy this report as Markdown</button>' + pdfButton('data-act="pdf"', 'Download this report as a PDF', 'btn ghost') +
      '<span id="copy-msg" class="fine" role="status"></span><textarea id="copy-area" class="copy-area" hidden readonly aria-label="Report as Markdown"></textarea></section>';
  }

  // ------------------------------------------------------------------ PDF export
  /* On the site the file is handed to the browser as an ordinary download. Inside Claude a page may not start a download,
   * so the file goes through Claude's own save service, and the button shows only once that service has answered. */
  var saver = null, pdfBusy = false;
  function pdfButton(attr, label, cls) { return '<button type="button" class="' + cls + ' pdfbtn" ' + attr + '>' + esc(label) + '</button>'; }
  function initPdf() {
    var root = document.documentElement;
    if (HOSTED) { root.setAttribute('data-pdf', '1'); return; }
    if (!(window.claude && typeof window.claude.use === 'function')) return;
    Promise.resolve(window.claude.use('downloads')).then(function (d) {
      if (d && typeof d.save === 'function') { saver = d; root.setAttribute('data-pdf', '1'); }
    }, function () {});
  }
  function deliver(made) {
    if (saver) return saver.save({ filename: made.filename, data: made.blob }).then(function () { return 'saved'; });
    var url = URL.createObjectURL(made.blob), a = document.createElement('a');
    a.href = url; a.download = made.filename; a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 4000);
    return Promise.resolve('saved');
  }
  var PDF_FAIL = {
    declined: 'The download was cancelled. Nothing was saved.',
    rate_limited: 'Another download is still waiting for an answer. Try again in a moment.',
    host_unavailable: 'This app cannot save files. Open Sequitur in a browser or on a computer to save the PDF.',
    too_large: 'The PDF is too large to save here. The Markdown copy still works.'
  };
  // o: node, title, kind, button, msg (the element that reports progress)
  function exportPdf(o) {
    if (pdfBusy || !o.node || !o.node.firstChild) return;
    pdfBusy = true;
    var label = o.button.textContent, say = function (t) { o.msg.textContent = t; };
    o.button.disabled = true;
    SEQ_PDF.make({ node: o.node, title: o.title, kind: o.kind, site: HOSTED ? location.host : 'sequitur.fyi', lang: navigator.language,
      base: document.documentElement.getAttribute('data-pdfexport') || '', onProgress: say
    }).then(function (made) {
      say('Saving ' + plural(made.pages, 'page', 'pages') + '.');
      return deliver(made).then(function () { say('The PDF has ' + plural(made.pages, 'page', 'pages') + '. Its text is part of a picture, so it cannot be selected. Use the Markdown copy for text.'); });
    }).then(null, function (e) {
      var code = e && e.code;
      if (code && PDF_FAIL[code]) say(PDF_FAIL[code]);
      else if (code) say('The PDF could not be saved here. The Markdown copy still works.');
      else if (e && e.message === 'load') say('The parts that make the PDF could not be loaded. Check the connection and try again.');
      else say('The PDF could not be made. The Markdown copy still works.');
    }).then(function () { pdfBusy = false; o.button.disabled = false; o.button.textContent = label; });
  }

  // ------------------------------------------------------------------ Markdown export
  function markdown(R) {
    var o = overall(R), ap = R.appraisal, byId = nodeById(R), L = [];
    L.push('# ' + R.map.title, '');
    L.push('**' + o.spec.label + '.** ' + (ap && ap.headline ? ap.headline : ''), '');
    L.push('Conclusion tested: ' + R.map.thesis, '');
    if (ap && ap.explanation) L.push(ap.explanation, '');
    var tn = o.judged ? turnsOn(R, o) : null;
    if (tn) L.push('**' + tn.lead + '.** ' + tn.text + (tn.rating ? ' [judged] ' + tn.rating[1] + '.' : '') + (tn.reason ? ' ' + tn.reason : ''), '');
    L.push('Findings marked [machine] were computed by a prover or by arithmetic. Findings marked [judged] are ' + who(R) + '\u2019s assessment.', '');
    var bplan = R.brief && R.brief.sentences ? briefPlan(R) : null;
    if (bplan && bplan.ok) {
      var bn = briefNotes(R, bplan);
      L.push('## The argument in plain language', '');
      BRIEF.paragraphs(bplan, R.brief).forEach(function (para) {
        L.push(para.map(function (i) {
          var s = R.brief.sentences[i], c = briefAdded(s, bplan), r = c ? briefRating(R, c) : null;
          return BRIEF.sentenceText(s, bplan) + (c ? ' [added' + (r ? ', ' + r.rating : '') + ']' : '');
        }).join(' '), '');
      });
      if (!bn.stale && bn.machine) L.push('- [machine] ' + bn.machine);
      L.push('- ' + bn.added + (bn.rated ? ' [judged] ' + bn.rated : ''), '');
    }
    (R.formal ? R.formal.arguments : []).forEach(function (a, i) {
      var c = S.checks[a.id] || {}, st = argStatus(a), n = a.premises.length;
      L.push('## Argument ' + (i + 1) + ': ' + a.title, '');
      L.push('[machine] ' + (st.k === 'repaired' ? 'Valid only with ' + plural(a.bridges.length, 'added premise', 'added premises') : STATUS[st.k].label) + '. ' + resultSentence(a, c, st, (st.k === 'repaired' ? c.repaired : c.stated || {}).idle || []), '');
      a.premises.forEach(function (p, k) { L.push((k + 1) + '. ' + p.reading + '  \n   `' + ((c.stated && c.stated.pretty && c.stated.pretty['P' + (k + 1)]) || p.formula) + '`'); });
      a.bridges.forEach(function (b, k) {
        var rating = ap && !R.edited[a.id] ? ap.bridges.filter(function (x) { return x.argument === a.id && x.id === 'H' + (k + 1); })[0] : null;
        L.push((n + k + 1) + '. **Added, not stated by the author:** ' + b.reading + '  \n   `' + ((c.repaired && c.repaired.pretty && c.repaired.pretty['H' + (k + 1)]) || b.formula) + '`' + (rating ? '  \n   [judged] ' + RATE_BRIDGE[rating.rating][1] + '. ' + rating.reason : ''));
      });
      L.push('', 'Therefore: ' + a.conclusion.reading + '  \n`' + ((c.stated && c.stated.pretty && c.stated.pretty.__conclusion__) || a.conclusion.formula) + '`', '');
      if (c.stated && c.stated.ok && c.stated.verdict === 'invalid' && c.stated.countermodel) L.push('[machine] Counterexample to the argument as stated: ' + c.stated.countermodel.lines.join(' '), '');
      var mr = c.repaired && c.repaired.ok && c.repaired.modal ? c.repaired : c.stated;
      if (mr && mr.ok && mr.modal && mr.systems) L.push('[machine] Validity by modal logic: ' + Logic.SYSTEMS.map(function (s) { return s + ' ' + mr.systems[s]; }).join(', ') + '.', '');
      a.meaning_shifts.forEach(function (m) { L.push('[judged] The phrase "' + m.term + '" changes meaning. ' + m.where, ''); });
    });
    if (R.numbers && R.numbers.claims.length) {
      L.push('## The numbers, recomputed', '');
      R.numbers.claims.forEach(function (c) { var r = S.numChecks[c.id]; L.push('- [machine] ' + (NUM_STATUS[r.status] || NUM_STATUS.skip)[1] + '. ' + (r.detail || '')); });
      L.push('');
    }
    if (ap && ap.steps.length) {
      L.push('## Steps that logic cannot settle', '');
      var steps = {}; R.map.steps.forEach(function (s) { steps[s.id] = s; });
      ap.steps.forEach(function (x) {
        var s = steps[x.step]; if (!s) return;
        L.push('- [judged] ' + RATE_STEP[x.rating][1] + ' (' + x.standard + '). From: ' + s.from.map(function (id) { return byId[id] ? byId[id].text : ''; }).join(' ') + ' To: ' + (byId[s.to] ? byId[s.to].text : '') + ' ' + x.reason + (x.would_need ? ' ' + x.would_need : ''));
      });
      L.push('');
    }
    if (ap && ap.overreach.length) {
      L.push('## Where the conclusion outruns its support', '');
      ap.overreach.forEach(function (x) { L.push('- [judged] "' + x.claim + '" ' + x.explanation); });
      L.push('');
    }
    L.push('## How far to trust this report', '');
    L.push('- The prover\u2019s results are exact for the formulas shown. Whether the formulas say what the author meant is a judgment.');
    L.push('- A valid argument can still have false premises. This report tests whether the conclusion follows, not whether the stated premises are true.');
    (ap ? ap.fidelity : []).forEach(function (x) { L.push('- [judged] ' + x); });
    L.push('', 'Made with Sequitur.');
    return L.join('\n');
  }

  // ------------------------------------------------------------------ events
  function onReportClick(e) {
    var t = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!t) return;
    var act = t.getAttribute('data-act'), R = S.R;
    if (act === 'copy') {
      var md = markdown(R), msg = $('#copy-msg'), area = $('#copy-area');
      var fallback = function () { area.hidden = false; area.value = md; area.focus(); area.select(); msg.textContent = 'Copying was blocked. The report is in the box below. Select it and copy it.'; };
      try { navigator.clipboard.writeText(md).then(function () { msg.textContent = 'The report is on your clipboard.'; }, fallback); } catch (x) { fallback(); }
      return;
    }
    if (act === 'pdf') {
      exportPdf({ node: $('#report'), title: R.map && R.map.title, kind: 'Argument check', button: t, msg: $('#copy-msg') });
      return;
    }
    if (act === 'copy-brief') {
      var bp = R.brief && R.brief.sentences ? briefPlan(R) : null;
      if (!bp || !bp.ok) return;
      var txt = BRIEF.text(bp, R.brief), bmsg = $('#brief-msg'), barea = $('#brief-area');
      var bfall = function () { barea.hidden = false; barea.value = txt; barea.focus(); barea.select(); bmsg.textContent = 'Copying was blocked. The brief is in the box below. Select it and copy it.'; };
      try { navigator.clipboard.writeText(txt).then(function () { bmsg.textContent = 'The brief is on your clipboard.'; }, bfall); } catch (x2) { bfall(); }
      return;
    }
    var a = R.formal.arguments.filter(function (x) { return x.id === t.getAttribute('data-arg'); })[0];
    if (!a) return;
    var box = t.closest('.ed');
    var read = function () {
      box.querySelectorAll('[data-field]').forEach(function (inp) {
        var f = inp.getAttribute('data-field'), v = f === 'logic' ? inp.value : cleanFormula(inp.value);
        if (f === 'logic') a.logic = v;
        else if (f === 'C') { if (v) a.conclusion.formula = v; }
        else if (f.charAt(0) === 'P') { if (v) a.premises[Number(f.slice(1)) - 1].formula = v; }
        else a.bridges[Number(f.slice(1)) - 1].formula = v;
      });
      a.bridges = a.bridges.filter(function (b) { return b.formula; });
    };
    if (act === 'addline') {
      read();
      a.bridges.push({ formula: 'true', reading: 'A premise added during editing.', why: '', user: true });
      R.edited[a.id] = true;
      S.open['ed-' + a.id] = true;
      renderReport();
      var last = $('#ed-' + a.id + '-H' + a.bridges.length);
      if (last) { last.focus(); last.select(); }
      return;
    }
    if (act === 'recheck') {
      read();
      R.edited[a.id] = true;
      S.open['ed-' + a.id] = true;
      t.disabled = true; t.textContent = 'Checking\u2026';
      checkArg(a).then(function (c) {
        S.checks[a.id] = c;
        if (S.R === R) { renderReport(); var el = $('#arg-' + a.id); if (el) el.scrollIntoView({ block: 'start' }); if (R.source === 'live') save(); }
      });
    }
  }
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function () { rej(new Error('load')); };
      document.head.appendChild(s);
    });
  }
  var pdfReady = null;
  function readPdf(file) { return file.arrayBuffer().then(readPdfData); }
  function readPdfData(buf) {
    var base = document.documentElement.getAttribute('data-pdfjs') || 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
    if (!pdfReady) pdfReady = loadScript(base + 'pdf.min.js').then(function () { return loadScript(base + 'pdf.worker.min.js'); });
    return pdfReady.then(function () {
      var lib = window.pdfjsLib;
      lib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
      return lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
    }).then(function (doc) {
      var pages = [], n = Math.min(doc.numPages, 120), chain = Promise.resolve();
      for (var i = 1; i <= n; i++) {
        (function (i) {
          chain = chain.then(function () { return doc.getPage(i); }).then(function (pg) { return pg.getTextContent(); }).then(function (tc) {
            var out = '';
            tc.items.forEach(function (it) { if (typeof it.str === 'string') out += it.str + (it.hasEOL ? '\n' : (it.str && !/\s$/.test(it.str) ? ' ' : '')); });
            pages.push(out.replace(/[ \t]+\n/g, '\n').replace(/-\n(?=[a-z])/g, '').replace(/[ \t]{2,}/g, ' '));
          });
        })(i);
      }
      return chain.then(function () { return pages.join('\n\n').trim(); });
    });
  }
  function onFile(e) {
    var f = e.target.files && e.target.files[0], msg = $('#input-msg');
    if (!f) return;
    var done = function (text) {
      if (!text || text.trim().length < 40) { msg.textContent = 'No readable text was found in that file. If it is a scanned document, paste the text instead.'; msg.hidden = false; return; }
      $('#src').value = text; updateCount();
      msg.textContent = 'Loaded ' + text.length.toLocaleString() + ' characters from ' + f.name + '.'; msg.hidden = false;
    };
    var fail = function () { msg.textContent = 'That file could not be read here. Paste the text into the box instead.'; msg.hidden = false; };
    msg.textContent = 'Reading ' + f.name + '.'; msg.hidden = false;
    if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') readPdf(f).then(done, fail);
    else if (/^text\/|json|xml/.test(f.type) || /\.(txt|md|markdown|tex|html?|rtf|csv)$/i.test(f.name)) f.text().then(function (t) { done(/\.html?$/i.test(f.name) ? new DOMParser().parseFromString(t, 'text/html').body.textContent : t); }, fail);
    else fail();
    e.target.value = '';
  }
  function updateCount() {
    var n = $('#src').value.length, el = $('#count');
    if (S.mode === 'build') { el.textContent = n > 600 ? n.toLocaleString() + ' characters. A thesis can be at most 600.' : ''; return; }
    el.textContent = n ? n.toLocaleString() + ' characters' + (n > maxText() ? '. Only the first ' + maxText().toLocaleString() + ' will be analysed.' : '') : '';
  }

  // ------------------------------------------------------------------ the two jobs: check an argument, or build one
  var PLACEHOLDER = {
    check: 'Paste the text here, or a link to an article, a paper or a post.',
    build: 'State a thesis in a sentence. For example: Schools should start later in the morning for teenagers.'
  };
  function setMode(m) {
    if (m !== 'check' && m !== 'build') return;
    if (S.running || S.fetching || !BUILD && m === 'build') return;
    var box = $('#src');
    if (m !== S.mode) { S.texts[S.mode] = box.value; S.mode = m; box.value = S.texts[m]; S.error = null; $('#input-msg').hidden = true; }
    try { localStorage.setItem(MODE_KEY, m); } catch (e) { /* storage is optional */ }
    $('#top').setAttribute('data-mode', m);
    box.placeholder = PLACEHOLDER[m];
    $('#input').setAttribute('aria-label', m === 'build' ? 'Thesis to argue for and against' : 'Text to check');
    [].forEach.call(document.querySelectorAll('#modes .mode'), function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-mode') === m ? 'true' : 'false'); });
    updateCount();
    renderControls();
    if (HOSTED) renderHosted();
    else {
      var pv = $('#privacy');
      if (!S.privacyText) S.privacyText = pv.textContent;
      pv.textContent = m === 'build' ? 'Your thesis is sent to Claude under your own account. A copy of your last build is kept in this browser and nowhere else.' : S.privacyText;
    }
    if (m === 'build' && !BUILD.state.B) BUILD.start();
  }

  // ------------------------------------------------------------------ start
  function start(data) {
    data = data || {};
    if (typeof data.text === 'string') $('#src').value = data.text;
    if (data.depth === 'quick' || data.depth === 'thorough') setDepth(data.depth);
    updateCount();
    $('#run').addEventListener('click', run);
    $('#progress').addEventListener('click', onProgressClick);
    $('#progress').addEventListener('toggle', function (e) { if (e.target && e.target.classList && e.target.classList.contains('ran')) S.progOpen = e.target.open; }, true);
    $('#file').addEventListener('change', onFile);
    $('#depth-wrap').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-depth]') : null;
      if (!b || S.running) return;
      H.depthChosen = true;
      setDepth(b.getAttribute('data-depth'));
      if (HOSTED) renderHosted();
    });
    initDrawer();
    if (typeof SEQ_BUILD !== 'undefined' && $('#breport')) {
      BUILD = SEQ_BUILD.init({ $: $, esc: esc, plural: plural, clone: clone, cap: cap, logic: logic, ask: ask, provider: provider, S: S, HOSTED: HOSTED, depth: depth,
        pdfButton: pdfButton, exportPdf: exportPdf, errorCopy: errorCopy, hostedFailure: hostedFailure, chip: chip, isCancel: isCancel, secs: secs, cleanFormula: cleanFormula, refresh: renderControls });
      $('#modes').addEventListener('click', function (e) { var b = e.target.closest ? e.target.closest('[data-mode]') : null; if (b) setMode(b.getAttribute('data-mode')); });
    }
    $('#src').addEventListener('input', updateCount);
    $('#tabs').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-example]') : null;
      if (!b || S.running) return;
      var k = b.getAttribute('data-example');
      if (k === '__saved__') { if (S.savedR) show(clone(S.savedR)); } else showExample(k);
      $('#report').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('#report').addEventListener('click', onReportClick);
    $('#report').addEventListener('toggle', function (e) {
      var k = e.target && e.target.getAttribute && e.target.getAttribute('data-key');
      if (k) S.open[k] = e.target.open;
    }, true);
    $('#form').addEventListener('submit', function (e) { e.preventDefault(); });
    S.savedR = loadSaved();
    if (S.savedR) {
      // an unfinished check comes back with its text, ready to resume
      if (!$('#src').value && S.savedR.text && !isComplete(S.savedR)) { $('#src').value = S.savedR.text; updateCount(); }
      show(clone(S.savedR));
    } else showExample('everyday');
    if (HOSTED) initHosted();
    refreshAvailability();
    // the page reopens in the mode it was left in; a link ending in #build opens the builder
    var wanted = null;
    try { wanted = location.hash === '#build' ? 'build' : location.hash === '#check' ? 'check' : localStorage.getItem(MODE_KEY); } catch (e) { /* storage is optional */ }
    if (BUILD && wanted === 'build') setMode('build');
    initPdf();
    document.documentElement.setAttribute('data-ready', '1');
  }
  var hot = window.claude && window.claude.hot;
  try { if (hot && hot.snapshot) hot.snapshot(function () { return { text: $('#src').value.slice(0, 200000), depth: depth() }; }); } catch (e) { /* optional */ }
  var boot = function (d) { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { start(d); }); else start(d); };
  if (hot && hot.ready) hot.ready(boot); else boot((hot && hot.data) || {});

  window.__sequitur = { state: S, hosted: H, show: show, showExample: showExample, markdown: markdown, resume: resume, rerun: rerun, setMode: setMode, build: function () { return BUILD; } };
})();
