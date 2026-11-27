import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { CONTRACT_RULES, type ContractRule } from '../../src/core/contract-rules';
import { loadProjectFromFs } from '../../src/core/load';
import { migrateProjectFiles } from '../../src/core/migrate';
import type { ValidationResult, ValidationRuleId } from '../../src/core/types';
import { validateProject } from '../../src/prototype/validate-project';
import { withProjectCopy } from '../support/project-copies';

const STARTER = 'starter/design/blueprint';
const MERIDIAN = 'fixtures/valid/meridian-finance/design/blueprint';
const LEDGER_CANDIDATE_CSS = 'prototype/screens/transactions.exploration-ledger-density-comfortable.css';
const TRANSACTIONS_ROOT = '[data-blueprint-screen="transactions"]';
const CARD_HTML = 'prototype/primitives/card.html';
const GLYPH = '<svg viewBox="0 0 1 1"></svg>';
const ROOT = '[data-blueprint-screen="home"]';
const HOME_HTML = 'prototype/screens/home.html';
const HOME_CSS = 'prototype/screens/home.css';
const SHARED_CSS = 'prototype/screens/shared.css';
const CLUSTER_CSS = 'prototype/components/action-cluster.css';
const CLUSTER_ROOT = '[data-blueprint-component="action-cluster"]';
const BASE_CSS = 'prototype/base.css';

type JsonEdit = (value: any) => void;

class Project {
  constructor(private readonly root: string) {}

  async css(rules: string, file = HOME_CSS): Promise<void> {
    const target = path.join(this.root, file);
    await writeFile(target, `${await readFile(target, 'utf8')}\n${rules}\n`);
  }

  async home(inner: string, attributes = ''): Promise<void> {
    await this.write(HOME_HTML, `<main data-blueprint-screen="home" data-blueprint-state="default"${attributes}>${inner}</main>\n`);
  }

  async replace(file: string, from: string, to: string): Promise<void> {
    const target = path.join(this.root, file);
    const text = await readFile(target, 'utf8');
    assert.ok(text.includes(from), `${file} holds no "${from}"`);
    await writeFile(target, text.replace(from, to));
  }

  async write(file: string, text: string): Promise<void> {
    await mkdir(path.dirname(path.join(this.root, file)), { recursive: true });
    await writeFile(path.join(this.root, file), text);
  }

  async json(file: string, edit: JsonEdit): Promise<void> {
    const target = path.join(this.root, file);
    const value = JSON.parse(await readFile(target, 'utf8'));
    edit(value);
    await writeFile(target, `${JSON.stringify(value, null, 2)}\n`);
  }

  async homeScreen(edit: JsonEdit): Promise<void> {
    await this.json('screens.json', value => edit(value.screens.find((screen: { id: string }) => screen.id === 'home')));
  }

  async token(id: string, edit: JsonEdit): Promise<void> {
    await this.json('tokens.json', value => {
      edit(value.tokenGroups.flatMap((group: { tokens: unknown[] }) => group.tokens).find((token: { id: string }) => token.id === id));
    });
  }

  async addPage(id: string, name = 'Extra page'): Promise<void> {
    await this.json('screens.json', value => {
      value.pages.push({ id, name, description: 'Holds the screens of one extra surface.' });
    });
  }

  /** Copies the starter component, so the new one fits each other rule. */
  async addComponent(id: string, options: { name?: string; source?: string; rootId?: string } = {}): Promise<void> {
    const source = options.source ?? `prototype/components/${id}.html`;
    const styles = `prototype/components/${id}.css`;
    await this.write(source, (await readFile(path.join(this.root, 'prototype/components/action-cluster.html'), 'utf8'))
      .replaceAll('action-cluster', id)
      .replace(`data-blueprint-component="${id}"`, `data-blueprint-component="${options.rootId ?? id}"`));
    await this.write(styles, (await readFile(path.join(this.root, 'prototype/components/action-cluster.css'), 'utf8')).replaceAll('action-cluster', id));
    await this.json('components.json', value => {
      const copy = structuredClone(value.components.find((component: { id: string }) => component.id === 'action-cluster'));
      Object.assign(copy, { id, name: options.name ?? 'Extra cluster' });
      copy.prototype = { ...copy.prototype, source, styles: [styles] };
      value.components.push(copy);
    });
  }

  async addInverseVariant(canvas: string): Promise<void> {
    await this.json('components.json', value => {
      const { variants } = value.components.find((component: { id: string }) => component.id === 'action-cluster');
      variants.values[0].description = 'Sits on the page background.';
      variants.values.push({ id: 'inverse', name: 'Inverse', description: 'Sits on the foreground color.', canvas });
    });
  }

  async placeClusterWithGap(gap: string): Promise<void> {
    await this.json('components.json', value => {
      value.components.find((component: { id: string }) => component.id === 'action-cluster').params = [
        { id: 'gap', name: 'Gap', description: 'Sets the space between the buttons.', type: 'length' }
      ];
    });
    await this.css(`${CLUSTER_ROOT} { gap: var(--param-gap, var(--app-space-2)); }`, CLUSTER_CSS);
    await this.home(`<section data-blueprint-section="actions"><blueprint-use kind="component" ref="action-cluster" param-gap="${gap}"></blueprint-use></section>`);
    await this.homeScreen(screen => {
      screen.sections.push({
        id: 'actions',
        name: 'Actions',
        description: 'Holds one action cluster for the rule test.',
        styleRefs: [],
        styleEvidence: [],
        uses: [{ kind: 'component', id: 'action-cluster', reason: 'Holds the actions.' }],
        prototypeOnly: false,
        notes: [],
        implementationHints: [],
        implementationTargets: []
      });
      screen.prototype.renderedUses.push({ kind: 'component', id: 'action-cluster' });
    });
  }

  async addColorToken(id: string, styleRef: string): Promise<void> {
    await this.json('tokens.json', value => {
      value.tokenGroups.find((group: { id: string }) => group.id === 'color').tokens.push({ id, name: 'Extra', type: 'color', value: '#123456', description: 'One more color for the rule test.', styleRef });
    });
  }

  async addColorGroup(id: string, styleRef: string): Promise<void> {
    await this.json('tokens.json', value => {
      value.tokenGroups.push({
        id: 'campaign',
        name: 'Campaign',
        description: 'Colors of one campaign.',
        styleRefs: [],
        notes: [],
        tokens: [{ id, name: 'Campaign color', type: 'color', value: '#123456', description: 'One more color for the rule test.', styleRef }]
      });
    });
  }

  async useIconInHome(glyph: string, attributes = ''): Promise<void> {
    await this.home(`<section data-blueprint-section="art"><blueprint-use kind="primitive" ref="icon"${attributes}>${glyph}</blueprint-use></section>`);
    await this.homeScreen(screen => {
      screen.sections.push({
        id: 'art',
        name: 'Art',
        description: 'One glyph for the rule test.',
        styleRefs: [],
        styleEvidence: [],
        uses: [{ kind: 'primitive', id: 'icon', reason: 'Holds one glyph.' }],
        prototypeOnly: false,
        notes: [],
        implementationHints: [],
        implementationTargets: []
      });
      screen.prototype.renderedUses.push({ kind: 'primitive', id: 'icon' });
    });
  }

  /** The cluster takes these sizes and states, and places its button with these attributes. */
  async clusterPlaces(placement: string, axes: { sizes?: string[]; states?: string[] }): Promise<void> {
    const axisOf = (ids: string[]) => ({ default: ids[0], values: ids.map(id => ({ id, name: id === 'default' ? 'Default' : `Step ${id}`, description: `The ${id} step for the rule test.` })) });
    await this.write('prototype/components/action-cluster.html', `<div data-blueprint-component="action-cluster" data-blueprint-slot="actions"><blueprint-use kind="primitive" ref="button"${placement}><span slot="label">Go</span></blueprint-use></div>\n`);
    await this.json('components.json', value => {
      const cluster = value.components.find((item: { id: string }) => item.id === 'action-cluster');
      if (axes.sizes) cluster.sizes = axisOf(axes.sizes);
      if (axes.states) cluster.states = axisOf(axes.states);
    });
  }

  /** Both starter screens list one more sheet, so that the sheet has two owners. */
  async shareHomeSheet(css: string): Promise<void> {
    await this.write(SHARED_CSS, `${css}\n`);
    await this.json('screens.json', value => {
      for (const screen of value.screens) screen.prototype.styles.push(SHARED_CSS);
    });
  }

  async declareFont(family: string, asset: string): Promise<void> {
    await this.write(asset, 'font');
    await this.json('brand.json', brand => {
      brand.fonts.push({ family, source: 'asset', assets: [asset] });
    });
    await this.homeScreen(screen => {
      screen.prototype.assetRefs.push(asset);
    });
  }
}

interface RuleCase {
  rule: ContractRule;
  /** Underlying rule identifier emitted on the diagnostic when a guard fixture exercises another rule through a shared path. */
  expectedRuleId?: ValidationRuleId;
  /** The small edit that this rule must refuse. */
  mustFail: (project: Project) => Promise<void>;
  /** The exact error text. */
  error: string;
  /** The nearest edit that stays legal. */
  control: (project: Project) => Promise<void>;
  /** The project to copy, when the starter cannot show this rule. */
  fixture?: string;
  /** The error breaks a file contract or a render, so it stops the canvas and `inspo`. */
  stopsCanvas?: true;
  /** Blueprint owns the name of a primitive, so the must-fail case also gets the contract error of the locked name. */
  lockedName?: true;
}

async function baselineResult(edit: (project: Project) => Promise<void>, fixture = STARTER): Promise<ValidationResult> {
  return withProjectCopy(async root => {
    await edit(new Project(root));
    return validateProject(await loadProjectFromFs(root));
  }, fixture);
}

async function baselineErrors(edit: (project: Project) => Promise<void>, fixture = STARTER): Promise<string[]> {
  return (await baselineResult(edit, fixture)).errors;
}

const RULE_CASES: readonly RuleCase[] = [
  {
    rule: 'literal-color',
    mustFail: project => project.css(`${ROOT} { color: #123456; }`),
    error: 'screen.home prototype/screens/home.css color: "#123456" uses a literal color; use a token custom property or declare the literal in prototype.localValueExceptions. Fix: replace "#123456" with var() of a color token in prototype/screens/home.css. Or add { "property": "color", "value": "#123456", "reason": "<why>" } to prototype.localValueExceptions.',
    control: project => project.css(`${ROOT} { color: var(--app-color-foreground); }`)
  },
  {
    rule: 'named-color',
    mustFail: project => project.css(`${ROOT} { color: rebeccapurple; }`),
    error: 'screen.home prototype/screens/home.css color: "rebeccapurple" uses the named color "rebeccapurple". Fix: replace "rebeccapurple" with var() of a color token in prototype/screens/home.css. Or add { "property": "color", "value": "rebeccapurple", "reason": "<why>" } to prototype.localValueExceptions.',
    control: project => project.css(`${ROOT} { color: currentColor; background: transparent; border-color: inherit; outline-color: CanvasText; }`)
  },
  {
    rule: 'restated-token',
    mustFail: project => project.css(`${ROOT} { padding: 16px; }`),
    error: 'screen.home prototype/screens/home.css padding: "16px" restates token --app-space-4; use var(--app-space-4) or declare the literal in prototype.localValueExceptions. Fix: replace "16px" with var(--app-space-4) in prototype/screens/home.css. Or add { "property": "padding", "value": "16px", "reason": "<why>" } to prototype.localValueExceptions.',
    control: project => project.css(`${ROOT} { padding: 17px; }`)
  },
  {
    rule: 'untokenized-value',
    mustFail: project => project.css(`${ROOT} { border-radius: 5px; }`),
    error: 'screen.home prototype/screens/home.css border-radius: "5px" uses an untokenized radius value (5px); use var() of a radius token or a mathematical expression of tokens or declare the literal in prototype.localValueExceptions. Fix: replace "5px" with var() of a radius token or a token math expression in prototype/screens/home.css. Or add { "property": "border-radius", "value": "5px", "reason": "<why>" } to prototype.localValueExceptions.',
    control: project => project.css(`${ROOT} { border-radius: calc(var(--app-radius-sm) + var(--app-stroke-width)); }`)
  },
  {
    rule: 'raw-font-family',
    mustFail: project => project.css(`${ROOT} { font-family: Arial, sans-serif; }`),
    error: 'screen.home prototype/screens/home.css font-family: "Arial, sans-serif" names a font family directly. Fix: replace "Arial, sans-serif" with var() of a typography token, or with inherit, in prototype/screens/home.css. Add the token to tokens.json when none has this family.',
    control: project => project.css(`${ROOT} { font-family: var(--app-font-body); } ${ROOT} p { font-family: inherit; }`)
  },
  {
    rule: 'raw-font-size',
    mustFail: project => project.css(`${ROOT} { font-size: 17px; }`),
    error: 'screen.home prototype/screens/home.css font-size: "17px" sets a raw font size. Fix: replace "17px" with var() of a typography token, or with inherit, in prototype/screens/home.css. Add the token to tokens.json when none has this value.',
    control: project => project.css(`${ROOT} { font: var(--app-type-body); } ${ROOT} p { font-size: inherit; }`)
  },
  {
    rule: 'native-control',
    mustFail: project => project.home('<button>Go</button>'),
    error: 'screen.home prototype/screens/home.html:1 hand-builds a native <button>; use <blueprint-use kind="primitive" ref="button"> or mark a deliberate native control with data-blueprint-native="<reason>". Fix: replace this <button> at line 1 of prototype/screens/home.html with that primitive, or add data-blueprint-native="<reason>" to it.',
    control: project => project.home('<p>Go</p>')
  },
  {
    rule: 'contrast',
    mustFail: project => project.token('foreground', token => {
      token.value = '#f0f0f0';
    }),
    error: 'token-group.color --app-color-foreground (#f0f0f0) on --app-color-background (#fafafa) has contrast 1.09:1; text needs at least 4.5:1. Fix: change the value of --app-color-foreground or --app-color-background in tokens.json until the pair reaches 4.5:1.',
    control: project => project.token('foreground', token => {
      token.value = '#000000';
    })
  },
  {
    rule: 'primitive-set',
    mustFail: project => project.json('primitives.json', value => {
      const text = value.primitives.find((primitive: { id: string }) => primitive.id === 'text');
      value.primitives.push({ ...structuredClone(text), id: 'flash', name: 'Flash' });
    }),
    error: 'primitive "flash" is not in the Blueprint primitive set; rebuild it as a component from primitives. The Blueprint primitive set is closed: it is themed through tokens, and app-specific pieces are components built from primitives. Fix: move "flash" from primitives.json to components.json, and build it from base primitives.',
    control: project => project.json('primitives.json', value => {
      value.primitives.find((primitive: { id: string }) => primitive.id === 'icon').variants.values.push({ id: 'quiet', name: 'Quiet', description: 'One more variant for the rule test.' });
    })
  },
  {
    rule: 'inline-style',
    mustFail: project => project.home('', ' style="color: var(--app-color-foreground)"'),
    error: 'screen.home prototype/screens/home.html:1 has a style attribute on <main>. Fix: delete this style attribute, and set its declarations in a rule of prototype/screens/home.css.',
    control: project => project.home('', ' class="home__body"')
  },
  {
    rule: 'style-element',
    mustFail: project => project.home('<style>p { margin: 0; }</style>'),
    error: 'screen.home prototype/screens/home.html:1 has a <style> element. Fix: delete this <style> element, and move its rules to prototype/screens/home.css.',
    control: project => project.home('<!-- A rule belongs in the stylesheet. -->')
  },
  {
    rule: 'undeclared-variable',
    mustFail: project => project.css(`${ROOT} { margin: var(--missing); }`),
    error: 'screen.home prototype/screens/home.css margin: "var(--missing)" reads --missing, which no token declares. Fix: replace var(--missing) with var() of a token in prototype/screens/home.css. When no token fits, add a token with styleRef "--app-<group>-<token>" to tokens.json, and read that name in the var().',
    control: project => project.css(`${ROOT} { margin: var(--blueprint-safe-area-top) var(--app-space-2); }`)
  },
  {
    rule: 'local-custom-property',
    mustFail: project => project.css(`${ROOT} { --gutter: 4px; }`),
    error: 'screen.home prototype/screens/home.css declares the custom property --gutter. Fix: delete this declaration from prototype/screens/home.css, and use var() of a token in tokens.json where the stylesheet reads --gutter.',
    control: project => project.css(`${ROOT} { margin: calc(var(--app-space-2) * 2); }`)
  },
  {
    rule: 'whole-value-exception',
    expectedRuleId: 'literal-color',
    mustFail: async project => {
      await project.css(`${ROOT} { color: #123456; }`);
      await project.homeScreen(screen => {
        screen.prototype.localValueExceptions = [{ property: 'color', value: '#', reason: 'A partial value must not hide the color.' }];
      });
    },
    error: 'screen.home prototype/screens/home.css color: "#123456" uses a literal color; use a token custom property or declare the literal in prototype.localValueExceptions. Fix: replace "#123456" with var() of a color token in prototype/screens/home.css. Or add { "property": "color", "value": "#123456", "reason": "<why>" } to prototype.localValueExceptions.',
    control: async project => {
      await project.css(`${ROOT} { color: #123456; }`);
      await project.homeScreen(screen => {
        screen.prototype.localValueExceptions = [{ property: 'color', value: '#123456', reason: 'The whole value names this one color.' }];
      });
    }
  },
  {
    rule: 'unmatched-exception',
    mustFail: project => project.homeScreen(screen => {
      screen.prototype.localValueExceptions = [{ property: 'color', value: '#123456', reason: 'No declaration in the sheet has this value.' }];
    }),
    error: 'screen.home prototype.localValueExceptions entry { "property": "color", "value": "#123456" } matches no whole declaration in the stylesheets of this boundary. Fix: set value to the whole declaration value as a stylesheet writes it, or delete this entry.',
    control: async project => {
      await project.css(`${ROOT} { transform: rotate(-1.6deg); }`);
      await project.homeScreen(screen => {
        screen.prototype.localValueExceptions = [{ property: 'transform', value: 'rotate(-1.6deg)', reason: 'The sheet has this whole value.' }];
      });
    }
  },
  {
    rule: 'inline-svg',
    mustFail: project => project.home('<svg viewBox="0 0 1 1"></svg>'),
    error: 'screen.home prototype/screens/home.html:1 has an inline <svg> outside a reusable and outside a slot. Fix: put this <svg> in <blueprint-use kind="primitive" ref="icon">, and add role="img" aria-label="<name>" to it when the drawing has a meaning, or replace it with a <blueprint-use kind="brand-mark"> of a mark in brand.json when it is a logo.',
    control: project => project.useIconInHome('<svg viewBox="0 0 1 1"></svg>')
  },
  {
    rule: 'parallel-palette',
    mustFail: project => project.addColorGroup('background', '--app-campaign-background'),
    error: 'tokenGroup.campaign tokens.json color token "background" restates the role "color.background". Fix: delete this token from tokens.json, and change the value of "color.background", or give this token an id that names its new meaning.',
    control: project => project.addColorGroup('campaign-background', '--app-campaign-background')
  },
  {
    rule: 'token-prefix',
    mustFail: project => project.addColorToken('extra', '--brand-extra'),
    error: 'tokenGroup.color tokens.json token "extra" has styleRef "--brand-extra", which starts a second namespace. Fix: set styleRef of this token to "--app-color-extra".',
    control: project => project.addColorToken('extra', '--app-color-extra')
  },
  {
    rule: 'placeholder-text',
    mustFail: project => project.homeScreen(screen => {
      screen.notes = ['Write <why> here.'];
    }),
    error: 'screens.json screens[0].notes[0] holds the placeholder "<why>". Fix: replace "<why>" at screens[0].notes[0] in screens.json with the real text or path.',
    control: project => project.homeScreen(screen => {
      screen.notes = ['Names each step as <hue>-<n> for the palette.'];
    })
  },
  {
    rule: 'asset-attribute',
    stopsCanvas: true,
    mustFail: project => project.home('<img srcset="x.png 2x" alt="">'),
    error: 'Prototype source graph starter-app/screen/home state "default" cannot compile: Prototype source "prototype/screens/home.html" has srcset="x.png 2x" on <img>, which loads a file without an asset declaration. Fix: delete srcset from this tag, and show the file through src on an <img> with the file in prototype.assetRefs.',
    control: project => project.write('prototype/primitives/icon.html', '<span data-blueprint-primitive="icon" aria-hidden="true"><slot><svg viewBox="0 0 1 1"><symbol id="dot"></symbol><use href="#dot"></use></svg></slot></span>\n')
  },
  {
    rule: 'class-attribute-selector',
    mustFail: project => project.css(`${ROOT} [class~="button__label"] { opacity: 0.5; }`),
    error: `screen.home prototype/screens/home.css selector "${ROOT} [class~="button__label"]" reads the class attribute, so the reach rules cannot read this class. Fix: select this class with a dot, as ".name", in prototype/screens/home.css.`,
    control: project => project.css(`${ROOT} .home__label { opacity: 0.5; }`)
  },
  {
    rule: 'presentational-markup',
    mustFail: project => project.home('<table bgcolor="#123456"></table>'),
    error: 'screen.home prototype/screens/home.html:1 has bgcolor="#123456" on <table>. Fix: delete bgcolor from this tag, and set this color with a token in prototype/screens/home.css.',
    control: project => project.home('<table></table>')
  },
  {
    rule: 'unparsed-stylesheet',
    mustFail: project => project.css(`${ROOT} { color: var(--app-color-foreground);`),
    error: 'screen.home prototype/screens/home.css cannot be parsed, so Blueprint cannot check its rules. Fix: close each block and each string in prototype/screens/home.css.',
    control: project => project.css(`${ROOT} { color: var(--app-color-foreground); }`)
  },
  {
    rule: 'selector-root',
    mustFail: project => project.css('.stray { margin: 0; }'),
    error: 'screen.home prototype/screens/home.css selector ".stray" does not start at the root of screen "home". Fix: start this selector with [data-blueprint-screen="home"] in prototype/screens/home.css, or move this rule to the stylesheet of the boundary that it styles.',
    control: project => project.css(`${ROOT} .stray { margin: 0; } .home__part { margin: 0; } :where(${ROOT}) .other { margin: 0; }`)
  },
  {
    rule: 'unnamed-owner',
    mustFail: project => project.shareHomeSheet(`${ROOT} .home__part { margin: 0; }`),
    error: `screen.web-home prototype.styles lists ${SHARED_CSS}, but no selector in ${SHARED_CSS} starts at the root [data-blueprint-screen="web-home"], so that sheet styles nothing of this screen. Fix: start each selector that must style this screen with [data-blueprint-screen="web-home"], or with a :where() that lists it, in ${SHARED_CSS}. Or delete ${SHARED_CSS} from prototype.styles of screen "web-home".`,
    control: project => project.shareHomeSheet(`:where(${ROOT}, [data-blueprint-screen="web-home"]) .home__part { margin: 0; }`)
  },
  {
    rule: 'reach-root',
    mustFail: project => project.css(`${ROOT} [data-blueprint-primitive="button"] { color: var(--app-color-foreground); }`),
    error: 'screen.home prototype/screens/home.css selector "[data-blueprint-screen="home"] [data-blueprint-primitive="button"]" reaches the root of primitive "button" and sets color. Fix: delete color from this rule in prototype/screens/home.css, and add a variant with them to that reusable. A rule on another root sets only margin, size, position, inset, z-index, translate, flex and grid placement, order, self alignment, and display: none.',
    control: project => project.css(`${ROOT} [data-blueprint-primitive="button"] { margin-top: var(--app-space-2); align-self: end; order: 1; }`)
  },
  {
    rule: 'reach-through',
    mustFail: project => project.css(`${ROOT} [data-blueprint-primitive="button"] span { margin: 0; }`),
    error: 'screen.home prototype/screens/home.css selector "[data-blueprint-screen="home"] [data-blueprint-primitive="button"] span" reaches inside primitive "button". Fix: delete this rule from prototype/screens/home.css, and add a variant to that reusable in its own stylesheet.',
    control: project => project.css(`${ROOT} .home__action span { margin: 0; }`)
  },
  {
    rule: 'reach-forwarded',
    mustFail: async project => {
      await project.useIconInHome(GLYPH, ' class="home__glyph"');
      await project.css(`${ROOT} .home__glyph { color: var(--app-color-foreground); }`);
    },
    error: 'screen.home prototype/screens/home.css selector "[data-blueprint-screen="home"] .home__glyph" reaches the root that <blueprint-use class="home__glyph"> places, and sets color. Fix: delete color from this rule in prototype/screens/home.css, and add a variant with them to that reusable in its own stylesheet.',
    control: async project => {
      await project.useIconInHome(GLYPH, ' class="home__glyph"');
      await project.css(`${ROOT} .home__glyph { margin-top: var(--app-space-2); align-self: end; }`);
    }
  },
  {
    rule: 'reach-foreign-part',
    mustFail: project => project.css(`${ROOT} .button__label { margin: 0; }`),
    error: 'screen.home prototype/screens/home.css selector "[data-blueprint-screen="home"] .button__label" selects the class "button__label" in the namespace of primitive "button". Fix: delete this rule from prototype/screens/home.css, and add a variant to that reusable in its own stylesheet.',
    control: project => project.css(`${ROOT} .home__label { margin: 0; }`)
  },
  {
    rule: 'reach-descendant',
    mustFail: async project => {
      await project.useIconInHome(GLYPH);
      await project.css(`${ROOT} svg { display: block; }`);
    },
    error: 'screen.home prototype/screens/home.css selector "[data-blueprint-screen="home"] svg" has a type or universal subject after a descendant combinator, and the element before that combinator can hold a reusable that this boundary places. Blueprint does not read the source of a placed reusable, so it cannot tell that the subject stays outside it. Fix: write "[data-blueprint-screen="home"] > svg" in place of this selector in prototype/screens/home.css, so that the subject is a child of an element that this boundary owns. Or select a class of this boundary.',
    control: async project => {
      await project.useIconInHome(GLYPH);
      await project.css(`${ROOT} > section { display: block; }`);
    }
  },
  {
    rule: 'svg-paint-attribute',
    mustFail: project => project.useIconInHome('<svg viewBox="0 0 1 1"><path d="M0 0" fill="#123456"></path></svg>'),
    error: 'screen.home prototype/screens/home.html:1 has fill="#123456" on <path>. Fix: set fill to "none", "currentColor", or var() of a token in tokens.json.',
    control: project => project.useIconInHome('<svg viewBox="0 0 1 1"><path d="M0 0" fill="currentColor" stroke="none" color="var(--app-color-foreground)"></path></svg>')
  },
  {
    rule: 'exploration-candidate',
    expectedRuleId: 'important',
    fixture: MERIDIAN,
    mustFail: project => project.css(`${TRANSACTIONS_ROOT} { margin: 0 !important; }`, LEDGER_CANDIDATE_CSS),
    error: `exploration.ledger-density candidate.comfortable: screen.transactions ${LEDGER_CANDIDATE_CSS} margin: "0 !important" uses !important. Fix: delete !important from this declaration in ${LEDGER_CANDIDATE_CSS}.`,
    control: project => project.css('[data-blueprint-screen="home"] { margin: 0 !important; }', 'prototype/screens/home.history-home-v1.css')
  },
  {
    rule: 'important',
    mustFail: project => project.css(`${ROOT} { color: var(--app-color-foreground) !important; }`),
    error: 'screen.home prototype/screens/home.css color: "var(--app-color-foreground) !important" uses !important. Fix: delete !important from this declaration in prototype/screens/home.css.',
    control: project => project.css(`${ROOT} { color: var(--app-color-foreground); }`)
  },
  {
    rule: 'token-value-type',
    stopsCanvas: true,
    mustFail: project => project.token('space-1', token => {
      token.value = 'wide';
    }),
    error: 'tokenGroup.space.token.space-1.value "wide" is not a length, a percentage, 0, or a math function, so it does not fit type "space". Fix: set value to a length, a percentage, 0, or a math function, such as "8px", or set type to the type that this value has.',
    control: project => project.token('space-1', token => {
      token.value = 'calc(2px + 2px)';
    })
  },
  {
    rule: 'brand-font-list',
    stopsCanvas: true,
    mustFail: project => project.json('brand.json', brand => {
      brand.fonts.push({ family: 'Georgia', source: 'system', assets: ['brand/georgia.woff2'] });
    }),
    error: 'brand.fonts[3].assets must be empty for a system font. Fix: set assets to [], or set source to "asset".',
    control: project => project.json('brand.json', brand => {
      brand.fonts.push({ family: 'Georgia', source: 'system', assets: [] });
    })
  },
  {
    rule: 'id-length',
    mustFail: project => project.addPage('word-word-word-word-word-word-word-wo'),
    error: 'page.word-word-word-word-word-word-word-wo id is 37 characters, over the limit of 36. Fix: rename it to 36 characters or fewer.',
    control: project => project.addPage('word-word-word-word-word-word-word-w')
  },
  {
    rule: 'id-placeholder',
    mustFail: project => project.addPage('temp-page'),
    error: 'page.temp-page id holds the placeholder word "temp". Fix: rename it with a word that says what it is.',
    control: project => project.addPage('temperature-page')
  },
  {
    rule: 'id-trailing-number',
    mustFail: project => project.addPage('section-2'),
    error: 'page.section-2 id ends in a number. Fix: rename it with a word that says how it differs.',
    control: project => project.addPage('section-second')
  },
  {
    rule: 'id-version-word',
    mustFail: project => project.addPage('web-old'),
    error: 'page.web-old id holds the version word "old". Fix: remove the word. A numbered screen version ends in -v<version>, with the same number, 2 or greater, in its version field.',
    control: project => project.addPage('web-older')
  },
  {
    rule: 'id-generated',
    mustFail: project => project.addComponent('card-a1b2c3d4'),
    error: 'component.card-a1b2c3d4 id holds the generated part "a1b2c3d4". Fix: rename it with words that say what it is.',
    control: project => project.addComponent('card-facade')
  },
  {
    rule: 'screen-name-word',
    lockedName: true,
    mustFail: project => project.homeScreen(screen => {
      screen.name = 'Home v2';
    }),
    error: 'screen.home has the name "Home v2", which holds the version word "v2". Fix: remove the word from the name, and write the number in the version field of screen.home.',
    control: project => project.homeScreen(screen => {
      screen.name = 'Home overview';
    })
  },
  {
    rule: 'screen-name-version',
    mustFail: project => project.json('screens.json', value => {
      value.screens[1].name = value.screens[0].name;
    }),
    error: 'screen.web-home has the name "Mobile base", and version 1, which screen.home has too. Fix: give screen.web-home another name. Only numbered versions of one route keep a shared name, each with its own version.',
    control: project => project.json('screens.json', value => {
      value.screens[1].name = 'Front door';
    })
  },
  {
    rule: 'primitive-name',
    lockedName: true,
    mustFail: project => project.json('primitives.json', value => {
      value.primitives[1].name = value.primitives[0].name;
    }),
    error: 'primitive.input has the name "Button", which primitive.button has too. Fix: give primitive.input another name.',
    control: () => Promise.resolve()
  },
  {
    rule: 'component-name',
    mustFail: project => project.addComponent('extra-cluster', { name: 'Action cluster' }),
    error: 'component.extra-cluster has the name "Action cluster", which component.action-cluster has too. Fix: give component.extra-cluster another name.',
    control: project => project.addComponent('extra-cluster', { name: 'Extra cluster' })
  },
  {
    rule: 'page-name',
    mustFail: project => project.addPage('other-web', 'Web'),
    error: 'page.other-web has the name "Web", which page.web has too. Fix: give page.other-web another name.',
    control: project => project.addPage('other-web', 'Other web')
  },
  {
    rule: 'component-id-shared',
    mustFail: project => project.addComponent('button'),
    error: 'component.button has the id of a primitive. Fix: rename the component with a word that says how it differs from primitive.button.',
    control: project => project.addComponent('button-cluster')
  },
  {
    rule: 'reusable-source-path',
    mustFail: project => project.addComponent('extra-cluster', { source: 'prototype/shared/extra-cluster.html' }),
    error: 'component.extra-cluster.prototype.source is "prototype/shared/extra-cluster.html". Fix: move the file to "prototype/components/extra-cluster.html", and set source to that path.',
    control: project => project.addComponent('extra-cluster', { source: 'prototype/components/extra-cluster.html' })
  },
  {
    rule: 'reusable-root-id',
    mustFail: project => project.addComponent('extra-cluster', { rootId: 'other-cluster' }),
    error: 'component.extra-cluster root element in prototype/components/extra-cluster.html has data-blueprint-component="other-cluster". Fix: set data-blueprint-component="extra-cluster" on the root element.',
    control: project => project.addComponent('extra-cluster', { rootId: 'extra-cluster' })
  },
  {
    rule: 'id-kebab-case',
    mustFail: project => project.json('manifest.json', value => {
      value.framePresets.push({ ...value.framePresets[0], id: 'Wide_Frame' });
    }),
    error: 'framePreset.Wide_Frame id "Wide_Frame" is not kebab-case. Fix: rename it to "wide-frame", in its declaration and in each place that names it.',
    control: project => project.json('manifest.json', value => {
      value.framePresets.push({ ...value.framePresets[0], id: 'wide-frame' });
    })
  },
  {
    rule: 'single-value-axis',
    mustFail: project => project.json('components.json', value => {
      value.components[0].states = { default: 'normal', values: [{ id: 'normal', name: 'Normal', description: 'At rest.' }] };
    }),
    error: 'component.action-cluster.states has one value, "normal". Fix: run the migrate tool, which renames the value to "default" and rewrites its placements and selectors. If the value stays, rename it to "default" by hand in the declaration, in each placement, and in each selector.',
    control: project => project.json('components.json', value => {
      value.components[0].states = { default: 'default', values: [{ id: 'default', name: 'Default', description: 'At rest.' }] };
    })
  },
  {
    rule: 'font-family-declared',
    mustFail: project => project.token('font-body', token => {
      token.value = '"Comic Neue", sans-serif';
    }),
    error: 'tokenGroup.typography.token.font-body.value names the font family "Comic Neue", which brand.json does not declare. Fix: add { "family": "Comic Neue", "source": "system", "assets": [] } to fonts in brand.json, with source "asset" and its files when the project holds the font.',
    control: project => project.token('font-body', token => {
      token.value = 'ui-sans-serif, sans-serif';
    })
  },
  {
    rule: 'font-face-asset',
    stopsCanvas: true,
    mustFail: project => project.css('@font-face { font-family: "Inter"; src: url("../assets/inter.woff2"); }'),
    error: 'prototype/screens/home.css @font-face "Inter" loads "prototype/assets/inter.woff2", which brand.fonts does not declare. Fix: add "prototype/assets/inter.woff2" to the assets of the "Inter" entry in fonts of brand.json, with source "asset".',
    control: async project => {
      await project.declareFont('Inter', 'prototype/assets/inter.woff2');
      await project.css('@font-face { font-family: "Inter"; src: url("../assets/inter.woff2"); }');
    }
  },
  {
    rule: 'axis-forwarding',
    stopsCanvas: true,
    mustFail: project => project.clusterPlaces(' size="@size"', { sizes: ['md', 'xl', 'xxl'] }),
    error: 'component.action-cluster prototype/components/action-cluster.html:1 forwards its size to primitive "button" with size="@size", and primitive "button" does not declare the sizes "xl", "xxl". Fix: add "xl", "xxl" to sizes.values of primitive "button", or remove them from sizes.values of component "action-cluster".',
    control: project => project.clusterPlaces(' size="@size"', { sizes: ['md', 'lg'] })
  },
  {
    rule: 'variant-list',
    stopsCanvas: true,
    mustFail: project => project.clusterPlaces(' variant="secondary secondary"', {}),
    error: 'Prototype source graph starter-app/component/action-cluster state "default" cannot compile: primitive "button" receives variant="secondary secondary", which lists "secondary" twice. Fix: write each variant once in this list, as variant="secondary".',
    control: project => project.clusterPlaces(' variant="secondary outline"', {})
  },
  {
    rule: 'variant-selector',
    mustFail: project => project.css(`${CLUSTER_ROOT}[data-blueprint-variant="default"] { gap: inherit; }`, CLUSTER_CSS),
    error: `component.action-cluster ${CLUSTER_CSS} selector "${CLUSTER_ROOT}[data-blueprint-variant="default"]" selects a variant with [data-blueprint-variant="default"], which matches only a placement with that one variant. Fix: write [data-blueprint-variant~="default"] in ${CLUSTER_CSS}, or run the migrate tool, which rewrites each one.`,
    control: project => project.css(`${CLUSTER_ROOT}[data-blueprint-variant~="default"] { gap: inherit; }`, CLUSTER_CSS)
  },
  {
    rule: 'icon-label',
    stopsCanvas: true,
    mustFail: project => project.useIconInHome(GLYPH, ' role="img" aria-label=""'),
    error: 'Prototype source graph starter-app/screen/home state "default" cannot compile: primitive "icon" receives an empty aria-label. Fix: write the name of the drawing in aria-label, as aria-label="Upload complete", or remove role and aria-label when the drawing is decorative.',
    control: project => project.useIconInHome(GLYPH, ' role="img" aria-label="Upload complete"')
  },
  {
    rule: 'base-sheet',
    mustFail: project => project.css('.home__title { margin: 0; }', BASE_CSS),
    error: 'project.root prototype/base.css selector ".home__title" selects a class. A base sheet selects only :root, html, body, type selectors, *, and their pseudo-elements. Fix: move this rule to a sheet of the reusable or the screen that owns the element.',
    control: project => project.css('h1 { margin: 0; }', BASE_CSS)
  },
  {
    rule: 'variant-canvas',
    stopsCanvas: true,
    mustFail: project => project.addInverseVariant('color.missing'),
    error: 'component.action-cluster.variants.inverse.canvas "color.missing" names no token in tokens.json. Fix: set canvas to the id of a color token, such as "color.surface", or delete canvas.',
    control: project => project.addInverseVariant('color.foreground')
  },
  {
    rule: 'param-value',
    stopsCanvas: true,
    mustFail: project => project.placeClusterWithGap('wide'),
    error: 'Prototype source graph starter-app/screen/home state "default" cannot compile: component "action-cluster" received param-gap="wide", which is not a length. Fix: set param-gap to a length, such as "12px".',
    control: project => project.placeClusterWithGap('12px')
  },
  {
    rule: 'token-media',
    stopsCanvas: true,
    mustFail: project => project.token('space-1', token => {
      token.media = [{ query: 'min-width: 600px', value: '8px' }];
    }),
    error: 'tokenGroup.space.token.space-1.media[0].query "min-width: 600px" is not a media query. Fix: write the conditions in parentheses, such as "(min-width: 600px)".',
    control: project => project.token('space-1', token => {
      token.media = [{ query: '(min-width: 600px)', value: '8px' }];
    })
  },
  {
    rule: 'scale-monotonicity',
    mustFail: project => project.token('space-2', token => {
      token.value = '20px';
    }),
    error: 'token-group.space --app-space-3 (12px, 12px) steps below --app-space-2 (20px, 20px). Fix: increase --app-space-3 or decrease --app-space-2 in tokens.json so the ordered scale stays monotonic.',
    control: project => project.token('space-2', token => {
      token.value = '10px';
    })
  },
  {
    rule: 'typography-line-height',
    mustFail: project => project.token('body-line-height', token => {
      token.value = '0.9';
    }),
    error: 'token-group.typography --app-type-body-line-height (0.9) has line-height ratio 0.9 for the body tier; readable body text stays between 1.3 and 2. Fix: set the line-height of --app-type-body-line-height in tokens.json to a value between 1.3 and 2.',
    control: project => project.token('body-line-height', token => {
      token.value = '1.6';
    })
  },
  {
    rule: 'surface-progression',
    mustFail: project => project.token('depth-step', token => {
      token.value = '0.02';
    }),
    error: 'token-group.color --app-color-surface-2 (OKLCH L 1) does not progress monotonically darker from --app-color-surface (OKLCH L 1). Fix: adjust --app-surface-depth-step (negative, such as -0.021) or update --app-color-surface-2 in tokens.json so nested surfaces separate cleanly in OKLCH lightness.',
    control: project => project.token('depth-step', token => {
      token.value = '-0.03';
    })
  }
];

describe('contract rule table', () => {
  it('holds one must-fail case and one control case for each rule id', () => {
    assert.deepEqual(RULE_CASES.map(item => item.rule).sort(), [...CONTRACT_RULES].sort());
  });

  for (const item of RULE_CASES) {
    it(`${item.rule} refuses its must-fail case with the exact error`, async () => {
      const result = await baselineResult(item.mustFail, item.fixture);
      assert.ok(result.errors.includes(item.error), result.errors.join('\n'));
      assert.match(item.error, /Fix: /);
      assert.equal(result.ok, false);
      assert.deepEqual(result.errors, [...result.contractErrors, ...result.styleErrors]);
      assert.deepEqual(result.diagnostics.map(diagnostic => diagnostic.message), result.errors);
      const diagnostic = result.diagnostics.find(itemDiagnostic => itemDiagnostic.message === item.error);
      assert.ok(diagnostic, `missing diagnostic for ${item.rule}`);
      assert.equal(diagnostic.ruleId, item.expectedRuleId ?? item.rule);
      assert.equal(diagnostic.category, item.stopsCanvas ? 'contract' : 'style');
      if (item.stopsCanvas) {
        assert.ok(result.contractErrors.includes(item.error), `${item.rule} must stop the canvas`);
      } else if (!item.lockedName) {
        assert.deepEqual(result.contractErrors, [], `${item.rule} must leave the canvas open`);
      }
    });

    it(`${item.rule} passes its control case`, async () => {
      assert.deepEqual(await baselineErrors(item.control, item.fixture), []);
    });
  }
});

interface ExtraCase {
  name: string;
  edit: (project: Project) => Promise<void>;
  /** The text that one error must hold, or nothing when the edit is legal. */
  error?: string;
}

const svgIcon = (inner: string): string => `<span data-blueprint-primitive="icon" aria-hidden="true"><slot><svg viewBox="0 0 1 1">${inner}</svg></slot></span>\n`;

const FONT_SHEET = 'prototype/styles/fonts.css';

/** A font sheet first in the list holds no rule, so a Fix that names the first sheet sends the agent to the wrong file. */
async function homeStylesAfterFontSheet(project: Project, styles: readonly string[]): Promise<void> {
  await project.write(FONT_SHEET, '/* Font faces load here. */\n');
  await project.homeScreen(screen => {
    screen.prototype.styles = [FONT_SHEET, ...styles];
  });
}

const EXTRA_CASES: readonly ExtraCase[] = [
  { name: 'a class attribute prefix selector fails', edit: project => project.css(`${ROOT} [class^="button__"] { opacity: 0.5; }`), error: 'reads the class attribute' },
  { name: 'a class attribute selector in a branch fails', edit: project => project.css(`${ROOT} :is([CLASS*="button"]) { opacity: 0.5; }`), error: 'reads the class attribute' },
  { name: 'a class attribute selector before the subject fails', edit: project => project.css(`${ROOT} [class~="button__label"] span { opacity: 0.5; }`), error: 'reads the class attribute' },
  { name: 'a font element fails', edit: project => project.home('<font face="Georgia">Go</font>'), error: 'has a <font> element' },
  { name: 'a style attribute fix names the sheet of the boundary, not the first sheet', edit: async project => {
    await homeStylesAfterFontSheet(project, [HOME_CSS]);
    await project.home('', ' style="color: var(--app-color-foreground)"');
  }, error: `has a style attribute on <main>. Fix: delete this style attribute, and set its declarations in a rule of ${HOME_CSS}.` },
  { name: 'a style element fix names the sheet of the boundary, not the first sheet', edit: async project => {
    await homeStylesAfterFontSheet(project, [HOME_CSS]);
    await project.home('<style>p { margin: 0; }</style>');
  }, error: `has a <style> element. Fix: delete this <style> element, and move its rules to ${HOME_CSS}.` },
  { name: 'a presentational markup fix names the sheet of the boundary, not the first sheet', edit: async project => {
    await homeStylesAfterFontSheet(project, [HOME_CSS]);
    await project.home('<table bgcolor="#123456"></table>');
  }, error: `Fix: delete bgcolor from this tag, and set this color with a token in ${HOME_CSS}.` },
  { name: 'a style attribute fix names the last sheet with a rule when no sheet has the name of the source', edit: async project => {
    await project.write('prototype/screens/layout.css', `${ROOT} { margin: 0; }\n`);
    await homeStylesAfterFontSheet(project, ['prototype/screens/layout.css']);
    await project.home('', ' style="color: var(--app-color-foreground)"');
  }, error: 'and set its declarations in a rule of prototype/screens/layout.css.' },
  { name: 'a color attribute on a rule fails', edit: project => project.home('<hr color="#123456">'), error: 'has color="#123456" on <hr>' },
  { name: 'a border color attribute fails', edit: project => project.home('<table bordercolor="red"></table>'), error: 'has bordercolor="red" on <table>' },
  { name: 'a color attribute on an svg stays legal', edit: project => project.useIconInHome('<svg viewBox="0 0 1 1" color="currentColor"></svg>') },
  { name: 'a background attribute fails as an undeclared file', edit: project => project.home('<table><tr><td background="x.png"></td></tr></table>'), error: 'has background="x.png" on <td>, which loads a file without an asset declaration' },
  { name: 'a string in image-set fails as an undeclared file', edit: project => project.css(`${ROOT} { background-image: image-set("x.png" 1x); }`), error: 'Prototype resource "x.png"' },
  { name: 'a string in a prefixed image-set fails as an undeclared file', edit: project => project.css(`${ROOT} { background-image: -webkit-image-set("x.png" 1x); }`), error: 'Prototype resource "x.png"' },
  { name: 'a screen name with a spelled version fails', edit: project => project.homeScreen(screen => {
    screen.name = 'Home version 2';
  }), error: 'holds the version word "version 2"' },
  { name: 'a role of a control primitive fails', edit: project => project.home('<p role="button" tabindex="0">Go</p>'), error: 'hand-builds a native <p role="button">; use <blueprint-use kind="primitive" ref="button">' },
  { name: 'a role in upper case fails', edit: project => project.home('<p role="BUTTON" tabindex="0">Go</p>'), error: 'hand-builds a native <p role="BUTTON">' },
  { name: 'a role with a marked reason stays legal', edit: project => project.home('<p role="button" tabindex="0" data-blueprint-native="A rule test needs this.">Go</p>') },
  { name: 'a role in the slot of a reusable stays legal', edit: project => project.useIconInHome('<svg viewBox="0 0 1 1" role="radio"></svg>') },
  { name: 'a role with no control primitive stays legal', edit: project => project.home('<p role="note">Go</p>') },
  { name: 'a named color in a shorthand fails', edit: project => project.css(`${ROOT} { border: 1px solid tomato; }`), error: 'uses the named color "tomato"' },
  { name: 'a color() value in a sheet fails', edit: project => project.css(`${ROOT} { color: oklch(50% 0.1 200); }`), error: 'uses a literal color' },
  { name: 'a font shorthand with a raw size fails', edit: project => project.css(`${ROOT} { font: 600 17px/1.3 var(--app-font-body); }`), error: 'sets a raw font size' },
  { name: 'a font shorthand with a raw family fails', edit: project => project.css(`${ROOT} { font: var(--app-type-body); font-family: "Georgia"; }`), error: 'names a font family directly' },
  { name: 'a raw font size stays an error with an exception', edit: async project => {
    await project.css(`${ROOT} { font-size: 17px; }`);
    await project.homeScreen(screen => {
      screen.prototype.localValueExceptions = [{ property: 'font-size', value: '17px', reason: 'An exception does not excuse a raw size.' }];
    });
  }, error: 'sets a raw font size' },
  { name: 'an exception value matches after whitespace collapse', edit: async project => {
    await project.css(`${ROOT} { padding: 16px   17px; }`);
    await project.homeScreen(screen => {
      screen.prototype.localValueExceptions = [{ property: 'padding', value: '16px 17px', reason: 'This whole value is local to the art.' }];
    });
  } },
  { name: 'a unique composition length stays legal on a screen', edit: project => project.css(`${ROOT} { width: 321px; gap: 13px; }`) },
  { name: 'an untokenized spacing literal fails inside a primitive', edit: project => project.css('[data-blueprint-primitive="icon"] { gap: 13px; }', 'prototype/primitives/icon.css'), error: 'uses an untokenized spacing value (13px)' },
  { name: 'relative oklch color from a token variable stays legal', edit: project => project.css(`${ROOT} { background: oklch(from var(--app-color-surface) calc(l - 0.04) c h); }`) },
  { name: 'math expressions combining tokens stay legal', edit: project => project.css('[data-blueprint-primitive="icon"] { padding: calc(var(--app-space-1) / 2); border-radius: max(0px, var(--app-radius-md) - var(--app-space-1)); }', 'prototype/primitives/icon.css') },
  { name: 'math expressions smuggling raw non-zero lengths fail', edit: project => project.css('[data-blueprint-primitive="icon"] { padding: calc(var(--app-space-1) + 5px); }', 'prototype/primitives/icon.css'), error: 'uses an untokenized spacing value' },
  { name: 'visual chrome on a screen rejects raw weight, shadow, and border style', edit: project => project.css(`${ROOT} { font-weight: 600; }`), error: 'uses an untokenized typography value (600)' },
  { name: '!important fails in a primitive sheet too', edit: project => project.css('[data-blueprint-primitive="icon"] { margin: 0 !important; }', 'prototype/primitives/icon.css'), error: 'uses !important' },
  { name: 'a selector of a primitive sheet starts at its root', edit: project => project.css('.stray { margin: 0; }', 'prototype/primitives/icon.css'), error: 'does not start at the root of primitive "icon"' },
  { name: 'a :where() branch outside the root fails', edit: project => project.css(`:where(${ROOT}, .stray) .part { margin: 0; }`), error: 'does not start at the root of screen "home"' },
  { name: 'a shared sheet with no style rule stays legal for each owner', edit: project => project.shareHomeSheet('/* Shared notes. */') },
  { name: 'a shared sheet with a font face serves each owner', edit: project => project.shareHomeSheet(`@font-face { font-family: "Inter"; }\n${ROOT} .home__part { margin: 0; }`) },
  { name: 'a nested selector outside its parent fails selector-root', edit: project => project.css(`${ROOT} { :not(&) { margin: 0; } }`), error: `screen.home ${HOME_CSS} selector ":not(&)" nested in "${ROOT}" does not start at the root of screen "home". Fix: start this nested selector with & in ${HOME_CSS}, so that it starts at its parent rule. Or move this rule to the stylesheet of the boundary that it styles.` },
  { name: 'a nested selector with & after its start fails selector-root', edit: project => project.css(`${ROOT} { .stray:not(&) { margin: 0; } }`), error: 'selector ".stray:not(&)" nested in' },
  { name: 'a nested sibling of the parent root fails selector-root', edit: project => project.css(`${ROOT} { & + .stray { margin: 0; } }`), error: 'selector "& + .stray" nested in' },
  { name: 'a sibling of the root fails selector-root', edit: project => project.css(`${ROOT} ~ .stray { margin: 0; }`), error: `selector "${ROOT} ~ .stray" leaves the root of screen "home" through a sibling combinator. Fix: put a descendant or a child combinator after the root in ${HOME_CSS}` },
  { name: 'a sibling of the root in a branch fails selector-root', edit: project => project.css(`:where(${ROOT} + .stray) .part { margin: 0; }`), error: 'does not start at the root of screen "home"' },
  { name: 'a nested rule inside another root fails as a reach through it', edit: project => project.css(`${ROOT} [data-blueprint-primitive="button"] { span { margin: 0; } }`), error: 'selector "span" nested in "[data-blueprint-screen="home"] [data-blueprint-primitive="button"]" reaches inside primitive "button"' },
  { name: 'a declaration in a nested at-rule fails as a reach into another root', edit: project => project.css(`${ROOT} [data-blueprint-primitive="button"] { @media (min-width: 1px) { color: var(--app-color-foreground); } }`), error: 'reaches the root of primitive "button" and sets color' },
  { name: 'nested selectors that start at the parent stay legal', edit: project => project.css(`:where(${ROOT}), ${ROOT}.home__alt { .home__part:where(&, & *) { margin: 0; } & > .home__x { margin: 0; } .home__y { margin: 0; } &.home__z { margin: 0; } @media (min-width: 1px) { .home__w { margin: 0; } } }`) },
  { name: 'a sibling that is a root of the same boundary, or a part beside a part, stays legal', edit: project => project.css(`${ROOT} + ${ROOT}::before { margin: 0; } :where(${ROOT}) { .home__row:where(&, & *) + .home__row { margin: 0; } }`) },
  { name: 'a class of another boundary inside :has() fails reach-foreign-part', edit: project => project.css(`${ROOT} .home__wrap:has(.button__label) { margin: 0; }`), error: `selector "${ROOT} .home__wrap:has(.button__label)" reads the class "button__label" inside :has(), and that class is in the namespace of primitive "button". Fix: read the root of primitive "button" in place of that class in ${HOME_CSS}, as [data-blueprint-primitive="button"], with its data-blueprint-state, data-blueprint-variant, or data-blueprint-size attribute when the rule depends on one.` },
  { name: 'a class of another boundary inside :not() in a :has() fails reach-foreign-part', edit: project => project.css(`${ROOT}:not(:has([data-blueprint-primitive="button"] > .button__label)) .home__x { margin: 0; }`), error: 'reads the class "button__label" inside :not()' },
  { name: 'a class attribute inside :has() fails', edit: project => project.css(`${ROOT} .home__x:has([class~="button__label"]) { margin: 0; }`), error: 'reads the class attribute' },
  { name: 'a test for no class attribute inside :not() stays legal', edit: project => project.css(`${ROOT} .home__x > :is(em, span:not([class])) { margin: 0; }`) },
  { name: 'a double negation of another root fails reach-root', edit: project => project.css(`${ROOT} > :not(:not([data-blueprint-primitive="button"])) { color: var(--app-color-foreground); }`), error: 'reaches the root of primitive "button" and sets color' },
  { name: 'a double negation of a class of another boundary fails reach-foreign-part', edit: project => project.css(`${ROOT} :not(.home__x:not(.button__label)) { margin: 0; }`), error: 'selects the class "button__label" in the namespace of primitive "button"' },
  { name: 'a double negation of a forwarded class fails reach-forwarded', edit: async project => {
    await project.useIconInHome(GLYPH, ' class="home__glyph"');
    await project.css(`${ROOT} > :not(:not(.home__glyph)) { color: var(--app-color-foreground); }`);
  }, error: 'reaches the root that <blueprint-use class="home__glyph"> places, and sets color' },
  { name: 'a root of another boundary and its state, variant, and size inside :has() and :not() stay legal', edit: project => project.css(`${ROOT} .home__x:has([data-blueprint-primitive="button"][data-blueprint-state="hover"]) .home__y, ${ROOT}:not(:has([data-blueprint-primitive="button"][data-blueprint-variant~="primary"][data-blueprint-size="sm"])) .home__z, ${ROOT} .home__x:not(.home__y, [data-blueprint-primitive="button"]) { display: none; }`) },
  { name: 'a class that only the source of another boundary holds fails reach-foreign-part', edit: async project => {
    await project.replace(CARD_HTML, 'class="card__title"', 'class="card__title tile-title"');
    await project.css(`${ROOT} .tile-title { margin: 0; }`);
  }, error: `selector "${ROOT} .tile-title" selects the class "tile-title", which only the source of primitive "card" holds. Fix: delete this rule from ${HOME_CSS}, and add a variant to that reusable in its own stylesheet.` },
  { name: 'a class that only the source of another boundary holds fails as a reach through it', edit: async project => {
    await project.replace(CARD_HTML, 'class="card__head"', 'class="card__head tile-head"');
    await project.css(`${ROOT} .tile-head span { margin: 0; }`);
  }, error: 'selector "[data-blueprint-screen="home"] .tile-head span" reaches inside primitive "card"' },
  { name: 'a class that only the source of another boundary holds fails inside :has()', edit: async project => {
    await project.replace(CARD_HTML, 'class="card__title"', 'class="card__title tile-title"');
    await project.css(`${ROOT} .home__x:has(.tile-title) { margin: 0; }`);
  }, error: 'reads the class "tile-title" inside :has(), and only the source of primitive "card" holds that class' },
  { name: 'a class that the source of this boundary holds too stays legal', edit: async project => {
    await project.replace(CARD_HTML, 'class="card__title"', 'class="card__title tile-title"');
    await project.home('<p class="tile-title">Title</p>');
    await project.css(`${ROOT} .tile-title { margin: 0; }`);
  } },
  { name: 'a class on slot content that a placement passes into this boundary stays legal', edit: async project => {
    await project.replace('prototype/components/action-cluster.html', '<span slot="label">', '<span slot="label" class="cluster-label">');
    await project.css('[data-blueprint-primitive="button"] .cluster-label { margin: 0; }', 'prototype/primitives/button.css');
  } },
  { name: 'display: none on another root stays legal', edit: project => project.css(`${ROOT} [data-blueprint-component="x"] { display: none; }`) },
  { name: 'container query properties on a placed root stay legal', edit: project => project.css(`${ROOT} [data-blueprint-primitive="card"] { container-type: inline-size; container-name: card; container: card / inline-size; }`) },
  { name: 'positioning on another root stays legal', edit: project => project.css(`${ROOT} { position: relative; } ${ROOT} [data-blueprint-primitive="button"] { position: absolute; inset: auto 0 0 auto; top: 0; inset-inline-start: 0; z-index: 1; translate: 0 -50%; }`) },
  { name: 'a placeholder TODO in a ref fails', edit: project => project.homeScreen(screen => {
    screen.styleRefs = ['TODO'];
  }), error: 'holds the placeholder "TODO"' },
  { name: 'a placeholder that fills a whole field fails', edit: project => project.homeScreen(screen => {
    screen.description = '<why>';
  }), error: 'holds the placeholder "<why>"' },
  { name: 'a placeholder TBD fails', edit: project => project.homeScreen(screen => {
    screen.description = 'TBD';
  }), error: 'holds the placeholder "TBD"' },
  { name: 'a placeholder stylesheet path fails', edit: project => project.homeScreen(screen => {
    screen.notes = ['Move this rule to <stylesheet path>.'];
  }), error: 'holds the placeholder "<stylesheet path>"' },
  { name: 'lorem ipsum fails', edit: project => project.homeScreen(screen => {
    screen.description = 'Lorem ipsum dolor sit amet.';
  }), error: 'holds the placeholder "Lorem ipsum"' },
  { name: 'an <image href> fails', edit: project => project.write('prototype/primitives/icon.html', svgIcon('<image href="x.png"></image>')), error: 'has href="x.png" on <image>' },
  { name: 'an <image xlink:href> fails', edit: project => project.write('prototype/primitives/icon.html', svgIcon('<image xlink:href="x.png"></image>')), error: 'has xlink:href="x.png" on <image>' },
  { name: 'a <use href> to a file fails', edit: project => project.write('prototype/primitives/icon.html', svgIcon('<use href="sprite.svg#dot"></use>')), error: 'has href="sprite.svg#dot" on <use>' },
  { name: 'a <feImage href> fails', edit: project => project.write('prototype/primitives/icon.html', svgIcon('<filter id="f"><feImage href="x.png"></feImage></filter>')), error: 'on <feimage>' },
  { name: 'a subject with a class of no namespace fails through another root', edit: project => project.css(`${ROOT} [data-blueprint-primitive="button"] .stray { margin: 0; }`), error: 'reaches inside primitive "button"' },
  { name: 'a subject with a class of another boundary fails through another root', edit: project => project.css(`${ROOT} [data-blueprint-primitive="button"] .button__label { margin: 0; }`), error: 'in the namespace of primitive "button"' },
  { name: 'a subject with a class of this boundary stays legal through another root', edit: project => project.css(`${ROOT} [data-blueprint-primitive="button"] .home__label { margin: 0; }`) },
  { name: 'the own root inside another root fails as a reach through it, and the fix names a variant of the owner', edit: project => project.css(
    `${CLUSTER_ROOT}:is([data-blueprint-primitive="button"] *) { padding-inline: 0; }`,
    CLUSTER_CSS
  ), error: `component.action-cluster ${CLUSTER_CSS} selector "${CLUSTER_ROOT}:is([data-blueprint-primitive="button"] *)" styles the root of component "action-cluster" inside primitive "button". Fix: delete this rule from ${CLUSTER_CSS}, add a variant with its declarations to component "action-cluster" in its own stylesheet, and set that variant on each placement of "action-cluster" inside primitive "button".` },
  { name: 'the own root inside each screen fails as a reach through the screen root', edit: project => project.css(
    '[data-blueprint-primitive="icon"]:is([data-blueprint-screen] *) { color: var(--app-color-foreground); }',
    'prototype/primitives/icon.css'
  ), error: 'styles the root of primitive "icon" inside each screen. Fix: ' },
  { name: 'another root before the subject of a branch fails as a reach through it', edit: project => project.css(
    `${ROOT} > .home__list > :is([data-blueprint-primitive="button"] > span) { color: var(--app-color-foreground); }`
  ), error: 'reaches inside primitive "button". Fix: ' },
  { name: 'a type subject fails through a forwarded class', edit: async project => {
    await project.useIconInHome(GLYPH, ' class="home__glyph"');
    await project.css(`${ROOT} .home__glyph > svg { display: block; }`);
  }, error: 'reaches inside the root that <blueprint-use class="home__glyph"> places' },
  { name: 'a class of this boundary stays legal through a forwarded class', edit: async project => {
    await project.useIconInHome(GLYPH, ' class="home__glyph"');
    await project.css(`${ROOT} .home__glyph .home__art { display: block; }`);
  } },
  { name: 'a forwarded class in a branch of :is() sets only layout', edit: async project => {
    await project.useIconInHome(GLYPH, ' class="home__glyph"');
    await project.css(`${ROOT} :is(.home__glyph, .home__other) { color: var(--app-color-foreground); }`);
  }, error: 'reaches the root that <blueprint-use class="home__glyph"> places' },
  { name: 'display: none on a forwarded class stays legal', edit: async project => {
    await project.useIconInHome(GLYPH, ' class="home__glyph"');
    await project.css(`${ROOT} .home__glyph { display: none; }`);
  } },
  { name: 'each property fails on a part of another boundary', edit: project => project.css(`${ROOT} .button--wide { color: var(--app-color-foreground); }`), error: 'in the namespace of primitive "button"' },
  { name: 'a part of another boundary fails in a reusable sheet too', edit: project => project.css('[data-blueprint-primitive="icon"] .button__label { margin: 0; }', 'prototype/primitives/icon.css'), error: 'in the namespace of primitive "button"' },
  { name: 'a universal subject fails', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} * { margin: 0; }`);
  }, error: 'has a type or universal subject' },
  { name: 'a universal box-sizing reset stays legal', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`*:where(${ROOT}, ${ROOT} *) { box-sizing: border-box; }`);
  } },
  { name: 'a universal rule with one more declaration than box-sizing fails', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`*:where(${ROOT}, ${ROOT} *) { box-sizing: border-box; margin: 0; }`);
  }, error: 'has a type or universal subject' },
  { name: 'a type subject fails with box-sizing alone', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} svg { box-sizing: border-box; }`);
  }, error: 'has a type or universal subject' },
  { name: 'a type subject stays legal from a class that holds no reusable', edit: async project => {
    await project.home('<section data-blueprint-section="art"><div class="home__text"><p>Text</p></div><blueprint-use kind="primitive" ref="icon"><svg viewBox="0 0 1 1"></svg></blueprint-use></section>');
    await project.homeScreen(screen => {
      screen.sections.push({ id: 'art', name: 'Art', description: 'One glyph for the rule test.', styleRefs: [], styleEvidence: [], uses: [{ kind: 'primitive', id: 'icon', reason: 'Holds one glyph.' }], prototypeOnly: false, notes: [], implementationHints: [], implementationTargets: [] });
      screen.prototype.renderedUses.push({ kind: 'primitive', id: 'icon' });
    });
    await project.css(`${ROOT} .home__text p { margin: 0; }`);
  } },
  { name: 'a type subject fails from a class that holds a reusable', edit: async project => {
    await project.home('<section data-blueprint-section="art"><div class="home__text"><blueprint-use kind="primitive" ref="icon"><svg viewBox="0 0 1 1"></svg></blueprint-use></div></section>');
    await project.homeScreen(screen => {
      screen.sections.push({ id: 'art', name: 'Art', description: 'One glyph for the rule test.', styleRefs: [], styleEvidence: [], uses: [{ kind: 'primitive', id: 'icon', reason: 'Holds one glyph.' }], prototypeOnly: false, notes: [], implementationHints: [], implementationTargets: [] });
      screen.prototype.renderedUses.push({ kind: 'primitive', id: 'icon' });
    });
    await project.css(`${ROOT} .home__text svg { margin: 0; }`);
  }, error: `Fix: write "${ROOT} .home__text > svg" in place of this selector in ${HOME_CSS}` },
  { name: 'a type subject fails from a class on no element of this boundary', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} .stray svg { margin: 0; }`);
  }, error: 'has a type or universal subject' },
  { name: 'a nested type subject fails', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} { svg { display: block; } }`);
  }, error: `Fix: write "> svg" in place of this selector in ${HOME_CSS}` },
  { name: 'a type subject that does not start at the root fails as a reach in its rooted form', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css('svg { display: block; }');
  }, error: `selector "svg" with the root that selector-root asks for, "${ROOT} svg", has a type or universal subject after a descendant combinator, and the element before that combinator can hold a reusable that this boundary places. Blueprint does not read the source of a placed reusable, so it cannot tell that the subject stays outside it. Fix: write "${ROOT} > svg" in place of this selector in ${HOME_CSS}, so that the subject is a child of an element that this boundary owns. Or select a class of this boundary.` },
  { name: 'a type subject that crosses inside a branch names the child combinator form', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`svg:where(${ROOT}, ${ROOT} *) { display: block; }`);
  }, error: `Fix: use a child combinator from an element that this boundary owns, such as ".part > svg", in place of the descendant combinator in ${HOME_CSS}. Or select a class of this boundary.` },
  { name: 'a nested child combinator stays legal', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} { > section { display: block; } }`);
  } },
  { name: 'a subject with only a pseudo-class fails', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} :first-child { margin: 0; }`);
  }, error: 'has a type or universal subject' },
  { name: 'a type subject anchored in :where() fails', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`svg:where(${ROOT}, ${ROOT} *) { display: block; }`);
  }, error: 'has a type or universal subject' },
  { name: 'a child combinator from a type fails after a descendant combinator', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} section > svg { display: block; }`);
  }, error: 'has a type or universal subject' },
  { name: 'a type branch of :is() fails', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} :is(svg, .home__art) { display: block; }`);
  }, error: 'has a type or universal subject' },
  { name: 'a type subject stays legal when another :is() group pins a class of this boundary', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} :is(svg, span):is(.home__art) { display: block; }`);
  } },
  { name: 'a type subject stays legal when its own :is() pins a class of this boundary', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} svg:is(.home__art) { display: block; }`);
  } },
  { name: 'a child combinator inside a branch of :is() stays legal', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} :is(.home__art > svg) { display: block; }`);
  } },
  { name: 'a type branch beside a child branch of :is() fails', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} :is(.home__art > svg, svg) { display: block; }`);
  }, error: 'has a type or universal subject' },
  { name: 'a child combinator from a class of this boundary stays legal', edit: async project => {
    await project.useIconInHome(GLYPH);
    await project.css(`${ROOT} .home__art > svg { display: block; }`);
  } },
  { name: 'a type subject stays legal in a boundary that places no reusable', edit: project => project.css(`${ROOT} span { display: block; }`) },
  { name: 'a type subject stays legal in the sheet of a primitive that places no reusable', edit: project => project.css('[data-blueprint-primitive="icon"] svg { display: block; }', 'prototype/primitives/icon.css') },
  { name: 'a literal stroke fails', edit: project => project.useIconInHome('<svg viewBox="0 0 1 1"><path d="M0 0" stroke="red"></path></svg>'), error: 'has stroke="red" on <path>' },
  { name: 'a literal stop-color fails', edit: project => project.useIconInHome('<svg viewBox="0 0 1 1"><linearGradient id="g"><stop stop-color="rgb(1 2 3)"></stop></linearGradient></svg>'), error: 'has stop-color="rgb(1 2 3)" on <stop>' },
  { name: 'a literal flood-color fails', edit: project => project.useIconInHome('<svg viewBox="0 0 1 1"><filter id="f"><feFlood flood-color="#000"></feFlood></filter></svg>'), error: 'has flood-color="#000" on <feflood>' },
  { name: 'a literal lighting-color fails', edit: project => project.useIconInHome('<svg viewBox="0 0 1 1"><filter id="f"><feDiffuseLighting lighting-color="#fff"></feDiffuseLighting></filter></svg>'), error: 'has lighting-color="#fff" on <fediffuselighting>' },
  { name: 'a literal color attribute fails', edit: project => project.useIconInHome('<svg viewBox="0 0 1 1" color="tomato"></svg>'), error: 'has color="tomato" on <svg>' },
  { name: 'var() of an undeclared property in a paint attribute fails', edit: project => project.useIconInHome('<svg viewBox="0 0 1 1" fill="var(--nope)"></svg>'), error: 'has fill="var(--nope)" on <svg>' },
  { name: 'a literal paint attribute fails in a primitive source too', edit: project => project.write('prototype/primitives/icon.html', svgIcon('<path d="M0 0" fill="#000"></path>')), error: 'has fill="#000" on <path>' },
  { name: 'a gradient reference and the CSS color keywords stay legal in a paint attribute', edit: project => project.useIconInHome('<svg viewBox="0 0 1 1" fill="url(#g)" stroke="transparent" color="inherit"></svg>') },
  { name: 'a color attribute outside an svg is not a paint attribute', edit: project => project.home('<div color="tomato"></div>') },
  { name: 'a <source srcset> fails', edit: project => project.home('<picture><source srcset="x.png"><img src="" alt=""></picture>'), error: 'has srcset="x.png" on <source>' },
  { name: 'a forwarded state names the one state that the placed reusable does not declare', edit: project => project.clusterPlaces(' state="@state"', { states: ['normal', 'busy'] }), error: 'forwards its state to primitive "button" with state="@state", and primitive "button" does not declare the state "busy". Fix: add "busy" to states.values of primitive "button", or remove it from states.values of component "action-cluster".' },
  { name: 'a forwarded size and state stay legal when the placed reusable declares each value', edit: project => project.clusterPlaces(' size="@size" state="@state"', { sizes: ['sm', 'lg'], states: ['normal', 'hover'] }) },
  { name: 'a forwarded axis in a screen fails', edit: project => project.useIconInHome(GLYPH, ' state="@state"'), error: 'screen "home" places primitive "icon" with state="@state", and only a primitive or a component can forward its state. Fix: set state on this <blueprint-use> in prototype/screens/home.html to a state that primitive "icon" declares: "default".' },
  { name: 'an undeclared variant in a list fails', edit: project => project.clusterPlaces(' variant="secondary glass"', {}), error: 'primitive "button" does not declare the variant "glass" of variant="secondary glass"' },
  { name: 'an exact variant selector fails in a screen sheet', edit: async project => {
    await project.useIconInHome(GLYPH, ' variant="muted"');
    await project.css(`${ROOT} [data-blueprint-primitive="icon"][data-blueprint-variant='muted'] { margin: 0; }`);
  }, error: `selects a variant with [data-blueprint-variant="muted"], which matches only a placement with that one variant. Fix: write [data-blueprint-variant~="muted"] in ${HOME_CSS}` },
  { name: 'an exact variant selector fails inside :is() and :not()', edit: project => project.css(`${CLUSTER_ROOT}:not(:is([data-blueprint-variant=default])) { gap: inherit; }`, CLUSTER_CSS), error: 'selects a variant with [data-blueprint-variant="default"]' },
  { name: 'an exact selector of two variants names one ~= selector for each', edit: project => project.css(`${CLUSTER_ROOT}[data-blueprint-variant="default quiet"] { gap: inherit; }`, CLUSTER_CSS), error: `Fix: write [data-blueprint-variant~="default"][data-blueprint-variant~="quiet"] in ${CLUSTER_CSS}` },
  { name: 'a variant selector by word, by prefix, or by presence stays legal', edit: project => project.css(`${CLUSTER_ROOT}[data-blueprint-variant~="default"], ${CLUSTER_ROOT}[data-blueprint-variant^="def"], ${CLUSTER_ROOT}[data-blueprint-variant] { gap: inherit; }`, CLUSTER_CSS) },
  { name: 'another role on a drawing fails', edit: project => project.useIconInHome(GLYPH, ' role="button" aria-label="Upload"'), error: 'primitive "icon" receives role="button". Fix: set role="img" on this <blueprint-use>' },
  { name: 'an inline svg with a label names the labelled icon placement', edit: project => project.home('<svg viewBox="0 0 1 1" aria-label="Upload complete"></svg>'), error: 'has an inline <svg> outside a reusable and outside a slot. Fix: put this <svg> in <blueprint-use kind="primitive" ref="icon" role="img" aria-label="Upload complete">, or replace it with a <blueprint-use kind="brand-mark"> of a mark in brand.json when it is a logo.' }
];

describe('contract rule forms', () => {
  for (const item of EXTRA_CASES) {
    it(item.name, async () => {
      const errors = await baselineErrors(item.edit);
      if (item.error) {
        assert.ok(errors.some(error => error.includes(item.error as string) && error.includes('Fix: ')), errors.join('\n'));
      } else {
        assert.deepEqual(errors, []);
      }
    });
  }
});

const BUTTON_CSS = 'prototype/primitives/button.css';
const BUTTON_ROOT = '[data-blueprint-primitive="button"]';

const DOCUMENTED_FORMS: ReadonlyArray<{ name: string; directive: string; edit: (project: Project) => Promise<void> }> = [
  {
    name: 'a part hidden in each state but one',
    directive: '`[data-blueprint-<kind>="<id>"]:not([data-blueprint-state="<state>"]) .<id>__<part> { display: none; }`',
    edit: project => project.css(`${BUTTON_ROOT}:not([data-blueprint-state="loading"]) .button__spinner { display: none; }`, BUTTON_CSS)
  },
  {
    name: 'an empty slot hidden',
    directive: '`[data-blueprint-<kind>="<id>"] .<id>__<part>:empty { display: none; }`',
    edit: project => project.css(`${BUTTON_ROOT} .button__icon:empty { display: none; }`, BUTTON_CSS)
  },
  {
    name: 'a variant that changes at a breakpoint',
    directive: '`[data-blueprint-<kind>="<id>"][data-blueprint-variant~="<variant>"]`',
    edit: project => project.css(`@media (max-width: 600px) { ${BUTTON_ROOT}[data-blueprint-variant~="ghost"] { padding-inline: 0; } }`, BUTTON_CSS)
  },
  {
    name: 'rows on the columns of a screen',
    directive: '`grid-template-columns: subgrid`',
    edit: async project => {
      await project.css('[data-blueprint-primitive="table-row"] { display: grid; grid-template-columns: subgrid; }', 'prototype/primitives/table-row.css');
      await project.css(`${ROOT} .home__table { display: grid; grid-template-columns: minmax(0, 1fr) auto; } ${ROOT} .home__table > [data-blueprint-primitive="table-row"] { grid-column: 1 / -1; }`);
    }
  },
  {
    name: 'a shared sheet that lists its owners in one :where()',
    directive: '`:where([data-blueprint-screen="home"], [data-blueprint-screen="web-home"]) .home__part`',
    edit: project => project.shareHomeSheet(`:where(${ROOT}, [data-blueprint-screen="web-home"]) .home__part { margin: 0; } :where(${ROOT}, [data-blueprint-screen="web-home"]) { .home__row { margin: 0; } }`)
  },
  {
    name: 'a placed root and its state inside :has() and :not()',
    directive: 'test its root and its `data-blueprint-state`, `data-blueprint-variant`, or `data-blueprint-size`',
    edit: project => project.css(`${ROOT} .home__bar:has(> ${BUTTON_ROOT}[data-blueprint-state="loading"]) { opacity: 0.5; } ${ROOT} .home__bar:not(:has(${BUTTON_ROOT})) { display: none; }`)
  },
  {
    name: 'positioning on a placed root',
    directive: 'margin, size, position, inset, `z-index`, `translate`',
    edit: project => project.css(`${ROOT} .home__bar { position: relative; } ${ROOT} .home__bar > ${BUTTON_ROOT} { position: absolute; inset: 0 0 auto auto; z-index: 1; translate: 0 -50%; }`)
  }
];

describe('the forms that AGENTS.md documents', () => {
  for (const form of DOCUMENTED_FORMS) {
    it(`${form.name} passes each rule, and AGENTS.md names it`, async () => {
      assert.ok((await readFile(path.join(STARTER, 'AGENTS.md'), 'utf8')).includes(form.directive), `AGENTS.md does not hold ${form.directive}.`);
      assert.deepEqual(await baselineErrors(form.edit), []);
    });
  }
});

const TOKEN_VALUE_CASES: ReadonlyArray<{ id: string; type: string; bad: string; good: readonly string[]; fixture?: string }> = [
  { id: 'background', type: 'color', bad: '12px', good: ['#fff', 'rgb(250 250 250)', 'hsl(0 0% 98%)', 'oklch(98% 0 0)', 'color(srgb 0.98 0.98 0.98)', 'color-mix(in srgb, white 98%, black)'] },
  { id: 'space-1', type: 'space', bad: 'red', good: ['4px', '0', '0.25rem', '50%', 'calc(2px + 2px)'] },
  { id: 'control-sm', type: 'size', bad: 'auto', good: ['32px', '2rem', 'calc(1rem * 2)'] },
  { id: 'radius-sm', type: 'radius', bad: 'round', good: ['4px', '50%', '0'] },
  { id: 'width', type: 'stroke', bad: '1.5', good: ['1px', '0', 'calc(1px * 2)', 'solid', 'dashed', 'double', 'none'] },
  { id: 'opacity', type: 'surface', bad: '150%', good: ['100%', '72%', 'none', 'blur(12px)', 'blur(16px) saturate(180%)'] },
  { id: 'body', type: 'typography', bad: '#123456', good: ['400 14px/1.5 var(--app-font-body)', '400 clamp(64px, 10.5vw, 152px)/0.9 var(--app-font-body)', 'var(--app-type-body-weight) var(--app-type-body-size)/var(--app-type-body-line-height) var(--app-font-body)', '14px', '0.5em', '600', '1.4', 'uppercase', 'normal', 'ui-sans-serif, sans-serif'] },
  { id: 'press', type: 'motion', bad: '12px', good: ['120ms ease-out', '160ms', 'ease', 'cubic-bezier(0.2, 0, 0, 1)'], fixture: MERIDIAN }
];

describe('token values parse by type', () => {
  for (const { id, type, bad, good, fixture } of TOKEN_VALUE_CASES) {
    it(`${type} refuses "${bad}"`, async () => {
      const errors = await baselineErrors(project => project.token(id, token => {
        token.value = bad;
      }), fixture);
      assert.ok(errors.some(error => error.includes(`value "${bad}" is not`) && error.includes(`does not fit type "${type}"`) && error.includes('Fix: ')), errors.join('\n'));
    });

    for (const value of good) {
      it(`${type} accepts "${value}"`, async () => {
        const errors = await baselineErrors(project => project.token(id, token => {
          token.value = value;
        }), fixture);
        assert.deepEqual(errors.filter(error => error.includes('does not fit type')), []);
      });
    }
  }

  it('shadow refuses a color alone and accepts a shadow', async () => {
    const edit = (value: string) => (project: Project) => project.json('tokens.json', tokens => {
      tokens.tokenGroups.find((group: { id: string }) => group.id === 'shape').tokens.push({ id: 'lift', name: 'Lift', type: 'shadow', value, description: 'One shadow for the rule test.', styleRef: '--app-shadow-lift' });
    });
    const refused = await baselineErrors(edit('#123456'));
    assert.ok(refused.some(error => error.includes('does not fit type "shadow"')), refused.join('\n'));
    assert.deepEqual((await baselineErrors(edit('0 1px 2px rgb(0 0 0 / 10%), inset 0 0 0 1px var(--app-color-border)'))).filter(error => error.includes('does not fit type')), []);
  });
});

async function readProjectFiles(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(json|html|css|md)$/.test(entry.name)) continue;
    const absolute = path.join(entry.parentPath, entry.name);
    files.set(path.relative(root, absolute).split(path.sep).join('/'), await readFile(absolute, 'utf8'));
  }
  return files;
}

async function migrateAfter(edit: (project: Project) => Promise<void>, fixture = STARTER) {
  return withProjectCopy(async root => {
    await edit(new Project(root));
    const starterFiles = await readProjectFiles(STARTER);
    const files = await readProjectFiles(root);
    const output = migrateProjectFiles({ files, starterFiles });
    const again = migrateProjectFiles({ files: new Map([...files, ...output.writes]), starterFiles });
    return { output, secondRunIsUpToDate: again.upToDate };
  }, fixture);
}

function bindingOf(screens: any, screenId: string, sectionId: string, useId: string): Record<string, string> {
  const section = screens.screens.find((screen: { id: string }) => screen.id === screenId).sections.find((candidate: { id: string }) => candidate.id === sectionId);
  return section.uses.find((use: { id: string }) => use.id === useId).binding;
}

describe('migrate normalizers for the rules', () => {
  it('fills fonts in brand.json from the font tokens and the @font-face rules, once', async () => {
    const { output, secondRunIsUpToDate } = await migrateAfter(async project => {
      await project.json('brand.json', brand => {
        delete brand.fonts;
      });
      await project.css('@font-face { font-family: "Inter"; src: url("../assets/inter.woff2"); }');
    });
    const brand = JSON.parse(output.writes.get('brand.json') as string);
    assert.deepEqual(brand.fonts, [
      { family: '-apple-system', source: 'system', assets: [] },
      { family: 'SFMono-Regular', source: 'system', assets: [] },
      { family: 'Menlo', source: 'system', assets: [] },
      { family: 'Inter', source: 'asset', assets: ['prototype/assets/inter.woff2'] }
    ]);
    assert.ok(Object.keys(brand).indexOf('fonts') === Object.keys(brand).indexOf('marks') + 1);
    assert.equal(secondRunIsUpToDate, true);
  });

  it('fills fonts in brand.json from the media values of the font tokens, once', async () => {
    const { output, secondRunIsUpToDate } = await migrateAfter(project => project.token('font-body', token => {
      token.media = [{ query: '(min-width: 600px)', value: '"Comic Neue", sans-serif' }];
    }));
    assert.deepEqual(JSON.parse(output.writes.get('brand.json') as string).fonts.at(-1), { family: 'Comic Neue', source: 'system', assets: [] });
    assert.equal(secondRunIsUpToDate, true);
  });

  it('keeps a font entry that migrate cannot derive', async () => {
    const { output } = await migrateAfter(project => project.json('brand.json', brand => {
      brand.fonts = [{ family: 'Georgia', source: 'system', assets: [] }];
    }));
    assert.deepEqual(JSON.parse(output.writes.get('brand.json') as string).fonts[0], { family: 'Georgia', source: 'system', assets: [] });
  });

  it('puts one space between the declared variants of a section binding, once, and leaves a list with an undeclared variant', async () => {
    const { output, secondRunIsUpToDate } = await migrateAfter(project => project.json('screens.json', screens => {
      bindingOf(screens, 'overview', 'title', 'button').variant = 'pill-outline,  pill-wide';
      bindingOf(screens, 'transactions', 'detail', 'button').variant = 'ghost-muted | outline';
      bindingOf(screens, 'transactions', 'ledger', 'button').variant = 'ghost, glass';
    }), MERIDIAN);
    const screens = JSON.parse(output.writes.get('screens.json') as string);
    assert.equal(bindingOf(screens, 'overview', 'title', 'button').variant, 'pill-outline pill-wide');
    assert.equal(bindingOf(screens, 'transactions', 'detail', 'button').variant, 'ghost-muted outline');
    assert.equal(bindingOf(screens, 'transactions', 'ledger', 'button').variant, 'ghost, glass');
    assert.ok(output.changes.includes('screens.json: put one space between the variants of 2 section bindings.'), output.changes.join('\n'));
    assert.equal(secondRunIsUpToDate, true);
  });

  it('puts one space between the declared variants of a saved version, once, and leaves an exploration baseline', async () => {
    const { output, secondRunIsUpToDate } = await migrateAfter(async project => {
      await project.json('history/home-v1.json', record => {
        bindingOf({ screens: [record.entry.screen] }, 'home', 'balance', 'button').variant = 'pill,  pill-outline';
      });
      await project.json('explorations/ledger-density.json', record => {
        bindingOf({ screens: [record.exploration.target.baseline.screen] }, 'transactions', 'ledger', 'button').variant = 'ghost, outline';
      });
    }, MERIDIAN);
    const record = JSON.parse(output.writes.get('history/home-v1.json') as string);
    assert.equal(bindingOf({ screens: [record.entry.screen] }, 'home', 'balance', 'button').variant, 'pill pill-outline');
    assert.equal(output.writes.has('explorations/ledger-density.json'), false);
    assert.ok(output.changes.includes('history: put one space between the variants of 1 section binding in saved versions.'), output.changes.join('\n'));
    assert.equal(secondRunIsUpToDate, true);
  });

  it('starts a selector of a screen at its root with :where(), and leaves each legal selector alone', async () => {
    const { output, secondRunIsUpToDate } = await migrateAfter(async project => {
      await project.home('<div class="panel"><kbd>K</kbd></div>', ' class="shell"');
      await project.css([
        '.panel { margin: 0; }',
        '.shell { margin: 0; }',
        '* { box-sizing: border-box; }',
        'kbd { margin: 0; }',
        '.panel kbd, .shell > .panel { margin: 0; }',
        `${ROOT} .kept { margin: 0; }`,
        '.home__part { margin: 0; }',
        'body { margin: 0; }'
      ].join('\n'));
    });
    const css = output.writes.get(HOME_CSS) as string;
    const inside = `:where(${ROOT}) `;
    const either = `:where(${ROOT}, ${ROOT} *)`;
    assert.ok(css.includes(`${inside}.panel { margin: 0; }`), css);
    assert.ok(css.includes(`${either}.shell { margin: 0; }`), css);
    assert.ok(css.includes(`*${either} { box-sizing: border-box; }`), css);
    assert.ok(css.includes(`kbd${either} { margin: 0; }`), css);
    assert.ok(css.includes(`${inside}.panel kbd, ${either}.shell > .panel { margin: 0; }`), css);
    assert.ok(css.includes(`\n${ROOT} .kept { margin: 0; }`), css);
    assert.ok(css.includes('\n.home__part { margin: 0; }'), css);
    assert.ok(css.includes('\nbody { margin: 0; }'), css);
    assert.equal(secondRunIsUpToDate, true);
  });

  it('starts a selector of an active candidate at the root of its screen, and leaves a promoted candidate', async () => {
    await withProjectCopy(async copy => {
      const project = new Project(copy);
      const promoted = 'prototype/screens/home.exploration-home-balance-treatment-ink-panel.css';
      await project.css('.stray { color: inherit }', LEDGER_CANDIDATE_CSS);
      await project.css('.stray { color: inherit }', promoted);
      const output = migrateProjectFiles({ files: await readProjectFiles(copy), starterFiles: await readProjectFiles(STARTER) });
      assert.match(output.writes.get(LEDGER_CANDIDATE_CSS) ?? '', /:where\(\[data-blueprint-screen="transactions"\]\) \.stray \{ color: inherit \}/);
      assert.equal(output.writes.get(promoted), undefined);
    }, MERIDIAN);
  });

  it('leaves a selector of a candidate sheet that replaces a sheet of other screens', async () => {
    await withProjectCopy(async copy => {
      const copyOfSharedSheet = 'prototype/styles/fonts.exploration-ledger-density-comfortable.css';
      await new Project(copy).css('.stray { color: inherit }', copyOfSharedSheet);
      const output = migrateProjectFiles({ files: await readProjectFiles(copy), starterFiles: await readProjectFiles(STARTER) });
      assert.equal(output.writes.get(copyOfSharedSheet), undefined);
    }, MERIDIAN);
  });

  it('starts a selector of a sheet that each screen shares at one :where() of their roots', async () => {
    const webRoot = '[data-blueprint-screen="web-home"]';
    const shared = 'prototype/screens/shared.css';
    const { output, secondRunIsUpToDate } = await migrateAfter(async project => {
      await project.home('<div class="panel"></div>', ' class="shell"');
      await project.write('prototype/screens/web-home.html', `<main data-blueprint-screen="web-home" data-blueprint-state="default" class="shell"><div class="panel"></div></main>\n`);
      await project.write(shared, '.panel { margin: 0; }\n.shell { margin: 0; }\n');
      await project.json('screens.json', value => {
        for (const screen of value.screens) screen.prototype.styles.push(shared);
      });
    });
    const css = output.writes.get(shared) as string;
    const roots = `${ROOT}, ${webRoot}`;
    assert.ok(css.includes(`:where(${roots}) .panel { margin: 0; }`), css);
    assert.ok(css.includes(`:where(${roots}, ${ROOT} *, ${webRoot} *).shell { margin: 0; }`), css);
    assert.equal(secondRunIsUpToDate, true);
  });

  it('selects each variant by word, and leaves a value of two variants for the agent', async () => {
    const { output, secondRunIsUpToDate } = await migrateAfter(async project => {
      await project.css(`${CLUSTER_ROOT}[data-blueprint-variant="default"] { gap: inherit; }\n${CLUSTER_ROOT}:is([data-blueprint-variant='default']) > * { margin: 0; }\n${CLUSTER_ROOT}[data-blueprint-variant="default quiet"] { gap: inherit; }`, CLUSTER_CSS);
      await project.css(`${ROOT} [data-blueprint-primitive="icon"][data-blueprint-variant=muted] { margin: 0; }`);
    });
    const cluster = output.writes.get(CLUSTER_CSS) as string;
    assert.ok(cluster.includes(`${CLUSTER_ROOT}[data-blueprint-variant~="default"] { gap: inherit; }`), cluster);
    assert.ok(cluster.includes(`${CLUSTER_ROOT}:is([data-blueprint-variant~='default']) > * { margin: 0; }`), cluster);
    assert.ok(cluster.includes(`${CLUSTER_ROOT}[data-blueprint-variant="default quiet"] { gap: inherit; }`), cluster);
    assert.ok((output.writes.get(HOME_CSS) as string).includes(`${ROOT} [data-blueprint-primitive="icon"][data-blueprint-variant~=muted] { margin: 0; }`));
    assert.ok(output.changes.includes('Rewrote 3 variant selectors to the [data-blueprint-variant~="<id>"] form, in 2 stylesheets. A placement with one variant looks the same.'), output.changes.join('\n'));
    assert.equal(secondRunIsUpToDate, true);
  });

  it('selects each variant by word in an active candidate, and leaves a frozen baseline', async () => {
    await withProjectCopy(async copy => {
      const project = new Project(copy);
      const baseline = 'prototype/screens/transactions.exploration-ledger-density-baseline.css';
      const rule = `${TRANSACTIONS_ROOT} [data-blueprint-primitive="icon"][data-blueprint-variant="muted"] { margin: 0 }`;
      await project.css(rule, LEDGER_CANDIDATE_CSS);
      await project.css(rule, baseline);
      const output = migrateProjectFiles({ files: await readProjectFiles(copy), starterFiles: await readProjectFiles(STARTER) });
      assert.ok((output.writes.get(LEDGER_CANDIDATE_CSS) ?? '').includes('[data-blueprint-variant~="muted"]'));
      assert.equal(output.writes.get(baseline), undefined);
    }, MERIDIAN);
  });

  it('moves a size out of a variant list, and its word selector to the size', async () => {
    const { output } = await migrateAfter(async project => {
      await project.json('components.json', value => {
        value.components[0].variants = { default: 'default', values: [{ id: 'default', name: 'Default', description: 'At rest.' }, { id: 'sm', name: 'Small', description: 'Tighter.' }] };
      });
      await project.home('<blueprint-use kind="component" ref="action-cluster" variant="default sm"></blueprint-use>');
      await project.css(`${CLUSTER_ROOT}[data-blueprint-variant~="sm"] { gap: inherit; }`, CLUSTER_CSS);
    });
    assert.ok((output.writes.get(HOME_HTML) as string).includes('<blueprint-use kind="component" ref="action-cluster" variant="default" size="sm"></blueprint-use>'), output.writes.get(HOME_HTML));
    assert.ok((output.writes.get(CLUSTER_CSS) as string).includes(`${CLUSTER_ROOT}[data-blueprint-size="sm"] { gap: inherit; }`), output.writes.get(CLUSTER_CSS));
  });

  it('leaves a selector of a reusable when another source uses its class', async () => {
    const { output } = await migrateAfter(async project => {
      await project.home('<div class="shared"></div>');
      await project.css('.shared { margin: 0; }', 'prototype/primitives/icon.css');
    });
    assert.equal(output.writes.has('prototype/primitives/icon.css'), false);
  });
});

describe('each shipped project passes each rule', () => {
  for (const root of [STARTER, 'fixtures/valid/meridian-finance/design/blueprint', 'fixtures/valid/mira-ai/design/blueprint', 'fixtures/valid/umbra-gaming/design/blueprint']) {
    it(root, async () => {
      assert.deepEqual(validateProject(await loadProjectFromFs(root)).errors, []);
    });
  }
});
