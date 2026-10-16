struct Particle {
    position: vec4<f32>,
    velocity: vec4<f32>,

    color:    vec4<f32>,
    scale:    vec2<f32>,

    life:     f32,
    gravity:  f32,
    pad:      vec4<f32>,
}

struct Params {
    dt:         f32,
    grid_width: u32,
    time:       f32,
}

@group(0) @binding(0) var<storage, read_write> output_particles: array<Particle>;//another one
@group(0) @binding(1) var<storage, read_write> input_particles: array<Particle>;
@group(0) @binding(2) var<uniform> params: Params;//////////////..''.'.'/??????????????'[];/

fn noise(n: u32)->u32{
    var h = n * 747796405u + 2891336453u;
    h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
    return (h >> 22u) ^ h;
    }

// random unit-ish gradient for a lattice corner, built on the same hash as above
fn lattice_grad(c: vec3<i32>) -> vec3f {
    let h1 = noise((u32(c.x) * 73856093u) ^ (u32(c.y) * 19349663u) ^ (u32(c.z) * 83492791u));
    let h2 = noise(h1);
    let h3 = noise(h2);
    return vec3f(f32(h1), f32(h2), f32(h3)) / f32(0xffffffffu) * 2.0 - 1.0;
}

// smooth 3d gradient noise, roughly -1..1
fn gradient_noise(p: vec3f) -> f32 {
    let cell = vec3<i32>(floor(p));
    let f = fract(p);
    let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); // quintic fade

    var corners: array<f32, 8>;
    for (var k = 0; k < 8; k++) {
        let o = vec3<i32>(k & 1, (k >> 1) & 1, (k >> 2) & 1);
        corners[k] = dot(lattice_grad(cell + o), f - vec3f(o));
    }
    let x00 = mix(corners[0], corners[1], u.x);
    let x10 = mix(corners[2], corners[3], u.x);
    let x01 = mix(corners[4], corners[5], u.x);
    let x11 = mix(corners[6], corners[7], u.x);
    return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}

// three decorrelated noise fields used as a vector potential
fn potential(p: vec3f) -> vec3f {
    return vec3f(
        gradient_noise(p),
        gradient_noise(p + vec3f(31.4, 17.2, 5.9)),
        gradient_noise(p + vec3f(-12.7, 44.1, 23.3)),
    );
}

// curl of the potential -> divergence-free flow, so particles swirl instead of clumping
fn curl_noise(p: vec3f) -> vec3f {
    let e = 0.01;
    let dx = potential(p + vec3f(e, 0.0, 0.0)) - potential(p - vec3f(e, 0.0, 0.0));
    let dy = potential(p + vec3f(0.0, e, 0.0)) - potential(p - vec3f(0.0, e, 0.0));
    let dz = potential(p + vec3f(0.0, 0.0, e)) - potential(p - vec3f(0.0, 0.0, e));
    return vec3f(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) / (2.0 * e);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
    let i = (global_id.y * params.grid_width) + global_id.x;
    if (i >= arrayLength(&input_particles)) { return; }

    var p = input_particles[i];
    // noise first — needed for respawn below
    let seed    = bitcast<u32>(p.position.x) ^ bitcast<u32>(p.position.y) ^ i;
    let int_n   = noise(seed);
    let float_n = f32(int_n) / f32(0xffffffffu);
    let int_n2   = noise(int_n);
    let float_n2 = f32(int_n2) / f32(0xffffffffu);
    let int_n3 = noise(int_n2 ^ bitcast<u32>(p.life));
    let float_n3 = f32(int_n3) / f32(0xffffffffu);

    let pos3 = p.position.xyz;
    let r         = length(pos3);
    let dir       = normalize(pos3);
    let tangent   = vec3f(-dir.y, dir.x,0.0);
    let softening = 0.05;

    // point-mass gravity — dominates at all radii
    let gravity = -dir * (0.8 / (r * r + softening));

    // orbit weakens as particles fall inward — they stop circling and just fall
    let orbit = tangent * (0.6 / (r + softening)) * clamp(r * 2.0, 0.0, 1.0);

    // accretion disk — squeezes particles toward the equator
    let disk_squeeze = vec3f(0.0,0.0,-pos3.z * 0.4);

    // smooth turbulence that drifts over time (replaces the per-frame random jitter)
    let turb = curl_noise(pos3 * 1.5 + vec3f(0.0, 0.0, params.time * 0.15)) * 0.12;

    let targetVelocity = gravity + orbit + disk_squeeze + turb;

    p.velocity = vec4f(mix(p.velocity.xyz, targetVelocity, vec3f(0.06)),p.velocity.w);

    p.position += p.velocity * params.dt;
    p.life     -= params.dt;

    // consumed by event horizon OR lifetime expired → respawn at outer ring
    if (p.life <= 0.0 || r < 0.066) { //life is NOT 0 anymoreee
        let spawn_r     = 1.2 + float_n2 * 0.4;
        let spawn_angle = float_n * 6.2831853;
p.position = vec4f(cos(spawn_angle), sin(spawn_angle), (float_n3 - 0.5) * 0.1, 0) * spawn_r;
        p.velocity = vec4f(0.0);
        p.life     = 3.0 + float_n * 4.0;
    }

    // heat gradient: dim blue-purple edge → orange mid → hot white core
    let t  = clamp(1.0 - (r / 1.4), 0.0, 1.0);
    let t2 = t * t;
    p.color = mix(
        mix(vec4f(0.1, 0.1, 0.4, 0.2), vec4f(0.9, 0.4, 0.05, 0.6), t),
        vec4f(1.0, 0.95, 0.7, 1.0),
        t2
    );
    output_particles[i] = p;

} // made this with ai btw