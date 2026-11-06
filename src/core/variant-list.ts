export type VariantListIssue =
  | { kind: 'spacing'; list: string }
  | { kind: 'repeated'; id: string; list: string }
  | { kind: 'undeclared'; ids: string[] };

export interface VariantListSource {
  placed: string;
  written: (list: string) => string;
}

export function hasVariantSeparator(value: string): boolean {
  return /[\s,|]/.test(value);
}

export function variantListIds(value: string): string[] {
  return value.split(/[\s,|]+/).filter(Boolean);
}

export function checkVariantList(value: string, declared: readonly string[]): VariantListIssue | undefined {
  const ids = variantListIds(value);
  const list = ids.join(' ');
  if (list !== value) return { kind: 'spacing', list };
  const repeated = ids.find((id, index) => ids.indexOf(id) !== index);
  if (repeated !== undefined) return { kind: 'repeated', id: repeated, list: [...new Set(ids)].join(' ') };
  const undeclared = ids.filter(id => !declared.includes(id));
  return undeclared.length > 0 ? { kind: 'undeclared', ids: undeclared } : undefined;
}

export function variantListMessage(issue: VariantListIssue, value: string, declared: readonly string[], { placed, written }: VariantListSource): string {
  if (issue.kind === 'spacing') {
    return `${placed} receives ${written(value)}. Fix: separate the variants with one space, as ${written(issue.list)}.`;
  }
  if (issue.kind === 'repeated') {
    return `${placed} receives ${written(value)}, which lists "${issue.id}" twice. Fix: write each variant once in this list, as ${written(issue.list)}.`;
  }
  const named = issue.ids.map(id => `"${id}"`).join(', ');
  const several = issue.ids.length > 1;
  const declares = declared.length > 0 ? `it declares ${declared.map(id => `"${id}"`).join(', ')}` : 'it declares none';
  return `${placed} does not declare the variant${several ? 's' : ''} ${named} of ${written(value)}; ${declares}. Fix: remove ${named} from this variant list, or add ${several ? 'them' : 'it'} to variants.values of ${placed}.`;
}
