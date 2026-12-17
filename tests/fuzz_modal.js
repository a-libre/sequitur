'use strict';
const L = require('../src/engine.js'); const I = L._internal;
let seed = 4242;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const pick = a => a[Math.floor(rnd() * a.length)];
function gen(d) {
  if (d <= 0 || rnd() < 0.2) return pick(['p', 'q']);
  const k = rnd();
  if (k < 0.15) return '~(' + gen(d - 1) + ')';
  if (k < 0.5) return pick(['[]', '<>']) + '(' + gen(d - 1) + ')';
  return '(' + gen(d - 1) + ' ' + pick(['&', '|', '->']) + ' ' + gen(d - 1) + ')';
}
// brute-force S5 validity: check all models with up to 4 worlds over atoms p,q (S5 = universal access)
function evalS5(f, w, val) {
  switch (f.t) {
    case 'atom': return val[w][f.p];
    case 'not': return !evalS5(f.f, w, val);
    case 'and': return evalS5(f.l, w, val) && evalS5(f.r, w, val);
    case 'or': return evalS5(f.l, w, val) || evalS5(f.r, w, val);
    case 'imp': return !evalS5(f.l, w, val) || evalS5(f.r, w, val);
    case 'box': return val.every((_, v) => evalS5(f.f, v, val));
    case 'dia': return val.some((_, v) => evalS5(f.f, v, val));
  }
}
function bruteS5(prem, conc) {
  // distinct worlds only matter by valuation: subsets of the 4 valuations, with a chosen actual world
  const vals = [{ p: false, q: false }, { p: true, q: false }, { p: false, q: true }, { p: true, q: true }];
  for (let mask = 1; mask < 16; mask++) {
    const ws = vals.filter((_, i) => (mask >> i) & 1);
    for (let w = 0; w < ws.length; w++) {
      if (prem.every(p => evalS5(p, w, ws)) && !evalS5(conc, w, ws)) return false;
    }
  }
  return true;
}
const order = ['K', 'D', 'T', 'S4', 'S5'];
let n = 0, mono = 0, s5bad = 0, unknown = 0;
for (let t = 0; t < 700; t++) {
  const ps = rnd() < 0.5 ? [gen(2)] : [];
  const c = gen(3);
  const r = L.checkArgument({ premises: ps.map((f, i) => ({ id: 'P' + i, formula: f })), conclusion: c, system: 'S5', timeMs: 1500 });
  if (!r.ok || !r.modal) continue;
  n++;
  let seenValid = false;
  for (const s of order) {
    if (r.systems[s] === 'unknown') unknown++;
    if (r.systems[s] === 'valid') seenValid = true;
    else if (seenValid && r.systems[s] === 'invalid') { mono++; if (mono < 5) console.log('MONOTONICITY', ps, '|-', c, JSON.stringify(r.systems)); }
  }
  const truth = bruteS5(ps.map(L.parse), L.parse(c));
  if (r.systems.S5 !== 'unknown' && (r.systems.S5 === 'valid') !== truth) { s5bad++; if (s5bad < 5) console.log('S5 MISMATCH', ps, '|-', c, r.systems.S5, truth); }
}
console.log(JSON.stringify({ n, monotonicityViolations: mono, s5Mismatches: s5bad, unknownVerdicts: unknown }));
process.exit(mono || s5bad ? 1 : 0);
