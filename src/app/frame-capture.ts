import { toBlob } from 'html-to-image';
import { renderFrameThumbnail } from './frame-thumbnails';
import { checkIcon, failIcon } from './icons';

const TOO_LARGE_FOR_BROWSER = 'Too large for the browser. Ask your agent to capture it.';

class FrameCaptureError extends Error {}

export function wireFrameCapture(options: {
  screenEl: HTMLElement;
  shot: HTMLButtonElement;
  save: HTMLButtonElement;
  screenId: string;
  captureServed?: () => Promise<Blob | undefined>;
  captureDocument?: () => string | undefined;
}): void {
  const capture = async (): Promise<Blob> => {
    const served = await options.captureServed?.();
    if (served) return served;
    const html = options.captureDocument?.();
    const blob = html
      ? await captureCanonicalPrototype(options.screenEl, html)
      : await toBlob(options.screenEl, {
          pixelRatio: 2,
          style: {
            boxShadow: 'none'
          }
        });
    if (!blob) {
      throw new Error('Screen capture returned an empty image.');
    }
    return blob;
  };

  options.shot.addEventListener('click', async () => {
    if (options.shot.classList.contains('busy')) {
      return;
    }
    options.shot.classList.add('busy');
    const blobPromise = capture();
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
      flashCaptureButton(options.shot, 'done', 'Copied');
    } catch {
      let failure: unknown;
      const blob = await blobPromise.catch((error: unknown) => {
        failure = error;
        return null;
      });
      if (blob) {
        downloadBlob(blob, options.screenId);
        flashCaptureButton(options.shot, 'done', 'Saved');
      } else {
        flashCaptureButton(options.shot, 'fail', failureLabel(failure));
      }
    }
  });

  options.save.addEventListener('click', async () => {
    if (options.save.classList.contains('busy')) {
      return;
    }
    options.save.classList.add('busy');
    let failure: unknown;
    const blob = await capture().catch((error: unknown) => {
      failure = error;
      return null;
    });
    if (blob) {
      downloadBlob(blob, options.screenId);
      flashCaptureButton(options.save, 'done', 'Saved');
    } else {
      flashCaptureButton(options.save, 'fail', failureLabel(failure));
    }
  });
}

function failureLabel(error: unknown): string {
  return error instanceof FrameCaptureError ? error.message : 'Failed';
}

/** html-to-image cannot read the opaque iframe of a canvas frame and blocks the tab on a large document, so a copy renders a frame image and fails over its limit. */
async function captureCanonicalPrototype(screenEl: HTMLElement, html: string): Promise<Blob> {
  const width = screenEl.clientWidth;
  const height = screenEl.clientHeight;
  if (width <= 0 || height <= 0) {
    throw new Error('Screen capture requires a visible frame with non-zero dimensions.');
  }
  const blob = await renderFrameThumbnail(html, width, height, 2);
  if (!blob) throw new FrameCaptureError(TOO_LARGE_FOR_BROWSER);
  return blob;
}

function downloadBlob(blob: Blob, id: string): void {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = `${id}.png`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

const captureButtonResets = new WeakMap<HTMLButtonElement, () => void>();
const DONE_FLASH_MS = 1600;
const FAIL_FLASH_MS = 4000;

function flashCaptureButton(button: HTMLButtonElement, result: 'done' | 'fail', label: string): void {
  captureButtonResets.get(button)?.();
  const icon = button.innerHTML;
  const title = button.getAttribute('aria-label') ?? '';
  button.classList.remove('busy');
  button.classList.add(result);
  button.innerHTML = `${result === 'done' ? checkIcon() : failIcon()}<span class="bp-chrome-frame-tool-label" role="status">${label}</span>`;
  button.setAttribute('aria-label', label);
  const reset = (): void => {
    window.clearTimeout(timer);
    captureButtonResets.delete(button);
    button.classList.remove(result);
    button.innerHTML = icon;
    button.setAttribute('aria-label', title);
  };
  const timer = window.setTimeout(reset, result === 'fail' ? FAIL_FLASH_MS : DONE_FLASH_MS);
  captureButtonResets.set(button, reset);
}
