'use strict';
// Cross-check the resolution prover against the model finder and truth tables on random problems.
const L = require('../src/engine.js'); const I = L._internal;
let seed = 987654321;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const pick = a => a[Math.floor(rnd() * a.length)];
function genProp(d) {
  if (d <= 0 || rnd() < 0.25) return pick(['p', 'q', 'r', 's']);
  const k = rnd();
  if (k < 0.2) return '~' + '(' + genProp(d - 1) + ')';
  const op = pick(['&', '|', '->', '<->']);
  return '(' + genProp(d - 1) + ' ' + op + ' ' + genProp(d - 1) + ')';
}
function genFO(d, vars, eq) {
  if (d <= 0 || rnd() < 0.2) {
    const t = () => vars.length && rnd() < 0.7 ? pick(vars) : (rnd() < 0.2 ? 'f(' + (vars.length ? pick(vars) : 'a') + ')' : pick(['a', 'b']));
    const k = rnd();
    if (eq && k < 0.2) return t() + ' = ' + t();
    if (k < 0.5) return 'P(' + t() + ')';
    if (k < 0.75) return 'Q(' + t() + ')';
    return 'R(' + t() + ',' + t() + ')';
  }
  const k = rnd();
  if (k < 0.15) return '~(' + genFO(d - 1, vars, eq) + ')';
  if (k < 0.45) { const v = pick(['x', 'y', 'z']); return '(' + pick(['all', 'some']) + ' ' + v + '. ' + genFO(d - 1, vars.concat([v]), eq) + ')'; }
  return '(' + genFO(d - 1, vars, eq) + ' ' + pick(['&', '|', '->', '<->']) + ' ' + genFO(d - 1, vars, eq) + ')';
}
function truthTable(prems, conc) {
  const atoms = ['p', 'q', 'r', 's'];
  const ev = (f, a) => {
    switch (f.t) {
      case 'atom': return a[f.p];
      case 'not': return !ev(f.f, a);
      case 'and': return ev(f.l, a) && ev(f.r, a);
      case 'or': return ev(f.l, a) || ev(f.r, a);
      case 'imp': return !ev(f.l, a) || ev(f.r, a);
      case 'iff': return ev(f.l, a) === ev(f.r, a);
    }
  };
  for (let m = 0; m < 16; m++) {
    const a = {}; atoms.forEach((x, i) => a[x] = !!((m >> i) & 1));
    if (prems.every(p => ev(p, a)) && !ev(conc, a)) return false;
  }
  return true;
}
function resolutionOnly(prems, conc, timeMs) {
  const prob = I.buildProblem(prems, conc, 'S5');
  const items = prob.premises.map((f, i) => ({ f, label: i, goal: false })).concat([{ f: { t: 'not', f: prob.conclusion }, label: null, goal: true }]);
  let cl;
  try { cl = I.clausify(items, prob.sig, {}); } catch (e) { return { status: 'skip' }; }
  let clauses = cl.clauses;
  const usesEq = clauses.some(c => c.lits.some(l => l.p === '='));
  if (usesEq) {
    // same construction as inside entails()
    const r = I.entails(prob.premises.map((f, i) => ({ f, label: i })), prob.axioms, prob.conclusion, prob.sig, { timeMs });
    return { status: r.result === 'yes' ? 'proved' : r.result === 'no' ? 'refuted' : 'unknown', method: r.method, prob };
  }
  const r = I.prove(clauses, { timeMs });
  return { status: r.status, prob };
}
let stats = { prop: 0, propMismatch: 0, fo: 0, foConflict: 0, foProved: 0, foModel: 0, foSat: 0, foUnknown: 0, eq: 0, eqConflict: 0 };
// 1. propositional: resolution must agree exactly with truth tables
for (let t = 0; t < 3000; t++) {
  const np = Math.floor(rnd() * 3);
  const ps = []; for (let i = 0; i < np; i++) ps.push(L.parse(genProp(3)));
  const c = L.parse(genProp(3));
  const truth = truthTable(ps, c);
  const r = resolutionOnly(ps, c, 2000);
  if (r.status === 'skip') continue;
  stats.prop++;
  const got = r.status === 'proved' ? true : r.status === 'saturated' ? false : null;
  if (got !== truth) { stats.propMismatch++; if (stats.propMismatch < 5) console.log('PROP MISMATCH', ps.map(L.pretty), '|-', L.pretty(c), 'truth', truth, 'prover', r.status); }
}
// 2. first-order without equality: resolution and model finder must never contradict each other
for (let t = 0; t < 2500; t++) {
  const np = Math.floor(rnd() * 3);
  const ps = []; for (let i = 0; i < np; i++) ps.push(L.parse(genFO(3, [], false)));
  const c = L.parse(genFO(3, [], false));
  const r = resolutionOnly(ps, c, 400);
  if (r.status === 'skip') continue;
  stats.fo++;
  const neg = { t: 'not', f: r.prob.conclusion };
  const m = I.findModel(r.prob.premises.concat([neg]), r.prob.sig, { timeMs: 400, maxI: 3 });
  if (r.status === 'proved') stats.foProved++;
  if (r.status === 'saturated') stats.foSat++;
  if (m.found) stats.foModel++;
  if (r.status !== 'proved' && r.status !== 'saturated' && !m.found) stats.foUnknown++;
  if (r.status === 'proved' && m.found) { stats.foConflict++; if (stats.foConflict < 5) console.log('FO CONFLICT', ps.map(L.pretty), '|-', L.pretty(c)); }
}
// 3. with equality: the full pipeline's "valid" must never coexist with a countermodel
for (let t = 0; t < 1500; t++) {
  const np = Math.floor(rnd() * 3);
  const ps = []; for (let i = 0; i < np; i++) ps.push(L.parse(genFO(2, [], true)));
  const c = L.parse(genFO(3, [], true));
  const prob = I.buildProblem(ps, c, 'S5');
  const r = I.entails(prob.premises.map((f, i) => ({ f, label: i })), prob.axioms, prob.conclusion, prob.sig, { timeMs: 400 });
  stats.eq++;
  const m = I.findModel(prob.premises.concat([{ t: 'not', f: prob.conclusion }]), prob.sig, { timeMs: 400, maxI: 3 });
  if (r.result === 'yes' && m.found) { stats.eqConflict++; if (stats.eqConflict < 5) console.log('EQ CONFLICT', ps.map(L.pretty), '|-', L.pretty(c), r.method); }
  if (r.result === 'no' && r.method === 'saturation') stats.eqSat = (stats.eqSat || 0) + 1;
}
console.log(JSON.stringify(stats));
process.exit(stats.propMismatch || stats.foConflict || stats.eqConflict ? 1 : 0);
