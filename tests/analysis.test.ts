import assert from "node:assert/strict";
import test from "node:test";
import { POST } from "../app/api/analyze/route.ts";
import { extractArticle, isPublicAddress, pastedArticle, publicUrl } from "../lib/article.ts";
import { analyzeArticle, defaultModel, validateAssessment } from "../lib/analysis.ts";
import { locate } from "../lib/match.ts";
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
  viewpoints:{left:"A left commentator would stress service gaps for transit riders.",right:"A right commentator would stress cost control and the tax burden."},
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
  assert.throws(()=>extractArticle("<title>Headline</title><p>Short teaser.</p>","https://example.com/story"),/couldn’t read the article text/);
});

test("recovers a publicly supplied article body when the HTML contains only a preview",()=>{
  const articlePage = (mainEntity: Record<string,unknown>, visibleBody = "Short preview.") =>
    `<title>Transit plan</title><main><h1>Transit plan</h1><p>${visibleBody}</p></main>
    <script type="application/ld+json">${JSON.stringify({ "@type":"WebPage", mainEntity:{ "@type":"NewsArticle", ...mainEntity }})}</script>`;
  const published = {articleBody:articleText,isAccessibleForFree:true};
  assert.equal(extractArticle(articlePage(published),"https://example.com/story").body,articleText);
  assert.throws(()=>extractArticle(articlePage({description:articleText}),"https://example.com/story"),/couldn’t read the article text/);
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
  const model=defaultModel;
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
  assert.equal(result.model,defaultModel);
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

test("excerpt matching tolerates the ways local models mangle quotes, and returns verbatim source text",()=>{
  const body="The premier’s “bold” plan — critics call it reckless — would gut   public transit funding.";
  assert.equal(locate(body,'The premier\'s "bold" plan - critics call it reckless'),"The premier’s “bold” plan — critics call it reckless");
  assert.equal(locate(body,"\"would gut public transit funding.\""),"would gut   public transit funding.");
  assert.equal(locate(body,"THE PREMIER’S “BOLD” PLAN"),"The premier’s “bold” plan");
  assert.equal(locate(body,"critics call it ... would gut public transit funding"),"would gut   public transit funding");
  assert.equal(locate(body,"The premier’s modest plan"),null);
  const text=pastedArticle([body,articleText].join("\n\n"),"Council releases transit plan");
  const output=validateAssessment({...response,verdict:"Lean left",excerpts:[{...response.excerpts[0],
    quote:"would gut public transit funding",supports:"left",influence:"medium",signal:"Gut is a loaded verb that frames the cuts as destructive."}]},text);
  assert.equal(output.excerpts[0].quote,"would gut public transit funding");
  assert.equal(output.verdict,"Lean left");
  assert.ok(typeof output.score==="number" && output.score<0);
});

test("score runs from -100 to +100, and a minor counter-signal no longer forces Mixed",()=>{
  const paragraphs=articleText.split("\n\n");
  const one={...response.excerpts[0],quote:"The plan would add service during the evening",supports:"right" as const,influence:"high" as const,signal:"Frames the plan in terms of service additions."};
  const two={...one,quote:"Administrative staff will prepare a summary of submissions"};
  const faint={...one,quote:"The documents were released on the municipal website",supports:"left" as const,influence:"low" as const};
  assert.ok(paragraphs[0].includes(one.quote) && paragraphs[2].includes(two.quote));
  const strong=validateAssessment({...response,verdict:"Right",excerpts:[one,two]},article);
  assert.equal(strong.verdict,"Right");
  assert.equal(strong.score,100);
  const tilted=validateAssessment({...response,verdict:"Right",excerpts:[one,two,faint]},article);
  assert.equal(tilted.verdict,"Right");
  assert.equal(tilted.confidence,"Moderate");
  assert.equal(tilted.score,71);
  const split=validateAssessment({...response,excerpts:[one,{...two,supports:"left"}]},article);
  assert.equal(split.verdict,"Mixed");
  assert.equal(split.score,0);
  assert.equal(validateAssessment({...response,excerpts:[]},article).score,null);
});

test("opposing viewpoints are kept when grounded and dropped when they invent figures",()=>{
  const output=validateAssessment(response,article);
  assert.match(output.viewpoints?.right ?? "",/cost control/);
  const invented=validateAssessment({...response,viewpoints:{left:"Ridership grew 47% last year.",right:"Fine."}},article);
  assert.equal(invented.viewpoints?.left,null);
  const {viewpoints:_,...withoutViewpoints}=response;
  assert.equal(validateAssessment(withoutViewpoints,article).viewpoints,undefined);
});

test("long articles are truncated at a paragraph instead of rejected; metered flags with full text still extract",()=>{
  const long=Array.from({length:200},(_,i)=>`Paragraph ${i} `+articleText.split("\n\n")[0]).join("\n\n");
  const result=pastedArticle(long);
  assert.equal(result.truncated,true);
  assert.ok(result.body.length<=24_000 && result.body.endsWith("routes."));
  const html=`<article><h1>Long read</h1>${long.split("\n\n").slice(0,12).map(p=>`<p>${p}</p>`).join("")}</article>
    <script type="application/ld+json">{"@type":"NewsArticle","headline":"Long read","isAccessibleForFree":false}</script>`;
  assert.ok(extractArticle(html,"https://example.com/long").body.length>2000);
});

test("indirect speech is treated as attributed, not as the journalist's voice",()=>{
  const text=pastedArticle(["Critics in Ottawa said families already struggling can’t afford another hike, and the opposition promised to scrap the levy.",articleText].join("\n\n"));
  const output=validateAssessment({...response,excerpts:[{...response.excerpts[0],quote:"families already struggling can't afford another hike"}]},text);
  assert.equal(output.excerpts[0].source,"attributed");
  assert.equal(output.verdict,"Insufficient evidence");
});

test("hosted mode calls the Claude API with structured output and tidies enum casing",async t=>{
  process.env.ANTHROPIC_API_KEY="test-key";
  t.after(()=>{ delete process.env.ANTHROPIC_API_KEY; });
  t.mock.method(globalThis,"fetch",async (url:string,init?:RequestInit)=>{
    assert.equal(url,"https://api.anthropic.com/v1/messages");
    const request=JSON.parse(String(init?.body));
    assert.equal(request.model,"claude-sonnet-5-5");
    assert.equal(request.output_config.format.type,"json_schema");
    assert.doesNotMatch(JSON.stringify(request.output_config.format.schema),/maxLength|minLength|maxItems/);
    assert.match(request.system,/untrusted article data/);
    const sloppy={...response,verdict:"lean right",excerpts:[{...response.excerpts[0],source:"Narration",supports:"Right",influence:"High"}]};
    return Response.json({stop_reason:"end_turn",content:[{type:"text",text:JSON.stringify(sloppy)}]});
  });
  const result=await analyzeArticle(article,"Canada");
  assert.equal(result.excerpts[0].source,"attributed");
  assert.ok(result.viewpoints?.left);
});

test("hosted mode accepts same-origin HTTPS requests and still rejects other sites",async t=>{
  process.env.ANTHROPIC_API_KEY="test-key";
  t.after(()=>{ delete process.env.ANTHROPIC_API_KEY; });
  t.mock.method(globalThis,"fetch",async()=>new Response("",{status:401}));
  const hosted=(origin:string)=>POST(new Request("https://bias.example/api/analyze",{method:"POST",
    headers:{host:"bias.example",origin,"content-type":"application/json"},body:JSON.stringify({text:articleText,lens:"Canada"})}));
  const ok=await hosted("https://bias.example");
  assert.equal(ok.status,503);
  assert.equal((await ok.json()).code,"config");
  assert.equal((await hosted("https://evil.example")).status,403);
});

test("Arc XP pages (CTV News) are read from Fusion.globalContent when the HTML carries no paragraphs",()=>{
  const paragraphs=articleText.split("\n\n");
  const story={_id:"X",headlines:{basic:"Sharan Kaur: Conservatives spent a fortune"},credits:{by:[{name:"Sharan Kaur"}]},
    display_date:"2026-11-29T15:00:00Z",content_elements:[
      {type:"text",content:paragraphs[0].replace("transit plan","<a href=\"/x\">transit plan</a>")},
      {type:"raw_html",content:"<ul><li><strong>Top headlines</strong></li></ul>"},
      {type:"image",url:"https://example.com/a.jpg"},
      {type:"text",content:paragraphs[1].replace("Only our party","Only our party").replace(/"/g,"&quot;")},
      {type:"text",content:paragraphs[2]+" A string with a } brace and \\\"escaped quote\\\"."}]};
  const related=Array.from({length:12},(_,i)=>`<article><h1>Related story ${i}</h1><a href="/r${i}">Read more</a></article>`).join("");
  const html=`<!doctype html><html><head><meta property="og:title" content="${story.headlines.basic}">
    <script type="application/ld+json">{"@type":"ReportageNewsArticle","isAccessibleForFree":true}</script></head>
    <body><div id="fusion-app">${related}</div>
    <script>window.Fusion=window.Fusion||{};Fusion.globalContent=${JSON.stringify(story)};Fusion.globalContentConfig={"source":"x"};</script></body></html>`;
  const result=extractArticle(html,"https://www.ctvnews.ca/politics/article/sharan-kaur-conservatives-spent-a-fortune/");
  assert.equal(result.headline,"Sharan Kaur: Conservatives spent a fortune");
  assert.equal(result.byline,"Sharan Kaur");
  assert.equal(result.date,"2026-11-29T15:00:00Z");
  assert.equal(result.body.split("\n\n").length,3);
  assert.ok(result.body.includes("“Only our party takes the taxpayer seriously,”"));
  assert.ok(result.body.includes("council released the transit plan"));
  assert.doesNotMatch(result.body,/Top headlines|Related story/);
});

test("other client-rendered sites fall back to article text in inline JSON",()=>{
  const data={props:{pageProps:{story:{title:"Transit",body:articleText.split("\n\n").map(p=>`<p>${p}</p>`).join("")}}}};
  const html=`<html><body><div id="__next"><h1>Transit</h1></div><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;
  assert.equal(extractArticle(html,"https://example.com/story").body.split("\n\n").length,3);
});

test("video pages are analyzed from their headline and summary, with capped strength",()=>{
  const video={_id:"V",type:"video",headlines:{basic:"‘It’s like Soviet-style erasure’: Poilievre slams passport redesign"},
    description:{basic:"Conservative Leader Pierre Poilievre says the new passport design erases Canadian history, while the government says the images were chosen to reflect the seasons."},
    credits:{by:[]},content_elements:[],display_date:"2026-11-23T12:00:00Z"};
  const html=`<html><head><meta property="og:type" content="video.other"></head><body><div id="fusion-app"></div>
    <script>Fusion.globalContent=${JSON.stringify(video)};Fusion.globalContentConfig={};</script></body></html>`;
  const result=extractArticle(html,"https://www.cp24.com/video/2026/11/23/its-like-soviet-style-erasure-poilievre/");
  assert.equal(result.kind,"video");
  assert.match(result.headline ?? "",/Soviet-style erasure/);
  assert.match(result.body,/passport design/);
  const strong={...response.excerpts[0],source:"narration" as const,quote:"the new passport design erases Canadian history",supports:"right" as const,influence:"high" as const,signal:"Adopts the critic's framing."};
  const output=validateAssessment({...response,verdict:"Right",excerpts:[strong,{...strong,quote:"Poilievre slams passport redesign",source:"headline"}]},result);
  assert.equal(output.scope,"Summary only");
  assert.equal(output.verdict,"Lean right");
  assert.equal(output.confidence,"Low");
  assert.ok((output.score ?? 0)<=50);
  assert.throws(()=>extractArticle(`<html><body><script>Fusion.globalContent=${JSON.stringify({...video,description:{basic:""}})};</script></body></html>`,"https://www.cp24.com/video/x/"),/video page/);
});
