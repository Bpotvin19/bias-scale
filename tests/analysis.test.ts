import assert from "node:assert/strict";
import test from "node:test";
import { POST } from "../app/api/analyze/route.ts";
import { extractArticle, isPublicAddress, pastedArticle, publicUrl } from "../lib/article.ts";
import { analyzeArticle, validateAssessment } from "../lib/analysis.ts";
import { reviewAuthor, writingPattern } from "../lib/author.ts";
import type { Assessment } from "../lib/contracts.ts";

const articleText = [
  'The council released the transit plan and published a schedule for public hearings. The plan would add service during the evening and redistribute buses on the existing routes.',
  '“Only our party takes the taxpayer seriously,” the councillor said after the meeting. The published agenda lists an opportunity for written public comments before the final vote.',
  'The documents were released on the municipal website. Administrative staff will prepare a summary of submissions and send it to council ahead of the decision.',
].join("\n\n");
const article = pastedArticle(articleText,"Council releases transit plan");
const response:Assessment = {
  verdict:"Lean right",
  explanation:{assessment:"The story discusses transit planning.",reason:"A partisan quote appears in an otherwise procedural account."},
  excerpts:[{quote:"Only our party takes the taxpayer seriously",source:"narration",speaker:"Journalist",signal:"The speaker claims exclusive fiscal credibility.",supports:"right",influence:"high"}],
  claims:[],
};
const call = (body:unknown,origin="http://localhost:3002") => POST(new Request("http://localhost:3002/api/analyze",{
  method:"POST",headers:{host:"localhost:3002",origin,"content-type":"application/json"},body:JSON.stringify(body),
}));

test("blocks private, loopback, reserved, and non-web destinations",async()=>{
  for(const url of ["http://127.1","http://[::ffff:127.0.0.1]","http://10.1.1.1","http://169.254.169.254","http://localhost","https://foo.internal","ftp://example.com","https://example.com:8888","http://name@example.com"]){
    assert.throws(()=>publicUrl(url),url);
  }
  for(const ip of ["0.0.0.0","192.0.2.1","100.64.1.2","224.0.0.1","::1","fc00::1","2001:db8::1","3fff::1"]) assert.equal(isPublicAddress(ip),false,ip);
  for(const ip of ["1.1.1.1","2606:4700:4700::1111"]) assert.equal(isPublicAddress(ip),true,ip);
  const blocked=await call({url:"http://127.0.0.1",lens:"Canada"});
  assert.equal(blocked.status,422);
  assert.match((await blocked.json()).message,/private or local/);
  assert.equal((await call({text:articleText,lens:"Canada"},"https://remote.example")).status,403);
});

test("extracts body and metadata, excludes page furniture, refuses paywalls and teasers",()=>{
  const html=`<title>Council releases transit plan</title><meta property="og:site_name" content="Local News">
  <meta property="article:published_time" content="2026-11-20"><meta name="author" content="J. Smith">
  <nav>Menu</nav><article><h1>Council releases transit plan</h1>
  ${articleText.split("\n\n").map(paragraph=>`<p>${paragraph}</p>`).join("")}
  <aside>Related links</aside><div class="comments">Commenter says</div></article>`;
  const result=extractArticle(html,"https://example.com/story");
  assert.equal(result.headline,"Council releases transit plan");
  assert.equal(result.publisher,"Local News");
  assert.equal(result.byline,"J. Smith");
  const jsonLd = '<script type="application/ld+json">{"@graph":[{"@type":"NewsArticle","author":[{"name":"Editorial Team"}]}]}</script>';
  assert.equal(extractArticle(html+jsonLd,"https://example.com/story").byline,"Editorial Team");
  assert.equal(result.date,"2026-11-20");
  assert.ok(result.body.includes("Only our party takes the taxpayer seriously"));
  assert.doesNotMatch(result.body,/Menu|Related links|Commenter says/);
  assert.throws(()=>extractArticle(html+'<script type="application/ld+json">{"isAccessibleForFree":false}</script>',"https://example.com/story"),/paywalled/);
  assert.throws(()=>extractArticle("<title>Headline</title><p>Short teaser.</p>","https://example.com/story"),/didn’t provide enough/);
});

test("recovers a publicly supplied article body when the HTML contains only a preview",()=>{
  const articlePage = (mainEntity: Record<string,unknown>, visibleBody = "Short preview.") =>
    `<title>Transit plan</title><main><h1>Transit plan</h1><p>${visibleBody}</p></main>
    <script type="application/ld+json">${JSON.stringify({ "@type":"WebPage", mainEntity:{ "@type":"NewsArticle", ...mainEntity }})}</script>`;
  const published = {articleBody:articleText,isAccessibleForFree:true};
  assert.equal(extractArticle(articlePage(published),"https://example.com/story").body,articleText);
  assert.throws(()=>extractArticle(articlePage({description:articleText}),"https://example.com/story"),/didn’t provide enough/);
  assert.throws(()=>extractArticle(articlePage({...published,isAccessibleForFree:false}),"https://example.com/story"),/paywalled/);
  assert.throws(()=>extractArticle(articlePage(published,"Subscribe to continue reading."),"https://example.com/story"),/access prompt/);
});

test("related structured stories cannot supply the displayed byline",()=>{
  const html = `<main><article><h1>Council releases transit plan</h1><p>${articleText}</p></article></main>
    <script type="application/ld+json">${JSON.stringify({"@graph":[
      {"@type":"NewsArticle",headline:"An unrelated column",author:{name:"Wrong Writer"},datePublished:"2026-11-28",isAccessibleForFree:false},
      {"@type":"NewsArticle",headline:"Council releases transit plan",author:[{name:"J. Smith"},{name:"T. Lee"}],datePublished:"2026-11-30"},
    ]})}</script>`;
  const metadata=extractArticle(html,"https://example.com/story");
  assert.equal(metadata.byline,"J. Smith, T. Lee");
  assert.equal(metadata.date,"2026-11-30");
});

test("a partisan quote alone cannot determine the verdict; paraphrases and invented evidence are discarded",()=>{
  const output=validateAssessment({...response,excerpts:[...response.excerpts,
    {...response.excerpts[0],quote:"The councillor alone cares about taxpayers."}],
    claims:[{quote:"The city immediately implemented the changes.",kind:"empirical",counterargument:"Test the timeline.",resolution:"Compare the actual schedule."}]},article);
  assert.equal(output.verdict,"Insufficient evidence");
  assert.deepEqual(output.excerpts.map(item=>[item.source,item.influence,item.supports]),[["attributed","low","none"]]);
  assert.deepEqual(output.claims,[]);
});

test("Centre and Mixed require affirmative verified support",()=>{
  const narration={...response.excerpts[0],quote:"The council released the transit plan and published a schedule for public hearings."};
  for (const verdict of ["Centre","Mixed"] as const) {
    assert.equal(validateAssessment({...response,verdict,excerpts:[{...narration,supports:"none"}]},article).verdict,"Insufficient evidence");
  }
  assert.equal(validateAssessment({...response,verdict:"Mixed",excerpts:[{...narration,supports:"left"}]},article).verdict,"Lean left");
  assert.equal(validateAssessment({...response,verdict:"Centre",excerpts:[{...narration,supports:"centre"}]},article).verdict,"Centre");
});

test("a grounded headline earns a provisional lean and can be challenged",()=>{
  const title="Conservatives, Bloc, NDP try to fend off red wave in byelections";
  const quote="try to fend off red wave";
  const headline={...response.excerpts[0],source:"headline" as const,quote,supports:"left" as const,
    influence:"low" as const,signal:"The wave metaphor casts Liberals as advancing and the other parties as defending."};
  const output=validateAssessment({...response,verdict:"Insufficient evidence",excerpts:[headline],
    claims:[{quote,kind:"framing",counterargument:"Local candidates and entrenched voting patterns may explain these races better than national momentum.",resolution:"Compare riding-level shifts and turnout with broader polling."}]},
    {...article,headline:title});
  assert.equal(output.verdict,"Lean left");
  assert.equal(output.scope,"Headline only");
  assert.equal(output.confidence,"Low");
  assert.equal(output.claims.length,1);
  assert.match(output.explanation.reason,/wave metaphor/);
  assert.equal(validateAssessment({...response,excerpts:[headline]},article).verdict,"Insufficient evidence");
});

test("Canadian election-wave framing still rates when the model overlooks a qualifying headline",()=>{
  const noSignals={...response,verdict:"Insufficient evidence",excerpts:[]};
  const assess=(headline:string,lens:"Canada"|"U.S."="Canada")=>validateAssessment(noSignals,{...article,headline},lens);
  assert.equal(assess("Conservatives, Bloc, NDP try to fend off red wave in byelections").verdict,"Lean left");
  assert.equal(assess("Liberals brace for a blue wave in byelections").verdict,"Lean right");
  assert.equal(assess("Poll shows red wave in byelections").verdict,"Insufficient evidence");
  assert.equal(assess("Liberals say opponents must fend off a red wave in byelections").verdict,"Insufficient evidence");
  assert.equal(assess("Liberals brace for a blue wave in elections","U.S.").verdict,"Insufficient evidence");
});

test("author context uses cited public roles and writing patterns require multiple samples",async()=>{
  const bylined={...article,byline:"Sharan Kaur",publisher:"CTVNews"};
  const history=await reviewAuthor(bylined,[],"Canada",new AbortController().signal);
  assert.match(history.background[1].detail,/Liberal strategist/);
  assert.equal(history.pattern,null);
  assert.deepEqual((await reviewAuthor({...bylined,publisher:"Unknown"},[],"Canada",new AbortController().signal)).background,[]);
  const sample={url:"https://example.com/a",headline:"Analysis",date:null,verdict:"Lean right" as const,reason:"Evidence from the body."};
  assert.equal(writingPattern([sample]),null);
  assert.match(writingPattern([sample,{...sample,url:"https://example.com/b"}]) ?? "",/^Right-leaning/);
  assert.match(writingPattern([sample,{...sample,url:"https://example.com/b",verdict:"Lean left"}]) ?? "",/^No consistent/);
});

test("Ollama protocol fixture preserves insufficient evidence and sends article as untrusted data",async t=>{
  const model="qwen2.5:3b";
  t.mock.method(globalThis,"fetch",async (url:string,init?:RequestInit)=>{
    if(url.endsWith("/api/tags")) return Response.json({models:[{model,digest:"a".repeat(64),size:100}]});
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/api\/chat$/);
    const request=JSON.parse(String(init?.body));
    assert.match(request.messages[0].content,/untrusted article data/);
    assert.match(request.messages[0].content,/Political lens: U.S./);
    assert.equal(request.tools,undefined);
    assert.equal(JSON.parse(request.messages[1].content).body,article.body);
    return Response.json({message:{content:JSON.stringify({...response,verdict:"Insufficient evidence"})}});
  });
  assert.equal((await analyzeArticle(article,"U.S.")).verdict,"Insufficient evidence");
});

test("offline and missing-model errors are actionable through the API",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>{throw new Error("connection refused");});
  const offline=await call({text:articleText,lens:"Canada"});
  assert.equal(offline.status,503);
  assert.equal((await offline.json()).code,"offline");
  mock.mock.mockImplementation(async()=>Response.json({models:[]}));
  const missing=await call({text:articleText,lens:"Canada"});
  assert.equal(missing.status,503);
  const result=await missing.json();
  assert.equal(result.code,"missing");
  assert.match(result.message,/Pull it in Ollama/);
  assert.equal(result.model,"qwen2.5:3b");
});

test("a qualifying headline still gets a clearly scoped rating while Ollama is offline", async t=>{
  t.mock.method(globalThis,"fetch",async()=>{throw new Error("connection refused");});
  const result=await call({text:articleText,headline:"Liberals brace for a blue wave in byelections",lens:"Canada"});
  assert.equal(result.status,200);
  const {assessment}=await result.json();
  assert.equal(assessment.verdict,"Lean right");
  assert.equal(assessment.scope,"Headline only");
  assert.match(assessment.explanation.assessment,/did not complete/);
});
