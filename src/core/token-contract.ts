import { checkClosedObject, checkEntries, checkId, checkName, checkProse, checkText, isRecord, isStringList, quoteList } from './contract-checks';
import { isCssColorTokenValue, isCssLengthValue, isCssMediaQuery, isCssMotionValue, isCssShadowValue, isCssSizeValue, isCssStrokeValue, isCssSurfaceValue, readFontValue } from './css';
import type { ProseField } from './screen-contract';
import type { DesignToken, TokenFile, TokenGroup, ValidationIssue, ValidationRuleId } from './types';
import { validationMessages } from './validation-rules';

export const TOKEN_FILE_FIELDS = ['schemaVersion', 'projectId', 'tokenGroups'] as const;
export const TOKEN_GROUP_FIELDS = ['id', 'name', 'description', 'styleRefs', 'notes', 'tokens'] as const satisfies ReadonlyArray<keyof TokenGroup>;
export const TOKEN_FIELDS = ['id', 'name', 'type', 'value', 'description', 'styleRef'] as const satisfies ReadonlyArray<keyof DesignToken>;
export const TOKEN_OPTIONAL_FIELDS = ['media'] as const satisfies ReadonlyArray<keyof DesignToken>;
export const TOKEN_MEDIA_FIELDS = ['query', 'value'] as const;
export const TOKEN_TYPES = ['color', 'space', 'size', 'radius', 'stroke', 'surface', 'typography', 'shadow', 'motion'] as const;

export const TOKEN_LIMITS = {
  groupName: 24,
  groupDescription: 120,
  name: 32,
  description: 120,
  note: 200
} as const;

/** Prose a token group carries, with the description of each of its tokens. */
export function tokenGroupProseFields(group: TokenGroup): ProseField[] {
  const fields: ProseField[] = [];
  const add = (path: string, text: unknown): void => {
    if (typeof text === 'string' && text.trim()) fields.push({ path, text });
  };
  add('description', group.description);
  (Array.isArray(group.notes) ? group.notes : []).forEach((note, index) => add(`notes[${index}]`, note));
  for (const token of Array.isArray(group.tokens) ? group.tokens : []) {
    if (isRecord(token)) add(`token.${String(token.id)}.description`, token.description);
  }
  return fields;
}

/** Checks tokens.json against its fixed shape and the prose rules; duplicate ids stay in validateProject. */
export function collectTokenContractIssues(issues: ValidationIssue[], tokens: TokenFile): void {
  checkClosedObject(issues, 'tokens.json', tokens, TOKEN_FILE_FIELDS);
  if (!Array.isArray(tokens.tokenGroups)) return;
  tokens.tokenGroups.forEach((group, index) => {
    const label = isRecord(group) && typeof group.id === 'string' && group.id ? `tokenGroup.${group.id}` : `tokens.tokenGroups[${index}]`;
    if (!isRecord(group)) {
      issues.push({
        ruleId: 'contract-field-type',
        location: 'tokens.json',
        message: `${label} must be an object. Fix: write it as { ${quoteList(TOKEN_GROUP_FIELDS)} }.`
      });
      return;
    }
    checkClosedObject(issues, label, group, TOKEN_GROUP_FIELDS);
    checkId(issues, label, group.id);
    checkName(issues, `${label}.name`, group.name, TOKEN_LIMITS.groupName);
    checkText(issues, `${label}.description`, group.description, TOKEN_LIMITS.groupDescription, 'say what the tokens in the group decide');
    if ('styleRefs' in group && !isStringList(group.styleRefs)) {
      issues.push({
        ruleId: 'contract-field-type',
        location: 'tokens.json',
        message: `${label}.styleRefs must be a list of strings. Fix: write it as [] or ["…"].`
      });
    }
    if ('notes' in group) checkEntries(issues, `${label}.notes`, group.notes, TOKEN_LIMITS.note);
    (Array.isArray(group.tokens) ? group.tokens : []).forEach((token, tokenIndex) => validateToken(issues, label, token, tokenIndex));
    for (const field of tokenGroupProseFields(group)) checkProse(issues, `${label}.${field.path}`, field.text);
  });
}

export function validateTokenContract(errors: string[], tokens: TokenFile): void {
  const issues: ValidationIssue[] = [];
  collectTokenContractIssues(issues, tokens);
  errors.push(...validationMessages(issues));
}

const TOKEN_VALUE_FORMS: Record<DesignToken['type'], { parses: (value: string) => boolean; form: string; example: string }> = {
  color: { parses: isCssColorTokenValue, form: 'a CSS color or a gradient', example: '"#ffffff"' },
  space: { parses: isCssLengthValue, form: 'a length, a percentage, 0, or a math function', example: '"8px"' },
  size: { parses: isCssSizeValue, form: 'a length, a percentage, a number, or a grid track list', example: '"44px"' },
  radius: { parses: isCssLengthValue, form: 'a length, a percentage, 0, or a math function', example: '"8px"' },
  stroke: { parses: isCssStrokeValue, form: 'a length, 0, a math function, or a line style', example: '"1px" or "solid"' },
  surface: { parses: isCssSurfaceValue, form: 'an opacity percentage from 0% to 100%, a relative depth step from -0.5 to 0.5, none, or a backdrop filter', example: '"100%" or "-0.021"' },
  typography: {
    parses: value => readFontValue(value).form !== 'other',
    form: 'a font shorthand, a family list, a length, a weight, a line height, or a text case',
    example: '"400 14px/1.5 var(--app-font-body)"'
  },
  shadow: { parses: isCssShadowValue, form: 'a shadow', example: '"0 1px 2px rgba(0, 0, 0, 0.2)"' },
  motion: { parses: isCssMotionValue, form: 'a duration or an easing', example: '"160ms ease"' }
};

function validateTokenValue(issues: ValidationIssue[], label: string, type: unknown, value: string, ruleId: ValidationRuleId = 'token-value-type'): void {
  const form = TOKEN_VALUE_FORMS[type as DesignToken['type']];
  if (!form || form.parses(value)) return;
  issues.push({
    ruleId,
    location: 'tokens.json',
    message: `${label}.value "${value}" is not ${form.form}, so it does not fit type "${String(type)}". Fix: set value to ${form.form}, such as ${form.example}, or set type to the type that this value has.`
  });
}

function validateTokenMedia(issues: ValidationIssue[], label: string, type: unknown, media: unknown): void {
  if (media === undefined) return;
  if (!Array.isArray(media)) {
    issues.push({
      ruleId: 'token-media',
      location: 'tokens.json',
      message: `${label}.media must be an array. Fix: list each entry as { "query", "value" }, or delete media.`
    });
    return;
  }
  const queries = new Set<string>();
  media.forEach((entry, index) => {
    const entryLabel = `${label}.media[${index}]`;
    if (!isRecord(entry)) {
      issues.push({
        ruleId: 'token-media',
        location: 'tokens.json',
        message: `${entryLabel} must be { "query", "value" }. Fix: write it in that shape.`
      });
      return;
    }
    checkClosedObject(issues, entryLabel, entry, TOKEN_MEDIA_FIELDS);
    if (typeof entry.query !== 'string' || !isCssMediaQuery(entry.query)) {
      issues.push({
        ruleId: 'token-media',
        location: 'tokens.json',
        message: `${entryLabel}.query "${String(entry.query)}" is not a media query. Fix: write the conditions in parentheses, such as "(min-width: 600px)".`
      });
    } else if (queries.has(entry.query.trim())) {
      issues.push({
        ruleId: 'token-media',
        location: 'tokens.json',
        message: `${label}.media lists the query "${entry.query.trim()}" twice. Fix: keep one value for each query.`
      });
    } else {
      queries.add(entry.query.trim());
    }
    if (typeof entry.value !== 'string' || !entry.value.trim()) {
      issues.push({
        ruleId: 'token-media',
        location: 'tokens.json',
        message: `${entryLabel}.value is missing. Fix: set it to the CSS value the token takes in this query.`
      });
    } else {
      validateTokenValue(issues, entryLabel, type, entry.value, 'token-media');
    }
  });
}

function validateToken(issues: ValidationIssue[], groupLabel: string, token: unknown, index: number): void {
  const label = isRecord(token) && typeof token.id === 'string' && token.id ? `${groupLabel}.token.${token.id}` : `${groupLabel}.tokens[${index}]`;
  if (!isRecord(token)) {
    issues.push({
      ruleId: 'contract-field-type',
      location: 'tokens.json',
      message: `${label} must be an object. Fix: write it as { ${quoteList(TOKEN_FIELDS)} }.`
    });
    return;
  }
  checkClosedObject(issues, label, token, TOKEN_FIELDS, TOKEN_OPTIONAL_FIELDS);
  checkId(issues, label, token.id);
  checkName(issues, `${label}.name`, token.name, TOKEN_LIMITS.name);
  if (!TOKEN_TYPES.includes(token.type as DesignToken['type'])) {
    issues.push({
      ruleId: 'contract-value-invalid',
      location: 'tokens.json',
      message: `${label}.type ${typeof token.type === 'string' ? `"${token.type}"` : 'is missing and'} is not a token type. Fix: set it to one of ${quoteList(TOKEN_TYPES)}.`
    });
  }
  if (typeof token.value !== 'string' || !token.value.trim()) {
    issues.push({
      ruleId: 'contract-missing-value',
      location: 'tokens.json',
      message: `${label}.value is missing. Fix: set it to the CSS value the token stands for, such as "#ffffff" or "8px".`
    });
  } else {
    validateTokenValue(issues, label, token.type, token.value);
  }
  validateTokenMedia(issues, label, token.type, token.media);
  checkText(issues, `${label}.description`, token.description, TOKEN_LIMITS.description, 'say where the token applies');
  if (typeof token.styleRef !== 'string' || !/^--[\w-]+$/.test(token.styleRef)) {
    issues.push({
      ruleId: 'contract-value-invalid',
      location: 'tokens.json',
      message: `${label}.styleRef ${typeof token.styleRef === 'string' ? `"${token.styleRef}"` : 'is missing and'} is not a CSS custom property. Fix: set it to the property prototypes read, such as "--app-color-surface".`
    });
  }
}
