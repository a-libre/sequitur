/* The overall verdict on a checked argument.
 *
 * The language model rates each added premise and each step that is not deductive. It does not choose the verdict.
 * This file works the verdict out from those ratings and from the prover's results, by one fixed rule:
 *
 *   1. A line of support is as weak as the weakest thing it needs: an added premise, the step itself,
 *      or an earlier conclusion that it uses. A premise that the proof does not need is ignored.
 *   2. If the author supports a claim in more than one way, one sound line of support is enough.
 *      If no line is sound, the claim is as weak as the line that was written out in logic.
 *   3. Only what the main conclusion rests on counts. A weak side argument does not lower the verdict.
 *
 * Everything here is pure, so the same code runs in the page and in the tests. */
var SEQ_VERDICT = (function () {
  'use strict';
  var BRIDGE = { uncontroversial: 0, plausible: 1, contestable: 2, doubtful: 3, contradicted: 3 };
  var STEP = { strong: 0, moderate: 1, weak: 2, unsupported: 3 };
  var SOUND = 1;                                            // the highest level that still counts as sound
  var NAMES = ['follows', 'follows_with_reasonable_assumptions', 'depends_on_contestable_assumptions', 'does_not_follow'];

  function arr(x) { return Array.isArray(x) ? x : []; }
  // a result is { level, by, added }: how weak, what makes it so, and whether anything unstated or not deductive was needed
  function worse(a, b) {
    return { level: Math.max(a.level, b.level), by: b.level > a.level ? b.by : a.by, added: a.added || b.added };
  }
  function better(a, b) { return !a || b.level < a.level ? b : a; }
  var CLEAN = { level: 0, by: null, added: false };

  /* R holds the map, the formal arguments and the appraisal. checks holds the prover's results by argument id.
   * statusOf(argument) gives the prover's verdict on one argument. Returns null when there is nothing to work from. */
  function work(R, checks, statusOf) {
    if (!R || !R.map || !R.formal || !R.appraisal) return null;
    var args = arr(R.formal.arguments), steps = arr(R.map.steps), ap = R.appraisal;
    if (!args.length) return null;
    var bridgeRating = {}, stepRating = {}, memo = {}, busy = {};
    arr(ap.bridges).forEach(function (b) { bridgeRating[b.argument + '.' + b.id] = b.rating; });
    arr(ap.steps).forEach(function (s) { stepRating[s.step] = s.rating; });
    function targetOf(a) { return a.target || (a.conclusion && a.conclusion.node) || ''; }

    function stepOnly(s) {
      if (s.kind === 'deductive') return CLEAN;
      var r = stepRating[s.id];
      return { level: STEP[r] === undefined ? 2 : STEP[r], by: { type: 'step', step: s.id, rating: r || null }, added: true };
    }
    function sources(ids, res) { ids.forEach(function (id) { res = worse(res, claim(id)); }); return res; }

    function argRoute(a) {
      var st = statusOf(a), c = checks[a.id] || {}, res = CLEAN;
      if (st.k === 'invalid' || st.k === 'inconsistent') return { level: 3, by: { type: st.k, arg: a.id }, added: true };
      var shown = st.k === 'repaired' ? c.repaired : c.stated, idle = arr(shown && shown.idle);
      if (st.k === 'repaired') {
        res = { level: 0, by: null, added: true };
        a.bridges.forEach(function (b, i) {
          var id = 'H' + (i + 1), r = bridgeRating[a.id + '.' + id];
          if (idle.indexOf(id) >= 0) return;
          res = worse(res, { level: BRIDGE[r] === undefined ? 2 : BRIDGE[r], by: { type: 'bridge', arg: a.id, id: id, rating: r || null }, added: true });
        });
      }
      var used = a.premises.filter(function (p, i) { return p.node && idle.indexOf('P' + (i + 1)) < 0; }).map(function (p) { return p.node; });
      // the steps in the map that this argument writes out: the best of them is the one it leans on
      var best = null;
      covered(a).forEach(function (s) { best = better(best, stepOnly(s)); });
      if (best) res = worse(res, best);
      return sources(used, res);
    }
    function covered(a) {
      var t = targetOf(a), have = a.premises.map(function (p) { return p.node; });
      return steps.filter(function (s) { return s.to === t && arr(s.from).every(function (f) { return have.indexOf(f) >= 0; }); });
    }

    function claim(id) {
      if (memo[id]) return memo[id];
      if (busy[id]) return CLEAN;                            // a circular map: the prover's results decide
      busy[id] = true;
      var mine = args.filter(function (a) { return targetOf(a) === id; }), formal = null, loose = null, done = {};
      mine.forEach(function (a) { formal = better(formal, argRoute(a)); covered(a).forEach(function (s) { done[s.id] = true; }); });
      steps.forEach(function (s) { if (s.to === id && !done[s.id]) loose = better(loose, sources(arr(s.from), stepOnly(s))); });
      var res = !formal ? loose || CLEAN : loose && loose.level <= SOUND && loose.level < formal.level ? loose : formal;
      busy[id] = false;
      return (memo[id] = res);
    }

    var main = R.map.main_conclusion, last = args[args.length - 1];
    var reached = args.some(function (a) { return targetOf(a) === main; }) || steps.some(function (s) { return s.to === main; });
    var out = reached ? claim(main) : argRoute(last);
    var level = out.level === 0 && out.added ? 1 : out.level;
    return { verdict: NAMES[level], level: level, by: out.by };
  }
  return { work: work, NAMES: NAMES };
})();
if (typeof module !== 'undefined') module.exports = SEQ_VERDICT;
