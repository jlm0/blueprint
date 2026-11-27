import {
  checkClosedObject,
  checkEntries,
  checkId,
  checkName,
  checkProse,
  checkText,
  isRecord,
  isStringList,
  quoteList
} from './contract-checks';
import { DECLARED_GROUP_FIELDS } from './reusable-contract';
import type { ProductionRelationshipKind, ScreenDefinition, ScreenFile, ScreenSection, ValidationIssue } from './types';
import { validationMessages } from './validation-rules';

export const SCREEN_FILE_FIELDS = ['schemaVersion', 'projectId', 'pages', 'screens'] as const;
export const PAGE_FIELDS = DECLARED_GROUP_FIELDS;

/** Field order every screen is written in; `version` and `productionRelationship` are the only optional fields. */
export const SCREEN_FIELD_ORDER = [
  'id',
  'name',
  'version',
  'description',
  'framePresetId',
  'page',
  'styleRefs',
  'styleEvidence',
  'notes',
  'prototypeOnly',
  'implementationHints',
  'productionRelationship',
  'implementationTargets',
  'prototype',
  'sections'
] as const satisfies ReadonlyArray<keyof ScreenDefinition>;
export const SCREEN_OPTIONAL_FIELDS = ['version', 'productionRelationship'] as const;
export const SCREEN_FIELDS = SCREEN_FIELD_ORDER.filter(field => !(SCREEN_OPTIONAL_FIELDS as readonly string[]).includes(field));

export const SECTION_FIELDS = [
  'id',
  'name',
  'description',
  'styleRefs',
  'styleEvidence',
  'uses',
  'prototypeOnly',
  'notes',
  'implementationHints',
  'implementationTargets'
] as const satisfies ReadonlyArray<keyof ScreenSection>;

export const SECTION_USE_FIELDS = ['kind', 'id', 'reason'] as const;
export const SECTION_USE_OPTIONAL_FIELDS = ['binding'] as const;
export const PRODUCTION_RELATIONSHIP_FIELDS = ['kind', 'notes'] as const;
export const PRODUCTION_RELATIONSHIP_OPTIONAL_FIELDS = ['routePath', 'targetScreenId', 'replacedSectionId'] as const;
export const SCREEN_PROTOTYPE_FIELDS = ['source', 'styles', 'states', 'assetRefs', 'reviewConditions'] as const;
export const SCREEN_PROTOTYPE_OPTIONAL_FIELDS = ['renderedUses', 'localValueExceptions'] as const;

export const PRODUCTION_RELATIONSHIP_KINDS = [
  'new-route',
  'existing-route',
  'state-of-existing-screen',
  'variant-of-existing-screen',
  'section-replacement',
  'embedded-flow'
] as const;

export const SCREEN_LIMITS = {
  pageName: 24,
  pageDescription: 120,
  name: 32,
  description: 200,
  reason: 200,
  note: 200
} as const;

export interface ProseField {
  /** Path below the boundary, such as "description" or "notes[0]". */
  path: string;
  text: string;
}

/** Prose a screen carries itself; each section's prose is listed by {@linkcode sectionProseFields}. */
export function screenProseFields(screen: Record<string, unknown>): ProseField[] {
  const fields: ProseField[] = [];
  addProse(fields, 'description', screen.description);
  addEntries(fields, 'notes', screen.notes);
  addEntries(fields, 'implementationHints', screen.implementationHints);
  if (isRecord(screen.productionRelationship)) addEntries(fields, 'productionRelationship.notes', screen.productionRelationship.notes);
  return fields;
}

export function sectionProseFields(section: Record<string, unknown>): ProseField[] {
  const fields: ProseField[] = [];
  addProse(fields, 'description', section.description);
  (Array.isArray(section.uses) ? section.uses : []).forEach((use, index) => addProse(fields, `uses[${index}].reason`, use?.reason));
  addEntries(fields, 'notes', section.notes);
  addEntries(fields, 'implementationHints', section.implementationHints);
  return fields;
}

export function pageProseFields(page: Record<string, unknown>): ProseField[] {
  const fields: ProseField[] = [];
  addProse(fields, 'description', page.description);
  return fields;
}

/** Checks screens.json against its fixed shape and the prose rules; reference checks stay in validateProject. */
export function collectScreenContractIssues(issues: ValidationIssue[], screens: ScreenFile): void {
  checkClosedObject(issues, 'screens.json', screens, SCREEN_FILE_FIELDS);
  if (!Array.isArray(screens.pages)) {
    issues.push({
      ruleId: 'contract-field-type',
      location: 'screens.json',
      message: 'screens.pages must be a list. Fix: declare each page as { "id", "name", "description" }.'
    });
  } else {
    screens.pages.forEach((page, index) => validatePage(issues, page, index));
  }
  if (Array.isArray(screens.screens)) {
    screens.screens.forEach((screen, index) => validateScreenShape(issues, screen, index));
  }
}

export function validateScreenContract(errors: string[], screens: ScreenFile): void {
  const issues: ValidationIssue[] = [];
  collectScreenContractIssues(issues, screens);
  errors.push(...validationMessages(issues));
}

function validatePage(issues: ValidationIssue[], page: unknown, index: number): void {
  const label = isRecord(page) && typeof page.id === 'string' && page.id ? `screens.page.${page.id}` : `screens.pages[${index}]`;
  if (!isRecord(page)) {
    issues.push({
      ruleId: 'contract-field-type',
      location: 'screens.json',
      message: `${label} must be an object. Fix: declare it as { "id", "name", "description" }.`
    });
    return;
  }
  checkClosedObject(issues, label, page, PAGE_FIELDS);
  checkId(issues, label, page.id);
  checkName(issues, `${label}.name`, page.name, SCREEN_LIMITS.pageName);
  checkText(issues, `${label}.description`, page.description, SCREEN_LIMITS.pageDescription, 'say which screens the page holds');
  for (const field of pageProseFields(page)) checkProse(issues, `${label}.${field.path}`, field.text);
}

function validateScreenShape(issues: ValidationIssue[], item: unknown, index: number): void {
  const label = isRecord(item) && typeof item.id === 'string' && item.id ? `screen.${item.id}` : `screens.screens[${index}]`;
  if (!isRecord(item)) {
    issues.push({
      ruleId: 'contract-field-type',
      location: 'screens.json',
      message: `${label} must be an object. Fix: write it in the screen shape that AGENTS.md describes.`
    });
    return;
  }
  const withoutFlow = Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'flow'));
  checkClosedObject(issues, label, withoutFlow, SCREEN_FIELDS, SCREEN_OPTIONAL_FIELDS);
  checkId(issues, label, item.id);
  checkName(issues, `${label}.name`, item.name, SCREEN_LIMITS.name);
  checkText(issues, `${label}.description`, item.description, SCREEN_LIMITS.description, 'say what the screen shows and when it appears');
  checkLists(issues, label, item);
  if ('productionRelationship' in item) validateProductionRelationshipShape(issues, `${label}.productionRelationship`, item.productionRelationship);
  if (isRecord(item.prototype)) {
    checkClosedObject(issues, `${label}.prototype`, item.prototype, SCREEN_PROTOTYPE_FIELDS, SCREEN_PROTOTYPE_OPTIONAL_FIELDS);
  }
  for (const field of screenProseFields(item)) checkProse(issues, `${label}.${field.path}`, field.text);
  if (!Array.isArray(item.sections)) return;
  item.sections.forEach((section, sectionIndex) => validateSectionShape(issues, label, section, sectionIndex));
}

function validateSectionShape(issues: ValidationIssue[], screenLabel: string, item: unknown, index: number): void {
  const label = isRecord(item) && typeof item.id === 'string' && item.id ? `${screenLabel}.section.${item.id}` : `${screenLabel}.sections[${index}]`;
  if (!isRecord(item)) {
    issues.push({
      ruleId: 'contract-field-type',
      location: 'screens.json',
      message: `${label} must be an object. Fix: write it in the section shape that AGENTS.md describes.`
    });
    return;
  }
  checkClosedObject(issues, label, item, SECTION_FIELDS);
  checkId(issues, label, item.id);
  checkName(issues, `${label}.name`, item.name, SCREEN_LIMITS.name);
  checkText(issues, `${label}.description`, item.description, SCREEN_LIMITS.description, 'say what the section holds');
  checkLists(issues, label, item);
  if (Array.isArray(item.uses)) {
    item.uses.forEach((use, useIndex) => {
      const useLabel = `${label}.uses[${useIndex}]`;
      if (!isRecord(use)) {
        issues.push({
          ruleId: 'contract-field-type',
          location: 'screens.json',
          message: `${useLabel} must be an object. Fix: write it as { "kind", "id", "reason" }.`
        });
        return;
      }
      checkClosedObject(issues, useLabel, use, SECTION_USE_FIELDS, SECTION_USE_OPTIONAL_FIELDS);
      checkText(issues, `${useLabel}.reason`, use.reason, SCREEN_LIMITS.reason, 'say what the piece does in this section');
    });
  }
  for (const field of sectionProseFields(item)) checkProse(issues, `${label}.${field.path}`, field.text);
}

function checkLists(issues: ValidationIssue[], label: string, item: Record<string, unknown>): void {
  if ('styleRefs' in item && !isStringList(item.styleRefs)) {
    issues.push({
      ruleId: 'contract-field-type',
      location: 'screens.json',
      message: `${label}.styleRefs must be a list of strings. Fix: write it as [] or ["…"].`
    });
  }
  for (const field of ['notes', 'implementationHints'] as const) {
    if (field in item) checkEntries(issues, `${label}.${field}`, item[field], SCREEN_LIMITS.note);
  }
  for (const field of ['styleEvidence', 'implementationTargets', 'uses'] as const) {
    if (field in item && !Array.isArray(item[field])) {
      issues.push({
        ruleId: 'contract-field-type',
        location: 'screens.json',
        message: `${label}.${field} must be a list. Fix: write it as [] when there is nothing to record.`
      });
    }
  }
  if ('prototypeOnly' in item && typeof item.prototypeOnly !== 'boolean') {
    issues.push({
      ruleId: 'contract-field-type',
      location: 'screens.json',
      message: `${label}.prototypeOnly must be true or false. Fix: write false unless it never ships.`
    });
  }
}

function validateProductionRelationshipShape(issues: ValidationIssue[], label: string, relationship: unknown): void {
  if (!isRecord(relationship)) {
    issues.push({
      ruleId: 'contract-field-type',
      location: 'screens.json',
      message: `${label} must be an object. Fix: write it as { "kind", "notes" } with the route fields its kind needs, or remove it until the route is decided.`
    });
    return;
  }
  checkClosedObject(issues, label, relationship, PRODUCTION_RELATIONSHIP_FIELDS, PRODUCTION_RELATIONSHIP_OPTIONAL_FIELDS);
  if (!PRODUCTION_RELATIONSHIP_KINDS.includes(relationship.kind as ProductionRelationshipKind)) {
    issues.push({
      ruleId: 'contract-value-invalid',
      location: 'screens.json',
      message: `${label}.kind ${typeof relationship.kind === 'string' ? `"${relationship.kind}"` : 'is missing and'} is not a relationship kind. Fix: set it to one of ${quoteList(PRODUCTION_RELATIONSHIP_KINDS)}.`
    });
  }
  if ('notes' in relationship) checkEntries(issues, `${label}.notes`, relationship.notes, SCREEN_LIMITS.note);
}

function addProse(fields: ProseField[], path: string, text: unknown): void {
  if (typeof text === 'string' && text.trim()) fields.push({ path, text });
}

function addEntries(fields: ProseField[], path: string, entries: unknown): void {
  if (!Array.isArray(entries)) return;
  entries.forEach((entry, index) => addProse(fields, `${path}[${index}]`, entry));
}
