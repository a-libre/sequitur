'use strict';
/* Reads { formal } on standard input, as a model returned it for the "formal" stage,
 * and reports what the prover makes of each argument. Used by the model screen. */
const L = require('../src/engine.js');
const clean = (s) => String(s == null ? '' : s).trim().replace(/^`+|`+$/g, '').replace(/^\$+|\$+$/g, '').replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'").trim().replace(/[.;]\s*$/, '');
const LOGICS = ['classical', 'K', 'D', 'T', 'S4', 'S5'];
let raw = '';
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  const formal = JSON.parse(raw).formal || {};
  const out = (Array.isArray(formal.arguments) ? formal.arguments : []).slice(0, 4).map((a) => {
    const premises = (Array.isArray(a.premises) ? a.premises : []).filter((p) => p && p.formula).slice(0, 14).map((p, i) => ({ id: 'P' + (i + 1), formula: clean(p.formula) }));
    const conclusion = clean(a.conclusion && a.conclusion.formula);
    const logic = LOGICS.includes(a.logic) ? a.logic : 'classical';
    let res;
    try { res = L.checkArgument({ premises, conclusion, system: logic !== 'classical' ? logic : 'S5', timeMs: 8000 }); } catch (e) { res = { ok: false, errors: [{ id: '?', message: String(e.message || e) }] }; }
    return { id: a.id, logic, premises: premises.map((p) => p.formula), conclusion, ok: res.ok, verdict: res.ok ? res.verdict : 'syntax', modal: !!res.modal, systems: res.systems || null,
      errors: (res.errors || []).map((e) => e.id + ': ' + e.message), consistent: res.premisesConsistent, idle: res.idle || [] };
  });
  console.log(JSON.stringify(out));
});
