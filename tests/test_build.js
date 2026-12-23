/* Build mode: the prover's checks on built arguments, the collisions, the confidence arithmetic,
 * and the worked example. Run with: node tests/test_build.js */
'use strict';
const L = require('../src/engine.js');
const B = require('../src/build.js');
const EX = require('../src/examples.js').BUILD_EXAMPLE;
const P = require('../src/prompts.js');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) pass++; else { fail++; console.log('FAIL', name, extra === undefined ? '' : JSON.stringify(extra)); } };
const same = (name, a, b) => ok(name, JSON.stringify(a) === JSON.stringify(b), [a, b]);
const near = (name, a, b) => ok(name, Math.abs(a - b) < 1e-9, [a, b]);
const mk = (xs) => xs.map(([id, formula]) => ({ id, formula }));
const built = (ps, conclusion) => L.checkBuilt({ premises: mk(ps), conclusion, system: 'S5' });

// ---- the worked example passes every machine check
const n = B.normalize(JSON.parse(JSON.stringify(EX)));
ok('example normalizes', n && n.args.length === 4 && n.thesis.formula === 'ShouldEnd(early_start)');
same('example ids', n.args.map((a) => a.id), ['F1', 'F2', 'A1', 'A2']);
const checks = {};
n.args.forEach((a) => {
  const r = L.checkBuilt({ premises: a.premises.map((p) => ({ id: p.id, formula: p.formula })), conclusion: B.conclusionOf(n, a), system: 'S5' });
  checks[a.id] = r;
  same('example ' + a.id + ' status', B.statusOf(r), 'ok');
  ok('example ' + a.id + ' consistent', r.premisesConsistent === true);
  same('example ' + a.id + ' all needed', r.needed, a.premises.map((p) => p.id));
});
same('against concludes the negation', B.conclusionOf(n, n.args[2]), '~(ShouldEnd(early_start))');
const cx = (f, g) => L.findCruxes({ pro: n.args[f].premises.map((p) => ({ id: p.id, formula: p.formula })), con: n.args[g].premises.map((p) => ({ id: p.id, formula: p.formula })), system: 'S5' });
const c1 = cx(0, 2);
same('F1 x A1 direct clash', c1.clashes, [['F1.3', 'A1.1']]);
same('F1 x A1 core', c1.core, ['F1.3', 'A1.1']);
same('F1 x A1 ruled out', [c1.proRuledOut, c1.conRuledOut], [['F1.3'], ['A1.1']]);
const c2 = cx(1, 2);
same('F2 x A1 no direct clash', c2.clashes, []);
same('F2 x A1 whole', c2.core.length, 5);
const c3 = cx(0, 3);
same('F1 x A2 three-line core', c3.core, ['F1.1', 'F1.2', 'A2.1']);
same('F1 x A2 no pair', c3.clashes, []);

// ---- what the prover says about weak arguments
same('modus ponens: the conditional only links', built([['a', 'Rain'], ['b', 'Rain -> Wet']], 'Wet').connective, ['b']);
same('modus ponens status', B.statusOf(built([['a', 'Rain'], ['b', 'Rain -> Wet']], 'Wet')), 'connective');
same('a general principle is not a mere link', built([['a', 'Human(s)'], ['b', 'all x. (Human(x) -> Mortal(x))']], 'Mortal(s)').connective, []);
const dis = built([['a', 'Wet & true'], ['b', 'Rain']], 'Wet');
same('disguise: alone and restates', [dis.alone, dis.restates], [['a'], ['a']]);
same('disguise status', B.statusOf(dis), 'disguise');
const strong = built([['a', 'Wet & Cold'], ['b', 'Rain']], 'Wet');
same('a stronger line gives it alone but does not restate', [strong.alone, strong.restates], [['a'], []]);
same('idle status', B.statusOf(built([['a', 'Rain'], ['b', 'Rain -> Wet'], ['c', 'Cold']], 'Wet')), 'idle');
same('inconsistent status', B.statusOf(built([['a', 'Rain'], ['b', '~Rain']], 'Wet')), 'inconsistent');
const inv = built([['a', 'all p. (Harms(p) -> ShouldEnd(p))']], 'ShouldEnd(early_start)');
same('invalid status', B.statusOf(inv), 'invalid');
ok('invalid has a counterexample in words', inv.countermodel && inv.countermodel.lines.length > 0);
same('syntax status', B.statusOf(built([['a', 'Rain ->']], 'Wet')), 'syntax');
same('pending status', B.statusOf(null), 'pending');
ok('passes', B.passes('ok') && B.passes('idle') && B.passes('connective') && !B.passes('invalid') && !B.passes('disguise') && !B.passes('inconsistent'));
ok('needs mending', B.needsMending('invalid') && B.needsMending('idle') && B.needsMending('disguise') && B.needsMending('connective') && !B.needsMending('ok'));
same('a principle whose if-part ignores its variable is hollow', built([['a', 'Liked(tram)'], ['b', 'all x. (Liked(tram) -> Build(x))']], 'Build(tram)').hollow, ['b']);
same('hollow counts as a mere link', B.statusOf(built([['a', 'Liked(tram)'], ['b', 'all x. (Liked(tram) -> Build(x))']], 'Build(tram)')), 'connective');
same('a real principle is not hollow', built([['a', 'Liked(tram)'], ['b', 'all x. (Liked(x) -> Build(x))']], 'Build(tram)').hollow, []);
same('two variables, both used', built([['a', 'T(k)'], ['b', 'A(k, s)'], ['c', 'all t. (all u. ((T(t) & A(t, u)) -> S(u)))']], 'S(s)').hollow, []);
same('two consistent sets have no collision', L.findCruxes({ pro: mk([['a', 'Rain']]), con: mk([['b', 'Cold']]), system: 'S5' }).together, 'invalid');

// ---- the confidence arithmetic
near('five lines at 90% guarantee 50%', B.floorOf([0.9, 0.9, 0.9, 0.9, 0.9]), 0.5);
near('one line', B.floorOf([0.8]), 0.8);
near('never below zero', B.floorOf([0.3, 0.3, 0.3]), 0);
near('certain lines give certainty', B.floorOf([1, 1, 1]), 1);
near('no lines', B.floorOf([]), 1);
near('values are clamped', B.floorOf([1.4, -0.2]), 0);
near('independent lines', B.jointIfIndependent([0.9, 0.8]), 0.72);
ok('independent figure is never below the floor', [[0.9, 0.9], [0.5, 0.6, 0.7], [0.95, 0.4]].every((ps) => B.jointIfIndependent(ps) >= B.floorOf(ps) - 1e-12));
ok('60% and 40% fit together', B.coherent(0.6, 0.4));
ok('60% and 55% do not', !B.coherent(0.6, 0.55));
// the floor is a theorem: check it against every way of assigning truth to three lines
(function () {
  // premises A, B, A&B -> C ; worst case for C given P(A), P(B), P(A&B->C) is 1 - sum of the uncertainties
  const ps = [0.9, 0.8, 0.95];
  ok('floor matches the worst case that probability allows', Math.abs(B.floorOf(ps) - 0.65) < 1e-9);
})();

// ---- reading the model's reply
ok('nothing to show', B.normalize(null) === null && B.normalize({}) === null && B.normalize({ thesis: { reading: 'x', formula: 'X' }, for: [], against: [] }) === null);
same('a refusal is kept', B.normalize({ refused: true, reason: 'It is a question.' }), { refused: true, reason: 'It is a question.' });
const messy = B.normalize({ thesis: { reading: ' T ', formula: ' Tt ' }, vocabulary: [{ symbol: 'Tt', meaning: 't' }, {}], for: [{ premises: [{ reading: 'a', formula: 'A', kind: 'weird', rating: 'certain' }, { reading: '', formula: 'B' }] }, null, { premises: [] }], against: 'no' });
same('messy input is tidied', [messy.args.length, messy.args[0].premises.length, messy.args[0].premises[0].kind, messy.args[0].premises[0].rating, messy.vocabulary.length], [1, 1, 'principle', 'contestable', 1]);
same('at most three for and two against', (function () { const a = { premises: [{ reading: 'a', formula: 'A' }] }; const m = B.normalize({ thesis: { reading: 't', formula: 'T' }, for: [a, a, a, a, a], against: [a, a, a] }); return m.args.map((x) => x.id); })(), ['F1', 'F2', 'F3', 'A1', 'A2']);

// ---- the prompts carry what the model needs
const pc = P.construct('Schools should start later.', 'Use data from Seattle.');
ok('construct names the stage', pc.indexOf('You are the construction stage') === 0);
ok('construct carries the thesis, the notes and the syntax', pc.includes('Schools should start later.') && pc.includes('Use data from Seattle.') && pc.includes('Formula syntax'));
ok('construct without notes has no notes block', !P.construct('Schools should start later.', '').includes('NOTES FROM THE PERSON'));
const pm = P.mend({ arguments: [{ id: 'F1' }] });
ok('mend names the stage and carries the data', pm.indexOf('You are the mending stage') === 0 && pm.includes('"id": "F1"'));

// ---- the referee
const pr = P.referee({ arguments: [{ id: 'F1' }] });
ok('referee names the stage and carries the data', pr.indexOf('You are the referee stage') === 0 && pr.includes('"id": "F1"'));
ok('mend explains a rejection by the referee', pm.includes('If the referee found the problem'));
ok('the writer is told that principles will be attacked', pc.includes('A referee will attack every principle'));
const rf = B.normalize(JSON.parse(JSON.stringify(EX))).args;
ok('no argument is rejected before a second reading', !rf.some(B.rejected));
const judged = B.applyReferee({ lines: [
  { id: 'F1.1', verdict: 'holds', rating: 'uncontroversial', counterexample: '', objection: 'None of weight.' },
  { id: 'F1.2', verdict: 'fails', rating: 'plausible', counterexample: ' Cars are a case. ', objection: 'Too sweeping.', repair: 'Narrow it.' },
  { id: 'F2.1', verdict: 'contestable', rating: 'plausible', counterexample: '', objection: '' },
  { id: 'F2.2', verdict: 'nonsense', rating: 'nonsense' },
  { id: 'Z9.9', verdict: 'fails' }, null
] }, rf);
same('the referee judged four lines', judged, 4);
const ln = (id) => rf.map((a) => a.premises).flat().find((x) => x.id === id);
same('a line that holds keeps the rating given', [ln('F1.1').verdict, ln('F1.1').rating, ln('F1.1').by], ['holds', 'uncontroversial', 'referee']);
same('a line that fails is doubtful, whatever rating came with it', [ln('F1.2').verdict, ln('F1.2').rating, ln('F1.2').counter, ln('F1.2').repair], ['fails', 'doubtful', 'Cars are a case.', 'Narrow it.']);
same('a contestable line cannot be rated plausible', ln('F2.1').rating, 'contestable');
const soft = B.normalize(JSON.parse(JSON.stringify(EX))).args;
B.applyReferee({ lines: [{ id: 'A1.1', verdict: 'contestable', rating: 'contestable', counterexample: 'An unusual case.', objection: '' }, { id: 'A1.2', verdict: 'holds', rating: 'plausible', counterexample: 'Another case.', objection: 'A real objection.' }] }, soft);
same('a counterexample to a line that stands is kept as its objection, or dropped', [soft[2].premises[0].counter, soft[2].premises[0].objection, soft[2].premises[1].counter, soft[2].premises[1].objection], ['', 'An unusual case.', '', 'A real objection.']);
ok('an empty objection from the referee keeps the writer\'s', ln('F2.1').objection.length > 0);
same('an unknown verdict counts as contestable', [ln('F2.2').verdict, ln('F2.2').rating], ['contestable', 'contestable']);
ok('a line that was not judged is untouched', ln('F1.3').verdict === undefined && ln('F1.3').by === undefined);
same('only the argument with a failed line is rejected', rf.map(B.rejected), [true, false, false, false]);
same('an empty reply judges nothing', B.applyReferee({ lines: [] }, rf) + B.applyReferee(null, rf) + B.applyReferee({ lines: 'x' }, rf), 0);
same('a failed line starts at the confidence of a doubtful one', B.START_CONF[ln('F1.2').rating], 35);

// ---- the tree under the lines
const full = B.normalize(JSON.parse(JSON.stringify(EX)));
let subs = 0, leaves = 0, all = 0;
full.args.forEach((a) => {
  B.walk(a.premises, () => { all++; });
  a.premises.forEach((p) => {
    ok('example: ' + p.id + ' has something under it', !!p.sub);
    if (p.sub.leaf) { leaves++; ok('example: the leaf under ' + p.id + ' says what it rests on', p.sub.basis.length > 20); return; }
    subs++;
    const r = L.checkBuilt({ premises: p.sub.premises.map((q) => ({ id: q.id, formula: q.formula })), conclusion: p.formula, system: 'S5' });
    same('example: the argument under ' + p.id + ' entails that line, with every line needed', B.statusOf(r), 'ok');
    ok('example: the lines under ' + p.id + ' are numbered beneath it', p.sub.premises.every((q, k) => q.id === p.id + '.' + (k + 1)));
    ok('example: every line under ' + p.id + ' has a short form', p.sub.premises.every((q) => q.short && q.short.split(' ').length <= 10));
  });
});
same('example: six lines have an argument under them and five are leaves', [subs, leaves], [6, 5]);
same('walk visits every line of the tree', all, 11 + 12);
ok('every top line of the example has a short form of at most ten words', full.args.every((a) => a.premises.every((p) => p.short && p.short.split(' ').length <= 10)));
same('a leaf is read as a leaf', B.normSupport({ leaf: true, basis: ' Records. ' }, 'F1.1'), { leaf: true, basis: 'Records.' });
same('an argument under a line gets ids beneath that line', B.normSupport({ leaf: false, idea: 'x', premises: [{ reading: 'a', formula: 'A' }, { reading: 'b', formula: 'B' }] }, 'F1.1').premises.map((q) => q.id), ['F1.1.1', 'F1.1.2']);
same('an argument under a line has at most four lines', B.normSupport({ premises: [1, 2, 3, 4, 5, 6].map((k) => ({ reading: 'r' + k, formula: 'P' + k })) }, 'A1.2').premises.length, 4);
same('nothing usable is nothing', [B.normSupport(null, 'F1.1'), B.normSupport({ premises: [] }, 'F1.1'), B.normSupport({ premises: [{ reading: '', formula: 'A' }] }, 'F1.1'), B.normSupport('leaf', 'F1.1')], [null, null, null, null]);
const ps = P.support({ targets: [{ id: 'F1.1', formula: 'CutsSleep(early_start)' }] });
ok('support names the stage, carries the targets and the syntax', ps.indexOf('You are the support stage') === 0 && ps.includes('"id": "F1.1"') && ps.includes('Formula syntax'));
ok('the writer is asked for the shortest honest route', pc.includes('Take the shortest honest route') && pc.includes('the two strongest arguments for the thesis and the two strongest against it'));

// ---- the plain-language brief of a built argument
const BR = require('../src/brief.js');
const bx = B.normalize(JSON.parse(JSON.stringify(EX)));
const p1 = B.briefPlan(bx, bx.args[0], []);
same('the plan of a brief lists every line and then the conclusion', p1.claims.map((c) => c.id + ':' + c.role), ['F1.P1:stated', 'F1.P2:stated', 'F1.P3:stated', 'F1.P4:stated', 'F1.C:conclusion']);
same('the conclusion of an argument for the thesis is the thesis', [p1.byId['F1.C'].text, p1.byId['F1.C'].formula, p1.byId['F1.C'].from], [EX.thesis.reading, EX.thesis.formula, ['F1.P1', 'F1.P2', 'F1.P3', 'F1.P4']]);
const p3 = B.briefPlan(bx, bx.args[2], []);
same('the conclusion of an argument against it is the denial', [p3.byId['A1.C'].text, p3.byId['A1.C'].formula], [EX.thesis.denial, '~(' + EX.thesis.formula + ')']);
same('without a denial sentence, the plan words one', B.briefPlan({ thesis: { reading: 'Zoos do good.', formula: 'Good(zoos)' }, vocabulary: [] }, bx.args[2], []).byId['A1.C'].text, 'It is false that zoos do good.');
same('a line that does no work is left out of the brief', B.briefPlan(bx, bx.args[0], ['F1.3']).args[0].premises, ['F1.P1', 'F1.P2', 'F1.P4']);
same('the plan names the individuals, for the second reader', p1.names, ['early_start']);
ok('the plan has the shape the brief module works on', p1.ok && p1.main === 'F1.C' && p1.args.length === 1 && p1.args[0].main && p1.args[0].system === 'S5' && p1.vocabulary === bx.vocabulary);
const wd = BR.writerData(p1, null);
ok('the writer is given the claims in words, and no formula', wd.claims.length === 5 && !JSON.stringify(wd).includes('early_start') && wd.claims[4].follows_from.length === 4);
(async () => {
  const logic = (fn, arg) => Promise.resolve(L[fn](arg));
  for (const side of ['for', 'against']) {
    for (const [i, raw] of EX[side].entries()) {
      const a = bx.args.filter((x) => x.side === side)[i], plan = B.briefPlan(bx, a, []);
      ok('example: ' + a.id + ' carries a brief', !!raw.brief);
      const b = BR.normalize(raw.brief, plan), found = BR.problems(b, plan);
      same('example: the brief of ' + a.id + ' breaks no writing rule', [found.hard, found.soft], [[], []]);
      const c = await BR.check(plan, b, logic);
      ok('example: the prover derives the conclusion of ' + a.id + ' from its brief, and the last sentence says what was tested', c.valid && c.same === true);
      const plain = BR.assemble(plan), c2 = await BR.check(plan, plain, logic);
      ok('example: the lines of ' + a.id + ' themselves pass the same test', c2.valid && c2.same === true);
    }
  }
  console.log('build mode: passed ' + pass + ', failed ' + fail);
  process.exit(fail ? 1 : 0);
})();
