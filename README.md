# Sequitur

An argument checker. Paste a paper, an essay or a post, and Sequitur

1. maps the argument,
2. writes each inference in formal logic,
3. tests each inference with a prover that runs in the browser,
4. finds the unstated premises that the conclusion needs, and has the prover confirm them,
5. recomputes the statistics that the text reports, and
6. judges the steps that no logic can certify.

Every finding is labelled as machine-checked or judged.

## Two forms of one page

The same sources build two things (`node scripts/build.mjs`):

| Output | Where it runs | Who pays for the language model |
| --- | --- | --- |
| `public/` | The hosted site on Vercel | The site's free allowance, or the visitor's own Anthropic API key |
| `dist/artifact.html` | Inside Claude, as an artifact | The viewer's own Claude plan |

The page decides which mode it is in when it loads. If Claude's artifact runtime is present, it uses that. Otherwise it asks `/api/status` what the site offers.

## Layout

| Path | What it holds |
| --- | --- |
| `src/engine.js` | Parser, prover, model finder and modal logics. No dependencies. |
| `src/stats.js` | Recomputation of reported statistics. |
| `src/prompts.js` | The prompt for each stage. The browser and the server share this file. |
| `src/examples.js` | Three worked examples, analysed in advance. |
| `src/app.js`, `src/page.html` | The pipeline and the page. |
| `api/ask.js` | Runs one stage of a free check through Vercel AI Gateway. The prompt is built on the server. |
| `api/read.js` | Fetches a page that a visitor links to, and returns its text. |
| `api/status.js` | Says whether free checks are on, and which model reads them. |
| `server/` | The gateway call, the request guards, the network guard and the text extraction. |
| `tests/` | Engine, statistics, server and browser tests. |

## Settings

The settings live in `sequitur.config.json`, so changing one is a commit. An environment variable in Vercel overrides the file. No API key is stored: a deployed function authenticates to AI Gateway with the project's OIDC token.

| Key in the file | Environment variable | Meaning |
| --- | --- | --- |
| `free` | `SEQ_FREE` | `true` in the file, or `on` in the variable, offers free checks. |
| `model` | `SEQ_MODEL` | The AI Gateway model that reads free checks, for example `anthropic/claude-haiku-5.5`. |
| `maxChars` | `SEQ_MAX_CHARS` | The longest text a free check reads. |
| `maxOutput` | `SEQ_MAX_OUTPUT` | The most tokens one answer may use. |
| `artifactUrl` | `SEQ_ARTIFACT_URL` | The address of Sequitur inside Claude. The site offers it as an alternative when it is set. |
| `rateMax` | `SEQ_RATE_MAX` | The most model calls one address may make in ten minutes. One check makes about six. The default is 60. |
| `allowModels` | `SEQ_ALLOW_MODELS` | Extra models that a request may name. This is honoured on preview deployments only, and is used for model tests. |

## Spending limits

Three things limit what free checks can cost.

1. An AI Gateway budget on the Vercel project is the hard monthly limit. When it is reached, the gateway refuses further calls, and the page offers visitors their own key instead.
2. A firewall rule limits how many calls one address can make.
3. `api/ask.js` only runs Sequitur's own stages, caps the length of the text, and keeps a small in-memory limit per address.

## A visitor's own key

A visitor can enter an Anthropic API key. The key is sent from the browser straight to `api.anthropic.com`. It is never sent to this site. The site's content security policy forbids inline scripts and scripts from other hosts.

## Tests

```
npm install
node scripts/build.mjs
npm test                       # engine, statistics and server
python3 tests/test_pipeline.py # the Claude form, with scripted answers
python3 tests/test_hosted.py   # the hosted form, with scripted answers
```

The two browser suites need Python with Playwright, and Chrome at `/usr/bin/google-chrome`.
