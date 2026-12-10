// Download the name-finder model into apps/extension/models/bert-base-NER/ (run once, ~110 MB).
// The build copies it into dist/, so the extension never downloads anything at run time.
// Source: https://huggingface.co/Xenova/bert-base-NER (ONNX export of dslim/bert-base-NER, MIT licence).
const fs = require('fs');
const path = require('path');

const REPO = 'Xenova/bert-base-NER';
const FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json', 'vocab.txt', 'onnx/model_quantized.onnx'];
const OUT = path.resolve(__dirname, '..', 'models', 'bert-base-NER');

async function download(file) {
  const dest = path.join(OUT, file);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    console.log(`have      ${file}`);
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const url = `https://huggingface.co/${REPO}/resolve/main/${file}`;
  const res = await fetch(url);
  if (!res.ok) {
    if (file === 'special_tokens_map.json' || file === 'vocab.txt') {
      console.log(`skip      ${file} (${res.status}, optional)`);
      return;
    }
    throw new Error(`${file}: HTTP ${res.status}`);
  }
  const total = Number(res.headers.get('content-length')) || 0;
  const chunks = [];
  let got = 0;
  let lastPct = -10;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    got += chunk.length;
    const pct = total ? Math.floor((got / total) * 100) : 0;
    if (total && pct >= lastPct + 10) {
      process.stdout.write(`  ${file}: ${pct}% (${(got / 1e6).toFixed(1)} MB)\n`);
      lastPct = pct;
    }
  }
  fs.writeFileSync(dest, Buffer.concat(chunks));
  console.log(`saved     ${file} (${(got / 1e6).toFixed(1)} MB)`);
}

(async () => {
  console.log(`Fetching ${REPO} into ${OUT}`);
  for (const f of FILES) await download(f);
  console.log('Done. Run `npm run build` to package it with the extension.');
})().catch((err) => {
  console.error(`Failed: ${err.message}`);
  process.exit(1);
});
