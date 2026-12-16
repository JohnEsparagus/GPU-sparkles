import * as Tools from "./tools";
import * as Camera from "./camera";
import { Bloom, HDR_FORMAT } from "./bloom";
import { mat4 } from 'wgpu-matrix';
import { N_SAMPLES, shapeFromEmoji, shapeFromText, shapeFromImage } from "./shapes";
import { loadSemantic, search, animFor, ANIM_IDLE } from "./semantic";
import computeShaderCode from '/shaders/compute.wgsl?raw';
import vertexShaderCode from '/shaders/vert.wgsl?raw';

const INITIAL_LIFE = 2;

const infoElem = document.querySelector('#info');
const simParamData = new Float32Array(8); // dt, grid_width, time, morph, shape_age, slot_count, anim_mode, pad
const simParamDataU32 = new Uint32Array(simParamData.buffer);
const aspectData = new Float32Array(4);
aspectData[2] = 1; // particle size multiplier, set by the size slider
aspectData[3] = 1; // black hole scale, set by the scale slider
let cameraData = new Float32Array(32);
        let fovInRadians : number;
        let proj : Float32Array;


let time = 0;
let frameCount = 0;
let frameTimes: number[] = [];
let lastReportTime = 0; //deubgging delete later
let start = performance.now();
const  vertices = new Float32Array([
  -0.5, -0.6,
  -0.5,  0.6,
   0.5,  0.6,
  -0.5, -0.6,
   0.5,  0.6,
   0.5, -0.6, //this is like, kind of 6 vertices, so a cube, 
    ]);


let scale = 0.1;
let kNumObjects = 2000;
const MAX_PARTICLES = 10_000_000; // buffers are sized for this once, the slider picks how many are used

const countSlider = document.querySelector('#count') as HTMLInputElement;
const countLabel = document.querySelector('#countLabel') as HTMLElement;
countSlider.addEventListener('input', () => {
    kNumObjects = Math.round(10 ** Number(countSlider.value)); // log scale: 1,000 .. 10,000,000
    countLabel.textContent = kNumObjects.toLocaleString();
});

const sizeSlider = document.querySelector('#size') as HTMLInputElement;
const sizeLabel = document.querySelector('#sizeLabel') as HTMLElement;
sizeSlider.addEventListener('input', () => {
    aspectData[2] = 10 ** Number(sizeSlider.value); // log scale: 0.03x .. 3x, uploaded every frame with time
    sizeLabel.textContent = aspectData[2].toFixed(2) + 'x';
});

const scaleSlider = document.querySelector('#scale') as HTMLInputElement;
const scaleLabel = document.querySelector('#scaleLabel') as HTMLElement;
scaleSlider.addEventListener('input', () => {
    aspectData[3] = 10 ** Number(scaleSlider.value); // log scale: 0.25x .. 4x, only changes how big it's drawn
    scaleLabel.textContent = aspectData[3].toFixed(2) + 'x';
});
let particleData : Float32Array<ArrayBuffer>;



let lastFrameTime = performance.now();

let yaw: number = -Math.PI / 2; 
let pitch: number = 0;         
const sensitivity: number = 0.002;
    const keysPressed: Record<string, boolean> = {};

const isTyping = (e: KeyboardEvent) => e.target instanceof HTMLInputElement && e.target.type === 'text';
window.addEventListener('keydown', (e) => {
    if (isTyping(e)) return; // let the prompt box have its keys
                    keysPressed[e.key.toLowerCase()] = true;
    e.preventDefault(); // Prevent page scrolling with arrow keys
});

window.addEventListener('keyup', (e) => {
    keysPressed[e.key.toLowerCase()] = false;
    });
let cameraEye: [number, number, number] = [0, 0, 3];
let cameraTarget: [number, number, number] = [0, 0, 0];
const cameraWorldUp: [number, number, number] = [0, 1, 0];
const cameraSpeed = 2.5;

// ---- drone swarm state ----
let morphTarget = 0;   // 0 = black hole, 1 = swarm holding a shape
let morph = 0;         // eased towards morphTarget every frame
let shapeStart = 0;    // when the current shape was uploaded (seconds)
let animMode = ANIM_IDLE;
let pendingSlots: Float32Array | null = null; // uploaded at the start of the next frame

class Renderer { 

    private device: GPUDevice | undefined ;
    private context: GPUCanvasContext | null | undefined;
    private renderPipeline: GPURenderPipeline | null | undefined;
    private computePipeline : GPUComputePipeline | undefined;
    private vertexBuffer: GPUBuffer | undefined ;
    private particleBufferA : GPUBuffer | undefined;
    private particleBufferB : GPUBuffer | undefined;

    private particleVertexLayout : GPUVertexBufferLayout | undefined;
    private adapter :GPUAdapter | null | undefined;
    private simParamBuffer: GPUBuffer | undefined;
    private slotBuffer: GPUBuffer | undefined;
    private aspectBuffer: GPUBuffer | undefined ;
    private cameraBuffer: GPUBuffer | undefined;
    private bindGroup: GPUBindGroup | null | undefined;
    private computeBindGroupA: GPUBindGroup | null | undefined;
    private computeBindGroupB: GPUBindGroup | null | undefined;

    private bindGroupLayout: GPUBindGroupLayout | undefined;
    private canvas:HTMLCanvasElement | null | undefined;
    private computeBindGroupLayout: GPUBindGroupLayout | undefined;
    private bloom: Bloom | undefined;

    constructor(){};

    
    async init() {

        this.initContext();
        await this.initDevice();
        console.log("WebGPU successful initialisation")
        this.initBuffers();
        await this.initPipelines();
        this.bloom = new Bloom(this.device!, navigator.gpu.getPreferredCanvasFormat());
        this.initBindGroups();
        this.initListenerSetup();
        requestAnimationFrame(this.frame);
    }


    initContext() {
        if (!navigator.gpu) {
            throw new Error("WebGPU not supported on this browser.");
        }

        this.canvas = document.querySelector("canvas");
        if (!this.canvas || this.canvas == null) {
            throw new Error("Canvas elment not found in dom")
        }

        this.canvas.addEventListener('click', () => {
            this.canvas?.requestPointerLock();
        });

        document.addEventListener('mousemove', (event: MouseEvent) => {
            if (document.pointerLockElement === this.canvas) {
                yaw += event.movementX * sensitivity;
                
                pitch -= event.movementY * sensitivity;

                const maxPitch = (89 * Math.PI) / 180;
                pitch = Math.max(-maxPitch, Math.min(maxPitch, pitch));
            }
        });        
        this.context = this.canvas.getContext("webgpu");
        if (!this.context){
            throw new Error("failed to get draw context from canvas)");
        }
    }

    async initDevice() {

        this.adapter = await navigator.gpu.requestAdapter();
        if (!this.adapter) {
            throw new Error("Failed  to get adapter to GPU");
        }
        this.device = await this.adapter.requestDevice({
            requiredLimits:{
                maxBufferSize: 1073741824,
                maxStorageBufferBindingSize: 1073741824,                
                //maxBufferSize: 2147483648,
                //maxStorageBufferBindingSize: 2147483644,
            }
        });
        
        if (!this.device){
            throw new Error("Failed to request device from adapter");
        }
        this.context.configure({
            device: this.device, 
            format: navigator.gpu.getPreferredCanvasFormat(),
            alphaMode: "premultiplied",
        });
    }
    initListenerSetup(){
        const keysPressed: Record<string, boolean> = {};

            window.addEventListener('keydown', (e) => {
                if (isTyping(e)) return;
                keysPressed[e.key.toLowerCase()] = true;
            });

            window.addEventListener('keyup', (e) => {
                keysPressed[e.key.toLowerCase()] = false;
            });
    }
    initBuffers() {
        
        const particleStride = 80; //2 * 4, 2*4, 4*4 + 4 + 4 pos scale col life pad
        particleData = new Float32Array(MAX_PARTICLES*(particleStride/4));

        for (let i = 0; i < MAX_PARTICLES; i++) {
            const offset = i * (particleStride/4);
            particleData.set([
                Math.random()*2 - 1,Math.random()*2 - 1,Math.random()*2 - 1,0,
                0.0,0.0,0.0,0.0,
                Math.random(), Math.random(),Math.random(),1.0,

                scale,scale,

                INITIAL_LIFE*Math.random(),
                0.0,
                0.0,0.0,0.0,0.0,
            ], offset);
        }
        

        this.particleBufferA = this.device.createBuffer({
            size: particleData.byteLength,
            usage:
            GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.VERTEX,
        }); // valid to write to
        this.particleBufferB = this.device.createBuffer({
            size: particleData.byteLength,
            usage:
            GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.VERTEX,
        }); //can read from

        this.device.queue.writeBuffer(this.particleBufferA,  0, particleData);
        this.device.queue.writeBuffer(this.particleBufferB,  0, particleData);

        


       this.particleVertexLayout = {
       arrayStride: particleStride,
       stepMode: "instance",
       attributes: [
        {
            shaderLocation:1, offset:0, format:'float32x4' //pos
        },
        {
            shaderLocation:2, offset:16, format:'float32x4' //velocity

        },
        {
            shaderLocation:3, offset:32, format:'float32x4' //color
        },
        {
            shaderLocation:4, offset:48, format:'float32x2' //scale
        },
        {
            shaderLocation:5, offset:56, format:'float32' //life
        },
        {
            shaderLocation:6, offset:60, format:'float32' //grav
        },

       ],
       } 
        
        this.slotBuffer = this.device.createBuffer({
            size: N_SAMPLES * 32, // vec4 position + vec4 colour per slot
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });

        this.simParamBuffer = this.device.createBuffer({
            size:32,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM
        });

        this.vertexBuffer = this.device.createBuffer({
            size:vertices.byteLength,
            usage: GPUBufferUsage.VERTEX,
            mappedAtCreation: true,
        });
        new Float32Array(this.vertexBuffer.getMappedRange()).set(vertices);
        this.vertexBuffer.unmap();
    }
    async  initPipelines(){

        this.computeBindGroupLayout = this.device.createBindGroupLayout({
            entries:[{
                binding:0,
                visibility: GPUShaderStage.COMPUTE,
                buffer: {type:"storage"},
            },
            {
                binding:1,
                visibility: GPUShaderStage.COMPUTE,
                buffer: {type:"storage"},
            },
            {
                binding:2,
                visibility: GPUShaderStage.COMPUTE,
                buffer: {type:"uniform"},
            },
            {
                binding:3,
                visibility: GPUShaderStage.COMPUTE,
                buffer: {type:"read-only-storage"},
            },
        ],
        });

        const computeShaderModule  : GPUShaderModule = this.device.createShaderModule({
            code: computeShaderCode
        });
        if (computeShaderModule){
            console.log("ShaderComputeModule successful initialisation");
        }
        this.computePipeline = this.device.createComputePipeline({
            layout: this.device.createPipelineLayout({
                bindGroupLayouts:[this.computeBindGroupLayout],
            }),
            compute:{
                module: computeShaderModule,
                entryPoint:"main",
            }
        })

            const vertexBufferLayout: GPUVertexBufferLayout[] = [
        {
            arrayStride: 8,
            stepMode: 'vertex',
            attributes:[
                {
                    shaderLocation:0,
                    offset:0,
                    format:"float32x2",
                }
            ],
        },
        {
            arrayStride: 80, //particle stride
            stepMode: 'instance',   
            attributes:[{
                shaderLocation:1, //pos
                offset:0,
                format:"float32x4"
            },
            {
                shaderLocation:2, //velocity
                offset:16,
                format:"float32x4"
            },
            {
                shaderLocation:3, //color
                offset:32,
                format:"float32x4"
            },            {
                shaderLocation:4, //scale
                offset:48,
                format:"float32x2"
            },            {
                shaderLocation:5, //life
                offset:56,
                format:"float32"
            },
            {
                shaderLocation:6, //gravity
                offset:60,
                format:"float32"
            },//rest is padded to 80 autoamatically
        ],
        },];
        const shaderModule  : GPUShaderModule = this.device.createShaderModule({
            code: vertexShaderCode
        });
        if (shaderModule){
            console.log("ShaderModule successful initialisation");
        }

    

        const pipelineDescriptor : GPURenderPipelineDescriptor  = {
            label: 'vertexBufferPipeline',
            layout: "auto",
            vertex:{
                module: shaderModule,
                entryPoint: "vert_main",
                buffers:  vertexBufferLayout,
            },
            fragment:{
                module: shaderModule,
                entryPoint: "frag_main",
                targets: [{
                    format: HDR_FORMAT, // drawn offscreen, bloom.ts puts it on the canvas
                    blend:{
                        color:{
                            operation: 'add',
                            srcFactor: 'src-alpha',
                            dstFactor:'one',
                        },
                        alpha:{
                            operation: 'add',
                            srcFactor:'one',
                            dstFactor:'one',
                        }
                    }
                }],
            },
            primitive:{
                topology: "triangle-list",
            },
        };    
        this.renderPipeline = this.device.createRenderPipeline(pipelineDescriptor);

    }

     initBindGroups(){
        const aspect = this.canvas.width / this.canvas.height ;
        this.aspectBuffer = this.device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });

        this.cameraBuffer = this.device.createBuffer({
            size:128,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });

        aspectData[0] = aspect;
        aspectData[1] = 0; //time updated
        this.device.queue.writeBuffer(this.aspectBuffer, 0, aspectData);

        fovInRadians = (90 * Math.PI) / 180;
        proj = Camera.perspective(fovInRadians,aspect,0.1,100);

        const view = Camera.lookAt(cameraTarget,cameraTarget,cameraWorldUp);

        cameraData.set(proj, 0);
        cameraData.set(view, 16);
        this.device.queue.writeBuffer(this.cameraBuffer, 0, cameraData as Float32Array<ArrayBuffer>);
        if (this.renderPipeline){
            this.bindGroupLayout  = this.renderPipeline?.getBindGroupLayout(0);
                if (this.bindGroupLayout) {
            
            this.bindGroup = this.device.createBindGroup({
                layout: this.bindGroupLayout,
                entries:[{
                    binding:0,
                    resource:{
                        buffer:this.aspectBuffer
                    },
                },
                {
                    binding:1,
                    resource:{
                        buffer:this.cameraBuffer
                    },
                },
            ],    
        });
    }
}

        this.computeBindGroupA = this.device.createBindGroup({
            layout: this.computeBindGroupLayout,
            entries: [{
                binding: 0,
                resource: { buffer: this.particleBufferA } // No 'visibility' property inside createBindGroup
            },
            {
                binding:1,
                resource: {buffer: this.particleBufferB }
            },
            {
                binding:2,
                resource: {buffer:this.simParamBuffer}
            },
            {
                binding:3,
                resource: {buffer:this.slotBuffer!}
            }
            ],
        });
        this.computeBindGroupB = this.device.createBindGroup({
            layout: this.computeBindGroupLayout,
            entries: [{
                binding: 0,
                resource: { buffer: this.particleBufferB } // No 'visibility' property inside createBindGroup
            },
            {
                binding:1,
                resource: {buffer: this.particleBufferA }
            },
            {
                binding:2,
                resource: {buffer:this.simParamBuffer}
            },
            {
                binding:3,
                resource: {buffer:this.slotBuffer!}
            }
            ],
        });
        
        
    }
     resizeCanvas(canvas:HTMLCanvasElement){
        const displayWidth = canvas.clientWidth;
        const displayHeight = canvas.clientHeight;

        const needResize = canvas.width!=displayWidth || canvas.height !=displayHeight;

        if (needResize){
            canvas.width = displayWidth;
            canvas.height = displayHeight;
        }

        return needResize;
    }



     frame = () => {
        frameCount++;
        const now = performance.now();
        const time = (now - start) / 1000;
        
        const dt = Math.min((now - lastFrameTime)/ 1000,0.0333); //cap dt at 0.033333  so approx 1/30 of second
        lastFrameTime = now;

        
        frameTimes.push(dt);

        if (frameTimes.length >= 100) frameTimes.shift();

        let avgfps = frameTimes.reduce((a,b)=> a+b) / frameTimes.length; 
        
        if (time - lastReportTime > 1){
        lastReportTime = time
        }

            infoElem.textContent = `\
fps: ${(1 / avgfps).toFixed(0)}
time: ${time.toFixed(1)}s
`;


        if (!this.device) return;
        if (!this.context) return;
        const didResize = this.resizeCanvas(this.canvas);
        if (didResize){
            aspectData[0] = this.canvas.width / this.canvas.height;
            fovInRadians = (90 * Math.PI) / 180;
            proj = Camera.perspective(fovInRadians,aspectData[0],0.1,100);
        }
        this.bloom?.resize(this.canvas.width, this.canvas.height);
        aspectData[1] = time;
        this.device.queue.writeBuffer(this.aspectBuffer, 0, aspectData);
const cosPitch = Math.cos(pitch);
const sinPitch = Math.sin(pitch);
const cosYaw = Math.cos(yaw);
const sinYaw = Math.sin(yaw);

const frontDirection = [
    cosPitch * cosYaw, // X
    sinPitch,          // Y
    cosPitch * sinYaw  // Z
];

// 2. Update cameraTarget relative to the camera's current position (cameraEye)
cameraTarget = [
    cameraEye[0] + frontDirection[0],
    cameraEye[1] + frontDirection[1],
    cameraEye[2] + frontDirection[2]
];

if (keysPressed['w'] || keysPressed['arrowup']) {
    const result = Camera.moveCamera("forward", cameraEye, cameraTarget, cameraWorldUp, cameraSpeed * dt);
    cameraEye = result.eye;
    cameraTarget = result.target;
}
if (keysPressed['s'] || keysPressed['arrowdown']) {
    const result = Camera.moveCamera("backward", cameraEye, cameraTarget, cameraWorldUp, cameraSpeed * dt);
    cameraEye = result.eye;
    cameraTarget = result.target;
}
if (keysPressed['a'] || keysPressed['arrowleft']) {
    const result = Camera.moveCamera("left", cameraEye, cameraTarget, cameraWorldUp, cameraSpeed * dt);
    cameraEye = result.eye;
    cameraTarget = result.target;
}
if (keysPressed['d'] || keysPressed['arrowright']) {
    const result = Camera.moveCamera("right", cameraEye, cameraTarget, cameraWorldUp, cameraSpeed * dt);
    cameraEye = result.eye;
    cameraTarget = result.target;
}

        let view = Camera.lookAt(cameraEye,cameraTarget,cameraWorldUp);
        cameraData.set(proj, 0);
        cameraData.set(view, 16);
        this.device.queue.writeBuffer(this.cameraBuffer, 0, cameraData as Float32Array<ArrayBuffer>);


        const totalWorkGroups = Math.ceil(kNumObjects/64);
        const workGroupX = Tools.nextPowerOfTwo(Math.sqrt(totalWorkGroups));
        const workGroupY = Math.ceil(totalWorkGroups / workGroupX);

        if (pendingSlots) {
            this.device.queue.writeBuffer(this.slotBuffer!, 0, pendingSlots as Float32Array<ArrayBuffer>);
            pendingSlots = null;
            shapeStart = time;
        }
        morph += (morphTarget - morph) * Math.min(1, dt * 2.5);

        simParamData[0] = dt;
        simParamDataU32[1] = workGroupX * 64;
        simParamData[2] = time;
        simParamData[3] = morph;
        simParamData[4] = time - shapeStart;
        simParamDataU32[5] = N_SAMPLES;
        simParamDataU32[6] = animMode;
        this.device.queue.writeBuffer(this.simParamBuffer, 0, simParamData);
        //unifrom for some small data
        const commandEncoder = this.device.createCommandEncoder();
        
        let colorTexture = this.context.getCurrentTexture();
        let colorTextureView = colorTexture.createView();

        let colorAttachment: GPURenderPassColorAttachment = {
            clearValue: {r:0,g:0,b:0,a:1},
            loadOp: 'clear',
            storeOp: 'store',
            view: this.bloom!.hdrView!
        };
        const renderPassDesc = {
            colorAttachments:[colorAttachment]
        };


        const isEven = (num: number) => num % 2 === 0;
        const frameIsEven = isEven(frameCount);
        const activeComputeBindGroup = (frameIsEven)
            ? this.computeBindGroupA : this.computeBindGroupB;

        const renderBuffer = (frameIsEven) ? this.particleBufferA : this.particleBufferB; // draw what compute just wrote
        
// In frame(), add:
        // render pass 

        const computePass = commandEncoder.beginComputePass();
        computePass.setPipeline(this.computePipeline);
        computePass.setBindGroup(0, activeComputeBindGroup)
        computePass.dispatchWorkgroups(workGroupX, workGroupY, 1);
        computePass.end();
        if (!this.renderPipeline) return;
        const passEncoder = commandEncoder.beginRenderPass(renderPassDesc);
        passEncoder.setBindGroup(0, this.bindGroup);
        passEncoder.setViewport(0, 0, this.canvas.width,this.canvas.height,0,0); //idk

        passEncoder.setPipeline(this.renderPipeline);

        passEncoder.setVertexBuffer(0, this.vertexBuffer);
        passEncoder.setVertexBuffer(1,renderBuffer);
        passEncoder.draw(vertices.length /2, kNumObjects);
        passEncoder.end();
        this.bloom!.render(commandEncoder, colorTextureView);
        this.device.queue.submit([commandEncoder.finish()]);
        requestAnimationFrame(this.frame);
    }
}
const renderer = new Renderer();
renderer.init();

// ---- prompt box: type a word, the swarm becomes it ----
const promptBox = document.querySelector('#prompt') as HTMLInputElement;
const statusElem = document.querySelector('#status') as HTMLElement;
const MATCH_THRESHOLD = 0.5; // below this the word isn't confidently any emoji, so we spell it out instead

let currentShape = '';
function showShape(key: string, makeSlots: () => Float32Array, anim: number) {
    morphTarget = 1;
    if (key === currentShape) return; // same match as before: leave the swarm where it is
    currentShape = key;
    pendingSlots = makeSlots();
    animMode = anim;
}

let semanticReady = false;
let requestId = 0;
let debounceTimer: number | undefined;

async function onPromptChanged() {
    const text = promptBox.value.trim();
    const id = ++requestId;
    if (!text) { morphTarget = 0; currentShape = ''; statusElem.textContent = ''; return; }
    if (!semanticReady) { showShape('text:' + text, () => shapeFromText(text), ANIM_IDLE); return; }

    const { top } = await search(text);
    if (id !== requestId) return; // you typed more while we were searching, a newer result is coming

    const best = top[0];
    statusElem.innerHTML = top.map((m, k) =>
        `<span class="${k === 0 && m.score >= MATCH_THRESHOLD ? 'win' : ''}">${m.emoji} ${m.name} <b>${m.score.toFixed(2)}</b></span>`
    ).join('');
    if (best.score >= MATCH_THRESHOLD) showShape('emoji:' + best.emoji, () => shapeFromEmoji(best.emoji), animFor(best.emoji));
    else showShape('text:' + text, () => shapeFromText(text), ANIM_IDLE);
}

promptBox.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(onPromptChanged, 120);
});

loadSemantic(s => { statusElem.textContent = s; })
    .then(() => { semanticReady = true; if (promptBox.value.trim()) onPromptChanged(); })
    .catch(err => { console.error(err); statusElem.textContent = 'AI model failed to load, spelling words out instead'; });

// drop an image anywhere: the swarm becomes it
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', async e => {
    e.preventDefault();
    const file = e.dataTransfer?.files[0];
    if (!file || !file.type.startsWith('image/')) return;
    requestId++;
    promptBox.value = '';
    statusElem.textContent = `🖼️ ${file.name}`;
    const slots = await shapeFromImage(file);
    showShape('image:' + file.name + Date.now(), () => slots, ANIM_IDLE);
});
