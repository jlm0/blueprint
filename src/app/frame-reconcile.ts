import type { CanvasProjectBundle } from '../core/types';
import { type PrototypeReviewSelectionRequest, createCompileSession } from '../prototype/compiler';
import { annotateMountedHost } from './canvas-annotations';
import { frameMounterByRoot, waitForPrototypeFrames } from './boards';
import { renderCanvasAnnotations } from './canvas-annotations';
import { activeBoardId, activeScreenPage, boardState, focusedReviewIsRequested, project } from './canvas-state';
import { gpuBackend } from './chrome';
import { type ScreenFrame, compileScreenShadow, rememberFrameThumbnail, slotScreenFrame } from './frame-host';
import { yieldToMain } from './frame-mounting';
import { changedFrameOutputs } from './frame-output-client';
import { framesInChangeScope } from './frame-output-service';
import { invalidateBoundaryRegions } from './frame-overlay';
import { changedBundlePaths, rebuildScope } from './frame-rebuild';
import { declaredFrameUses, prototypeUsesByHost } from './frame-uses';
import { frameViewBySlot } from './frame-viewer';
import { createPrototypeFrame } from './prototype-frame';
import { refreshCanvasReviewState } from './review-state';
import { layoutScreenFrames, liveFrameKey } from './screen-layout';
import { applyShadowSurfaceContent } from './shadow-surface';
import { createTokenIndex } from './tokens';

const RECONCILE_SLICE_MS = 16;

function keepFrame(frame: ScreenFrame, slot: HTMLElement): void {
  frame.source.bundle = project;
  rememberFrameThumbnail(frame);
  const view = frameViewBySlot.get(slot);
  if (view) view.bundle = project;
  frame.onBundleChanged?.(project);
}

function savedRecordsChanged(previous: CanvasProjectBundle, next: CanvasProjectBundle): boolean {
  return (previous.explorations !== next.explorations || previous.history !== next.history)
    && JSON.stringify([previous.explorations, previous.history]) !== JSON.stringify([next.explorations, next.history]);
}

/** A live event can name an older write or a directory, so this function compares the two bundles and ignores the paths of the event. */
export async function reconcileScreenFrames(previousBundle: CanvasProjectBundle): Promise<boolean> {
  if (focusedReviewIsRequested()) return false;
  const state = boardState.get('screens');
  if (!state) return true;
  if (savedRecordsChanged(previousBundle, project)) return false;
  const oldFrames = new Map(
    [...state.root.querySelectorAll<HTMLElement>('.frame-slot[data-live-frame-key]')]
      .map(frame => [frame.dataset.liveFrameKey ?? '', frame] as const)
  );
  const changedPaths = changedBundlePaths(previousBundle, project);
  const scope = rebuildScope(changedPaths, previousBundle, project);
  const tokensChanged = changedPaths.includes('tokens.json');
  if (!scope || (!scope.all && !tokensChanged && scope.screenIds.size === 0 && scope.boundaryIds.size === 0)) return false;
  const everyScreen = scope.all || tokensChanged || scope.boundaryIds.size > 0;
  const params = new URLSearchParams(location.search);
  const request: PrototypeReviewSelectionRequest = {
    state: params.get('state') ?? undefined,
    viewport: params.get('viewport') ?? undefined
  };
  const pageFilter = request.state || request.viewport ? undefined : (activeScreenPage ?? undefined);
  const layouts = layoutScreenFrames(project, request, pageFilter).filter(layout => everyScreen || scope.screenIds.has(layout.screen.id));
  const nextKeys = layouts.map(layout => liveFrameKey(layout.screen.id, layout.preset.id, layout.prototypeSelection));
  if (nextKeys.some(key => !oldFrames.has(key))) return false;
  const currentKeys = [...oldFrames.entries()]
    .filter(([, frame]) => everyScreen || scope.screenIds.has(frame.querySelector<HTMLElement>('.frame')?.dataset.screenId ?? ''))
    .map(([key]) => key);
  if (currentKeys.length !== nextKeys.length) return false;

  const mounter = frameMounterByRoot.get(state.root);
  if (!mounter) return false;
  const targets = layouts.flatMap(layout => {
    const key = liveFrameKey(layout.screen.id, layout.preset.id, layout.prototypeSelection);
    const previous = oldFrames.get(key);
    const frame = previous && slotScreenFrame(previous);
    return frame ? [{ key, screenId: frame.source.screen.id, state: frame.source.selection.state, preset: frame.source.preset }] : [];
  });
  const changed = (await changedFrameOutputs(previousBundle, project, targets))?.changed
    ?? new Set(framesInChangeScope(previousBundle, project, targets, false).map(target => target.key));
  if ([...oldFrames.values()].some(slot => !slot.isConnected)) return false;
  const tokenIndex = createTokenIndex(project);
  const compileSession = createCompileSession();
  const release = mounter.hold();
  try {
    const swaps: Promise<void>[] = [];
    let sliceStart = performance.now();
    for (const layout of layouts) {
      if (performance.now() - sliceStart > RECONCILE_SLICE_MS) {
        await yieldToMain();
        sliceStart = performance.now();
      }
      const key = liveFrameKey(layout.screen.id, layout.preset.id, layout.prototypeSelection);
      const previous = oldFrames.get(key);
      if (!previous) continue;
      const replaced = slotScreenFrame(previous);
      if (replaced && !replaced.failed && !changed.has(key)) {
        keepFrame(replaced, previous);
        continue;
      }

      const canUpdateInPlace = Boolean(
        replaced?.mounted
        && replaced.surface
        && !replaced.failed
        && layout.prototypeSelection
        && !layout.selectionError
        && replaced.source.preset.width === layout.preset.width
        && replaced.source.preset.height === layout.preset.height
        && replaced.source.preset.type === layout.preset.type
      );
      if (canUpdateInPlace && replaced?.surface && layout.prototypeSelection) {
        let updatedInPlace = false;
        try {
          const nextSource = {
            bundle: project,
            screen: layout.screen,
            preset: layout.preset,
            selection: layout.prototypeSelection
          };
          const compiled = compileScreenShadow(nextSource, compileSession);
          const surface = replaced.surface;
          replaced.source = nextSource;
          replaced.bytes = compiled.css.length + compiled.tokenCss.length + compiled.bodyHtml.length;
          const declared = declaredFrameUses(project, layout.screen);
          prototypeUsesByHost.set(replaced.host, {
            targetBoundaryId: compiled.targetBoundaryId,
            usedBoundaryIds: new Set(compiled.observedUses.map(use => use.targetBoundaryId)),
            sectionBoundaryIds: declared.sectionBoundaryIds
          });
          const view = frameViewBySlot.get(previous);
          if (view) {
            view.bundle = project;
            view.screen = layout.screen;
            view.preset = layout.preset;
          }
          surface.host.dataset.liveApplyCount = String((Number(surface.host.dataset.liveApplyCount ?? '0') || 0) + 1);
          const ready = applyShadowSurfaceContent(surface, compiled);
          previous.classList.add('bp-chrome-live-frame-updating');
          previous.setAttribute('aria-busy', 'true');
          swaps.push(ready.then(() => {
            previous.classList.remove('bp-chrome-live-frame-updating');
            previous.removeAttribute('aria-busy');
            if (!replaced.host.isConnected) return;
            invalidateBoundaryRegions(replaced.host);
            replaced.onBundleChanged?.(project);
            annotateMountedHost(replaced.host);
            gpuBackend?.markDirty(replaced.host);
            const frameEl = previous.querySelector<HTMLElement>('.frame');
            if (frameEl) {
              frameEl.classList.remove('bp-chrome-live-reveal');
              void frameEl.offsetWidth;
              frameEl.classList.add('bp-chrome-live-reveal');
            }
          }));
          updatedInPlace = true;
        } catch {
          updatedInPlace = false;
        }
        if (updatedInPlace) continue;
      }

      const next = createPrototypeFrame(project, tokenIndex, layout, mounter, compileSession);
      if (!replaced?.mounted) {
        if (replaced) mounter.remove(replaced);
        previous.replaceWith(next);
        continue;
      }
      previous.classList.add('bp-chrome-live-frame-updating');
      previous.setAttribute('aria-busy', 'true');
      next.style.visibility = 'hidden';
      state.root.append(next);
      if (performance.now() - sliceStart > RECONCILE_SLICE_MS) await yieldToMain();
      slotScreenFrame(next)?.mount();
      swaps.push(waitForPrototypeFrames(next).then(() => {
        next.style.removeProperty('visibility');
        next.classList.add('bp-chrome-live-frame-enter');
        mounter.remove(replaced);
        previous.replaceWith(next);
      }));
      await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    }
    await Promise.all(swaps);
    if (!everyScreen) {
      for (const [key, slot] of oldFrames) {
        const frame = nextKeys.includes(key) ? undefined : slotScreenFrame(slot);
        if (frame) keepFrame(frame, slot);
      }
    }
  } finally {
    release();
  }
  if (activeBoardId === 'screens') {
    refreshCanvasReviewState('screens');
    renderCanvasAnnotations();
  }
  return true;
}
