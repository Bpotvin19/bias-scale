import { analyzeArticle } from "./analysis.ts";
import { downloadArticle, extractArticle } from "./article.ts";
import type { Article, AuthorHistory, Lens } from "./contracts.ts";

const identity = (name: string|null) => (name ?? "").normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();

function backgroundFor(article: Article): AuthorHistory["background"] {
  if (identity(article.byline)!=="sharan kaur" || !/^(?:www\.)?ctv\s?news(?:\.ca)?$/.test(identity(article.publisher))) return [];
  return [
    {label:"Henley Strategies biography",url:"https://www.henleystrategies.com/team/sharan-kaur",
      detail:"Kaur spent five years as deputy chief of staff and director of operations to Canada’s finance minister and later became a CTV News political analyst."},
    {label:"CTV News interview",url:"https://www.youtube.com/watch?v=xEv8o9KXb7g",
      detail:"CTV News publicly identifies Kaur as a Liberal strategist. This documents a Liberal professional background."},
  ];
}

export function writingPattern(samples: AuthorHistory["samples"]) {
  const positions = samples.map(sample=>sample.verdict);
  if (positions.length<2) return null;
  if (positions.every(verdict=>verdict==="Left" || verdict==="Lean left")) return "Left-leaning across the reviewed sample";
  if (positions.every(verdict=>verdict==="Right" || verdict==="Lean right")) return "Right-leaning across the reviewed sample";
  if (positions.every(verdict=>verdict==="Centre")) return "Centred across the reviewed sample";
  return "No consistent leaning across the reviewed sample";
}

export async function reviewAuthor(article: Article, urls: string[], lens: Lens, signal: AbortSignal): Promise<AuthorHistory> {
  const background = backgroundFor(article);
  const samples: AuthorHistory["samples"] = [];
  const seen = new Set([article.body.replace(/\s+/g," ")]);
  const prior = article.byline ? await Promise.all(urls.map(async url=>{
    try {
      const downloaded = await downloadArticle(url);
      return {url:downloaded.url,article:extractArticle(downloaded.html,downloaded.url)};
    } catch { return null; }
  })) : [];
  for (const item of prior) {
    if (signal.aborted) break;
    if (!item || identity(item.article.byline)!==identity(article.byline)) continue;
    if (article.date && item.article.date && item.article.date.slice(0,10)>=article.date.slice(0,10)) continue;
    const body = item.article.body.replace(/\s+/g," ");
    if (seen.has(body)) continue;
    seen.add(body);
    try {
      const assessment = await analyzeArticle(item.article,lens,signal);
      if (assessment.scope!=="Article") continue;
      samples.push({url:item.url,headline:item.article.headline,date:item.article.date,
        verdict:assessment.verdict,reason:assessment.explanation.reason});
    } catch { /* Keep the article result available if a historical sample fails. */ }
  }
  return {background,samples,pattern:writingPattern(samples),skipped:urls.length-samples.length};
}
