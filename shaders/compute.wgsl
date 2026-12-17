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
    dt:          f32,
    grid_width:  u32,
    time:        f32,
    morph:       f32, // 0 = black hole, 1 = drone swarm holding a shape
    shape_age:   f32, // seconds since the current shape was uploaded
    slot_count:  u32,
    anim_mode:   u32, // 0 hover, 1 wing flap, 2 swim
    spread:      f32,
}

// one target point of the current shape, written by shapes.ts
struct Slot {
    position: vec4<f32>,
    color:    vec4<f32>,
}

@group(0) @binding(0) var<storage, read_write> output_particles: array<Particle>;//another one
@group(0) @binding(1) var<storage, read_write> input_particles: array<Particle>;
@group(0) @binding(2) var<uniform> params: Params;//////////////..''.'.'/??????????????'[];/
@group(0) @binding(3) var<storage, read> slots: array<Slot>;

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
// where a slot should be right now: the shape's points, moved by its dance
fn animate_slot(home: vec3f, t: f32) -> vec3f {
    var q = home;
    if (params.anim_mode == 1u) {
        // wing flap: each half of the shape hinges around the vertical centre line
        let a = sin(t * 6.0) * 0.75;
        q = vec3f(q.x * cos(a), q.y, q.z + abs(q.x) * sin(a));
    } else if (params.anim_mode == 2u) {
        // swim: a wave travels from head to tail, bigger towards the back
        let amp = 0.12 * (0.4 + abs(q.x));
        q.y += sin(q.x * 4.0 - t * 5.0) * amp * 0.5;
        q.z += sin(q.x * 4.0 - t * 5.0 + 1.5) * amp;
    } else {
        // hover: a slow breathing bob, like a drone show holding a picture in the sky
        q.y += sin(t * 1.4 + q.x * 2.0) * 0.04;
    }
    // slow sway so the depth shows
    let yaw = sin(t * 0.35) * 0.35;
    return vec3f(q.x * cos(yaw) + q.z * sin(yaw), q.y, -q.x * sin(yaw) + q.z * cos(yaw));
}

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
    // Fresh WebGPU buffers are zeroed. Seed only newly activated particles.
    if (p.scale.x == 0.0) {
        let seedPos = vec3f(f32(noise(i)), f32(noise(i ^ 0x12345u)), f32(noise(i ^ 0xabcdau)));
        p.position = vec4f(seedPos / 2147483648.0 - 1.0, 0.0);
        p.scale = vec2f(0.1);
        p.life = f32(noise(i ^ 0xbcdefu)) / 2147483648.0;
    }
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
    let holeVelocity = mix(p.velocity.xyz, targetVelocity, vec3f(0.06));

    // ---- drone swarm ----
    // every particle owns one slot of the shape. The hash keeps the pick the same between shapes,
    // and slots are sorted by angle, so a drone keeps its direction from the centre when the shape changes
    let slot_id = (i * 40503u + 1u) % max(params.slot_count, 1u);
    let slot = slots[slot_id];
    // drones sharing a slot (more particles than slots) spread out a little instead of stacking
    let h1 = f32(noise(i ^ 0x9e3779b9u)) / f32(0xffffffffu);
    let h2 = f32(noise(i ^ 0x7f4a7c15u)) / f32(0xffffffffu);
    let h3 = f32(noise(i ^ 0x85ebca6bu)) / f32(0xffffffffu);
    // Stable Gaussian offsets feather the edges of each cluster in every direction.
    let h4 = f32(noise(i ^ 0xd1b54a35u)) / f32(0xffffffffu);
    let radius = sqrt(-2.0 * log(max(h2, 0.000001)));
    let angle = h3 * 6.2831853;
    let zOffset = sqrt(-2.0 * log(max(h4, 0.000001))) * cos(h1 * 6.2831853);
    let spread = vec3f(radius * cos(angle), radius * sin(angle), zOffset) * (0.011 * params.spread);
    let home = animate_slot(slot.position.xyz + spread, params.time);

    // staggered launch: each drone waits its turn (0 to 1.2 s), then speeds up. Waiting drones hover in place.
    let delay = h1 * 1.2;
    let launch = smoothstep(delay, delay + 0.5, params.shape_age);
    let max_speed = mix(0.08, 2.5, launch);

    // "arrive" steering: full speed when far away, slowing down to land exactly on the slot
    let to_home = home - pos3;
    let dist = length(to_home);
    let desired = to_home / max(dist, 1e-5) * min(max_speed, dist * 4.0);
    let droneVelocity = mix(p.velocity.xyz, desired, 0.12) + turb * 0.05 * (1.0 - launch);

    let m = clamp(params.morph, 0.0, 1.0);
    p.velocity = vec4f(mix(holeVelocity, droneVelocity, m), p.velocity.w);

    p.position += p.velocity * params.dt;
    p.life     -= params.dt * (1.0 - m); // drones holding a shape don't age

    // consumed by event horizon OR lifetime expired → respawn at outer ring (only while it's a black hole)
    if (m < 0.5 && (p.life <= 0.0 || r < 0.066)) { //life is NOT 0 anymoreee
        let spawn_r     = 1.2 + float_n2 * 0.4;
        let spawn_angle = float_n * 6.2831853;
p.position = vec4f(cos(spawn_angle), sin(spawn_angle), (float_n3 - 0.5) * 0.1, 0) * spawn_r;
        p.velocity = vec4f(0.0);
        p.life     = 3.0 + float_n * 4.0;
    }

    // heat gradient: dim blue-purple edge → orange mid → hot white core
    let t  = clamp(1.0 - (r / 1.4), 0.0, 1.0);
    let t2 = t * t;
    let holeColor = mix(
        mix(vec4f(0.1, 0.1, 0.4, 0.2), vec4f(0.9, 0.4, 0.05, 0.6), t),
        vec4f(1.0, 0.95, 0.7, 1.0),
        t2
    );
    // drones take their slot's colour, and glow brighter while in flight
    let flying = clamp(length(p.velocity.xyz) * 0.6, 0.0, 1.0);
    let droneColor = vec4f(slot.color.rgb * (0.9 + flying * 0.8), 0.55 + flying * 0.3);
    p.color = mix(holeColor, droneColor, m);
    output_particles[i] = p;

} // made this with ai btw