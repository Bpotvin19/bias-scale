import { z } from "zod";

export type Article = { headline:string|null; publisher:string|null; byline:string|null; date:string|null; body:string };
export const lensSchema = z.enum(["Canada","U.S."]);
export type Lens = z.infer<typeof lensSchema>;
export const directions = ["Left","Lean left","Centre","Lean right","Right"] as const;
export const verdicts = [...directions,"Mixed","Insufficient evidence"] as const;
const line = z.string().trim().min(4).max(700);
export const modelSchema = z.strictObject({
  verdict:z.enum(verdicts),
  explanation:z.strictObject({assessment:line,reason:line}),
  excerpts:z.array(z.strictObject({
    quote:z.string().min(8).max(500),
    source:z.enum(["headline","narration","attributed"]),
    speaker:z.string().trim().min(1).max(140),
    signal:line,
    supports:z.enum(["left","right","centre","none"]),
    influence:z.enum(["low","medium","high"]),
  })).max(3),
  claims:z.array(z.strictObject({quote:z.string().min(8).max(600),counterargument:line,resolution:line,
    kind:z.enum(["empirical","value","framing","established"])})).max(3),
});
export type Assessment = z.infer<typeof modelSchema> & {
  confidence?: "Low"|"Moderate"|"High";
  scope?: "Headline only"|"Article";
};
export type AuthorHistory = {
  background: {label:string; detail:string; url:string}[];
  samples: {url:string; headline:string|null; date:string|null; verdict:Assessment["verdict"]; reason:string}[];
  pattern: string|null;
  skipped: number;
};
export type Result = {article:Article; assessment:Assessment; lens:Lens; authorHistory:AuthorHistory};
