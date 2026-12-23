/* The plain-language brief: the checked argument written as ordinary prose.
 *
 * The brief is built from the lines the prover accepted, never from the original text.
 * Each sentence names the lines it states, so the page can tell which sentences were added,
 * and a second reading turns the sentences back into logic so that the prover can test the prose itself.
 * Everything here is pure, so the same code runs in the page and in the tests. */
var SEQ_BRIEF = (function () {
  'use strict';
  var Logic = typeof SequiturLogic !== 'undefined' ? SequiturLogic : (typeof require !== 'undefined' ? require('./engine.js') : null);

  function arr(x) { return Array.isArray(x) ? x : []; }
  function str(x) { return x === null || x === undefined ? '' : String(x).trim(); }
  function squash(f) { return str(f).replace(/\s+/g, ''); }
  function uniq(list) { return list.filter(function (x, i) { return list.indexOf(x) === i; }); }
  function words(t) { return str(t).split(/\s+/).filter(Boolean).length; }

  // The names of individuals that a formula mentions, such as socrates or tram_line.
  function namesIn(formula, into) {
    var ast;
    try { ast = Logic.parse(formula); } catch (e) { return; }
    (function walk(f) {
      if (!f) return;
      switch (f.t) {
        case 'atom': f.args.forEach(term); break;
        case 'eq': term(f.a); term(f.b); break;
        case 'not': case 'all': case 'ex': case 'box': case 'dia': walk(f.f); break;
        case 'and': case 'or': case 'imp': case 'iff': walk(f.l); walk(f.r); break;
      }
      function term(t) {
        if (t.t !== 'fn') return;
        if (!t.args.length) { if (into.indexOf(t.n) < 0) into.push(t.n); }
        else t.args.forEach(term);
      }
    })(ast);
  }

  /* What the brief has to say: every line the conclusion needs, once, in the order of the proof.
   * statusOf(argument) gives the prover's verdict on it; checks holds the prover's results by argument id.
   * A premise that is the conclusion of an earlier argument is not listed again. */
  function plan(R, checks, statusOf) {
    var args = R && R.formal ? R.formal.arguments : [];
    if (!args.length) return { ok: false, why: 'No brief was written, because the argument was not put into formal logic.' };
    for (var i = 0; i < args.length; i++) {
      var k = statusOf(args[i]).k;
      if (k === 'pending') return { ok: false, pending: true, why: 'The prover has not finished.' };
      if (k !== 'valid' && k !== 'repaired') {
        return { ok: false, why: 'No brief was written, because the prover found no valid version of argument ' + (i + 1) + '. A brief is written only when every step of the argument has been checked.' };
      }
    }
    var main = R.map ? R.map.main_conclusion : '', mainIdx = args.length - 1;
    args.forEach(function (a, n) { if (main && (a.target === main || a.conclusion.node === main)) mainIdx = n; });
    var nodeText = {};
    arr(R.map && R.map.nodes).forEach(function (n) { nodeText[n.id] = n.text; });

    var claims = [], byId = {}, out = [], vocabulary = [], seenSym = {}, names = [], modal = null;
    function add(c) { claims.push(c); byId[c.id] = c; namesIn(c.formula, names); }
    function earlier(n, p) {
      for (var j = 0; j < n; j++) {
        var b = args[j];
        if ((p.node && b.conclusion.node && p.node === b.conclusion.node) || squash(p.formula) === squash(b.conclusion.formula)) return b.id + '.C';
      }
      return null;
    }
    args.forEach(function (a, n) {
      var c = checks[a.id] || {}, repaired = statusOf(a).k === 'repaired';
      var shown = repaired ? c.repaired : c.stated;
      var idle = (shown && shown.idle) || [];
      var prem = [];
      a.premises.forEach(function (p, j) {
        var line = 'P' + (j + 1);
        if (idle.indexOf(line) >= 0) return;
        var from = earlier(n, p);
        if (from) { if (prem.indexOf(from) < 0) prem.push(from); return; }
        var id = a.id + '.' + line;
        add({ id: id, arg: a.id, line: line, role: 'stated', text: str(p.reading) || str(nodeText[p.node]), formula: p.formula });
        prem.push(id);
      });
      (repaired ? a.bridges : []).forEach(function (b, j) {
        var line = 'H' + (j + 1);
        if (idle.indexOf(line) >= 0) return;
        var id = a.id + '.' + line;
        add({ id: id, arg: a.id, line: line, role: 'added', text: str(b.reading), formula: b.formula });
        prem.push(id);
      });
      var cid = a.id + '.C';
      add({ id: cid, arg: a.id, line: 'C', role: n === mainIdx ? 'conclusion' : 'step', text: str(a.conclusion.reading) || str(nodeText[a.conclusion.node]), formula: a.conclusion.formula, from: prem });
      out.push({ id: a.id, title: a.title, system: a.logic && a.logic !== 'classical' ? a.logic : 'S5', premises: prem, conclusion: cid, main: n === mainIdx });
      if (a.logic && a.logic !== 'classical' && !modal) modal = a.logic;
      arr(a.vocabulary).forEach(function (v) { if (v && v.symbol && !seenSym[v.symbol]) { seenSym[v.symbol] = true; vocabulary.push({ symbol: v.symbol, meaning: v.meaning }); } });
    });
    if (claims.some(function (c) { return !c.text; })) return { ok: false, why: 'No brief was written, because a line of the argument has no plain-language reading.' };
    return { ok: true, thesis: R.map ? R.map.thesis : '', claims: claims, byId: byId, args: out, main: args[mainIdx].id + '.C', vocabulary: vocabulary, names: names, modal: modal };
  }

  // What the writer is given: the claims and their roles, and nothing that would tempt it to argue.
  function writerData(P, previous) {
    var d = {
      thesis: P.thesis,
      claims: P.claims.map(function (c) {
        var o = { id: c.id, role: c.role, text: c.text };
        if (c.from) o.follows_from = c.from;
        return o;
      })
    };
    if (previous) d.previous_attempt = previous;
    return d;
  }
  // What the second reader is given: the sentences, and a dictionary of symbols. It never sees the proof.
  function readerData(P, B) {
    var d = { vocabulary: P.vocabulary, names: P.names, sentences: B.sentences.map(function (s, i) { return { n: i + 1, text: s.text }; }) };
    if (P.modal) d.modal = P.modal;
    return d;
  }

  function tidy(t) {
    t = str(t).replace(/\s+/g, ' ');
    if (t && !/[.!?]["\u201D')\]]?$/.test(t)) t += '.';
    return t;
  }
  function cleanFormula(s) {
    return str(s).replace(/[.;]\s*$/, '').replace(/^`+|`+$/g, '').replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/[.;]\s*$/, '').trim();
  }
  function normalize(raw, P) {
    var out = { sentences: [] };
    arr(raw && raw.sentences).slice(0, 60).forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      var text = tidy(s.text);
      if (!text) return;
      var says = uniq(arr(s.says).map(str).filter(function (id) { return P.byId[id]; }));
      var o = { text: text, says: says };
      if (str(s.formula)) o.formula = cleanFormula(s.formula);
      out.sentences.push(o);
    });
    if (raw && raw.assembled) out.assembled = true;
    return out;
  }
  // stated | added | step | conclusion | loose (a sentence that states no line of the proof)
  function kindOf(s, P) {
    var roles = s.says.map(function (id) { return P.byId[id] ? P.byId[id].role : ''; });
    if (!roles.length) return 'loose';
    if (roles.indexOf('added') >= 0) return 'added';
    if (roles.indexOf('conclusion') >= 0) return 'conclusion';
    if (roles.indexOf('step') >= 0) return 'step';
    return 'stated';
  }

  var EMPHASIS = /\b(clearly|obviously|of course|plainly|simply|in fact|indeed|crucially|importantly|undeniabl[ey]|surely|needless to say|make no mistake|the truth is|at the end of the day)\b/i;
  var JARGON = /\b(premises?|entails?|entailment|predicates?|quantifiers?|formulas?|formalization|prover|syllogism|modus ponens)\b/i;
  var NOTATION = /[\u2200\u2203\u2192\u00AC\u2227\u2228\u22A2\u25A1\u25C7]|->|<->|\b(all|some) [a-z]\. ?\(|\b[A-Z][a-z]+[A-Z][A-Za-z]*\(/;
  var BARE_START = /^(It|They|He|She)\b|^(This|That|These|Those|Such)\s+(is|are|was|were|means?|shows?|does|do|did|would|will|can|could|should|may|might|has|have|had|follows?|makes?|matters?|suggests?|implies|imply|leads?|gives?|holds?|applies|apply)\b/;
  var LINK_START = /^(So|Therefore|Hence|Thus|It follows that)\b/;
  var FORMULAIC = /^(So,? |Therefore,? |The argument assumes that )?for (every|all|any|each)\b|\bit is not the case that\b|\bthere exists\b|\bif and only if\b|\bsuch that\b/i;

  /* What is wrong with a draft, in sentences the writer can act on.
   * "hard" problems make the brief wrong or uncheckable. "soft" problems make it harder to read. */
  function problems(B, P) {
    var hard = [], soft = [], cited = {};
    B.sentences.forEach(function (s, i) {
      var n = i + 1, kind = kindOf(s, P);
      s.says.forEach(function (id) { cited[id] = cited[id] === undefined ? i : cited[id]; });
      if (kind === 'loose') { hard.push('Sentence ' + n + ' states no claim from the list. Remove it, or name the claim it states under "says".'); return; }
      var roles = s.says.map(function (id) { return P.byId[id].role; });
      if (kind === 'added' && roles.some(function (r) { return r !== 'added'; })) hard.push('Sentence ' + n + ' mixes an added claim with a claim of another kind. Give the added claim a sentence of its own.');
      if (kind === 'added' && !/\bassum/i.test(s.text)) hard.push('Sentence ' + n + ' states an added claim without saying that the argument assumes it. Begin it with "The argument assumes that".');
      s.says.forEach(function (id) {
        var c = P.byId[id];
        if (c.from && c.from.some(function (f) { return s.says.indexOf(f) >= 0; })) hard.push('Sentence ' + n + ' states a conclusion together with a claim it follows from. Give the conclusion a sentence of its own.');
      });
      if ((kind === 'step' || kind === 'conclusion') && !LINK_START.test(s.text)) soft.push('Sentence ' + n + ' states a conclusion. Begin it with "So" or "Therefore".');
      if (s.says.length > 2) soft.push('Sentence ' + n + ' states ' + s.says.length + ' claims. Use one sentence for each claim.');
      if (words(s.text) > 40) soft.push('Sentence ' + n + ' is longer than 40 words. Split it or shorten it.');
      if (BARE_START.test(s.text) && !/^It follows that\b/.test(s.text)) soft.push('Sentence ' + n + ' begins with a pronoun that stands for something in another sentence. Repeat the noun.');
      var em = EMPHASIS.exec(s.text); if (em) soft.push('Sentence ' + n + ' uses the emphasis phrase "' + em[0] + '". Remove it.');
      var jg = JARGON.exec(s.text); if (jg) soft.push('Sentence ' + n + ' uses the logic term "' + jg[0] + '". Use ordinary words.');
      if (NOTATION.test(s.text)) soft.push('Sentence ' + n + ' contains logic notation. Use ordinary words.');
      if (FORMULAIC.test(s.text)) soft.push('Sentence ' + n + ' is worded like a formula. Say it the way a person would say it, and keep it exactly as strong.');
      // a clock time such as 8:30 is not punctuation
      if (/[;:()\u2014\u2013!?]/.test(s.text.replace(/\d:\d/g, ''))) soft.push('Sentence ' + n + ' uses punctuation other than commas and full stops. Rewrite it with commas and full stops only.');
    });
    P.claims.forEach(function (c) {
      if (cited[c.id] === undefined) hard.push('No sentence states claim ' + c.id + ': "' + c.text + '"');
    });
    B.sentences.forEach(function (s, i) {
      s.says.forEach(function (id) {
        var c = P.byId[id];
        if (c.from && c.from.some(function (f) { return cited[f] !== undefined && cited[f] > i; })) soft.push('Sentence ' + (i + 1) + ' states a conclusion before a claim it follows from. Keep the claims in the order given.');
      });
    });
    return { hard: uniq(hard), soft: uniq(soft) };
  }
  // A sentence that states no line of the proof is unverified text, so it is dropped.
  function strip(B, P) {
    var out = { sentences: B.sentences.filter(function (s) { return kindOf(s, P) !== 'loose'; }) };
    if (B.assembled) out.assembled = true;
    return out;
  }
  /* The fallback: the lines of the proof in order, each in the words the formal stage gave it.
   * It reads stiffly, but it is the checked argument exactly. */
  function assemble(P) {
    return {
      assembled: true,
      sentences: P.claims.map(function (c) {
        var text = c.role === 'added' ? 'The argument assumes the following: ' + c.text
          : c.role === 'stated' ? c.text : 'Therefore: ' + c.text;
        return { text: tidy(text), says: [c.id], formula: c.formula };
      })
    };
  }
  // Put the second reader's formulas on the sentences. Returns how many sentences got none.
  function applyReadback(B, raw) {
    var got = {};
    arr(raw && raw.formulas).forEach(function (f) {
      if (!f || typeof f !== 'object') return;
      var n = parseInt(f.n, 10), formula = cleanFormula(f.formula);
      if (n >= 1 && n <= B.sentences.length && formula) got[n - 1] = formula;
    });
    var missing = 0;
    B.sentences.forEach(function (s, i) { if (got[i]) s.formula = got[i]; else { delete s.formula; missing++; } });
    return missing;
  }

  /* Test the prose itself. For each step of the argument, the formulas read back from the sentences that state
   * its premises must entail the formula read back from the sentence that states its conclusion.
   * logic(fn, arg) calls the prover and returns a promise.
   * Each step comes back as valid | invalid | unknown | syntax | missing | merged | clash. */
  function check(P, B, logic) {
    var res = { steps: [], valid: false, same: null, read: true };
    if (!B.sentences.length || B.sentences.some(function (s) { return !s.formula; })) { res.read = false; return Promise.resolve(res); }
    var cite = {};
    B.sentences.forEach(function (s, i) { s.says.forEach(function (id) { (cite[id] = cite[id] || []).push(i); }); });
    var chain = Promise.resolve();
    P.args.forEach(function (a) {
      chain = chain.then(function () {
        var step = { arg: a.id, title: a.title, k: 'missing' };
        res.steps.push(step);
        var concAt = cite[a.conclusion];
        if (!concAt || a.premises.some(function (id) { return !cite[id]; })) return null;
        var c = concAt[concAt.length - 1], prem = [];
        a.premises.forEach(function (id) { cite[id].forEach(function (i) { if (prem.indexOf(i) < 0) prem.push(i); }); });
        if (prem.indexOf(c) >= 0) { step.k = 'merged'; return null; }
        return logic('checkArgument', {
          premises: prem.map(function (i) { return { id: 'S' + (i + 1), formula: B.sentences[i].formula }; }),
          conclusion: B.sentences[c].formula, system: a.system, timeMs: 3000
        }).then(function (r) {
          step.k = !r || !r.ok ? 'syntax' : r.premisesConsistent === false ? 'clash' : r.verdict === 'valid' ? 'valid' : r.verdict === 'invalid' ? 'invalid' : 'unknown';
        }, function () { step.k = 'unknown'; });
      });
    });
    return chain.then(function () {
      res.valid = res.steps.length > 0 && res.steps.every(function (s) { return s.k === 'valid'; });
      var at = cite[P.main];
      if (!res.valid || !at) return res;
      // does the last sentence say what the tested conclusion says? each must follow from the other
      var mine = B.sentences[at[at.length - 1]].formula, theirs = P.byId[P.main].formula;
      var sys = P.args.filter(function (a) { return a.main; })[0].system;
      var one = function (from, to) {
        return logic('checkArgument', { premises: [{ id: 'S', formula: from }], conclusion: to, system: sys, timeMs: 2000 })
          .then(function (r) { return !!(r && r.ok && r.verdict === 'valid'); }, function () { return false; });
      };
      return one(mine, theirs).then(function (a) {
        if (!a) { res.same = false; return res; }
        return one(theirs, mine).then(function (b) { res.same = b; return res; });
      });
    });
  }

  // Short briefs are one paragraph. Longer ones start a new paragraph where the argument moves to its next step.
  function paragraphs(P, B) {
    var all = B.sentences.map(function (_, i) { return i; });
    if (all.length <= 6) return all.length ? [all] : [];
    var out = [], last = null;
    B.sentences.forEach(function (s, i) {
      var c = P.byId[s.says[0]], arg = c ? c.arg : last;
      if (!out.length || (arg !== last && out[out.length - 1].length > 1)) out.push([]);
      out[out.length - 1].push(i);
      last = arg;
    });
    return out;
  }
  // The words of one sentence as they are shown and copied. An added claim always says that it is assumed.
  function sentenceText(s, P) {
    if (kindOf(s, P) === 'added' && !/\bassum/i.test(s.text)) return 'The argument assumes the following: ' + s.text;
    return s.text;
  }
  function text(P, B) {
    return paragraphs(P, B).map(function (para) {
      return para.map(function (i) { return sentenceText(B.sentences[i], P); }).join(' ');
    }).join('\n\n');
  }

  // The names of individuals that a list of formulas mentions. Build mode makes its own plan and needs them for the second reader.
  function names(formulas) { var out = []; arr(formulas).forEach(function (f) { namesIn(f, out); }); return out; }

  return { names: names, plan: plan, writerData: writerData, readerData: readerData, normalize: normalize, kindOf: kindOf, problems: problems, strip: strip,
    assemble: assemble, applyReadback: applyReadback, check: check, paragraphs: paragraphs, sentenceText: sentenceText, text: text };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = SEQ_BRIEF;
