'use strict';
// The rule that turns ratings and prover results into the overall verdict.
const assert = require('node:assert');
const V = require('../src/verdict.js');
const EX = require('../src/examples.js');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok   ' + name); };

// a small analysis: args is [id, target, premise nodes, bridge ratings, status], steps is [id, from, to, kind, rating]
function make(args, steps, main) {
  const checks = {}, status = {}, bridges = [], ratings = [];
  const formal = args.map(([id, target, nodes, br, st, idle]) => {
    checks[id] = { stated: { idle: idle || [] }, repaired: { idle: idle || [] } };
    status[id] = st || (br.length ? 'repaired' : 'valid');
    br.forEach((r, i) => bridges.push({ argument: id, id: 'H' + (i + 1), rating: r }));
    return { id, target, premises: nodes.map((node) => ({ node })), bridges: br.map(() => ({})), conclusion: { node: target } };
  });
  steps.forEach(([id, , , , r]) => { if (r) ratings.push({ step: id, rating: r }); });
  const R = { map: { main_conclusion: main, steps: steps.map(([id, from, to, kind]) => ({ id, from, to, kind })) }, formal: { arguments: formal }, appraisal: { bridges, steps: ratings } };
  return V.work(R, checks, (a) => ({ k: status[a.id] }));
}
const is = (r, verdict) => assert.strictEqual(r.verdict, verdict, JSON.stringify(r));

t('a valid deductive argument follows', () => is(make([['A1', 'c', ['a', 'b'], []]], [['s1', ['a', 'b'], 'c', 'deductive']], 'c'), 'follows'));
t('a strong step still needs a reasonable assumption, because it is not deductive', () => is(make([['A1', 'c', ['a'], []]], [['s1', ['a'], 'c', 'causal', 'strong']], 'c'), 'follows_with_reasonable_assumptions'));
t('plausible premises and moderate steps pass', () => is(make([['A1', 'c', ['a'], ['plausible', 'uncontroversial']]], [['s1', ['a'], 'c', 'causal', 'moderate']], 'c'), 'follows_with_reasonable_assumptions'));
t('one contestable premise sets the verdict and is named', () => {
  const r = make([['A1', 'c', ['a'], ['plausible', 'contestable']]], [['s1', ['a'], 'c', 'causal', 'moderate']], 'c');
  is(r, 'depends_on_contestable_assumptions'); assert.deepStrictEqual([r.by.arg, r.by.id], ['A1', 'H2']);
});
t('a doubtful, a contradicted or an unsupported link fails', () => {
  is(make([['A1', 'c', ['a'], ['doubtful']]], [], 'c'), 'does_not_follow');
  is(make([['A1', 'c', ['a'], ['contradicted']]], [], 'c'), 'does_not_follow');
  is(make([['A1', 'c', ['a'], ['plausible']]], [['s1', ['a'], 'c', 'causal', 'unsupported']], 'c'), 'does_not_follow');
});
t('an argument that could not be repaired fails', () => is(make([['A1', 'c', ['a'], [], 'invalid']], [], 'c'), 'does_not_follow'));
t('contradictory premises fail', () => is(make([['A1', 'c', ['a'], [], 'inconsistent']], [], 'c'), 'does_not_follow'));
t('a weakness in an earlier step carries through to the conclusion', () => {
  const r = make([['A1', 'b', ['a'], ['doubtful']], ['A2', 'c', ['b'], ['plausible']]], [], 'c');
  is(r, 'does_not_follow'); assert.strictEqual(r.by.arg, 'A1');
});
t('a weak side argument does not count', () => is(make([['A1', 'x', ['a'], ['doubtful']], ['A2', 'c', ['b'], ['plausible']]], [['s1', ['a'], 'x', 'analogy', 'unsupported']], 'c'), 'follows_with_reasonable_assumptions'));
t('one sound line of support is enough', () => is(make([['A1', 'c', ['a'], ['doubtful']], ['A2', 'c', ['b'], ['plausible']]], [], 'c'), 'follows_with_reasonable_assumptions'));
t('a second line that is only contestable does not rescue a doubtful one', () => is(make([['A1', 'c', ['a'], ['doubtful']]], [['s1', ['a'], 'c', 'causal', 'unsupported'], ['s2', ['b'], 'c', 'causal', 'weak']], 'c'), 'does_not_follow'));
t('a premise the proof does not need is ignored', () => is(make([['A1', 'c', ['a'], ['plausible', 'doubtful'], 'repaired', ['H2']]], [], 'c'), 'follows_with_reasonable_assumptions'));
t('a premise nobody rated is not waved through', () => {
  const R = { map: { main_conclusion: 'c', steps: [] }, formal: { arguments: [{ id: 'A1', target: 'c', premises: [{ node: 'a' }], bridges: [{}], conclusion: { node: 'c' } }] }, appraisal: { bridges: [], steps: [] } };
  is(V.work(R, { A1: { repaired: { idle: [] } } }, () => ({ k: 'repaired' })), 'depends_on_contestable_assumptions');
});
t('a circular map ends', () => is(make([['A1', 'c', ['b'], ['plausible']], ['A2', 'b', ['c'], ['plausible']]], [], 'c'), 'follows_with_reasonable_assumptions'));
t('without ratings there is no verdict', () => assert.strictEqual(V.work({ map: {}, formal: { arguments: [] } }, {}, () => ({})), null));
t('the worked examples come out as their explanations say', () => {
  EX.filter((e) => e.map).forEach((e) => {
    const checks = {}, status = {};
    const args = e.formal.arguments.map((a) => {
      const rep = (e.repairs && e.repairs.repairs || []).filter((r) => r.argument === a.id)[0], bridges = a.bridges || (rep ? rep.bridges : []) || [];
      checks[a.id] = { stated: { idle: [] }, repaired: { idle: [] } }; status[a.id] = bridges.length ? 'repaired' : 'valid';
      return Object.assign({}, a, { bridges });
    });
    is(V.work({ map: e.map, formal: { arguments: args }, appraisal: e.appraisal }, checks, (a) => ({ k: status[a.id] })), e.appraisal.verdict);
  });
});
console.log(n + ' verdict tests passed');
