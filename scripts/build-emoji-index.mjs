// Embeds every emoji name once, so the browser only has to embed what you type.
// Output: public/emoji/index.json (emoji + names) and public/emoji/embeddings.bin (int8 vectors).
// Run with: npm run emoji-index
import { pipeline } from '@huggingface/transformers';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const data = require('unicode-emoji-json/data-by-emoji.json');

const MODEL = 'Xenova/all-MiniLM-L6-v2';
const entries = Object.entries(data).filter(([, e]) =>
    e.group !== 'Flags' &&            // Windows draws flags as letters
    Number(e.emoji_version) <= 14.0   // newer ones can render as empty boxes
);

const embed = await pipeline('feature-extraction', MODEL, { dtype: 'q8' });
const DIM = 384;
const out = new Int8Array(entries.length * DIM);
const BATCH = 64;
for (let s = 0; s < entries.length; s += BATCH) {
    const names = entries.slice(s, s + BATCH).map(([, e]) => e.name);
    const t = await embed(names, { pooling: 'mean', normalize: true });
    for (let k = 0; k < t.data.length; k++) out[s * DIM + k] = Math.round(t.data[k] * 127);
    process.stdout.write(`\r${Math.min(s + BATCH, entries.length)}/${entries.length}`);
}
mkdirSync('public/emoji', { recursive: true });
writeFileSync('public/emoji/embeddings.bin', out);
writeFileSync('public/emoji/index.json', JSON.stringify({
    model: MODEL, dim: DIM,
    emoji: entries.map(([ch, e]) => [ch, e.name]),
}));
console.log(`\nwrote ${entries.length} emoji`);
