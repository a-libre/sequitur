// The parts of the PDF export that need no browser: the paper size, the file name, where a page may be cut,
// which boxes move to the next sheet, and that the pinned libraries are the files the fingerprints describe.
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../src/pdfout.js');

let n = 0;
const ok = (cond, name) => { n++; assert.ok(cond, name); };
const eq = (a, b, name) => { n++; assert.deepStrictEqual(a, b, name); };

// paper
eq(P.paper('en-US').name, 'letter', 'United States English prints on letter');
eq(P.paper('es-MX').name, 'letter', 'Mexico prints on letter');
eq(P.paper('fr-CA').name, 'letter', 'Canada prints on letter');
eq(P.paper('en-GB').name, 'a4', 'British English prints on A4');
eq(P.paper('de-DE').name, 'a4', 'German prints on A4');
eq(P.paper('en').name, 'a4', 'a language with no region prints on A4');
eq(P.paper(undefined).name, 'a4', 'no language at all prints on A4');
for (const k of Object.keys(P.PAPERS)) {
  const p = P.PAPERS[k];
  ok(Math.abs(p.w / 96 * 72 - p.wpt) < 1 && Math.abs(p.h / 96 * 72 - p.hpt) < 1, k + ': the pixel size and the point size are the same sheet');
  ok(p.w > P.COLUMN + 80, k + ': the report column fits with a margin on each side');
}

// slug
eq(P.slug('Secondary schools should stop starting lessons before 8:30.'), 'secondary-schools-should-stop-starting-lessons-before-8-30', 'a title becomes a file name');
eq(P.slug(''), 'report', 'no title still gives a name');
eq(P.slug('   ???   '), 'report', 'a title of marks alone still gives a name');
ok(P.slug('x'.repeat(300)).length <= 60, 'a long title is cut');
ok(/^[a-z0-9-]+$/.test(P.slug('Caf\u00E9 & "quotes" / slashes \\ and\nnewlines')), 'only letters, digits and hyphens remain');

// cutAt
eq(P.cutAt(1000, 400, []), 1000, 'with no text the cut is at the foot of the sheet');
eq(P.cutAt(1000, 400, [[990, 1010]]), 990, 'a line across the foot moves the cut to just above it');
eq(P.cutAt(1000, 400, [[990, 1010], [968, 990]]), 990, 'the cut may fall between two lines that touch');
eq(P.cutAt(1000, 400, [[980, 1010], [960, 985]]), 960, 'overlapping lines are cleared together');
eq(P.cutAt(1000, 400, [[300, 1200]]), 1000, 'with nowhere safe above the floor the cut is at the foot');
eq(P.cutAt(1000.6, 400, [[1000.2, 1020]]), 1000, 'a line that begins at the foot is not cut');
eq(P.cutAt(1000, 400, [[100, 200], [1200, 1300]]), 1000, 'lines far away do not matter');
{
  // any cut returned crosses no line, unless nothing safe exists
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let t = 0; t < 300; t++) {
    const lines = []; let y = rnd() * 30;
    while (y < 1400) { const h = 14 + rnd() * 30; lines.push([y, y + h]); y += h + (rnd() < 0.3 ? rnd() * 40 : 0); }
    const target = 700 + rnd() * 400, floor = target - 500, c = P.cutAt(target, floor, lines);
    const crosses = lines.some((s) => s[0] + 0.5 < c && c < s[1] - 0.5);
    ok(c <= target && c > floor - 1 && !crosses, 'random lines, trial ' + t + ': the cut crosses no line');
  }
}

// pushable(top, bottom, pageTop, target, room)
ok(P.pushable(900, 1100, 0, 1000, 1000), 'a box across the foot moves');
ok(!P.pushable(700, 990, 0, 1000, 1000), 'a box that ends above the foot stays');
ok(!P.pushable(1010, 1200, 0, 1000, 1000), 'a box on the next sheet is left alone');
ok(!P.pushable(0, 1100, 0, 1000, 1000), 'a box that begins the sheet cannot move, or it would move forever');
ok(!P.pushable(100, 1100, 0, 1000, 1000), 'a box taller than a sheet is cut, not moved');
ok(P.pushable(1900, 2100, 1000, 2000, 1000), 'the same on a later sheet');
ok(!P.pushable(999.8, 1100, 0, 1000, 1000), 'a box that starts at the foot is already on the next sheet');

// the pinned libraries
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
eq(P.LIBS.length, 2, 'two libraries');
for (const l of P.LIBS) {
  const m = /^https:\/\/cdn\.jsdelivr\.net\/npm\/([a-z0-9-]+)@(\d+\.\d+\.\d+)\/(dist\/[A-Za-z0-9.-]+)$/.exec(l.cdn);
  ok(m, l.file + ': the CDN address names one exact version');
  eq(pkg.devDependencies[m[1]], m[2], l.file + ': the CDN version is the installed version');
  ok(m[3].endsWith(l.file), l.file + ': the CDN file is the file the site serves');
  const bytes = fs.readFileSync(path.join(__dirname, '..', 'node_modules', m[1], m[3]));
  eq(l.integrity, 'sha384-' + crypto.createHash('sha384').update(bytes).digest('base64'), l.file + ': the fingerprint is that of the installed file');
}

console.log('pdf export: ' + n + ' checks, all passed');
