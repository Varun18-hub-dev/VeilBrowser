import { env, pipeline, type TokenClassificationPipeline } from '@huggingface/transformers';

/**
 * Offscreen document: runs the person-name NER model (BERT NER, quantized ONNX) with
 * transformers.js on WebAssembly. A service worker cannot host the WASM runtime reliably, so the
 * background worker creates this hidden page on first use and forwards NER_RUN messages to it.
 *
 * PRIVACY: the model files and the ONNX runtime are packaged inside the extension
 * (models/ and ort/). Remote model loading is switched off, so this page makes no network
 * requests. Text is processed in memory and never logged or stored.
 */

const MODEL_ID = 'bert-base-NER';
const MAX_CHARS = 1000; // ~250 tokens; blocks are capped at 240 chars upstream anyway

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = chrome.runtime.getURL('models/');
env.useBrowserCache = false;
env.useWasmCache = false; // load the runtime straight from the extension, no blob: URLs (blocked by the CSP)
const wasm = env.backends?.onnx?.wasm;
if (wasm) {
  // Replaces the library's default (a CDN URL) with the copy packaged in the extension.
  wasm.wasmPaths = {
    mjs: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.asyncify.mjs'),
    wasm: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.asyncify.wasm'),
  };
  wasm.numThreads = 1; // extension pages are not cross-origin isolated, so no shared-memory threads
  wasm.proxy = false;
}

let ner: Promise<TokenClassificationPipeline> | null = null;
function loadNer(): Promise<TokenClassificationPipeline> {
  if (!ner) {
    ner = pipeline('token-classification', MODEL_ID, { dtype: 'q8', device: 'wasm' }) as Promise<TokenClassificationPipeline>;
    ner.catch(() => {
      ner = null; // allow a retry on the next request
    });
  }
  return ner;
}

async function runNer(texts: string[]): Promise<unknown[][]> {
  const model = await loadNer();
  const out: unknown[][] = [];
  for (const t of texts) {
    // Only person entities are needed; keep the rest out of the reply.
    const r = (await model(t.slice(0, MAX_CHARS), { aggregation_strategy: 'simple' })) as Array<Record<string, unknown>>;
    out.push(
      r
        .filter((e) => String(e.entity_group ?? e.entity ?? '').toUpperCase().endsWith('PER'))
        .map((e) => ({ entity_group: 'PER', word: e.word, score: e.score, start: e.start, end: e.end }))
    );
  }
  return out;
}

chrome.runtime.onMessage.addListener((message: { target?: string; type?: string; texts?: unknown }, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.target !== 'offscreen' || message.type !== 'NER_RUN') return undefined;
  const texts = Array.isArray(message.texts) ? message.texts.filter((t): t is string => typeof t === 'string').slice(0, 200) : [];
  runNer(texts).then(
    (entities) => sendResponse({ ok: true, entities }),
    (err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
  );
  return true;
});
