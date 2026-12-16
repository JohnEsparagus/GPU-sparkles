# GPU-sparkles
Utilising gpu  to do cool stuff.

This project started as following the tutorial to https://codelabs.developers.google.com/your-first-webgpu-app
'Your first webgpu app', and has developed into a partcile simulation utilising the GPU.

## Drone swarm: type a word, the particles become it
Type in the box at the bottom. A small embedding model (all-MiniLM-L6-v2, running in the browser via Transformers.js)
turns your text into a vector and finds the emoji whose name means the closest thing ("spooky" → 👻, "ocean" → 🪸).
The emoji is drawn on a hidden canvas, its pixels become 65,536 target slots, and every particle flies to its slot
with staggered "arrive" steering, like a drone show. Birds and insects flap, fish swim. Clear the box to return to the black hole.
You can also drop an image anywhere on the page.

The emoji names are embedded ahead of time: `npm run emoji-index` regenerates `public/emoji/`.

# Blog


## GPU Particle System Checklist
- [x] Particle Storage Buffer
- [x] Compute Shader Simulation
- [x] Instanced Particle Rendering
- [x] WGSL Shader Integration
- [x] Bind Groups and Pipeline Setup
- [x] Additive Blending
- [x] Frame Loop with Delta Time
- [x] Aspect Ratio Handling (partially complete)
- [x] Particle Lifecycle Management
- [ ] Gravity & Forces
- [ ] Turbulence / Noise
- [ ] Textured Particles
- [x] Ping-Pong Buffers
- [ ] GPU-Based Emission
- [ ] Indirect Drawing
- [ ] Particle Interactions
- [ ] 3D Camera Support
