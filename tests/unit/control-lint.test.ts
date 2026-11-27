import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lintHandBuiltControls, lintPrimitiveHandBuiltControls, type HandBuiltControlIssue } from '../../src/core/control-lint';
import { loadProjectFromFs } from '../../src/core/load';
import { createReadinessReport, validateProject } from '../../src/prototype/validate-project';

const meridianRoot = 'fixtures/valid/meridian-finance/design/blueprint';
const brokenRoot = 'fixtures/invalid/broken/design/blueprint';
const screenSource = 'prototype/screens/transactions.html';

function controlLabel(issue: HandBuiltControlIssue): string {
  return issue.kind === 'unreadable-source' ? `unreadable:${issue.line}` : `${issue.element}:${issue.primitiveId}`;
}

describe('hand-built control lint', () => {
  it('reports native controls that duplicate a canonical primitive in screen source', async () => {
    const issues = lintHandBuiltControls(await loadProjectFromFs(brokenRoot));
    assert.deepEqual(
      issues.map(issue => [issue.boundary, issue.sourceRef, issue.line, controlLabel(issue)]),
      [['screen.hand-built-control', 'prototype/screens/hand-built-control.html', 4, 'button:button']]
    );
  });

  it('maps native elements and input types to their base primitives and honors the native opt-out', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    assert.deepEqual(lintHandBuiltControls(bundle), []);
    bundle.prototypeSourceContents[screenSource] = bundle.prototypeSourceContents[screenSource].replace('</main>', `
  <input type="checkbox" /><input type="radio" /><input type="range" /><input type="email" /><input type="hidden" />
  <select></select><textarea></textarea><input type="submit" />
  <button type="button" data-blueprint-native="Full-row hit target wraps composed content">Row</button>
</main>`);
    assert.deepEqual(
      lintHandBuiltControls(bundle).map(controlLabel),
      ['input:checkbox', 'input:radio', 'input:slider', 'input:input', 'select:select', 'textarea:textarea', 'input:button']
    );
    const withoutTextarea = { ...bundle, primitives: { ...bundle.primitives, primitives: bundle.primitives.primitives.filter(primitive => primitive.id !== 'textarea') } };
    assert.ok(lintHandBuiltControls(withoutTextarea).map(controlLabel).includes('textarea:input'));

    const strict = validateProject(bundle, { mode: 'strict' });
    assert.match(
      strict.errors.join('\n'),
      /screen\.transactions prototype\/screens\/transactions\.html:\d+ hand-builds a native <select>; use <blueprint-use kind="primitive" ref="select">/
    );
    assert.equal(createReadinessReport(bundle).tier, 'blocked');
  });

  it('reads a control past a greater-than sign in a value, and not inside a comment', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    const original = bundle.prototypeSourceContents[screenSource];
    const lint = (markup: string): string[] => {
      bundle.prototypeSourceContents[screenSource] = original.replace('</main>', `${markup}</main>`);
      return lintHandBuiltControls(bundle).map(controlLabel);
    };

    assert.deepEqual(lint('<button title="a>b">Row</button>'), ['button:button']);
    assert.deepEqual(lint('<input title="a>b" type="checkbox">'), ['input:checkbox']);
    assert.deepEqual(lint('<button title="a>b" data-blueprint-native="Full-row hit target">Row</button>'), []);
    assert.deepEqual(lint('<!-- <button>Row</button> -->'), []);
    assert.deepEqual(lint('<!-- <input type="checkbox"> --><textarea><select></textarea>'), ['textarea:textarea']);
    assert.deepEqual(lint('<input data-type="hidden">'), ['input:input']);
  });

  it('reports a markup error where a browser and Blueprint read the source in another way', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    const original = bundle.prototypeSourceContents[screenSource];
    const markupLine = (source: string, markup: string): number => source.slice(0, source.indexOf(markup)).split('\n').length;
    const lint = (source: string): string[] => {
      bundle.prototypeSourceContents[screenSource] = source;
      return lintHandBuiltControls(bundle).map(controlLabel);
    };
    const hostile = [
      '<![CDATA[><button>Pay</button>]]>',
      '</p a="><style>"><button>Pay</button></style>',
      '</p a="><!--"><button>Pay</button><!-- -->',
      '</p a="><textarea>"><button>Pay</button></textarea>'
    ];
    for (const markup of hostile) {
      const source = original.replace('</main>', `${markup}</main>`);
      assert.deepEqual(lint(source), [`unreadable:${markupLine(source, markup)}`], markup);
    }
    const unclosed = `${original}<![CDATA[><button>Pay</button>`;
    assert.deepEqual(lint(unclosed), [`unreadable:${markupLine(unclosed, '<![CDATA[')}`]);

    assert.deepEqual(lint(original.replace('</main>', '<svg viewBox="0 0 1 1"><style><![CDATA[.a { fill: currentColor; }]]></style></svg><math><![CDATA[x]]></math></main>')), []);
    assert.deepEqual(lint(original.replace('</main>', '</p >\n</main>')), []);

    const source = original.replace('</main>', `${hostile[1]}</main>`);
    bundle.prototypeSourceContents[screenSource] = source;
    const line = markupLine(source, hostile[1]);
    assert.ok(validateProject(bundle).errors.includes(
      `screen.transactions ${screenSource}:${line} holds an end tag with attributes, which a browser and Blueprint read in different ways. A native control can hide there from this check. Fix: delete each attribute from the end tag at line ${line} of ${screenSource}.`
    ), validateProject(bundle).errors.join('\n'));
  });

  it('does not report controls rendered by canonical primitive sources', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    const button = bundle.primitives.primitives.find(primitive => primitive.id === 'button');
    assert.ok(button?.prototype);
    assert.match(bundle.prototypeSourceContents[button.prototype.source], /<button\b/);
    assert.deepEqual(lintHandBuiltControls(bundle), []);
  });

  it('lints unambiguous semantic controls strictly outside slots and ignores tab-role buttons and structural HTML', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    const original = bundle.prototypeSourceContents[screenSource];
    const lint = (markup: string): string[] => {
      bundle.prototypeSourceContents[screenSource] = original.replace('</main>', `${markup}</main>`);
      return lintHandBuiltControls(bundle).map(controlLabel);
    };

    assert.deepEqual(
      lint('<hr><div role="separator"></div><progress value="1" max="2"></progress><div role="tablist"></div><span role="tooltip">Tip</span>'),
      ['hr:separator', 'div role="separator":separator', 'progress:progress', 'div role="tablist":tabs', 'span role="tooltip":tooltip']
    );
    assert.deepEqual(
      lint('<input type="button"><input type="reset"><input type="file"><input type="color"><input type="image"><input type=""><input type="text" role="tab">'),
      ['input:button', 'input:button', 'input:input', 'input:input']
    );
    assert.deepEqual(
      lint('<span role="  button  switch "></span><span role=""></span><div role="banner"></div><span role="checkbox"></span><span role="combobox"></span><span role="radio"></span><span role="slider"></span><span role="textbox"></span>'),
      ['span role="button":button', 'span role="checkbox":checkbox', 'span role="combobox":select', 'span role="radio":radio', 'span role="slider":slider', 'span role="textbox":input']
    );
    assert.deepEqual(
      lint('<hr data-blueprint-native="Editorial divider"><div role="separator" data-blueprint-native="Divider"></div><progress data-blueprint-native="Native meter"></progress>'),
      []
    );
    assert.deepEqual(
      lint('<blueprint-use kind="primitive" ref="card"><hr><div role="separator"></div><progress></progress><div role="tablist"></div><span role="tooltip">Tip</span></blueprint-use>'),
      []
    );
    assert.deepEqual(
      lint('<div data-blueprint-slot="extra"><hr><progress></progress><div role="tablist"></div></div>'),
      []
    );
    assert.deepEqual(lint('<button type="button" role="tab">Overview</button><button type="button" role="TAB">Billing</button>'), []);
    assert.deepEqual(lint('<button type="button" role="button">Save</button>'), ['button:button']);
    assert.deepEqual(lint('<button type="button" role="switch">Toggle</button>'), ['button role="switch":switch']);
    assert.deepEqual(
      lint('<dialog open></dialog><div role="dialog"></div><div role="alertdialog"></div><table><tr><td>1</td></tr></table><div role="table"><div role="row"></div></div><meter value="0.5"></meter><div role="progressbar"></div><div role="status"></div><div role="alert"></div><div role="radiogroup"></div><p>Text</p><h1>H1</h1><h6>H6</h6>'),
      []
    );

    const withoutSeparatorOrProgress = {
      ...bundle,
      primitives: {
        ...bundle.primitives,
        primitives: bundle.primitives.primitives.filter(primitive => !['separator', 'progress', 'tabs', 'tooltip'].includes(primitive.id))
      }
    };
    bundle.prototypeSourceContents[screenSource] = original.replace('</main>', '<hr><progress></progress><div role="tablist"></div><span role="tooltip">Tip</span></main>');
    assert.deepEqual(lintHandBuiltControls(withoutSeparatorOrProgress), []);

    // Also verifies component boundaries are linted.
    const header = bundle.components.components.find(component => component.id === 'web-header')!;
    const originalHeader = bundle.prototypeSourceContents[header.prototype.source];
    bundle.prototypeSourceContents[header.prototype.source] = `${originalHeader}<hr>`;
    assert.ok(lintHandBuiltControls(bundle).some(issue => issue.boundary === 'component.web-header' && issue.kind === 'native-control' && issue.primitiveId === 'separator'));
  });

  it('checks primitive sources when includePrimitives is enabled while exempting own-control primitives', async () => {
    const bundle = await loadProjectFromFs('starter/design/blueprint');
    const card = bundle.primitives.primitives.find(primitive => primitive.id === 'card')!;
    const cardSource = card.prototype.source;
    const originalCard = bundle.prototypeSourceContents[cardSource];
    const tabs = bundle.primitives.primitives.find(primitive => primitive.id === 'tabs')!;
    bundle.prototypeSourceContents[tabs.prototype.source] = bundle.prototypeSourceContents[tabs.prototype.source].replace('</div>', '<button type="button">Extra</button></div>');

    // Default mode ignores primitives even when a composite primitive contains a native button.
    assert.deepEqual(lintHandBuiltControls(bundle), []);

    // Starter composite primitives (nav-bar, alert-dialog, bottom-sheet, context-menu) or injected card control are flagged.
    bundle.prototypeSourceContents[cardSource] = originalCard.replace('</slot>', '<button type="button">Act</button></slot>');
    const issues = lintHandBuiltControls(bundle, { includePrimitives: true });
    assert.ok(issues.some(issue => issue.boundary === 'primitive.card' && issue.kind === 'native-control' && issue.primitiveId === 'button'));
    assert.ok(lintPrimitiveHandBuiltControls(bundle).some(issue => issue.boundary === 'primitive.card' && issue.kind === 'native-control' && issue.primitiveId === 'button'));
    assert.deepEqual(lintPrimitiveHandBuiltControls(bundle).some(issue => issue.boundary === 'primitive.button'), false);
    assert.deepEqual(lintPrimitiveHandBuiltControls(bundle).some(issue => issue.boundary === 'primitive.back-button'), false);
    assert.deepEqual(lintPrimitiveHandBuiltControls(bundle).some(issue => issue.boundary === 'primitive.pressable-row'), false);
    assert.deepEqual(lintPrimitiveHandBuiltControls(bundle).some(issue => issue.boundary === 'primitive.tabs'), false);
    assert.deepEqual(lintPrimitiveHandBuiltControls(bundle).some(issue => issue.boundary === 'primitive.segmented-control'), false);
    assert.deepEqual(lintPrimitiveHandBuiltControls(bundle).some(issue => issue.boundary === 'primitive.separator'), false);
    assert.deepEqual(lintPrimitiveHandBuiltControls(bundle).some(issue => issue.boundary === 'primitive.tooltip'), false);

    // Unreadable primitive source emits unreadable-source issue.
    bundle.prototypeSourceContents[cardSource] = `${originalCard}<![CDATA[><button>X</button>`;
    assert.ok(lintPrimitiveHandBuiltControls(bundle).some(issue => issue.boundary === 'primitive.card' && issue.kind === 'unreadable-source'));

    // Missing screen and primitive sources are skipped safely without throwing or returning synthetic items.
    const cleanMissing = structuredClone(bundle);
    cleanMissing.primitives.primitives = cleanMissing.primitives.primitives.filter(p => p.id === 'button' || p.id === 'card');
    cleanMissing.components.components = [];
    cleanMissing.screens.screens = [cleanMissing.screens.screens[0]!];
    delete cleanMissing.prototypeSourceContents[cardSource];
    delete cleanMissing.prototypeSourceContents[cleanMissing.screens.screens[0]!.prototype.source];
    assert.deepEqual(lintHandBuiltControls(cleanMissing, { includePrimitives: true }), []);
  });

  it('enforces primitive composition in strict validation only without breaking baseline validation', async () => {
    const bundle = await loadProjectFromFs('starter/design/blueprint');
    const card = bundle.primitives.primitives.find(primitive => primitive.id === 'card')!;
    const cardSource = card.prototype.source;
    bundle.prototypeSourceContents[cardSource] = bundle.prototypeSourceContents[cardSource].replace('</slot>', '<button type="button">Act</button></slot>');

    assert.equal(validateProject(bundle, { mode: 'baseline' }).ok, true);
    const strict = validateProject(bundle, { mode: 'strict' });
    assert.equal(strict.ok, false);
    assert.ok(strict.errors.some(err => err.includes('primitive.card') && err.includes('hand-builds a native <button>')));
  });
});
