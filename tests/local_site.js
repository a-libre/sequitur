'use strict';
/* A stand-in for the deployed site, for trying the model-test harness without spending anything.
 * It runs the real /api/ask route, with the gateway replaced by canned answers taken from the worked examples.
 *   node tests/local_site.js 8787 */
const http = require('node:http');
const EX = require('../src/examples.js');
process.env.SEQ_FREE = 'on';
process.env.SEQ_MODEL = 'anthropic/claude-haiku-5.5';
process.env.SEQ_ALLOW_MODELS = 'anthropic/claude-haiku-5.5,openai/gpt-5.6-luna';
const ask = require('../api/ask.js');
const STAGES = [['You are the first stage', 'map'], ['You are the second stage', 'formal'], ['You are the repair stage', 'repairs'], ['You are the extraction stage', 'numbers'], ['You are the final stage', 'appraisal']];
global.fetch = async (url, init) => {
  const body = JSON.parse(init.body), prompt = body.messages[0].content;
  const ex = EX.find((e) => prompt.includes(e.text.slice(0, 80)));
  const stage = STAGES.find(([start]) => prompt.startsWith(start));
  const answer = ex && stage ? ex[stage[1]] : { fixes: [] };
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }], usage: { prompt_tokens: Math.round(prompt.length / 4), completion_tokens: Math.round(JSON.stringify(answer).length / 4) } }), { status: 200 });
};
http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    if (req.url !== '/api/ask') { res.statusCode = 404; return res.end('{}'); }
    try { req.body = JSON.parse(raw); } catch (e) { req.body = null; }
    req.headers['x-vercel-oidc-token'] = 'local';
    ask(req, res);
  });
}).listen(Number(process.argv[2]) || 8787, '127.0.0.1', () => console.log('listening'));
