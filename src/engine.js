/* Sequitur logic engine.
 * Parser, pretty-printer, modal translation, clausifier, resolution prover,
 * finite model finder (SAT-based) and an independent model evaluator.
 * Runs in a browser, in a Web Worker and in Node.
 */
'use strict';
var SequiturLogic = (function () {

  // =====================================================================
  // 1. Tokenizer and parser
  // =====================================================================
  var KEYWORDS = {
    not: '~', and: '&', or: '|', implies: '->', iff: '<->',
    all: 'all', forall: 'all', every: 'all',
    some: 'ex', exists: 'ex',
    box: '[]', nec: '[]', necessarily: '[]',
    dia: '<>', poss: '<>', possibly: '<>',
    'true': 'top', 'false': 'bot'
  };
  var UNI = {
    '\u00AC': '~', '\u2227': '&', '\u2228': '|', '\u2192': '->', '\u27F6': '->', '\u2283': '->', '\u21D2': '->',
    '\u2194': '<->', '\u2261': '<->', '\u21D4': '<->', '\u2200': 'all', '\u2203': 'ex',
    '\u25A1': '[]', '\u25FB': '[]', '\u25C7': '<>', '\u25CA': '<>', '\u2662': '<>',
    '\u2260': '!=', '\u22A5': 'bot', '\u22A4': 'top'
  };

  function ParseError(message, pos) { this.message = message; this.pos = pos; }

  function tokenize(src) {
    var toks = [], i = 0, n = src.length;
    while (i < n) {
      var c = src[i];
      if (/\s/.test(c)) { i++; continue; }
      var p = i, three = src.substr(i, 3), two = src.substr(i, 2);
      if (three === '<->' || three === '<=>') { toks.push({ k: '<->', p: p }); i += 3; continue; }
      if (two === '->' || two === '=>') { toks.push({ k: '->', p: p }); i += 2; continue; }
      if (two === '[]') { toks.push({ k: '[]', p: p }); i += 2; continue; }
      if (two === '<>') { toks.push({ k: '<>', p: p }); i += 2; continue; }
      if (two === '!=' || two === '/=') { toks.push({ k: '!=', p: p }); i += 2; continue; }
      if (two === '&&') { toks.push({ k: '&', p: p }); i += 2; continue; }
      if (two === '||') { toks.push({ k: '|', p: p }); i += 2; continue; }
      if (two === '==') { toks.push({ k: '=', p: p }); i += 2; continue; }
      if (UNI[c]) { toks.push({ k: UNI[c], p: p }); i++; continue; }
      if ('()~!&|=,.:'.indexOf(c) >= 0) {
        toks.push({ k: c === '!' ? '~' : c, p: p }); i++; continue;
      }
      if (c === '^') { toks.push({ k: '&', p: p }); i++; continue; }
      var m = /^[A-Za-z_][A-Za-z0-9_']*/.exec(src.slice(i));
      if (m) {
        var w = m[0];
        if (Object.prototype.hasOwnProperty.call(KEYWORDS, w)) toks.push({ k: KEYWORDS[w], p: p });
        else toks.push({ k: 'id', v: w, p: p });
        i += w.length; continue;
      }
      throw new ParseError('Unexpected character "' + c + '"', p);
    }
    toks.push({ k: 'eof', p: n });
    return toks;
  }

  function parse(src) {
    if (typeof src !== 'string' || !src.trim()) throw new ParseError('The formula is empty', 0);
    var toks = tokenize(src), pos = 0, scope = [];
    function peek(o) { return toks[pos + (o || 0)]; }
    function next() { return toks[pos++]; }
    function expect(k, what) {
      var t = peek();
      if (t.k !== k) throw new ParseError('Expected ' + (what || '"' + k + '"') + ' here', t.p);
      return next();
    }
    function bound(name) { return scope.indexOf(name) >= 0; }

    function parseIff() {
      var l = parseImp();
      while (peek().k === '<->') { next(); var r = parseImp(); l = { t: 'iff', l: l, r: r }; }
      return l;
    }
    function parseImp() {
      var l = parseOr();
      if (peek().k === '->') { next(); var r = parseImp(); return { t: 'imp', l: l, r: r }; }
      return l;
    }
    function parseOr() {
      var l = parseAnd();
      while (peek().k === '|') { next(); var r = parseAnd(); l = { t: 'or', l: l, r: r }; }
      return l;
    }
    function parseAnd() {
      var l = parseUnary();
      while (peek().k === '&') { next(); var r = parseUnary(); l = { t: 'and', l: l, r: r }; }
      return l;
    }
    function parseUnary() {
      var t = peek();
      if (t.k === '~') { next(); return { t: 'not', f: parseUnary() }; }
      if (t.k === '[]') { next(); return { t: 'box', f: parseUnary() }; }
      if (t.k === '<>') { next(); return { t: 'dia', f: parseUnary() }; }
      if (t.k === 'all' || t.k === 'ex') return parseQuant();
      return parseAtom();
    }
    function parseQuant() {
      var q = next();
      var vars = [];
      var first = expect('id', 'a variable name after the quantifier');
      vars.push(first.v);
      // comma-separated variables
      while (peek().k === ',' && peek(1).k === 'id') { next(); vars.push(next().v); }
      // space-separated variables, only when the run ends in "." or ":"
      var j = 0;
      while (peek(j).k === 'id') j++;
      if (j > 0 && (peek(j).k === '.' || peek(j).k === ':')) {
        while (peek().k === 'id') vars.push(next().v);
      }
      var wide = false;
      if (peek().k === '.' || peek().k === ':') { next(); wide = true; }
      for (var i = 0; i < vars.length; i++) scope.push(vars[i]);
      var body = wide ? parseIff() : parseUnary();
      for (i = 0; i < vars.length; i++) scope.pop();
      for (i = vars.length - 1; i >= 0; i--) body = { t: q.k, v: vars[i], f: body };
      return body;
    }
    function parseTerm() {
      var t = expect('id', 'a term (a name or a variable)');
      if (peek().k === '(') {
        next();
        var args = [];
        if (peek().k !== ')') {
          args.push(parseTerm());
          while (peek().k === ',') { next(); args.push(parseTerm()); }
        }
        expect(')', 'a closing parenthesis');
        return { t: 'fn', n: t.v, args: args };
      }
      if (bound(t.v)) return { t: 'var', n: t.v };
      return { t: 'fn', n: t.v, args: [] };
    }
    function parseAtom() {
      var t = peek();
      if (t.k === 'top') { next(); return { t: 'top' }; }
      if (t.k === 'bot') { next(); return { t: 'bot' }; }
      if (t.k === '(') {
        next();
        var f = parseIff();
        expect(')', 'a closing parenthesis');
        return f;
      }
      if (t.k === 'id') {
        var start = pos;
        var term = parseTerm();
        if (peek().k === '=' || peek().k === '!=') {
          var op = next().k;
          var rhs = parseTerm();
          var eq = { t: 'eq', a: term, b: rhs };
          return op === '=' ? eq : { t: 'not', f: eq };
        }
        // not an equation: re-read as a predicate
        pos = start;
        var name = next();
        if (bound(name.v) && peek().k !== '(') {
          throw new ParseError('"' + name.v + '" is a quantified variable and cannot stand alone as a statement', name.p);
        }
        var args = [];
        if (peek().k === '(') {
          next();
          if (peek().k !== ')') {
            args.push(parseTerm());
            while (peek().k === ',') { next(); args.push(parseTerm()); }
          }
          expect(')', 'a closing parenthesis');
        }
        return { t: 'atom', p: name.v, args: args };
      }
      if (t.k === 'eof') throw new ParseError('The formula ends unexpectedly', t.p);
      throw new ParseError('Unexpected symbol here', t.p);
    }
    var f = parseIff();
    if (peek().k !== 'eof') throw new ParseError('Unexpected extra text after the formula', peek().p);
    return f;
  }

  // =====================================================================
  // 2. Pretty printer
  // =====================================================================
  var PREC = { iff: 1, imp: 2, or: 3, and: 4 };
  var SYM = { iff: ' \u2194 ', imp: ' \u2192 ', or: ' \u2228 ', and: ' \u2227 ' };
  function termStr(t) {
    if (t.t === 'var') return t.n;
    if (!t.args.length) return t.n;
    return t.n + '(' + t.args.map(termStr).join(', ') + ')';
  }
  function pretty(f, parentPrec, side) {
    parentPrec = parentPrec || 0;
    switch (f.t) {
      case 'top': return '\u22A4';
      case 'bot': return '\u22A5';
      case 'atom': return f.args.length ? f.p + '(' + f.args.map(termStr).join(', ') + ')' : f.p;
      case 'eq': {
        var es = termStr(f.a) + ' = ' + termStr(f.b);
        return parentPrec === 9 ? '(' + es + ')' : es;
      }
      case 'not':
        if (f.f.t === 'eq') {
          var ns = termStr(f.f.a) + ' \u2260 ' + termStr(f.f.b);
          return parentPrec === 9 ? '(' + ns + ')' : ns;
        }
        return '\u00AC' + pretty(f.f, 9);
      case 'box': return '\u25A1' + pretty(f.f, 9);
      case 'dia': return '\u25C7' + pretty(f.f, 9);
      case 'all': case 'ex': {
        return (f.t === 'all' ? '\u2200' : '\u2203') + f.v + ' ' + pretty(f.f, 9);
      }
      default: {
        var p = PREC[f.t];
        var mixed = function (child) {
          // parenthesize a conjunction inside a disjunction (and the reverse) for readability
          return (f.t === 'and' && child.t === 'or') || (f.t === 'or' && child.t === 'and');
        };
        var ls, rs;
        var bin = function (child) { return child.t === 'and' || child.t === 'or' || child.t === 'imp' || child.t === 'iff'; };
        if (f.t === 'imp' || f.t === 'iff') { ls = pretty(f.l, bin(f.l) ? 9 : p + 1); rs = pretty(f.r, bin(f.r) ? 9 : p + 1); }
        else { ls = pretty(f.l, mixed(f.l) ? 9 : p); rs = pretty(f.r, mixed(f.r) ? 9 : p + 1); }
        var out = ls + SYM[f.t] + rs;
        return p < parentPrec || parentPrec === 9 ? '(' + out + ')' : out;
      }
    }
  }

  // =====================================================================
  // 3. Signature analysis
  // =====================================================================
  function isModal(f) {
    switch (f.t) {
      case 'box': case 'dia': return true;
      case 'not': case 'all': case 'ex': return isModal(f.f);
      case 'and': case 'or': case 'imp': case 'iff': return isModal(f.l) || isModal(f.r);
      default: return false;
    }
  }
  function usesEquality(f) {
    switch (f.t) {
      case 'eq': return true;
      case 'not': case 'all': case 'ex': case 'box': case 'dia': return usesEquality(f.f);
      case 'and': case 'or': case 'imp': case 'iff': return usesEquality(f.l) || usesEquality(f.r);
      default: return false;
    }
  }
  function hasQuantifier(f) {
    switch (f.t) {
      case 'all': case 'ex': return true;
      case 'not': case 'box': case 'dia': return hasQuantifier(f.f);
      case 'and': case 'or': case 'imp': case 'iff': return hasQuantifier(f.l) || hasQuantifier(f.r);
      default: return false;
    }
  }
  // Collect predicate and function symbols; report clashes.
  function collectSignature(formulas) {
    var preds = {}, fns = {}, errors = [];
    function term(t, idx) {
      if (t.t === 'var') return;
      var k = t.n;
      if (Object.prototype.hasOwnProperty.call(preds, k)) errors.push({ idx: idx, message: '"' + k + '" is used both as a predicate and as a name or function' });
      if (Object.prototype.hasOwnProperty.call(fns, k) && fns[k] !== t.args.length) errors.push({ idx: idx, message: '"' + k + '" is used with ' + fns[k] + ' and with ' + t.args.length + ' arguments' });
      else fns[k] = t.args.length;
      t.args.forEach(function (a) { term(a, idx); });
    }
    function walk(f, idx) {
      switch (f.t) {
        case 'atom':
          if (Object.prototype.hasOwnProperty.call(fns, f.p)) errors.push({ idx: idx, message: '"' + f.p + '" is used both as a predicate and as a name or function' });
          if (Object.prototype.hasOwnProperty.call(preds, f.p) && preds[f.p] !== f.args.length) errors.push({ idx: idx, message: 'The predicate "' + f.p + '" is used with ' + preds[f.p] + ' and with ' + f.args.length + ' arguments' });
          else preds[f.p] = f.args.length;
          f.args.forEach(function (a) { term(a, idx); });
          break;
        case 'eq': term(f.a, idx); term(f.b, idx); break;
        case 'not': case 'all': case 'ex': case 'box': case 'dia': walk(f.f, idx); break;
        case 'and': case 'or': case 'imp': case 'iff': walk(f.l, idx); walk(f.r, idx); break;
      }
    }
    formulas.forEach(function (f, i) { walk(f, i); });
    return { preds: preds, fns: fns, errors: errors };
  }

  // =====================================================================
  // 4. Modal translation into sorted first-order logic
  // =====================================================================
  var SYSTEMS = ['K', 'D', 'T', 'S4', 'S5'];
  function Fresh() { this.n = 0; }
  Fresh.prototype.next = function (prefix) { this.n++; return prefix + this.n; };

  function mk(t, l, r) { return { t: t, l: l, r: r }; }
  function neg(f) { return { t: 'not', f: f }; }

  // Standard (relational) translation. Predicates gain a world argument.
  function translateModal(f, w, system, fresh) {
    switch (f.t) {
      case 'top': case 'bot': return f;
      case 'atom': return { t: 'atom', p: f.p, args: f.args.concat([w]) };
      case 'eq': return f;
      case 'not': return neg(translateModal(f.f, w, system, fresh));
      case 'and': case 'or': case 'imp': case 'iff':
        return mk(f.t, translateModal(f.l, w, system, fresh), translateModal(f.r, w, system, fresh));
      case 'all': case 'ex':
        return { t: f.t, v: f.v, sort: 'I', f: translateModal(f.f, w, system, fresh) };
      case 'box': case 'dia': {
        var vn = fresh.next('$w');
        var v = { t: 'var', n: vn };
        var body = translateModal(f.f, v, system, fresh);
        if (system === 'S5') return { t: f.t === 'box' ? 'all' : 'ex', v: vn, sort: 'W', f: body };
        var acc = { t: 'atom', p: '$R', args: [w, v] };
        return f.t === 'box'
          ? { t: 'all', v: vn, sort: 'W', f: mk('imp', acc, body) }
          : { t: 'ex', v: vn, sort: 'W', f: mk('and', acc, body) };
      }
    }
  }
  function withSort(f) {
    switch (f.t) {
      case 'not': return neg(withSort(f.f));
      case 'and': case 'or': case 'imp': case 'iff': return mk(f.t, withSort(f.l), withSort(f.r));
      case 'all': case 'ex': return { t: f.t, v: f.v, sort: f.sort || 'I', f: withSort(f.f) };
      default: return f;
    }
  }
  function frameAxioms(system) {
    var R = function (a, b) { return { t: 'atom', p: '$R', args: [{ t: 'var', n: a }, { t: 'var', n: b }] }; };
    var all = function (v, f) { return { t: 'all', v: v, sort: 'W', f: f }; };
    var out = [];
    if (system === 'T' || system === 'S4') out.push(all('$a', R('$a', '$a')));
    if (system === 'S4') out.push(all('$a', all('$b', all('$c', mk('imp', mk('and', R('$a', '$b'), R('$b', '$c')), R('$a', '$c'))))));
    if (system === 'D') out.push(all('$a', { t: 'ex', v: '$b', sort: 'W', f: R('$a', '$b') }));
    return out;
  }

  // Build the sorted first-order problem for a given modal system.
  // Returns { premises:[f], axioms:[f], conclusion:f, sig:{preds,fns}, modal }
  function buildProblem(premises, conclusion, system) {
    var all = premises.concat(conclusion ? [conclusion] : []);
    var modal = all.some(isModal);
    var base = collectSignature(all);
    var sig = { preds: {}, fns: {} };
    var k;
    if (!modal) {
      for (k in base.preds) sig.preds[k] = { sorts: rep('I', base.preds[k]) };
      for (k in base.fns) sig.fns[k] = { argSorts: rep('I', base.fns[k]), sort: 'I' };
      return {
        premises: premises.map(withSort), axioms: [],
        conclusion: conclusion ? withSort(conclusion) : null, sig: sig, modal: false
      };
    }
    var fresh = new Fresh();
    var w0 = { t: 'fn', n: '$w0', args: [] };
    for (k in base.preds) sig.preds[k] = { sorts: rep('I', base.preds[k]).concat(['W']), worldly: true };
    for (k in base.fns) sig.fns[k] = { argSorts: rep('I', base.fns[k]), sort: 'I' };
    sig.fns['$w0'] = { argSorts: [], sort: 'W' };
    if (system !== 'S5') sig.preds['$R'] = { sorts: ['W', 'W'] };
    return {
      premises: premises.map(function (f) { return translateModal(f, w0, system, fresh); }),
      axioms: frameAxioms(system),
      conclusion: conclusion ? translateModal(conclusion, w0, system, fresh) : null,
      sig: sig, modal: true
    };
  }
  function rep(x, n) { var a = []; for (var i = 0; i < n; i++) a.push(x); return a; }

  // =====================================================================
  // 5. Clausification
  // =====================================================================
  // Clause-level terms: a variable is a number; a function term is {n, a:[...]}.
  function nnf(f, positive) {
    switch (f.t) {
      case 'top': return { t: positive ? 'top' : 'bot' };
      case 'bot': return { t: positive ? 'bot' : 'top' };
      case 'atom': case 'eq': return positive ? f : neg(f);
      case 'not': return nnf(f.f, !positive);
      case 'and': return mk(positive ? 'and' : 'or', nnf(f.l, positive), nnf(f.r, positive));
      case 'or': return mk(positive ? 'or' : 'and', nnf(f.l, positive), nnf(f.r, positive));
      case 'imp': return mk(positive ? 'or' : 'and', nnf(f.l, !positive), nnf(f.r, positive));
      case 'iff':
        return positive
          ? mk('and', mk('or', nnf(f.l, false), nnf(f.r, true)), mk('or', nnf(f.r, false), nnf(f.l, true)))
          : mk('and', mk('or', nnf(f.l, true), nnf(f.r, true)), mk('or', nnf(f.l, false), nnf(f.r, false)));
      case 'all': return { t: positive ? 'all' : 'ex', v: f.v, sort: f.sort, f: nnf(f.f, positive) };
      case 'ex': return { t: positive ? 'ex' : 'all', v: f.v, sort: f.sort, f: nnf(f.f, positive) };
    }
    throw new Error('nnf: unexpected node ' + f.t);
  }
  function freeVarsTerm(t, acc) {
    if (t.t === 'var') acc[t.n] = true; else t.args.forEach(function (a) { freeVarsTerm(a, acc); });
  }
  function freeVars(f, boundSet, acc) {
    switch (f.t) {
      case 'atom': f.args.forEach(function (a) { var s = {}; freeVarsTerm(a, s); for (var k in s) if (!boundSet[k]) acc[k] = true; }); break;
      case 'eq': [f.a, f.b].forEach(function (a) { var s = {}; freeVarsTerm(a, s); for (var k in s) if (!boundSet[k]) acc[k] = true; }); break;
      case 'not': freeVars(f.f, boundSet, acc); break;
      case 'and': case 'or': case 'imp': case 'iff': freeVars(f.l, boundSet, acc); freeVars(f.r, boundSet, acc); break;
      case 'all': case 'ex': {
        var had = boundSet[f.v]; boundSet[f.v] = true;
        freeVars(f.f, boundSet, acc);
        if (!had) delete boundSet[f.v];
        break;
      }
    }
    return acc;
  }

  // Skolemize an NNF formula and return a quantifier-free matrix over
  // clause-level terms. ctx: { varId, skCount, skolems:{name:{argSorts,sort}} }
  function skolemize(f, env, univ, ctx) {
    // env: name -> clause-level term ; univ: [{name, id, sort}]
    function term(t) {
      if (t.t === 'var') {
        if (!(t.n in env)) throw new Error('unbound variable ' + t.n);
        return env[t.n];
      }
      return { n: t.n, a: t.args.map(term) };
    }
    switch (f.t) {
      case 'top': case 'bot': return f;
      case 'atom': return { t: 'lit', neg: false, p: f.p, a: f.args.map(term) };
      case 'eq': return { t: 'lit', neg: false, p: '=', a: [term(f.a), term(f.b)] };
      case 'not': {
        var inner = f.f;
        if (inner.t === 'atom') return { t: 'lit', neg: true, p: inner.p, a: inner.args.map(term) };
        if (inner.t === 'eq') return { t: 'lit', neg: true, p: '=', a: [term(inner.a), term(inner.b)] };
        throw new Error('skolemize: not in NNF');
      }
      case 'and': case 'or':
        return { t: f.t, l: skolemize(f.l, env, univ, ctx), r: skolemize(f.r, env, univ, ctx) };
      case 'all': {
        var id = ctx.varId++;
        var e2 = Object.create(env); e2[f.v] = id;
        return skolemize(f.f, e2, univ.concat([{ name: f.v, id: id, sort: f.sort }]), ctx);
      }
      case 'ex': {
        // Skolem arguments: universal variables that occur free in this subformula.
        var fv = freeVars(f, {}, {});
        var deps = [];
        for (var i = 0; i < univ.length; i++) {
          // the innermost binding of a name wins
          var u = univ[i];
          if (fv[u.name] && env[u.name] === u.id) deps.push(u);
        }
        var name = '$sk' + (++ctx.skCount);
        ctx.skolems[name] = { argSorts: deps.map(function (d) { return d.sort; }), sort: f.sort };
        var e3 = Object.create(env);
        e3[f.v] = { n: name, a: deps.map(function (d) { return d.id; }) };
        return skolemize(f.f, e3, univ, ctx);
      }
    }
    throw new Error('skolemize: unexpected node ' + f.t);
  }

  var CNF_CAP = 4000;
  function cnf(m) {
    switch (m.t) {
      case 'top': return [];
      case 'bot': return [[]];
      case 'lit': return [[m]];
      case 'and': return cnf(m.l).concat(cnf(m.r));
      case 'or': {
        var a = cnf(m.l), b = cnf(m.r);
        if (a.length * b.length > CNF_CAP) throw new Error('too-complex');
        var out = [];
        for (var i = 0; i < a.length; i++) for (var j = 0; j < b.length; j++) out.push(a[i].concat(b[j]));
        return out;
      }
    }
    throw new Error('cnf: unexpected node ' + m.t);
  }

  // Relativize individual quantifiers with a guard predicate $I.
  function relativize(f) {
    switch (f.t) {
      case 'not': return neg(relativize(f.f));
      case 'and': case 'or': case 'imp': case 'iff': return mk(f.t, relativize(f.l), relativize(f.r));
      case 'all': case 'ex': {
        var body = relativize(f.f);
        if (f.sort !== 'I') return { t: f.t, v: f.v, sort: f.sort, f: body };
        var g = { t: 'atom', p: '$I', args: [{ t: 'var', n: f.v }] };
        return { t: f.t, v: f.v, sort: f.sort, f: f.t === 'all' ? mk('imp', g, body) : mk('and', g, body) };
      }
      default: return f;
    }
  }

  // Turn a sorted first-order problem into labelled clauses.
  // items: [{f, label, goal}]
  function clausify(items, sig, opts) {
    var ctx = { varId: 0, skCount: 0, skolems: {} };
    var clauses = [];
    var guard = !!(opts && opts.guard);
    var work = items.slice();
    if (guard) {
      work = work.map(function (it) { return { f: relativize(it.f), label: it.label, goal: it.goal }; });
      work.push({ f: { t: 'ex', v: '$g', sort: 'W', f: { t: 'atom', p: '$I', args: [{ t: 'var', n: '$g' }] } }, label: null, goal: false });
      for (var k in sig.fns) {
        var fs = sig.fns[k];
        if (fs.sort !== 'I') continue;
        var vars = fs.argSorts.map(function (_, i) { return { t: 'var', n: '$x' + i }; });
        var body = { t: 'atom', p: '$I', args: [{ t: 'fn', n: k, args: vars }] };
        for (var i = vars.length - 1; i >= 0; i--) body = { t: 'all', v: vars[i].n, sort: 'W', f: body };
        work.push({ f: body, label: null, goal: false });
      }
    }
    work.forEach(function (it) {
      ctx.varId = 0;
      var m = skolemize(nnf(it.f, true), Object.create(null), [], ctx);
      var cs = cnf(m);
      cs.forEach(function (lits) { clauses.push({ lits: lits, label: it.label, goal: !!it.goal }); });
    });
    return { clauses: clauses, skolems: ctx.skolems };
  }

  // =====================================================================
  // 6. Terms, unification, matching
  // =====================================================================
  function walkT(t, sub) {
    while (typeof t === 'number' && sub.has(t)) t = sub.get(t);
    return t;
  }
  function occurs(v, t, sub) {
    t = walkT(t, sub);
    if (typeof t === 'number') return t === v;
    for (var i = 0; i < t.a.length; i++) if (occurs(v, t.a[i], sub)) return true;
    return false;
  }
  function unify(s, t, sub) {
    s = walkT(s, sub); t = walkT(t, sub);
    if (typeof s === 'number') {
      if (s === t) return true;
      if (occurs(s, t, sub)) return false;
      sub.set(s, t); return true;
    }
    if (typeof t === 'number') {
      if (occurs(t, s, sub)) return false;
      sub.set(t, s); return true;
    }
    if (s.n !== t.n || s.a.length !== t.a.length) return false;
    for (var i = 0; i < s.a.length; i++) if (!unify(s.a[i], t.a[i], sub)) return false;
    return true;
  }
  function applyT(t, sub) {
    t = walkT(t, sub);
    if (typeof t === 'number') return t;
    if (!t.a.length) return t;
    var a = new Array(t.a.length), changed = false;
    for (var i = 0; i < t.a.length; i++) { a[i] = applyT(t.a[i], sub); if (a[i] !== t.a[i]) changed = true; }
    return changed ? { n: t.n, a: a } : t;
  }
  // Rename variables once (no chasing: a map such as 0 -> 1, 1 -> 0 is fine).
  function renameT(t, map) {
    if (typeof t === 'number') return map.has(t) ? map.get(t) : t;
    if (!t.a.length) return t;
    return { n: t.n, a: t.a.map(function (x) { return renameT(x, map); }) };
  }
  function eqT(s, t) {
    if (typeof s === 'number' || typeof t === 'number') return s === t;
    if (s.n !== t.n || s.a.length !== t.a.length) return false;
    for (var i = 0; i < s.a.length; i++) if (!eqT(s.a[i], t.a[i])) return false;
    return true;
  }
  // One-way matching: variables of the pattern bind, the target is fixed.
  function matchT(p, t, sub) {
    if (typeof p === 'number') {
      if (sub.has(p)) return eqT(sub.get(p), t);
      sub.set(p, t); return true;
    }
    if (typeof t === 'number') return false;
    if (p.n !== t.n || p.a.length !== t.a.length) return false;
    for (var i = 0; i < p.a.length; i++) if (!matchT(p.a[i], t.a[i], sub)) return false;
    return true;
  }
  function offsetT(t, off) {
    if (typeof t === 'number') return t + off;
    if (!t.a.length) return t;
    return { n: t.n, a: t.a.map(function (x) { return offsetT(x, off); }) };
  }
  function sizeT(t) {
    if (typeof t === 'number') return 1;
    var s = 1; for (var i = 0; i < t.a.length; i++) s += sizeT(t.a[i]); return s;
  }
  function strT(t, names) {
    if (typeof t === 'number') {
      if (names) { if (!(t in names.map)) names.map[t] = names.n++; return '_' + names.map[t]; }
      return '_';
    }
    if (!t.a.length) return t.n;
    var parts = []; for (var i = 0; i < t.a.length; i++) parts.push(strT(t.a[i], names));
    return t.n + '(' + parts.join(',') + ')';
  }
  function litShape(l) {
    var parts = []; for (var i = 0; i < l.a.length; i++) parts.push(strT(l.a[i], null));
    return (l.neg ? '-' : '+') + l.p + '(' + parts.join(',') + ')';
  }
  // Canonical form: sorted literals, variables renumbered from 0, plus a key.
  function canonical(lits) {
    var arr = lits.map(function (l) { return { l: l, s: litShape(l) }; });
    arr.sort(function (x, y) { return x.s < y.s ? -1 : x.s > y.s ? 1 : 0; });
    var names = { map: {}, n: 0 };
    var keyParts = [];
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var l = arr[i].l, parts = [];
      for (var j = 0; j < l.a.length; j++) parts.push(strT(l.a[j], names));
      keyParts.push((l.neg ? '-' : '+') + l.p + '(' + parts.join(',') + ')');
    }
    var ren = new Map();
    for (var k in names.map) ren.set(Number(k), names.map[k]);
    for (i = 0; i < arr.length; i++) {
      var l2 = arr[i].l;
      out.push({ neg: l2.neg, p: l2.p, a: l2.a.map(function (t) { return renameT(t, ren); }) });
    }
    return { lits: out, key: keyParts.join('|'), nvars: names.n };
  }
  function clauseWeight(lits) {
    var w = 0;
    for (var i = 0; i < lits.length; i++) { w += 1; for (var j = 0; j < lits[i].a.length; j++) w += sizeT(lits[i].a[j]); }
    return w;
  }
  // Does clause C subsume clause D?  (C theta is a subset of D)
  function subsumes(C, D) {
    if (C.length > D.length) return false;
    function go(i, sub) {
      if (i === C.length) return true;
      var c = C[i];
      for (var j = 0; j < D.length; j++) {
        var d = D[j];
        if (d.neg !== c.neg || d.p !== c.p || d.a.length !== c.a.length) continue;
        var s2 = new Map(sub), ok = true;
        for (var k = 0; k < c.a.length; k++) if (!matchT(c.a[k], d.a[k], s2)) { ok = false; break; }
        if (ok && go(i + 1, s2)) return true;
      }
      return false;
    }
    return go(0, new Map());
  }

  // =====================================================================
  // 7. Resolution prover (given-clause loop)
  // =====================================================================
  function Heap() { this.h = []; }
  Heap.prototype.push = function (x) {
    var h = this.h; h.push(x); var i = h.length - 1;
    while (i > 0) { var p = (i - 1) >> 1; if (h[p].pri <= h[i].pri) break; var t = h[p]; h[p] = h[i]; h[i] = t; i = p; }
  };
  Heap.prototype.pop = function () {
    var h = this.h; if (!h.length) return null;
    var top = h[0], last = h.pop();
    if (h.length) {
      h[0] = last; var i = 0;
      for (;;) {
        var l = 2 * i + 1, r = l + 1, m = i;
        if (l < h.length && h[l].pri < h[m].pri) m = l;
        if (r < h.length && h[r].pri < h[m].pri) m = r;
        if (m === i) break;
        var t = h[m]; h[m] = h[i]; h[i] = t; i = m;
      }
    }
    return top;
  };

  function equalityAxioms(clauses) {
    var preds = {}, fns = {};
    function term(t) { if (typeof t === 'number') return; fns[t.n] = t.a.length; t.a.forEach(term); }
    clauses.forEach(function (c) { c.lits.forEach(function (l) { if (l.p !== '=') preds[l.p] = l.a.length; l.a.forEach(term); }); });
    var out = [];
    var E = function (n, a, b) { return { neg: n, p: '=', a: [a, b] }; };
    out.push([E(false, 0, 0)]);
    out.push([E(true, 0, 1), E(false, 1, 0)]);
    out.push([E(true, 0, 1), E(true, 1, 2), E(false, 0, 2)]);
    var k, i;
    for (k in fns) {
      for (i = 0; i < fns[k]; i++) {
        var a1 = [], a2 = [];
        for (var j = 0; j < fns[k]; j++) { a1.push(j === i ? 100 : j); a2.push(j === i ? 101 : j); }
        out.push([E(true, 100, 101), E(false, { n: k, a: a1 }, { n: k, a: a2 })]);
      }
    }
    for (k in preds) {
      for (i = 0; i < preds[k]; i++) {
        var b1 = [], b2 = [];
        for (var j2 = 0; j2 < preds[k]; j2++) { b1.push(j2 === i ? 100 : j2); b2.push(j2 === i ? 101 : j2); }
        out.push([E(true, 100, 101), { neg: true, p: k, a: b1 }, { neg: false, p: k, a: b2 }]);
      }
    }
    return out.map(function (lits) { return { lits: lits, label: null, goal: false, axiom: 'equality' }; });
  }

  function prove(inputClauses, opts) {
    opts = opts || {};
    var deadline = Date.now() + (opts.timeMs || 2000);
    var maxWeight = opts.maxWeight || 90;
    var maxLits = opts.maxLits || 14;
    var maxClauses = opts.maxClauses || 60000;
    var all = [];            // every kept clause, by id
    var seen = new Set();
    var active = [];
    var index = new Map();   // sign+pred -> [{c, i}]
    var units = new Map();   // sign+pred -> [clause]
    var heap = new Heap();
    var fifo = [], fifoPos = 0;
    var incomplete = false;
    var picks = 0;
    var OFF = 1000000;
    var empty = null;

    function simplify(lits) {
      // remove duplicate literals, reflexive disequalities; detect tautologies
      var out = [];
      for (var i = 0; i < lits.length; i++) {
        var l = lits[i];
        if (l.p === '=' && eqT(l.a[0], l.a[1])) { if (l.neg) continue; return null; }
        var dup = false;
        for (var j = 0; j < out.length; j++) {
          var o = out[j];
          if (o.p === l.p && o.a.length === l.a.length) {
            var same = true;
            for (var k = 0; k < l.a.length; k++) if (!eqT(o.a[k], l.a[k])) { same = false; break; }
            if (same) { if (o.neg === l.neg) { dup = true; break; } return null; }
          }
        }
        if (!dup) out.push(l);
      }
      return out;
    }
    function unitSimplify(lits, parents) {
      // delete literals refuted by a known unit clause
      var changed = true;
      while (changed) {
        changed = false;
        for (var i = 0; i < lits.length; i++) {
          var l = lits[i];
          var list = units.get((l.neg ? '+' : '-') + l.p);
          if (!list) continue;
          for (var u = 0; u < list.length; u++) {
            var ul = list[u].lits[0];
            if (ul.a.length !== l.a.length) continue;
            var sub = new Map(), ok = true;
            for (var k = 0; k < l.a.length; k++) if (!matchT(ul.a[k], l.a[k], sub)) { ok = false; break; }
            if (ok) {
              lits = lits.slice(0, i).concat(lits.slice(i + 1));
              parents.push(list[u].id);
              changed = true; break;
            }
          }
          if (changed) break;
        }
      }
      return lits;
    }
    function add(lits, parents, rule, label, goal, axiom) {
      if (empty) return;
      lits = simplify(lits);
      if (!lits) return;
      parents = parents ? parents.slice() : [];
      lits = unitSimplify(lits, parents);
      if (lits.length > maxLits) { incomplete = true; return; }
      var can = canonical(lits);
      if (seen.has(can.key)) return;
      var w = clauseWeight(can.lits);
      if (w > maxWeight) { incomplete = true; return; }
      // forward subsumption against active clauses and known units
      for (var i = 0; i < active.length; i++) {
        var A = active[i];
        if (A.lits.length <= can.lits.length && subsumes(A.lits, can.lits)) return;
      }
      if (can.lits.length > 1) {
        for (var q = 0; q < can.lits.length; q++) {
          var l = can.lits[q];
          var list = units.get((l.neg ? '-' : '+') + l.p);
          if (!list) continue;
          for (var u = 0; u < list.length; u++) if (subsumes(list[u].lits, [l])) return;
        }
      }
      seen.add(can.key);
      var c = { id: all.length, lits: can.lits, w: w, parents: parents, rule: rule, label: label, goal: !!goal, axiom: axiom || null };
      all.push(c);
      if (!c.lits.length) { empty = c; return; }
      if (c.lits.length === 1) {
        var key = (c.lits[0].neg ? '-' : '+') + c.lits[0].p;
        if (!units.has(key)) units.set(key, []);
        units.get(key).push(c);
      }
      // goal-derived clauses are preferred slightly; equality axioms are penalised
      var pri = c.w * (c.goal ? 0.75 : 1) + (c.axiom ? 4 : 0) + c.lits.length * 0.5;
      heap.push({ pri: pri, c: c });
      fifo.push(c);
      if (all.length > maxClauses) incomplete = true;
    }
    function pick() {
      picks++;
      if (picks % 5 === 0) {
        while (fifoPos < fifo.length) { var c = fifo[fifoPos++]; if (!c.used) { c.used = true; return c; } }
      }
      for (;;) {
        var e = heap.pop();
        if (!e) break;
        if (!e.c.used) { e.c.used = true; return e.c; }
      }
      while (fifoPos < fifo.length) { var c2 = fifo[fifoPos++]; if (!c2.used) { c2.used = true; return c2; } }
      return null;
    }
    function activate(c) {
      active.push(c);
      for (var i = 0; i < c.lits.length; i++) {
        var key = (c.lits[i].neg ? '-' : '+') + c.lits[i].p;
        if (!index.has(key)) index.set(key, []);
        index.get(key).push({ c: c, i: i });
      }
    }
    function resolveWith(G) {
      // factoring
      for (var i = 0; i < G.lits.length; i++) {
        for (var j = i + 1; j < G.lits.length; j++) {
          var a = G.lits[i], b = G.lits[j];
          if (a.neg !== b.neg || a.p !== b.p || a.a.length !== b.a.length) continue;
          var sub = new Map(), ok = true;
          for (var k = 0; k < a.a.length; k++) if (!unify(a.a[k], b.a[k], sub)) { ok = false; break; }
          if (!ok) continue;
          var lits = [];
          for (var q = 0; q < G.lits.length; q++) {
            if (q === j) continue;
            var l = G.lits[q];
            lits.push({ neg: l.neg, p: l.p, a: l.a.map(function (t) { return applyT(t, sub); }) });
          }
          add(lits, [G.id], 'factor', null, G.goal);
          if (empty) return;
        }
      }
      // binary resolution against every active clause (including G itself)
      for (i = 0; i < G.lits.length; i++) {
        var gl = G.lits[i];
        var partners = index.get((gl.neg ? '+' : '-') + gl.p);
        if (!partners) continue;
        for (var pi = 0; pi < partners.length; pi++) {
          var P = partners[pi], pl = P.c.lits[P.i];
          if (pl.a.length !== gl.a.length) continue;
          var sub2 = new Map(), ok2 = true;
          for (var k2 = 0; k2 < gl.a.length; k2++) {
            if (!unify(gl.a[k2], offsetT(pl.a[k2], OFF), sub2)) { ok2 = false; break; }
          }
          if (!ok2) continue;
          var res = [];
          for (var x = 0; x < G.lits.length; x++) {
            if (x === i) continue;
            var l1 = G.lits[x];
            res.push({ neg: l1.neg, p: l1.p, a: l1.a.map(function (t) { return applyT(t, sub2); }) });
          }
          for (var y = 0; y < P.c.lits.length; y++) {
            if (y === P.i) continue;
            var l2 = P.c.lits[y];
            res.push({ neg: l2.neg, p: l2.p, a: l2.a.map(function (t) { return applyT(offsetT(t, OFF), sub2); }) });
          }
          add(res, [G.id, P.c.id], 'resolution', null, G.goal || P.c.goal);
          if (empty) return;
        }
      }
    }

    for (var i0 = 0; i0 < inputClauses.length; i0++) {
      var ic = inputClauses[i0];
      add(ic.lits, [], 'input', ic.label, ic.goal, ic.axiom);
    }
    var steps = 0;
    while (!empty) {
      if ((++steps & 15) === 0 && Date.now() > deadline) return { status: 'timeout', clauses: all.length };
      if (all.length > maxClauses) return { status: 'timeout', clauses: all.length };
      var G = pick();
      if (!G) break;
      // a clause may have become redundant since it was queued
      var redundant = false;
      for (var a0 = 0; a0 < active.length; a0++) {
        if (active[a0].lits.length <= G.lits.length && subsumes(active[a0].lits, G.lits)) { redundant = true; break; }
      }
      if (redundant) continue;
      activate(G);
      resolveWith(G);
    }
    if (empty) {
      // collect the derivation
      var need = new Set(), order = [];
      (function visit(c) {
        if (need.has(c.id)) return;
        need.add(c.id);
        for (var i = 0; i < c.parents.length; i++) visit(all[c.parents[i]]);
        order.push(c);
      })(empty);
      var labels = [];
      var usesGoal = false;
      order.forEach(function (c) {
        if (c.rule === 'input') {
          if (c.label !== null && c.label !== undefined && labels.indexOf(c.label) < 0) labels.push(c.label);
          if (c.goal) usesGoal = true;
        }
      });
      var renum = {};
      order.forEach(function (c, i) { renum[c.id] = i + 1; });
      return {
        status: 'proved', used: labels, usesGoal: usesGoal, clauses: all.length,
        proof: order.map(function (c) {
          return {
            n: renum[c.id], text: clauseText(c.lits), rule: c.rule,
            from: c.parents.map(function (p) { return renum[p]; }),
            label: c.label, goal: c.goal && c.rule === 'input', axiom: c.axiom
          };
        })
      };
    }
    return { status: incomplete ? 'gaveup' : 'saturated', clauses: all.length };
  }

  function clauseText(lits) {
    if (!lits.length) return '\u22A5';
    var names = {}, n = 0;
    var VN = ['x', 'y', 'z', 'u', 'v', 'w'];
    function term(t) {
      if (typeof t === 'number') {
        if (!(t in names)) { names[t] = n < VN.length ? VN[n] : 'x' + n; n++; }
        return names[t];
      }
      var nm = t.n.replace(/^\$sk/, 'sk').replace(/^\$w0$/, 'w0');
      if (!t.a.length) return nm;
      return nm + '(' + t.a.map(term).join(', ') + ')';
    }
    return lits.map(function (l) {
      var pn = l.p === '$R' ? 'R' : l.p === '$I' ? 'Ind' : l.p;
      if (l.p === '=') return term(l.a[0]) + (l.neg ? ' \u2260 ' : ' = ') + term(l.a[1]);
      return (l.neg ? '\u00AC' : '') + pn + (l.a.length ? '(' + l.a.map(term).join(', ') + ')' : '');
    }).join(' \u2228 ');
  }

  // =====================================================================
  // 8. SAT solver (CDCL, MiniSat-style, small)
  // =====================================================================
  function solveSAT(nVars, clauseList, deadline) {
    // literals are non-zero ints; variable v in 1..nVars
    var assigns = new Int8Array(nVars + 1);
    var level = new Int32Array(nVars + 1);
    var reason = new Int32Array(nVars + 1).fill(-1);
    var activity = new Float64Array(nVars + 1);
    var seenA = new Uint8Array(nVars + 1);
    var watches = new Array(2 * nVars + 2);
    for (var i = 0; i < watches.length; i++) watches[i] = [];
    var clauses = [];
    var trail = [], trailLim = [], qhead = 0;
    var inc = 1;
    function widx(l) { return l > 0 ? 2 * l : -2 * l + 1; }
    function val(l) { var a = assigns[l > 0 ? l : -l]; return l > 0 ? a : -a; }
    function enqueue(l, r) {
      var v = l > 0 ? l : -l;
      assigns[v] = l > 0 ? 1 : -1; level[v] = trailLim.length; reason[v] = r; trail.push(l);
    }
    function addClause(c) {
      var idx = clauses.length; clauses.push(c);
      watches[widx(-c[0])].push(idx); watches[widx(-c[1])].push(idx);
      return idx;
    }
    // initial clauses
    for (i = 0; i < clauseList.length; i++) {
      var raw = clauseList[i], c = [], taut = false, seenL = {};
      for (var j = 0; j < raw.length; j++) {
        var l = raw[j];
        if (seenL[-l]) { taut = true; break; }
        if (!seenL[l]) { seenL[l] = true; c.push(l); }
      }
      if (taut) continue;
      if (!c.length) return { sat: false };
      if (c.length === 1) {
        if (val(c[0]) === -1) return { sat: false };
        if (val(c[0]) === 0) enqueue(c[0], -1);
      } else addClause(c);
    }
    function propagate() {
      while (qhead < trail.length) {
        var p = trail[qhead++];
        var ws = watches[widx(p)], keep = [], confl = -1;
        for (var i = 0; i < ws.length; i++) {
          var ci = ws[i];
          if (confl !== -1) { keep.push(ci); continue; }
          var c = clauses[ci];
          if (c[0] === -p) { c[0] = c[1]; c[1] = -p; }
          if (val(c[0]) === 1) { keep.push(ci); continue; }
          var found = false;
          for (var k = 2; k < c.length; k++) {
            if (val(c[k]) !== -1) {
              c[1] = c[k]; c[k] = -p;
              watches[widx(-c[1])].push(ci); found = true; break;
            }
          }
          if (found) continue;
          keep.push(ci);
          if (val(c[0]) === -1) { confl = ci; qhead = trail.length; }
          else enqueue(c[0], ci);
        }
        watches[widx(p)] = keep;
        if (confl !== -1) return confl;
      }
      return -1;
    }
    function bump(v) {
      activity[v] += inc;
      if (activity[v] > 1e100) { for (var i = 1; i <= nVars; i++) activity[i] *= 1e-100; inc *= 1e-100; }
    }
    function analyze(confl) {
      var learnt = [0], counter = 0, p = 0, idx = trail.length - 1, cur = trailLim.length;
      var toClear = [];
      do {
        var c = clauses[confl];
        for (var j = (p === 0 ? 0 : 1); j < c.length; j++) {
          var q = c[j], v = q > 0 ? q : -q;
          if (!seenA[v] && level[v] > 0) {
            seenA[v] = 1; toClear.push(v); bump(v);
            if (level[v] >= cur) counter++; else learnt.push(q);
          }
        }
        while (!seenA[trail[idx] > 0 ? trail[idx] : -trail[idx]]) idx--;
        p = trail[idx]; idx--;
        var pv = p > 0 ? p : -p;
        confl = reason[pv];
        seenA[pv] = 0; counter--;
      } while (counter > 0);
      learnt[0] = -p;
      var bt = 0;
      if (learnt.length > 1) {
        var mi = 1;
        for (var k = 2; k < learnt.length; k++) {
          if (level[Math.abs(learnt[k])] > level[Math.abs(learnt[mi])]) mi = k;
        }
        var t = learnt[1]; learnt[1] = learnt[mi]; learnt[mi] = t;
        bt = level[Math.abs(learnt[1])];
      }
      for (var z = 0; z < toClear.length; z++) seenA[toClear[z]] = 0;
      return { learnt: learnt, bt: bt };
    }
    function cancelUntil(lv) {
      if (trailLim.length <= lv) return;
      var lim = trailLim[lv];
      for (var i = trail.length - 1; i >= lim; i--) {
        var v = Math.abs(trail[i]); assigns[v] = 0; reason[v] = -1;
      }
      trail.length = lim; trailLim.length = lv; qhead = lim;
    }
    if (propagate() !== -1) return { sat: false };
    var conflicts = 0;
    for (;;) {
      var confl = propagate();
      if (confl !== -1) {
        conflicts++;
        if (trailLim.length === 0) return { sat: false };
        var a = analyze(confl);
        cancelUntil(a.bt);
        if (a.learnt.length === 1) enqueue(a.learnt[0], -1);
        else { var ci = addClause(a.learnt); enqueue(a.learnt[0], ci); }
        inc *= 1.05;
        if ((conflicts & 255) === 0 && deadline && Date.now() > deadline) return { timeout: true };
      } else {
        var best = 0, bestA = -1;
        for (var v = 1; v <= nVars; v++) if (assigns[v] === 0 && activity[v] > bestA) { best = v; bestA = activity[v]; }
        if (best === 0) return { sat: true, model: assigns };
        trailLim.push(trail.length);
        enqueue(-best, -1);
        if ((trailLim.length & 1023) === 0 && deadline && Date.now() > deadline) return { timeout: true };
      }
    }
  }

  // =====================================================================
  // 9. Finite model finder
  // =====================================================================
  function tuples(sizes) {
    var out = [[]];
    for (var i = 0; i < sizes.length; i++) {
      var nxt = [];
      for (var j = 0; j < out.length; j++) for (var d = 0; d < sizes[i]; d++) nxt.push(out[j].concat([d]));
      out = nxt;
    }
    return out;
  }

  // Search for a model of all formulas with the given domain sizes.
  function findModelOfSize(formulas, sig, sizes, deadline) {
    var nVars = 1;                         // variable 1 is the constant TRUE
    var cls = [[1]];
    var T = 1, F = -1;
    var atomVars = new Map(), fnVars = new Map(), memo = new Map();
    function atomVar(key) { var v = atomVars.get(key); if (!v) { v = ++nVars; atomVars.set(key, v); } return v; }
    function AND(list) {
      var xs = [], seen = {};
      for (var i = 0; i < list.length; i++) {
        var l = list[i];
        if (l === F) return F;
        if (l === T || seen[l]) continue;
        if (seen[-l]) return F;
        seen[l] = true; xs.push(l);
      }
      if (!xs.length) return T;
      if (xs.length === 1) return xs[0];
      xs.sort(function (a, b) { return a - b; });
      var key = 'A' + xs.join(',');
      var g = memo.get(key);
      if (g) return g;
      g = ++nVars; memo.set(key, g);
      var big = [g];
      for (i = 0; i < xs.length; i++) { cls.push([-g, xs[i]]); big.push(-xs[i]); }
      cls.push(big);
      return g;
    }
    function OR(list) { return -AND(list.map(function (l) { return -l; })); }

    // function graphs: exactly one value per argument tuple
    var fnNames = Object.keys(sig.fns);
    for (var fi = 0; fi < fnNames.length; fi++) {
      var fname = fnNames[fi], fs = sig.fns[fname];
      var argT = tuples(fs.argSorts.map(function (s) { return sizes[s]; }));
      for (var ti = 0; ti < argT.length; ti++) {
        var vars = [];
        for (var e = 0; e < sizes[fs.sort]; e++) {
          var v = ++nVars; fnVars.set(fname + '|' + argT[ti].join(',') + '>' + e, v); vars.push(v);
        }
        cls.push(vars.slice());
        for (var a = 0; a < vars.length; a++) for (var b = a + 1; b < vars.length; b++) cls.push([-vars[a], -vars[b]]);
      }
    }
    function termVals(t, env) {
      if (t.t === 'var') return [[env[t.n], T]];
      var fs = sig.fns[t.n];
      var combos = [[[], []]];
      for (var i = 0; i < t.args.length; i++) {
        var vs = termVals(t.args[i], env), nxt = [];
        for (var c = 0; c < combos.length; c++) for (var j = 0; j < vs.length; j++) {
          nxt.push([combos[c][0].concat([vs[j][0]]), combos[c][1].concat([vs[j][1]])]);
        }
        combos = nxt;
      }
      var byVal = {};
      for (var c2 = 0; c2 < combos.length; c2++) {
        for (var e = 0; e < sizes[fs.sort]; e++) {
          var lit = AND(combos[c2][1].concat([fnVars.get(t.n + '|' + combos[c2][0].join(',') + '>' + e)]));
          if (lit === F) continue;
          (byVal[e] = byVal[e] || []).push(lit);
        }
      }
      var out = [];
      for (var k in byVal) out.push([Number(k), OR(byVal[k])]);
      return out;
    }
    function ground(f, env) {
      switch (f.t) {
        case 'top': return T;
        case 'bot': return F;
        case 'atom': {
          var combos = [[[], []]];
          for (var i = 0; i < f.args.length; i++) {
            var vs = termVals(f.args[i], env), nxt = [];
            for (var c = 0; c < combos.length; c++) for (var j = 0; j < vs.length; j++) {
              nxt.push([combos[c][0].concat([vs[j][0]]), combos[c][1].concat([vs[j][1]])]);
            }
            combos = nxt;
          }
          var alts = [];
          for (var c2 = 0; c2 < combos.length; c2++) {
            alts.push(AND(combos[c2][1].concat([atomVar(f.p + '|' + combos[c2][0].join(','))])));
          }
          return OR(alts);
        }
        case 'eq': {
          var av = termVals(f.a, env), bv = termVals(f.b, env), alts2 = [];
          for (var x = 0; x < av.length; x++) for (var y = 0; y < bv.length; y++) {
            if (av[x][0] === bv[y][0]) alts2.push(AND([av[x][1], bv[y][1]]));
          }
          return OR(alts2);
        }
        case 'not': return -ground(f.f, env);
        case 'and': return AND([ground(f.l, env), ground(f.r, env)]);
        case 'or': return OR([ground(f.l, env), ground(f.r, env)]);
        case 'imp': return OR([-ground(f.l, env), ground(f.r, env)]);
        case 'iff': {
          var l = ground(f.l, env), r = ground(f.r, env);
          return AND([OR([-l, r]), OR([-r, l])]);
        }
        case 'all': case 'ex': {
          var n = sizes[f.sort || 'I'], parts = [];
          var had = Object.prototype.hasOwnProperty.call(env, f.v), old = env[f.v];
          for (var d = 0; d < n; d++) { env[f.v] = d; parts.push(ground(f.f, env)); }
          if (had) env[f.v] = old; else delete env[f.v];
          return f.t === 'all' ? AND(parts) : OR(parts);
        }
      }
      throw new Error('ground: unexpected node ' + f.t);
    }
    for (var q = 0; q < formulas.length; q++) {
      var lit = ground(formulas[q], {});
      if (lit === F) return { sat: false };
      if (lit !== T) cls.push([lit]);
      if (deadline && Date.now() > deadline) return { timeout: true };
      if (cls.length > 400000) return { timeout: true };
    }
    var res = solveSAT(nVars, cls, deadline);
    if (res.timeout) return { timeout: true };
    if (!res.sat) return { sat: false };
    var model = { sizes: sizes, preds: {}, fns: {} };
    atomVars.forEach(function (v, key) { if (res.model[v] === 1) model.preds[key] = true; });
    fnVars.forEach(function (v, key) {
      if (res.model[v] === 1) { var k = key.split('>'); model.fns[k[0]] = Number(k[1]); }
    });
    return { sat: true, model: model };
  }

  // Independent evaluator: is the formula true in the model?
  function evalTerm(t, model, env) {
    if (t.t === 'var') return env[t.n];
    var args = t.args.map(function (a) { return evalTerm(a, model, env); });
    return model.fns[t.n + '|' + args.join(',')];
  }
  function evaluate(f, model, env) {
    env = env || {};
    switch (f.t) {
      case 'top': return true;
      case 'bot': return false;
      case 'atom': return !!model.preds[f.p + '|' + f.args.map(function (a) { return evalTerm(a, model, env); }).join(',')];
      case 'eq': return evalTerm(f.a, model, env) === evalTerm(f.b, model, env);
      case 'not': return !evaluate(f.f, model, env);
      case 'and': return evaluate(f.l, model, env) && evaluate(f.r, model, env);
      case 'or': return evaluate(f.l, model, env) || evaluate(f.r, model, env);
      case 'imp': return !evaluate(f.l, model, env) || evaluate(f.r, model, env);
      case 'iff': return evaluate(f.l, model, env) === evaluate(f.r, model, env);
      case 'all': case 'ex': {
        var n = model.sizes[f.sort || 'I'];
        var had = Object.prototype.hasOwnProperty.call(env, f.v), old = env[f.v], res = f.t === 'all';
        for (var d = 0; d < n; d++) {
          env[f.v] = d;
          var v = evaluate(f.f, model, env);
          if (f.t === 'all' && !v) { res = false; break; }
          if (f.t === 'ex' && v) { res = true; break; }
        }
        if (had) env[f.v] = old; else delete env[f.v];
        return res;
      }
    }
    throw new Error('evaluate: unexpected node ' + f.t);
  }

  function sizeSchedule(problemSorts, maxI, maxW) {
    var out = [];
    if (!problemSorts.W) { for (var n = 1; n <= maxI; n++) out.push({ I: n, W: 1 }); return out; }
    if (!problemSorts.I) { for (var m = 1; m <= maxW; m++) out.push({ I: 1, W: m }); return out; }
    for (var total = 2; total <= maxI + maxW; total++) {
      for (var w = 1; w < total; w++) {
        var i = total - w;
        if (i <= maxI && w <= maxW) out.push({ I: i, W: w });
      }
    }
    return out;
  }
  function sortsUsed(formulas, sig) {
    var used = { I: false, W: false };
    function walk(f) {
      switch (f.t) {
        case 'all': case 'ex': used[f.sort || 'I'] = true; walk(f.f); break;
        case 'not': walk(f.f); break;
        case 'and': case 'or': case 'imp': case 'iff': walk(f.l); walk(f.r); break;
      }
    }
    formulas.forEach(walk);
    for (var k in sig.fns) used[sig.fns[k].sort] = true;
    for (k in sig.preds) sig.preds[k].sorts.forEach(function (s) { used[s] = true; });
    return used;
  }

  // Try increasing sizes. Returns {found, model} | {found:false, exhausted:[sizes tried], timeout}
  function findModel(formulas, sig, opts) {
    opts = opts || {};
    var deadline = Date.now() + (opts.timeMs || 500);
    var used = sortsUsed(formulas, sig);
    var sched = opts.schedule || sizeSchedule(used, opts.maxI || 3, opts.maxW || 3);
    var tried = [];
    for (var i = 0; i < sched.length; i++) {
      if (Date.now() > deadline) return { found: false, tried: tried, timeout: true };
      var r;
      try { r = findModelOfSize(formulas, sig, sched[i], deadline); }
      catch (e) { return { found: false, tried: tried, timeout: true, error: String(e && e.message || e) }; }
      if (r.timeout) return { found: false, tried: tried, timeout: true };
      if (r.sat) {
        // verify with the independent evaluator before trusting the model
        var ok = true;
        for (var j = 0; j < formulas.length; j++) if (!evaluate(formulas[j], r.model, {})) { ok = false; break; }
        if (!ok) return { found: false, tried: tried, error: 'model failed independent verification' };
        return { found: true, model: r.model, sizes: sched[i] };
      }
      tried.push(sched[i]);
    }
    return { found: false, tried: tried, timeout: false, schedule: sched };
  }

  // Describe a model in plain terms.
  function describeModel(model, sig, modal) {
    var nI = model.sizes.I, nW = model.sizes.W;
    var indNames = [], k;
    for (var i = 0; i < nI; i++) indNames.push(null);
    var constants = [];
    for (k in sig.fns) {
      var fs = sig.fns[k];
      if (fs.argSorts.length === 0 && fs.sort === 'I') {
        var v = model.fns[k + '|'];
        constants.push({ name: k, value: v });
        if (indNames[v] === null) indNames[v] = k;
      }
    }
    var anon = 0;
    for (i = 0; i < nI; i++) if (indNames[i] === null) indNames[i] = 'thing ' + String.fromCharCode(97 + anon++);
    var w0 = modal ? model.fns['$w0|'] : 0;
    var worldNames = [];
    var other = 1;
    for (i = 0; i < nW; i++) worldNames.push(i === w0 ? 'w0' : 'w' + other++);
    var out = { individuals: null, worlds: null, access: null, constants: [], functions: [], facts: [], lines: [] };
    var hasInd = false;
    for (k in sig.preds) if (sig.preds[k].sorts.indexOf('I') >= 0) hasInd = true;
    for (k in sig.fns) if (sig.fns[k].sort === 'I') hasInd = true;
    if (hasInd) {
      out.individuals = indNames.slice();
      constants.forEach(function (c) {
        if (indNames[c.value] !== c.name) out.constants.push({ name: c.name, denotes: indNames[c.value] });
      });
    }
    if (modal) {
      out.worlds = worldNames.slice().sort(function (a, b) { return (a === 'w0' ? -1 : 0) - (b === 'w0' ? -1 : 0) || (a < b ? -1 : a > b ? 1 : 0); });
      if (sig.preds['$R']) {
        out.access = [];
        for (var a = 0; a < nW; a++) for (var b = 0; b < nW; b++) {
          if (model.preds['$R|' + a + ',' + b]) out.access.push([worldNames[a], worldNames[b]]);
        }
      }
    }
    for (k in sig.fns) {
      var f2 = sig.fns[k];
      if (f2.argSorts.length === 0 || k.charAt(0) === '$') continue;
      var rows = tuples(f2.argSorts.map(function (s) { return model.sizes[s]; })).map(function (t) {
        return { args: t.map(function (d) { return indNames[d]; }), value: indNames[model.fns[k + '|' + t.join(',')]] };
      });
      out.functions.push({ name: k, rows: rows });
    }
    var predNames = Object.keys(sig.preds).filter(function (p) { return p.charAt(0) !== '$'; }).sort();
    // list the actual world first
    var worldOrder = worldNames.map(function (_, i) { return i; }).sort(function (a, b) { return (a === w0 ? -1 : 0) - (b === w0 ? -1 : 0) || a - b; });
    var worldsToShow = modal ? worldOrder : [0];
    worldsToShow.forEach(function (w) {
      predNames.forEach(function (p) {
        var ps = sig.preds[p];
        var indArity = ps.sorts.filter(function (s) { return s === 'I'; }).length;
        var ts = tuples(rep(nI, indArity));
        var trueOf = [];
        ts.forEach(function (t) {
          var key = p + '|' + t.concat(ps.worldly ? [w] : []).join(',');
          if (model.preds[key]) trueOf.push(t.map(function (d) { return indNames[d]; }));
        });
        out.facts.push({
          world: modal ? worldNames[w] : null, pred: p, arity: indArity,
          value: indArity === 0 ? trueOf.length > 0 : null, trueOf: indArity === 0 ? null : trueOf
        });
      });
    });
    // plain-language lines
    if (out.individuals) out.lines.push('Things that exist: ' + out.individuals.join(', ') + '.');
    out.constants.forEach(function (c) { out.lines.push('"' + c.name + '" names the same thing as ' + c.denotes + '.'); });
    if (out.worlds) {
      out.lines.push('Possible worlds: ' + out.worlds.join(', ') + '. The actual world is w0.');
      if (out.access) {
        out.lines.push(out.access.length
          ? 'Which worlds can see which: ' + out.access.map(function (p) { return p[0] + ' \u2192 ' + p[1]; }).join(', ') + '.'
          : 'No world can see any world.');
      }
    }
    out.functions.forEach(function (fn) {
      fn.rows.forEach(function (r) { out.lines.push(fn.name + '(' + r.args.join(', ') + ') is ' + r.value + '.'); });
    });
    var groups = {}, order = [];
    out.facts.forEach(function (ft) {
      var w = ft.world || '';
      if (!groups[w]) { groups[w] = { t: [], f: [], holds: [], empty: [] }; order.push(w); }
      if (ft.arity === 0) (ft.value ? groups[w].t : groups[w].f).push(ft.pred);
      else if (!ft.trueOf.length) groups[w].empty.push(ft.pred);
      else groups[w].holds.push(ft.pred + ' holds of ' + ft.trueOf.map(function (t) { return t.length === 1 ? t[0] : '(' + t.join(', ') + ')'; }).join(' and of '));
    });
    order.forEach(function (w) {
      var g = groups[w], where = w ? 'At ' + w + ': ' : '';
      if (g.t.length) out.lines.push(where + 'True: ' + g.t.join(', ') + '.');
      if (g.f.length) out.lines.push(where + 'False: ' + g.f.join(', ') + '.');
      g.holds.forEach(function (h) { out.lines.push(where + h + '.'); });
      if (g.empty.length) out.lines.push(where + 'Nothing has ' + (g.empty.length === 1 ? 'this property' : 'these properties') + ': ' + g.empty.join(', ') + '.');
    });
    return out;
  }

  // =====================================================================
  // 10. Deciding entailment
  // =====================================================================
  // Is the Skolemized problem function-free (the decidable Bernays-Schoenfinkel class)?
  function eprBound(formulas, sig) {
    var ctx = { varId: 0, skCount: 0, skolems: {} };
    try { formulas.forEach(function (f) { ctx.varId = 0; skolemize(nnf(f, true), Object.create(null), [], ctx); }); }
    catch (e) { return null; }
    var counts = { I: 0, W: 0 }, k;
    for (k in sig.fns) { if (sig.fns[k].argSorts.length > 0) return null; counts[sig.fns[k].sort]++; }
    for (k in ctx.skolems) { if (ctx.skolems[k].argSorts.length > 0) return null; counts[ctx.skolems[k].sort || 'I']++; }
    return { I: Math.max(1, counts.I), W: Math.max(1, counts.W) };
  }

  // Core: do the premises entail the conclusion? All arguments are sorted FOL.
  // labelled: [{f, label}] ; axioms: [f] ; conclusion: f or null (null = test consistency)
  function entails(labelled, axioms, conclusion, sig, opts) {
    opts = opts || {};
    var budget = opts.timeMs || 3000;
    var t0 = Date.now();
    var negC = conclusion ? neg(conclusion) : null;
    var formulas = labelled.map(function (x) { return x.f; }).concat(axioms).concat(negC ? [negC] : []);
    var eqUsed = formulas.some(usesEquality);
    var modal = !!sig.fns['$w0'];
    var bound = eprBound(formulas, sig);
    var used = sortsUsed(formulas, sig);

    // (a) quick search for a countermodel
    var sched = null;
    if (bound && bound.I * bound.W <= 36 && bound.I <= 6 && bound.W <= 6) {
      sched = [];
      var all = sizeSchedule({ I: true, W: true }, bound.I, bound.W);
      if (!used.W) all = sizeSchedule({ I: true, W: false }, bound.I, 1);
      else if (!used.I) all = sizeSchedule({ I: false, W: true }, 1, bound.W);
      sched = all;
    }
    var m = findModel(formulas, sig, { timeMs: Math.min(budget * 0.3, 1500), schedule: sched || undefined, maxI: 3, maxW: 3 });
    if (m.found) return { result: 'no', model: m.model, method: 'countermodel', ms: Date.now() - t0 };
    if (sched && !m.timeout && !m.error && m.tried.length === sched.length) {
      return { result: 'yes', method: 'exhaustive', used: null, ms: Date.now() - t0, sizesChecked: sched.length };
    }

    // (b) resolution
    var items = labelled.map(function (x) { return { f: x.f, label: x.label, goal: false }; })
      .concat(axioms.map(function (f) { return { f: f, label: null, goal: false }; }));
    if (negC) items.push({ f: negC, label: null, goal: true });
    var cl;
    var clausifyError = null;
    try { cl = clausify(items, sig, { guard: modal && eqUsed }); }
    catch (e) { cl = null; clausifyError = String(e && e.message || e); }
    if (cl) {
      var clauses = cl.clauses;
      if (eqUsed) clauses = clauses.concat(equalityAxioms(clauses));
      var r = prove(clauses, { timeMs: Math.max(200, budget * 0.5) });
      if (r.status === 'proved') {
        return { result: 'yes', method: 'resolution', used: r.used, usesGoal: r.usesGoal, proof: r.proof, ms: Date.now() - t0 };
      }
      if (r.status === 'saturated') {
        return { result: 'no', model: null, method: 'saturation', ms: Date.now() - t0 };
      }
    }
    // (c) a longer countermodel search
    var left = budget - (Date.now() - t0);
    if (left > 150) {
      var m2 = findModel(formulas, sig, { timeMs: left, maxI: 5, maxW: 4 });
      if (m2.found) return { result: 'no', model: m2.model, method: 'countermodel', ms: Date.now() - t0 };
    }
    return { result: 'unknown', ms: Date.now() - t0, note: clausifyError };
  }

  // =====================================================================
  // 11. Public API
  // =====================================================================
  function parseAll(list) {
    // list: [{id, formula}] -> {ok, parsed:[{id, ast, text}], errors:[{id, message, pos}]}
    var parsed = [], errors = [];
    list.forEach(function (it) {
      try {
        var ast = parse(it.formula);
        parsed.push({ id: it.id, ast: ast, text: pretty(ast) });
      } catch (e) {
        if (e instanceof ParseError) errors.push({ id: it.id, message: e.message, pos: e.pos });
        else errors.push({ id: it.id, message: String(e && e.message || e), pos: 0 });
      }
    });
    return { ok: !errors.length, parsed: parsed, errors: errors };
  }

  function runSystem(premAsts, concAst, system, opts) {
    var prob = buildProblem(premAsts.map(function (p) { return p.ast; }), concAst, system);
    var labelled = prob.premises.map(function (f, i) { return { f: f, label: premAsts[i].id }; });
    var r = entails(labelled, prob.axioms, prob.conclusion, prob.sig, opts);
    var out = { verdict: r.result === 'yes' ? 'valid' : r.result === 'no' ? 'invalid' : 'unknown', method: r.method, ms: r.ms };
    if (r.result === 'yes') { out.used = r.used; out.proof = r.proof || null; out.usesGoal = r.usesGoal; }
    if (r.result === 'no' && r.model) out.countermodel = describeModel(r.model, prob.sig, prob.modal);
    return { out: out, prob: prob, labelled: labelled };
  }

  /* Check an argument.
   * input: { premises:[{id, formula}], conclusion: formula, system?: 'K'|'D'|'T'|'S4'|'S5', timeMs? }
   */
  function checkArgument(input) {
    var res = { ok: true, errors: [], pretty: {}, modal: false };
    var items = (input.premises || []).map(function (p) { return { id: p.id, formula: p.formula }; });
    items.push({ id: '__conclusion__', formula: input.conclusion });
    var pa = parseAll(items);
    pa.parsed.forEach(function (p) { res.pretty[p.id] = p.text; });
    if (!pa.ok) { res.ok = false; res.errors = pa.errors; return res; }
    var asts = pa.parsed.filter(function (p) { return p.id !== '__conclusion__'; });
    var conc = pa.parsed.filter(function (p) { return p.id === '__conclusion__'; })[0].ast;
    var sigCheck = collectSignature(asts.map(function (a) { return a.ast; }).concat([conc]));
    if (sigCheck.errors.length) {
      res.ok = false;
      res.errors = sigCheck.errors.map(function (e) {
        return { id: e.idx < asts.length ? asts[e.idx].id : '__conclusion__', message: e.message, pos: 0 };
      });
      return res;
    }
    var loose = [];
    pa.parsed.forEach(function (p) {
      var found = {};
      (function walk(f) {
        switch (f.t) {
          case 'atom': f.args.forEach(term); break;
          case 'eq': term(f.a); term(f.b); break;
          case 'not': case 'all': case 'ex': case 'box': case 'dia': walk(f.f); break;
          case 'and': case 'or': case 'imp': case 'iff': walk(f.l); walk(f.r); break;
        }
        function term(t) {
          if (t.t !== 'fn') return;
          if (!t.args.length && /^[u-z]\d*$/.test(t.n)) found[t.n] = true;
          t.args.forEach(term);
        }
      })(p.ast);
      var names = Object.keys(found);
      if (names.length) loose.push({ id: p.id, message: 'The variable "' + names[0] + '" is not bound by a quantifier. Write "all ' + names[0] + '. (...)" or "some ' + names[0] + '. (...)" around the part that uses it, or replace it with a name', pos: 0 });
    });
    if (loose.length) { res.ok = false; res.errors = loose; return res; }
    var modal = asts.some(function (a) { return isModal(a.ast); }) || isModal(conc);
    res.modal = modal;
    var system = modal ? (SYSTEMS.indexOf(input.system) >= 0 ? input.system : 'S5') : null;
    res.system = system;
    var budget = input.timeMs || 3000;
    var main = runSystem(asts, conc, system || 'S5', { timeMs: budget });
    res.verdict = main.out.verdict;
    res.method = main.out.method;
    res.proof = main.out.proof || null;
    res.countermodel = main.out.countermodel || null;
    res.ms = main.out.ms;

    // consistency of the premises on their own
    res.premisesConsistent = null;
    if (asts.length) {
      var cons = entails(main.labelled, main.prob.axioms, null, main.prob.sig, { timeMs: Math.min(budget, 1500) });
      // "entails nothing" call: result 'no' means a model exists (consistent); 'yes' means contradiction
      if (cons.result === 'no') res.premisesConsistent = true;
      else if (cons.result === 'yes') { res.premisesConsistent = false; res.inconsistentCore = cons.used || null; }
    }

    // which premises are needed
    res.needed = null; res.idle = null;
    if (res.verdict === 'valid') {
      var ids = asts.map(function (a) { return a.id; });
      var keep = main.out.used && main.out.method === 'resolution' ? ids.filter(function (id) { return main.out.used.indexOf(id) >= 0; }) : ids.slice();
      var deadline = Date.now() + Math.min(budget, 2500);
      for (var i = 0; i < keep.length && Date.now() < deadline;) {
        var trial = keep.filter(function (_, j) { return j !== i; });
        var sub = asts.filter(function (a) { return trial.indexOf(a.id) >= 0; });
        var rr = runSystem(sub, conc, system || 'S5', { timeMs: 600 });
        if (rr.out.verdict === 'valid') keep = trial; else i++;
      }
      res.needed = keep;
      res.idle = ids.filter(function (id) { return keep.indexOf(id) < 0; });
    }

    // modal arguments: how does the verdict depend on the modal system?
    if (modal) {
      res.systems = {};
      SYSTEMS.forEach(function (s) {
        if (s === system) { res.systems[s] = res.verdict; return; }
        var o = runSystem(asts, conc, s, { timeMs: Math.min(budget, 1500) }).out;
        res.systems[s] = o.verdict;
      });
    }
    return res;
  }

  /* Does a set of formulas entail a formula?  Small helper for extra checks.
   * input: { premises:[formula strings], conclusion: formula string, system? }
   * returns 'valid' | 'invalid' | 'unknown' | 'error'
   */
  function quickEntails(input) {
    try {
      var asts = input.premises.map(function (s, i) { return { id: 'p' + i, ast: parse(s) }; });
      var conc = parse(input.conclusion);
      if (collectSignature(asts.map(function (a) { return a.ast; }).concat([conc])).errors.length) return 'error';
      return runSystem(asts, conc, input.system || 'S5', { timeMs: input.timeMs || 1200 }).out.verdict;
    } catch (e) { return 'error'; }
  }

  /* Checks that concern supplied (hidden) premises.
   * input: { premises:[{id,formula}], bridges:[{id,formula}], conclusion, system }
   */
  function checkBridges(input) {
    var out = { bridges: {} };
    var stated = input.premises.map(function (p) { return p.formula; });
    var bridges = input.bridges.map(function (b) { return b.formula; });
    var sys = input.system;
    // do the supplied premises alone give the conclusion?
    out.bridgesAloneEntail = bridges.length ? quickEntails({ premises: bridges, conclusion: input.conclusion, system: sys }) : 'invalid';
    // is the whole set consistent?
    var all = stated.concat(bridges);
    var inc = quickEntails({ premises: all, conclusion: 'false', system: sys });
    out.consistentWithBridges = inc === 'invalid' ? true : inc === 'valid' ? false : null;
    // per bridge: is it needed, redundant, question-begging, or unavoidable?
    input.bridges.forEach(function (b, i) {
      var others = stated.concat(bridges.filter(function (_, j) { return j !== i; }));
      var info = {};
      info.needed = quickEntails({ premises: others, conclusion: input.conclusion, system: sys }) !== 'valid';
      info.followsFromStated = quickEntails({ premises: stated, conclusion: b.formula, system: sys }) === 'valid';
      info.aloneEntails = quickEntails({ premises: [b.formula], conclusion: input.conclusion, system: sys }) === 'valid';
      // forced: anyone who accepts the stated premises and the conclusion is already committed to it
      info.forced = quickEntails({ premises: stated.concat([input.conclusion]), conclusion: b.formula, system: sys }) === 'valid';
      out.bridges[b.id] = info;
    });
    return out;
  }

  /* Checks for an argument that was written to support a thesis, where every premise is the writer's choice.
   * input: { premises:[{id,formula}], conclusion, system }
   * returns what checkArgument returns, plus
   *   alone:      premises that give the conclusion by themselves
   *   restates:   premises that say exactly what the conclusion says
   *   connective: premises that say no more than "if the other premises hold, then the conclusion holds"
   *   hollow:     "all x" premises whose "if" part does not mention x, so they are general in form only
   */
  function checkBuilt(input) {
    var res = checkArgument(input);
    res.alone = []; res.restates = []; res.connective = []; res.hollow = [];
    if (res.ok === false || res.verdict !== 'valid') return res;
    // a "principle" whose variable does not appear in its "if" part is general in form only
    input.premises.forEach(function (p) {
      try {
        var f = parse(p.formula), vars = [];
        while (f.t === 'all') { vars.push(f.v); f = f.f; }
        if (!vars.length || f.t !== 'imp') return;
        var seen = {};
        (function walk(g) {
          switch (g.t) {
            case 'atom': g.args.forEach(term); break;
            case 'eq': term(g.a); term(g.b); break;
            case 'not': case 'all': case 'ex': case 'box': case 'dia': walk(g.f); break;
            case 'and': case 'or': case 'imp': case 'iff': walk(g.l); walk(g.r); break;
          }
          function term(t) { if (t.t === 'var') seen[t.n] = true; else if (t.args) t.args.forEach(term); }
        })(f.l);
        if (vars.some(function (v) { return !seen[v]; })) res.hollow.push(p.id);
      } catch (e) { /* a formula that does not parse was reported above */ }
    });
    var sys = input.system, ps = input.premises, conc = input.conclusion;
    ps.forEach(function (p, i) {
      if (quickEntails({ premises: [p.formula], conclusion: conc, system: sys, timeMs: 700 }) === 'valid') {
        res.alone.push(p.id);
        if (quickEntails({ premises: [conc], conclusion: p.formula, system: sys, timeMs: 700 }) === 'valid') res.restates.push(p.id);
        return;
      }
      var others = ps.filter(function (_, j) { return j !== i; }).map(function (q) { return '(' + q.formula + ')'; });
      if (!others.length) return;
      var weakest = '(' + others.join(' & ') + ') -> (' + conc + ')';
      if (quickEntails({ premises: [weakest], conclusion: p.formula, system: sys, timeMs: 700 }) === 'valid') res.connective.push(p.id);
    });
    return res;
  }

  /* Where do an argument for a thesis and an argument against it collide?
   * input: { pro:[{id,formula}], con:[{id,formula}], system }
   * One side proves the thesis and the other proves its denial, so their premises cannot all be true.
   * returns {
   *   together:    'valid' when the two sets of premises contradict each other (the expected case),
   *   clashes:     [[proId, conId]] pairs of lines that contradict each other directly,
   *   proRuledOut: lines of the case for that the whole case against rules out,
   *   conRuledOut: lines of the case against that the whole case for rules out,
   *   core:        a smallest set of lines, found by deletion, that cannot all be true }
   */
  function findCruxes(input) {
    var sys = input.system, pro = input.pro || [], con = input.con || [];
    var fs = function (xs) { return xs.map(function (x) { return x.formula; }); };
    var contradictory = function (set) { return quickEntails({ premises: set, conclusion: 'false', system: sys, timeMs: 600 }) === 'valid'; };
    var out = { together: null, clashes: [], proRuledOut: [], conRuledOut: [], core: null };
    out.together = quickEntails({ premises: fs(pro).concat(fs(con)), conclusion: 'false', system: sys, timeMs: 1500 });
    if (out.together !== 'valid') return out;
    pro.forEach(function (a) { con.forEach(function (b) { if (contradictory([a.formula, b.formula])) out.clashes.push([a.id, b.id]); }); });
    pro.forEach(function (a) { if (contradictory(fs(con).concat([a.formula]))) out.proRuledOut.push(a.id); });
    con.forEach(function (b) { if (contradictory(fs(pro).concat([b.formula]))) out.conRuledOut.push(b.id); });
    var keep = pro.concat(con);
    for (var i = 0; i < keep.length;) {
      var trial = keep.filter(function (_, j) { return j !== i; });
      if (contradictory(fs(trial))) keep = trial; else i++;
    }
    out.core = keep.map(function (x) { return x.id; });
    return out;
  }

  function prettyOrError(src) {
    try { return { ok: true, text: pretty(parse(src)) }; }
    catch (e) { return { ok: false, message: e.message || String(e), pos: e.pos || 0 }; }
  }

  return {
    parse: parse, pretty: pretty, prettyOrError: prettyOrError,
    checkArgument: checkArgument, checkBridges: checkBridges, quickEntails: quickEntails,
    checkBuilt: checkBuilt, findCruxes: findCruxes,
    SYSTEMS: SYSTEMS,
    _internal: { solveSAT: solveSAT, prove: prove, clausify: clausify, buildProblem: buildProblem, findModel: findModel, entails: entails, evaluate: evaluate }
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = SequiturLogic;
