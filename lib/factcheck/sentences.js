// lib/factcheck/sentences.js
//
// The SERVER decides what the verifier must judge. This module splits an article body into
// "checkable sentences" and numbers them 1..N in order. The verifier must give one verdict for
// every number (see claims.js), and the report shows the server's own sentence for each number:
// the model never chooses which part of the article it reads, and never supplies article text.
//
// What is skipped: blank lines, markup-only pieces, the article's reference section and lines
// shaped like a journal citation (lines.js, the same classifier numbers.js and citation.js use),
// and headings that make no claim. A table row or a bullet is one sentence.

import { classifyLines } from './lines.js';
import { splitSentences } from './text.js';

// An article with more checkable sentences than this is not checked (it is not cut and passed).
export const MAX_SENTENCES = 120;

const LIST_MARKER = /^\s{0,6}(?:[-*+]\s{1,4}|\d{1,3}[.)]\s{1,4})/;
const HEADING_MARK = /^\s{0,3}#{1,6}\s+/;

const hasLetter = s => /\p{L}/u.test(s);

// A heading is skipped ONLY when every word in it is a known label word ("## Key findings",
// "**Study design**", "Strengths and limitations"). Every other heading is a sentence and gets a
// verdict: "## Butyrate cures colitis" and "**No side effects**" are claims written as
// headings, and they must not leave the list without a check. The words below cannot make a claim.
const LABEL_WORDS = new Set(['reference', 'references', 'source', 'sources', 'citation', 'citations', 'full',
  'abstract', 'aim', 'aims', 'and', 'authors', 'background', 'clinical', 'conclusion',
  'conclusions', 'context', 'design', 'discussion', 'findings', 'for', 'implications', 'interpretation',
  'intervention', 'introduction', 'key', 'limitations', 'main', 'method', 'methods', 'objective', 'objectives',
  'of', 'outcome', 'outcomes', 'overview', 'participants', 'population', 'practice', 'results', 'strengths',
  'study', 'summary', 'takeaway', 'takeaways', 'the', 'what', 'this', 'means']);
const MAX_LABEL_WORDS = 5;
function headingMakesClaim(text) {
  const bare = text.replace(HEADING_MARK, '').replace(/[*_:]/g, ' ').trim();
  const labelWords = bare.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const isLabel = labelWords.length > 0 && labelWords.length <= MAX_LABEL_WORDS && labelWords.every(w => LABEL_WORDS.has(w));
  if (!isLabel) return true;
  return /[.!?]$/.test(bare) || /\d/.test(bare);
}

/**
 * @param {string} body  the article body
 * @returns {{ sentences: Array<{ i: number, text: string }>, incomplete: boolean }}
 *   `incomplete` is true when part of the body could not be read (too many lines, or a line
 *   longer than lines.js MAX_LINE), so the caller must not treat the list as the whole article.
 */
export function checkableSentences(body) {
  const lines = classifyLines(body);
  const pieces = [];
  for (const l of lines) {
    if (l.kind === 'blank' || l.kind === 'reference') continue;
    let text = l.text.trim();
    if (!text) continue;
    if (l.kind === 'heading') {
      if (!headingMakesClaim(text)) continue;
      text = text.replace(HEADING_MARK, '').trim();
      pieces.push(text);
      continue;
    }
    // A table row, a bullet and a numbered item are one sentence each.
    if (text.startsWith('|') || LIST_MARKER.test(text)) {
      pieces.push(text.replace(LIST_MARKER, '').replace(/^>\s?/, '').trim());
      continue;
    }
    for (const s of splitSentences(text.replace(/^>\s?/, ''))) pieces.push(s);
  }
  const sentences = [];
  for (const text of pieces) {
    // "Markup only" (a table rule "|---|---|", "***", a lone "12.") has no letter: nothing to judge.
    if (!hasLetter(text)) continue;
    sentences.push({ i: sentences.length + 1, text });
  }
  return { sentences, incomplete: lines.truncated === true };
}
