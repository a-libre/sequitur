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
EX = json.loads(subprocess.check_output(['node', '-e', "console.log(JSON.stringify(require('" + ROOT + "/src/examples.js').BUILD_EXAMPLE))"]))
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

MOCK = r"""
(() => {
  const cfg = __CFG__;
  const log = []; window.__mockLog = log;
  const stageOf = (p) => p.startsWith('You are the construction stage') ? 'construct' : p.startsWith('You are the mending stage') ? 'mend' : 'other';
  const counts = {};
  const sample = (input, opts) => new Promise((resolve, reject) => {
    const stage = stageOf(input);
    counts[stage] = (counts[stage] || 0) + 1;
    log.push({ stage, tier: opts && opts.modelTier, prompt: input });
    const script = cfg[stage] || [], step = script[Math.min(counts[stage], script.length) - 1];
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
    sheets: q('#breport .sheet .sheet-verdict .chip').map(c => c.textContent),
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
    def __init__(self, pw, name, url, cfg=None, hosted=None):
        self.name, self.asked, self.errs, self.outside, self.hosted = name, [], [], [], hosted
        self.b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        self.ctx = self.b.new_context(viewport={'width': 390, 'height': 844})
        self.page = self.ctx.new_page()
        self.page.on('console', lambda m: m.type == 'error' and self.errs.append(m.text[:300]))
        self.page.on('pageerror', lambda e: self.errs.append('uncaught: ' + str(e)[:500]))
        if cfg is not None:
            self.page.add_init_script(MOCK.replace('__CFG__', json.dumps(cfg)))
        if hosted is not None:
            self.ctx.route('**/*', self.route)
        self.page.goto(url)
        self.page.wait_for_timeout(700)
        print('\n== ' + name)

    def route(self, route):
        req, url = route.request, route.request.url
        if url.startswith(BASE + '/api/status'):
            return route.fulfill(status=200, content_type='application/json', body=json.dumps({'free': True, 'model': {'label': 'Test Model 7'}, 'maxChars': 40000, 'artifactUrl': ''}))
        if url.startswith(BASE + '/api/ask'):
            body = json.loads(req.post_data)
            self.asked.append({'stage': body['stage'], 'args': body['args'], 'retry': body.get('retry'), 'header': req.headers.get('x-sequitur')})
            script = self.hosted.get(body['stage'], [])
            n = len([a for a in self.asked if a['stage'] == body['stage']])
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
    s.page.click('#modes [data-mode="check"]')
    s.page.wait_for_timeout(300)
    s.expect(s.snap(), mode='check', checkShown=True, buildShown=False, runLabel='Check this argument')
    s.close()

    # B. a build from start to finish, with a thorough setting, then a reload
    s = Page(pw, 'B build', ARTIFACT, cfg={'construct': [{'json': EX}]})
    s.build_mode()
    s.start(THESIS, notes='Use what is known about teenagers and sleep.')
    st = s.settle()
    s.expect(st, source='live', error=None, sheets=[OK] * 4, stages=['write:done', 'test:done', 'mend:skip', 'cross:done'], calls=['construct:complex'],
             saved=True, tabs=['Later school start', 'Your last build*'], cruxBlocks=3, progressTitle=None)
    check('B / the banner says what wrote it', st['banner'].startswith('Built for your thesis') and 'thorough setting' in st['banner'], st['banner'])
    prompt = s.page.evaluate("() => window.__mockLog[0].prompt")
    check('B / the prompt carries the thesis and the notes', THESIS in prompt and 'Use what is known about teenagers and sleep.' in prompt)
    s.page.evaluate("""() => { const el = document.querySelector('[data-conf="F2.3"]'); el.value = 90; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }""")
    s.page.reload()
    s.page.wait_for_timeout(900)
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
    s.expect(st, error=None, stages=['write:done', 'test:done', 'mend:done', 'cross:done'], calls=['construct:default', 'mend:default', 'mend:default'],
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
    s.expect(st, error=None, sheets=['Does not follow', OK, 'Valid, but a line does no work', OK], counter=1, cruxBlocks=2, stages=['write:done', 'test:done', 'mend:done', 'cross:done'])
    check('D / a failed argument has no confidence controls', st['sliders'] == 7, st['sliders'])
    s.close()

    # E. a rewrite that errors leaves the first drafts on the page
    s = Page(pw, 'E mend errors', ARTIFACT, cfg={'construct': [{'json': broken()}], 'mend': [{'error': 'upstream_error'}]})
    s.build_mode()
    s.start(THESIS)
    st = s.settle()
    s.expect(st, error=None, sheets=['Does not follow', OK, 'Valid, but a line does no work', OK], stages=['write:done', 'test:done', 'mend:fail', 'cross:done'], saved=True)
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

    # H. the hosted site: the server builds the prompt, and the page sends only the thesis and the notes
    s = Page(pw, 'H hosted', BASE + '/', hosted={'construct': [{'json': broken()}], 'mend': [{'json': FIX}]})
    s.build_mode()
    s.start(THESIS, notes='Keep it short.')
    st = s.settle()
    s.expect(st, error=None, sheets=[OK, OK, 'Valid, but a line does no work', OK], stages=['write:done', 'test:done', 'mend:done', 'cross:done'])
    check('H / the banner names the model', 'written by Test Model 7' in st['banner'], st['banner'])
    check('H / the page sent its calls with the site header', [a['stage'] for a in s.asked] == ['construct', 'mend', 'mend'] and all(a['header'] == '1' for a in s.asked), [a['stage'] for a in s.asked])
    check('H / the first call carries only the thesis and the notes', s.asked[0]['args'] == [THESIS, 'Keep it short.'], s.asked[0]['args'])
    recorded = json.dumps([{'stage': a['stage'], 'args': a['args'], 'retry': a['retry']} for a in s.asked])
    out = subprocess.run(['node', '-e', """
const ask = require('./api/ask.js'); const g = require('./server/gateway.js');
const cfg = g.config({ SEQ_MODEL: 'm/x', SEQ_FREE: 'on' });
const calls = JSON.parse(require('fs').readFileSync(0, 'utf8'));
console.log(JSON.stringify(calls.map(c => { const o = ask.build(c, cfg); return o.prompt ? o.prompt.slice(0, 30) : o.code; })));
"""], input=recorded, capture_output=True, text=True, cwd=ROOT)
    built = json.loads(out.stdout or '[]')
    check('H / the real route accepts every call', built == ['You are the construction stage', 'You are the mending stage of a', 'You are the mending stage of a'], built or out.stderr[-300:])
    s.close()

print('\n' + ('ALL PASSED' if not fails else 'FAILED: ' + ', '.join(fails)))
sys.exit(1 if fails else 0)
