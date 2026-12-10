/**
 * @jest-environment jsdom
 */
import { maskNames, scrubNames, type NerEntity, type NameDetector } from '../content/name-ner';
import { collectPageTextWithNames } from '../content/page-text';

const per = (word: string, score = 0.99, start?: number, end?: number): NerEntity => ({ entity_group: 'PER', word, score, start, end });

describe('maskNames', () => {
  it('masks names by character offsets', () => {
    const t = 'Order placed by Ravi Kumar on 3 Dec';
    expect(maskNames(t, [per('Ravi Kumar', 0.99, 16, 26)])).toEqual({ text: 'Order placed by [NAME] on 3 Dec', count: 1 });
  });

  it('masks names by word when the pipeline gives no offsets, every occurrence', () => {
    const r = maskNames('Priya replied. Thanks Priya!', [per('Priya')]);
    expect(r.text).toBe('[NAME] replied. Thanks [NAME]!');
    expect(r.count).toBe(2);
  });

  it('joins first and last names found separately into one token', () => {
    expect(maskNames('Shipped to Ravi Sharma today', [per('Ravi'), per('Sharma')]).text).toBe('Shipped to [NAME] today');
  });

  it('merges word pieces and ignores other entity types and low scores', () => {
    const r = maskNames('Ananya works at Infosys in Pune', [
      { entity_group: 'PER', word: 'Ana ##nya', score: 0.95 },
      { entity_group: 'ORG', word: 'Infosys', score: 0.99 },
      { entity_group: 'LOC', word: 'Pune', score: 0.99 },
      per('works', 0.2),
    ]);
    expect(r.text).toBe('[NAME] works at Infosys in Pune');
  });

  it('does not match inside other words or touch existing masks', () => {
    expect(maskNames('Ravindra and Ravi; Name: [REDACTED]', [per('Ravi'), per('[REDACTED]')]).text).toBe('Ravindra and [NAME]; Name: [REDACTED]');
  });

  it('handles raw (non-aggregated) B-PER / I-PER labels', () => {
    expect(maskNames('Hello from Meera', [{ entity: 'B-PER', word: 'Meera', score: 0.9, index: 3 } as NerEntity]).text).toBe('Hello from [NAME]');
  });
});

describe('scrubNames', () => {
  it('reports which blocks changed', async () => {
    const detect: NameDetector = async (texts) => texts.map((t) => (t.includes('Ravi') ? [per('Ravi')] : []));
    const r = await scrubNames(['Laptop ₹41,990', 'Review by Ravi: great'], detect);
    expect(r).toEqual({ blocks: ['Laptop ₹41,990', 'Review by [NAME]: great'], changed: [1], names: 1, modelRan: true });
  });

  it('returns the text unchanged with modelRan=false when the model fails', async () => {
    const r = await scrubNames(['Review by Ravi'], async () => {
      throw new Error('no model');
    });
    expect(r.modelRan).toBe(false);
    expect(r.blocks).toEqual(['Review by Ravi']);
  });

  it('times out instead of hanging the agent', async () => {
    const r = await scrubNames(['x'], () => new Promise(() => undefined), 20);
    expect(r.modelRan).toBe(false);
  });
});

describe('page text with the name finder', () => {
  it('removes names inside sentences and marks their elements for the screenshot mask', async () => {
    document.body.innerHTML =
      '<h2>Orders</h2>' +
      '<p id="a">Order #4417 placed by Ravi Kumar was delivered.</p>' +
      '<div class="chat"><span id="b">Meera: can you share the invoice?</span></div>' +
      '<p>Name: Ajay Kumar</p>';
    const detect: NameDetector = async (texts) =>
      texts.map((t) => [
        ...(t.includes('Ravi Kumar') ? [per('Ravi Kumar')] : []),
        ...(t.includes('Meera') ? [per('Meera')] : []),
      ]);
    const r = await collectPageTextWithNames(document, detect);
    expect(r.blocks).toContain('Order #4417 placed by [NAME] was delivered.');
    expect(r.blocks.join('\n')).not.toMatch(/Ravi|Meera|Ajay/);
    expect(r.blocks).toContain('Name: [REDACTED]'); // rule-based redaction still applies
    expect(r.nameModelRan).toBe(true);
    expect(r.namesMasked).toBe(2);
    const ids = r.redactedElements.map((e) => e.id);
    expect(ids).toEqual(expect.arrayContaining(['a', 'b']));
  });
});
