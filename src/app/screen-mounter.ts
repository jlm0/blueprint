import { frameMounterByRoot } from './boards';
import { canvas, gpuBackend, viewport } from './chrome';
import { DEFAULT_FRAME_MOUNT_POLICY, type FrameMounter, createFrameMounter } from './frame-mounting';

const GPU_FRAME_MOUNT_POLICY = {
  nearMargin: 1200,
  farMargin: Number.POSITIVE_INFINITY,
  maxFrames: 1024,
  maxBytes: 512 * 1024 * 1024
};

/** Creates a shared viewport-aware virtualized FrameMounter bound to canvas view updates. */
export function createScreenFrameMounter(root: HTMLElement): FrameMounter {
  const schedule = (): void => mounter.schedule();
  let stopViewChanges = (): void => undefined;
  let stopGpuMode = (): void => undefined;
  const mounter = createFrameMounter({
    view: () => canvas.view,
    viewport: () => ({ width: viewport.clientWidth || window.innerWidth, height: viewport.clientHeight || window.innerHeight }),
    state: () => !root.isConnected ? 'disposed' : root.hidden || viewport.hidden ? 'hidden' : canvas.gesturing() ? 'paused' : 'active',
    policy: () => (gpuBackend?.mode === 'webgpu' ? GPU_FRAME_MOUNT_POLICY : DEFAULT_FRAME_MOUNT_POLICY),
    batchBudgetMs: 6,
    onDisposed: () => {
      stopViewChanges();
      stopGpuMode();
      window.removeEventListener('resize', schedule);
    }
  });
  stopViewChanges = canvas.onViewSettled(() => {
    if (!canvas.gesturing()) mounter.schedule();
    else if (gpuBackend?.mode !== 'webgpu') mounter.mountOne();
  });
  stopGpuMode = gpuBackend?.onModeChange(() => mounter.schedule()) ?? (() => undefined);
  window.addEventListener('resize', schedule);
  // A new board fits its view in the next animation frame, so the first batch waits for that view.
  const releaseFit = mounter.hold();
  requestAnimationFrame(releaseFit);
  window.setTimeout(releaseFit, 50);
  if (gpuBackend?.initializing) {
    const releaseGpu = mounter.hold();
    void gpuBackend.whenInitialized().then(releaseGpu);
    window.setTimeout(releaseGpu, 150);
  }
  frameMounterByRoot.set(root, mounter);
  return mounter;
}
