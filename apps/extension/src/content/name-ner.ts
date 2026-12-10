/**
 * Person names in free text, found by a local NER model.
 *
 * Rules (page-text.ts, outbound-guard.ts) catch names next to a label ("Name: ...") or after
 * a greeting ("Welcome back, ..."). A name inside a sentence ("Order placed by Ravi Kumar",
 * a chat message, a review) needs a model. The model (BERT NER, quantized) runs in the
 * extension's offscreen document; nothing leaves the browser.
 *
 * This module is the pure part: given model output for a block of text, replace the names with
 * [NAME]. It is tested with a fake detector, so it does not depend on the model being present.
 */

export const NAME_MASK = '[NAME]';

/** One entity from the token-classification pipeline (aggregation_strategy "simple"). */
export interface NerEntity {
  entity_group?: string;
  entity?: string;
  word: string;
  score: number;
  start?: number;
  end?: number;
}

/** Finds entities in each text; one array per input text, in order. */
export type NameDetector = (texts: string[]) => Promise<NerEntity[][]>;

/** Below this score a PER prediction is ignored. Low on purpose: a missed name leaks, a false hit only hides a word. */
export const DEFAULT_MIN_SCORE = 0.4;

function isPerson(e: NerEntity): boolean {
  const label = (e.entity_group ?? e.entity ?? '').toUpperCase();
  return label === 'PER' || label.endsWith('-PER');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** "##esh" sub-word pieces and stray spaces from the tokenizer -> the surface word. */
function cleanWord(word: string): string {
  return word.replace(/\s*##/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Replace every person name the model found in `text` with [NAME].
 * Uses character offsets when the pipeline gives them, otherwise matches the word itself.
 * Already-masked tokens ("[REDACTED]", "[EMAIL]") are never touched.
 */
export function maskNames(text: string, entities: NerEntity[], minScore = DEFAULT_MIN_SCORE): { text: string; count: number } {
  const people = entities.filter((e) => isPerson(e) && e.score >= minScore);
  if (!people.length) return { text, count: 0 };

  // 1. Offsets, applied right to left so earlier offsets stay valid.
  const ranged = people
    .filter((e) => typeof e.start === 'number' && typeof e.end === 'number' && e.end! > e.start! && e.end! <= text.length)
    .sort((a, b) => b.start! - a.start!);
  let out = text;
  let count = 0;
  let lastStart = Infinity;
  for (const e of ranged) {
    if (e.end! > lastStart) continue; // overlapping span
    const piece = out.slice(e.start!, e.end!);
    if (/\[[A-Z_]+\]/.test(piece)) continue;
    out = out.slice(0, e.start!) + NAME_MASK + out.slice(e.end!);
    lastStart = e.start!;
    count++;
  }

  // 2. Entities without offsets: match the word (whole words, every occurrence).
  const words = people
    .filter((e) => !(typeof e.start === 'number' && typeof e.end === 'number'))
    .map((e) => cleanWord(e.word))
    .filter((w) => w.length >= 2 && !/^\[?[A-Z_]+\]?$/.test(w) && !/^[^A-Za-zÀ-ɏऀ-෿]+$/.test(w))
    .sort((a, b) => b.length - a.length);
  for (const w of new Set(words)) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(w)}(?![\\p{L}\\p{N}])`, 'gu');
    out = out.replace(re, () => {
      count++;
      return NAME_MASK;
    });
  }

  // "[NAME] [NAME]" (first + last name found separately) -> one token.
  out = out.replace(/\[NAME\](?:\s+\[NAME\])+/g, NAME_MASK);
  return { text: out, count };
}

export interface NameScrubResult {
  blocks: string[];
  /** Indexes of blocks that had a name removed (their elements are blacked out in screenshots). */
  changed: number[];
  names: number;
  /** false when the detector failed or timed out: only the rule-based checks ran. */
  modelRan: boolean;
}

/**
 * Run the detector over text blocks and mask names. Never throws: on error or timeout it returns
 * the blocks unchanged with modelRan=false, so the caller can tell the user.
 */
export async function scrubNames(blocks: string[], detect: NameDetector, timeoutMs = 15_000): Promise<NameScrubResult> {
  if (!blocks.length) return { blocks, changed: [], names: 0, modelRan: true };
  let entities: NerEntity[][];
  try {
    entities = await Promise.race([
      detect(blocks),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('NER timeout')), timeoutMs)),
    ]);
  } catch {
    return { blocks, changed: [], names: 0, modelRan: false };
  }
  if (!Array.isArray(entities) || entities.length !== blocks.length) return { blocks, changed: [], names: 0, modelRan: false };
  const changed: number[] = [];
  let names = 0;
  const out = blocks.map((b, i) => {
    const r = maskNames(b, entities[i] ?? []);
    if (r.count > 0) {
      changed.push(i);
      names += r.count;
    }
    return r.text;
  });
  return { blocks: out, changed, names, modelRan: true };
}
