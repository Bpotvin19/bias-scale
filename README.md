# Bias Scale

Bias Scale is a local editorial research tool for article framing and counterarguments. It uses Next.js, Mozilla Readability and a locally installed Ollama model.

## Run on macOS

Install Node.js 24 or newer and [Ollama for Mac](https://ollama.com/download/mac). Make the Ollama CLI available in your terminal. If Ollama is already serving on port 11434, use that instance or quit it before starting the server below.

In one terminal:

```sh
OLLAMA_NO_CLOUD=1 ollama serve
```

In another terminal:

```sh
cd bias-scale
ollama pull qwen2.5:3b
npm ci
npm run dev
```

Open [http://127.0.0.1:3002](http://127.0.0.1:3002). The model download is a one-time setup step. To change models, create `.env.local` from `.env.example`, change `OLLAMA_MODEL` to an installed local chat model tag, and restart Next.js. `OLLAMA_PORT` defaults to 11434 and accepts an alternate loopback port. The app rejects cloud tags and requires a locally installed model.

Paste a URL, choose the Canada or U.S. lens, and press Enter or Analyze. If the link is unreadable, the URL field keeps your link so you can edit it or try another. Expand **Use article text** for optional manual entry. The resulting excerpts can be checked against the article shown in the collapsible panel.

Ratings cite the wording that supports the direction and indicate confidence. A headline can earn a provisional lean on its own. A strong Left or Right rating needs supporting evidence in multiple body passages. Counterarguments may challenge both factual claims and an editorial premise.

Expand **Compare the author’s earlier writing** to supply up to three earlier article URLs. The tool checks the byline, filters out duplicate text and articles with only headline-level evidence, and summarizes a pattern when at least two samples can be rated. This is a reading of the submitted sample. A small set of separately sourced author backgrounds is available in `lib/author.ts`. Public affiliations and writing history never feed into the current article’s score.

## Limits and privacy

The downloader validates each redirect, resolves and pins a public IP for each hop, rejects nonstandard ports, and limits HTML to 2 MB and 12 seconds. Article resources and scripts are not loaded. The extractor needs at least 350 characters and 65 words and accepts up to 24,000 characters. When the visible page yields too little text, the extractor also checks the publisher’s article body fields. Detection of publisher access prompts and boilerplate is heuristic. The local model’s judgment can vary, especially for ambiguous or unfamiliar political framing. Exact excerpt matching protects against invented or paraphrased quotations. The model has no tools and treats the article as untrusted data. The app stores no article history and calls no cloud AI. Next.js telemetry is disabled in the run scripts.

## Verification

```sh
npm run typecheck
npm test
npm run build
```

The fixtures cover blocked addresses, cross-origin protection, boilerplate removal, paywalls and teasers, partisan quotation attribution, fabricated excerpts, affirmative evidence for Centre/Mixed, local Ollama protocol, and unavailable models.

The live check used Ollama 0.40.18 with `qwen2.5:3b` on a temporary loopback port. The server fetched and analyzed [a NASA Science article](https://science.nasa.gov/missions/webb/nasas-webb-explores-largest-star-forming-cloud-in-milky-way/) and returned **Insufficient evidence**. The browser check also verified Enter submission, link errors and the optional text input, and setup instructions when Ollama was offline. The automated model-protocol fixtures exercise unavailable-model behavior and output validation separately from live inference.
