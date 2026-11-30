import { z } from "zod";

export type Article = { headline:string|null; publisher:string|null; byline:string|null; date:string|null; body:string; truncated?:boolean; kind?:"article"|"video" };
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
  viewpoints:z.strictObject({left:z.string().trim().min(4).max(900),right:z.string().trim().min(4).max(900)}),
});
// Ollama receives modelSchema (viewpoints required). Parsing tolerates a model that omits them.
export const parsedSchema = modelSchema.extend({viewpoints:modelSchema.shape.viewpoints.optional()});
export type Assessment = Omit<z.infer<typeof modelSchema>,"viewpoints"> & {
  viewpoints?: {left:string|null; right:string|null};
  /** -100 (left) to +100 (right); null when there is no directional evidence to place it. */
  score?: number|null;
  confidence?: "Low"|"Moderate"|"High";
  scope?: "Headline only"|"Summary only"|"Article";
};
export type AuthorHistory = {
  background: {label:string; detail:string; url:string}[];
  samples: {url:string; headline:string|null; date:string|null; verdict:Assessment["verdict"]; reason:string}[];
  pattern: string|null;
  skipped: number;
};
export type Result = {article:Article; assessment:Assessment; lens:Lens; authorHistory:AuthorHistory};
