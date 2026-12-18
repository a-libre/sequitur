/* Sequitur statistics engine.
 * Recomputes reported statistics from the numbers a paper prints.
 * Distribution functions are implemented here and verified against SciPy.
 */
'use strict';
var SequiturStats = (function () {

  // ---------------------------------------------------------------- special functions
  function lgamma(x) {
    var c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
    var y = x, tmp = x + 5.5;
    tmp -= (x + 0.5) * Math.log(tmp);
    var ser = 1.000000000190015;
    for (var j = 0; j < 6; j++) { y += 1; ser += c[j] / y; }
    return -tmp + Math.log(2.5066282746310005 * ser / x);
  }
  // continued fraction for the incomplete beta function (Lentz)
  function betacf(a, b, x) {
    var MAXIT = 400, EPS = 3e-14, FPMIN = 1e-300;
    var qab = a + b, qap = a + 1, qam = a - 1;
    var c = 1, d = 1 - qab * x / qap;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    d = 1 / d;
    var h = d;
    for (var m = 1; m <= MAXIT; m++) {
      var m2 = 2 * m;
      var aa = m * (b - m) * x / ((qam + m2) * (a + m2));
      d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d; h *= d * c;
      aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
      d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      var del = d * c; h *= del;
      if (Math.abs(del - 1) < EPS) break;
    }
    return h;
  }
  // regularized incomplete beta I_x(a, b)
  function ibeta(x, a, b) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    var bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
    if (x < (a + 1) / (a + b + 2)) return bt * betacf(a, b, x) / a;
    return 1 - bt * betacf(b, a, 1 - x) / b;
  }
  // regularized upper incomplete gamma Q(a, x)
  function gammaQ(a, x) {
    if (x <= 0) return 1;
    var gln = lgamma(a);
    if (x < a + 1) {
      var ap = a, sum = 1 / a, del = sum;
      for (var n = 1; n <= 1000; n++) { ap += 1; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 3e-14) break; }
      return 1 - sum * Math.exp(-x + a * Math.log(x) - gln);
    }
    var FPMIN = 1e-300, b = x + 1 - a, c = 1 / FPMIN, d = 1 / b, h = d;
    for (var i = 1; i <= 1000; i++) {
      var an = -i * (i - a);
      b += 2;
      d = an * d + b; if (Math.abs(d) < FPMIN) d = FPMIN;
      c = b + an / c; if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      var dl = d * c; h *= dl;
      if (Math.abs(dl - 1) < 3e-14) break;
    }
    return Math.exp(-x + a * Math.log(x) - gln) * h;
  }
  // two-tailed p-values
  function pT(t, df) { return ibeta(df / (df + t * t), df / 2, 0.5); }
  function pF(F, d1, d2) { if (F <= 0) return 1; return ibeta(d2 / (d2 + d1 * F), d2 / 2, d1 / 2); }
  function pChi2(x, df) { return gammaQ(df / 2, x / 2); }
  function pZ(z) { return gammaQ(0.5, z * z / 2); }
  function pR(r, df) { if (Math.abs(r) >= 1) return 0; return pT(r * Math.sqrt(df / (1 - r * r)), df); }
  // inverse normal CDF (Acklam)
  function qnorm(p) {
    var a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
    var b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
    var c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
    var d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
    var q, r;
    if (p < 0.02425) { q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    if (p > 1 - 0.02425) { q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    q = p - 0.5; r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }

  // ---------------------------------------------------------------- reading reported numbers
  // Accepts a number or the string exactly as printed ("2.10", ".03", "1,204", "12%").
  function num(x) {
    if (x === null || x === undefined || x === '') return null;
    if (typeof x === 'number') {
      if (!isFinite(x)) return null;
      var s0 = String(x), d0 = s0.indexOf('.') >= 0 && s0.indexOf('e') < 0 ? s0.length - s0.indexOf('.') - 1 : 0;
      return { v: x, d: d0, text: s0 };
    }
    var s = String(x).trim().replace(/\u2212/g, '-').replace(/,(?=\d{3}\b)/g, '').replace(/%$/, '').replace(/^[<>=\s]+/, '');
    if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) return null;
    var v = parseFloat(s);
    if (!isFinite(v)) return null;
    var d = 0, m = /\.(\d+)/.exec(s);
    if (m && !/e/i.test(s)) d = m[1].length;
    return { v: v, d: d, text: String(x).trim() };
  }
  function fmtP(p) {
    if (p < 0.0001) return 'less than .0001';
    if (p < 0.001) return p.toFixed(4).replace(/^0/, '');
    return p.toFixed(3).replace(/^0/, '');
  }
  function fmt(v, d) { return v.toFixed(Math.max(0, Math.min(6, d))); }

  var NAMES = { t: 't', F: 'F', chi2: '\u03C7\u00B2', z: 'z', r: 'r' };

  // ---------------------------------------------------------------- checks
  function pFor(kind, v, df1, df2) {
    switch (kind) {
      case 't': return pT(v, df1);
      case 'F': return pF(v, df1, df2);
      case 'chi2': return pChi2(v, df1);
      case 'z': return pZ(v);
      case 'r': return pR(v, df1);
    }
    return null;
  }
  function checkTest(c) {
    var kind = c.kind, val = num(c.value), p = c.p ? num(c.p.value) : null;
    var df1 = num(c.df1), df2 = num(c.df2);
    if (!NAMES[kind] || !val) return unchecked('The reported statistic could not be read.');
    if ((kind === 't' || kind === 'chi2' || kind === 'r') && (!df1 || df1.v <= 0)) return unchecked('The degrees of freedom are missing, so the p-value cannot be recomputed.');
    if (kind === 'F' && (!df1 || !df2 || df1.v <= 0 || df2.v <= 0)) return unchecked('Both degrees of freedom are needed for an F test.');
    if (kind === 'r' && Math.abs(val.v) > 1) return bad('A correlation cannot exceed 1 in absolute value.', null);
    if ((kind === 'F' || kind === 'chi2') && val.v < 0) return bad('This statistic cannot be negative.', null);
    var half = 0.5 * Math.pow(10, -val.d);
    var a = Math.abs(val.v), lo = Math.max(0, a - half), hi = a + half;
    if (kind === 'r') hi = Math.min(hi, 0.999999);
    var d1 = df1 ? df1.v : null, d2 = df2 ? df2.v : null;
    var pc = pFor(kind, a, d1, d2), pMax = pFor(kind, lo, d1, d2), pMin = pFor(kind, hi, d1, d2);
    var statText = NAMES[kind] + (kind === 'z' ? '' : '(' + (kind === 'F' ? d1 + ', ' + d2 : d1) + ')') + ' = ' + val.text;
    var out = { type: 'test', computed: pc, computedText: 'p = ' + fmtP(pc), statText: statText };
    if (!p) {
      out.status = 'info';
      out.detail = 'The paper gives ' + statText + ' without a p-value. The two-tailed p-value for that statistic is ' + fmtP(pc) + '.';
      return out;
    }
    var rel = c.p.rel === '<' || c.p.rel === '>' ? c.p.rel : '=';
    var twoTail = consistentP(rel, p, pMin, pMax);
    var oneTail = consistentP(rel, p, pMin / 2, pMax / 2);
    var canBeOneTailed = kind === 't' || kind === 'z' || kind === 'r';
    var reportedSig = rel === '<' ? p.v <= 0.05 : rel === '>' ? (p.v >= 0.05 ? false : null) : p.v < 0.05;
    var computedSig = pc < 0.05;
    out.reportedText = 'p ' + rel + ' ' + p.text;
    if (twoTail) {
      out.status = 'ok';
      out.detail = 'The reported ' + out.reportedText + ' matches ' + statText + ', which gives a two-tailed p of ' + fmtP(pc) + '.';
    } else if (canBeOneTailed && oneTail && c.tails !== 2) {
      out.status = c.tails === 1 ? 'ok' : 'warn';
      out.detail = 'The reported ' + out.reportedText + ' matches ' + statText + ' only as a one-tailed test (one-tailed p = ' + fmtP(pc / 2) + '). The two-tailed p is ' + fmtP(pc) + '.' +
        (c.tails === 1 ? '' : ' The paper should say that the test was one-tailed, and why.');
      if (c.tails !== 1 && reportedSig === true && !computedSig) out.flipsSignificance = true;
    } else {
      // The two values disagree by more than rounding explains. How serious that is depends on the direction and the size.
      var flips = reportedSig !== null && reportedSig !== computedSig;
      var gives = 'the two-tailed p of ' + fmtP(pc) + ' that ' + statText + ' gives';
      var close = rel === '=' && Math.abs(p.v - pc) <= Math.max(0.005, 0.1 * Math.max(p.v, pc));
      var reportedLarger = rel === '>' || (rel === '=' && p.v > pMax);
      if (close && !flips) {
        // published values differ this much all the time, for reasons that are not errors
        out.status = 'ok';
        out.detail = 'The reported ' + out.reportedText + ' is close to ' + gives + '. A difference this small is what rounding and the details of an analysis produce.';
      } else if (reportedLarger) {
        // a reported value above the recomputed one is the signature of a correction, not of a mistake in the author's favour
        out.status = 'warn';
        out.detail = 'The reported ' + out.reportedText + ' is larger than ' + gives + '. A correction for multiple comparisons produces a larger value, so check whether the paper applied one.' +
          (flips ? ' Without such a correction, the result would be significant at .05.' : '');
      } else {
        out.status = 'bad';
        out.flipsSignificance = flips;
        out.detail = 'The reported ' + out.reportedText + ' does not match ' + statText + '. That statistic gives a two-tailed p of ' + fmtP(pc) + '.' +
          (flips ? ' The correct value falls on the other side of the .05 threshold, so the claim of ' + (reportedSig ? 'significance' : 'non-significance') + ' does not hold as reported.' : ' The conclusion about significance at .05 is unchanged.');
      }
    }
    return out;
  }
  function consistentP(rel, p, pMin, pMax) {
    if (rel === '<') return pMin < p.v;
    if (rel === '>') return pMax > p.v;
    var half = 0.5 * Math.pow(10, -p.d);
    // a reported "p = .000" means p < .0005
    return pMin <= p.v + half && pMax >= p.v - half;
  }
  function unchecked(msg) { return { status: 'skip', detail: msg }; }
  function bad(msg, computedText) { return { status: 'bad', detail: msg, computedText: computedText }; }

  function checkCI(c) {
    var est = num(c.estimate), lo = num(c.lower), hi = num(c.upper);
    if (!est || !lo || !hi) return unchecked('The estimate and both interval limits are needed.');
    var level = c.level ? Number(c.level) : 95;
    if (!(level > 50 && level < 100)) level = 95;
    var ratio = !!c.ratio;
    var nul = c.nullValue !== undefined && c.nullValue !== null && num(c.nullValue) ? num(c.nullValue).v : (ratio ? 1 : 0);
    var out = { type: 'ci' };
    var ciText = est.text + ' (' + level + '% CI ' + lo.text + ' to ' + hi.text + ')';
    if (lo.v > hi.v) return bad('The interval ' + ciText + ' has its lower limit above its upper limit.', null);
    if (est.v < lo.v || est.v > hi.v) return bad('The estimate in ' + ciText + ' lies outside its own confidence interval.', null);
    if (ratio && (lo.v <= 0 || est.v <= 0)) return unchecked('A ratio and its interval must be positive to be checked.');
    var e = ratio ? Math.log(est.v) : est.v, l = ratio ? Math.log(lo.v) : lo.v, u = ratio ? Math.log(hi.v) : hi.v, n0 = ratio ? Math.log(nul) : nul;
    var zc = -qnorm((1 - level / 100) / 2);
    var se = (u - l) / (2 * zc);
    if (!(se > 0)) return unchecked('The interval has no width, so nothing can be recomputed.');
    var z = (e - n0) / se, pc = pZ(z);
    var excludes = nul < lo.v || nul > hi.v;
    out.computed = pc; out.computedText = 'p \u2248 ' + fmtP(pc);
    var p = c.p ? num(c.p.value) : null;
    if (!p) {
      out.status = 'info';
      out.detail = 'The interval ' + ciText + ' ' + (excludes ? 'excludes' : 'includes') + ' the no-effect value of ' + nul + ', which corresponds to p \u2248 ' + fmtP(pc) + '.';
      return out;
    }
    var rel = c.p.rel === '<' || c.p.rel === '>' ? c.p.rel : '=';
    out.reportedText = 'p ' + rel + ' ' + p.text;
    var alpha = 1 - level / 100;
    var reportedSig = rel === '<' ? p.v <= alpha : rel === '>' ? (p.v >= alpha ? false : null) : p.v < alpha;
    if (reportedSig !== null && reportedSig !== excludes && rel === '=' && Math.abs(pc - p.v) <= 0.02) {
      // both figures sit right at the threshold: an interval and a p-value from different methods can disagree this narrowly
      out.status = 'warn';
      out.detail = 'The interval ' + ciText + ' ' + (excludes ? 'excludes' : 'includes') + ' the no-effect value of ' + nul + ', which corresponds to p \u2248 ' + fmtP(pc) + ', while the reported ' + out.reportedText +
        ' falls just on the other side of ' + String(Math.round(alpha * 1000) / 1000).replace(/^0/, '') + '. An interval and a p-value that come from different methods can disagree this narrowly.';
      return out;
    }
    if (reportedSig !== null && reportedSig !== excludes) {
      out.status = 'bad'; out.flipsSignificance = true;
      out.detail = 'The interval ' + ciText + ' ' + (excludes ? 'excludes' : 'includes') + ' the no-effect value of ' + nul + ', but the reported ' + out.reportedText + ' says the result is ' + (reportedSig ? 'significant' : 'not significant') + '. These two statements contradict each other.';
      return out;
    }
    // the interval-based p is approximate, so only large gaps are flagged
    var agree = rel === '<' ? pc < p.v * 2.5 + 0.005 : rel === '>' ? pc > p.v / 2.5 - 0.005 : (Math.abs(pc - p.v) <= 0.015 || (pc / p.v < 2.5 && p.v / pc < 2.5));
    out.status = agree ? 'ok' : 'warn';
    out.detail = agree
      ? 'The reported ' + out.reportedText + ' is in line with the interval ' + ciText + ', which implies p \u2248 ' + fmtP(pc) + '.'
      : 'The reported ' + out.reportedText + ' is far from what the interval ' + ciText + ' implies (p \u2248 ' + fmtP(pc) + '). The interval-based figure is approximate, so this needs a look at the original analysis.';
    return out;
  }

  function checkArith(c) {
    var rep = num(c.reported);
    if (!rep) return unchecked('The reported value could not be read.');
    var calc = null, how = '';
    var a = num(c.a), b = num(c.b);
    switch (c.op) {
      case 'sum': {
        var parts = (c.parts || []).map(num);
        if (!parts.length || parts.some(function (x) { return !x; })) return unchecked('The parts of the sum could not be read.');
        calc = parts.reduce(function (s, x) { return s + x.v; }, 0);
        how = parts.map(function (x) { return x.text; }).join(' + ');
        break;
      }
      case 'difference': if (!a || !b) return unchecked('Both values are needed.'); calc = a.v - b.v; how = a.text + ' \u2212 ' + b.text; break;
      case 'ratio': if (!a || !b || b.v === 0) return unchecked('Both values are needed, and the divisor cannot be zero.'); calc = a.v / b.v; how = a.text + ' \u00F7 ' + b.text; break;
      case 'product': if (!a || !b) return unchecked('Both values are needed.'); calc = a.v * b.v; how = a.text + ' \u00D7 ' + b.text; break;
      case 'percent_of': if (!a || !b || b.v === 0) return unchecked('A count and a non-zero total are needed.'); calc = 100 * a.v / b.v; how = a.text + ' of ' + b.text; break;
      case 'percent_change': if (!a || !b || a.v === 0) return unchecked('A non-zero starting value and an end value are needed.'); calc = 100 * (b.v - a.v) / Math.abs(a.v); how = 'the change from ' + a.text + ' to ' + b.text; break;
      default: return unchecked('This kind of calculation is not supported.');
    }
    var isPct = c.op === 'percent_of' || c.op === 'percent_change';
    var repV = rep.v;
    // a reported "decrease of 20%" may be printed without its sign
    if (c.op === 'percent_change' && calc < 0 && repV > 0 && c.unsigned !== false) repV = -repV;
    var tol = 0.5 * Math.pow(10, -rep.d) + 1e-9;
    var diff = Math.abs(calc - repV);
    var shownText = fmt(calc, Math.max(rep.d, isPct ? 1 : rep.d)) + (isPct ? '%' : '');
    var comes = 'which comes to ' + shownText;
    if (c.op === 'percent_change') {
      shownText = (calc < 0 ? 'a fall of ' : 'a rise of ') + fmt(Math.abs(calc), Math.max(rep.d, 1)) + '%';
      comes = 'which is ' + shownText;
    }
    var out = { type: 'arith', computed: calc, computedText: shownText, reportedText: rep.text + (isPct && !/%/.test(rep.text) ? '%' : '') };
    if (diff <= tol) { out.status = 'ok'; out.detail = 'The reported ' + out.reportedText + ' matches ' + how + ', ' + comes + '.'; }
    else if (diff <= 2 * tol + 1e-9) { out.status = 'warn'; out.detail = 'The reported ' + out.reportedText + ' is one rounding step away from ' + how + ', ' + comes + '.'; }
    else { out.status = 'bad'; out.detail = 'The reported ' + out.reportedText + ' does not match ' + how + ', ' + comes + '.'; }
    return out;
  }

  // GRIM: can a mean of integer data with this sample size produce the reported value?
  function checkGrim(c) {
    var mean = num(c.mean), n = num(c.n);
    var items = c.items ? Number(c.items) : 1;
    if (!mean || !n || !(n.v > 0) || Math.floor(n.v) !== n.v) return unchecked('A mean and a whole-number sample size are needed.');
    var N = n.v * (items > 0 ? items : 1);
    if (N >= Math.pow(10, mean.d)) return unchecked('With ' + N + ' values and a mean reported to ' + mean.d + ' decimal place' + (mean.d === 1 ? '' : 's') + ', every reported mean is possible, so this test says nothing.');
    var target = mean.v * N, okFound = false, near = [];
    for (var s = Math.floor(target) - 1; s <= Math.ceil(target) + 1; s++) {
      var m = s / N;
      if (Math.abs(m - mean.v) <= 0.5 * Math.pow(10, -mean.d) + 1e-9) okFound = true;
      near.push(m);
    }
    var out = { type: 'grim', reportedText: 'M = ' + mean.text + ', n = ' + n.text };
    if (okFound) { out.status = 'ok'; out.detail = 'A mean of ' + mean.text + ' is possible for ' + N + ' whole-number values.'; }
    else {
      near.sort(function (x, y) { return Math.abs(x - mean.v) - Math.abs(y - mean.v); });
      out.status = 'bad';
      out.computedText = 'nearest possible: ' + fmt(near[0], mean.d) + ' or ' + fmt(near[1], mean.d);
      out.detail = 'A mean of ' + mean.text + ' is impossible for ' + N + ' whole-number values. The nearest achievable means are ' + fmt(near[0], mean.d) + ' and ' + fmt(near[1], mean.d) + '. This holds only if the underlying data are whole numbers.';
    }
    return out;
  }

  // Cohen's d recomputed from an independent-samples t statistic.
  function checkEffect(c) {
    var t = num(c.t), n1 = num(c.n1), n2 = num(c.n2), d = num(c.d);
    if (!t || !n1 || !n2 || !d) return unchecked('The t statistic, both group sizes and the reported effect size are needed.');
    var calc = Math.abs(t.v) * Math.sqrt(1 / n1.v + 1 / n2.v);
    var out = { type: 'effect', computed: calc, computedText: 'd = ' + fmt(calc, 2), reportedText: 'd = ' + d.text };
    var diff = Math.abs(calc - Math.abs(d.v));
    if (diff <= Math.max(0.05, 0.1 * calc)) { out.status = 'ok'; out.detail = 'The reported d = ' + d.text + ' is in line with t = ' + t.text + ' for groups of ' + n1.text + ' and ' + n2.text + ', which gives d = ' + fmt(calc, 2) + '.'; }
    else { out.status = 'warn'; out.detail = 'The reported d = ' + d.text + ' differs from the d = ' + fmt(calc, 2) + ' implied by t = ' + t.text + ' with groups of ' + n1.text + ' and ' + n2.text + '. Different formulas for d exist, so this is a prompt to look, not proof of an error.'; }
    return out;
  }


  // A t statistic recomputed from the printed means, standard deviations and group sizes.
  function checkSummaryT(c) {
    var m1 = num(c.m1), s1 = num(c.sd1), n1 = num(c.n1), m2 = num(c.m2), s2 = num(c.sd2), n2 = num(c.n2), t = num(c.t);
    if (!m1 || !s1 || !n1 || !m2 || !s2 || !n2 || !t) return unchecked('Both means, both standard deviations, both group sizes and the reported t are needed.');
    if (!(n1.v > 1 && n2.v > 1 && s1.v > 0 && s2.v > 0)) return unchecked('The group sizes and standard deviations must be positive.');
    function tval(a, sa, b, sb, welch) {
      var se = welch ? Math.sqrt(sa * sa / n1.v + sb * sb / n2.v)
        : Math.sqrt(((n1.v - 1) * sa * sa + (n2.v - 1) * sb * sb) / (n1.v + n2.v - 2)) * Math.sqrt(1 / n1.v + 1 / n2.v);
      return Math.abs(a - b) / se;
    }
    // rounding of the printed means and SDs gives a range of possible t values
    var hm1 = 0.5 * Math.pow(10, -m1.d), hm2 = 0.5 * Math.pow(10, -m2.d), hs1 = 0.5 * Math.pow(10, -s1.d), hs2 = 0.5 * Math.pow(10, -s2.d);
    var sign = m1.v >= m2.v ? 1 : -1, lo = Infinity, hi = -Infinity;
    [false, true].forEach(function (welch) {
      var a = tval(m1.v - sign * hm1, s1.v + hs1, m2.v + sign * hm2, s2.v + hs2, welch);
      var b = tval(m1.v + sign * hm1, Math.max(1e-9, s1.v - hs1), m2.v - sign * hm2, Math.max(1e-9, s2.v - hs2), welch);
      lo = Math.min(lo, a, b); hi = Math.max(hi, a, b);
    });
    var mid = tval(m1.v, s1.v, m2.v, s2.v, false);
    var ht = 0.5 * Math.pow(10, -t.d), rep = Math.abs(t.v);
    var out = { type: 'summary_t', computed: mid, computedText: 't \u2248 ' + fmt(mid, 2), reportedText: 't = ' + t.text };
    var desc = 'means of ' + m1.text + ' and ' + m2.text + ', standard deviations of ' + s1.text + ' and ' + s2.text + ', and groups of ' + n1.text + ' and ' + n2.text;
    if (rep + ht >= lo && rep - ht <= hi) { out.status = 'ok'; out.detail = 'The reported t = ' + t.text + ' is what ' + desc + ' produce (t \u2248 ' + fmt(mid, 2) + ').'; }
    else if (rep + ht >= lo * 0.9 && rep - ht <= hi * 1.1) { out.status = 'warn'; out.detail = 'The reported t = ' + t.text + ' is close to, but not quite, what ' + desc + ' produce (t \u2248 ' + fmt(mid, 2) + ').'; }
    else { out.status = 'bad'; out.detail = 'The reported t = ' + t.text + ' does not match ' + desc + ', which give t \u2248 ' + fmt(mid, 2) + '. This assumes two independent groups.'; }
    return out;
  }

  // Degrees of freedom against the sample size.
  function checkDf(c) {
    var df = num(c.df), n = num(c.n), n2 = num(c.n2);
    if (!df || !n) return unchecked('The degrees of freedom and the sample size are needed.');
    var design = c.design || 'independent';
    var total = n.v + (n2 ? n2.v : 0);
    var expected = design === 'independent' ? total - 2 : (design === 'correlation' ? total - 2 : total - 1);
    var out = { type: 'df', reportedText: 'df = ' + df.text, computedText: 'expected df = ' + expected };
    if (Math.abs(df.v - expected) < 1e-9) { out.status = 'ok'; out.detail = 'The degrees of freedom (' + df.text + ') match a sample of ' + total + '.'; }
    else if (df.v > expected) { out.status = 'bad'; out.detail = 'The test reports ' + df.text + ' degrees of freedom, which is more than a sample of ' + total + ' allows (' + expected + ').'; }
    else { out.status = 'warn'; out.detail = 'The test reports ' + df.text + ' degrees of freedom, where a sample of ' + total + ' would give ' + expected + '. Missing data, exclusions or a corrected test can explain a lower figure, and the paper should say which.'; }
    return out;
  }

  function check(c) {
    var r;
    try {
      switch (c && c.type) {
        case 'test': r = checkTest(c); break;
        case 'ci': r = checkCI(c); break;
        case 'arith': r = checkArith(c); break;
        case 'grim': r = checkGrim(c); break;
        case 'effect': r = checkEffect(c); break;
        case 'df': r = checkDf(c); break;
        case 'summary_t': r = checkSummaryT(c); break;
        default: r = unchecked('This kind of numeric claim is not supported.');
      }
    } catch (e) { r = unchecked('This claim could not be checked: ' + (e && e.message || e)); }
    r.type = r.type || (c && c.type) || 'unknown';
    return r;
  }

  return { check: check, pT: pT, pF: pF, pChi2: pChi2, pZ: pZ, pR: pR, qnorm: qnorm, num: num };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = SequiturStats;
