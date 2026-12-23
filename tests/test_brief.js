/* Tests of the plain-language brief: what it has to say, what counts as a fault in a draft,
 * and whether the prover confirms the prose when it is read back. */
const assert = require('assert');
const L = require('../src/engine.js');
const B = require('../src/brief.js');
const P = require('../src/prompts.js');
const EX = require('../src/examples.js');
const ask = require('../api/ask.js');

let n = 0;
const ok = (name, cond, extra) => { n++; if (!cond) { console.error('FAIL ' + name, extra === undefined ? '' : extra); process.exitCode = 1; } else console.log('ok   ' + name); };
const logic = (fn, arg) => Promise.resolve(L[fn](arg));

// the page's own bookkeeping for an example, done here with the engine directly
function setup(ex) {
  const R = { map: ex.map, formal: JSON.parse(JSON.stringify(ex.formal)) };
  R.formal.arguments.forEach((a) => { a.bridges = []; });
  ex.repairs.repairs.forEach((r) => {
    const a = R.formal.arguments.find((x) => x.id === r.argument);
    a.bridges = r.bridges; (r.vocabulary || []).forEach((v) => a.vocabulary.push(v));
  });
  const checks = {};
  R.formal.arguments.forEach((a) => {
    const sys = a.logic && a.logic !== 'classical' ? a.logic : 'S5';
    const prem = a.premises.map((p, i) => ({ id: 'P' + (i + 1), formula: p.formula }));
    const c = { stated: L.checkArgument({ premises: prem, conclusion: a.conclusion.formula, system: sys, timeMs: 3000 }), repaired: null };
    if (a.bridges.length) c.repaired = L.checkArgument({ premises: prem.concat(a.bridges.map((b, i) => ({ id: 'H' + (i + 1), formula: b.formula }))), conclusion: a.conclusion.formula, system: sys, timeMs: 3000 });
    checks[a.id] = c;
  });
  const status = (a) => {
    const c = checks[a.id];
    if (!c) return { k: 'pending' };
    if (c.stated.verdict === 'valid') return { k: 'valid' };
    return c.repaired && c.repaired.verdict === 'valid' ? { k: 'repaired' } : { k: 'invalid' };
  };
  return { R, checks, status };
}

(async () => {
  // ---- every worked example ships a brief that is complete, well written by the house rules, and confirmed
  for (const ex of EX) {
    const { R, checks, status } = setup(ex);
    const plan = B.plan(R, checks, status);
    ok(ex.key + ': a plan exists', plan.ok, plan.why);
    const brief = B.normalize(ex.brief, plan);
    const found = B.problems(brief, plan);
    ok(ex.key + ': the brief states every needed line and nothing else', found.hard.length === 0, found.hard);
    ok(ex.key + ': the brief follows the writing rules', found.soft.length === 0, found.soft);
    const c = await B.check(plan, brief, logic);
    ok(ex.key + ': the prover confirms the brief read back', c.valid && c.read, JSON.stringify(c));
    ok(ex.key + ': the last sentence is equivalent to the conclusion tested', c.same === true);
    const added = brief.sentences.filter((s) => B.kindOf(s, plan) === 'added');
    ok(ex.key + ': every added premise says it is assumed', added.length > 0 && added.every((s) => /^The argument assumes that /.test(s.text)));
    const plain = B.assemble(plan);
    const c2 = await B.check(plan, plain, logic);
    ok(ex.key + ': the fallback built from the checked lines is confirmed', c2.valid && c2.same === true && B.problems(plain, plan).hard.length === 0);
  }

  // ---- the plan
  const ev = setup(EX.find((e) => e.key === 'everyday'));
  const plan = B.plan(ev.R, ev.checks, ev.status);
  ok('a premise that is an earlier conclusion is not listed twice', plan.claims.map((c) => c.id).join(' ') === 'A1.P1 A1.P2 A1.C A2.P2 A2.H1 A2.H2 A2.C');
  ok('the later argument draws on the earlier conclusion', plan.byId['A2.C'].from.join(' ') === 'A1.C A2.P2 A2.H1 A2.H2');
  ok('roles are stated, added, step and conclusion', plan.claims.map((c) => c.role).join(' ') === 'stated stated step stated added added conclusion');
  const ph = setup(EX.find((e) => e.key === 'philosophy'));
  const pplan = B.plan(ph.R, ph.checks, ph.status);
  ok('a premise the prover does not need is left out', !pplan.byId['A2.P3'] && pplan.modal === 'S5');
  const broken = setup(EX.find((e) => e.key === 'science'));
  broken.R.formal.arguments[1].bridges = [];
  broken.checks.A2.repaired = null;
  const none = B.plan(broken.R, broken.checks, broken.status);
  ok('no brief is planned when an argument has no valid version', !none.ok && /argument 2/.test(none.why), none.why);
  ok('a plan waits for the prover', B.plan(ev.R, {}, () => ({ k: 'pending' })).pending === true);
  const names = B.plan({ map: { main_conclusion: 'n2', nodes: [] }, formal: { arguments: [{ id: 'A1', title: 't', target: 'n2', logic: 'classical', vocabulary: [], premises: [{ node: 'n1', formula: 'all x. (Human(x) -> Mortal(x))', reading: 'Every human is mortal.' }, { node: 'n0', formula: 'Human(socrates)', reading: 'Socrates is human.' }], conclusion: { node: 'n2', formula: 'Mortal(socrates)', reading: 'Socrates is mortal.' }, bridges: [] }] } }, {}, () => ({ k: 'valid' })).names;
  ok('the names of individuals are collected for the second reader', names.join() === 'socrates', names);

  // ---- faults in a draft
  const good = B.normalize(EX.find((e) => e.key === 'everyday').brief, plan);
  const draft = (edit) => { const d = JSON.parse(JSON.stringify(good)); edit(d.sentences); return d; };
  const hard = (d) => B.problems(d, plan).hard.join(' | ');
  const soft = (d) => B.problems(d, plan).soft.join(' | ');
  ok('a missing line is a fault', /No sentence states claim A2\.H1/.test(hard(draft((s) => s.splice(4, 1)))));
  ok('a sentence that states no line is a fault', /Sentence 1 states no claim/.test(hard(draft((s) => s.unshift({ text: 'Remote work is a hard subject.', says: [] })))));
  ok('an unknown line id counts as stating nothing', B.normalize({ sentences: [{ text: 'A claim', says: ['Z9.P1'] }] }, plan).sentences[0].says.length === 0);
  ok('an added premise blended into another sentence is a fault', /mixes an added claim/.test(hard(draft((s) => { s[3].says.push('A2.H1'); s.splice(4, 1); }))));
  ok('an added premise must say it is assumed', /without saying that the argument assumes it/.test(hard(draft((s) => { s[4].text = 'Everyone employed by any company is at home.'; }))));
  ok('a conclusion merged with one of its reasons is a fault', /together with a claim it follows from/.test(hard(draft((s) => { s[2].says.push('A1.P2'); }))));
  ok('a sentence that opens on a bare pronoun is flagged', /begins with a pronoun/.test(soft(draft((s) => { s[1].text = 'They are not watched at home.'; }))));
  ok('"This" with a noun after it is allowed', !/begins with a pronoun/.test(soft(draft((s) => { s[1].text = 'This rule covers anyone who is at home.'; }))));
  ok('an emphasis word is flagged', /emphasis phrase "Clearly"/.test(soft(draft((s) => { s[0].text = 'Clearly anyone who is not watched does not work.'; }))));
  ok('logic jargon is flagged', /logic term "premise"/.test(soft(draft((s) => { s[0].text = 'The first premise is that anyone who is not watched does not work.'; }))));
  ok('notation is flagged', /logic notation/.test(soft(draft((s) => { s[0].text = 'Watched(x) -> Works(x) holds for everyone.'; }))));
  ok('a dash or a question mark is flagged', /punctuation other than/.test(soft(draft((s) => { s[0].text = 'Anyone who is not watched \u2014 at home or elsewhere \u2014 does not work.'; }))));
  ok('a clock time is not stray punctuation', !/punctuation other than/.test(soft(draft((s) => { s[0].text = 'Anyone who is not watched before 8:30 does not work.'; }))));
  ok('a colon elsewhere is still flagged', /punctuation other than/.test(soft(draft((s) => { s[0].text = 'One rule holds: anyone who is not watched before 8:30 does not work.'; }))));
  ok('a sentence worded like a formula is flagged', /worded like a formula/.test(soft(draft((s) => { s[0].text = 'For every person, if the person is not watched, then the person does not work.'; }))));
  ok('an added premise worded like a formula is flagged too', /Sentence 5 is worded like a formula/.test(soft(draft((s) => { s[4].text = 'The argument assumes that for every company and every person the company employs, the person is at home.'; }))));
  ok('a very long sentence is flagged', /longer than 40 words/.test(soft(draft((s) => { s[0].text = Array(45).fill('word').join(' ') + '.'; }))));
  ok('a conclusion needs a linking word', /Begin it with "So" or "Therefore"/.test(soft(draft((s) => { s[2].text = 'Anyone who is at home does not work.'; }))));
  ok('a conclusion placed before its reasons is flagged', /before a claim it follows from/.test(soft(draft((s) => { s.unshift(s.splice(2, 1)[0]); }))));
  ok('a sentence gets a full stop', B.normalize({ sentences: [{ text: ' Anyone  at home\nis not watched ', says: ['A1.P2'] }] }, plan).sentences[0].text === 'Anyone at home is not watched.');
  const stripped = B.strip(draft((s) => s.unshift({ text: 'Remote work is a hard subject.', says: [] })), plan);
  ok('a sentence that states no line is dropped', stripped.sentences.length === 7 && B.problems(stripped, plan).hard.length === 0);

  // ---- the read-back test
  const blank = draft((s) => s.forEach((x) => { delete x.formula; }));
  ok('a brief with no formulas is reported as unread', (await B.check(plan, blank, logic)).read === false);
  ok('formulas from the second reader are attached by number', B.applyReadback(blank, { formulas: good.sentences.map((s, i) => ({ n: i + 1, formula: '`' + s.formula + '`.' })) }) === 0 && blank.sentences[6].formula === good.sentences[6].formula);
  ok('a reader that skips a sentence leaves it unread', B.applyReadback(JSON.parse(JSON.stringify(blank)), { formulas: [{ n: 1, formula: 'A' }, { n: 99, formula: 'B' }] }) === 6);
  // the prose weakens a premise: "some" where the proof needs "all"
  const weak = draft((s) => { s[1].text = 'Some people who are at home are not watched.'; s[1].formula = 'some x. (AtHome(x) & ~Watched(x))'; });
  const cw = await B.check(plan, weak, logic);
  ok('a weakened sentence is caught by the prover', !cw.valid && cw.steps[0].k === 'invalid' && cw.steps[1].k === 'valid', JSON.stringify(cw));
  // the prose changes the conclusion
  const drift = draft((s) => { s[6].formula = 'some c. (Company(c) & ShouldRecall(c))'; });
  const cd = await B.check(plan, drift, logic);
  ok('a different final conclusion is caught', cd.same !== true, JSON.stringify(cd));
  const garbled = draft((s) => { s[0].formula = 'all x. (Watched(x, x) ->'; });
  ok('a formula that cannot be read fails its step', (await B.check(plan, garbled, logic)).steps[0].k === 'syntax');

  // ---- how it is shown and copied
  ok('a short brief is one paragraph', B.paragraphs(pplan, B.normalize(EX.find((e) => e.key === 'philosophy').brief, pplan)).length === 1);
  ok('a longer brief breaks where the argument moves on', JSON.stringify(B.paragraphs(plan, good)) === '[[0,1,2],[3,4,5,6]]');
  const txt = B.text(plan, good);
  ok('the copied text is prose with no formulas', txt.split('\n\n').length === 2 && !/->|all x\./.test(txt) && /The argument assumes that everyone employed/.test(txt));
  const bare = draft((s) => { s[4].text = 'Everyone employed by any company is at home.'; });
  ok('an added premise is never copied without its mark', /The argument assumes the following: Everyone employed/.test(B.text(plan, bare)));

  // ---- the prompts
  const w = P.brief(B.writerData(plan, null));
  ok('the writer is given the claims, their roles and the house rules', w.startsWith('You are the writing stage') && /"role": "added"/.test(w) && /"follows_from"/.test(w) && P.BRIEF_STYLE.every((r) => w.includes(r)));
  ok('the writer is not shown any formula', !/Watched\(x\)|->/.test(w));
  ok('a rewrite carries the earlier draft and its faults', /previous_attempt/.test(P.brief(B.writerData(plan, { sentences: [], problems: ['x'] }))));
  const rd = P.readback(B.readerData(plan, good));
  ok('the second reader gets the sentences and the dictionary', rd.startsWith('You are the read-back stage') && /"symbol": "ShouldRecall\(c\)"/.test(rd) && /So every company should bring/.test(rd));
  ok('the second reader is not shown the proof', !/all c\. \(Company\(c\) -> ShouldRecall\(c\)\)/.test(rd.split('Formula syntax')[0]));
  ok('the house rules cover the points they must', [/understated/, /One claim per sentence/, /repeat the noun/i, /One name for one thing/, /The argument assumes that/, /Same strength/, /the way a person would say it/].every((re) => re.test(P.BRIEF_STYLE.join('\n'))));
  const cfg = { maxChars: 40000 };
  ok('the site will run the two new stages', !!ask.build({ stage: 'brief', args: [B.writerData(plan, null)] }, cfg).prompt && !!ask.build({ stage: 'readback', args: [B.readerData(plan, good)] }, cfg).prompt);
  ok('and it refuses them without their data', ask.build({ stage: 'brief', args: ['some text that is long enough to pass as a text argument, but is not data'] }, cfg).code === 'bad_request');

  console.log('\n' + n + ' checks' + (process.exitCode ? ', with failures' : ', all passed'));
})();
