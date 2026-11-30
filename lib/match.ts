// Tolerant matching for model-copied excerpts.
// Local models routinely straighten curly quotes, swap dashes, collapse whitespace,
// change case or wrap the excerpt in quotation marks. Exact `includes` rejected
// almost every excerpt, which pushed most articles to "Insufficient evidence".
// We match on a folded form, then return the original source substring so the
// displayed quote is always verbatim.

function fold(char: string) {
  if (/[‘’‚‛′`´]/.test(char)) return "'";
  if (/[“”„‟″«»]/.test(char)) return '"';
  if (/[‐-―−]/.test(char)) return "-";
  if (char === "…") return "...";
  return char.toLowerCase();
}

function normalize(text: string) {
  let out = "";
  const map: number[] = [];
  let space = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (/\s/.test(char)) {
      if (!space && out.length) { out += " "; map.push(index); }
      space = true;
      continue;
    }
    space = false;
    const folded = fold(char);
    out += folded;
    for (let k = 0; k < folded.length; k++) map.push(index);
  }
  return { out, map };
}

const edgeMarks = /^[\s"'“”‘’«»]+|[\s"'“”‘’«»]+$/g;

function find(source: string, quote: string, minimum: number) {
  const needle = normalize(quote.replace(edgeMarks, "")).out.trim();
  if (needle.length < minimum) return null;
  const haystack = normalize(source);
  const at = haystack.out.indexOf(needle);
  if (at < 0) return null;
  return source.slice(haystack.map[at], haystack.map[at + needle.length - 1] + 1);
}

/** Returns the verbatim source passage the model meant, or null when it isn't in the source. */
export function locate(source: string | null | undefined, quote: string): string | null {
  if (!source) return null;
  const direct = find(source, quote, 8);
  if (direct) return direct;
  // Models often elide with an ellipsis. Accept the longest contiguous piece if it is substantial.
  const pieces = quote.split(/\.\.\.|…/).map(piece => piece.trim()).sort((a, b) => b.length - a.length);
  if (pieces.length > 1) return find(source, pieces[0], 20);
  return null;
}

/** Loose containment for short phrases quoted inside the model's own prose. */
export function mentions(source: string, phrase: string) {
  return normalize(source).out.includes(normalize(phrase.replace(edgeMarks, "")).out.trim());
}
