// Builds the extra pictures the swarm can turn into, beyond the emojis the system font already has.
// Names are embedded here, once, so the browser only ever embeds what you type.
//
// Output (public/pictures/):
//   index.json       art sets (with credits) and [name, set] per picture
//   embeddings.bin   one int8 vector per picture
//   art/N.json       the SVG drawings, CHUNK per file, fetched only when one of them is matched
// Run with: npm run picture-pack   (after npm run emoji-index)
import { pipeline } from '@huggingface/transformers';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = JSON.parse(readFileSync('public/emoji/index.json', 'utf8'));
const DIM = core.dim;
const CHUNK = 24;
const OUT = 'public/pictures';

// First set wins when two sets draw the same thing, so the richest art goes first.
const SETS = [
    { id: 'noto' },
    { id: 'twemoji', keep: k => k.startsWith('flag-') },
    // all-black interface symbols: nearly invisible as glowing particles
    { id: 'openmoji', keep: k => !/^(close|download|ecg-waves|forward|hamburger-menu|heavy-circle|power-on-symbol|return|scale|share|stick-figure.*|triangle-with-rounded-corners|upload)$/.test(k) },
    // every picture sits on a coloured disc: drop the variants, and the disc, or the swarm is just a circle
    { id: 'streamline-kameleon-color', keep: k => !/-(duo|pop)$/.test(k), body: b => b.replace(/^(<g[^>]*>)<path[^>]*\/>/, '$1') },
    { id: 'game-icons', mono: true },
];
// letters, buttons and other symbols that aren't a picture of anything
const SKIP = /skin-tone|regional-indicator|^letter-|keycap|^circled-|^abstract-|-flag$|logo|o-?clock|-thirty$|^(up|down|left|right)wards?-/;

const clean = s => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const seen = new Set(core.emoji.map(e => clean(e[1])));
const names = [], setOf = [], art = [], sets = [];
for (const [s, set] of SETS.entries()) {
    const data = require(`@iconify-json/${set.id}/icons.json`);
    const info = require(`@iconify-json/${set.id}/info.json`);
    sets.push({ name: info.name, author: info.author.name, url: info.author.url, license: info.license.title, mono: !!set.mono });
    let added = 0;
    for (const [key, icon] of Object.entries(data.icons)) {
        if (icon.hidden || SKIP.test(key) || (set.keep && !set.keep(key))) continue;
        const name = clean(key.replace(/-\d+$/, ''));   // "ladybug-2" is a second drawing of a ladybug
        if (name.length < 3 || seen.has(name)) continue;
        seen.add(name);
        const body = set.body ? set.body(icon.body) : icon.body;
        names.push(name);
        setOf.push(s);
        art.push([body, icon.left ?? 0, icon.top ?? 0, icon.width ?? data.width ?? 16, icon.height ?? data.height ?? 16]);
        added++;
    }
    console.log(set.id.padEnd(28), added);
}

const embed = await pipeline('feature-extraction', core.model, { dtype: 'q8' });
const vectors = new Int8Array(names.length * DIM);
const BATCH = 64;
for (let s = 0; s < names.length; s += BATCH) {
    const t = await embed(names.slice(s, s + BATCH), { pooling: 'mean', normalize: true });
    for (let k = 0; k < t.data.length; k++) vectors[s * DIM + k] = Math.round(t.data[k] * 127);
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(`${OUT}/art`, { recursive: true });
writeFileSync(`${OUT}/embeddings.bin`, vectors);
writeFileSync(`${OUT}/index.json`, JSON.stringify({ dim: DIM, chunk: CHUNK, sets, names, setOf }));
for (let c = 0; c * CHUNK < art.length; c++) {
    writeFileSync(`${OUT}/art/${c}.json`, JSON.stringify(art.slice(c * CHUNK, (c + 1) * CHUNK)));
}
console.log(`${names.length} extra pictures + ${core.emoji.length} emojis`);
