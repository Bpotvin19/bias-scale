# Bias Scale

Bias Scale is a local editorial research tool for article framing and counterarguments. It uses Next.js, Mozilla Readability (on linkedom) and a locally installed Ollama model.

## Run on macOS

Install Node.js 24 or newer and [Ollama for Mac](https://ollama.com/download/mac). Make the Ollama CLI available in your terminal. If Ollama is already serving on port 11434, use that instance or quit it before starting the server below.

In one terminal:

```sh
OLLAMA_NO_CLOUD=1 ollama serve
```

In another terminal:

```sh
cd bias-scale
ollama pull qwen2.5:7b
npm ci
npm run dev
```

Open [http://127.0.0.1:3002](http://127.0.0.1:3002). The model download (about 4.7 GB) is a one-time setup step. Models smaller than 7B, such as `qwen2.5:3b`, struggle to copy excerpts verbatim and to read political framing, so most articles come back as Insufficient evidence. On a Mac with 16 GB or more, `qwen2.5:14b` gives noticeably better readings. To change models, create `.env.local` from `.env.example`, change `OLLAMA_MODEL` to an installed local chat model tag, and restart Next.js. `OLLAMA_PORT` defaults to 11434 and accepts an alternate loopback port. The app rejects cloud tags and requires a locally installed model.

Paste a URL, choose the Canada or U.S. lens, and press Enter or Analyze. If the link is unreadable, the URL field keeps your link so you can edit it or try another. Expand **Use article text** for optional manual entry. The resulting excerpts can be checked against the article shown in the collapsible panel.

Each rating comes with a **score from −100 (left) to +100 (right)**, shown as a marker on the scale. The score is computed from the verified excerpts only: journalist narration counts most (high 3, medium 2, low 1), headlines a little less, and attributed quotations not at all. It is damped so a single passage cannot max out the scale. Evidence on both sides of similar weight gives **Mixed**. A minor counter-signal lowers the confidence instead of forcing Mixed.

**The other side** shows how a thoughtful commentator on the left and on the right would frame the story. When the article leans, the opposing view comes first.

Excerpt matching tolerates the usual changes a local model makes when it copies text (straight versus curly quotes, dashes, spacing, letter case, surrounding quotation marks, a trailing ellipsis), and always displays the article's own wording. Indirect speech such as “critics said …” counts as attributed, not as the journalist's voice.

Ratings cite the wording that supports the direction and indicate confidence. A headline can earn a provisional lean on its own. A strong Left or Right rating needs supporting evidence in multiple body passages. Counterarguments may challenge both factual claims and an editorial premise.

Expand **Compare the author’s earlier writing** to supply up to three earlier article URLs. The tool checks the byline, filters out duplicate text and articles with only headline-level evidence, and summarizes a pattern when at least two samples can be rated. This is a reading of the submitted sample. A small set of separately sourced author backgrounds is available in `lib/author.ts`. Public affiliations and writing history never feed into the current article’s score.

## Hosted version (Netlify)

When `ANTHROPIC_API_KEY` is set, the server uses the Claude API instead of Ollama (default model `claude-sonnet-5-5`; override with `ANTHROPIC_MODEL`, e.g. `claude-haiku-5-5` for faster, cheaper runs). `netlify.toml` builds the site with hosted wording. In Netlify, add `ANTHROPIC_API_KEY` under **Site configuration → Environment variables** and redeploy. The API only accepts same-origin browser requests, but the page itself is public: set a monthly spend limit in the Anthropic Console. In hosted mode, article text is sent to Anthropic for analysis; nothing is stored by the app.

## Limits and privacy

The downloader validates each redirect, resolves and pins a public IP for each hop, rejects nonstandard ports, and limits HTML to 2 MB and 12 seconds. Article resources and scripts are not loaded. The extractor needs at least 350 characters and 65 words and analyzes up to 24,000 characters; longer articles are cut at a paragraph boundary and flagged in the result. When the visible page yields too little text, the extractor also checks the publisher’s article body fields. Detection of publisher access prompts and boilerplate is heuristic. The local model’s judgment can vary, especially for ambiguous or unfamiliar political framing. Exact excerpt matching protects against invented or paraphrased quotations. The model has no tools and treats the article as untrusted data. The app stores no article history and calls no cloud AI. Next.js telemetry is disabled in the run scripts.

## Verification

```sh
npm run typecheck
npm test
npm run build
```

The fixtures cover blocked addresses, cross-origin protection, boilerplate removal, paywalls and teasers, partisan quotation attribution, fabricated excerpts, affirmative evidence for Centre/Mixed, local Ollama protocol, and unavailable models.

An earlier live check used Ollama 0.40.18 with `qwen2.5:3b` on a temporary loopback port. The server fetched and analyzed [a NASA Science article](https://science.nasa.gov/missions/webb/nasas-webb-explores-largest-star-forming-cloud-in-milky-way/) and returned **Insufficient evidence**. The browser check also verified Enter submission, link errors and the optional text input, and setup instructions when Ollama was offline. The automated model-protocol fixtures exercise unavailable-model behavior and output validation separately from live inference.
