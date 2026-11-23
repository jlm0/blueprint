import { type PrototypeReviewSelectionRequest, createCompileSession } from '../prototype/compiler';
import type { CanvasController } from './canvas-controller';
import { type BoardContext, type BoardMount, activeScreenPage } from './canvas-state';
import { el } from './dom';
import { mountExplorationScreens, mountHistoryScreens } from './focused-review';
import { createPrototypeFrame } from './prototype-frame';
import { frameExtentHeight, layoutScreenFrames } from './screen-layout';
import { createScreenFrameMounter } from './screen-mounter';
import { createTokenIndex } from './tokens';

export function mountScreens({ root, canvas: boardCanvas, project: bundle }: BoardContext): BoardMount {
  const params = new URLSearchParams(location.search);
  if (params.has('exploration')) {
    return mountExplorationScreens(root, boardCanvas, bundle, params.get('exploration') ?? '');
  }
  if (params.has('history')) {
    return mountHistoryScreens(root, boardCanvas, bundle, params.get('history') ?? '', {
      state: params.get('state') ?? undefined,
      viewport: params.get('viewport') ?? undefined
    });
  }
  const request: PrototypeReviewSelectionRequest = {
    state: params.get('state') ?? undefined,
    viewport: params.get('viewport') ?? undefined
  };
  // Pages filter the board view only; deep links (state/viewport) always
  // resolve their frames regardless of the active page.
  const pageFilter = request.state || request.viewport ? undefined : (activeScreenPage ?? undefined);
  const frameLayouts = layoutScreenFrames(bundle, request, pageFilter);
  const fallbackWidth = frameLayouts.length > 0 ? Math.max(393, ...frameLayouts.map(layout => layout.preset.width)) : 1440;
  const fallbackHeight = frameLayouts.length > 0
    ? Math.max(852, ...frameLayouts.map(layout => frameExtentHeight(layout.preset)))
    : 900;
  const configure = (): CanvasController =>
    boardCanvas.configure({
      minScale: 0.04,
      maxScale: 16,
      readableScale: 0.55,
      fallbackWidth,
      fallbackHeight
    });
  const controller = configure();
  const tokenIndex = createTokenIndex(bundle);
  const mounter = createScreenFrameMounter(root);
  const session = createCompileSession();
  frameLayouts.forEach(layout => {
    if (layout.pageLabel) {
      const label = el('div', 'screen-page-label bp-chrome-world-label', layout.pageLabel.text);
      label.style.left = `${layout.pageLabel.x}px`;
      label.style.top = `${layout.pageLabel.y}px`;
      root.append(label);
    }
    root.append(createPrototypeFrame(bundle, tokenIndex, layout, mounter, session));
  });

  return {
    configure,
    fit: () => controller.fitTo([...root.querySelectorAll<HTMLElement>('.frame-slot')])
  };
}
