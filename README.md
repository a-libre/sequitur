# Sequitur

Live site: [sequitur.fyi](https://sequitur.fyi)

A logic engine for arguments. It does two things.

## Checking an argument

Paste a paper, an essay or a post, and Sequitur

1. maps the argument,
2. writes each inference in formal logic,
3. tests each inference with a prover that runs in the browser,
4. finds the unstated premises that the conclusion needs, and has the prover confirm them,
5. recomputes the statistics that the text reports, and
6. judges the steps that no logic can certify.

Every finding is labelled as machine-checked or judged.

## Building an argument

Give Sequitur a thesis, with notes if you have any, and it

1. writes the two strongest arguments for the thesis and the two strongest against it, in first-order logic with one shared vocabulary, each by the shortest honest route,
2. has the prover test each one: the premises must entail the conclusion, every premise must be needed, the premises must be consistent, and no premise may restate the conclusion or merely link the others to it,
3. sends the arguments that fail back to be rewritten, at most twice, and shows a failure as a failure if it remains,
4. has every line read a second time by a referee that looks for counterexamples, rewrites an argument once if a line falls, and marks the lines that still fall,
5. finds where the two sides collide: the smallest group of lines from an argument for and an argument against that cannot all be true,
6. does the confidence arithmetic: you set your confidence in each line, and the page gives the least confidence that logic lets you have in the conclusion, and
7. builds the tree: under every line it writes a smaller argument whose conclusion is exactly that line, or marks the line as a leaf and says what it rests on. The prover tests each of these too. One level is built with the arguments, and deeper levels are built when a reader opens a line.

The result opens as a summary: one small diagram per argument, with a short form of each line, a dot for its rating, and the place where the two sides clash. A switch shows the full detail, with formulas, objections, counterexamples and the prover's own derivations.

The conclusion of each argument is fixed by the code, not by the model. An argument for the thesis must prove the thesis formula, and an argument against it must prove its negation.

A valid argument shows what a thesis costs. It does not show that the thesis is true. The prover checks the formulas. Whether each line is true, and whether each formula says what its sentence says, are judgments, and the page labels them as such. The referee's verdicts are judgments as well: the same model that wrote a line reads it again under instructions to knock it down, which catches some bad lines and wrongly rejects some good ones.

The confidence floor is `max(0, 1 - sum of (1 - p))` over the lines of an argument. It holds whatever the dependence between the lines. The page also shows the product of the confidences, which is the floor if the lines are independent. If the floors of an argument for and an argument against add up to more than 100%, the page says that the confidences contradict each other.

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
| `src/examples.js` | Three worked checks and one worked build, analysed in advance. |
| `src/build.js` | The build mode: the run, the collisions, the confidence arithmetic and its report. |
| `src/app.js`, `src/page.html` | The pipeline and the page. |
| `api/ask.js` | Runs one stage of a free check or a free build through Vercel AI Gateway. The prompt is built on the server. |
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
| `rateMax` | `SEQ_RATE_MAX` | The most model calls one address may make in ten minutes. One check makes about six, and one build makes four to eight. The default is 60. |
| `allowModels` | `SEQ_ALLOW_MODELS` | Extra models that a request may name. This is honoured on preview deployments only, and is used for model tests. |

## Choosing the model

Free checks are read by `openai/gpt-oss-120b`, an open-weights model. It was chosen on 17 December 2026 by running the real pipeline on five texts:

| Model | Result |
| --- | --- |
| `openai/gpt-oss-120b` | Clean formulas, found the planted errors, about 1 cent and 45 seconds per check. Chosen. |
| `openai/gpt-5-mini` | The same quality on the worked examples, at about four times the cost and more than twice the time. |
| `openai/gpt-4.1-mini` | Wrote premises that restate the conclusion, which makes a weak argument look valid. Rejected. |
| `google/gemini-2.5-flash-lite` | Fast and cheap, but its formulas often failed to parse and it missed the planted errors. Rejected. |
| `google/gemini-2.5-flash` | Five to ten cents per check, and answers cut short. Rejected. |
| `alibaba/qwen4-35b-a3b` | Several minutes per check, and answers cut short. Rejected. |

To compare models again:

1. On a branch, set `free` to `true` and list the candidates in `allowModels`. Push the branch, so that Vercel builds a preview of it.
2. `python3 scripts/model_screen.py --site <preview address> --share <share link> --models-from-branch <branch>` tries every listed model on the formal-logic step. It shows which models the account can use and which write formulas the prover accepts. It costs money for every model that answers, so keep the list short.
3. `python3 scripts/model_test.py all --site <preview address> --share <share link> --models a/b,c/d` runs the whole pipeline for a shortlist, and `python3 scripts/model_test.py score` prints the comparison.
4. Put the winner in `model` on the main branch.

An AI Gateway account without purchased credits can use only some models, and each of those only a few times a minute. The server waits and asks again when a model is rate limited. Buying credits removes both restrictions.

## Spending limits

Three things limit what free checks can cost.

1. An AI Gateway budget on the Vercel project is the hard monthly limit. When it is reached, the gateway refuses further calls, and the page offers visitors their own key instead. An account without purchased credits is limited by its free monthly credit instead.
2. `api/ask.js` only runs Sequitur's own stages, caps the length of the text, and limits how many calls one address can make in ten minutes (`rateMax`). That limit is held in memory, so it only blunts bursts.
3. A rate-limit rule in the Vercel Firewall for `/api/ask` and `/api/read` holds across server instances, which the in-memory limit does not. Add one to any deployment that offers free checks.

## Run your own copy

1. Fork this repository and import the fork into Vercel. `vercel.json` holds the build settings, so there is nothing to configure.
2. Free checks call Vercel AI Gateway with the project's own OIDC token, so the Vercel account that owns the project pays for them. Set `free` to `false` in `sequitur.config.json` if visitors should bring their own Anthropic API key instead.
3. If you keep free checks on, set a monthly AI Gateway budget on the project before you share its address.

## A visitor's own key

A visitor can enter an Anthropic API key. The key is sent from the browser straight to `api.anthropic.com`. It is never sent to this site. The site's content security policy forbids inline scripts and scripts from other hosts.

## Tests

```
npm install
node scripts/build.mjs
npm test                        # engine, statistics, build mode and server
python3 tests/test_pipeline.py  # checking, in the Claude form, with scripted answers
python3 tests/test_hosted.py    # checking, in the hosted form, with scripted answers
python3 tests/test_buildmode.py # building, in both forms, with scripted answers
```

The three browser suites need Python with Playwright, and Chrome at `/usr/bin/google-chrome`.

## License

Sequitur is released under the [MIT License](LICENSE).

It uses this third-party software, each under its own license:

| Software | License | Where it is used |
| --- | --- | --- |
| [pdf.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`) | Apache-2.0 | Reads PDF files in the browser. The hosted site serves a copy from `/vendor/pdfjs/`. |
| [Readability](https://github.com/mozilla/readability) | Apache-2.0 | Extracts the text of a linked page on the server. |
| [linkedom](https://github.com/WebReflection/linkedom) | ISC | Parses a linked page on the server. |
| [undici](https://github.com/nodejs/undici) | MIT | Fetches a linked page on the server. |

The page loads the Inter and Geist Mono typefaces from Google Fonts. Both are under the SIL Open Font License.
