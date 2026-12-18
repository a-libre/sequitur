'use strict';
const S = require('../src/stats.js');
const ref = require('./ref.json');
let worst = 0, worstRow = null, n = 0, fail = 0;
for (const [k, a, b, c, want] of ref) {
  let got;
  if (k === 't') got = S.pT(a, b); else if (k === 'F') got = S.pF(a, b, c); else if (k === 'chi2') got = S.pChi2(a, b);
  else if (k === 'z') got = S.pZ(a); else if (k === 'r') got = S.pR(a, b); else got = S.qnorm(a);
  const err = k === 'q' ? Math.abs(got - want) : Math.abs(got - want) / Math.max(want, 1e-12);
  // relative error for p-values down to 1e-12; absolute for quantiles
  if (want > 1e-14 || k === 'q') { n++; if (err > worst) { worst = err; worstRow = [k, a, b, c, want, got]; } if (err > 1e-6) fail++; }
}
console.log('distribution checks:', n, 'worst error', worst.toExponential(2), JSON.stringify(worstRow), 'failures', fail);

let pass = 0, bad = [];
function expect(name, rec, status, extra) {
  const r = S.check(rec);
  const ok = r.status === status && (!extra || extra(r));
  if (ok) pass++; else bad.push(name + ' -> ' + JSON.stringify(r));
}
// statcheck-style
expect('t ok', { type: 'test', kind: 't', df1: '38', value: '2.10', p: { rel: '=', value: '.042' } }, 'ok');
expect('t wrong, flips', { type: 'test', kind: 't', df1: '38', value: '1.72', p: { rel: '=', value: '.03' }, tails: 2 }, 'bad', r => r.flipsSignificance === true);
expect('t one-tailed hidden', { type: 'test', kind: 't', df1: '38', value: '1.72', p: { rel: '=', value: '.047' } }, 'warn', r => r.flipsSignificance === true);
expect('t less-than ok', { type: 'test', kind: 't', df1: '120', value: '3.50', p: { rel: '<', value: '.001' } }, 'ok');
expect('t less-than wrong', { type: 'test', kind: 't', df1: '20', value: '2.00', p: { rel: '<', value: '.01' } }, 'bad', r => r.flipsSignificance === true);
expect('t wrong, same side', { type: 'test', kind: 't', df1: '20', value: '3.00', p: { rel: '<', value: '.001' } }, 'bad', r => r.flipsSignificance === false);
expect('F ok', { type: 'test', kind: 'F', df1: '2', df2: '57', value: '4.21', p: { rel: '=', value: '.020' } }, 'ok');
expect('F wrong', { type: 'test', kind: 'F', df1: '1', df2: '30', value: '3.10', p: { rel: '=', value: '.01' } }, 'bad', r => r.flipsSignificance === true);
expect('chi2 ok', { type: 'test', kind: 'chi2', df1: '1', value: '3.84', p: { rel: '=', value: '.05' } }, 'ok');
expect('r ok', { type: 'test', kind: 'r', df1: '98', value: '.25', p: { rel: '=', value: '.012' } }, 'ok');
expect('r impossible', { type: 'test', kind: 'r', df1: '98', value: '1.3', p: { rel: '=', value: '.012' } }, 'bad');
expect('z ok', { type: 'test', kind: 'z', value: '1.96', p: { rel: '=', value: '.05' } }, 'ok');
expect('no p', { type: 'test', kind: 't', df1: '10', value: '2.5' }, 'info');
expect('no df', { type: 'test', kind: 't', value: '2.5', p: { rel: '<', value: '.05' } }, 'skip');
expect('ns ok', { type: 'test', kind: 't', df1: '40', value: '0.80', p: { rel: '>', value: '.05' } }, 'ok');
// confidence intervals
expect('ci contradicts p', { type: 'ci', estimate: '1.20', lower: '0.95', upper: '1.52', ratio: true, p: { rel: '=', value: '.01' } }, 'bad');
expect('ci ok', { type: 'ci', estimate: '1.50', lower: '1.10', upper: '2.05', ratio: true, p: { rel: '=', value: '.01' } }, 'ok');
expect('ci estimate outside', { type: 'ci', estimate: '3.0', lower: '0.5', upper: '2.0' }, 'bad');
expect('ci diff ok', { type: 'ci', estimate: '2.4', lower: '0.3', upper: '4.5', p: { rel: '=', value: '.025' } }, 'ok');
expect('ci info', { type: 'ci', estimate: '2.4', lower: '-0.3', upper: '5.1' }, 'info');
// arithmetic
expect('pct ok', { type: 'arith', op: 'percent_of', a: '45', b: '120', reported: '37.5' }, 'ok');
expect('pct wrong', { type: 'arith', op: 'percent_of', a: '45', b: '120', reported: '42' }, 'bad');
expect('pct rounding', { type: 'arith', op: 'percent_of', a: '1', b: '3', reported: '33' }, 'ok');
expect('sum ok', { type: 'arith', op: 'sum', parts: ['60', '58'], reported: '118' }, 'ok');
expect('sum wrong', { type: 'arith', op: 'sum', parts: ['60', '58'], reported: '120' }, 'bad');
expect('change ok', { type: 'arith', op: 'percent_change', a: '40', b: '50', reported: '25' }, 'ok');
expect('change unsigned', { type: 'arith', op: 'percent_change', a: '50', b: '40', reported: '20' }, 'ok');
expect('change wrong', { type: 'arith', op: 'percent_change', a: '40', b: '50', reported: '20' }, 'bad');
expect('ratio ok', { type: 'arith', op: 'ratio', a: '30', b: '12', reported: '2.5' }, 'ok');
// GRIM
expect('grim ok', { type: 'grim', mean: '3.50', n: '20' }, 'ok');
expect('grim bad', { type: 'grim', mean: '3.48', n: '20' }, 'bad');
expect('grim uninformative', { type: 'grim', mean: '3.48', n: '250' }, 'skip');
// effect size and df
expect('d ok', { type: 'effect', t: '2.50', n1: '30', n2: '30', d: '0.65' }, 'ok');
expect('d off', { type: 'effect', t: '2.50', n1: '30', n2: '30', d: '1.20' }, 'warn');
expect('df ok', { type: 'df', df: '58', n: '30', n2: '30', design: 'independent' }, 'ok');
expect('df too many', { type: 'df', df: '75', n: '30', n2: '30', design: 'independent' }, 'bad');
expect('df fewer', { type: 'df', df: '51', n: '30', n2: '30', design: 'independent' }, 'warn');
expect('garbage', { type: 'nope' }, 'skip');
// Grading of mismatches, taken from a published paper whose p-values were adjusted for multiple comparisons.
// A value above the recomputed one is a reason to check for a correction. It is not reported as an error.
const T = (df, v, rel, p) => ({ type: 'test', kind: 't', df1: String(df), value: String(v), p: { rel, value: String(p) } });
expect('reported larger, adjusted', T(69, '2.51', '=', '.039'), 'warn');
expect('reported larger, much', T(73, '1.26', '=', '.277'), 'warn');
expect('reported larger, would be significant', T(63, '2.46', '=', '.06'), 'warn');
expect('p > .05 but statistic is significant', T(40, '2.5', '>', '.05'), 'warn');
expect('close, rounding', T(74, '1.80', '=', '.073'), 'ok');
expect('close, rounding 2', T(76, '2.33', '=', '.021'), 'ok');
expect('close, rounding 3', T(69, '2.00', '=', '.048'), 'ok');
expect('smaller and flips', T(78, '1.77', '=', '.03'), 'bad');
expect('smaller, large, no flip', T(30, '2.10', '=', '.001'), 'bad');
expect('p < .01 not met', T(40, '2.2', '<', '.01'), 'bad');
expect('ci and p narrowly apart', { type: 'ci', estimate: '3.08', lower: '1.03', upper: '9.15', level: 95, ratio: true, p: { rel: '=', value: '.054' } }, 'warn');
expect('ci and p far apart', { type: 'ci', estimate: '1.50', lower: '1.20', upper: '1.88', level: 95, ratio: true, p: { rel: '=', value: '.40' } }, 'bad');
{
  const flip = (c) => !!S.check(c).flipsSignificance;
  const want = [[T(78, '1.77', '=', '.03'), true], [T(63, '2.46', '=', '.06'), false], [T(69, '2.51', '=', '.039'), false], [T(30, '2.10', '=', '.001'), false]];
  want.forEach(([c, f], i) => { if (flip(c) === f) pass++; else bad.push('flip case ' + i); });
  const d = S.check(T(63, '2.46', '=', '.06')).detail;
  if (/correction for multiple comparisons/.test(d) && /would be significant/.test(d)) pass++; else bad.push('adjusted wording');
  const c = S.check({ type: 'ci', estimate: '3.08', lower: '1.03', upper: '9.15', level: 95, ratio: true, p: { rel: '=', value: '.054' } }).detail;
  if (/other side of \.05\./.test(c)) pass++; else bad.push('ci wording: ' + c);
}
console.log('check() cases passed', pass, 'failed', bad.length);
bad.forEach(b => console.log('  FAIL ' + b));
console.log(S.check({ type: 'test', kind: 't', df1: '38', value: '1.72', p: { rel: '=', value: '.03' }, tails: 2 }).detail);
process.exit(fail || bad.length ? 1 : 0);
