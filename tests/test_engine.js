'use strict';
const L = require('../src/engine.js');
const I = L._internal;
let pass = 0, fail = 0;
const failures = [];
function check(name, got, want) {
  if (got === want) pass++;
  else { fail++; failures.push(name + ': got ' + got + ', wanted ' + want); }
}
function arg(name, premises, conclusion, want, extra) {
  const t0 = Date.now();
  const r = L.checkArgument(Object.assign({ premises: premises.map((f, i) => ({ id: 'P' + (i + 1), formula: f })), conclusion }, extra || {}));
  const ms = Date.now() - t0;
  if (!r.ok) { fail++; failures.push(name + ': parse/signature error ' + JSON.stringify(r.errors)); return r; }
  check(name, r.verdict, want);
  if (process.env.VERBOSE) console.log((r.verdict === want ? 'ok  ' : 'FAIL') + ' ' + name.padEnd(34) + r.verdict.padEnd(8) + (r.method || '').padEnd(12) + ms + 'ms');
  return r;
}

// ---------------------------------------------------------------- SAT solver vs brute force
(function () {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let trial = 0; trial < 600; trial++) {
    const n = 3 + Math.floor(rnd() * 10), m = Math.floor(n * (2 + rnd() * 4));
    const cls = [];
    for (let i = 0; i < m; i++) {
      const len = 1 + Math.floor(rnd() * 3), c = [];
      for (let j = 0; j < len; j++) c.push((rnd() < 0.5 ? -1 : 1) * (1 + Math.floor(rnd() * n)));
      cls.push(c);
    }
    let brute = false;
    for (let a = 0; a < (1 << n) && !brute; a++) {
      brute = cls.every(c => c.some(l => ((a >> (Math.abs(l) - 1)) & 1) === (l > 0 ? 1 : 0)));
    }
    const r = I.solveSAT(n, cls.map(c => c.slice()), Date.now() + 5000);
    check('sat#' + trial, !!r.sat, brute);
    if (r.sat) {
      const ok = cls.every(c => c.some(l => r.model[Math.abs(l)] === (l > 0 ? 1 : -1)));
      check('sat-model#' + trial, ok, true);
    }
  }
})();

// ---------------------------------------------------------------- Pelletier problems (all valid)
const V = 'valid', N = 'invalid';
arg('pel1', [], '(p -> q) <-> (~q -> ~p)', V);
arg('pel2', [], '~~p <-> p', V);
arg('pel3', [], '~(p -> q) -> (q -> p)', V);
arg('pel4', [], '(~p -> q) <-> (~q -> p)', V);
arg('pel5', [], '((p | q) -> (p | r)) -> (p | (q -> r))', V);
arg('pel6', [], 'p | ~p', V);
arg('pel7', [], 'p | ~~~p', V);
arg('pel8', [], '((p -> q) -> p) -> p', V);
arg('pel9', [], '((p | q) & (~p | q) & (p | ~q)) -> ~(~p | ~q)', V);
arg('pel10', ['q -> r', 'r -> (p & q)', 'p -> (q | r)'], 'p <-> q', V);
arg('pel11', [], 'p <-> p', V);
arg('pel12', [], '((p <-> q) <-> r) <-> (p <-> (q <-> r))', V);
arg('pel13', [], '(p | (q & r)) <-> ((p | q) & (p | r))', V);
arg('pel14', [], '(p <-> q) <-> ((q | ~p) & (~q | p))', V);
arg('pel15', [], '(p -> q) <-> (~p | q)', V);
arg('pel16', [], '(p -> q) | (q -> p)', V);
arg('pel17', [], '((p & (q -> r)) -> s) <-> ((~p | q | s) & (~p | ~r | s))', V);
arg('pel18', [], 'some y. all x. (F(y) -> F(x))', V);
arg('pel19', [], 'some x. all y z. ((P(y) -> Q(z)) -> (P(x) -> Q(x)))', V);
arg('pel20', [], '(all x y. some z. all w. ((P(x) & Q(y)) -> (R(z) & S(w)))) -> ((some x y. (P(x) & Q(y))) -> some z. R(z))', V);
arg('pel21', ['some x. (p -> F(x))', 'some x. (F(x) -> p)'], 'some x. (p <-> F(x))', V);
arg('pel22', [], '(all x. (p <-> F(x))) -> (p <-> all x. F(x))', V);
arg('pel23', [], '(all x. (p | F(x))) <-> (p | all x. F(x))', V);
arg('pel24', ['~(some x. (S(x) & Q(x)))', 'all x. (P(x) -> (Q(x) | R(x)))', '~(some x. P(x)) -> some x. Q(x)', 'all x. ((Q(x) | R(x)) -> S(x))'], 'some x. (P(x) & R(x))', V);
arg('pel25', ['some x. P(x)', 'all x. (F(x) -> (~G(x) & R(x)))', 'all x. (P(x) -> (G(x) & F(x)))', '(all x. (P(x) -> Q(x))) | (some x. (P(x) & R(x)))'], 'some x. (Q(x) & P(x))', V);
arg('pel26', ['(some x. P(x)) <-> (some x. Q(x))', 'all x y. ((P(x) & Q(y)) -> (R(x) <-> S(y)))'], '(all x. (P(x) -> R(x))) <-> (all x. (Q(x) -> S(x)))', V);
arg('pel27', ['some x. (F(x) & ~G(x))', 'all x. (F(x) -> H(x))', 'all x. ((J(x) & I(x)) -> F(x))', '(some x. (H(x) & ~G(x))) -> all x. (I(x) -> ~H(x))'], 'all x. (J(x) -> ~I(x))', V);
arg('pel28', ['all x. (P(x) -> all y. Q(y))', '(all x. (Q(x) | R(x))) -> some x. (Q(x) & S(x))', '(some x. S(x)) -> all x. (F(x) -> G(x))'], 'all x. ((P(x) & F(x)) -> G(x))', V);
arg('pel29', ['(some x. F(x)) & (some x. G(x))'], '((all x. (F(x) -> H(x))) & (all x. (G(x) -> J(x)))) <-> (all x y. ((F(x) & G(y)) -> (H(x) & J(y))))', V);
arg('pel30', ['all x. ((F(x) | G(x)) -> ~H(x))', 'all x. ((G(x) -> ~I(x)) -> (F(x) & H(x)))'], 'all x. I(x)', V);
arg('pel31', ['~(some x. (F(x) & (G(x) | H(x))))', 'some x. (I(x) & F(x))', 'all x. (~H(x) -> J(x))'], 'some x. (I(x) & J(x))', V);
arg('pel32', ['all x. ((F(x) & (G(x) | H(x))) -> I(x))', 'all x. ((I(x) & H(x)) -> J(x))', 'all x. (K(x) -> H(x))'], 'all x. ((F(x) & K(x)) -> J(x))', V);
arg('pel33', [], '(all x. ((P(a) & (P(x) -> P(b))) -> P(c))) <-> (all x. ((~P(a) | P(x) | P(c)) & (~P(a) | ~P(b) | P(c))))', V);
arg('pel35', [], 'some x y. (P(x,y) -> all u v. P(u,v))', V);
arg('pel36', ['all x. some y. F(x,y)', 'all x. some y. G(x,y)', 'all x y. ((F(x,y) | G(x,y)) -> all z. ((F(y,z) | G(y,z)) -> H(x,z)))'], 'all x. some y. H(x,y)', V);
arg('pel37', ['all z. some w. all x. some y. ((P(x,z) -> P(y,w)) & P(y,z) & (P(y,w) -> some u. Q(u,w)))', 'all x z. (~P(x,z) -> some y. Q(y,z))', '(some x y. Q(x,y)) -> all x. R(x,x)'], 'all x. some y. R(x,y)', V);
arg('pel39', [], '~(some x. all y. (F(y,x) <-> ~F(y,y)))', V);
arg('pel40', [], '(some y. all x. (F(x,y) <-> F(x,x))) -> ~(all x. some y. all z. (F(z,y) <-> ~F(z,x)))', V);
arg('pel41', ['all z. some y. all x. (F(x,y) <-> (F(x,z) & ~F(x,x)))'], '~(some z. all x. F(x,z))', V);
arg('pel42', [], '~(some y. all x. (F(x,y) <-> ~(some z. (F(x,z) & F(z,x)))))', V);
arg('pel43', ['all x y. (Q(x,y) <-> all z. (F(z,x) <-> F(z,y)))'], 'all x y. (Q(x,y) <-> Q(y,x))', V);
arg('pel44', ['all x. (F(x) -> ((some y. (G(y) & H(x,y))) & (some y. (G(y) & ~H(x,y)))))', 'some x. (J(x) & all y. (G(y) -> H(x,y)))'], 'some x. (J(x) & ~F(x))', V);
arg('pel45', ['all x. ((F(x) & all y. ((G(y) & H(x,y)) -> J(x,y))) -> all y. ((G(y) & H(x,y)) -> K(y)))', '~(some y. (L(y) & K(y)))', 'some x. (F(x) & (all y. (H(x,y) -> L(y))) & all y. ((G(y) & H(x,y)) -> J(x,y)))'], 'some x. (F(x) & ~(some y. (G(y) & H(x,y))))', V);
arg('pel48', ['a = b | c = d', 'a = c | b = d'], 'a = d | b = c', V);
arg('pel49', ['some x y. all z. (z = x | z = y)', 'P(a) & P(b)', 'a != b'], 'all x. P(x)', V);
arg('pel50', [], '(all x. (F(a,x) | all y. F(x,y))) -> some x. all y. F(x,y)', V);
arg('pel55', ['some x. (L(x) & K(x,a))', 'L(a) & L(b) & L(c)', 'all x. (L(x) -> (x = a | x = b | x = c))', 'all x y. (K(x,y) -> H(x,y))', 'all x y. (K(x,y) -> ~R(x,y))', 'all x. (H(a,x) -> ~H(c,x))', 'all x. (x != b -> H(a,x))', 'all x. (~R(x,a) -> H(b,x))', 'all x. (H(a,x) -> H(b,x))', 'all x. some y. ~H(x,y)', 'a != b'], 'K(a,a)', V);
arg('pel56', [], '(all x. ((some y. (F(y) & x = f(y))) -> F(x))) <-> (all x. (F(x) -> F(f(x))))', V);
arg('pel57', ['F(f(a,b), f(b,c))', 'F(f(b,c), f(a,c))', 'all x y z. ((F(x,y) & F(y,z)) -> F(x,z))'], 'F(f(a,b), f(a,c))', V);
arg('pel58', ['all x y. f(x) = g(y)'], 'all x y. f(f(x)) = f(g(y))', V);
arg('pel59', ['all x. (F(x) <-> ~F(f(x)))'], 'some x. (F(x) & ~F(f(x)))', V);
arg('pel60', [], 'all x. (F(x, f(x)) <-> some y. ((all z. (F(z,y) -> F(z, f(x)))) & F(x,y)))', V);

// ---------------------------------------------------------------- classic arguments
arg('socrates', ['all x. (Human(x) -> Mortal(x))', 'Human(socrates)'], 'Mortal(socrates)', V);
arg('affirm-consequent', ['Rain -> Wet', 'Wet'], 'Rain', N);
arg('deny-antecedent', ['Rain -> Wet', '~Rain'], '~Wet', N);
arg('undistributed-middle', ['all x. (Dog(x) -> Animal(x))', 'all x. (Cat(x) -> Animal(x))'], 'all x. (Dog(x) -> Cat(x))', N);
arg('existential-fallacy', ['all x. (Unicorn(x) -> Horned(x))'], 'some x. (Unicorn(x) & Horned(x))', N);
arg('quantifier-shift', ['all x. some y. Loves(x,y)'], 'some y. all x. Loves(x,y)', N);
arg('quantifier-shift-ok', ['some y. all x. Loves(x,y)'], 'all x. some y. Loves(x,y)', V);
arg('some-all', ['some x. (Swan(x) & White(x))'], 'all x. (Swan(x) -> White(x))', N);
arg('leibniz', ['a = b', 'F(a)'], 'F(b)', V);
arg('non-identity', ['F(a)', '~F(b)'], 'a != b', V);
arg('identity-invalid', ['F(a)', 'F(b)'], 'a = b', N);
arg('function-invalid', ['all x. P(f(x))'], 'all x. P(x)', N);
arg('function-valid', ['all x. P(x)'], 'all x. P(f(x))', V);
arg('disj-syll', ['A | B', '~A'], 'B', V);
arg('hyp-syll', ['A -> B', 'B -> C'], 'A -> C', V);
arg('dilemma', ['A | B', 'A -> C', 'B -> D'], 'C | D', V);
arg('explosion', ['A', '~A'], 'B', V);
arg('at-least-two', ['some x. some y. x != y'], 'some x. some y. some z. (x != y & y != z & x != z)', N);
arg('trans-sym', ['all x y z. ((R(x,y) & R(y,z)) -> R(x,z))', 'all x y. (R(x,y) -> R(y,x))', 'all x. some y. R(x,y)'], 'all x. R(x,x)', V);
arg('trans-sym-noserial', ['all x y z. ((R(x,y) & R(y,z)) -> R(x,z))', 'all x y. (R(x,y) -> R(y,x))'], 'all x. R(x,x)', N);
// needs an infinite countermodel: a strict order with no last element is satisfiable only infinitely
arg('infinite-only', ['all x. ~R(x,x)', 'all x y z. ((R(x,y) & R(y,z)) -> R(x,z))', 'all x. some y. R(x,y)'], 'false', 'unknown');

// ---------------------------------------------------------------- modal logic
function modal(name, premises, conclusion, expected) {
  const r = L.checkArgument({ premises: premises.map((f, i) => ({ id: 'P' + (i + 1), formula: f })), conclusion, system: 'S5' });
  if (!r.ok) { fail++; failures.push(name + ': ' + JSON.stringify(r.errors)); return; }
  for (const s of L.SYSTEMS) check(name + '@' + s, r.systems[s], expected[s]);
  if (process.env.VERBOSE) console.log('modal ' + name.padEnd(28) + JSON.stringify(r.systems));
}
const allV = { K: V, D: V, T: V, S4: V, S5: V };
modal('K-axiom', ['[](P -> Q)', '[]P'], '[]Q', allV);
modal('T-axiom', ['[]P'], 'P', { K: N, D: N, T: V, S4: V, S5: V });
modal('D-axiom', ['[]P'], '<>P', { K: N, D: V, T: V, S4: V, S5: V });
modal('4-axiom', ['[]P'], '[][]P', { K: N, D: N, T: N, S4: V, S5: V });
modal('5-axiom', ['<>P'], '[]<>P', { K: N, D: N, T: N, S4: N, S5: V });
modal('B-axiom', ['P'], '[]<>P', { K: N, D: N, T: N, S4: N, S5: V });
modal('ontological', ['<>[]G'], 'G', { K: N, D: N, T: N, S4: N, S5: V });
modal('poss-not-actual', ['<>P'], 'P', { K: N, D: N, T: N, S4: N, S5: N });
modal('actual-poss', ['P'], '<>P', { K: N, D: N, T: V, S4: V, S5: V });
modal('barcan', ['all x. []F(x)'], '[] all x. F(x)', allV);
modal('nec-identity', ['a = b'], '[](a = b)', allV);
modal('dual', ['~<>P'], '[]~P', allV);
modal('modal-fallacy', ['[](P -> Q)', 'P'], '[]Q', { K: N, D: N, T: N, S4: N, S5: N });
modal('nec-conseq', ['[](P -> Q)', '[]P'], 'Q', { K: N, D: N, T: V, S4: V, S5: V });
modal('de-re-de-dicto', ['[] some x. F(x)'], 'some x. []F(x)', { K: N, D: N, T: N, S4: N, S5: N });
modal('one-thing-two-worlds', ['all x. all y. x = y', '<>P', '<>~P'], 'false', { K: N, D: N, T: N, S4: N, S5: N });

// guards: without relativization the unsorted prover would wrongly refute the last problem
(function () {
  const prems = ['all x. all y. x = y', '<>P(a)', '<>~P(a)'].map(s => L.parse(s));
  const prob = I.buildProblem(prems, null, 'S5');
  const items = prob.premises.map((f, i) => ({ f, label: i, goal: false }));
  const guarded = I.clausify(items, prob.sig, { guard: true });
  // equality axioms are added inside entails; call entails for the real path
  const r = I.entails(prob.premises.map((f, i) => ({ f, label: i })), prob.axioms, null, prob.sig, { timeMs: 3000 });
  check('guard-entails-consistent', r.result, 'no');
  check('guard-clauses-present', guarded.clauses.some(c => c.lits.some(l => l.p === '$I')), true);
})();

// ---------------------------------------------------------------- premise bookkeeping
(function () {
  const r = arg('idle-premise', ['all x. (Human(x) -> Mortal(x))', 'Human(socrates)', 'Greek(socrates)'], 'Mortal(socrates)', V);
  check('idle-detected', JSON.stringify(r.idle), JSON.stringify(['P3']));
  check('consistent', r.premisesConsistent, true);
  const r2 = arg('inconsistent', ['A', 'A -> B', '~B'], 'C', V);
  check('inconsistent-detected', r2.premisesConsistent, false);
  const r3 = arg('countermodel-shape', ['Rain -> Wet', 'Wet'], 'Rain', N);
  check('countermodel-present', !!(r3.countermodel && r3.countermodel.lines.length), true);
  const b = L.checkBridges({
    premises: [{ id: 'P1', formula: 'Human(socrates)' }],
    bridges: [{ id: 'B1', formula: 'all x. (Human(x) -> Mortal(x))' }, { id: 'B2', formula: 'Greek(socrates)' }],
    conclusion: 'Mortal(socrates)'
  });
  check('bridge-needed', b.bridges.B1.needed, true);
  check('bridge-unneeded', b.bridges.B2.needed, false);
  check('bridge-not-forced', b.bridges.B1.forced, false);
  check('bridges-alone', b.bridgesAloneEntail, N);
  const b2 = L.checkBridges({
    premises: [{ id: 'P1', formula: 'A' }],
    bridges: [{ id: 'B1', formula: 'A -> C' }, { id: 'B2', formula: 'C' }],
    conclusion: 'C'
  });
  check('bridge-forced', b2.bridges.B1.forced, true);
  check('bridge-begs', b2.bridges.B2.aloneEntails, true);
})();

// ---------------------------------------------------------------- errors
(function () {
  const r = L.checkArgument({ premises: [{ id: 'P1', formula: 'F(a)' }, { id: 'P2', formula: 'F(a, b)' }], conclusion: 'G' });
  check('arity-clash', r.ok, false);
  const r2 = L.checkArgument({ premises: [{ id: 'P1', formula: 'F(a' }], conclusion: 'G' });
  check('parse-error', r2.ok, false);
})();

console.log('\npassed ' + pass + ', failed ' + fail);
failures.forEach(f => console.log('  FAIL ' + f));
process.exit(fail ? 1 : 0);
