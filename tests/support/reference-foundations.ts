import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { BlueprintProjectBundle, BrandFont } from '../../src/core/types';

export const REFERENCE_FOUNDATION_IDS = ['glassmorphic', 'retro', 'brutalist', 'heavy-typographic'] as const;

export type ReferenceFoundationId = (typeof REFERENCE_FOUNDATION_IDS)[number];

export interface ReferenceFoundationSuite {
  id: ReferenceFoundationId;
  name: string;
  description: string;
  brandFonts: BrandFont[];
  tokens: Record<string, string>;
}

const REFERENCE_FOUNDATIONS_DIR = 'tests/data/reference-foundations';

export async function loadReferenceFoundationSuites(): Promise<ReferenceFoundationSuite[]> {
  return Promise.all(
    REFERENCE_FOUNDATION_IDS.map(async id => {
      const content = await readFile(path.join(REFERENCE_FOUNDATIONS_DIR, `${id}.json`), 'utf8');
      return JSON.parse(content) as ReferenceFoundationSuite;
    })
  );
}

/**
 * Overlays one internal reference foundation suite onto a clone of the starter project.
 * Every starter primitive definition, HTML source, and CSS stylesheet remains byte-identical.
 */
export function applyReferenceFoundation(
  starterBundle: BlueprintProjectBundle,
  suite: ReferenceFoundationSuite
): BlueprintProjectBundle {
  const bundle = structuredClone(starterBundle);
  const tokenMap = new Map<string, { value: string }>(
    bundle.tokens.tokenGroups.flatMap(group =>
      group.tokens.map(token => [`${group.id}.${token.id}`, token] as [string, { value: string }])
    )
  );

  for (const [key, value] of Object.entries(suite.tokens)) {
    const token = tokenMap.get(key);
    if (!token) {
      throw new Error(`Reference foundation "${suite.id}" names unknown token "${key}".`);
    }
    token.value = value;
  }

  if (bundle.brand) {
    const existing = new Set(bundle.brand.fonts.map(font => font.family.toLowerCase()));
    for (const font of suite.brandFonts) {
      if (!existing.has(font.family.toLowerCase())) {
        bundle.brand.fonts.push(structuredClone(font));
        existing.add(font.family.toLowerCase());
      }
    }
  }

  return bundle;
}
