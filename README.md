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

On a GPU, Depth Anything V2 Small then guesses how far away each pixel is, and the flat shape inflates into 3D.

### SD-Turbo

Enable **SD-Turbo** and type a prompt. After a 600 ms pause the browser generates
a 512 × 512 image. Picture search provides a preview while generation runs.
**Generate again** uses fresh noise. The image passes through the same background
sampling and optional depth estimation as dropped photos. Detailed backgrounds
can leave stray particles around the subject.

The first prompt downloads about 1.6 GiB of quantized weights and tokenizer data
from Hugging Face. The worker checks file hashes and caches completed files in
IndexedDB for this origin. Browser storage eviction or clearing site data can
require another download. Turning off SD-Turbo stops the worker and releases its
sessions. GPU buffer limits, reported device memory and remaining storage guide
the initial check. Free VRAM is unavailable to the browser. Startup and inference
failures switch back to local picture search. Prompts stay on the device.

Powered by Stability AI. [SD-Turbo WebGPU conversion and license](https://huggingface.co/gizza-ai/sd-turbo-web).

### More pictures than the emoji font has
`npm run picture-pack` adds thousands of extra SVG drawings in `public/pictures/`. They don't slow startup down: their
names load in the background once the box already works, and a drawing is only downloaded when you type something that matches it.
Single-colour drawings have to beat an emoji by a margin, so they only appear for things no emoji shows.

Art: [Noto Emoji](https://github.com/googlefonts/noto-emoji) (Apache 2.0), flags from
[Twemoji](https://github.com/twitter/twemoji) (CC BY 4.0), [OpenMoji](https://github.com/hfg-gmuend/openmoji) (CC BY-SA 4.0),
Kameleon by [Streamline](https://streamlinehq.com) (CC BY 4.0, background discs removed) and
[Game Icons](https://game-icons.net) (CC BY 3.0, recoloured).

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
