// post-processing: bright pass -> separable blur -> composite + tonemap
// every pass draws one fullscreen triangle

struct VSOut {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
};

struct BlurParams {
    step: vec2f, // texel size * direction
};

struct CompositeParams {
    intensity: f32,
    threshold: f32,
};

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> blur: BlurParams;
@group(0) @binding(3) var bloom_tex: texture_2d<f32>;
@group(0) @binding(4) var<uniform> comp: CompositeParams;

@vertex
fn vs_fullscreen(@builtin(vertex_index) i: u32) -> VSOut {
    let pos = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); // (0,0) (2,0) (0,2)
    var out: VSOut;
    out.position = vec4f(pos * 2.0 - 1.0, 0.0, 1.0);
    out.uv = vec2f(pos.x, 1.0 - pos.y);
    return out;
}

// keep only what's brighter than the threshold (soft, so there's no hard edge)
@fragment
fn fs_bright(in: VSOut) -> @location(0) vec4f {
    let c = textureSample(src_tex, samp, in.uv).rgb;
    let brightness = max(c.r, max(c.g, c.b));
    let keep = max(brightness - comp.threshold, 0.0) / max(brightness, 0.0001);
    return vec4f(c * keep, 1.0);
}

// 9-tap gaussian done in 5 samples using linear filtering
@fragment
fn fs_blur(in: VSOut) -> @location(0) vec4f {
    let offsets = array<f32, 3>(0.0, 1.3846153846, 3.2307692308);
    let weights = array<f32, 3>(0.2270270270, 0.3162162162, 0.0702702703);

    var c = textureSample(src_tex, samp, in.uv).rgb * weights[0];
    for (var k = 1; k < 3; k++) {
        let o = blur.step * offsets[k];
        c += textureSample(src_tex, samp, in.uv + o).rgb * weights[k];
        c += textureSample(src_tex, samp, in.uv - o).rgb * weights[k];
    }
    return vec4f(c, 1.0);
}

// ACES filmic curve (Narkowicz fit): squashes HDR into 0..1 without clipping the core to flat white
fn aces(x: vec3f) -> vec3f {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}

@fragment
fn fs_composite(in: VSOut) -> @location(0) vec4f {
    let scene = textureSample(src_tex, samp, in.uv).rgb;
    let glow  = textureSample(bloom_tex, samp, in.uv).rgb;
    return vec4f(aces(scene + glow * comp.intensity), 1.0);
}
