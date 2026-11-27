import { asArray, asObject, isObject, serializeJson, type RawObject } from '../raw-json';
import { stampSchemaVersions, type MigrationStep, type MigrationStepResult } from './step';

const FROM = '3.1.0';
const TO = '3.2.0';

const STROKE_STYLE_REFS: ReadonlySet<string> = new Set([
  '--app-stroke-width',
  '--app-stroke-width-strong',
  '--app-stroke-width-accent',
  '--app-stroke-width-focus',
  '--app-stroke-style',
  '--app-stroke-style-divider'
]);

function createDefaultStrokeGroup(): RawObject {
  return {
    id: 'stroke',
    name: 'Stroke',
    description: 'Stroke weights and styles for borders, dividers, and focus rings.',
    styleRefs: ['tokens.stroke'],
    notes: [
      'Change stroke weights and styles here to restyle every primitive border, rule, and ring.'
    ],
    tokens: [
      {
        id: 'width',
        name: 'Stroke width',
        type: 'stroke',
        value: '1px',
        description: 'Default stroke weight for surfaces, controls, and dividers.',
        styleRef: '--app-stroke-width'
      },
      {
        id: 'width-strong',
        name: 'Strong stroke width',
        type: 'stroke',
        value: '2px',
        description: 'Heavier stroke weight for emphasized rules, indicators, and rings.',
        styleRef: '--app-stroke-width-strong'
      },
      {
        id: 'width-accent',
        name: 'Accent stroke width',
        type: 'stroke',
        value: '3px',
        description: 'Accent edge bar weight for callout cards and inline alerts.',
        styleRef: '--app-stroke-width-accent'
      },
      {
        id: 'width-focus',
        name: 'Focus stroke width',
        type: 'stroke',
        value: '2px',
        description: 'Keyboard focus outline and active field ring weight.',
        styleRef: '--app-stroke-width-focus'
      },
      {
        id: 'style',
        name: 'Stroke style',
        type: 'stroke',
        value: 'solid',
        description: 'Default line style for borders, outlines, and focus rings.',
        styleRef: '--app-stroke-style'
      },
      {
        id: 'style-divider',
        name: 'Divider stroke style',
        type: 'stroke',
        value: 'solid',
        description: 'Line style for dividers, rules, and row separators.',
        styleRef: '--app-stroke-style-divider'
      }
    ]
  };
}

function hasAnyStrokeTokens(groups: readonly unknown[]): boolean {
  for (const group of groups) {
    if (!isObject(group)) continue;
    if (group.id === 'stroke') return true;
    for (const token of asArray(group.tokens)) {
      if (!isObject(token)) continue;
      if (token.type === 'stroke') return true;
      if (typeof token.styleRef === 'string' && STROKE_STYLE_REFS.has(token.styleRef)) return true;
    }
  }
  return false;
}

function addDefaultStrokeGroup(files: Map<string, string>): boolean {
  const text = files.get('tokens.json');
  if (text === undefined) return false;
  const tokens = asObject(JSON.parse(text));
  if ('schemaVersion' in tokens && tokens.schemaVersion !== FROM) return false;
  if (!Array.isArray(tokens.tokenGroups)) return false;
  if (hasAnyStrokeTokens(tokens.tokenGroups)) return false;

  const group = createDefaultStrokeGroup();
  const shapeIndex = tokens.tokenGroups.findIndex(item => isObject(item) && item.id === 'shape');
  const nextGroups = [...tokens.tokenGroups];
  if (shapeIndex >= 0) {
    nextGroups.splice(shapeIndex + 1, 0, group);
  } else {
    nextGroups.push(group);
  }
  tokens.tokenGroups = nextGroups;
  files.set('tokens.json', serializeJson(tokens));
  return true;
}

function run(input: ReadonlyMap<string, string>): MigrationStepResult {
  const files = new Map(input);
  const addedStroke = addDefaultStrokeGroup(files);
  const changes = addedStroke
    ? ['tokens.json: added the default "stroke" token group for border, outline, and divider rules.']
    : [];
  return { files, changes, stamped: stampSchemaVersions(files, FROM, TO) };
}

/** Seeds default stroke tokens when absent so migrated projects preserve 3.1.0 appearance while adopting the stroke grammar. */
export const step: MigrationStep = { from: FROM, to: TO, run };
