// Live "meaning search": embeds what you type and finds the emoji whose name means the closest thing.
// The emoji names were embedded ahead of time by scripts/build-emoji-index.mjs.
import { pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';

export type Match = { emoji: string; name: string; score: number };

// How each shape dances. Picked by comparing the matched emoji with these descriptions,
// the same embedding trick used once more.
export const ANIM_IDLE = 0, ANIM_FLAP = 1, ANIM_SWIM = 2;
const ANIM_ANCHORS: [number, string][] = [
    [ANIM_FLAP, 'flying bird or insect with wings'],
    [ANIM_SWIM, 'fish or sea animal swimming in water'],
];

let embedder: FeatureExtractionPipeline;
let names: [string, string][] = [];
let vectors: Int8Array;
let dim = 384;
let anchors: { mode: number; vec: Float32Array }[] = [];

export async function loadSemantic(onStatus: (s: string) => void) {
    onStatus('loading emoji index…');
    const index = await (await fetch('/emoji/index.json')).json();
    vectors = new Int8Array(await (await fetch('/emoji/embeddings.bin')).arrayBuffer());
    names = index.emoji;
    dim = index.dim;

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

async function embed(text: string): Promise<Float32Array> {
    const t = await embedder(text, { pooling: 'mean', normalize: true });
    return t.data as Float32Array;
}

// Cosine similarity against every emoji. Vectors are unit length, so it's just a dot product.
// ~1,600 x 384 multiply-adds: well under a millisecond, no vector database needed.
export async function search(text: string, topK = 3): Promise<{ query: Float32Array; top: Match[] }> {
    const q = await embed(text);
    const scores = new Float32Array(names.length);
    for (let i = 0; i < names.length; i++) {
        let d = 0;
        const o = i * dim;
        for (let k = 0; k < dim; k++) d += q[k] * vectors[o + k];
        scores[i] = d / 127;
    }
    const order = Array.from(scores.keys()).sort((a, b) => scores[b] - scores[a]).slice(0, topK);
    return { query: q, top: order.map(i => ({ emoji: names[i][0], name: names[i][1], score: scores[i] })) };
}

export function animFor(emoji: string): number {
    const i = names.findIndex(n => n[0] === emoji);
    if (i < 0) return ANIM_IDLE;
    let best = ANIM_IDLE, bestScore = 0.32; // below this, the shape just hovers
    for (const a of anchors) {
        let d = 0;
        for (let k = 0; k < dim; k++) d += a.vec[k] * vectors[i * dim + k];
        d /= 127;
        if (d > bestScore) { best = a.mode; bestScore = d; }
    }
    return best;
}
