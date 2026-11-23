export type RendererModePreference = 'auto' | 'gpu' | 'dom';

export interface GpuCanvasCapability {
  readonly supported: boolean;
  readonly preference: RendererModePreference;
  readonly reason: string;
}

/** Reads `?renderer=gpu|dom` override from a search string. */
export function rendererPreferenceFromSearch(search: string): RendererModePreference {
  const value = new URLSearchParams(search).get('renderer');
  if (value === 'gpu' || value === 'dom') return value;
  return 'auto';
}

/** Detects secure context, WebGPU, and HTML-in-Canvas APIs (`content="drawable"`, `requestPaint`, `drawElementImageToTexture`). */
export function detectGpuCanvasSupport(search: string = typeof location === 'object' ? location.search : ''): GpuCanvasCapability {
  const preference = rendererPreferenceFromSearch(search);
  if (preference === 'dom') {
    return { supported: false, preference, reason: 'forced-dom' };
  }
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { supported: false, preference, reason: 'no-window' };
  }
  if (!window.isSecureContext) {
    return { supported: false, preference, reason: 'insecure-context' };
  }
  if (!('gpu' in navigator) || !navigator.gpu) {
    return { supported: false, preference, reason: 'no-webgpu' };
  }
  if (typeof HTMLCanvasElement === 'undefined') {
    return { supported: false, preference, reason: 'no-canvas' };
  }
  const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
  if (!('requestPaint' in proto) || !('content' in proto)) {
    return { supported: false, preference, reason: 'no-html-in-canvas-canvas' };
  }
  const queueGlobal = (globalThis as { GPUQueue?: { prototype?: object } }).GPUQueue;
  if (!queueGlobal?.prototype || !('drawElementImageToTexture' in queueGlobal.prototype)) {
    return { supported: false, preference, reason: 'no-draw-element-image' };
  }
  return { supported: true, preference, reason: 'ready' };
}
