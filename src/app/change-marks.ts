import type { CanvasProjectBundle } from '../core/types';
import {
  type CompileSession,
  type CompiledPrototypeShadow,
  compilePrototypeShadow,
  createCompileSession
} from '../prototype/compiler';
import type { BoundaryExtent } from './boundary-extent';
import { canvas, viewport } from './chrome';
import { el } from './dom';
import { type DocumentDiff, UNKNOWN_DIFF, diffPrototypeShadows } from './element-diff';
import { slotScreenFrame } from './frame-host';
import { yieldToMain } from './frame-mounting';
import { type FrameOutputTarget, frameTargetIn } from './frame-output';
import { changedFrameOutputs } from './frame-output-client';
import { framesInChangeScope } from './frame-output-service';

type ChangeMarksState = 'pending' | 'settled';

interface ChangeMarks {
  root: HTMLElement;
  before: CanvasProjectBundle;
  after: CanvasProjectBundle;
  showOutlines: boolean;
  report: (state: ChangeMarksState) => void;
  compared: Set<string>;
  changed: Set<string>;
  /** The element diff cannot read what changed in these frames, so its answer cannot clear the mark. */
  unconfirmable: Set<string>;
  outlines: Map<string, BoundaryExtent[]>;
  beforeShadows: Map<string, CompiledPrototypeShadow>;
  beforeSession: CompileSession;
  afterSession: CompileSession;
  comparing: number;
  queue: FrameOutputTarget[];
  draining: boolean;
}

let marks: ChangeMarks | undefined;
let watchingView = false;

/** Returns the `FrameOutputTarget` represented by a `.frame-slot` on the screens board. */
export function changeMarkTargetForSlot(slot: HTMLElement): FrameOutputTarget | undefined {
  return frameTarget(slot);
}

/** Returns true when `key` is currently flagged as changed in the active change marks session. */
export function isFrameMarkedChanged(key: string): boolean {
  return Boolean(marks?.changed.has(key));
}

function frameTarget(slot: HTMLElement): FrameOutputTarget | undefined {
  const frame = slotScreenFrame(slot);
  const key = slot.dataset.liveFrameKey;
  return frame && key ? { key, screenId: frame.source.screen.id, state: frame.source.selection.state, preset: frame.source.preset } : undefined;
}

function drawOutlines(host: HTMLElement, outlines: readonly BoundaryExtent[]): void {
  const layer = el('div', 'bp-chrome-change-layer');
  layer.setAttribute('aria-hidden', 'true');
  for (const outline of outlines) {
    const box = el('div', 'bp-chrome-change-box');
    box.style.left = `${outline.left}px`;
    box.style.top = `${outline.top}px`;
    box.style.width = `${outline.right - outline.left}px`;
    box.style.height = `${outline.bottom - outline.top}px`;
    layer.append(box);
  }
  host.append(layer);
}

function report(current: ChangeMarks): void {
  current.report(current.comparing > 0 || current.draining ? 'pending' : 'settled');
}

function watchView(): void {
  if (watchingView) return;
  watchingView = true;
  const wake = (): void => {
    if (marks) void drainDiffQueue(marks);
  };
  canvas.onViewSettled(wake);
  window.addEventListener('resize', wake);
}

function slotInView(slot: HTMLElement): boolean {
  const box = slot.getBoundingClientRect();
  const view = viewport.getBoundingClientRect();
  return box.right > view.left && box.left < view.right && box.bottom > view.top && box.top < view.bottom;
}

function applyMark(current: ChangeMarks, slot: HTMLElement): void {
  const target = frameTarget(slot);
  const frame = slotScreenFrame(slot);
  const element = slot.querySelector<HTMLElement>('.frame');
  if (!target || !frame || !element) return;
  frame.host.querySelector(':scope > .bp-chrome-change-layer')?.remove();
  if (!current.changed.has(target.key)) {
    element.classList.remove('bp-chrome-changed');
    return;
  }
  const outlines = frame.mounted && current.showOutlines ? current.outlines.get(target.key) ?? [] : [];
  element.classList.toggle('bp-chrome-changed', outlines.length === 0);
  if (outlines.length > 0) drawOutlines(frame.host, outlines);
}

function slotsByKey(root: HTMLElement): Map<string, HTMLElement> {
  const slots = new Map<string, HTMLElement>();
  for (const slot of root.querySelectorAll<HTMLElement>('.frame-slot[data-live-frame-key]')) {
    if (slot.dataset.liveFrameKey) slots.set(slot.dataset.liveFrameKey, slot);
  }
  return slots;
}

function compileTargetShadow(
  bundle: CanvasProjectBundle,
  target: FrameOutputTarget | undefined,
  session: CompileSession
): CompiledPrototypeShadow | undefined {
  if (!target) return undefined;
  return compilePrototypeShadow({
    bundle,
    target: { kind: 'screen', id: target.screenId },
    state: target.state,
    framePreset: target.preset,
    viewportWidth: target.preset.width,
    viewportHeight: target.preset.height,
    assetOrigin: typeof location === 'object' && location.origin !== 'null' ? location.origin : undefined,
    session
  });
}

/** Returns the retained pre-edit Shadow DOM build for a changed frame when available. */
export function changeMarkBeforeShadow(target: FrameOutputTarget): CompiledPrototypeShadow | undefined {
  if (!marks) return undefined;
  const cached = marks.beforeShadows.get(target.key);
  if (cached) return cached;
  try {
    const compiled = compileTargetShadow(marks.before, frameTargetIn(marks.before, target), marks.beforeSession);
    if (compiled) marks.beforeShadows.set(target.key, compiled);
    return compiled;
  } catch {
    return undefined;
  }
}

async function diffFrame(current: ChangeMarks, target: FrameOutputTarget): Promise<DocumentDiff> {
  try {
    const beforeShadow = current.beforeShadows.get(target.key)
      ?? compileTargetShadow(current.before, frameTargetIn(current.before, target), current.beforeSession);
    if (beforeShadow) current.beforeShadows.set(target.key, beforeShadow);
    const afterShadow = compileTargetShadow(current.after, target, current.afterSession);
    return beforeShadow && afterShadow
      ? await diffPrototypeShadows(beforeShadow, afterShadow, target.preset.width, target.preset.height)
      : UNKNOWN_DIFF;
  } catch {
    return UNKNOWN_DIFF;
  }
}

/** A hash also changes for a rule that does not paint now, so a frame takes its mark from the diff. A frame keeps its mark from the previous edit until this diff answers. Each diff compares in-memory Shadow DOM trees, so offscreen frames or active gestures defer until settled. */
async function drainDiffQueue(current: ChangeMarks): Promise<void> {
  if (current.draining || canvas.gesturing()) return;
  current.draining = true;
  report(current);
  try {
    for (;;) {
      if (canvas.gesturing()) return;
      const slots = slotsByKey(current.root);
      const next = current.queue.findIndex(({ key }) => {
        const slot = slots.get(key);
        return slot === undefined || slotInView(slot);
      });
      if (next < 0) return;
      const [target] = current.queue.splice(next, 1);
      if (!slots.has(target.key)) {
        current.compared.delete(target.key);
        continue;
      }
      const diff = await diffFrame(current, target);
      if (marks !== current) return;
      if (diff.changed || current.unconfirmable.has(target.key)) current.changed.add(target.key);
      else current.changed.delete(target.key);
      current.outlines.set(target.key, diff.outlines);
      const slot = slotsByKey(current.root).get(target.key);
      if (slot) {
        slot.dataset.changeDiffed = 'true';
        applyMark(current, slot);
      }
      await yieldToMain();
      if (marks !== current) return;
    }
  } finally {
    current.draining = false;
    if (marks === current) report(current);
  }
}

async function compareFrames(current: ChangeMarks, targets: FrameOutputTarget[]): Promise<void> {
  const answer = await changedFrameOutputs(current.before, current.after, targets);
  if (marks !== current) return;
  current.comparing -= 1;
  if (answer) {
    for (const target of targets) {
      if (!answer.changed.has(target.key)) {
        current.changed.delete(target.key);
        current.outlines.delete(target.key);
        continue;
      }
      if (answer.unconfirmable.has(target.key)) {
        current.unconfirmable.add(target.key);
        current.changed.add(target.key);
      }
      current.queue.push(target);
    }
  } else {
    for (const target of framesInChangeScope(current.before, current.after, targets, false)) current.changed.add(target.key);
  }
  for (const slot of slotsByKey(current.root).values()) applyMark(current, slot);
  void drainDiffQueue(current);
}

export function renderFrameChangeMarks(options: {
  root: HTMLElement;
  before: CanvasProjectBundle;
  after: CanvasProjectBundle;
  showOutlines: boolean;
  report: (state: ChangeMarksState) => void;
}): void {
  const { root, before, after, showOutlines } = options;
  if (marks?.before !== before || marks.after !== after) {
    const carried = marks?.before === before ? marks : undefined;
    marks = {
      root,
      before,
      after,
      showOutlines,
      report: options.report,
      compared: new Set(),
      changed: new Set(carried?.changed),
      unconfirmable: new Set(),
      outlines: new Map(carried?.outlines),
      beforeShadows: carried ? new Map(carried.beforeShadows) : new Map(),
      beforeSession: carried?.beforeSession ?? createCompileSession(),
      afterSession: createCompileSession(),
      comparing: 0,
      queue: [],
      draining: false
    };
  }
  const current = marks;
  current.root = root;
  current.showOutlines = showOutlines;
  watchView();
  const slots = [...root.querySelectorAll<HTMLElement>('.frame-slot[data-live-frame-key]')];
  for (const slot of slots) applyMark(current, slot);
  const missing = slots.flatMap(slot => {
    const target = frameTarget(slot);
    return target && !current.compared.has(target.key) ? [target] : [];
  });
  if (missing.length > 0) {
    for (const target of missing) current.compared.add(target.key);
    current.comparing += 1;
    void compareFrames(current, missing);
  }
  report(current);
}

/** The answer is false when no marks exist. */
export function reportFrameChangeMarks(): boolean {
  if (marks) report(marks);
  return marks !== undefined;
}

export function clearFrameChangeMarks(): void {
  if (marks?.root.isConnected) {
    for (const slot of marks.root.querySelectorAll<HTMLElement>('.frame-slot[data-change-diffed]')) {
      delete slot.dataset.changeDiffed;
    }
  }
  marks = undefined;
}

/** A frame off screen has no document until it mounts, so its outlines wait for the mount. */
export function drawFrameChangeMarks(host: HTMLElement): void {
  const slot = host.closest<HTMLElement>('.frame-slot[data-live-frame-key]');
  if (marks && slot) applyMark(marks, slot);
}
