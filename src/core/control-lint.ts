import { attributeWithValue, listOpenTags, listTagsOutsideSlots, markupDisagreement, type MarkupDisagreement, type OpenTag } from './markup';
import type { BlueprintProjectBundle, PrototypeAsset } from './types';

interface SourceLocation {
  boundary: string;
  sourceRef: string;
  line: number;
}

export interface NativeControlIssue extends SourceLocation {
  kind: 'native-control';
  element: string;
  primitiveId: string;
}

export interface UnreadableSourceIssue extends SourceLocation {
  kind: 'unreadable-source';
  construct: MarkupDisagreement['kind'];
}

export type HandBuiltControlIssue = NativeControlIssue | UnreadableSourceIssue;

export interface ControlLintOptions {
  includePrimitives?: boolean;
}

const nativeControls = new Set(['button', 'input', 'select', 'textarea']);
const outsideSlotNativeControls = new Map([
  ['hr', 'separator'],
  ['progress', 'progress']
]);
const buttonInputTypes = new Set(['button', 'submit', 'reset']);
const ignoredInputTypes = new Set(['hidden', 'file', 'color', 'image']);
const controlRolePrimitives = new Map([
  ['button', 'button'],
  ['checkbox', 'checkbox'],
  ['combobox', 'select'],
  ['radio', 'radio'],
  ['separator', 'separator'],
  ['slider', 'slider'],
  ['switch', 'switch'],
  ['tablist', 'tabs'],
  ['textbox', 'input'],
  ['tooltip', 'tooltip']
]);
const primitiveSelfControlExemptions: Readonly<Record<string, readonly string[]>> = {
  'back-button': ['button'],
  'pressable-row': ['button'],
  tabs: ['button'],
  'segmented-control': ['radio']
};

/**
 * Screen and component sources must instantiate the app's canonical control primitive
 * instead of hand-building the native element, unless the element opts out with
 * `data-blueprint-native="<reason>"`.
 */
export function lintHandBuiltControls(
  bundle: BlueprintProjectBundle<PrototypeAsset>,
  options: ControlLintOptions = {}
): HandBuiltControlIssue[] {
  const primitiveIds = new Set(bundle.primitives.primitives.map(primitive => primitive.id));
  const boundaries = [
    ...bundle.components.components.map(component => ({ label: `component.${component.id}`, sourceRef: component.prototype.source })),
    ...bundle.screens.screens.map(screen => ({ label: `screen.${screen.id}`, sourceRef: screen.prototype.source }))
  ];
  const issues = boundaries.flatMap(({ label, sourceRef }) => {
    const source = bundle.prototypeSourceContents[sourceRef];
    return source === undefined ? [] : lintSourceControls(label, sourceRef, source, primitiveIds);
  });
  return options.includePrimitives ? [...issues, ...lintPrimitiveHandBuiltControls(bundle, primitiveIds)] : issues;
}

/**
 * Checks primitive sources in strict mode so composite primitives compose canonical
 * controls instead of hand-building them, while exempting each primitive's own control.
 */
export function lintPrimitiveHandBuiltControls(
  bundle: BlueprintProjectBundle<PrototypeAsset>,
  primitiveIds: ReadonlySet<string> = new Set(bundle.primitives.primitives.map(primitive => primitive.id))
): HandBuiltControlIssue[] {
  return bundle.primitives.primitives.flatMap(primitive => {
    const source = bundle.prototypeSourceContents[primitive.prototype.source];
    if (source === undefined) return [];
    const aliases = primitiveSelfControlExemptions[primitive.id];
    const exempt = aliases ? new Set([primitive.id, ...aliases]) : new Set([primitive.id]);
    return lintSourceControls(`primitive.${primitive.id}`, primitive.prototype.source, source, primitiveIds, exempt);
  });
}

export function lintSourceControls(
  label: string,
  sourceRef: string,
  source: string,
  primitiveIds: ReadonlySet<string>,
  exemptPrimitiveIds?: ReadonlySet<string>
): HandBuiltControlIssue[] {
  const lineAt = (index: number): number => source.slice(0, index).split('\n').length;
  const disagreement = markupDisagreement(source);
  if (disagreement) {
    return [{ kind: 'unreadable-source', boundary: label, sourceRef, line: lineAt(disagreement.start), construct: disagreement.kind }];
  }
  const issues: HandBuiltControlIssue[] = [];
  const outsideSlots = new Set(listTagsOutsideSlots(source).map(tag => tag.start));
  for (const tag of listOpenTags(source)) {
    if (attributeWithValue(tag, 'data-blueprint-native')) continue;
    const inSlot = !outsideSlots.has(tag.start);
    const explicitRole = firstRole(tag);
    const skipButton = tag.name === 'button' && explicitRole !== undefined && explicitRole.toLowerCase() !== 'button';
    const nativeCandidates = skipButton ? [] : matchingPrimitiveIds(tag, inSlot);
    const rolePrimitive = nativeCandidates.length === 0 && !inSlot && explicitRole
      ? controlRolePrimitives.get(explicitRole.toLowerCase())
      : undefined;
    const primitiveId = (rolePrimitive ? [rolePrimitive] : nativeCandidates).find(candidate => primitiveIds.has(candidate));
    if (primitiveId && !exemptPrimitiveIds?.has(primitiveId)) {
      issues.push({
        kind: 'native-control',
        boundary: label,
        sourceRef,
        line: lineAt(tag.start),
        element: rolePrimitive ? `${tag.name} role="${explicitRole}"` : tag.name,
        primitiveId
      });
    }
  }
  return issues;
}

function firstRole(tag: OpenTag): string | undefined {
  return attributeWithValue(tag, 'role')?.value.trim().split(/\s/)[0] || undefined;
}

function matchingPrimitiveIds(tag: OpenTag, inSlot: boolean): string[] {
  if (!inSlot) {
    const outsidePrimitive = outsideSlotNativeControls.get(tag.name);
    if (outsidePrimitive) return [outsidePrimitive];
  }
  if (!nativeControls.has(tag.name)) return [];
  if (tag.name === 'button') return ['button'];
  if (tag.name === 'select') return ['select'];
  if (tag.name === 'textarea') return ['textarea', 'input'];
  const type = (attributeWithValue(tag, 'type')?.value || 'text').toLowerCase();
  if (ignoredInputTypes.has(type)) return [];
  if (buttonInputTypes.has(type)) return ['button'];
  if (type === 'checkbox') return ['checkbox'];
  if (type === 'radio') return ['radio'];
  if (type === 'range') return ['slider'];
  return ['input'];
}
