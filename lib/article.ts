import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";
import ipaddr from "ipaddr.js";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import type { Article } from "./contracts.ts";

export class ArticleError extends Error {}
export const maxArticle = 24_000;
const maxDownload = 2_000_000;
const v6Global = ipaddr.IPv6.parse("2000::");
const v6Special = ["2001::/23","2002::/16","3fff::/20"].map(range => ipaddr.IPv6.parseCIDR(range));

export function isPublicAddress(value: string) {
  if (!ipaddr.isValid(value)) return false;
  const address = ipaddr.parse(value);
  if (address.range() !== "unicast") return false;
  if (address instanceof ipaddr.IPv6) {
    return address.match(v6Global,3) && !v6Special.some(([prefix,bits]) => address.match(prefix,bits));
  }
  return true;
}

export function publicUrl(raw: string) {
  let url: URL;
  try { url = new URL(raw); } catch { throw new ArticleError("Enter a complete article URL beginning with http:// or https://."); }
  if (!["http:","https:"].includes(url.protocol) || url.username || url.password || url.port) {
    throw new ArticleError("Use a public HTTP or HTTPS article URL on a standard port.");
  }
  const host = url.hostname.replace(/^\[|\]$/g,"").replace(/\.$/,"").toLowerCase();
  if ((ipaddr.isValid(host) && !isPublicAddress(host)) ||
      (!ipaddr.isValid(host) && (!host.includes(".") || /(?:^|\.)(localhost|local|internal|home|lan|arpa)$/.test(host)))) {
    throw new ArticleError("Use a public article URL. This address is private or local.");
  }
  url.hash = "";
  return url;
}

async function resolvePublic(url: URL, signal: AbortSignal) {
  const host = url.hostname.replace(/^\[|\]$/g,"");
  if (ipaddr.isValid(host)) return {address:host,family:host.includes(":") ? 6 : 4};
  const addresses = await new Promise<Awaited<ReturnType<typeof lookupAll>>>((resolve,reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort",abort,{once:true});
    signal.throwIfAborted();
    lookupAll(host).then(resolve,reject).finally(() => signal.removeEventListener("abort",abort));
  });
  if (!addresses.length || addresses.some(({address}) => !isPublicAddress(address))) {
    throw new ArticleError("That destination resolves to a private or reserved address.");
  }
  return addresses.find(({family}) => family === 4) ?? addresses[0];
}

function lookupAll(host: string) {
  return lookup(host,{all:true,verbatim:true});
}

function open(url: URL, destination: {address:string;family:number}, signal: AbortSignal) {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise<IncomingMessage>((resolve,reject) => {
    const outgoing = request(url,{
      signal,agent:false,family:destination.family,
      lookup:(_host,_options,callback) => callback(null,destination.address,destination.family),
      headers:{accept:"text/html,application/xhtml+xml;q=0.9,*/*;q=0.8","accept-encoding":"identity","accept-language":"en-CA,en;q=0.9",
        // Many publishers return 403 to unfamiliar bot user agents, so present as a regular browser.
        "user-agent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"},
      maxHeaderSize:16_384,
    },resolve);
    outgoing.once("error",reject);
    outgoing.end();
  });
}

export async function downloadArticle(raw: string) {
  const input = raw.trim();
  const bareDomain = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]|$)/i.test(input);
  let url = publicUrl(bareDomain ? `https://${input}` : input);
  const signal = AbortSignal.timeout(12_000);
  try {
    for (let hop=0;hop<5;hop++) {
      const response = await open(url,await resolvePublic(url,signal),signal);
      const code = response.statusCode ?? 0;
      if ([301,302,303,307,308].includes(code)) {
        response.destroy();
        if (!response.headers.location) throw new ArticleError("The site returned a redirect without a destination.");
        url = publicUrl(new URL(response.headers.location,url).href);
        continue;
      }
      if (code !== 200) {
        response.destroy();
        throw new ArticleError(code===402 ? "The publisher requires payment to view the article." :
          `The publisher did not return a readable article (HTTP ${code}).`);
      }
      if (!/^(text\/html|application\/xhtml\+xml)(;|$)/i.test(response.headers["content-type"] ?? "") ||
          !/^identity$/i.test(response.headers["content-encoding"] ?? "identity")) {
        response.destroy();
        throw new ArticleError("The website did not return a supported HTML article.");
      }
      if (Number(response.headers["content-length"]) > maxDownload) {
        response.destroy();
        throw new ArticleError("The page exceeds the download limit.");
      }
      const chunks: Buffer[] = [];
      let length=0;
      for await (const chunk of response) {
        const bytes = Buffer.from(chunk);
        length += bytes.length;
        if (length > maxDownload) {
          response.destroy();
          throw new ArticleError("The page exceeds the download limit.");
        }
        chunks.push(bytes);
      }
      return {html:Buffer.concat(chunks),url:url.href};
    }
    throw new ArticleError("The site redirected too many times.");
  } catch (error) {
    if (error instanceof ArticleError) throw error;
    throw new ArticleError(signal.aborted ? "The website took too long to respond." : "The website could not be reached securely.");
  }
}

function clean(text: string) {
  return text.replace(/[^\S\r\n]+/g," ").split(/\r?\n/).map(line=>line.trim()).join("\n").replace(/\n{3,}/g,"\n\n").trim();
}

function hasEnoughText(body: string) {
  return body.length >= 350 && body.split(/\s+/).length >= 65;
}

/** Long articles are cut at a paragraph boundary instead of being rejected. */
function requireBody(body: string, shortMessage: string) {
  if (!hasEnoughText(body)) throw new ArticleError(shortMessage);
  if (body.length <= maxArticle) return {body,truncated:false};
  const cut = body.lastIndexOf("\n\n",maxArticle);
  return {body:body.slice(0,cut > maxArticle*0.6 ? cut : maxArticle).trim(),truncated:true};
}

// ---- Article data embedded as JSON (JavaScript-rendered sites) ----

/** Parse the JSON object that starts at `start`, scanning braces while respecting strings. */
function jsonAt(text: string, start: number): unknown {
  if (text[start] !== "{") return undefined;
  let depth = 0, quoted = false, escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) {
      try { return JSON.parse(text.slice(start, index + 1)); } catch { return undefined; }
    }
  }
  return undefined;
}

/** Turn an HTML fragment into plain text paragraphs. */
function fragmentText(html: string) {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`) as unknown as { document: Document };
  return articleText(document.body);
}

type Embedded = { body: string; headline?: string; byline?: string; date?: string; summary?: string; video?: boolean };

/** Arc XP (CTV News, Globe and Mail, Toronto Star and others) ships the story as Fusion.globalContent. */
function arcArticle(source: string): Embedded | null {
  const marker = source.search(/Fusion\.globalContent\s*=\s*\{/);
  if (marker < 0) return null;
  const story = jsonAt(source, source.indexOf("{", marker)) as Record<string, any> | undefined;
  if (!story || !Array.isArray(story.content_elements)) return null;
  const paragraphs = story.content_elements.flatMap((element: Record<string, any>) => {
    if ((element.type === "text" || element.type === "header") && typeof element.content === "string") return [fragmentText(element.content)];
    if (element.type === "list" && Array.isArray(element.items)) return element.items.map((item: any) => typeof item?.content === "string" ? fragmentText(item.content) : "");
    if (element.type === "quote" && Array.isArray(element.content_elements)) return element.content_elements.map((item: any) => typeof item?.content === "string" ? fragmentText(item.content) : "");
    return [];
  }).filter(Boolean);
  const byline = Array.isArray(story.credits?.by) ? story.credits.by.map((person: any) => person?.name).filter((name: unknown) => typeof name === "string").join(", ") : "";
  const summary = [story.subheadlines?.basic, story.description?.basic].filter((text: unknown) => typeof text === "string" && text.trim()).join("\n\n");
  return { body: paragraphs.join("\n\n"), headline: story.headlines?.basic, byline: byline || undefined,
    date: story.display_date ?? story.first_publish_date, summary: summary ? clean(summary) : undefined, video: story.type === "video" };
}

/** Last resort for other client-rendered sites (Next.js, Nuxt…): the longest article-like text in inline JSON. */
function inlineJsonBody(scripts: string[]): string {
  let best = "";
  const visit = (value: unknown, key = "", depth = 0): void => {
    if (depth > 40 || !value) return;
    if (typeof value === "string") {
      if (/^(?:articleBody|body|content|text|html)$/i.test(key) && value.length >= 350 && value.length > best.length) {
        const text = /<\/?(?:p|div|br|h\d)\b/i.test(value) ? fragmentText(value) : clean(value);
        if (text.split("\n\n").length >= 3 && hasEnoughText(text) && text.length > best.length) best = text;
      }
      return;
    }
    if (Array.isArray(value)) { value.forEach(item => visit(item, key, depth + 1)); return; }
    if (typeof value === "object") for (const [name, item] of Object.entries(value)) visit(item, name, depth + 1);
  };
  for (const script of scripts) { try { visit(JSON.parse(script)); } catch { /* not JSON */ } }
  return best;
}

const pageFurniture = 'nav, aside, footer, form, [hidden], [aria-hidden="true"], [role="navigation"], [role="complementary"], .comments, #comments, .related, .recommended, .advertisement, .ad-container';
const bodyBlocks = "p, h2, h3, blockquote, li, pre";

function articleText(node: ParentNode) {
  const blocks = Array.from(node.querySelectorAll(bodyBlocks)).filter(block => !block.querySelector(bodyBlocks));
  const paragraphs = blocks.map(block=>clean(block.textContent ?? "")).filter(Boolean);
  return paragraphs.length ? paragraphs.join("\n\n") : clean(node.textContent ?? "");
}

/** Decode page bytes using the charset the page declares, defaulting to UTF-8. */
function decode(html: Buffer | string) {
  if (typeof html==="string") return html;
  const head = html.subarray(0,4096).toString("latin1");
  const label = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8";
  try { return new TextDecoder(label).decode(html); } catch { return new TextDecoder("utf-8").decode(html); }
}

// linkedom instead of jsdom: jsdom's dependency chain fails to load in Netlify's function runtime.
export function extractArticle(html: Buffer | string, url: string): Article {
  let source = decode(html);
  if (!/<html[\s>]/i.test(source)) source = `<!doctype html><html><head></head><body>${source}</body></html>`;
  const { document } = parseHTML(source) as unknown as { document: Document };
  {
    const meta = (selector: string) => document.querySelector(selector)?.getAttribute("content")?.trim();
    const heading = document.querySelector("article h1, main h1")?.textContent?.trim();
    const pageTitle = heading || meta('meta[property="og:title"]');
    const titleKey = (title: string) => clean(title).normalize("NFKC").toLowerCase();
    const pageUrl = new URL(url);
    let paywall = false;
    let structuredArticle: Record<string,unknown> | undefined;
    let structuredBody = "";
    let structuredPriority = 0;
    let bodyPriority = 0;
    function inspect(value: unknown, mainEntity = false): void {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) { value.forEach(item=>inspect(item,mainEntity)); return; }
      const item = value as Record<string,unknown>;
      const types = Array.isArray(item["@type"]) ? item["@type"] : [item["@type"]];
      const specific = types.some(type=>typeof type==="string" && /(?:NewsArticle|OpinionNewsArticle|BlogPosting|Report)$/.test(type));
      const general = types.some(type=>typeof type==="string" && /Article$/.test(type));
      const title = typeof item.headline==="string" ? item.headline : "";
      const titleMatches = Boolean(title && pageTitle && titleKey(title)===titleKey(pageTitle));
      let urlMatches = false;
      if (typeof item.url==="string") {
        try {
          const candidate = new URL(item.url,url);
          urlMatches = candidate.origin===pageUrl.origin && candidate.pathname.replace(/\/$/,"")===pageUrl.pathname.replace(/\/$/,"");
        } catch { /* Ignore invalid metadata URLs. */ }
      }
      const isRelated = Boolean(pageTitle && title && !titleMatches && !urlMatches);
      const articleType = specific ? 2 : general ? 1 : 0;
      const priority = articleType && !isRelated ?
        articleType + (mainEntity?4:0) + (titleMatches?8:0) + (urlMatches?16:0) : 0;
      if (priority > structuredPriority) {
        structuredArticle = item;
        structuredPriority = priority;
      }
      if (priority > bodyPriority && typeof item.articleBody==="string" && hasEnoughText(item.articleBody.trim())) {
        structuredBody = item.articleBody;
        bodyPriority = priority;
      }
      if (!isRelated) paywall ||= item.isAccessibleForFree === false || item.isAccessibleForFree === "false";
      inspect(item["@graph"]);
      inspect(item.mainEntity,true);
    }
    function names(value: unknown): string {
      if (typeof value==="string") return value.trim();
      if (Array.isArray(value)) return value.map(names).filter(Boolean).join(", ");
      if (value && typeof value==="object" && "name" in value && typeof value.name==="string") return value.name.trim();
      return "";
    }
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try { inspect(JSON.parse(script.textContent ?? "")); } catch { /* Ignore invalid metadata. */ }
    }
    const structuredTitle = typeof structuredArticle?.headline==="string" ? structuredArticle.headline : "";
    const structuredDate = typeof structuredArticle?.datePublished==="string" ? structuredArticle.datePublished : undefined;
    const free = meta('meta[itemprop="isAccessibleForFree"], meta[property="isAccessibleForFree"]') ?? "";
    const tier = meta('meta[property="article:content_tier"]') ?? "";
    // Metered publishers often mark articles as not free while still serving the full text.
    // Only refuse when the page is flagged AND the extracted body turns out to be short.
    const flaggedPaid = paywall || /^(false|0)$/i.test(free) || /^(false|0|metered|locked|paid|premium)$/i.test(tier);
    const arc = arcArticle(source);
    const arcBody = arc && hasEnoughText(arc.body) ? arc.body : "";
    const inlineJson = Array.from(document.querySelectorAll('script[type="application/json"], script#__NEXT_DATA__'))
      .map(script => script.textContent ?? "").filter(text => text.length > 400);
    document.querySelectorAll(`script, style, template, noscript, ${pageFurniture}`)
      .forEach(node => node.remove());
    const date = structuredDate ?? (arc?.date || undefined) ?? meta('meta[property="article:published_time"]') ?? document.querySelector('article time[datetime]')?.getAttribute("datetime");
    const taggedBodies = Array.from(document.querySelectorAll('[itemprop~="articleBody"]'))
      .map(articleText).filter(hasEnoughText);
    const visibleText = document.body.textContent?.slice(0,3000) ?? "";
    const articles = document.querySelectorAll("article");
    const singleArticle = articles.length === 1 && articles[0].querySelectorAll("p").length >= 2 ?
      articleText(articles[0]) : "";
    let parsed: ReturnType<Readability<string>["parse"]> = null;
    try {
      parsed = new Readability(document,{serializer:node => articleText(node as Element)}).parse();
    } catch { /* Very large or unusual pages: fall back to the other body sources below. */ }
    const readerBody = parsed?.content?.trim() ?? "";
    if (!arcBody && (/^(?:access denied|just a moment|verify you are human|security check)\b/i.test(heading ?? parsed?.title ?? "") ||
        (readerBody.length < 1400 && /subscribe to (?:continue|read)|sign in to (?:continue|read)|enable javascript to continue|verify (?:that )?you are human/i.test(`${readerBody}\n${visibleText}`)))) {
      throw new ArticleError("The page appears to contain an access prompt or a preview.");
    }
    // Keep a single source for excerpts. A publisher's own embedded story data is canonical when present;
    // otherwise prefer the rendered article, then structured and embedded fallbacks.
    const body = arcBody || (hasEnoughText(readerBody) ? readerBody :
      (taggedBodies.length === 1 ? taggedBodies[0] : "") || clean(structuredBody) ||
      (hasEnoughText(singleArticle) ? singleArticle : "") || inlineJsonBody(inlineJson));
    if (flaggedPaid && body.length < 2000) throw new ArticleError("The publisher marks this article as paywalled.");
    // Video pages have no article, only a headline and a short summary. Analyze those, clearly scoped,
    // rather than refusing. (The video's spoken content isn't available as text.)
    const ogType = meta('meta[property="og:type"]') ?? "";
    const videoPage = Boolean(arc?.video) || /^video/i.test(ogType) || /\/videos?\//i.test(pageUrl.pathname);
    if (videoPage && !hasEnoughText(body)) {
      const summary = arc?.summary || meta('meta[property="og:description"]') || meta('meta[name="description"]') || "";
      const title = clean(arc?.headline || meta('meta[property="og:title"]') || heading || parsed?.title || "");
      if (title && clean(summary).length >= 40) {
        return {headline:title.slice(0,500),
          publisher:clean(names(structuredArticle?.publisher) || parsed?.siteName || pageUrl.hostname).slice(0,300),
          byline:clean(arc?.byline || names(structuredArticle?.author) || "").slice(0,300) || null,
          date:date && !Number.isNaN(Date.parse(date)) ? date.slice(0,100) : null,
          body:clean(summary).slice(0,2000),kind:"video"};
      }
      throw new ArticleError("This is a video page with no article text or summary to analyze.");
    }
    const checked = requireBody(body,"Bias Scale couldn’t read the article text from this page.");
    return {
      headline:clean((arcBody && arc?.headline) || heading || structuredTitle || meta('meta[property="og:title"]') || parsed?.title || "").slice(0,500) || null,
      publisher:clean(names(structuredArticle?.publisher) || parsed?.siteName || new URL(url).hostname).slice(0,300),
      byline:clean(names(structuredArticle?.author) || (arcBody && arc?.byline) || parsed?.byline || meta('meta[name="author"]') || "").slice(0,300) || null,
      date:date && !Number.isNaN(Date.parse(date)) ? date.slice(0,100) : null,
      body:checked.body,truncated:checked.truncated,
    };
  }
}

export function pastedArticle(text: string, headline?: string): Article {
  const {body,truncated} = requireBody(clean(text),"Add more of the article text to analyze it.");
  return {headline:headline ? clean(headline) : null,publisher:null,byline:null,date:null,body,truncated};
}
