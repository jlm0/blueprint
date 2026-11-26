import type { Atlas, AtlasSlot } from './atlas';
import {
  COMPARE_MODE_CROSSFADE,
  COMPARE_MODE_WIPE,
  QUAD_KIND_BEZEL,
  QUAD_KIND_COMPARE,
  QUAD_KIND_PLACEHOLDER,
  QUAD_KIND_RING,
  QUAD_KIND_SNAPSHOT,
  buildCompositeShaderSource,
  buildGridShaderSource
} from './shaders';
import type { GpuRect } from './spatial-grid';

const FLOATS_PER_INSTANCE = 20;
const GRID_MINOR_WORLD_PX = 26;
const GRID_MAJOR_MULTIPLIER = 5;

export interface CameraViewState {
  readonly originX: number;
  readonly originY: number;
  readonly zoom: number;
}

/** Instanced WebGPU quad renderer drawing viewport grid, device bezels, screen snapshots, placeholders, rings, and split-wipe comparisons. */
export class CompositeRenderer {
  private instances = new Float32Array(FLOATS_PER_INSTANCE * 1024);
  private count = 0;
  private instanceBuffer: GPUBuffer;
  private readonly uniforms: GPUBuffer;
  private readonly uniformData = new Float32Array(28);
  private readonly gridPipeline: GPURenderPipeline;
  private readonly gridBindGroup: GPUBindGroup;
  private readonly pipeline: GPURenderPipeline;
  private readonly bindGroup: GPUBindGroup;
  private readonly sampler: GPUSampler;

  public backgroundColor: [number, number, number, number] = [0.118, 0.118, 0.118, 1];
  public gridMinorColor: [number, number, number, number] = [1, 1, 1, 0.02];
  public gridMajorColor: [number, number, number, number] = [1, 1, 1, 0.04];

  constructor(
    private readonly device: GPUDevice,
    private readonly context: GPUCanvasContext,
    private readonly format: GPUTextureFormat,
    private readonly atlas: Atlas,
    public placeholderColor: [number, number, number, number]
  ) {
    const gridBindGroupLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }
      ]
    });
    const gridModule = device.createShaderModule({
      label: 'blueprint grid shader',
      code: buildGridShaderSource()
    });
    this.gridPipeline = device.createRenderPipeline({
      label: 'blueprint grid pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [gridBindGroupLayout] }),
      vertex: { module: gridModule, entryPoint: 'gridVs', buffers: [] },
      fragment: {
        module: gridModule,
        entryPoint: 'gridFs',
        targets: [{ format: this.format }]
      },
      primitive: { topology: 'triangle-strip' }
    });
    const bindGroupLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: '2d-array' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} }
      ]
    });
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    const module = device.createShaderModule({
      label: 'blueprint composite shader',
      code: buildCompositeShaderSource()
    });
    this.pipeline = device.createRenderPipeline({
      label: 'blueprint composite pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] }),
      vertex: {
        module,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: FLOATS_PER_INSTANCE * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'float32x4' },
              { shaderLocation: 2, offset: 32, format: 'float32x4' },
              { shaderLocation: 3, offset: 48, format: 'float32x4' },
              { shaderLocation: 4, offset: 64, format: 'float32x4' }
            ]
          }
        ]
      },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [
          {
            format: this.format,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
            }
          }
        ]
      },
      primitive: { topology: 'triangle-strip' }
    });
    this.uniforms = device.createBuffer({
      size: this.uniformData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.gridBindGroup = device.createBindGroup({
      layout: gridBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this.uniforms } }]
    });
    this.bindGroup = device.createBindGroup({
      layout: bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.uniforms } },
        { binding: 1, resource: atlas.view },
        { binding: 2, resource: this.sampler }
      ]
    });
    this.instanceBuffer = this.createInstanceBuffer();
  }

  begin(): void {
    this.count = 0;
  }

  private pushInstance(): number {
    if ((this.count + 1) * FLOATS_PER_INSTANCE > this.instances.length) {
      const next = new Float32Array(this.instances.length * 2);
      next.set(this.instances);
      this.instances = next;
      this.instanceBuffer.destroy();
      this.instanceBuffer = this.createInstanceBuffer();
    }
    const offset = this.count * FLOATS_PER_INSTANCE;
    this.count += 1;
    return offset;
  }

  quad(rect: GpuRect, slot: AtlasSlot | null, cornerRadius = 0, clipRect: GpuRect = rect): void {
    const o = this.pushInstance();
    const data = this.instances;
    data[o] = rect.x;
    data[o + 1] = rect.y;
    data[o + 2] = rect.width;
    data[o + 3] = rect.height;
    if (slot) {
      this.atlas.touch(slot.layer);
      data[o + 4] = slot.x;
      data[o + 5] = slot.y;
      data[o + 6] = slot.x + slot.width;
      data[o + 7] = slot.y + slot.height;
      data[o + 8] = slot.layer;
      data[o + 9] = QUAD_KIND_SNAPSHOT;
    } else {
      data[o + 4] = 0;
      data[o + 5] = 0;
      data[o + 6] = 0;
      data[o + 7] = 0;
      data[o + 8] = 0;
      data[o + 9] = QUAD_KIND_PLACEHOLDER;
    }
    data[o + 10] = 0;
    data[o + 11] = 0;
    data[o + 12] = clipRect.x;
    data[o + 13] = clipRect.y;
    data[o + 14] = clipRect.width;
    data[o + 15] = clipRect.height;
    data[o + 16] = 1;
    data[o + 17] = 0;
    data[o + 18] = cornerRadius;
    data[o + 19] = 0;
  }

  compareQuad(
    rect: GpuRect,
    afterSlot: AtlasSlot,
    beforeSlot: AtlasSlot,
    mode: 'wipe' | 'crossfade',
    ratio: number,
    cornerRadius = 0,
    clipTopInset = 0
  ): void {
    const o = this.pushInstance();
    const data = this.instances;
    this.atlas.touch(afterSlot.layer);
    this.atlas.touch(beforeSlot.layer);
    data[o] = rect.x;
    data[o + 1] = rect.y;
    data[o + 2] = rect.width;
    data[o + 3] = rect.height;
    data[o + 4] = afterSlot.x;
    data[o + 5] = afterSlot.y;
    data[o + 6] = afterSlot.x + afterSlot.width;
    data[o + 7] = afterSlot.y + afterSlot.height;
    data[o + 8] = afterSlot.layer;
    data[o + 9] = QUAD_KIND_COMPARE;
    data[o + 10] = clipTopInset;
    data[o + 11] = beforeSlot.layer;
    data[o + 12] = beforeSlot.x;
    data[o + 13] = beforeSlot.y;
    data[o + 14] = beforeSlot.x + beforeSlot.width;
    data[o + 15] = beforeSlot.y + beforeSlot.height;
    data[o + 16] = ratio;
    data[o + 17] = mode === 'wipe' ? COMPARE_MODE_WIPE : COMPARE_MODE_CROSSFADE;
    data[o + 18] = cornerRadius;
    data[o + 19] = 2;
  }

  ring(rect: GpuRect, premulColor: readonly [number, number, number, number], width: number): void {
    const o = this.pushInstance();
    const data = this.instances;
    data[o] = rect.x;
    data[o + 1] = rect.y;
    data[o + 2] = rect.width;
    data[o + 3] = rect.height;
    data[o + 4] = premulColor[0];
    data[o + 5] = premulColor[1];
    data[o + 6] = premulColor[2];
    data[o + 7] = premulColor[3];
    data[o + 8] = 0;
    data[o + 9] = QUAD_KIND_RING;
    data[o + 10] = width;
    data[o + 11] = 0;
  }

  /** Queues a rounded device bezel or card frame behind screen snapshots. */
  bezel(
    rect: GpuRect,
    fillColor: [number, number, number, number],
    borderColor: [number, number, number, number],
    cornerRadius = 0,
    borderWidth = 0
  ): void {
    const o = this.pushInstance();
    const data = this.instances;
    data[o] = rect.x;
    data[o + 1] = rect.y;
    data[o + 2] = rect.width;
    data[o + 3] = rect.height;
    data[o + 4] = fillColor[0];
    data[o + 5] = fillColor[1];
    data[o + 6] = fillColor[2];
    data[o + 7] = fillColor[3];
    data[o + 8] = 0;
    data[o + 9] = QUAD_KIND_BEZEL;
    data[o + 10] = 0;
    data[o + 11] = 0;
    data[o + 12] = borderColor[0];
    data[o + 13] = borderColor[1];
    data[o + 14] = borderColor[2];
    data[o + 15] = borderColor[3];
    data[o + 16] = 0;
    data[o + 17] = 0;
    data[o + 18] = cornerRadius;
    data[o + 19] = borderWidth;
  }

  draw(camera: CameraViewState, cssWidth: number, cssHeight: number, dpr: number): void {
    if (cssWidth <= 0 || cssHeight <= 0) return;
    let minor = GRID_MINOR_WORLD_PX * camera.zoom;
    while (minor > 0 && minor < 12) minor *= 2;
    while (minor > 56) minor /= 2;
    if (!Number.isFinite(minor) || minor <= 0) minor = GRID_MINOR_WORLD_PX;
    const major = minor * GRID_MAJOR_MULTIPLIER;
    const viewX = -camera.originX * camera.zoom;
    const viewY = -camera.originY * camera.zoom;
    const gridOffsetX = Math.round((((viewX % major) + major) % major) * 100) / 100;
    const gridOffsetY = Math.round((((viewY % major) + major) % major) * 100) / 100;

    this.uniformData.set([
      cssWidth,
      cssHeight,
      camera.originX,
      camera.originY,
      camera.zoom,
      dpr,
      this.atlas.size,
      0,
      this.placeholderColor[0],
      this.placeholderColor[1],
      this.placeholderColor[2],
      this.placeholderColor[3],
      this.backgroundColor[0],
      this.backgroundColor[1],
      this.backgroundColor[2],
      this.backgroundColor[3],
      this.gridMinorColor[0],
      this.gridMinorColor[1],
      this.gridMinorColor[2],
      this.gridMinorColor[3],
      this.gridMajorColor[0],
      this.gridMajorColor[1],
      this.gridMajorColor[2],
      this.gridMajorColor[3],
      minor,
      major,
      gridOffsetX,
      gridOffsetY
    ]);
    this.device.queue.writeBuffer(this.uniforms, 0, this.uniformData);
    if (this.count > 0) {
      this.device.queue.writeBuffer(this.instanceBuffer, 0, this.instances, 0, this.count * FLOATS_PER_INSTANCE);
    }

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          clearValue: {
            r: this.backgroundColor[0],
            g: this.backgroundColor[1],
            b: this.backgroundColor[2],
            a: 1
          },
          loadOp: 'clear',
          storeOp: 'store'
        }
      ]
    });
    pass.setPipeline(this.gridPipeline);
    pass.setBindGroup(0, this.gridBindGroup);
    pass.draw(4, 1, 0, 0);
    if (this.count > 0) {
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, this.bindGroup);
      pass.setVertexBuffer(0, this.instanceBuffer);
      pass.draw(4, this.count, 0, 0);
    }
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  destroy(): void {
    this.instanceBuffer.destroy();
    this.uniforms.destroy();
  }

  private createInstanceBuffer(): GPUBuffer {
    return this.device.createBuffer({
      label: 'blueprint gpu instances',
      size: this.instances.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    });
  }
}
