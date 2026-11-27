import { lintSourceControls } from './control-lint';
import { handBuiltControlError, localStyleValueError } from './findings';
import { prototypeFileCopies } from './exploration';
import { collectStylesheetFontFaceIssues } from './font-rules';
import { lintStylesheetValues, readLengthTokens } from './style-lint';
import {
  collectExceptionIssues,
  collectSourceIssues,
  collectStylesheetIssues,
  createStyleContext,
  ownersAfterCopy,
  placementKey,
  styleRuleMessage,
  withScreenFiles,
  type Boundary,
  type StyleContext
} from './style-rules';
import type { BlueprintProjectBundle, PrototypeAsset, ValidationIssue } from './types';
import { validationMessages } from './validation-rules';

function sourceIssues(context: StyleContext, screen: Boundary, primitiveIds: ReadonlySet<string>): ValidationIssue[] {
  const source = context.bundle.prototypeSourceContents[screen.source];
  return [
    ...lintSourceControls(screen.label, screen.source, source ?? '', primitiveIds).map(issue => ({
      ruleId: 'native-control' as const,
      location: `${issue.sourceRef}:${issue.line}`,
      message: handBuiltControlError(issue)
    })),
    ...collectSourceIssues(context, screen).map(issue => ({
      ruleId: issue.rule,
      location: issue.location,
      message: styleRuleMessage(issue)
    }))
  ];
}

function stylesheetIssues(context: StyleContext, styleRef: string, owners: Boundary[], lengthTokens: ReadonlyMap<string, string>): ValidationIssue[] {
  const css = context.bundle.prototypeSourceContents[styleRef];
  if (css === undefined) return [];
  const values = new Map<string, ValidationIssue>();
  const exceptionLists = new Set<string>();
  for (const owner of owners) {
    const exceptionList = `${owner.kind}\n${JSON.stringify(owner.exceptions)}`;
    if (exceptionLists.has(exceptionList)) continue;
    exceptionLists.add(exceptionList);
    for (const issue of lintStylesheetValues(owner.label, styleRef, css, owner.exceptions, lengthTokens, owner.kind)) {
      const key = `${issue.property}\n${issue.value}`;
      if (!values.has(key)) values.set(key, { ruleId: issue.rule, location: issue.styleRef, message: localStyleValueError(issue) });
    }
  }
  const issues = [...values.values()];
  if (context.bundle.brand) collectStylesheetFontFaceIssues(issues, context.bundle.brand, styleRef, css);
  return [
    ...issues,
    ...collectStylesheetIssues(context, styleRef, owners).map(issue => ({
      ruleId: issue.rule,
      location: issue.location,
      message: styleRuleMessage(issue)
    }))
  ];
}

/**
 * Each error that a candidate of an active exploration gains, so that validate agrees with `promote`. Each file gets one rule pass
 * in one validation, and each candidate that names the file reads that result. A sheet gets a second pass only for a source that
 * gives the reach checks other input. A rule that reads no candidate file reports in the canonical pass, so it does not run here.
 */
export function collectCandidateRuleIssues(
  bundle: BlueprintProjectBundle<PrototypeAsset>,
  canonicalErrors: ReadonlySet<string>,
  onFileLint: (file: string) => void = () => {}
): ValidationIssue[] {
  const active = (bundle.explorations?.explorations ?? []).filter(exploration => exploration.lifecycle === 'active' && Array.isArray(exploration.candidates));
  if (!active.some(exploration => exploration.candidates.length > 0)) return [];
  const context = createStyleContext(bundle);
  const lengthTokens = readLengthTokens(bundle);
  const primitiveIds = new Set(bundle.primitives.primitives.map(primitive => primitive.id));
  const passes = new Map<string, readonly ValidationIssue[]>();
  const lintOnce = (key: string, file: string, lint: () => ValidationIssue[]): readonly ValidationIssue[] => {
    const known = passes.get(key);
    if (known) return known;
    onFileLint(file);
    const found = lint();
    passes.set(key, found);
    return found;
  };
  // The fix of a canonical error also shows what the candidate still holds, so a repeat of it stays out of the list until then.
  const gained = (found: ValidationIssue[], target: string, written: string): ValidationIssue[] => (
    found.filter(issue => !canonicalErrors.has(written === '' ? issue.message : issue.message.replaceAll(written, target)))
  );
  const issues: ValidationIssue[] = [];
  for (const exploration of active) {
    const current = context.boundaries.find(boundary => boundary.kind === 'screen' && boundary.id === exploration.target?.screenId);
    if (!current) continue;
    for (const candidate of exploration.candidates) {
      const { source, styles } = candidate.prototype ?? {};
      if (typeof source !== 'string' || !Array.isArray(styles)) continue;
      const screen = withScreenFiles(current, source, styles, bundle.prototypeSourceContents[source]);
      const sheets = prototypeFileCopies(current, { source, styles }).slice(1);
      const placements = placementKey(screen, context);
      const sheetOwners = sheets.map(([target]) => ownersAfterCopy(context, target, current, screen));
      const projectedOwners = [...new Set([screen, ...sheetOwners.flat()])].map(owner => (
        owner === screen ? owner : { ...owner, styles: owner.styles.map(styleRef => sheets.find(([target]) => target === styleRef)?.[1] ?? styleRef) }
      ));
      const found = [
        ...lintOnce(`source\n${current.id}\n${source}`, source, () => gained(sourceIssues(context, screen, primitiveIds), current.source, source)),
        ...sheets.flatMap(([target, written], index) => lintOnce(`sheet\n${current.id}\n${target}\n${written}\n${placements}`, written, () => gained(stylesheetIssues(context, written, sheetOwners[index], lengthTokens), target, written))),
        ...gained(collectExceptionIssues(context, projectedOwners).map(issue => ({ ruleId: issue.rule, location: issue.location, message: styleRuleMessage(issue) })), '', '')
      ];
      const seen = new Set<string>();
      for (const issue of found) {
        if (seen.has(issue.message)) continue;
        seen.add(issue.message);
        issues.push({
          ruleId: issue.ruleId,
          boundary: `exploration.${exploration.id}.candidate.${candidate.id}`,
          ...(issue.location === undefined ? {} : { location: issue.location }),
          message: `exploration.${exploration.id} candidate.${candidate.id}: ${issue.message}`
        });
      }
    }
  }
  return issues;
}

export function collectCandidateRuleErrors(
  bundle: BlueprintProjectBundle<PrototypeAsset>,
  canonicalErrors: ReadonlySet<string>,
  onFileLint: (file: string) => void = () => {}
): string[] {
  return validationMessages(collectCandidateRuleIssues(bundle, canonicalErrors, onFileLint));
}
