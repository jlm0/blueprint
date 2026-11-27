import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BASE_PRIMITIVE_CONTRACT,
  BASE_PRIMITIVE_TEXT_REASON,
  isBasePrimitive,
  PRIMITIVE_GROUPS,
  primitiveGroupName,
  primitiveOutsideSetMessage,
  type BasePrimitiveAxisFloor,
  type BasePrimitiveNamedText
} from '../../src/core/base-primitives';
import { BASE_PRIMITIVE_TEXT, basePrimitiveText } from '../../src/core/base-primitive-text';
import { loadProjectFromFs } from '../../src/core/load';
import { collectDesignFindings } from '../../src/core/findings';
import { lintProse } from '../../src/core/prose-lint';
import { validateProject } from '../../src/prototype/validate-project';
import { axisIds, REUSABLE_AXES } from '../../src/core/reusable-contract';
import type { BlueprintProjectBundle } from '../../src/core/types';

const starterRoot = 'starter/design/blueprint';
const miraRoot = 'fixtures/valid/mira-ai/design/blueprint';
const umbraRoot = 'fixtures/valid/umbra-gaming/design/blueprint';
const meridianRoot = 'fixtures/valid/meridian-finance/design/blueprint';

describe('Blueprint closed primitive set', () => {
  it('is carried in full by the canonical starter declaration', async () => {
    const starter = await loadProjectFromFs(starterRoot);
    const starterById = new Map(starter.primitives.primitives.map(primitive => [primitive.id, primitive]));

    assert.equal(BASE_PRIMITIVE_CONTRACT.length, 33);
    assert.deepEqual(starter.primitives.primitives.map(primitive => primitive.id).sort(), BASE_PRIMITIVE_CONTRACT.map(entry => entry.id).sort());
    for (const entry of BASE_PRIMITIVE_CONTRACT) {
      const primitive = starterById.get(entry.id);
      assert.ok(primitive, `starter base declaration is missing ${entry.id}`);
      assert.equal(primitive.name, entry.name);
      assert.equal(primitive.group, entry.group);
      assert.deepEqual(primitive.platforms, entry.platforms);
      for (const axis of REUSABLE_AXES) {
        const floor = entry[axis.key];
        const ids = axisIds(primitive[axis.key]);
        assert.deepEqual(floor.values.filter(id => !ids.includes(id)), [], `starter ${entry.id}.${axis.key} must carry every locked ${axis.label}`);
        if (floor.default) assert.equal(primitive[axis.key].default, floor.default, `starter ${entry.id}.${axis.key} keeps the Blueprint default`);
      }
      const slotIds = primitive.slots.map(slot => slot.id);
      assert.deepEqual(entry.slots.filter(id => !slotIds.includes(id)), [], `starter ${entry.id} must carry every locked slot`);
    }
  });

  it('accepts compliant high-fidelity projects carrying the themed base set', async () => {
    for (const root of [starterRoot, miraRoot, umbraRoot, meridianRoot]) {
      const bundle = await loadProjectFromFs(root);
      assert.ok(bundle.manifest.prototypeHost, `${root} should declare the prototype-era contract`);
      assert.equal(validateProject(bundle).ok, true, `${root} should remain baseline-valid`);
    }
  });

  it('rejects a high-fidelity project missing a base primitive', async () => {
    const broken = cloneBundle(await loadProjectFromFs(meridianRoot));
    broken.primitives.primitives = broken.primitives.primitives.filter(primitive => primitive.id !== 'switch');

    const result = validateProject(broken);
    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /missing locked base primitive "switch"/);
    assert.match(result.errors.join('\n'), /primitive set is closed/);
    assert.match(result.errors.join('\n'), /app-specific pieces are components built from primitives/);
  });

  it('rejects a high-fidelity project below a base primitive state floor', async () => {
    const broken = cloneBundle(await loadProjectFromFs(meridianRoot));
    const switchPrimitive = requirePrimitive(broken, 'switch');
    switchPrimitive.states.values = switchPrimitive.states.values.filter(state => state.id !== 'disabled-on');

    const result = validateProject(broken);
    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /primitive\.switch\.states is missing the Blueprint state "disabled-on"\. Fix: add it/);
    assert.match(result.errors.join('\n'), /primitive set is closed/);
  });

  it('rejects a high-fidelity project below a base primitive variant floor', async () => {
    const broken = cloneBundle(await loadProjectFromFs(meridianRoot));
    const button = requirePrimitive(broken, 'button');
    button.variants.values = button.variants.values.filter(variant => variant.id !== 'ghost');

    const result = validateProject(broken);
    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /primitive\.button\.variants is missing the Blueprint variant "ghost"/);
    assert.match(result.errors.join('\n'), /primitive set is closed/);
  });

  it('allows app-added variants, sizes, and states on the fixed primitives', async () => {
    const extended = cloneBundle(await loadProjectFromFs(meridianRoot));
    requirePrimitive(extended, 'switch').states.values.push({ id: 'indeterminate', name: 'Indeterminate', description: 'Part of a group is on.' });
    requirePrimitive(extended, 'card').variants.values.push({ id: 'flagged', name: 'Flagged', description: 'Marks a card that needs attention.' });

    assert.equal(validateProject(extended).ok, true, validateProject(extended).errors.join('\n'));
    assert.equal(validateProject(extended, { mode: 'strict' }).errors.some(error => /primitive set/.test(error)), false);
  });

  it('flags primitives outside the set and blocks them in each validation mode', async () => {
    const extended = cloneBundle(await loadProjectFromFs(meridianRoot));
    const chip = structuredClone(requirePrimitive(extended, 'badge'));
    chip.id = 'stat-chip';
    chip.name = 'Stat chip';
    extended.primitives.primitives.push(chip);

    for (const mode of ['baseline', 'strict'] as const) {
      assert.match(
        validateProject(extended, { mode }).errors.join('\n'),
        /primitive "stat-chip" is not in the Blueprint primitive set; rebuild it as a component from primitives/
      );
    }
    assert.deepEqual(
      collectDesignFindings(extended).filter(finding => finding.rule === 'primitive-set').map(finding => finding.boundaryId),
      ['meridian-finance/primitive/stat-chip']
    );
  });

  it('requires primitives added to the set after sidecars existed only in strict validation', async () => {
    const older = cloneBundle(await loadProjectFromFs(meridianRoot));
    older.primitives.primitives = older.primitives.primitives.filter(primitive => primitive.id !== 'table-row');

    assert.equal(validateProject(older).errors.some(error => /missing locked base primitive "table-row"/.test(error)), false);
    assert.match(validateProject(older, { mode: 'strict' }).errors.join('\n'), /missing locked base primitive "table-row"/);
  });

  it('applies the locked floor independently of the prototype host declaration', async () => {
    const broken = cloneBundle(await loadProjectFromFs(meridianRoot));
    delete (broken.manifest as Partial<BlueprintProjectBundle['manifest']>).prototypeHost;
    broken.primitives.primitives = broken.primitives.primitives.filter(primitive => primitive.id !== 'button');

    const result = validateProject(broken);
    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /manifest\.prototypeHost must declare/);
    assert.match(result.errors.join('\n'), /missing locked base primitive "button"/);
    assert.match(result.errors.join('\n'), /primitive set is closed/);
  });

  it('enforces baseline states, strict state gaps, and inherit icon variant in the contract', () => {
    const byId = new Map(BASE_PRIMITIVE_CONTRACT.map(entry => [entry.id, entry]));

    assert.deepEqual(byId.get('button')?.states.values, ['normal', 'loading', 'disabled']);
    for (const id of ['checkbox', 'switch', 'radio']) {
      assert.deepEqual(byId.get(id)?.states.values, ['off', 'on', 'disabled', 'disabled-on']);
    }
    assert.deepEqual(byId.get('icon')?.variants.strictValues, ['inherit']);

    const expectedStrictStates: Record<string, string[]> = {
      button: ['hover', 'focus', 'pressed'],
      checkbox: ['focus'],
      switch: ['focus'],
      radio: ['focus'],
      'otp-input': ['invalid', 'disabled'],
      slider: ['focus'],
      select: ['focused', 'invalid'],
      'back-button': ['pressed', 'focus'],
      'pressable-row': ['pressed', 'focus', 'disabled'],
      tabs: ['focus'],
      'segmented-control': ['focus'],
      'table-row': ['focus']
    };
    for (const [id, strictValues] of Object.entries(expectedStrictStates)) {
      assert.deepEqual(byId.get(id)?.states.strictValues, strictValues, `${id} strictValues`);
    }

    const expectedShells = [
      'text', 'surface', 'card', 'row-layout', 'list', 'nav-bar', 'bottom-sheet',
      'inline-alert', 'alert-dialog', 'toast', 'tooltip',
      'badge', 'separator', 'skeleton', 'loading-mark'
    ];
    for (const id of expectedShells) {
      const shell = byId.get(id);
      assert.deepEqual(shell?.states.values, ['default'], `${id} keeps ONLY_DEFAULT baseline states`);
      assert.equal(shell?.states.strictValues, undefined, `${id} has no strictValues`);
    }
    assert.deepEqual(byId.get('context-menu')?.states.values, ['default', 'checked', 'destructive']);
    assert.equal(byId.get('context-menu')?.states.strictValues, undefined);
    assert.deepEqual(byId.get('avatar')?.states.values, ['initials', 'fallback', 'status']);
    assert.equal(byId.get('avatar')?.states.strictValues, undefined);
  });

  it('keeps canonical Blueprint text STE-clean and covers every strict floor value', () => {
    assert.equal(basePrimitiveText('nonexistent'), undefined);
    assert.equal(basePrimitiveText('toString'), undefined);
    assert.equal(
      basePrimitiveText('icon')?.variants.inherit?.description,
      'Adds no box, so the glyph takes its size and color from the element around it.'
    );
    assert.equal(basePrimitiveText('pressable-row')?.states.default?.description, 'At rest, ready to press.');
    assert.deepEqual(basePrimitiveText('row-layout')?.variants.default, {
      name: 'Default',
      description: 'Leading art, body text, and a trailing accessory.'
    });

    const lintErrors = (value: string) => lintProse(value).filter(issue => issue.level === 'error');

    for (const entry of BASE_PRIMITIVE_CONTRACT) {
      const text = basePrimitiveText(entry.id);
      if (!text) assert.fail(`BASE_PRIMITIVE_TEXT missing ${entry.id}`);
      for (const axis of REUSABLE_AXES) {
        const floor = entry[axis.key];
        const allValues = [...floor.values, ...(floor.strictValues ?? [])];
        if (allValues.length <= 1 && (allValues[0] === undefined || allValues[0] === 'default')) continue;
        for (const valueId of allValues) {
          const valueText: BasePrimitiveNamedText | undefined = text[axis.key][valueId];
          if (!valueText) throw new Error(`BASE_PRIMITIVE_TEXT missing ${entry.id}.${axis.key}.${valueId}`);
          assert.ok(valueText.name.length > 0, `empty name on ${entry.id}.${axis.key}.${valueId}`);
          assert.deepEqual(lintErrors(valueText.description), [], `STE prose issues on ${entry.id}.${axis.key}.${valueId}.description`);
        }
      }
      for (const slotId of entry.slots) {
        const slotText: BasePrimitiveNamedText | undefined = text.slots[slotId];
        if (!slotText) throw new Error(`BASE_PRIMITIVE_TEXT missing ${entry.id}.slots.${slotId}`);
        assert.ok(slotText.name.length > 0, `empty name on ${entry.id}.slots.${slotId}`);
        assert.deepEqual(lintErrors(slotText.description), [], `STE prose issues on ${entry.id}.slots.${slotId}.description`);
      }
    }

    for (const [primitiveId, primitiveText] of Object.entries(BASE_PRIMITIVE_TEXT)) {
      for (const fieldText of [primitiveText.description, primitiveText.accessibility, ...primitiveText.notes]) {
        assert.deepEqual(lintErrors(fieldText), [], `STE prose issues on ${primitiveId}`);
      }
      for (const bucket of [primitiveText.variants, primitiveText.sizes, primitiveText.states, primitiveText.slots]) {
        for (const [key, item] of Object.entries(bucket)) {
          assert.ok(item.name.length > 0, `empty name on ${primitiveId}.${key}`);
          assert.deepEqual(lintErrors(item.description), [], `STE prose issues on ${primitiveId}.${key}.description`);
        }
      }
    }
  });

  it('exposes locked group names, exact contract floors, and helper formatting', () => {
    assert.deepEqual(PRIMITIVE_GROUPS, [
      { id: 'actions', name: 'Actions' },
      { id: 'inputs', name: 'Inputs' },
      { id: 'text', name: 'Text' },
      { id: 'surfaces', name: 'Surfaces' },
      { id: 'navigation', name: 'Navigation' },
      { id: 'structure', name: 'Structure' },
      { id: 'feedback', name: 'Feedback' },
      { id: 'overlays', name: 'Overlays' }
    ]);

    assert.equal(isBasePrimitive('button'), true);
    assert.equal(isBasePrimitive('nonexistent'), false);
    assert.equal(primitiveGroupName('actions'), 'Actions');
    assert.equal(primitiveGroupName('overlays'), 'Overlays');
    assert.equal(primitiveGroupName('missing'), undefined);
    assert.equal(
      primitiveOutsideSetMessage('custom-card', 'Rebuild it.'),
      'primitive "custom-card" is not in the Blueprint primitive set; rebuild it as a component from primitives. Rebuild it. Fix: move "custom-card" from primitives.json to components.json, and build it from base primitives.'
    );
    assert.equal(
      primitiveOutsideSetMessage('custom-card'),
      'primitive "custom-card" is not in the Blueprint primitive set; rebuild it as a component from primitives. Fix: move "custom-card" from primitives.json to components.json, and build it from base primitives.'
    );
    assert.equal(
      BASE_PRIMITIVE_TEXT_REASON,
      'Blueprint writes the text of its own primitives, so every sidecar describes them the same way.'
    );

    const onlyDefault: BasePrimitiveAxisFloor = { default: 'default', values: ['default'] };
    const appChosen: BasePrimitiveAxisFloor = { values: [] };
    const toggleStates: BasePrimitiveAxisFloor = { default: 'off', values: ['off', 'on', 'disabled', 'disabled-on'], strictValues: ['focus'] };
    const expectedFloors: Record<string, {
      enforcement?: 'strict';
      variants: BasePrimitiveAxisFloor;
      sizes: BasePrimitiveAxisFloor;
      states: BasePrimitiveAxisFloor;
      slots: string[];
    }> = {
      button: { variants: { default: 'primary', values: ['primary', 'secondary', 'outline', 'ghost', 'destructive', 'link'] }, sizes: { default: 'md', values: ['md'] }, states: { default: 'normal', values: ['normal', 'loading', 'disabled'], strictValues: ['hover', 'focus', 'pressed'] }, slots: ['label', 'icon'] },
      input: { variants: { default: 'default', values: ['default', 'filled', 'ghost', 'outline', 'underline'] }, sizes: appChosen, states: { default: 'empty', values: ['empty', 'value', 'focused', 'invalid', 'disabled'] }, slots: ['label', 'placeholder'] },
      checkbox: { variants: onlyDefault, sizes: appChosen, states: toggleStates, slots: ['label'] },
      switch: { variants: onlyDefault, sizes: appChosen, states: toggleStates, slots: ['label'] },
      'otp-input': { variants: onlyDefault, sizes: appChosen, states: { default: 'empty', values: ['empty', 'filled', 'focused'], strictValues: ['invalid', 'disabled'] }, slots: [] },
      slider: { variants: { default: 'primary', values: ['primary', 'secondary', 'contrast'] }, sizes: appChosen, states: { default: 'normal', values: ['normal', 'disabled'], strictValues: ['focus'] }, slots: [] },
      surface: { variants: { default: '1', values: ['1', '2', '3'] }, sizes: appChosen, states: onlyDefault, slots: ['label'] },
      card: { variants: { default: 'default', values: ['default', 'flat', 'elevated', 'status-accent'] }, sizes: appChosen, states: onlyDefault, slots: ['default'] },
      'nav-bar': { variants: { default: 'back-and-right', values: ['back-and-right', 'back-only', 'right-only'] }, sizes: appChosen, states: onlyDefault, slots: ['title'] },
      'back-button': { variants: onlyDefault, sizes: { default: 'md', values: ['md', 'sm'] }, states: { default: 'normal', values: ['normal', 'disabled'], strictValues: ['pressed', 'focus'] }, slots: [] },
      separator: { variants: { default: 'default', values: ['subtle', 'default', 'strong'] }, sizes: appChosen, states: onlyDefault, slots: [] },
      list: { variants: { default: 'grouped', values: ['grouped', 'plain'] }, sizes: appChosen, states: onlyDefault, slots: [] },
      'pressable-row': { variants: { default: 'standalone', values: ['standalone', 'group-first', 'group-middle', 'group-last'] }, sizes: appChosen, states: { default: 'default', values: ['default'], strictValues: ['pressed', 'focus', 'disabled'] }, slots: ['title'] },
      'row-layout': { variants: onlyDefault, sizes: appChosen, states: onlyDefault, slots: ['title'] },
      'loading-mark': { variants: { default: 'primary', values: ['primary', 'surface'] }, sizes: appChosen, states: onlyDefault, slots: [] },
      badge: { variants: { default: 'default', values: ['default', 'secondary', 'tonal', 'accent', 'destructive', 'success', 'outline'] }, sizes: appChosen, states: onlyDefault, slots: ['label'] },
      icon: { variants: { default: 'default', values: ['default', 'muted', 'accent'], strictValues: ['inherit'] }, sizes: appChosen, states: onlyDefault, slots: ['default'] },
      skeleton: { variants: { default: 'line', values: ['line', 'block'] }, sizes: appChosen, states: onlyDefault, slots: [] },
      'alert-dialog': { variants: { default: 'neutral', values: ['neutral', 'destructive'] }, sizes: appChosen, states: onlyDefault, slots: ['title', 'message'] },
      'context-menu': { variants: onlyDefault, sizes: appChosen, states: { default: 'default', values: ['default', 'checked', 'destructive'] }, slots: [] },
      'bottom-sheet': { variants: { default: 'navbar', values: ['navbar', 'content', 'footer'] }, sizes: appChosen, states: onlyDefault, slots: ['title'] },
      text: { variants: { default: 'default', values: ['default', 'muted', 'primary'] }, sizes: { default: 'body', values: ['display', 'body', 'label'] }, states: onlyDefault, slots: ['text'] },
      radio: { variants: onlyDefault, sizes: appChosen, states: toggleStates, slots: ['label'] },
      select: { variants: onlyDefault, sizes: appChosen, states: { default: 'placeholder', values: ['placeholder', 'value', 'open', 'disabled'], strictValues: ['focused', 'invalid'] }, slots: ['placeholder', 'value'] },
      tabs: { variants: onlyDefault, sizes: appChosen, states: { default: 'first-selected', values: ['first-selected', 'second-selected', 'disabled'], strictValues: ['focus'] }, slots: ['tabs'] },
      toast: { variants: { default: 'default', values: ['default', 'success', 'destructive'] }, sizes: appChosen, states: onlyDefault, slots: ['label', 'action'] },
      textarea: { enforcement: 'strict', variants: onlyDefault, sizes: appChosen, states: { default: 'empty', values: ['empty', 'value', 'focused', 'invalid', 'disabled'] }, slots: ['label', 'placeholder', 'hint'] },
      avatar: { enforcement: 'strict', variants: onlyDefault, sizes: { default: 'md', values: ['sm', 'md', 'lg'] }, states: { default: 'initials', values: ['initials', 'fallback', 'status'] }, slots: ['initials'] },
      progress: { enforcement: 'strict', variants: onlyDefault, sizes: appChosen, states: { default: 'value', values: ['value', 'complete', 'indeterminate'] }, slots: ['label'] },
      tooltip: { enforcement: 'strict', variants: { default: 'top', values: ['top', 'bottom'] }, sizes: appChosen, states: onlyDefault, slots: ['label'] },
      'inline-alert': { enforcement: 'strict', variants: { default: 'info', values: ['info', 'success', 'warning', 'destructive'] }, sizes: appChosen, states: onlyDefault, slots: ['title', 'message'] },
      'segmented-control': { enforcement: 'strict', variants: onlyDefault, sizes: appChosen, states: { default: 'first-selected', values: ['first-selected', 'second-selected', 'disabled'], strictValues: ['focus'] }, slots: ['options'] },
      'table-row': { enforcement: 'strict', variants: onlyDefault, sizes: appChosen, states: { default: 'default', values: ['default', 'hover', 'selected'], strictValues: ['focus'] }, slots: ['cells'] }
    };

    for (const entry of BASE_PRIMITIVE_CONTRACT) {
      const expected = expectedFloors[entry.id];
      assert.ok(expected, `unexpected base primitive ${entry.id}`);
      assert.equal(entry.enforcement, expected.enforcement, `${entry.id}.enforcement`);
      assert.deepEqual(entry.variants, expected.variants, `${entry.id}.variants`);
      assert.deepEqual(entry.sizes, expected.sizes, `${entry.id}.sizes`);
      assert.deepEqual(entry.states, expected.states, `${entry.id}.states`);
      assert.deepEqual(entry.slots, expected.slots, `${entry.id}.slots`);
    }
  });
});

function requirePrimitive(bundle: BlueprintProjectBundle, primitiveId: string) {
  const primitive = bundle.primitives.primitives.find(candidate => candidate.id === primitiveId);
  assert.ok(primitive, `expected primitive ${primitiveId}`);
  return primitive;
}

function cloneBundle(bundle: BlueprintProjectBundle): BlueprintProjectBundle {
  return structuredClone(bundle);
}
