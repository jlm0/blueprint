import type { CanvasProjectBundle, ReusableKind } from '../core/types';
import { el } from './dom';
import type { PrototypeShadowSurface } from './shadow-surface';

// Previews keep their natural size and scale down only when the column is narrower, so pages never scroll sideways.
const previewFitObserver = new ResizeObserver(entries => {
  for (const entry of entries) scalePreview(entry.target as HTMLElement);
});

export function createPreviewFit(frame: HTMLElement): HTMLElement {
  const host = el('div', 'bp-chrome-preview-fit');
  host.append(frame);
  return host;
}

export function fitPreviewFrame(frame: HTMLElement, size: { width: number; height: number }): void {
  frame.style.width = `${size.width}px`;
  frame.style.height = `${size.height}px`;
  const host = frame.parentElement;
  if (!host) return;
  host.dataset.previewWidth = String(size.width);
  host.dataset.previewHeight = String(size.height);
  host.style.width = `${size.width}px`;
  scalePreview(host);
  previewFitObserver.observe(host);
}

function scalePreview(host: HTMLElement): void {
  const width = Number(host.dataset.previewWidth);
  const height = Number(host.dataset.previewHeight);
  const frame = host.firstElementChild;
  if (!(frame instanceof HTMLElement) || !width || !height || host.clientWidth === 0) return;
  const scale = Math.min(1, host.clientWidth / width);
  frame.style.transform = scale < 1 ? `scale(${scale})` : '';
  host.style.height = `${Math.ceil(height * scale)}px`;
}

/** Measures intrinsic rendered size directly from a mounted Shadow DOM specimen without spawning a probe iframe. */
export function measureShadowSpecimenSize(
  surface: PrototypeShadowSurface,
  fallbackWidth: number,
  kind: ReusableKind,
  options?: { explicitWidth?: boolean }
): { width: number; height: number } {
  const { shadow, root, body, host } = surface;
  const previousWidth = host.style.width;
  const previousHeight = host.style.height;
  const previousTransform = host.style.transform;
  host.style.width = `${fallbackWidth}px`;
  host.style.height = 'auto';
  host.style.transform = '';
  try {
    const rootRect = root.getBoundingClientRect();
    if (kind === 'component') {
      const firstEl = body.firstElementChild as HTMLElement | null;
      const rect = firstEl?.getBoundingClientRect();
      const intrinsic = rect && rect.width < fallbackWidth - 48 ? Math.ceil(rect.width) + 24 : fallbackWidth;
      const measuredHeight = Math.max(rect ? Math.ceil(rect.bottom - rootRect.top) + 12 : 0, root.scrollHeight);
      return {
        width: options?.explicitWidth ? fallbackWidth : Math.max(160, intrinsic),
        height: Math.min(1600, Math.max(48, measuredHeight))
      };
    }
    const control = shadow.querySelector<HTMLElement>('[data-blueprint-primitive]') ?? body;
    const rect = control.getBoundingClientRect();
    const fillsCell = rect.width <= 0 || rect.width >= fallbackWidth - 25;
    let extent = 0;
    for (const node of [control, ...control.querySelectorAll('*')]) {
      extent = Math.max(extent, node.getBoundingClientRect().right - rootRect.left);
    }
    const overflow = root.scrollWidth > fallbackWidth ? root.scrollWidth : 0;
    const measuredWidth = fillsCell
      ? Math.max(fallbackWidth, root.scrollWidth)
      : Math.max(Math.ceil(extent) + 12, overflow);
    const measuredHeight = Math.max(Math.ceil(rect.height) + 24, root.scrollHeight, 88);
    return {
      width: options?.explicitWidth
        ? fallbackWidth
        : Math.min(Math.max(520, fallbackWidth), Math.max(48, measuredWidth)),
      height: Math.min(800, Math.max(40, measuredHeight))
    };
  } finally {
    host.style.width = previousWidth;
    host.style.height = previousHeight;
    host.style.transform = previousTransform;
  }
}

export function componentPreviewWidth(bundle: CanvasProjectBundle, componentId: string): number {
  const users = new Set([componentId]);
  for (const component of bundle.components.components) {
    if (component.uses.some(use => use.kind === 'component' && use.id === componentId)) users.add(component.id);
  }
  const presets = new Map(bundle.manifest.framePresets.map(preset => [preset.id, preset]));
  const widths = bundle.screens.screens
    .filter(screen => screen.sections.some(section => section.uses.some(use => use.kind === 'component' && users.has(use.id))))
    .flatMap(screen => {
      const preset = presets.get(screen.framePresetId);
      return preset ? [Math.min(preset.width, 1120)] : [];
    });
  return widths.length > 0 ? Math.min(...widths) : 640;
}
