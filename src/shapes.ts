// Turns an emoji, some text or an image into "drone slots": N_SAMPLES points with a colour each.
// Layout per slot: [x, y, z, 0,  r, g, b, 1]  -> matches `struct Slot` in compute.wgsl

export const N_SAMPLES = 65536;
export const SLOT_FLOATS = 8;
const RES = 256;           // hidden canvas size; more = finer detail, slower to sample
const WORLD_SIZE = 2.4;    // the shape's longest side in world units (black hole disk is ~2.8 wide)

const canvas = new OffscreenCanvas(RES, RES);
const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

type Pixel = { x: number; y: number; r: number; g: number; b: number };

export function shapeFromEmoji(emoji: string): Float32Array {
    ctx.clearRect(0, 0, RES, RES);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `${RES * 0.8}px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif`;
    ctx.fillText(emoji, RES / 2, RES / 2 + RES * 0.04);
    return slotsFrom(litPixels(px => px[3] > 128));
}

export function shapeFromText(text: string): Float32Array {
    ctx.clearRect(0, 0, RES, RES);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // shrink the font until the word fits the canvas
    let size = RES * 0.6;
    do {
        ctx.font = `900 ${size}px system-ui, sans-serif`;
        size *= 0.9;
    } while (ctx.measureText(text).width > RES * 0.95 && size > 8);
    ctx.fillStyle = '#9fd8ff';
    ctx.fillText(text, RES / 2, RES / 2);
    return slotsFrom(litPixels(px => px[3] > 128));
}

export async function shapeFromImage(file: Blob): Promise<Float32Array> {
    const img = await createImageBitmap(file);
    const s = Math.min(RES / img.width, RES / img.height);
    const w = img.width * s, h = img.height * s;
    ctx.clearRect(0, 0, RES, RES);
    ctx.drawImage(img, (RES - w) / 2, (RES - h) / 2, w, h);
    const data = ctx.getImageData(0, 0, RES, RES).data;

    // transparent PNG: use alpha. Photo: keep pixels that differ from the corner (background) colour.
    let transparent = 0;
    for (let i = 3; i < data.length; i += 4) 
        if (data[i] < 128) transparent++;
    if (transparent > data.length / 4 * 0.05 + (RES * RES - w * h)) {
        return slotsFrom(litPixels(px => px[3] > 128));
    }
    const corner = (x: number, y: number) => {
        const i = (Math.floor(y) * RES + Math.floor(x)) * 4;
        return [data[i], data[i + 1], data[i + 2]];
    };
    const x0 = (RES - w) / 2 + 2, y0 = (RES - h) / 2 + 2, x1 = x0 + w - 5, y1 = y0 + h - 5;
    const cs = [corner(x0, y0), corner(x1, y0), corner(x0, y1), corner(x1, y1)];
    const bg = [0, 1, 2].map(c => cs.reduce((a, v) => a + v[c], 0) / 4);
    return slotsFrom(litPixels(px =>
        px[3] > 128 && Math.abs(px[0] - bg[0]) + Math.abs(px[1] - bg[1]) + Math.abs(px[2] - bg[2]) > 90
    ));
}

function litPixels(keep: (px: Uint8ClampedArray) => boolean): Pixel[] {
    const data = ctx.getImageData(0, 0, RES, RES).data;
    const out: Pixel[] = [];
    for (let y = 0; y < RES; y++) {
        for (let x = 0; x < RES; x++) {
            const i = (y * RES + x) * 4;
            if (keep(data.subarray(i, i + 4))) {
                out.push({ x, y, r: data[i] / 255, g: data[i + 1] / 255, b: data[i + 2] / 255 });
            }
        }
    }
    return out;
}

function slotsFrom(pixels: Pixel[]): Float32Array {
    const slots = new Float32Array(N_SAMPLES * SLOT_FLOATS);
    if (pixels.length === 0) return slots;

    // fit the lit area into WORLD_SIZE, centred on the origin
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pixels) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    const span = Math.max(maxX - minX, maxY - minY, 1);
    const k = WORLD_SIZE / span;
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;

    // every slot picks a random lit pixel, with sub-pixel jitter so you never see the grid
    const picked: { x: number; y: number; z: number; p: Pixel; angle: number }[] = [];
    for (let s = 0; s < N_SAMPLES; s++) {
        const p = pixels[(Math.random() * pixels.length) | 0];
        const x = (p.x - cx + Math.random() - 0.5) * k;
        const y = -(p.y - cy + Math.random() - 0.5) * k;
        const z = (Math.random() - 0.5) * 0.08; // shallow depth: a slab, not a sheet of paper
        picked.push({ x, y, z, p, angle: Math.atan2(y, x) });
    }

    // Sort slots by angle around the centre. Particle i always takes slot i, so between two shapes
    // each drone flies to roughly the same direction from the centre instead of crossing the whole swarm.
    picked.sort((a, b) => a.angle - b.angle);

    for (let s = 0; s < N_SAMPLES; s++) {
        const { x, y, z, p } = picked[s];
        // additive blending makes dark pixels invisible, so lift every colour a little
        slots.set([x, y, z, 0, p.r * 0.85 + 0.15, p.g * 0.85 + 0.15, p.b * 0.85 + 0.15, 1], s * SLOT_FLOATS);
    }
    return slots;
}
