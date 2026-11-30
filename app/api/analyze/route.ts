import { z } from "zod";
import { ArticleError, downloadArticle, extractArticle, maxArticle, pastedArticle } from "../../../lib/article.ts";
import { analyzeArticle, assessHeadlineOnly, configuredModel, ModelError, usesClaude } from "../../../lib/analysis.ts";
import { reviewAuthor } from "../../../lib/author.ts";
import { lensSchema, type Article } from "../../../lib/contracts.ts";

export const runtime = "nodejs";
export const maxDuration = 60;
const input = z.strictObject({
  url:z.string().trim().max(2048).optional(),
  text:z.string().trim().max(maxArticle).optional(),
  headline:z.string().trim().max(500).optional(),
  priorUrls:z.array(z.string().trim().min(1).max(2048)).max(3).default([]),
  lens:lensSchema,
}).refine(value=>Boolean(value.url || value.text));
function reply(body:unknown,status=200) {
  return Response.json(body,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
}
async function boundedJson(request:Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error();
  const decoder = new TextDecoder("utf-8",{fatal:true});
  let size=0;
  let text="";
  while (true) {
    const {done,value} = await reader.read();
    if (done) break;
    size+=value.byteLength;
    if (size>160_000) { void reader.cancel().catch(()=>{}); throw new Error(); }
    text+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(text+decoder.decode());
}

export async function POST(request:Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  const localHost = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? "");
  // Locally (Ollama), only this machine may call the API. Hosted (Claude API key set), only
  // same-origin browser requests are accepted, so other sites can't spend the key.
  if (host && !localHost && !usesClaude()) {
    return reply({code:"config",message:"This hosted copy has no ANTHROPIC_API_KEY. Add it in the site’s environment variables and redeploy."},503);
  }
  const sameOrigin = origin ? origin===`http://${host}` || origin===`https://${host}` : localHost;
  if (!host || (!localHost && !usesClaude()) || !sameOrigin ||
      request.headers.get("sec-fetch-site")==="cross-site" ||
      !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    return reply({message:"This endpoint accepts same-site JSON requests only."},403);
  }
  let data: z.infer<typeof input>;
  try { data=input.parse(await boundedJson(request)); }
  catch { return reply({message:"Enter an article URL or paste up to 24,000 characters of article text."},400); }

  let article: Article;
  try {
    if (data.text) article=pastedArticle(data.text,data.headline);
    else {
      const downloaded=await downloadArticle(data.url!);
      article=extractArticle(downloaded.html,downloaded.url);
    }
  } catch (error) {
    return reply({code:"article",message:error instanceof ArticleError?error.message:"Couldn’t extract the article text."},422);
  }
  try {
    const assessment = await analyzeArticle(article,data.lens,request.signal);
    const authorHistory = await reviewAuthor(article,data.priorUrls,data.lens,request.signal);
    return reply({article,assessment,lens:data.lens,authorHistory});
  } catch (error) {
    if (error instanceof ModelError) {
      const assessment=assessHeadlineOnly(article,data.lens);
      if (assessment) {
        const background=await reviewAuthor(article,[],data.lens,request.signal);
        return reply({article,assessment,lens:data.lens,authorHistory:{...background,skipped:data.priorUrls.length}});
      }
      return reply({code:error.code,message:error.message,model:configuredModel(),article},503);
    }
    return reply({code:"model",message:"The local analysis could not be completed.",article},503);
  }
}
