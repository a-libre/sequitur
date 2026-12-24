# Sequitur

Live site: [sequitur.fyi](https://sequitur.fyi)

A logic engine for arguments. It does two things.

## Checking an argument

Paste a paper, an essay or a post, and Sequitur

1. maps the argument,
2. writes each inference in formal logic,
3. tests each inference with a prover that runs in the browser,
4. finds the unstated premises that the conclusion needs, and has the prover confirm them,
5. recomputes the statistics that the text reports,
6. judges the steps that no logic can certify, and
7. writes the checked argument as a short piece of plain prose, and has the prover test that prose.

Every finding is labelled as machine-checked or judged.

### The verdict

The language model does not choose the verdict. It rates each added premise and each step that is not deductive, and `src/verdict.js` works the verdict out from those ratings and the prover's results.

1. A line of support is as weak as the weakest thing it needs: an added premise, the step itself, or an earlier conclusion that it uses. A premise that the proof does not need is ignored.
2. If the author supports a claim in more than one way, one sound line of support is enough. If no line is sound, the claim is as weak as the line that was written out in logic.
3. Only what the main conclusion rests on counts. A weak side argument does not lower the verdict.

| Weakest rating on the way to the conclusion | Verdict |
| --- | --- |
| Nothing had to be added, and every step is deductive | The conclusion follows |
| Plausible premises and moderate steps, or better | It follows, given reasonable unstated premises |
| A contestable premise or a weak step | It depends on contestable unstated premises |
| A doubtful or contradicted premise, an unsupported step, or an argument with no valid version | The conclusion does not follow |

A low rating must name a rival and give a positive reason to think that the rival holds in this case. If the reason is missing, the page raises the rating to plausible or moderate. If the model leaves something unrated, it is asked once more.

`tests/verdict_cases/cases.json` holds the short arguments used to calibrate the ratings, in sound and flawed pairs built on the same facts. A change to the prompts for mapping or judging should be run against them.

### The plain-language brief

The report opens with the argument as ordinary prose, above the formal detail. The brief is the shortest version of the argument that is formally valid, so it includes the premises that had to be added.

- **It is written from the proof, not from the original text.** The writer is given the lines the prover accepted and nothing else. Each sentence names the lines it states, so the page knows which sentences the author never wrote. Those sentences begin "The argument assumes that", and the page marks each one "added" with its rating.
- **The prose itself is tested.** A second call turns the sentences back into logic without seeing the proof. The prover then checks that each conclusion in the brief follows from the sentences that state its reasons, and that the final sentence is logically equivalent to the conclusion tested. The page reports the result, including when the prover does not confirm the brief.
- **A draft gets one rewrite.** A draft is sent back once if it leaves out a line, blurs which lines were added, breaks the writing rules below, or fails the prover's test. If a draft still leaves out a line, the page shows the checked lines themselves in place of the prose.
- **A brief exists only for a valid argument.** If the prover found no valid version of some step, nothing is written.

A valid brief is not a true one. The brief can rest on an added premise that is doubtful, which is why the ratings stay attached to it.

#### How the brief is written

These are the rules the writer is given. They live in `BRIEF_STYLE` in `src/prompts.js`, and `src/brief.js` checks a draft against the ones a program can check.

1. Purpose. The brief is the argument in ordinary prose, for a reader who will not read the logic. It says what the claims say and nothing more.
2. Register. Write plainly and in an understated way, as a careful person explains an argument to a colleague. Do not try to be bold, clever, casual or persuasive. The argument speaks for itself.
3. No commentary. Do not judge the argument, praise it or doubt it. Do not write verdicts such as "That does not follow" or "This is the key point". Do not use emphasis words such as "clearly", "obviously", "of course", "simply" or "in fact". Do not ask questions and do not address the reader. Do not write "I" or "we" unless the claim itself is about "I" or "we".
4. One claim per sentence. Each sentence states one claim from the list, in full, as a complete grammatical sentence. Keep a sentence under 30 words where you can. Punctuate with commas and full stops. Do not use semicolons, colons, dashes, brackets, question marks or exclamation marks.
5. Clear reference. The reader must never have to look back to find what a word refers to. Use "it", "they", "this" or "that" only when the noun it stands for is in the same sentence and nothing else in that sentence could be meant. Otherwise repeat the noun: write "the precautions", not "they". Never begin a sentence with "It", "They", "This" or "That" standing alone.
6. One name for one thing. Once you call something "the worry", call it "the worry" every time. Do not vary a term for the sake of style.
7. Concrete words. Prefer the plain, specific word to the abstract one. Write "the alignment worry expects no serious harm from today's systems", not "the observation is predicted by the hypothesis". Do not use the vocabulary of logic, such as "premise", "entails", "predicate" or "formula", and do not use symbols.
8. Ordinary sentence shapes. The claims in the list are worded to mirror formulas, so do not copy their wording. Say each claim the way a person would say it. Write "When a feared harm depends on conditions that are not yet present, the absence of the harm so far is only weak evidence against the worry", not "For every feared harm, if it depends on conditions that are not yet present, then its absence so far is only weak evidence that the worry about it is unfounded". Do not begin a sentence with "For every", "For all" or "For any".
9. Same strength. Say exactly as much as the claim says. Keep "all" as "all", "some" as "some", "may" as "may" and "should" as "should". A general rule stays general: word it plainly, but do not replace it with one example of it.
10. Order and links. Keep the claims in the order given, so that each conclusion comes after the claims it follows from. Begin a sentence that states a conclusion with "So" or "Therefore". Do not add other linking words that assert a connection the claims do not state.
11. Added claims. A claim with the role "added" was not stated by the author. Give it a sentence of its own that begins "The argument assumes that". Never blend an added claim into another sentence.
12. Nothing else. Do not add an introduction, a summary, an example, a qualification or a closing remark. Every sentence states at least one claim from the list, and every claim on the list is stated.

## Building an argument

Give Sequitur a thesis, with notes if you have any, and it

1. writes the two strongest arguments for the thesis and the two strongest against it, in first-order logic with one shared vocabulary, each by the shortest honest route,
2. has the prover test each one: the premises must entail the conclusion, every premise must be needed, the premises must be consistent, and no premise may restate the conclusion or merely link the others to it,
3. sends the arguments that fail back to be rewritten, at most twice, and shows a failure as a failure if it remains,
4. has every line read a second time by a referee that looks for counterexamples, rewrites an argument once if a line falls, and marks the lines that still fall,
5. finds where the two sides collide: the smallest group of lines from an argument for and an argument against that cannot all be true,
6. does the confidence arithmetic: you set your confidence in each line, and the page gives the least confidence that logic lets you have in the conclusion,
7. writes each argument as a short piece of plain prose, has a second reading turn the prose back into logic without seeing the argument, and has the prover test that the conclusion still follows, and
8. builds the tree: under every line it writes a smaller argument whose conclusion is exactly that line, or marks the line as a leaf and says what it rests on. The prover tests each of these too. One level is built with the arguments, and deeper levels are built when a reader opens a line.

The result opens as a summary: one small diagram per argument, with a short form of each line, a dot for its rating, and the place where the two sides clash. A switch shows the full detail, with formulas, objections, counterexamples and the prover's own derivations.

The conclusion of each argument is fixed by the code, not by the model. An argument for the thesis must prove the thesis formula, and an argument against it must prove its negation.

A valid argument shows what a thesis costs. It does not show that the thesis is true. The prover checks the formulas. Whether each line is true, and whether each formula says what its sentence says, are judgments, and the page labels them as such. The referee's verdicts are judgments as well: the same model that wrote a line reads it again under instructions to knock it down, which catches some bad lines and wrongly rejects some good ones.

The confidence floor is `max(0, 1 - sum of (1 - p))` over the lines of an argument. It holds whatever the dependence between the lines. The page also shows the product of the confidences, which is the floor if the lines are independent. If the floors of an argument for and an argument against add up to more than 100%, the page says that the confidences contradict each other.

## Exporting a result

Every report, in both modes, has two export buttons.

- **Markdown.** The report as plain text, copied to the clipboard.
- **PDF.** The report as it looks on the page, in the same design, as a file to share. It shows what is on screen: the summary or the full detail, with the lines that are open.

The PDF is made in the browser (`src/pdfout.js`), and the report is not sent to a server. The page lays a copy of the report out in sheets, letter in North America and A4 elsewhere. A box that a page break would cut is moved whole to the next sheet, a heading stays with what it heads, and no cut crosses a line of text. [html2canvas-pro](https://github.com/yorickshan/html2canvas-pro) draws each sheet and [jsPDF](https://github.com/parallax/jsPDF) writes the file. Both load only when a PDF is asked for, and the browser refuses either file if it does not match its pinned fingerprint.

Each sheet is a picture, so the text of the PDF cannot be selected or searched, and a long report makes a file of a few megabytes. The Markdown copy is the export to use for text.

On the hosted site the file is an ordinary download. Inside Claude a page may not start a download itself, so the file goes through Claude's `downloads` capability, and the viewer confirms the save. The button is hidden when that capability is not available, which is the case for someone outside the owner's organization who opens the public link.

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
| `src/brief.js` | The plain-language brief: what it must say, the faults in a draft, and the prover's test of the prose. |
| `src/verdict.js` | The rule that works out the overall verdict from the ratings and the prover's results. |
| `src/build.js` | The build mode: the run, the collisions, the confidence arithmetic and its report. |
| `src/pdfout.js` | The PDF export: the layout in sheets and the drawing of each sheet. |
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
| `maxOutput` | `SEQ_MAX_OUTPUT` | The most tokens one answer may use. A model's thinking counts toward it, so a thinking model needs room. |
| `effort` | `SEQ_EFFORT` | How hard the model thinks before it answers: `minimal`, `low`, `medium` or `high`. Left out, the model decides. |
| `quickEffort` | `SEQ_QUICK_EFFORT` | The same, for a visitor who picks the quicker setting. The default is `low`. |
| `artifactUrl` | `SEQ_ARTIFACT_URL` | The address of Sequitur inside Claude. The site offers it as an alternative when it is set. |
| `rateMax` | `SEQ_RATE_MAX` | The most model calls one address may make in ten minutes. One check makes about eight, and one build makes twelve to twenty. The default is 60, and this site sets 120. |
| `allowModels` | `SEQ_ALLOW_MODELS` | Extra models that a request may name. This is honoured on preview deployments only, and is used for model tests. |

## Choosing the model

Free checks and builds are run by `anthropic/claude-haiku-5.5`. It was chosen on 22 December 2026, after the site's first model, `openai/gpt-oss-120b`, turned out to write poor arguments in build mode. The real build pipeline was run on the same theses with each model:

| Model | Result |
| --- | --- |
| `anthropic/claude-haiku-5.5` | Sensible, distinct arguments on each side, sober ratings, and leaves that say what evidence would settle them. About 2 cents and two minutes per build, or about 1 cent and 75 seconds on the quicker setting. Chosen. |
| `anthropic/claude-sonnet-5.5` | The best arguments and the most honest ratings, at 16 to 26 cents and two to three minutes per build. Too dear for the free allowance. |
| `anthropic/claude-sonnet-5.6` | Tested on 22 December 2026, the day after its release. The deepest trees of any model tried, with an argument under most lines, and sober ratings, at about 25 cents and two and a half minutes per build or check. The same price as Sonnet 5.5. A visitor with their own Anthropic key gets it on the thorough setting. |
| `openai/gpt-oss-120b` | About 1 cent and one minute per build, but the arguments were weak, and as a referee it rejected a line in 19 of 24 arguments, often with a poor counterexample. It was the best of the models that the gateway offers without paid credit, and it reads a text for a check well enough. |
| `openai/gpt-5-mini` | More careful than GPT OSS, at about six times the cost and nearly three minutes for a build without the tree. |
| `zai/glm-4.7`, `deepseek/deepseek-v3.1` | No better than GPT OSS. DeepSeek's arguments failed the prover. |

The Claude models need paid AI Gateway credit. Without it the gateway refuses them, and `openai/gpt-oss-120b` is the fallback.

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
npm test                        # engine, statistics, build mode, the brief, the PDF layout and server
python3 tests/test_pipeline.py  # checking, in the Claude form, with scripted answers
python3 tests/test_hosted.py    # checking, in the hosted form, with scripted answers
python3 tests/test_buildmode.py # building, in both forms, with scripted answers
python3 tests/test_pdf.py       # the PDF export, in both forms; every file made is opened and looked at
```

The four browser suites need Python with Playwright, and Chrome at `/usr/bin/google-chrome`. The PDF suite also needs Pillow and the `pdfinfo` and `pdftoppm` tools from Poppler.

## License

Sequitur is released under the [MIT License](LICENSE).

It uses this third-party software, each under its own license:

| Software | License | Where it is used |
| --- | --- | --- |
| [pdf.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`) | Apache-2.0 | Reads PDF files in the browser. The hosted site serves a copy from `/vendor/pdfjs/`. |
| [html2canvas-pro](https://github.com/yorickshan/html2canvas-pro) | MIT | Draws a report for the PDF export. The hosted site serves a copy from `/vendor/pdfexport/`. |
| [jsPDF](https://github.com/parallax/jsPDF) | MIT | Writes the PDF file. The hosted site serves a copy from `/vendor/pdfexport/`. |
| [Readability](https://github.com/mozilla/readability) | Apache-2.0 | Extracts the text of a linked page on the server. |
| [linkedom](https://github.com/WebReflection/linkedom) | ISC | Parses a linked page on the server. |
| [undici](https://github.com/nodejs/undici) | MIT | Fetches a linked page on the server. |

The page loads the Inter and Geist Mono typefaces from Google Fonts. Both are under the SIL Open Font License.
