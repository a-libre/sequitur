"""The PDF export, in a real browser, in both forms of the page.

On the site the file arrives as an ordinary download. Inside Claude the page hands the file to Claude's save service,
which this test replaces with a stand-in. Every file made is opened and looked at: it must be a PDF of whole sheets,
dark like the page, with empty margins, and no sheet may begin in the middle of a line of text.

Run after `node scripts/build.mjs`:  python3 tests/test_pdf.py
"""
import base64, http.server, io, json, os, re, subprocess, sys, tempfile, threading
from playwright.sync_api import sync_playwright
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
VERCEL = json.load(open(os.path.join(ROOT, 'vercel.json')))
SITE_HEADERS = [(h['key'], h['value']) for rule in VERCEL['headers'] if rule['source'] == '/(.*)' for h in rule['headers']]
LIBS = {
    'https://cdn.jsdelivr.net/npm/html2canvas-pro@2.6.9/dist/html2canvas-pro.min.js': 'node_modules/html2canvas-pro/dist/html2canvas-pro.min.js',
    'https://cdn.jsdelivr.net/npm/jspdf@4.2.1/dist/jspdf.umd.min.js': 'node_modules/jspdf/dist/jspdf.umd.min.js',
}
fails = []


def check(name, cond, extra=''):
    print(('ok   ' if cond else 'FAIL ') + name + ((' -> ' + str(extra)) if extra and not cond else ''))
    if not cond:
        fails.append(name)


def serve(folder, headers=()):
    class H(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=os.path.join(ROOT, folder), **kw)

        def end_headers(self):
            for k, v in headers:
                self.send_header(k, v)
            super().end_headers()

        def log_message(self, *a):
            pass
    s = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return 'http://127.0.0.1:%d' % s.server_address[1]


SITE = serve('public', SITE_HEADERS)
ART = serve('dist')
WORK = tempfile.mkdtemp(prefix='seqpdf-')
BG = (0x1C, 0x1B, 0x1A)


def look(name, data, paper, min_pages):
    """Opens a PDF and checks what a reader would see."""
    check(name + ' / the file is a PDF', data[:5] == b'%PDF-', data[:12])
    path = os.path.join(WORK, re.sub(r'[^a-z0-9]+', '-', name.lower()) + '.pdf')
    open(path, 'wb').write(data)
    info = subprocess.run(['pdfinfo', path], capture_output=True, text=True).stdout
    pages = int(re.search(r'Pages:\s+(\d+)', info).group(1))
    size = re.search(r'Page size:\s+([\d.]+) x ([\d.]+)', info)
    w, h = float(size.group(1)), float(size.group(2))
    want = (612, 792) if paper == 'letter' else (595.28, 841.89)
    check(name + ' / at least %d sheets' % min_pages, pages >= min_pages, pages)
    check(name + ' / the sheets are ' + paper, abs(w - want[0]) < 1 and abs(h - want[1]) < 1, (w, h))
    check(name + ' / the title is recorded in the file', re.search(r'Title:\s+\S', info) is not None and re.search(r'Creator:\s+Sequitur', info) is not None, info[:200])
    check(name + ' / under 600 KB a sheet', len(data) / pages < 600_000, len(data) / pages)
    subprocess.run(['pdftoppm', '-r', '96', '-png', path, path[:-4]], check=True)
    shots = sorted(f for f in os.listdir(WORK) if f.startswith(os.path.basename(path)[:-4] + '-') and f.endswith('.png'))
    near = lambda px, c=BG, d=14: all(abs(px[i] - c[i]) <= d for i in range(3))
    bright = lambda px: (px[0] * 299 + px[1] * 587 + px[2] * 114) / 1000 > 150
    margins, starts, dark, feet = [], [], [], []
    for n, f in enumerate(shots):
        im = Image.open(os.path.join(WORK, f)).convert('RGB')
        W, H = im.size
        px = im.load()
        # the margin above the report and the band between the report and the foot are empty
        top_clear = all(near(px[x, y]) for y in range(4, 48, 4) for x in range(0, W, 3))
        band_clear = all(near(px[x, y]) for y in range(H - 54, H - 42, 3) for x in range(0, W, 3))
        side_clear = all(near(px[x, y]) for y in range(0, H, 5) for x in list(range(0, 50, 5)) + list(range(W - 50, W, 5)))
        margins.append(top_clear and band_clear and side_clear)
        # the first row of the report on a later sheet holds no part of a letter
        if n > 0:
            starts.append(not any(bright(px[x, y]) for y in (52, 53) for x in range(0, W)))
        cells = [px[x, y] for y in range(0, H, 9) for x in range(0, W, 9)]
        dark.append(sum(1 for c in cells if sum(c) < 3 * 90) / len(cells) > 0.8)
        # the foot of every sheet carries its number
        feet.append(any(not near(px[x, y], d=30) for y in range(H - 36, H - 16) for x in range(W - 130, W - 60)))
    check(name + ' / every sheet has empty margins', all(margins), margins)
    check(name + ' / no sheet begins inside a line of text', all(starts), starts)
    check(name + ' / every sheet is dark, like the page', all(dark), dark)
    check(name + ' / every sheet is numbered at its foot', all(feet), feet)
    return pages


NOISE = ("violates the following Content Security Policy directive: \"base-uri 'none'\"", 'fonts.g', 'net::ERR_FAILED')


class Tab:
    def __init__(self, pw, name, url, locale='en-US', width=1200, init=None, routes=None, path='/'):
        self.name, self.errs, self.outside = name, [], []
        self.b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        self.ctx = self.b.new_context(viewport={'width': width, 'height': 900}, locale=locale, accept_downloads=True, color_scheme='dark')
        self.page = self.ctx.new_page()
        self.page.on('console', lambda m: m.type == 'error' and self.errs.append(m.text[:300]))
        self.page.on('pageerror', lambda e: self.errs.append('uncaught: ' + str(e)[:500]))
        self.base = url
        self.routes = routes or {}
        self.ctx.route('**/*', self.route)
        if init:
            self.page.add_init_script(init)
        self.page.goto(url + path)
        self.page.wait_for_function("() => document.documentElement.getAttribute('data-ready') === '1'", timeout=30000)
        self.page.wait_for_timeout(600)
        print('\n== ' + name)

    def route(self, route):
        url = route.request.url
        if url.startswith(self.base + '/api/status'):
            return route.fulfill(status=200, content_type='application/json', body=json.dumps({'free': True, 'model': {'label': 'Test Model 7'}, 'maxChars': 40000, 'artifactUrl': ''}))
        if url in self.routes:
            return route.fulfill(status=200, content_type='text/javascript', headers={'access-control-allow-origin': '*'}, body=self.routes[url])
        if url.startswith(self.base + '/') or url.startswith('https://fonts.googleapis.com/') or url.startswith('https://fonts.gstatic.com/') or url.startswith('blob:'):
            return route.continue_()
        self.outside.append(url)
        return route.abort()

    def build_example(self, view=None, open_lines=0):
        self.page.click('#modes [data-mode="build"]')
        self.page.click('[data-build="example"]')
        self.page.wait_for_selector('#breport .export')
        if view:
            self.page.click('#breport [data-view-to="%s"]' % view)
            self.page.wait_for_timeout(300)
        for _ in range(open_lines):
            self.page.locator('#breport .dg-open[aria-expanded="false"]:not(.todo)').first.click()
            self.page.wait_for_timeout(250)
        self.page.wait_for_timeout(500)
        return '#breport [data-build="pdf"]', '#bcopy-msg'

    def check_example(self):
        self.page.click('#modes [data-mode="check"]')
        self.page.click('#tabs [data-example]')
        self.page.wait_for_selector('#report .export', timeout=60000)
        self.page.wait_for_timeout(800)
        return '#report [data-act="pdf"]', '#copy-msg'

    def download(self, button):
        with self.page.expect_download(timeout=120000) as dl:
            self.page.click(button)
        path = os.path.join(WORK, 'dl-%d.pdf' % len(os.listdir(WORK)))
        dl.value.save_as(path)
        self.page.wait_for_timeout(400)
        return dl.value.suggested_filename, open(path, 'rb').read()

    def shown(self, sel):
        return self.page.evaluate("(s) => { const b = document.querySelector(s); return !!b && getComputedStyle(b).display !== 'none'; }", sel)

    def close(self, outside_ok=()):
        errs = [e for e in self.errs if not any(n in e for n in NOISE)]
        check(self.name + ' / no console errors', not errs, errs)
        other = [u for u in self.outside if u not in outside_ok]
        check(self.name + ' / no request to any other site', not other, other)
        self.b.close()


# What stands in for Claude's services inside the artifact: no model, and a save service that records what it is given.
def claude_stub(mode):
    return """
(() => {
  window.__saves = [];
  const downloads = { save: (req) => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      window.__saves.push({ filename: req.filename, isBlob: req.data instanceof Blob, type: req.data.type, size: req.data.size, b64: fr.result.split(',')[1] });
      if ('%(mode)s' === 'declined') reject({ code: 'declined', message: 'The viewer said no.' });
      else if ('%(mode)s' === 'nohost') reject({ code: 'host_unavailable', message: 'This app cannot save.' });
      else resolve({ status: 'saved' });
    };
    fr.readAsDataURL(req.data);
  }) };
  window.claude = { use: (name) => new Promise((res) => setTimeout(() => res(name === 'downloads' && '%(mode)s' !== 'absent' ? downloads : null), 150)) };
})();
""" % {'mode': mode}


with sync_playwright() as pw:
    # ---------------------------------------------------------------- A. the site, Build mode, summary
    t = Tab(pw, 'A. site, build summary', SITE)
    btn, msg = t.build_example()
    check('A / the PDF button is shown beside the Markdown button', t.shown(btn) and t.shown('#breport [data-build="copy"]'))
    before = t.page.inner_html('#breport')
    name, data = t.download(btn)
    check('A / the file is named after the thesis', re.match(r'^sequitur-secondary-schools-should-stop[a-z0-9-]*\.pdf$', name) is not None, name)
    pages = look('A', data, 'letter', 2)
    said = t.page.inner_text(msg)
    check('A / the page says how many sheets and that the text cannot be selected', ('%d pages' % pages) in said and 'cannot be selected' in said, said)
    check('A / the button works again afterwards', t.page.is_enabled(btn))
    after = t.page.inner_html('#breport')
    strip = lambda h: re.sub(r'<span class="fine" id="bcopy-msg"[^>]*>.*?</span>', '', h)
    check('A / the report on the page is untouched', strip(before) == strip(after))
    check('A / the page did not scroll or grow sideways', not t.page.evaluate("() => document.documentElement.scrollWidth > document.documentElement.clientWidth"))
    name2, data2 = t.download(btn)
    check('A / a second export gives the same number of sheets', look('A again', data2, 'letter', 2) == pages)
    t.close()

    # ---------------------------------------------------------------- B. the site, Build mode, full detail, A4, from a phone
    t = Tab(pw, 'B. site, build full detail, British phone', SITE, locale='en-GB', width=390)
    btn, msg = t.build_example(view='detail')
    name, data = t.download(btn)
    pages_b = look('B', data, 'a4', 6)
    check('B / the full detail takes more sheets than the summary', pages_b > pages, (pages_b, pages))
    t.close()

    # ---------------------------------------------------------------- C. the site, summary with lines opened
    t = Tab(pw, 'C. site, build summary with three lines opened', SITE)
    btn, msg = t.build_example(open_lines=3)
    name, data = t.download(btn)
    look('C', data, 'letter', 2)
    check('C / opened lines make the file larger than the closed summary', len(data) > len(data2), (len(data), len(data2)))
    t.close()

    # ---------------------------------------------------------------- D. the site, Check mode
    t = Tab(pw, 'D. site, check example', SITE)
    btn, msg = t.check_example()
    check('D / the PDF button is shown beside the Markdown button', t.shown(btn) and t.shown('#report [data-act="copy"]'))
    name, data = t.download(btn)
    check('D / the file is named after the text', re.match(r'^sequitur-[a-z0-9-]+\.pdf$', name) is not None and name != 'sequitur-report.pdf', name)
    look('D', data, 'letter', 4)
    t.close()

    # ---------------------------------------------------------------- E. inside Claude, with the save service
    libs = {u: open(os.path.join(ROOT, f), 'rb').read() for u, f in LIBS.items()}
    t = Tab(pw, 'E. inside Claude, save service present', ART, path='/artifact.html', init=claude_stub('ok'), routes=libs)
    btn, msg = t.build_example()
    t.page.wait_for_function("() => document.documentElement.getAttribute('data-pdf') === '1'", timeout=5000)
    check('E / the PDF button is shown once the save service answers', t.shown(btn))
    t.page.click(btn)
    t.page.wait_for_function("() => window.__saves.length === 1", timeout=120000)
    t.page.wait_for_timeout(400)
    s = t.page.evaluate("() => window.__saves[0]")
    check('E / the file is handed to the save service as a blob with a .pdf name', s['isBlob'] and re.match(r'^sequitur-[a-z0-9-]+\.pdf$', s['filename']) is not None, s['filename'])
    look('E', base64.b64decode(s['b64']), 'letter', 2)
    check('E / the page reports the sheets', 'pages' in t.page.inner_text(msg), t.page.inner_text(msg))
    btn2, msg2 = t.check_example()
    t.page.click(btn2)
    t.page.wait_for_function("() => window.__saves.length === 2", timeout=120000)
    s2 = t.page.evaluate("() => window.__saves[1]")
    look('E check', base64.b64decode(s2['b64']), 'letter', 4)
    t.close()

    # ---------------------------------------------------------------- F. inside Claude, no save service
    t = Tab(pw, 'F. inside Claude, no save service', ART, path='/artifact.html', init=claude_stub('absent'), routes=libs)
    btn, msg = t.build_example()
    t.page.wait_for_timeout(600)
    check('F / the PDF button is hidden', not t.shown(btn))
    check('F / the Markdown button is still there', t.shown('#breport [data-build="copy"]'))
    btn2, _ = t.check_example()
    check('F / hidden in the check report too', not t.shown(btn2) and t.shown('#report [data-act="copy"]'))
    t.close()

    # ---------------------------------------------------------------- G. the viewer says no, and an app that cannot save
    for mode, want in (('declined', 'cancelled'), ('nohost', 'cannot save files')):
        t = Tab(pw, 'G. inside Claude, save ' + mode, ART, path='/artifact.html', init=claude_stub(mode), routes=libs)
        btn, msg = t.build_example()
        t.page.wait_for_function("() => document.documentElement.getAttribute('data-pdf') === '1'", timeout=5000)
        t.page.click(btn)
        t.page.wait_for_function("() => window.__saves.length === 1", timeout=120000)
        t.page.wait_for_timeout(400)
        said = t.page.inner_text(msg)
        check('G %s / the page says so plainly' % mode, want in said and 'pages' not in said, said)
        check('G %s / the button works again' % mode, t.page.is_enabled(btn))
        t.close()

    # ---------------------------------------------------------------- H. a library that is not the pinned file is refused
    bad = dict(libs)
    first = list(bad)[0]
    bad[first] = bad[first] + b'\n;window.__tampered = true;'
    t = Tab(pw, 'H. inside Claude, a changed library', ART, path='/artifact.html', init=claude_stub('ok'), routes=bad)
    btn, msg = t.build_example()
    t.page.wait_for_function("() => document.documentElement.getAttribute('data-pdf') === '1'", timeout=5000)
    t.page.click(btn)
    t.page.wait_for_function("(m) => /could not be loaded/.test(document.querySelector(m).textContent)", arg=msg, timeout=30000)
    check('H / the changed file never ran', t.page.evaluate("() => window.__tampered !== true"))
    check('H / nothing was saved', t.page.evaluate("() => window.__saves.length") == 0)
    check('H / the button works again', t.page.is_enabled(btn))
    t.errs = [e for e in t.errs if 'integrity' not in e.lower()]
    t.close()

print('\n' + ('ALL PASSED' if not fails else 'FAILED: ' + '; '.join(fails)))
sys.exit(1 if fails else 0)
