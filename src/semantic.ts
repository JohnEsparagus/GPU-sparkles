// Live "meaning search": embeds what you type and finds the picture whose name means the closest thing.
// Two libraries, both embedded ahead of time:
//   emojis    drawn by the system font, loaded at startup (scripts/build-emoji-index.mjs)
//   pictures  thousands of extra SVG drawings, loaded quietly afterwards (scripts/build-picture-pack.mjs)
import { pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';

export type ArtSet = { name: string; author: string; url: string; license: string; mono: boolean };
type Picture = { index: number; set: ArtSet };
export type Match = { name: string; score: number; anim: number; emoji?: string; picture?: Picture };

// How each shape dances. Picked by comparing the matched name with these descriptions,
// the same embedding trick used once more.
export const ANIM_IDLE = 0, ANIM_FLAP = 1, ANIM_SWIM = 2;
const ANIM_ANCHORS: [number, string][] = [
    [ANIM_FLAP, 'flying bird or insect with wings'],
    [ANIM_SWIM, 'fish or sea animal swimming in water'],
];

// Single-colour drawings have to beat a full-colour emoji by this much, so "dog" stays a colourful dog
// and the drawings only step in for things no emoji shows.
const MONO_PENALTY = 0.12;

const DIM = 384;
let embedder: FeatureExtractionPipeline;
let emojis: [string, string][] = [];
let emojiVectors = new Int8Array(0);
let pack: { chunk: number; sets: ArtSet[]; names: string[]; setOf: number[] } | null = null;
let packVectors = new Int8Array(0);
let anchors: { mode: number; vec: Float32Array }[] = [];

async function get(path: string): Promise<Response> {
    const response = await fetch(import.meta.env.BASE_URL + path);
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return response;
}
const getVectors = async (path: string) => new Int8Array(await (await get(path)).arrayBuffer());

export async function loadSemantic(onStatus: (s: string) => void) {
    onStatus('loading emoji index…');
    const [index, vectors] = await Promise.all([get('emoji/index.json').then(r => r.json()), getVectors('emoji/embeddings.bin')]);
    emojis = index.emoji;
    emojiVectors = vectors;

    onStatus('downloading AI model (~23 MB, once)…');
    embedder = await pipeline('feature-extraction', index.model, {
        dtype: 'q8',
        progress_callback: (p: any) => {
            if (p.status === 'progress' && p.file?.endsWith('.onnx')) {
                onStatus(`downloading AI model… ${Math.round(p.progress)}%`);
            }
        },
    });
    for (const [mode, text] of ANIM_ANCHORS) anchors.push({ mode, vec: await embed(text) });
    onStatus('');
}

// Call once the app is usable: this only makes the library bigger, nothing waits for it.
export async function loadPictures(): Promise<number> {
    const [index, vectors] = await Promise.all([get('pictures/index.json').then(r => r.json()), getVectors('pictures/embeddings.bin')]);
    packVectors = vectors;
    pack = index;
    return emojis.length + index.names.length;
}

async function embed(text: string): Promise<Float32Array> {
    const t = await embedder(text, { pooling: 'mean', normalize: true });
    return t.data as Float32Array;
}

// Cosine similarity: the vectors are unit length, so it's just a dot product.
function similarity(q: Float32Array, vectors: Int8Array, i: number): number {
    let d = 0;
    const o = i * DIM;
    for (let k = 0; k < DIM; k++) d += q[k] * vectors[o + k];
    return d / 127;
}

// Compares against every picture: a few million multiply-adds, so no vector database needed.
export async function search(text: string, topK = 3): Promise<Match[]> {
    const q = await embed(text);
    const best: { rank: number; score: number; i: number; extra: boolean }[] = [];
    const consider = (rank: number, score: number, i: number, extra: boolean) => {
        if (best.length === topK && rank <= best[topK - 1].rank) return;
        best.push({ rank, score, i, extra });
        best.sort((a, b) => b.rank - a.rank);
        if (best.length > topK) best.pop();
    };
    for (let i = 0; i < emojis.length; i++) {
        const score = similarity(q, emojiVectors, i);
        consider(score, score, i, false);
    }
    for (let i = 0; pack && i < pack.names.length; i++) {
        const score = similarity(q, packVectors, i);
        consider(score - (pack.sets[pack.setOf[i]].mono ? MONO_PENALTY : 0), score, i, true);
    }
    return best.map(({ score, i, extra }) => extra
        ? { name: pack!.names[i], score, anim: animFor(packVectors, i), picture: { index: i, set: pack!.sets[pack!.setOf[i]] } }
        : { name: emojis[i][1], score, anim: animFor(emojiVectors, i), emoji: emojis[i][0] });
}

function animFor(vectors: Int8Array, i: number): number {
    let best = ANIM_IDLE, bestScore = 0.32; // below this, the shape just hovers
    for (const a of anchors) {
        const d = similarity(a.vec, vectors, i);
        if (d > bestScore) { best = a.mode; bestScore = d; }
    }
    return best;
}

type Art = [body: string, left: number, top: number, width: number, height: number];
const artChunks = new Map<number, Promise<Art[]>>();

// The drawing itself, as a standalone SVG. Drawings come in small files of `chunk` each, kept once fetched.
export async function pictureSvg(index: number): Promise<string> {
    const c = Math.floor(index / pack!.chunk);
    let chunk = artChunks.get(c);
    if (!chunk) {
        chunk = get(`pictures/art/${c}.json`).then(r => r.json());
        chunk.catch(() => artChunks.delete(c)); // let the next match try again
        artChunks.set(c, chunk);
    }
    const [body, x, y, w, h] = (await chunk)[index % pack!.chunk];
    const scale = 256 / Math.max(w, h);
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
        `viewBox="${x} ${y} ${w} ${h}" width="${w * scale}" height="${h * scale}" color="#fff">${body}</svg>`;
}
