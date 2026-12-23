// Builds the two forms of the page from the same sources.
//   public/             the hosted site: separate script files, so the site can forbid inline scripts
//   dist/artifact.html  one self-contained file, for the copy that runs inside Claude
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFileSync(join(root, 'src', name), 'utf8');
const SCRIPTS = ['engine.js', 'stats.js', 'prompts.js', 'examples.js', 'brief.js', 'build.js', 'app.js'];
const page = read('page.html');
for (const mark of ['<!--HTML_ATTRS-->', '<!--SCRIPTS-->']) {
  if (page.split(mark).length !== 2) throw new Error('the page template needs exactly one ' + mark);
}
const sources = Object.fromEntries(SCRIPTS.map((n) => [n, read(n)]));

// ---- one file, for Claude
for (const [name, src] of Object.entries(sources)) {
  if (/<\/script/i.test(src)) throw new Error(name + ' contains a closing script tag');
}
const inline = SCRIPTS.map((n) => (n === 'engine.js' ? '<script id="engine">' : '<script>') + '\n' + sources[n] + '\n</script>').join('\n');
mkdirSync(join(root, 'dist'), { recursive: true });
const artifact = page.replace('<!--HTML_ATTRS-->', '').replace('<!--SCRIPTS-->', () => inline);
writeFileSync(join(root, 'dist', 'artifact.html'), artifact);

// ---- the hosted site
const out = join(root, 'public');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'vendor', 'pdfjs'), { recursive: true });
const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 10);
const tags = [];
let engineUrl = '';
for (const name of SCRIPTS) {
  const url = '/' + name + '?v=' + hash(sources[name]);
  if (name === 'engine.js') engineUrl = url;
  writeFileSync(join(out, name), sources[name]);
  tags.push('<script src="' + url + '"></script>');
}
// the prover runs in a worker, so a long search never freezes the page
const worker = 'importScripts(' + JSON.stringify(engineUrl) + ');\n' +
  'self.onmessage=function(e){var d=e.data,o;try{o={id:d.id,ok:true,value:SequiturLogic[d.fn](d.arg)};}catch(x){o={id:d.id,ok:false,error:String(x&&x.message||x)};}self.postMessage(o);};\n';
writeFileSync(join(out, 'worker.js'), worker);
const pdfjs = join(root, 'node_modules', 'pdfjs-dist', 'build');
if (!existsSync(join(pdfjs, 'pdf.min.js'))) throw new Error('pdfjs-dist is not installed: run npm install first');
for (const f of ['pdf.min.js', 'pdf.worker.min.js']) cpSync(join(pdfjs, f), join(out, 'vendor', 'pdfjs', f));
// pdf.js is Apache-2.0: its licence travels with the copy this site serves
cpSync(join(root, 'node_modules', 'pdfjs-dist', 'LICENSE'), join(out, 'vendor', 'pdfjs', 'LICENSE'));
const attrs = ' data-mode="site" data-worker="/worker.js?v=' + hash(worker) + '" data-pdfjs="/vendor/pdfjs/"';
writeFileSync(join(out, 'index.html'), page.replace('<!--HTML_ATTRS-->', attrs).replace('<!--SCRIPTS-->', () => tags.join('\n')));
writeFileSync(join(out, 'robots.txt'), 'User-agent: *\nAllow: /\nDisallow: /api/\n');

console.log('dist/artifact.html', Buffer.byteLength(artifact), 'bytes');
console.log('public/ written with', SCRIPTS.length, 'scripts');
