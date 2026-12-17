// Depth Anything V2 (small, ~25M params) running on the user's GPU through Transformers.js + WebGPU.
// Given the picture a shape was made from, it guesses how far away every pixel is,
// which we use as each drone's z so the shape becomes a 3D sculpture instead of a flat card.
import { pipeline, RawImage, type DepthEstimationPipeline } from '@huggingface/transformers';

const MODEL = 'onnx-community/depth-anything-v2-small';

let estimator: DepthEstimationPipeline | null = null;
let busy = false;

// Only load when there's a real GPU. On a software (fallback) adapter the model would run,
// but it would take seconds per shape and stall the particles.
export async function loadDepth(onStatus: (s: string) => void): Promise<boolean> {
    const adapter = await navigator.gpu?.requestAdapter();
    const info: any = (adapter as any)?.info;
    if (!adapter || info?.isFallbackAdapter) {
        onStatus('off (no GPU)');
        return false;
    }
    // half precision is ~2x smaller and faster, but not every GPU supports it in shaders
    const dtype = adapter.features.has('shader-f16') ? 'fp16' : 'fp32';
    onStatus('downloading…');
    estimator = await pipeline('depth-estimation', MODEL, {
        device: 'webgpu',
        dtype,
        progress_callback: (p: any) => {
            if (p.status === 'progress' && p.file?.endsWith('.onnx')) onStatus(`downloading… ${Math.round(p.progress)}%`);
        },
    }) as DepthEstimationPipeline;
    onStatus(`on (${dtype}, WebGPU)`);
    return true;
}

// Returns one byte per pixel, same size as the input: 255 = closest, 0 = farthest.
// Returns null if a previous estimate is still running (the caller just keeps the flat shape).
export async function estimateDepth(image: ImageData): Promise<Uint8Array | null> {
    if (!estimator || busy) return null;
    busy = true;
    try {
        // drop alpha: transparent pixels are black, which the model reads as "far background"
        const rgb = new Uint8ClampedArray(image.width * image.height * 3);
        for (let i = 0, j = 0; i < image.data.length; i += 4, j += 3) {
            const a = image.data[i + 3] / 255;
            rgb[j] = image.data[i] * a;
            rgb[j + 1] = image.data[i + 1] * a;
            rgb[j + 2] = image.data[i + 2] * a;
        }
        const out = await estimator(new RawImage(rgb, image.width, image.height, 3));
        return (Array.isArray(out) ? out[0] : out).depth.data as Uint8Array;
    } finally {
        busy = false;
    }
}
