"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { directions, type Article, type Lens, type Result } from "../lib/contracts.ts";

type Failure = {code?:string;message:string;model?:string;article?:Article};
// Set at build time on Netlify (netlify.toml). Local builds keep the on-device wording.
const hosted = process.env.NEXT_PUBLIC_HOSTED==="1";

const signed = (score:number) => score>0 ? `+${score}` : score<0 ? `−${-score}` : "0";

function Scale({verdict,score}:{verdict?:Result["assessment"]["verdict"];score?:number|null}) {
  const placed = typeof score==="number";
  return <div className={placed?"scale placed":"scale"} role="group" aria-label={verdict ? `Framing assessment: ${verdict}${placed?`, score ${signed(score)}`:""}` : "Political framing scale"}>
    <div className="track" aria-hidden="true" />
    {placed && <span className="marker" aria-hidden="true" style={{left:`${(score+100)/2}%`}}/>}
    <ol>{directions.map(direction=><li key={direction} className={verdict===direction?"selected":""}
      aria-current={verdict===direction?"true":undefined}>{direction}</li>)}</ol>
  </div>;
}

function ArticlePanel({article}:{article:Article}) {
  return <details className="article-panel">
    <summary>Read the extracted article</summary>
    {article.headline && <h3>{article.headline}</h3>}
    {article.body.split("\n").filter(Boolean).map((paragraph,index)=><p key={index}>{paragraph}</p>)}
  </details>;
}

function OtherSide({assessment}:{assessment:Result["assessment"]}) {
  const views = assessment.viewpoints;
  if (!views || (!views.left && !views.right)) return null;
  const leansLeft = assessment.verdict==="Left" || assessment.verdict==="Lean left";
  const leansRight = assessment.verdict==="Right" || assessment.verdict==="Lean right";
  // Show the opposing side first when the article leans; otherwise both sides side by side.
  const order: ("left"|"right")[] = leansLeft ? ["right","left"] : ["left","right"];
  return <section className="result-section">
    <h3>{leansLeft ? "The view from the right" : leansRight ? "The view from the left" : "How each side would read it"}</h3>
    <p className="muted">{leansLeft||leansRight ? "The strongest case the other side would make, followed by the side the article leans toward." :
      "The strongest case each side would make about this story."}</p>
    <div className="viewpoints">{order.filter(side=>views[side]).map((side,index)=>
      <div key={side} className={`viewpoint ${side}${(leansLeft||leansRight)&&index===0?" opposing":""}`}>
        <p className="eyebrow">{side==="left"?"Left":"Right"}{(leansLeft||leansRight)&&index===0?" · opposing view":""}</p>
        <p>{views[side]}</p>
      </div>)}</div>
  </section>;
}

function Results({result}:{result:Result}) {
  const {article,assessment,lens}=result;
  const byline = [article.publisher,article.byline,article.date?.slice(0,10)].filter(Boolean).join("  ·  ");
  return <section className="results" aria-label="Article analysis">
    <div className="result-head">
      <p className="eyebrow">{lens} political lens</p>
      <h2>{article.headline || "Pasted article"}</h2>
      {byline && <p className="metadata">{byline}</p>}
    </div>
    <div className="verdict">
      <div><h3 className="eyebrow">{assessment.scope==="Headline only"?"Headline framing":assessment.scope==="Summary only"?"Video summary framing":"Overall framing"}</h3>
        <p className="verdict-name">{assessment.verdict}</p>
        {typeof assessment.score==="number" && <p className="score">Score <strong>{signed(assessment.score)}</strong> <span>(−100 left · +100 right)</span></p>}
        {assessment.confidence && <p className="rating-confidence">{assessment.confidence} confidence</p>}
      </div>
      <Scale verdict={assessment.verdict} score={assessment.score}/>
      <p>{assessment.explanation.assessment} {assessment.explanation.reason}</p>
      {article.kind==="video" && <p className="muted">This link is a video. Bias Scale analyzed its headline and short on-page summary only. To rate what is said in the video, paste a transcript with <strong>Use article text</strong>.</p>}
      {article.truncated && <p className="muted">This article is long, so only its first 24,000 characters were analyzed.</p>}
    </div>
    <OtherSide assessment={assessment}/>
    <section className="result-section">
      <h3>What drove the assessment</h3>
      {assessment.excerpts.length ? <ul className="evidence">{assessment.excerpts.map(item=><li key={item.quote}>
        <div className="evidence-meta"><span>{item.source==="headline"?"Headline":item.source==="narration"?"Narration":"Attributed quotation"} · {item.speaker}</span>
          <span>{item.supports==="none"?"No directional signal":`Supports ${item.supports}`} · {item.influence} influence</span></div>
        <blockquote>{item.quote}</blockquote><p>{item.signal}</p>
      </li>)}</ul> : <p className="muted">No exact excerpts were verified for this assessment.</p>}
    </section>
    <section className="result-section">
      <h3>Strongest counterarguments</h3>
      {assessment.claims.length ? <ul className="evidence">{assessment.claims.map((item,index)=><li key={index}>
        <div className="evidence-meta">{item.kind==="framing"?"Framing under challenge":"Article claim"}</div><blockquote>{item.quote}</blockquote>
        <dl><dt>Counterargument</dt><dd>{item.counterargument}</dd>
        <dt>{item.kind==="value"?"Trade-off":"Evidence to look for"}</dt><dd>{item.resolution}</dd></dl>
      </li>)}</ul> : <p className="muted">No specific claim or framing assumption could be grounded in the supplied text.</p>}
    </section>
    <section className="result-section">
      <h3>Author’s public record</h3>
      {article.byline && <p><strong>{article.byline}</strong></p>}
      <p className="muted">Professional affiliations and past writing are shown separately from this article’s rating.</p>
      {result.authorHistory.background.length>0 && <ul className="evidence">
        {result.authorHistory.background.map(item=><li key={item.url}>
          <p>{item.detail}</p><a href={item.url} target="_blank" rel="noreferrer">{item.label}</a>
        </li>)}
      </ul>}
      <p><strong>{result.authorHistory.pattern ?? "Writing pattern undetermined"}</strong></p>
      {!result.authorHistory.pattern && <p className="muted">{article.byline?
        "Add at least two earlier articles with the same byline to assess a pattern in the author’s published work.":
        "The supplied article has no usable byline to match against earlier writing."}</p>}
      {result.authorHistory.skipped>0 && <p className="muted">{result.authorHistory.skipped} submitted sources could not be used as distinct, earlier, same-byline articles with a body-based rating.</p>}
      {result.authorHistory.samples.length>0 && <ul className="evidence">
        {result.authorHistory.samples.map(item=><li key={item.url}>
          <p><a href={item.url} target="_blank" rel="noreferrer">{item.headline ?? "Earlier article"}</a></p>
          <p className="metadata">{[item.verdict,item.date?.slice(0,10)].filter(Boolean).join(" · ")}</p><p>{item.reason}</p>
        </li>)}
      </ul>}
    </section>
    <ArticlePanel article={article}/>
  </section>;
}

export default function Home() {
  const [lensValue,setLens]=useState<Lens>("Canada");
  const [urlValue,setUrl]=useState("");
  // Links such as /?url=https://…&lens=U.S. (used by benterminal.netlify.app) prefill and start an analysis.
  const linkedRun=useRef(false);
  useEffect(()=>{
    if (linkedRun.current) return;
    linkedRun.current=true;
    const params=new URLSearchParams(window.location.search);
    const linked=params.get("url")?.trim().slice(0,2048);
    const linkedLens:Lens=params.get("lens")?.toLowerCase().startsWith("u")?"U.S.":"Canada";
    if (!linked) return;
    setUrl(linked);
    setLens(linkedLens);
    window.history.replaceState(null,"",window.location.pathname);
    void submit(null,"url",{url:linked,lens:linkedLens});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  const [text,setText]=useState("");
  const [headline,setHeadline]=useState("");
  const [prior,setPrior]=useState("");
  const [paste,setPaste]=useState(false);
  const [busy,setBusy]=useState(false);
  const [failure,setFailure]=useState<Failure>();
  const [result,setResult]=useState<Result>();

  async function submit(event:FormEvent<HTMLFormElement>|null, source:"url"|"text", linked?:{url:string;lens:Lens}) {
    event?.preventDefault();
    if (busy) return;
    const url = linked?.url ?? urlValue;
    const lens = linked?.lens ?? lensValue;
    const priorUrls=prior.split("\n").map(line=>line.trim()).filter(Boolean);
    if (source==="url" && (priorUrls.length>3 || priorUrls.some(link=>link.length>2048))) {
      setFailure({message:"Enter up to three earlier article URLs, one per line."});
      return;
    }
    if (source==="url") setPaste(false);
    setFailure(undefined);
    setResult(undefined);
    setBusy(true);
    try {
      const response=await fetch("/api/analyze",{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify(source==="text"?{text,headline,lens}:{url,lens,priorUrls})});
      if (!response.ok) {
        const error:Failure=await response.json();
        // When a page can't be read, open the paste box so the user can still get an analysis.
        if (source==="url" && error.code==="article" && /couldn’t read the article text|access prompt|preview|couldn’t extract|did not return|could not be reached|took too long/i.test(error.message)) {
          error.message=`${error.message} You can paste the article text below instead.`;
          setPaste(true);
        }
        setFailure(error);
        return;
      }
      setResult(await response.json());
    } catch {
      setFailure({message:"The local Bias Scale server could not be reached. Check that it is running and try again."});
    } finally {setBusy(false);}
  }

  return <main className="shell">
    <header className="masthead">
      <div className="wordmark"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2 17h20M4 13V9m4 4V7m4 6V4m4 9V7m4 6V9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg>Bias Scale</div>
      <div className="local"><span aria-hidden="true"/>{hosted?"Nothing is stored":"On-device analysis"}</div>
    </header>
    <section className="intro">
      <div className="hero">
        <p className="eyebrow">Article framing &amp; counterarguments</p>
        <h1>Bias Scale<span>.</span></h1>
        <p className="lede">How does an article frame the issue? What are the strongest counterarguments to its main claims?</p>
      </div>
      <div className="composer" aria-busy={busy}>
      <form onSubmit={event=>void submit(event,"url")}>
        <fieldset disabled={busy}>
          <legend className="sr-only">Choose an article and political lens</legend>
          <div className="form-top">
            <label htmlFor="article-url">Article URL</label>
            <div className="lens" role="radiogroup" aria-label="Political lens">
              {(["Canada","U.S."] as const).map(option=><label key={option}>
                <input type="radio" name="lens" value={option} checked={lensValue===option} onChange={()=>setLens(option)}/><span>{option}</span>
              </label>)}
            </div>
          </div>
          <div className="entry">
            <input id="article-url" type="text" inputMode="url" autoComplete="off" spellCheck={false} required placeholder="https://publication.com/article" maxLength={2048} value={urlValue} onChange={event=>{
              setUrl(event.target.value);
              if(failure?.code==="article") setFailure(undefined);
            }}/>
            <button className="primary" type="submit">{busy?"Analyzing…":"Analyze"}</button>
          </div>
          <details className="history-input">
            <summary>Compare the author’s earlier writing</summary>
            <label htmlFor="prior-articles">Up to three public article URLs, one per line</label>
            <textarea id="prior-articles" rows={3} maxLength={6150} value={prior} onChange={event=>setPrior(event.target.value)}/>
          </details>
          {failure && <div className="alert" role="alert">
            <p>{failure.message}</p>
            {!hosted && ["offline","missing"].includes(failure.code ?? "") && <div className="setup">
              <p>Install <a href="https://ollama.com/download/mac" target="_blank" rel="noreferrer">Ollama for Mac</a> if needed, then open the app or run:</p>
              <pre>OLLAMA_NO_CLOUD=1 ollama serve</pre>
              <p>In a second terminal, download the configured model:</p>
              <pre>ollama pull {/^[\w.:-]+$/.test(failure.model ?? "")?failure.model:"qwen2.5:7b"}</pre>
            </div>}
          </div>}
          <div className="form-foot"><p role="status">{busy?(hosted?"Reading and analyzing. This takes 15 to 40 seconds.":"Reading and analyzing locally. The first run can take a minute."):
              (hosted?"Articles are analyzed by Claude and never stored.":"Article text stays on this Mac.")}</p>
            <button className="text-button" type="button" aria-expanded={paste} aria-controls="manual-entry" onClick={()=>setPaste(!paste)}>Use article text</button>
          </div>
        </fieldset>
      </form>
      <form id="manual-entry" className="manual-entry" hidden={!paste} onSubmit={event=>void submit(event,"text")}>
        <fieldset disabled={busy}>
          <legend className="sr-only">Analyze pasted text</legend>
          <div className="paste-fields">
            <label htmlFor="article-text">Article text</label>
            <textarea id="article-text" value={text} maxLength={24000} required rows={6} placeholder="Paste the full article." onChange={event=>setText(event.target.value)}/>
            <label htmlFor="headline">Headline <span className="muted">(optional)</span></label>
            <input id="headline" value={headline} maxLength={500} onChange={event=>setHeadline(event.target.value)}/>
          </div>
          <button className="primary" type="submit">Analyze text</button>
        </fieldset>
      </form>
      </div>
    </section>
    {result ? <Results result={result}/> : <>
      {failure?.article && <ArticlePanel article={failure.article}/>}
      <section className="preview" aria-label="Framing scale preview">
        <div><h2>Framing scale</h2><p>Scores run from −100 (left) to +100 (right). Insufficient evidence sits off the scale.</p></div>
        <Scale/>
      </section>
    </>}
  </main>;
}
