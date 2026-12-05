import { SensitiveElementType, type DomScanResult, type ScannedElement, type UnifiedSanitizedContext } from '@veilbrowse/shared-types';
import { runPrivacyFirewall } from '../content/firewall';
import { lexicalScore, rankByRelevance, cosine } from '../content/relevance';
import { runAgentLoop, type StepProvider } from '../content/agent-loop';
import { OllamaReasoningProvider } from '../content/ollama-provider';

function link(id: string, label: string): ScannedElement {
  return {
    elementId: id,
    tagName: 'a',
    role: 'link',
    bounds: { x: 0, y: 0, width: 50, height: 20 },
    sensitivity: { isSensitive: false, type: SensitiveElementType.NONE, confidence: 0, sources: [], reasons: [] },
    interactable: true,
    accessibleLabel: label,
  } as ScannedElement;
}

/** A Flipkart-like page: 70 category links before the Cart link. */
function bigPage(): UnifiedSanitizedContext {
  const els = Array.from({ length: 70 }, (_, i) => link(`c${i}`, `Category ${i} deals`));
  els.push(link('cart', 'Cart'), link('orders', 'My Orders'), link('help', 'Help Centre'));
  const scan: DomScanResult = { pageUrl: 'https://shop.example/', pageTitle: 'Shop', timestamp: 0, summary: { total: els.length, sensitive: 0, byType: {} as DomScanResult['summary']['byType'] }, elements: els };
  return runPrivacyFirewall(scan, null);
}

describe('keyword + synonym relevance (fallback)', () => {
  it('matches by meaning-equivalent words', () => {
    expect(lexicalScore('open my basket', 'Cart')).toBeGreaterThan(0);
    expect(lexicalScore('show my orders', 'My Orders')).toBeGreaterThan(lexicalScore('show my orders', 'Category 3 deals'));
    expect(lexicalScore('go to my cart', 'Cart')).toBeGreaterThan(lexicalScore('go to my cart', 'Help Centre'));
  });
});

describe('ranking controls for the prompt (the Flipkart "Cart" bug)', () => {
  const provider = new OllamaReasoningProvider({ transport: async () => '' });

  it('without ranking, the Cart link never reaches the model', () => {
    expect(provider.formatElements(bigPage())).not.toContain('"Cart"');
  });

  it('keyword ranking brings Cart into the prompt', async () => {
    const r = await rankByRelevance('go to my cart', bigPage());
    expect(r.method).toBe('keyword');
    expect(r.context.elements[0].elementId).toBe('cart');
    expect(provider.formatElements(r.context)).toContain('cart | link | "Cart"');
  });

  it('embedding ranking uses meaning (basket -> Cart) and keeps the page header', async () => {
    // Toy embedder: the "basket/cart" concept and the "order" concept are separate directions.
    const vec = (t: string) => [/(cart|basket)/i.test(t) ? 1 : 0, /order/i.test(t) ? 1 : 0, 0.1];
    const r = await rankByRelevance('put me on my basket page', bigPage(), async (texts) => texts.map(vec));
    expect(r.method).toBe('embedding');
    expect(r.context.elements[0].elementId).toBe('cart');
    expect(r.context.elements.slice(0, 40).some((e) => e.elementId === 'c0')).toBe(true); // header kept
    expect(r.context.elements).toHaveLength(bigPage().elements.length); // nothing dropped, only reordered
  });

  it('falls back to keywords when the embedding model is unavailable', async () => {
    const r = await rankByRelevance('open my cart', bigPage(), async () => null);
    expect(r.method).toBe('keyword');
    expect(r.context.elements[0].elementId).toBe('cart');
  });

  it('cosine is correct', () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
  });
});

describe('verifier stops the loop once the task is complete', () => {
  const page = bigPage();
  const deps = (provider: StepProvider, clicks: string[]) => ({
    task: 'search for laptops under 50000',
    provider,
    getContext: () => page,
    lookup: (id: string) => ({ click: () => clicks.push(id) } as unknown as HTMLElement),
    emit: () => undefined,
    confirm: async () => false,
    settleMs: 0,
  });

  it('stops right after the action that completed the task', async () => {
    const clicks: string[] = [];
    let decisions = 0;
    const provider: StepProvider = {
      providerId: 'verifies',
      nextStep: async () => {
        decisions++;
        return { done: false, action: { action: 'CLICK', targetId: `c${decisions}` } }; // would keep clicking forever
      },
      checkDone: async (_t, _c, history) => ({ done: history.length >= 1, summary: 'Results for laptops under 50000 are shown.' }),
    };
    const r = await runAgentLoop(deps(provider, clicks));
    expect(clicks).toEqual(['c1']);
    expect(decisions).toBe(1);
    expect(r.status).toBe('COMPLETED');
    expect(r.summary).toBe('Results for laptops under 50000 are shown.');
  });

  it('keeps going when the verifier says not done, and survives verifier errors', async () => {
    const clicks: string[] = [];
    let checks = 0;
    const provider: StepProvider = {
      providerId: 'flaky-verifier',
      nextStep: async (_t, _c, history) => (history.length < 2 ? { done: false, action: { action: 'CLICK', targetId: `c${history.length + 1}` } } : { done: true, summary: 'ok' }),
      checkDone: async () => {
        checks++;
        if (checks === 1) throw new Error('model hiccup');
        return { done: false, summary: '' };
      },
    };
    const r = await runAgentLoop(deps(provider, clicks));
    expect(clicks).toEqual(['c1', 'c2']);
    expect(r.status).toBe('COMPLETED');
  });
});
