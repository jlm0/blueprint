import { frameMounterByRoot } from './boards';
import { canvas, gpuBackend, viewport } from './chrome';
import { DEFAULT_FRAME_MOUNT_POLICY, type FrameMounter, createFrameMounter } from './frame-mounting';

const GPU_FRAME_MOUNT_POLICY = {
  nearMargin: 1200,
  farMargin: 3600,
  maxFrames: 512,
  maxBytes: 128 * 1024 * 1024
};

/** Creates a shared viewport-aware virtualized FrameMounter bound to canvas view updates. */
export function createScreenFrameMounter(root: HTMLElement): FrameMounter {
  const schedule = (): void => mounter.schedule();
  let stopViewChanges = (): void => undefined;
  const mounter = createFrameMounter({
    view: () => canvas.view,
    viewport: () => ({ width: viewport.clientWidth || window.innerWidth, height: viewport.clientHeight || window.innerHeight }),
    state: () => !root.isConnected ? 'disposed' : root.hidden || viewport.hidden ? 'hidden' : canvas.gesturing() ? 'paused' : 'active',
    policy: () => (gpuBackend?.mode === 'webgpu' ? GPU_FRAME_MOUNT_POLICY : DEFAULT_FRAME_MOUNT_POLICY),
    onDisposed: () => {
      stopViewChanges();
      window.removeEventListener('resize', schedule);
    }
  });
  stopViewChanges = canvas.onViewSettled(() => canvas.gesturing() ? mounter.mountOne() : mounter.schedule());
  window.addEventListener('resize', schedule);
  // A new board fits its view in the next animation frame, so the first batch waits for that view.
  const release = mounter.hold();
  requestAnimationFrame(() => window.setTimeout(release));
  window.setTimeout(release, 100);
  frameMounterByRoot.set(root, mounter);
  return mounter;
}
