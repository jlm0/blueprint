// WebGPU + WICG HTML-in-Canvas ambient declarations (zero external type packages required).

interface GPUTextureView {}

interface GPUTexture {
  createView(descriptor?: { dimension?: '2d' | '2d-array' }): GPUTextureView;
  destroy(): void;
}

interface GPUBuffer {
  destroy(): void;
}

interface GPUBindGroup {}
interface GPUBindGroupLayout {}
interface GPUPipelineLayout {}
interface GPUShaderModule {}
interface GPUSampler {}
interface GPURenderPipeline {}

type GPUTextureFormat = 'bgra8unorm' | 'rgba8unorm' | string;

interface GPUOrigin3DDict {
  x?: number;
  y?: number;
  z?: number;
}

type GPUExtent3DStrict = readonly [number, number, number?] | { width: number; height?: number; depthOrArrayLayers?: number };

interface GPUTextureDescriptor {
  label?: string;
  size: GPUExtent3DStrict;
  format: GPUTextureFormat;
  usage: number;
}

interface GPUBufferDescriptor {
  label?: string;
  size: number;
  usage: number;
}

interface GPUBindGroupLayoutEntry {
  binding: number;
  visibility: number;
  buffer?: object;
  texture?: { viewDimension?: '2d' | '2d-array' };
  sampler?: object;
}

interface GPUBindGroupEntry {
  binding: number;
  resource: GPUBuffer | { buffer: GPUBuffer } | GPUTextureView | GPUSampler;
}

interface GPURenderPassColorAttachment {
  view: GPUTextureView;
  clearValue?: { r: number; g: number; b: number; a: number };
  loadOp: 'clear' | 'load';
  storeOp: 'store' | 'discard';
}

interface GPURenderPassEncoder {
  setPipeline(pipeline: GPURenderPipeline): void;
  setBindGroup(index: number, bindGroup: GPUBindGroup): void;
  setVertexBuffer(slot: number, buffer: GPUBuffer): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  end(): void;
}

interface GPUCommandBuffer {}

interface GPUCommandEncoder {
  copyTextureToTexture(
    source: { texture: GPUTexture; origin?: GPUOrigin3DDict },
    destination: { texture: GPUTexture; origin?: GPUOrigin3DDict },
    copySize: GPUExtent3DStrict
  ): void;
  beginRenderPass(descriptor: { colorAttachments: GPURenderPassColorAttachment[] }): GPURenderPassEncoder;
  finish(): GPUCommandBuffer;
}

interface GPURenderPipelineDescriptor {
  label?: string;
  layout: GPUPipelineLayout;
  vertex: {
    module: GPUShaderModule;
    entryPoint: string;
    buffers: Array<{
      arrayStride: number;
      stepMode: 'vertex' | 'instance';
      attributes: Array<{ shaderLocation: number; offset: number; format: string }>;
    }>;
  };
  fragment: {
    module: GPUShaderModule;
    entryPoint: string;
    targets: Array<{
      format: GPUTextureFormat;
      blend?: {
        color: { srcFactor: string; dstFactor: string };
        alpha: { srcFactor: string; dstFactor: string };
      };
    }>;
  };
  primitive: { topology: string };
}

interface GPUDeviceLostInfo {
  readonly reason: 'unknown' | 'destroyed';
  readonly message: string;
}

interface GPUDrawElementImageSource {
  source: Element;
  sourceX?: number;
  sourceY?: number;
  sourceWidth?: number;
  sourceHeight?: number;
}

interface GPUDrawElementImageDestination {
  texture: GPUTexture;
  origin?: GPUOrigin3DDict;
  size?: GPUExtent3DStrict;
  colorSpace?: PredefinedColorSpace;
  premultipliedAlpha?: boolean;
}

interface GPUQueue {
  submit(commandBuffers: readonly GPUCommandBuffer[]): void;
  writeBuffer(buffer: GPUBuffer, bufferOffset: number, data: ArrayBufferView, dataOffset?: number, size?: number): void;
  drawElementImageToTexture?: (
    source: GPUDrawElementImageSource,
    destination: GPUDrawElementImageDestination
  ) => void;
}

interface GPUDevice {
  readonly limits: {
    readonly maxTextureDimension2D: number;
    readonly maxTextureArrayLayers: number;
  };
  readonly queue: GPUQueue;
  readonly lost: Promise<GPUDeviceLostInfo>;
  createTexture(descriptor: GPUTextureDescriptor): GPUTexture;
  createBuffer(descriptor: GPUBufferDescriptor): GPUBuffer;
  createSampler(descriptor?: { magFilter?: string; minFilter?: string }): GPUSampler;
  createShaderModule(descriptor: { label?: string; code: string }): GPUShaderModule;
  createBindGroupLayout(descriptor: { entries: GPUBindGroupLayoutEntry[] }): GPUBindGroupLayout;
  createPipelineLayout(descriptor: { bindGroupLayouts: GPUBindGroupLayout[] }): GPUPipelineLayout;
  createBindGroup(descriptor: { layout: GPUBindGroupLayout; entries: GPUBindGroupEntry[] }): GPUBindGroup;
  createRenderPipeline(descriptor: GPURenderPipelineDescriptor): GPURenderPipeline;
  createCommandEncoder(descriptor?: { label?: string }): GPUCommandEncoder;
  destroy(): void;
}

interface GPUAdapter {
  requestDevice(): Promise<GPUDevice>;
}

interface GPUCanvasContext {
  configure(configuration: { device: GPUDevice; format: GPUTextureFormat; alphaMode?: 'opaque' | 'premultiplied' }): void;
  getCurrentTexture(): GPUTexture;
}

interface GPU {
  requestAdapter(options?: { powerPreference?: 'low-power' | 'high-performance' }): Promise<GPUAdapter | null>;
  getPreferredCanvasFormat(): GPUTextureFormat;
}

interface Navigator {
  readonly gpu?: GPU;
}

declare var GPUTextureUsage: {
  readonly COPY_SRC: number;
  readonly COPY_DST: number;
  readonly TEXTURE_BINDING: number;
  readonly RENDER_ATTACHMENT: number;
};

declare var GPUBufferUsage: {
  readonly VERTEX: number;
  readonly UNIFORM: number;
  readonly COPY_DST: number;
};

declare var GPUShaderStage: {
  readonly VERTEX: number;
  readonly FRAGMENT: number;
};

interface CanvasPaintEvent extends Event {
  readonly changedElements: readonly Element[];
}

interface UpdateElementGeometryOptions {
  preserveHitTestOrder?: boolean;
  canvasClip?: DOMRectInit;
  canvasTransform?: DOMMatrixInit;
}

interface HTMLCanvasElement {
  content?: 'fallback' | 'drawable';
  onpaint: ((this: HTMLCanvasElement, event: CanvasPaintEvent) => void) | null;
  requestPaint?: () => void;
  updateElementGeometry?: (element: Element, options?: UpdateElementGeometryOptions) => void;
  clearElementGeometry?: (element: Element) => void;
  getElementTransform?: (element: Element, drawTransform?: DOMMatrix) => DOMMatrix;
  getElementImageDefaultSize?: (element: Element) => { width: number; height: number };
  getContext(contextId: 'webgpu'): GPUCanvasContext | null;
}

interface ResizeObserverEntry {
  readonly devicePixelContentBoxSize?: ReadonlyArray<{ inlineSize: number; blockSize: number }>;
}
