#!/usr/bin/env python3
"""End-to-end tests of build mode in a real browser, in both forms of the page.

The Claude form (dist/artifact.html) runs with a scripted window.claude.
The hosted form (public/) is served locally with the site's real response headers, with /api scripted.
Run `node scripts/build.mjs` first."""
import copy
import http.server
import json
import os
import subprocess
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARTIFACT = 'file://' + os.path.join(ROOT, 'dist', 'artifact.html')
PUBLIC = os.path.join(ROOT, 'public')
EX_FULL = json.loads(subprocess.check_output(['node', '-e', "console.log(JSON.stringify(require('" + ROOT + "/src/examples.js').BUILD_EXAMPLE))"]))
# what a model writes at first: the arguments, with nothing under their lines yet
EX = copy.deepcopy(EX_FULL)
for _a in EX['for'] + EX['against']:
    for _p in _a['premises']:
        _p.pop('support', None)
VERCEL = json.load(open(os.path.join(ROOT, 'vercel.json')))
SITE_HEADERS = [(h['key'], h['value']) for rule in VERCEL['headers'] if rule['source'] == '/(.*)' for h in rule['headers']]
THESIS = 'Secondary schools should stop starting lessons before 8:30 in the morning.'

fails = []


def check(name, cond, extra=''):
    print(('ok   ' if cond else 'FAIL ') + name + ((' -> ' + str(extra)) if extra and not cond else ''))
    if not cond:
        fails.append(name)


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=PUBLIC, **kw)

    def end_headers(self):
        for k, v in SITE_HEADERS:
            self.send_header(k, v)
        super().end_headers()

    def log_message(self, *a):
        pass


server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE = 'http://127.0.0.1:%d' % server.server_address[1]


class DistHandler(http.server.SimpleHTTPRequestHandler):
    """Serves the Claude form over http, because a browser does not keep storage reliably for a page opened from a file."""
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=os.path.join(ROOT, 'dist'), **kw)

    def log_message(self, *a):
        pass


dist_server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), DistHandler)
threading.Thread(target=dist_server.serve_forever, daemon=True).start()
ARTIFACT = 'http://127.0.0.1:%d/artifact.html' % dist_server.server_address[1]

def lower_first(t):
    return t[0].lower() + t[1:] if len(t) > 1 and t[0].isupper() and t[1].islower() else t


TABLE = {}
for _a in EX_FULL['for'] + EX_FULL['against']:
    for _p in _a['premises']:
        TABLE[_p['reading']] = _p['formula']
TABLE['So ' + lower_first(EX_FULL['thesis']['reading'])] = EX_FULL['thesis']['formula']
TABLE['So ' + lower_first(EX_FULL['thesis']['denial'])] = '~(' + EX_FULL['thesis']['formula'] + ')'

MOCK = r"""
(() => {
  const cfg = __CFG__;
  // the calls that write and read back the briefs run side by side, so they are logged apart from the rest
  const log = []; window.__mockLog = log; const briefLog = []; window.__briefLog = briefLog;
  const table = __TABLE__;
  const dataOf = (input) => { try { const a = input.indexOf('DATA:\n') + 6; return JSON.parse(input.slice(a, input.indexOf('\n\n', a))); } catch (e) { return {}; } };
  const lower = (t) => /^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t;
  const stageOf = (p) => p.startsWith('You are the construction stage') ? 'construct' : p.startsWith('You are the mending stage') ? 'mend' : p.startsWith('You are the referee stage') ? 'referee' : p.startsWith('You are the support stage') ? 'support' : p.startsWith('You are the writing stage') ? 'brief' : p.startsWith('You are the read-back stage') ? 'readback' : 'other';
  const counts = {};
  const sample = (input, opts) => new Promise((resolve, reject) => {
    const stage = stageOf(input);
    counts[stage] = (counts[stage] || 0) + 1;
    (stage === 'brief' || stage === 'readback' ? briefLog : log).push({ stage, tier: opts && opts.modelTier, prompt: input });
    // a test that does not script the brief gets one sentence for each claim, in order, and a second reading that knows the example's formulas
    const d = stage === 'brief' || stage === 'readback' ? dataOf(input) : {};
    const prose = { json: { sentences: (d.claims || []).map((c) => ({ text: c.role === 'conclusion' ? 'So ' + lower(c.text) : c.text, says: [c.id] })) } };
    const back = { json: { formulas: (d.sentences || []).map((x) => ({ n: x.n, formula: table[x.text] || 'Unread(thing)' })) } };
    // a test that does not script the referee gets one that judges every line as contestable, with no counterexample
    // a test that does not script the referee gets one that judges every line as contestable, with no counterexample,
    // and a test that does not script the support stage gets a leaf under every line
    const ids = [...input.matchAll(/"id": "([FA]\d+(?:\.\d+)+)"/g)].map((m) => m[1]);
    const quiet = { json: { lines: ids.map((id) => ({ id, verdict: 'contestable', rating: 'contestable', counterexample: '', objection: '' })) } };
    const leaves = { json: { supports: ids.map((id) => ({ id, leaf: true, basis: 'A record would settle it.' })) } };
    const script = cfg[stage] || (stage === 'referee' ? [quiet] : stage === 'support' ? [leaves] : stage === 'brief' ? [prose] : stage === 'readback' ? [back] : []), step = script[Math.min(counts[stage], script.length) - 1];
    const sig = opts && opts.signal;
    const onAbort = () => { clearTimeout(t); reject({ code: 'cancelled', message: 'aborted' }); };
    if (sig) sig.addEventListener('abort', onAbort);
    const t = setTimeout(() => {
      if (sig) sig.removeEventListener('abort', onAbort);
      if (!step) return reject({ code: 'upstream_error', message: 'no script' });
      if (step.error) return reject({ code: step.error, message: 'scripted' });
      resolve({ text: typeof step.text === 'string' ? step.text : JSON.stringify(step.json), truncated: false });
    }, cfg.delay || 30);
  });
  window.claude = { use: (name) => Promise.resolve(name === 'sample' ? sample : null) };
})();
"""

SNAP = """() => {
  const S = window.__sequitur.state, V = window.__sequitur.build().state, B = V.B || {};
  const q = (s) => [...document.querySelectorAll(s)];
  return {
    mode: document.getElementById('top').getAttribute('data-mode'), source: B.source || null, running: S.running, error: S.error,
    sheets: q('#breport .sheet .sheet-verdict:not(.second) .chip').map(c => c.textContent),
    setApart: q('#breport .sheet .sheet-verdict.second').length,
    briefs: q('#breport .bbrief').map(b => { const n = b.querySelector('.bbrief-note') || document.querySelector('#breport .bbrief-note.all'); return { title: b.querySelector('.bbrief-title').textContent, text: b.querySelector('.brief-text').textContent, note: n ? n.textContent.replace(/^\s*machine-checked\s*/i, '') : null, ok: !!n && !n.classList.contains('unconfirmed') }; }),
    briefNotes: q('#breport .bbrief-note').length,
    briefStage: (V.stages.find(x => x.k === 'brief') || {}).note || null,
    briefCalls: (window.__briefLog || []).map(l => l.stage),
    counters: q('#breport .assess .lbl').filter(l => l.textContent === 'Counterexample').length,
    fold: q('#breport .block > details.more > summary').map(t => t.textContent.trim()),
    tally: document.querySelector('#breport .vexp') ? document.querySelector('#breport .vexp').textContent : null,
    lead: q('#breport .block .sec-lead').map(t => t.textContent),
    titles: q('#breport .sheet h3').map(c => c.textContent),
    stages: V.stages.map(s => s.k + ':' + s.state),
    sliders: q('#breport input[type=range]').length,
    cruxes: q('#breport .crux .claim').map(c => c.textContent),
    cruxBlocks: q('#breport .crux').length,
    banner: document.querySelector('#breport .banner p') ? document.querySelector('#breport .banner p').textContent : null,
    thesis: document.querySelector('#breport .vlabel') ? document.querySelector('#breport .vlabel').textContent : null,
    tabs: q('#btabs .tab').map(t => t.textContent + (t.classList.contains('on') ? '*' : '')),
    saved: !!localStorage.getItem('sequitur.v1.build'),
    errorShown: document.getElementById('run-error').hidden ? null : document.getElementById('run-error').textContent,
    inputMsg: document.getElementById('input-msg').hidden ? null : document.getElementById('input-msg').textContent,
    runLabel: document.getElementById('run').textContent,
    calls: (window.__mockLog || []).map(l => l.stage + ':' + l.tier),
    checkShown: getComputedStyle(document.getElementById('report')).display !== 'none',
    buildShown: getComputedStyle(document.getElementById('breport')).display !== 'none',
    fileShown: getComputedStyle(document.querySelector('.filebtn')).display !== 'none',
    progressTitle: document.querySelector('#bprogress .sec-title') ? document.querySelector('#bprogress .sec-title').textContent : null,
    tags: q('#breport .tag.idle').map(t => t.textContent),
    counter: q('#breport details.more summary').map(t => t.textContent.trim()).filter(t => t.startsWith('The counterexample')).length
  };
}"""
OK = 'Valid, and every line is needed'


class Page:
    def __init__(self, pw, name, url, cfg=None, hosted=None, view='detail'):
        self.name, self.asked, self.errs, self.outside, self.hosted = name, [], [], [], hosted
        self.brief_asked = []
        self.b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        self.ctx = self.b.new_context(viewport={'width': 390, 'height': 844})
        self.page = self.ctx.new_page()
        self.page.on('console', lambda m: m.type == 'error' and self.errs.append(m.text[:300]))
        self.page.on('pageerror', lambda e: self.errs.append('uncaught: ' + str(e)[:500]))
        if view:
            self.page.add_init_script("try { if (!localStorage.getItem('sequitur.v1.bview')) localStorage.setItem('sequitur.v1.bview', '%s'); } catch (e) {}" % view)
        if cfg is not None:
            self.page.add_init_script(MOCK.replace('__CFG__', json.dumps(cfg)).replace('__TABLE__', json.dumps(TABLE)))
        if hosted is not None:
            self.ctx.route('**/*', self.route)
        self.page.goto(url)
        self.page.wait_for_function("() => document.documentElement.getAttribute('data-ready') === '1'", timeout=30000)
        self.page.wait_for_timeout(700)
        print('\n== ' + name)

    def route(self, route):
        req, url = route.request, route.request.url
        if url.startswith(BASE + '/api/status'):
            return route.fulfill(status=200, content_type='application/json', body=json.dumps({'free': True, 'model': {'label': 'Test Model 7'}, 'maxChars': 40000, 'artifactUrl': ''}))
        if url.startswith(BASE + '/api/ask'):
            body = json.loads(req.post_data)
            asked = {'stage': body['stage'], 'args': body['args'], 'retry': body.get('retry'), 'header': req.headers.get('x-sequitur'), 'quick': body.get('quick')}
            (self.brief_asked if body['stage'] in ('brief', 'readback') else self.asked).append(asked)
            script = self.hosted.get(body['stage'], [])
            if not script and body['stage'] == 'brief':
                script = [{'json': {'sentences': [{'text': ('So ' + lower_first(c['text'])) if c['role'] == 'conclusion' else c['text'], 'says': [c['id']]} for c in body['args'][0]['claims']]}}]
                return route.fulfill(status=200, content_type='application/json', body=json.dumps({'text': json.dumps(script[0]['json']), 'truncated': False}))
            if not script and body['stage'] == 'readback':
                script = [{'json': {'formulas': [{'n': x['n'], 'formula': TABLE.get(x['text'], 'Unread(thing)')} for x in body['args'][0]['sentences']]}}]
                return route.fulfill(status=200, content_type='application/json', body=json.dumps({'text': json.dumps(script[0]['json']), 'truncated': False}))
            if not script and body['stage'] == 'support':
                script = [{'json': {'supports': [{'id': t['id'], 'leaf': True, 'basis': 'A record would settle it.'} for t in body['args'][0]['targets']]}}]
            if not script and body['stage'] == 'referee':
                ids = [l['id'] for a in body['args'][0]['arguments'] for l in a['lines']]
                script = [{'json': {'lines': [{'id': i, 'verdict': 'contestable', 'rating': 'contestable', 'counterexample': '', 'objection': ''} for i in ids]}}]
            n = len([a for a in self.asked + self.brief_asked if a['stage'] == body['stage']])
            step = script[min(n, len(script)) - 1] if script else {'status': 502, 'json': {'code': 'upstream_error'}}
            if 'status' in step:
                return route.fulfill(status=step['status'], content_type='application/json', body=json.dumps(step.get('json', {})))
            return route.fulfill(status=200, content_type='application/json', body=json.dumps({'text': json.dumps(step['json']), 'truncated': False}))
        if url.startswith(BASE + '/'):
            return route.continue_()
        self.outside.append(url)
        return route.abort()

    def build_mode(self):
        self.page.click('#modes [data-mode="build"]')
        self.page.wait_for_timeout(900)

    def start(self, thesis, notes=None, depth=None):
        self.page.fill('#src', thesis)
        if notes is not None:
            self.page.evaluate("() => { document.getElementById('notes-wrap').open = true; }")
            self.page.fill('#notes', notes)
        if depth:
            self.page.click('#depth-wrap [data-depth="%s"]' % depth)
        self.page.click('#run')

    def settle(self):
        self.page.wait_for_function("() => !window.__sequitur.state.running", timeout=90000)
        self.page.wait_for_timeout(900)
        return self.snap()

    def reload(self):
        """Reloads and waits until the page has started, however long its fonts take to answer."""
        self.page.reload()
        self.page.wait_for_function("() => document.documentElement.getAttribute('data-ready') === '1'", timeout=30000)
        self.page.wait_for_timeout(1500)

    def snap(self):
        return self.page.evaluate(SNAP)

    def expect(self, st, **kw):
        for k, v in kw.items():
            check(self.name + ' / ' + k, st.get(k) == v, 'got ' + json.dumps(st.get(k)))

    def close(self):
        errs = [e for e in self.errs if 'fonts.g' not in e and 'net::ERR_FAILED' not in e and 'the server responded with a status of' not in e]
        check(self.name + ' / no console errors', not errs, errs)
        if self.hosted is not None:
            other = [u for u in self.outside if not (u.startswith('https://fonts.googleapis.com/') or u.startswith('https://fonts.gstatic.com/'))]
            check(self.name + ' / no request to any third party except the fonts', not other, other)
        check(self.name + ' / no sideways overflow', not self.page.evaluate("() => document.documentElement.scrollWidth > document.documentElement.clientWidth"))
        self.b.close()


def broken():
    """The first argument for is missing a line it needs, and the first argument against carries a line that does no work."""
    x = copy.deepcopy(EX)
    del x['for'][0]['premises'][2]
    x['against'][0]['premises'].append({'reading': 'Parents prefer an early start.', 'formula': 'ParentsPrefer(early_start)', 'kind': 'fact', 'rating': 'plausible', 'objection': 'Many parents say the opposite.'})
    return x


FIX = {'vocabulary': [{'symbol': 'ParentsPrefer(p)', 'meaning': 'parents prefer practice p'}], 'arguments': [dict(EX['for'][0], id='F1')]}

with sync_playwright() as pw:
    # A. the worked example: every machine check runs live, and the arithmetic follows the sliders
    s = Page(pw, 'A example', ARTIFACT, cfg={})
    st = s.snap()
    s.expect(st, mode='check', checkShown=True, buildShown=False, fileShown=True, runLabel='Check this argument')
    s.build_mode()
    st = s.snap()
    s.expect(st, mode='build', source='example', checkShown=False, buildShown=True, fileShown=False, runLabel='Build the arguments',
             sheets=[OK] * 4, sliders=11, cruxBlocks=3, tabs=['Later school start*'], thesis=THESIS, calls=[],
             cruxes=['These two lines contradict each other directly.', 'These 3 lines cannot all be true.', 'The other 2 pairs of arguments collide only as wholes.'])
    floor = lambda: s.page.evaluate("() => document.querySelector('[data-floor=\"F1\"]').textContent")
    coh = lambda: s.page.evaluate("() => document.querySelector('[data-coh=\"F1|A1\"]').textContent")
    check('A / starting floor comes from the ratings', 'at least 15%' in floor(), floor())
    check('A / the two sides start coherent', 'Those can both hold' in coh(), coh())
    s.page.evaluate("""() => { for (const [id, v] of [['F1.3', 100], ['A1.1', 95]]) { const el = document.querySelector('[data-conf="' + id + '"]'); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); } }""")
    check('A / the floor follows a slider', 'at least 55%' in floor(), floor())
    check('A / confidences that cannot both hold are called out', 'do not fit together' in coh() and '55%' in coh() and '75%' in coh(), coh())
    check('A / the slider shows its value', s.page.evaluate("() => document.querySelector('[data-conf=\"F1.3\"]').parentNode.querySelector('output').textContent") == '100%')
    md = s.page.evaluate("() => window.__sequitur.build().markdown()")
    check('A / the Markdown copy has both sides and the collisions', '## The case for the thesis' in md and '## The case against the thesis' in md and 'contradicts' in md and '[machine]' in md and '[judged]' in md, md[:200])
    check('A / the example has an argument or a leaf under every line', s.page.evaluate("() => document.querySelectorAll('#breport .sheet > .lines > .line > div > .branch:not(.todo)').length") == 11)
    s.page.click('#breport [data-sub="F1.1"]')
    s.page.wait_for_timeout(300)
    tree = s.page.evaluate("""() => { const b = document.querySelector('#b-F1 .branch.open'); return { lines: [...b.querySelectorAll('.lines.sub > .line:not(.therefore) .reading')].map(x => x.textContent),
      so: b.querySelector('.therefore .reading').textContent, chip: b.querySelector('.therefore .chip').textContent, deeper: [...b.querySelectorAll('.branch-body .branch-toggle')].map(x => x.textContent) }; }""")
    check('A / opening a line shows the argument under it, tested by the prover', tree['lines'] == [q['reading'] for q in EX_FULL['for'][0]['premises'][0]['support']['premises']] and tree['so'] == EX['for'][0]['premises'][0]['reading'] and tree['chip'] == OK, tree)
    check('A / every line of that argument can be opened in turn', tree['deeper'] == ['Build the argument for this line'] * 2, tree['deeper'])
    s.page.click('#breport [data-sub="F1.3"]')
    s.page.wait_for_timeout(300)
    check('A / a leaf says what it rests on', 'The tree stops here' in s.page.evaluate("() => document.querySelector('#b-F1 .leaf').textContent") and 'budgets and timetables' in s.page.evaluate("() => document.querySelector('#b-F1 .leaf').textContent"))
    s.page.click('#breport [data-sub="F1.1"]')
    s.page.wait_for_timeout(300)
    check('A / a branch closes again', s.page.evaluate("() => document.querySelectorAll('#b-F1 .lines.sub').length") == 0)
    s.page.click('#modes [data-mode="check"]')
    s.page.wait_for_timeout(300)
    s.expect(s.snap(), mode='check', checkShown=True, buildShown=False, runLabel='Check this argument')
    s.close()

    # B. a build from start to finish, with a thorough setting, then a reload
    s = Page(pw, 'B build', ARTIFACT, cfg={'construct': [{'json': EX}]})
    s.build_mode()
    s.start(THESIS, notes='Use what is known about teenagers and sleep.')
    st = s.settle()
    s.expect(st, source='live', error=None, sheets=[OK] * 4, stages=['write:done', 'test:done', 'mend:skip', 'referee:done', 'cross:done', 'brief:done', 'support:done'], calls=['construct:complex', 'referee:complex', 'support:complex'],
             saved=True, tabs=['Later school start', 'Your last build*'], cruxBlocks=3, progressTitle=None)
    check('B / the banner says what wrote it', st['banner'].startswith('Built for your thesis') and 'thorough setting' in st['banner'], st['banner'])
    prompt = s.page.evaluate("() => window.__mockLog[0].prompt")
    check('B / the prompt carries the thesis and the notes', THESIS in prompt and 'Use what is known about teenagers and sleep.' in prompt)
    s.page.evaluate("""() => { const el = document.querySelector('[data-conf="F2.3"]'); el.value = 90; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }""")
    s.reload()
    check('B / the page reopens in the mode it was left in', s.page.evaluate("() => document.querySelector('main').dataset.mode") == 'build')
    st = s.snap()
    s.expect(st, source='live', sheets=[OK] * 4, tabs=['Later school start', 'Your last build*'])
    check('B / a confidence set by hand survives a reload', s.page.evaluate("() => document.querySelector('[data-conf=\"F2.3\"]').value") == '90')
    s.page.click('#btabs [data-build="example"]')
    s.page.wait_for_timeout(600)
    s.expect(s.snap(), source='example', tabs=['Later school start*', 'Your last build'])
    s.close()

    # C. the prover rejects a first draft; the model rewrites it; a line that still does no work after two rewrites is marked
    s = Page(pw, 'C mend', ARTIFACT, cfg={'construct': [{'json': broken()}], 'mend': [{'json': FIX}]})
    s.build_mode()
    s.start(THESIS, depth='quick')
    st = s.settle()
    s.expect(st, error=None, stages=['write:done', 'test:done', 'mend:done', 'referee:done', 'cross:done', 'brief:done', 'support:done'], calls=['construct:default', 'mend:default', 'mend:default', 'referee:default', 'support:default'],
             sheets=[OK, OK, 'Valid, but a line does no work', OK], tags=['does no work'])
    mend = s.page.evaluate("() => window.__mockLog[1].prompt")
    check('C / the rewrite is told what failed', '"id": "F1"' in mend and '"id": "A1"' in mend and 'counterexample' in mend and 'do no work' in mend and '"must_entail": "ShouldEnd(early_start)"' in mend, mend[:300])
    check('C / the banner says an argument was rewritten', 'rewritten' in st['banner'], st['banner'])
    check('C / a line that does no work gets no confidence control', st['sliders'] == 11, st['sliders'])
    s.close()

    # D. the rewrite fails too: the argument is shown as failed, with its counterexample, and is left out of the collisions
    bad_fix = {'arguments': [dict(broken()['for'][0], id='F1')]}
    s = Page(pw, 'D mend fails', ARTIFACT, cfg={'construct': [{'json': broken()}], 'mend': [{'json': bad_fix}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, sheets=['Does not follow', OK, 'Valid, but a line does no work', OK], counter=1, cruxBlocks=2, stages=['write:done', 'test:done', 'mend:done', 'referee:done', 'cross:done', 'brief:done', 'support:done'])
    check('D / a failed argument has no confidence controls', st['sliders'] == 7, st['sliders'])
    s.close()

    # E. a rewrite that errors leaves the first drafts on the page
    s = Page(pw, 'E mend errors', ARTIFACT, cfg={'construct': [{'json': broken()}], 'mend': [{'error': 'upstream_error'}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, sheets=['Does not follow', OK, 'Valid, but a line does no work', OK], stages=['write:done', 'test:done', 'mend:fail', 'referee:done', 'cross:done', 'brief:done', 'support:done'], saved=True)
    s.close()

    # F. things that stop a build before it starts, or early
    s = Page(pw, 'F refusals and limits', ARTIFACT, cfg={'construct': [{'json': {'refused': True, 'reason': 'This is a question, not a claim.'}}, {'error': 'upstream_error'}, {'text': 'no json here'}]})
    s.build_mode()
    s.start('Why?')
    st = s.snap()
    check('F / a thesis that is too short is turned away', st['inputMsg'] and st['inputMsg'].startswith('State a thesis'), st['inputMsg'])
    s.expect(st, calls=[], running=False)
    s.start('x' * 700)
    st = s.snap()
    check('F / a thesis that is too long is turned away', st['inputMsg'] and 'at most 600' in st['inputMsg'], st['inputMsg'])
    s.start('Is it ever right to lie to a friend?')
    st = s.settle()
    check('F / a refusal is reported with its reason', st['errorShown'] and st['errorShown'].startswith('No arguments were built. This is a question'), st['errorShown'])
    s.expect(st, source='example', saved=False, sheets=[OK] * 4)
    s.start('Lying to a friend is sometimes right.')
    st = s.settle()
    check('F / a failed call is reported', st['errorShown'] and 'Nothing was kept' in st['errorShown'], st['errorShown'])
    s.expect(st, source='example', saved=False)
    s.start('Lying to a friend is sometimes right.')
    st = s.settle()
    check('F / an unreadable answer is reported', st['errorShown'] and 'could not be read' in st['errorShown'], st['errorShown'])
    check('F / an unreadable answer is asked for once more', st['calls'].count('construct:complex') == 4, st['calls'])
    s.close()

    # G. stopping a build
    s = Page(pw, 'G stop', ARTIFACT, cfg={'construct': [{'json': EX}], 'delay': 4000})
    s.build_mode()
    s.start(THESIS)
    s.page.wait_for_timeout(400)
    st = s.snap()
    s.expect(st, running=True, runLabel='Building\u2026', progressTitle='Building the arguments')
    check('G / the mode cannot be switched during a build', s.page.evaluate("() => document.querySelector('#modes [data-mode=\"check\"]').disabled"))
    s.page.click('#bprogress [data-build="stop"]')
    st = s.settle()
    check('G / a stopped build says so', st['errorShown'] and st['errorShown'].startswith('The build was stopped'), st['errorShown'])
    s.expect(st, running=False, source='example', saved=False)
    s.close()

    # ---- the second reading
    IDS = [p_id for a, n in (('F1', 4), ('F2', 3), ('A1', 2), ('A2', 2)) for p_id in ['%s.%d' % (a, k + 1) for k in range(n)]]
    CAR = 'A late-night shift also cuts sleep, and nobody says that every such shift must end.'

    def ref(fails=(), only=None):
        return {'json': {'lines': [{'id': i, 'verdict': 'fails' if i in fails else 'contestable', 'rating': 'plausible', 'counterexample': CAR if i in fails else '',
                                    'objection': 'Too sweeping as it stands.' if i in fails else '', 'repair': 'Limit the principle to practices that a school controls.' if i in fails else ''}
                                   for i in IDS if only is None or i.split('.')[0] in only]}}
    BETTER = {'arguments': [dict(EX['for'][0], id='F1', title='A harm that a school can avoid')]}

    # I. the second reading knocks a line down, the rewrite passes the prover, and the second reading lets it stand
    s = Page(pw, 'I referee, then a rewrite that stands', ARTIFACT, cfg={'construct': [{'json': EX}], 'referee': [ref(['F1.2']), ref(only=['F1'])], 'mend': [{'json': BETTER}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, sheets=[OK] * 4, setApart=0, fold=[], counters=0, cruxBlocks=3, saved=True,
             stages=['write:done', 'test:done', 'mend:skip', 'referee:done', 'cross:done', 'brief:done', 'support:done'], calls=['construct:complex', 'referee:complex', 'mend:complex', 'referee:complex', 'support:complex'])
    check('I / the rewritten argument is on the page', st['titles'][0] == 'A harm that a school can avoid', st['titles'])
    check('I / the banner says why an argument was rewritten', 'second reading found a counterexample' in st['banner'], st['banner'])
    check('I / the tally says the arguments were challenged', 'survived a challenge to every line' in st['tally'] and 'set apart' not in st['tally'], st['tally'])
    log = s.page.evaluate("() => window.__mockLog.map(l => l.prompt)")
    check('I / the rewrite is told what the referee found', 'the referee rejected it' in log[2] and CAR in log[2] and 'Suggested repair' in log[2] and '"id": "F1"' in log[2] and '"id": "A1"' not in log[2], log[2][-900:])
    check('I / only the rewritten argument is read again', '"id": "F1.1"' in log[3] and '"id": "A1.1"' not in log[3] and '"id": "F2.1"' not in log[3])
    check('I / every line starts at the confidence of its new rating', s.page.evaluate("() => document.querySelector('[data-conf=\"A1.1\"]').value") == '60')
    s.reload()
    s.expect(s.snap(), source='live', sheets=[OK] * 4, setApart=0)
    s.close()

    # J. the rewrite has a line that falls too: the argument is valid, and is set apart
    s = Page(pw, 'J referee, and a rewrite that falls', ARTIFACT, cfg={'construct': [{'json': EX}], 'referee': [ref(['F1.2']), ref(['F1.3'], only=['F1'])], 'mend': [{'json': BETTER}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, sheets=[OK] * 4, setApart=1, counters=1, fold=['1 argument that did not survive the challenge'], cruxBlocks=1,
             stages=['write:done', 'test:done', 'mend:skip', 'referee:done', 'cross:done', 'brief:done', 'support:done'], calls=['construct:complex', 'referee:complex', 'mend:complex', 'referee:complex', 'support:complex'])
    check('J / the argument that stands comes first, and the first version of the other is folded away', st['titles'][:2] == [EX['for'][1]['title'], EX['for'][0]['title']], st['titles'])
    check('J / the banner does not claim a rewrite', 'second reading found' not in st['banner'], st['banner'])
    check('J / the tally counts it apart', '1 argument for the thesis and 2 against it passed the prover and survived' in st['tally'] and '1 argument is valid but rests on a line that the second reading rejected' in st['tally'], st['tally'])
    check('J / the line that fell starts at 35%', s.page.evaluate("() => document.querySelector('[data-conf=\"F1.2\"]').value") == '35')
    md = s.page.evaluate("() => window.__sequitur.build().markdown()")
    check('J / the export marks the argument and its counterexample', 'A line of this argument did not survive the second reading.' in md and 'Does not survive. Counterexample: ' + CAR in md, md[:400])
    s.reload()
    s.expect(s.snap(), source='live', setApart=1, cruxBlocks=1)
    s.close()

    # K. the second reading errors: the build still finishes, with the writer's own ratings
    s = Page(pw, 'K referee errors', ARTIFACT, cfg={'construct': [{'json': EX}], 'referee': [{'error': 'upstream_error'}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, sheets=[OK] * 4, setApart=0, saved=True, cruxBlocks=3, stages=['write:done', 'test:done', 'mend:skip', 'referee:fail', 'cross:done', 'brief:done', 'support:done'],
             progressTitle='This build finished, but one step did not')
    check('K / the tally makes no claim about a challenge', 'survived a challenge' not in st['tally'], st['tally'])
    s.close()

    # L. a rewrite that the prover rejects is thrown away: the first version stays, set apart
    s = Page(pw, 'L referee, and a rewrite that is not valid', ARTIFACT, cfg={'construct': [{'json': EX}], 'referee': [ref(['F1.2'])], 'mend': [{'json': {'arguments': [dict(broken()['for'][0], id='F1', title='Broken')]}}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, sheets=[OK] * 4, setApart=1, counters=1, calls=['construct:complex', 'referee:complex', 'mend:complex', 'support:complex'], stages=['write:done', 'test:done', 'mend:skip', 'referee:done', 'cross:done', 'brief:done', 'support:done'])
    check('L / the first version is kept', 'Broken' not in st['titles'] and EX['for'][0]['title'] in st['titles'], st['titles'])
    check('L / the banner does not claim a rewrite', 'second reading found' not in st['banner'], st['banner'])
    s.close()

    # M. every argument on one side falls, and the rewrite errors: the side says so, and nothing collides
    s = Page(pw, 'M a whole side falls', ARTIFACT, cfg={'construct': [{'json': EX}], 'referee': [ref(['A1.1', 'A2.2'])], 'mend': [{'error': 'upstream_error'}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, setApart=2, fold=[], cruxBlocks=3, sheets=[OK] * 4, stages=['write:done', 'test:done', 'mend:skip', 'referee:done', 'cross:done', 'brief:done', 'support:done'])
    check('M / the side says that nothing survived', any(l.startswith('No argument on this side survived the challenge.') for l in st['lead']), st['lead'])
    check('M / the report uses those arguments all the same', any('The report uses these all the same' in l for l in st['lead']) and '2 arguments are valid but rest on a line that the second reading rejected' in st['tally'], st['tally'])
    check('M / a line that fell gets nothing built under it', '"id": "A1.1"' not in s.page.evaluate("() => window.__mockLog.filter(l => l.stage === 'support')[0].prompt") and '"id": "A1.2"' in s.page.evaluate("() => window.__mockLog.filter(l => l.stage === 'support')[0].prompt"))
    s.close()

    # N. the summary view is what a visitor sees first, and it leads into the full detail
    DG = """() => { const q = (s) => [...document.querySelectorAll(s)]; return {
      view: q('#breport .viewswitch .seg').filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent),
      cards: q('#breport .dg-card').map(c => c.querySelector('h4').textContent + ' | ' + c.querySelector('.dg-foot .chip').textContent + (c.classList.contains('gone') ? ' | gone' : '')),
      lines: q('#breport .dg-card')[0] ? [...q('#breport .dg-card')[0].querySelectorAll('.dg-lines li .dg-t')].map(l => l.firstChild.textContent) : [],
      flags: q('#breport .dg-flag').map(f => f.textContent), vs: q('#breport .dg-vs').length, counters: q('#breport .dg-counter').map(c => c.textContent),
      sheets: q('#breport .sheet').length, sliders: q('#breport input[type=range]').length, note: q('#breport .dg-clash .dg-note').map(n => n.textContent) }; }"""
    s = Page(pw, 'N summary', ARTIFACT, cfg={'construct': [{'json': EX}], 'referee': [ref(['F1.2']), ref(['F1.3'], only=['F1'])], 'mend': [{'json': BETTER}]}, view=None)
    s.build_mode()
    d = s.page.evaluate(DG)
    check('N / the summary is the first view', d['view'] == ['Summary'] and d['sheets'] == 0 and d['sliders'] == 0, d)
    check('N / one card per argument, each with the prover\'s verdict', d['cards'] == [a['title'] + ' | Valid' for a in EX['for'] + EX['against']], d['cards'])
    check('N / a card shows the short form of each line', d['lines'] == [p['short'] for p in EX['for'][0]['premises']], d['lines'])
    check('N / the weakest line of each argument is marked', d['flags'] == ['weakest line'] * 4, d['flags'])
    check('N / the clashes are drawn', d['vs'] == 2, d['vs'])
    s.start(THESIS)
    s.settle()
    d = s.page.evaluate(DG)
    check('N / an argument that fell comes last on its side and says why', d['cards'][1] == EX['for'][0]['title'] + ' | Valid, but a line falls | gone' and d['counters'] == [CAR] and 'falls' in d['flags'], d)
    s.page.click('#breport .dg-card.gone .dg-more')
    s.page.wait_for_timeout(400)
    d = s.page.evaluate(DG)
    check('N / a card opens the full detail at its argument', d['view'] == ['Full detail'] and d['sheets'] == 4 and s.page.evaluate("() => document.querySelector('details[data-key=\"out-for\"]').open"), d['view'])
    s.reload()
    check('N / the chosen view is remembered', s.page.evaluate(DG)['view'] == ['Full detail'])
    s.page.click('#breport [data-view-to="summary"]')
    s.page.wait_for_timeout(300)
    check('N / and the summary comes back', s.page.evaluate(DG)['sheets'] == 0)
    s.close()

    # ---- the tree under the lines
    SUP = lambda path: copy.deepcopy(EX_FULL['for'][0]['premises'][path]['support'])
    half = SUP(1); half['premises'] = half['premises'][:1]          # one premise short, so it does not follow
    LEAF = lambda i: {'id': i, 'leaf': True, 'basis': 'A record would settle it.'}
    first = {'json': {'vocabulary': [{'symbol': 'ForcesEarlyWaking(p)', 'meaning': 'practice p forces early waking'}], 'supports':
             [dict(SUP(0), id='F1.1', leaf=False), dict(half, id='F1.2', leaf=False), LEAF('F1.3'), dict(SUP(3), id='F1.4', leaf=False)] + [LEAF(i) for i in IDS if i[:2] != 'F1' and i != 'F2.1']}}
    sub_ref = {'json': {'lines': [{'id': i, 'verdict': 'fails' if i == 'F1.4.1' else 'holds', 'rating': 'plausible', 'counterexample': CAR if i == 'F1.4.1' else '', 'objection': ''} for i in ['F1.1.1', 'F1.1.2', 'F1.2.1', 'F1.2.2', 'F1.4.1', 'F1.4.2']]}}
    TREE = """() => { const q = (s) => [...document.querySelectorAll(s)]; const lab = (id) => { const b = document.querySelector('#breport [data-sub="' + id + '"]'); return b ? b.textContent : null; };
      return { labels: Object.fromEntries(['F1.1', 'F1.2', 'F1.3', 'F1.4', 'F2.1', 'F1.1.1'].map(i => [i, lab(i)])), subs: q('#breport .lines.sub').length,
        chips: q('#breport .branch-body .therefore .chip').map(c => c.textContent), falls: q('#breport .branch-body .assess.fails').length,
        leaf: q('#breport .branch-body .leaf').map(l => l.textContent), err: q('#breport .branch .ferr').map(l => l.textContent),
        note: (window.__sequitur.build().state.stages.find(x => x.k === 'support') || {}).note, calls: (window.__mockLog || []).map(l => l.stage) }; }"""

    # O. the tree is built with the arguments, tested by the prover, and grows where the reader opens it
    s = Page(pw, 'O tree', ARTIFACT, cfg={'construct': [{'json': EX}], 'referee': [ref(), sub_ref], 'mend': [{'json': {'arguments': [dict(SUP(1), id='F1.2')]}}],
                                         'support': [first, {'json': {'supports': [{'id': 'F1.1.1', 'leaf': True, 'basis': 'Sleep diaries would settle it.'}]}}, {'error': 'upstream_error'}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, saved=True, sheets=[OK] * 4, stages=['write:done', 'test:done', 'mend:skip', 'referee:done', 'cross:done', 'brief:done', 'support:done'],
             calls=['construct:complex', 'referee:complex', 'support:complex', 'mend:complex', 'referee:complex'], progressTitle=None)
    t = s.page.evaluate(TREE)
    check('O / the step says what was built', t['note'] == '3 lines have an argument under them, and 7 lines are leaves.', t['note'])
    check('O / each line says what is under it', t['labels'] == {'F1.1': 'The argument for this line', 'F1.2': 'The argument for this line', 'F1.3': 'Why the tree stops at this line', 'F1.4': 'The argument for this line',
                                                       'F2.1': 'Build the argument for this line', 'F1.1.1': None}, t['labels'])
    log = s.page.evaluate("() => window.__mockLog.map(l => l.prompt)")
    check('O / the support stage is given every line of the arguments that stand', all('"id": "%s"' % i in log[2] for i in IDS) and '"formula": "CutsSleep(early_start)"' in log[2])
    check('O / an argument under a line that does not follow is sent back', '"id": "F1.2"' in log[3] and '"must_entail": "all p. (CutsSleep(p) -> Harms(p))"' in log[3] and '"id": "F1.1"' not in log[3], log[3][-700:])
    check('O / the lines of the tree get a second reading', '"id": "F1.4.1"' in log[4] and '"id": "A1.1"' not in log[4])
    for i in ('F1.2', 'F1.4', 'F1.1'):
        s.page.click('#breport [data-sub="%s"]' % i)
        s.page.wait_for_timeout(250)
    t = s.page.evaluate(TREE)
    check('O / the rewritten argument under a line is valid, and so are the others', t['subs'] == 3 and t['chips'] == [OK] * 3, t['chips'])
    check('O / a line of the tree that falls is marked', t['falls'] == 1, t['falls'])
    s.page.click('#breport [data-sub="F1.1.1"]')
    s.page.wait_for_timeout(900)
    t = s.page.evaluate(TREE)
    check('O / opening a line deeper down builds what is under it', t['calls'][-1] == 'support' and len(t['calls']) == 6 and t['labels']['F1.1.1'] == 'Why the tree stops at this line' and any('Sleep diaries' in l for l in t['leaf']), t)
    check('O / only that line is asked for', '"id": "F1.1.1"' in s.page.evaluate("() => window.__mockLog[5].prompt") and '"id": "F1.1.2"' not in s.page.evaluate("() => window.__mockLog[5].prompt"))
    s.page.click('#breport [data-sub="F2.1"]')
    s.page.wait_for_timeout(900)
    t = s.page.evaluate(TREE)
    check('O / a line that cannot be built says so, and can be tried again', len(t['err']) == 1 and t['labels']['F2.1'] == 'Build the argument for this line', t['err'])
    s.reload()
    s.page.click('#breport [data-sub="F1.1"]')
    s.page.wait_for_timeout(300)
    t = s.page.evaluate(TREE)
    check('O / the tree is kept with the build, deeper lines included', t['chips'] == [OK] and t['labels']['F1.1.1'] == 'Why the tree stops at this line' and t['labels']['F2.1'] == 'Build the argument for this line', t)
    s.close()

    # P. the same tree in the summary, in short form
    s = Page(pw, 'P tree in the summary', ARTIFACT, cfg={}, view=None)
    s.build_mode()
    s.page.click('#breport .dg-open[data-sub="F1.1"]')
    s.page.wait_for_timeout(300)
    got = s.page.evaluate("() => [...document.querySelectorAll('#breport .dg-sub li .dg-t')].map(x => x.firstChild.textContent)")
    check('P / a line opens in place', got == [q['short'] for q in EX_FULL['for'][0]['premises'][0]['support']['premises']], got)
    s.page.click('#breport .dg-open[data-sub="F1.3"]')
    s.page.wait_for_timeout(300)
    check('P / a leaf says what it rests on', 'budgets and timetables' in s.page.evaluate("() => document.querySelector('#breport .dg-leaf').textContent"))
    s.page.click('#breport .dg-open[data-sub="F1.1.2"]')
    s.page.wait_for_timeout(900)
    check('P / a line deeper down is built on the first click', s.page.evaluate("() => window.__mockLog.map(l => l.stage)") == ['support'] and s.page.evaluate("() => document.querySelectorAll('#breport .dg-leaf').length") == 2)
    check('P / the worked example is not saved as a build', not s.page.evaluate("() => localStorage.getItem('sequitur.v1.build')"))
    s.close()

    # Q. the tree cannot be built: the build still finishes, and every line can be opened later
    s = Page(pw, 'Q tree errors', ARTIFACT, cfg={'construct': [{'json': EX}], 'support': [{'error': 'upstream_error'}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, saved=True, sheets=[OK] * 4, cruxBlocks=3, stages=['write:done', 'test:done', 'mend:skip', 'referee:done', 'cross:done', 'brief:done', 'support:fail'], progressTitle='This build finished, but one step did not')
    check('Q / every line offers to build what is under it', s.page.evaluate("() => [...document.querySelectorAll('#breport .branch-toggle')].map(b => b.textContent)") == ['Build the argument for this line'] * 11)
    s.close()

    # R. an argument under a line that still does not follow after its rewrite is not shown
    s = Page(pw, 'R tree, and an argument that never follows', ARTIFACT, cfg={'construct': [{'json': EX}], 'support': [{'json': {'supports': [dict(half, id='F1.2', leaf=False)] + [LEAF(i) for i in IDS if i != 'F1.2']}}],
                                                                                    'mend': [{'json': {'arguments': [dict(half, id='F1.2')]}}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, stages=['write:done', 'test:done', 'mend:skip', 'referee:done', 'cross:done', 'brief:done', 'support:done'], calls=['construct:complex', 'referee:complex', 'support:complex', 'mend:complex'])
    s.page.click('#breport [data-sub="F1.2"]')
    s.page.wait_for_timeout(300)
    t = s.page.evaluate(TREE)
    check('R / the line says that nothing was found', t['labels']['F1.2'] == 'No argument was found for this line' and t['subs'] == 0 and any('did not pass the prover' in l for l in t['leaf']), t)
    s.close()

    # ---- the plain-language brief of each argument
    CONFIRMED = 'A second reading turned the sentences of each brief back into logic without seeing the argument, and the prover derived each conclusion from them. Each last sentence is logically equivalent to the conclusion tested.'

    # T. the worked example shows a brief for each argument, in both views, and the prover's verdict on each is worked out afresh
    s = Page(pw, 'T briefs in the example', ARTIFACT, cfg={}, view=None)
    s.build_mode()
    s.page.wait_for_timeout(1500)
    st = s.snap()
    check('T / the summary shows a brief for each argument', [b['title'] for b in st['briefs']] == [a['title'] for a in EX['for'] + EX['against']], [b['title'] for b in st['briefs']])
    check('T / a brief is the argument as prose, ending in its conclusion', st['briefs'][2]['text'] == 'Schools cannot move their start time at an acceptable cost. Schools should end a practice only if they can change it at an acceptable cost. So it is not true that secondary schools should stop starting lessons before 8:30 in the morning.', st['briefs'][2]['text'])
    check('T / the prover confirms each brief', all(b['ok'] and b['note'] == CONFIRMED for b in st['briefs']), [b['note'] for b in st['briefs']])
    check('T / what the prover found is said once when it is the same for every brief', st['briefNotes'] == 1, st['briefNotes'])
    check('T / the example makes no call', st['briefCalls'] == [] and st['calls'] == [])
    s.page.evaluate("() => scrollTo(0, 0)")
    s.page.click('#breport [data-jump="bbriefs"]')
    s.page.wait_for_timeout(1200)
    check('T / the summary has a way straight to the briefs', s.page.evaluate("() => Math.abs(document.querySelector('#bbriefs').getBoundingClientRect().top)") < 200, s.page.evaluate("() => document.querySelector('#bbriefs').getBoundingClientRect().top"))
    s.page.click('#breport [data-view-to="detail"]')
    s.page.wait_for_timeout(400)
    st = s.snap()
    check('T / the full detail shows the briefs too, above the arguments', len(st['briefs']) == 4 and s.page.evaluate("() => document.querySelector('#bbriefs').compareDocumentPosition(document.querySelector('#breport .sheet')) & Node.DOCUMENT_POSITION_FOLLOWING") != 0)
    md = s.page.evaluate("() => window.__sequitur.build().markdown()")
    check('T / the export carries the briefs and what the prover found', '## The arguments in plain language' in md and '**Against the thesis: Ought implies can.** Schools cannot move' in md and '[machine] A second reading turned these sentences back into logic' in md, md[:900])
    s.close()

    # U. a build writes the briefs side by side, has them read back, and keeps them
    s = Page(pw, 'U briefs in a build', ARTIFACT, cfg={'construct': [{'json': EX}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, saved=True, progressTitle=None, briefStage='The prover confirmed all 4 briefs.',
             stages=['write:done', 'test:done', 'mend:skip', 'referee:done', 'cross:done', 'brief:done', 'support:done'], calls=['construct:complex', 'referee:complex', 'support:complex'])
    check('U / every argument has a confirmed brief', len(st['briefs']) == 4 and all(b['ok'] and b['note'] == CONFIRMED for b in st['briefs']), [b['note'] for b in st['briefs']])
    check('U / each brief is written once and read back once', sorted(st['briefCalls']) == ['brief'] * 4 + ['readback'] * 4, st['briefCalls'])
    blog = s.page.evaluate("() => window.__briefLog.map(l => l.prompt)")
    wr = [x for x in blog if x.startswith('You are the writing stage')]
    rb = [x for x in blog if x.startswith('You are the read-back stage')]
    check('U / the writer is given one argument at a time, with its conclusion', all(x.count('"role": "conclusion"') == 1 for x in wr) and any('"id": "A1.P1"' in x and '"id": "F1.P1"' not in x for x in wr))
    check('U / the second reader sees the sentences and the vocabulary, and not the formulas of the argument', all('"sentences"' in x and '"vocabulary"' in x and '"names"' in x and 'all p. (' not in x.split('DATA:')[1].split('Reply with')[0].replace('"symbol"', '') for x in rb) and all('early_start' in x for x in rb), rb[0][400:900])
    s.reload()
    st = s.snap()
    check('U / the briefs are kept with the build and tested again when it is shown', len(st['briefs']) == 4 and all(b['ok'] and b['note'] == CONFIRMED for b in st['briefs']) and st['briefCalls'] == [], [b['note'] for b in st['briefs']])
    s.close()

    # V. a second reading that does not match: the brief is written again, and if it still fails the page says so
    wrong = {'json': {'formulas': [{'n': n, 'formula': 'Unread%d(thing)' % n} for n in range(1, 6)]}}
    s = Page(pw, 'V a brief the prover does not confirm', ARTIFACT, cfg={'construct': [{'json': EX}], 'readback': [wrong]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, saved=True, briefStage='The prover confirmed 0 of 4 briefs.', stages=['write:done', 'test:done', 'mend:skip', 'referee:done', 'cross:done', 'brief:done', 'support:done'])
    check('V / the brief is shown with a plain warning', len(st['briefs']) == 4 and all(not b['ok'] and b['note'].startswith('The prover did not confirm this brief.') and 'The line-by-line version is the one the prover checked.' in b['note'] for b in st['briefs']), [b['note'] for b in st['briefs']][:1])
    check('V / each brief was read back twice, once after its rewrite', st['briefCalls'].count('readback') == 8, st['briefCalls'])
    s.close()

    # W. a writer that keeps leaving a line out: the lines themselves are shown, and they are the checked argument
    short = {'json': {'sentences': [{'text': 'Schools should end what harms students.', 'says': ['F1.P4']}]}}
    s = Page(pw, 'W a brief that leaves a line out', ARTIFACT, cfg={'construct': [{'json': EX}], 'brief': [short]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, briefStage='The prover confirmed all 4 briefs.')
    check('W / the lines of the argument stand in for the brief', len(st['briefs']) == 4 and all(b['ok'] and b['note'].startswith('These sentences are the lines of the argument themselves') for b in st['briefs']) and st['briefs'][0]['text'].endswith('Therefore: Secondary schools should stop starting lessons before 8:30 in the morning.'), st['briefs'][0])
    check('W / nothing is read back, since the lines are already formulas', 'readback' not in st['briefCalls'], st['briefCalls'])
    s.close()

    # X. the writer errors: the build finishes without briefs
    s = Page(pw, 'X the brief cannot be written', ARTIFACT, cfg={'construct': [{'json': EX}], 'brief': [{'error': 'upstream_error'}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, saved=True, sheets=[OK] * 4, briefs=[], progressTitle='This build finished, but one step did not',
             stages=['write:done', 'test:done', 'mend:skip', 'referee:done', 'cross:done', 'brief:fail', 'support:done'])
    s.close()

    # H. the hosted site: the server builds the prompt, and the page sends only the thesis and the notes
    s = Page(pw, 'H hosted', BASE + '/', hosted={'construct': [{'json': broken()}], 'mend': [{'json': FIX}]})
    s.build_mode()
    s.start(THESIS, notes='Keep it short.', depth='quick')
    st = s.settle()
    s.expect(st, error=None, sheets=[OK, OK, 'Valid, but a line does no work', OK], stages=['write:done', 'test:done', 'mend:done', 'referee:done', 'cross:done', 'brief:done', 'support:done'])
    check('H / on the quicker setting every call asks the model to think less', all(a['quick'] is True for a in s.asked), [a['quick'] for a in s.asked])
    check('H / the banner names the model', 'written by Test Model 7' in st['banner'], st['banner'])
    check('H / the page sent its calls with the site header', [a['stage'] for a in s.asked] == ['construct', 'mend', 'mend', 'referee', 'support'] and all(a['header'] == '1' for a in s.asked), [a['stage'] for a in s.asked])
    ref_args = s.asked[3]['args'][0]
    check('H / the referee is sent the sentences and not the formulas', 'ShouldEnd' not in json.dumps(ref_args) and len(ref_args['arguments']) == 4 and ref_args['arguments'][0]['lines'][0]['says'], json.dumps(ref_args)[:300])
    check('H / the report says who read the lines a second time', 'second reading by Test Model 7' in s.page.evaluate("() => document.querySelector('#breport .tally').textContent"))
    check('H / the first call carries only the thesis and the notes', s.asked[0]['args'] == [THESIS, 'Keep it short.'], s.asked[0]['args'])
    recorded = json.dumps([{'stage': a['stage'], 'args': a['args'], 'retry': a['retry']} for a in s.asked])
    out = subprocess.run(['node', '-e', """
const ask = require('./api/ask.js'); const g = require('./server/gateway.js');
const cfg = g.config({ SEQ_MODEL: 'm/x', SEQ_FREE: 'on' });
const calls = JSON.parse(require('fs').readFileSync(0, 'utf8'));
console.log(JSON.stringify(calls.map(c => { const o = ask.build(c, cfg); return o.prompt ? o.prompt.slice(0, 30) : o.code; })));
"""], input=recorded, capture_output=True, text=True, cwd=ROOT)
    built = json.loads(out.stdout or '[]')
    recorded_briefs = json.dumps([{'stage': a['stage'], 'args': a['args']} for a in s.brief_asked])
    out2 = subprocess.run(['node', '-e', """
const ask = require('./api/ask.js'); const g = require('./server/gateway.js');
const cfg = g.config({ SEQ_MODEL: 'm/x', SEQ_FREE: 'on' });
const calls = JSON.parse(require('fs').readFileSync(0, 'utf8'));
console.log(JSON.stringify(calls.map(c => { const o = ask.build(c, cfg); return o.prompt ? o.prompt.slice(0, 26) : o.code; })));
"""], input=recorded_briefs, capture_output=True, text=True, cwd=ROOT)
    built2 = json.loads(out2.stdout or '[]')
    check('H / the real route accepts the calls that write and read back the briefs', len(built2) >= 8 and set(built2) == {'You are the writing stage ', 'You are the read-back stag'}, sorted(set(built2)) or out2.stderr[-300:])
    check('H / the brief calls carry the site header and the quicker setting', all(a['header'] == '1' and a['quick'] is True for a in s.brief_asked) and len(s.brief_asked) >= 8, len(s.brief_asked))
    check('H / the real route accepts every call', built == ['You are the construction stage', 'You are the mending stage of a', 'You are the mending stage of a', 'You are the referee stage of a', 'You are the support stage of a'], built or out.stderr[-300:])
    s.close()

print('\n' + ('ALL PASSED' if not fails else 'FAILED: ' + ', '.join(fails)))
sys.exit(1 if fails else 0)
