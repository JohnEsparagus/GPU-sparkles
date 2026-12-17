import { Tokenizer } from '@huggingface/tokenizers';
import * as ort from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { openWeights } from './turbo-cache';

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };

type Prompt = { id: number; text: string };
let pending: Prompt | undefined;
let latest = 0;
let busy = false;
let pipeline: Awaited<ReturnType<typeof prepare>> | undefined;

function status(message: string) {
    self.postMessage({ id: latest, message });
}

async function prepare() {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || adapter.info?.isFallbackAdapter) throw new Error('Hardware WebGPU unavailable');
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    if ((memory && memory < 4) || adapter.limits.maxBufferSize < 256 * 1024 ** 2 ||
        adapter.limits.maxStorageBufferBindingSize < 200 * 1024 ** 2) {
        throw new Error('Device memory or GPU buffer limits too low');
    }
    ort.env.webgpu.adapter = adapter;
    const cache = await openWeights(status);
    async function session(name: string) {
        const path = 'nof16q8/' + name + '/model.onnx';
        const graph = await cache.read(path);
        const data = await cache.read(path + '.data');
        status('Preparing ' + name.replace(/_/g, ' ') + '…');
        return ort.InferenceSession.create(graph, {
            executionProviders: ['webgpu'],
            externalData: [{ path: 'model.onnx.data', data }],
        });
    }
    try {
        const json = await cache.read('tokenizer/tokenizer.json');
        const tokenizer = new Tokenizer(JSON.parse(new TextDecoder().decode(json)), {});
        const encoder = await session('text_encoder');
        const unet = await session('unet');
        const decoder = await session('vae_decoder');
        return { tokenizer, encoder, unet, decoder };
    } finally {
        cache.close();
    }
}

// EulerDiscrete, trailing timestep 999, scaled-linear beta schedule.
function initialSigma() {
    let alpha = 1;
    for (let i = 0; i < 1000; i++) {
        const betaRoot = Math.sqrt(0.00085) + i / 999 * (Math.sqrt(0.012) - Math.sqrt(0.00085));
        alpha *= 1 - betaRoot ** 2;
    }
    return Math.sqrt(1 / alpha - 1);
}

async function generate(model: NonNullable<typeof pipeline>, query: Prompt) {
    status('Generating image…');
    const text = 'Studio photo of ' + query.text + ', isolated on a pure white background, entire subject in frame, centered, vivid colors';
    const tokens = model.tokenizer.encode(text).ids;
    const ids = new Int32Array(77);
    ids.set(tokens.slice(0, 77));
    if (tokens.length > 77) ids[76] = 49407;
    const encoded = await model.encoder.run({ input_ids: new ort.Tensor('int32', ids, [1, 77]) });
    if (query.id !== latest) return;

    const sigma = initialSigma();
    const scale = Math.sqrt(sigma ** 2 + 1);
    const noise = new Float32Array(4 * 64 * 64);
    for (let i = 0; i < noise.length; i += 2) {
        const radius = Math.sqrt(-2 * Math.log(1 - Math.random()));
        const angle = Math.random() * 2 * Math.PI;
        noise[i] = radius * Math.cos(angle);
        noise[i + 1] = radius * Math.sin(angle);
    }
    const dims = [1, 4, 64, 64];
    const result = await model.unet.run({
        sample: new ort.Tensor('float32', noise, dims),
        timestep: new ort.Tensor('int64', BigInt64Array.of(999n), [1]),
        encoder_hidden_states: encoded.last_hidden_state,
    });
    if (query.id !== latest) return;
    const epsilon = result.out_sample.data as Float32Array;
    const latent = noise.map((value, i) => (value * scale - sigma * epsilon[i]) / 0.18215);
    const decoded = await model.decoder.run({ latent_sample: new ort.Tensor('float32', latent, dims) });
    if (query.id !== latest) return;
    const pixels = decoded.sample.data as Float32Array;
    const area = 512 * 512;
    if (pixels.length !== area * 3 || !pixels.every(Number.isFinite)) throw new Error('Invalid image output');
    const rgba = new Uint8ClampedArray(area * 4);
    for (let i = 0; i < area; i++) {
        rgba[i * 4] = (pixels[i] + 1) * 127.5;
        rgba[i * 4 + 1] = (pixels[i + area] + 1) * 127.5;
        rgba[i * 4 + 2] = (pixels[i + area * 2] + 1) * 127.5;
        rgba[i * 4 + 3] = 255;
    }
    self.postMessage({ id: query.id, rgba }, { transfer: [rgba.buffer] });
}

async function run() {
    busy = true;
    try {
        pipeline ??= await prepare();
        while (pending) {
            const query = pending;
            pending = undefined;
            await generate(pipeline, query);
        }
    } catch (error) {
        console.error(error);
        self.postMessage({ failed: true, message: error instanceof Error ? error.message.slice(0, 100) : 'Generation failed' });
    } finally {
        busy = false;
    }
}

self.onmessage = ({ data }: MessageEvent<Prompt>) => {
    latest = data.id;
    pending = data.text ? data : undefined;
    if (!busy && pending) void run();
};
