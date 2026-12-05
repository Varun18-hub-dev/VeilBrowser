import type { SanitizedElement, UnifiedSanitizedContext } from '@veilbrowse/shared-types';

/**
 * Relevance ranking of page controls for the current task.
 *
 * Big sites have hundreds of links; the prompt can only show a few dozen. Taking them in
 * page order hides the one the task needs (e.g. "Cart" on Flipkart). Here every allowed
 * control is scored against the task by MEANING, using a small local embedding model
 * (Ollama, e.g. all-minilm), and the most relevant ones are shown first. If no embedding
 * model is available, a keyword + synonym score is used instead.
 *
 * Only sanitized labels (personal data already masked) and the task text are embedded,
 * and the embedding model runs locally.
 */

export type Embedder = (texts: string[]) => Promise<number[][] | null>;

/** Words that mean the same thing on shopping/account sites. Used only by the keyword fallback. */
const SYNONYMS: string[][] = [
  ['cart', 'basket', 'bag', 'trolley'],
  ['order', 'orders', 'purchases', 'purchase history'],
  ['login', 'log in', 'sign in', 'signin', 'account'],
  ['logout', 'log out', 'sign out'],
  ['search', 'find', 'look up', 'query'],
  ['settings', 'preferences', 'options'],
  ['notifications', 'alerts'],
  ['profile', 'account', 'my account'],
  ['wishlist', 'saved', 'favourites', 'favorites'],
  ['checkout', 'buy', 'place order', 'proceed to pay'],
  ['help', 'support', 'contact us'],
];

const STOP = new Set(['the', 'a', 'an', 'my', 'to', 'for', 'of', 'and', 'or', 'on', 'in', 'open', 'go', 'show', 'me', 'please', 'page', 'with', 'is', 'it', 'what', 'i', 'can', 'under']);

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ies|es|s)$/, (m) => (m === 'ies' ? 'y' : '')) : w));
}

function expand(words: string[]): Set<string> {
  const out = new Set(words);
  const joined = ' ' + words.join(' ') + ' ';
  for (const group of SYNONYMS) {
    if (group.some((g) => joined.includes(' ' + tokens(g).join(' ') + ' '))) group.forEach((g) => tokens(g).forEach((t) => out.add(t)));
  }
  return out;
}

/** Keyword + synonym overlap between the task and a label, in [0, 1]. */
export function lexicalScore(task: string, label: string): number {
  const t = expand(tokens(task));
  const l = tokens(label);
  if (!l.length || !t.size) return 0;
  const hits = l.filter((w) => t.has(w)).length;
  return hits / Math.sqrt(l.length * t.size);
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function describe(e: SanitizedElement): string {
  return `${e.role ?? e.tagName}: ${(e.accessibleLabel ?? '').replace(/\s+/g, ' ').slice(0, 80)}`;
}

export interface RankResult {
  context: UnifiedSanitizedContext;
  method: 'embedding' | 'keyword';
}

/**
 * Reorder context.elements so the most task-relevant allowed controls come first.
 * The first `keepPageOrder` controls in page order (site header: search box, cart, account)
 * are always kept near the top as well, because tasks often start from them.
 */
export async function rankByRelevance(
  task: string,
  context: UnifiedSanitizedContext,
  embed?: Embedder,
  opts: { top?: number; keepPageOrder?: number } = {}
): Promise<RankResult> {
  const top = opts.top ?? 25;
  const keepPageOrder = opts.keepPageOrder ?? 10;
  const candidates = context.elements.filter((e) => e.decision === 'ALLOWED' && e.interactable && (e.accessibleLabel ?? '').trim());
  const rest = context.elements.filter((e) => !candidates.includes(e));
  if (candidates.length <= top + keepPageOrder) return { context, method: 'keyword' };

  let scores: number[] | null = null;
  let method: RankResult['method'] = 'keyword';
  if (embed) {
    try {
      const vecs = await embed([task, ...candidates.map(describe)]);
      if (vecs && vecs.length === candidates.length + 1) {
        scores = candidates.map((_, i) => cosine(vecs[0], vecs[i + 1]));
        method = 'embedding';
      }
    } catch {
      scores = null;
    }
  }
  if (!scores) scores = candidates.map((e) => lexicalScore(task, e.accessibleLabel ?? ''));

  const byScore = candidates.map((e, i) => ({ e, s: scores![i], i })).sort((a, b) => b.s - a.s || a.i - b.i);
  const chosen = new Set<SanitizedElement>(byScore.slice(0, top).map((x) => x.e));
  const head = candidates.slice(0, keepPageOrder);
  const ordered = [...byScore.slice(0, top).map((x) => x.e), ...head.filter((e) => !chosen.has(e))];
  const remaining = candidates.filter((e) => !ordered.includes(e));
  return { context: { ...context, elements: [...ordered, ...remaining, ...rest] }, method };
}
