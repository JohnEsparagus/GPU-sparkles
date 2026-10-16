import bloomShaderCode from '/shaders/bloom.wgsl?raw';

// particles get drawn into this HDR texture instead of the canvas,
// so additive blending can go above 1.0 and the bright core can glow
export const HDR_FORMAT: GPUTextureFormat = 'rgba16float';

const BLUR_ITERATIONS = 2;

export class Bloom {
    private device: GPUDevice;
    private sampler: GPUSampler;

    private brightPipeline: GPURenderPipeline;
    private blurPipeline: GPURenderPipeline;
    private compositePipeline: GPURenderPipeline;

    private blurHBuffer: GPUBuffer;
    private blurVBuffer: GPUBuffer;
    private compositeBuffer: GPUBuffer;

    private width = 0;
    private height = 0;
    private hdrTexture: GPUTexture | undefined;
    private bloomA: GPUTexture | undefined; // half res ping-pong pair
    private bloomB: GPUTexture | undefined;

    private brightBindGroup: GPUBindGroup | undefined;
    private blurHBindGroup: GPUBindGroup | undefined; // A -> B
    private blurVBindGroup: GPUBindGroup | undefined; // B -> A
    private compositeBindGroup: GPUBindGroup | undefined;

    hdrView: GPUTextureView | undefined;

    constructor(device: GPUDevice, canvasFormat: GPUTextureFormat, intensity = 0.9, threshold = 0.8) {
        this.device = device;
        this.sampler = device.createSampler({
            magFilter: 'linear',
            minFilter: 'linear',
            addressModeU: 'clamp-to-edge',
            addressModeV: 'clamp-to-edge',
        });

        const module = device.createShaderModule({ code: bloomShaderCode });
        const makePipeline = (entryPoint: string, format: GPUTextureFormat) =>
            device.createRenderPipeline({
                layout: 'auto',
                vertex: { module, entryPoint: 'vs_fullscreen' },
                fragment: { module, entryPoint, targets: [{ format }] },
                primitive: { topology: 'triangle-list' },
            });

        this.brightPipeline = makePipeline('fs_bright', HDR_FORMAT);
        this.blurPipeline = makePipeline('fs_blur', HDR_FORMAT);
        this.compositePipeline = makePipeline('fs_composite', canvasFormat);

        const uniform = () => device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        this.blurHBuffer = uniform();
        this.blurVBuffer = uniform();
        this.compositeBuffer = uniform();
        device.queue.writeBuffer(this.compositeBuffer, 0, new Float32Array([intensity, threshold, 0, 0]));
    }

    // (re)creates the textures when the canvas size changes, otherwise does nothing
    resize(width: number, height: number) {
        width = Math.max(1, width);
        height = Math.max(1, height);
        if (width === this.width && height === this.height) return;
        this.width = width;
        this.height = height;

        this.hdrTexture?.destroy();
        this.bloomA?.destroy();
        this.bloomB?.destroy();

        const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
        const halfW = Math.max(1, width >> 1);
        const halfH = Math.max(1, height >> 1);
        this.hdrTexture = this.device.createTexture({ size: [width, height], format: HDR_FORMAT, usage });
        this.bloomA = this.device.createTexture({ size: [halfW, halfH], format: HDR_FORMAT, usage });
        this.bloomB = this.device.createTexture({ size: [halfW, halfH], format: HDR_FORMAT, usage });
        this.hdrView = this.hdrTexture.createView();

        // texel step for each blur direction, spread a bit wider for a softer glow
        const spread = 1.5;
        this.device.queue.writeBuffer(this.blurHBuffer, 0, new Float32Array([spread / halfW, 0, 0, 0]));
        this.device.queue.writeBuffer(this.blurVBuffer, 0, new Float32Array([0, spread / halfH, 0, 0]));

        const viewA = this.bloomA.createView();
        const viewB = this.bloomB.createView();

        this.brightBindGroup = this.device.createBindGroup({
            layout: this.brightPipeline.getBindGroupLayout(0),
            entries: [
                { binding: 0, resource: this.hdrView },
                { binding: 1, resource: this.sampler },
                { binding: 4, resource: { buffer: this.compositeBuffer } },
            ],
        });
        this.blurHBindGroup = this.device.createBindGroup({
            layout: this.blurPipeline.getBindGroupLayout(0),
            entries: [
                { binding: 0, resource: viewA },
                { binding: 1, resource: this.sampler },
                { binding: 2, resource: { buffer: this.blurHBuffer } },
            ],
        });
        this.blurVBindGroup = this.device.createBindGroup({
            layout: this.blurPipeline.getBindGroupLayout(0),
            entries: [
                { binding: 0, resource: viewB },
                { binding: 1, resource: this.sampler },
                { binding: 2, resource: { buffer: this.blurVBuffer } },
            ],
        });
        this.compositeBindGroup = this.device.createBindGroup({
            layout: this.compositePipeline.getBindGroupLayout(0),
            entries: [
                { binding: 0, resource: this.hdrView },
                { binding: 1, resource: this.sampler },
                { binding: 3, resource: viewA },
                { binding: 4, resource: { buffer: this.compositeBuffer } },
            ],
        });
    }

    private fullscreenPass(encoder: GPUCommandEncoder, target: GPUTextureView,
                           pipeline: GPURenderPipeline, bindGroup: GPUBindGroup) {
        const pass = encoder.beginRenderPass({
            colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(3);
        pass.end();
    }

    // call after the particles were drawn into hdrView
    render(encoder: GPUCommandEncoder, canvasView: GPUTextureView) {
        if (!this.bloomA || !this.bloomB) return;
        const viewA = this.bloomA.createView();
        const viewB = this.bloomB.createView();

        this.fullscreenPass(encoder, viewA, this.brightPipeline, this.brightBindGroup!);
        for (let i = 0; i < BLUR_ITERATIONS; i++) {
            this.fullscreenPass(encoder, viewB, this.blurPipeline, this.blurHBindGroup!);
            this.fullscreenPass(encoder, viewA, this.blurPipeline, this.blurVBindGroup!);
        }
        this.fullscreenPass(encoder, canvasView, this.compositePipeline, this.compositeBindGroup!);
    }
}
