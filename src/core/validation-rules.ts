export type ValidationRuleCategory =
  | 'schema'
  | 'contract'
  | 'token'
  | 'primitive'
  | 'reusable'
  | 'screen'
  | 'style'
  | 'naming'
  | 'prose'
  | 'brand'
  | 'inspo'
  | 'prototype'
  | 'handoff';

export interface ValidationRuleMeta {
  readonly category: ValidationRuleCategory;
  readonly description: string;
}

/** Closed catalog of machine-readable identifiers emitted on every validation diagnostic. */
export const VALIDATION_RULES = {
  // Style value & CSS lint rules
  'literal-color': { category: 'style', description: 'Rejects undeclared literal color values in stylesheets.' },
  'named-color': { category: 'style', description: 'Rejects undeclared CSS named colors in stylesheets.' },
  'restated-token': { category: 'style', description: 'Rejects literal lengths that restate a declared token value.' },
  'untokenized-value': { category: 'style', description: 'Rejects raw color, spacing, radius, border, shadow, or typography values that bypass foundation tokens.' },
  'raw-font-family': { category: 'style', description: 'Rejects direct font-family declarations that do not read a token or inherit.' },
  'raw-font-size': { category: 'style', description: 'Rejects direct font-size or font declarations that do not read a token or inherit.' },
  'native-control': { category: 'style', description: 'Rejects hand-built native form controls outside primitives unless marked.' },
  contrast: { category: 'token', description: 'Checks semantic color role pairs against WCAG contrast minimums.' },
  'primitive-set': { category: 'primitive', description: 'Rejects primitives declared outside the closed Blueprint primitive set.' },
  'inline-style': { category: 'style', description: 'Rejects inline style attributes in prototype markup.' },
  'style-element': { category: 'style', description: 'Rejects <style> elements inside prototype markup.' },
  'undeclared-variable': { category: 'style', description: 'Rejects CSS custom property reads not backed by a token or param.' },
  'local-custom-property': { category: 'style', description: 'Rejects local CSS custom property declarations in stylesheets.' },
  'whole-value-exception': { category: 'style', description: 'Requires localValueExceptions entries to match the entire declaration value.' },
  'unmatched-exception': { category: 'style', description: 'Rejects localValueExceptions entries that match no stylesheet declaration.' },
  'inline-svg': { category: 'style', description: 'Rejects inline SVGs outside icon primitives, slots, or brand marks.' },
  'parallel-palette': { category: 'token', description: 'Rejects duplicate color token IDs across multiple token groups.' },
  'token-prefix': { category: 'token', description: 'Requires token styleRef values to start with the --app- prefix.' },
  'placeholder-text': { category: 'contract', description: 'Rejects placeholder markers and angle-bracket stubs in structured JSON.' },
  'asset-attribute': { category: 'prototype', description: 'Rejects asset-loading attributes outside controlled prototype.assetRefs.' },
  'class-attribute-selector': { category: 'style', description: 'Rejects [class] attribute selectors that bypass reachability checks.' },
  'presentational-markup': { category: 'style', description: 'Rejects deprecated presentational HTML tags and color attributes.' },
  'unparsed-stylesheet': { category: 'style', description: 'Rejects stylesheets with syntax errors that prevent rule inspection.' },
  'selector-root': { category: 'style', description: 'Requires every boundary stylesheet selector to start at an owning root.' },
  'unnamed-owner': { category: 'style', description: 'Requires shared stylesheets to name every boundary that declares them.' },
  'reach-root': { category: 'style', description: 'Restricts cross-boundary root selectors to layout placement properties.' },
  'reach-through': { category: 'style', description: 'Rejects selectors that reach inside another placed reusable boundary.' },
  'reach-forwarded': { category: 'style', description: 'Restricts forwarded class selectors on placed reusables to layout properties.' },
  'reach-foreign-part': { category: 'style', description: 'Rejects selectors targeting internal classes owned by another reusable.' },
  'reach-descendant': { category: 'style', description: 'Rejects unanchored descendant type or universal selectors crossing placements.' },
  'svg-paint-attribute': { category: 'style', description: 'Rejects literal colors in SVG presentation attributes.' },
  'exploration-candidate': { category: 'screen', description: 'Surfaces style or source rule failures introduced by exploration candidates.' },
  important: { category: 'style', description: 'Rejects !important declarations in governed stylesheets.' },
  'token-value-type': { category: 'token', description: 'Requires each token value to parse cleanly as its declared token type.' },
  'brand-font-list': { category: 'brand', description: 'Validates brand.fonts entries, sources, and asset paths.' },
  'brand-font-unused': { category: 'brand', description: 'Requires every asset font file declared in brand.fonts to be loaded by an @font-face rule.' },
  'font-family-declared': { category: 'brand', description: 'Requires non-generic font families in typography tokens to appear in brand.fonts.' },
  'font-face-asset': { category: 'brand', description: 'Requires @font-face rules to load files declared in brand.fonts assets.' },
  'id-length': { category: 'naming', description: 'Enforces the maximum character length on identifiers.' },
  'id-placeholder': { category: 'naming', description: 'Rejects placeholder words inside identifiers.' },
  'id-trailing-number': { category: 'naming', description: 'Rejects non-versioned trailing digits in identifiers.' },
  'id-version-word': { category: 'naming', description: 'Rejects version words inside identifiers.' },
  'id-generated': { category: 'naming', description: 'Rejects hash-like generated segments in reusable identifiers.' },
  'screen-name-version': { category: 'naming', description: 'Requires screen name and version pairs to be unique.' },
  'screen-name-word': { category: 'naming', description: 'Rejects version words inside screen display names.' },
  'primitive-name': { category: 'naming', description: 'Requires unique display names across primitives.' },
  'component-name': { category: 'naming', description: 'Requires unique display names across components.' },
  'page-name': { category: 'naming', description: 'Requires unique display names across pages.' },
  'component-id-shared': { category: 'naming', description: 'Rejects component IDs that collide with a primitive ID.' },
  'reusable-source-path': { category: 'naming', description: 'Requires reusable sources to live at their canonical prototype path.' },
  'reusable-root-id': { category: 'naming', description: 'Requires reusable root elements to carry the matching boundary attribute.' },
  'id-kebab-case': { category: 'naming', description: 'Requires identifiers to use kebab-case formatting.' },
  'single-value-axis': { category: 'naming', description: 'Requires single-value reusable axes to use the id default.' },
  'axis-forwarding': { category: 'reusable', description: 'Validates forwarded @size and @state values between reusables.' },
  'variant-list': { category: 'reusable', description: 'Validates multi-variant placement lists and section binding variants.' },
  'variant-selector': { category: 'style', description: 'Requires multi-variant CSS selectors to use the ~= attribute matcher.' },
  'icon-label': { category: 'reusable', description: 'Requires paired role="img" and aria-label on meaningful icon placements.' },
  'base-sheet': { category: 'style', description: 'Enforces selector, at-rule, and stylesheet rules on manifest.baseSheet.' },
  'variant-canvas': { category: 'reusable', description: 'Requires variant.canvas references to name declared color tokens.' },
  'param-value': { category: 'reusable', description: 'Validates reusable param declarations and placement param-* values.' },
  'token-media': { category: 'token', description: 'Validates token.media responsive query lists and values.' },
  'scale-monotonicity': { category: 'token', description: 'Requires ordered spacing, radius, stroke, size, and typographic scales to step monotonically without forcing rigid ratios.' },
  'typography-line-height': { category: 'token', description: 'Keeps line heights within readable ranges for each typographic tier.' },
  'surface-progression': { category: 'token', description: 'Requires stacked surface levels to progress monotonically in perceptual OKLCH lightness.' },

  // Schema & load shape rules
  'schema-version-outdated': { category: 'schema', description: 'Reports structured files or records on an older schemaVersion.' },
  'schema-version-newer': { category: 'schema', description: 'Reports structured files or records newer than this Blueprint release.' },
  'contract-shape': { category: 'schema', description: 'Reports structured JSON shape violations caught by schema parsing.' },

  // Core structured contract rules
  'contract-field-unknown': { category: 'contract', description: 'Rejects unknown fields on closed contract objects.' },
  'contract-field-missing': { category: 'contract', description: 'Rejects missing required fields on contract objects.' },
  'contract-field-type': { category: 'contract', description: 'Rejects contract fields whose runtime JSON type is invalid.' },
  'contract-duplicate-id': { category: 'contract', description: 'Rejects duplicate IDs within a contract collection.' },
  'contract-project-id-mismatch': { category: 'contract', description: 'Requires every structured file projectId to match manifest.project.id.' },
  'contract-reference-missing': { category: 'contract', description: 'Rejects references to undeclared boards, presets, pages, groups, tokens, or boundaries.' },
  'contract-value-invalid': { category: 'contract', description: 'Rejects field values outside allowed enums, formats, or numeric bounds.' },
  'contract-text-length': { category: 'contract', description: 'Enforces character length limits on contract text fields.' },
  'contract-name-case': { category: 'contract', description: 'Requires contract display names to use sentence case.' },
  'contract-missing-value': { category: 'contract', description: 'Rejects missing or empty required contract strings and lists.' },

  // Simplified Technical English prose rules
  'prose-semicolon': { category: 'prose', description: 'Rejects semicolons in agent-authored contract prose.' },
  'prose-phrasal-verb': { category: 'prose', description: 'Rejects phrasal verbs in agent-authored contract prose.' },
  'prose-marketing-adjective': { category: 'prose', description: 'Rejects marketing buzzwords in agent-authored contract prose.' },
  'prose-nominalization': { category: 'prose', description: 'Rejects nominalized action phrases in agent-authored contract prose.' },
  'prose-long-sentence': { category: 'prose', description: 'Rejects sentences exceeding the word limit in contract prose.' },
  'prose-dangling-conjunction': { category: 'prose', description: 'Rejects trailing conjunctions at the end of contract prose.' },
  'prose-line-break': { category: 'prose', description: 'Rejects multi-line breaks in single-line contract prose fields.' },
  'prose-sentence-form': { category: 'prose', description: 'Requires contract prose to begin capitalized and end with punctuation.' },

  // Locked primitives & reusable contracts
  'primitive-missing': { category: 'primitive', description: 'Rejects high-fidelity projects missing a locked base primitive.' },
  'primitive-locked-field': { category: 'primitive', description: 'Protects locked primitive names, groups, platforms, and axis/slot floors.' },
  'primitive-locked-text': { category: 'primitive', description: 'Protects Blueprint-owned text on locked base primitives.' },
  'reusable-platform-compatibility': { category: 'reusable', description: 'Requires reusable platforms to fit within all dependency platforms.' },
  'reusable-axis-misplaced-size': { category: 'reusable', description: 'Rejects size tokens placed inside variant or state axes.' },
  'reusable-unsupported-combination': { category: 'reusable', description: 'Validates unsupported axis-and-state declarations on reusables.' },
  'reusable-slot-mismatch': { category: 'reusable', description: 'Requires declared slots, markup markers, and accepts lists to match.' },
  'reusable-root-axis-attribute': { category: 'reusable', description: 'Rejects hand-authored axis attributes on reusable root elements.' },
  'reusable-self-dependency': { category: 'reusable', description: 'Rejects reusables that declare themselves in uses.' },

  // Screens, explorations, history
  'screen-version-sequence': { category: 'screen', description: 'Requires shared route/name screens to use consecutive versions starting at 1.' },
  'screen-legacy-flow': { category: 'screen', description: 'Rejects deprecated screen.flow fields superseded by screen.page.' },
  'exploration-duplicate-target': { category: 'screen', description: 'Rejects multiple active explorations targeting the same screen condition.' },
  'exploration-baseline-stale': { category: 'screen', description: 'Rejects exploration records whose baseDigest does not match baseline files.' },
  'exploration-candidate-count': { category: 'screen', description: 'Requires each exploration to hold between 2 and 5 candidates.' },
  'exploration-lifecycle-mismatch': { category: 'screen', description: 'Validates lifecycle-dependent exploration fields and review conditions.' },
  'exploration-source-ownership': { category: 'screen', description: 'Requires exploration prototype files to stay under their owned directory.' },
  'history-version-sequence': { category: 'screen', description: 'Requires screen history entries to use unique consecutive versions from 1.' },
  'history-record-integrity': { category: 'screen', description: 'Validates immutable history file markers, review pairs, and replacement links.' },

  // Brand & inspo
  'brand-required': { category: 'brand', description: 'Requires brand.json and at least one mark in strict mode.' },
  'brand-starter-placeholder': { category: 'brand', description: 'Rejects starter placeholder brand copy, mark descriptions, and mark SVGs in strict mode.' },
  'tokens-starter-defaults': { category: 'token', description: 'Rejects un-themed neutral starter color and system-font tokens in strict mode.' },
  'brand-inspo-unapproved': { category: 'inspo', description: 'Requires an approved inspo direction before brand.json exists alongside inspo.json.' },
  'brand-mark-source': { category: 'brand', description: 'Validates brand mark SVG files for safety, viewBox, and valid coordinates.' },
  'brand-mark-handoff': { category: 'brand', description: 'Enforces currentColor and outlined-path rules on brand marks in strict mode.' },
  'brand-mark-contrast': { category: 'brand', description: 'Requires brand mark variants to meet 3:1 contrast in strict mode.' },

  // Rendered audit rules
  'rendered-contrast': { category: 'style', description: 'Rejects visible rendered text that fails WCAG contrast minimums against its painted backdrop.' },
  'rendered-overflow': { category: 'prototype', description: 'Rejects visible foreground content overflowing the viewport horizontally.' },
  'rendered-clipping': { category: 'prototype', description: 'Rejects clipped text lines inside non-ellipsis overflow containers.' },
  'rendered-overlap': { category: 'prototype', description: 'Rejects same-flow visible text or interactive elements colliding with each other.' },
  'rendered-safe-area': { category: 'prototype', description: 'Rejects visible text or interactive targets intruding into mobile safe-area insets.' },
  'rendered-touch-target': { category: 'prototype', description: 'Rejects undersized mobile interactive targets that fail WCAG 2.5.8 spacing.' },
  'rendered-font-load': { category: 'brand', description: 'Rejects declared brand asset fonts that fail to load or decode in Chromium.' },
  'rendered-font-fallback': { category: 'brand', description: 'Rejects visible text falling back to system fonts instead of its declared asset font.' },
  'rendered-untyped-text': { category: 'brand', description: 'Rejects visible text rendering in browser-default Times without a declared serif brand font.' },
  'rendered-brand-min-size': { category: 'brand', description: 'Rejects rendered brand marks shrunk below minimumSize or distorted in aspect ratio.' },

  // Prototype host, files, source graph
  'prototype-host-policy': { category: 'prototype', description: 'Requires manifest.prototypeHost to deny network access and scripts.' },
  'prototype-file-missing': { category: 'prototype', description: 'Rejects missing prototype sources, stylesheets, assets, or brand marks.' },
  'prototype-path-unsafe': { category: 'prototype', description: 'Rejects prototype paths escaping the project root or assetRoots.' },
  'prototype-rendered-uses-mismatch': { category: 'prototype', description: 'Requires screen renderedUses to match declared section uses.' },
  'prototype-source-graph': { category: 'prototype', description: 'Reports compilation errors across declared prototype boundaries and states.' },

  // Strict handoff readiness
  'handoff-contract-version': { category: 'handoff', description: 'Requires supported manifest.handoffContractVersion in strict mode.' },
  'handoff-implementation-target': { category: 'handoff', description: 'Requires populated implementationTargets with zero unresolved decisions in strict mode.' },
  'handoff-style-evidence': { category: 'handoff', description: 'Requires resolved styleEvidence for every declared styleRef in strict mode.' },
  'handoff-production-relationship': { category: 'handoff', description: 'Requires valid screen.productionRelationship metadata in strict mode.' },
  'handoff-composition-binding': { category: 'handoff', description: 'Requires strict section use bindings with slot and binding details.' },
  'handoff-section-marker': { category: 'handoff', description: 'Requires data-blueprint-section markers in screen markup in strict mode.' }
} as const satisfies Record<string, ValidationRuleMeta>;

export type ValidationRuleId = keyof typeof VALIDATION_RULES;

export const VALIDATION_RULE_IDS: readonly ValidationRuleId[] = Object.keys(VALIDATION_RULES) as ValidationRuleId[];

export interface ValidationIssue {
  ruleId: ValidationRuleId;
  message: string;
  boundary?: string;
  location?: string;
}

export interface ValidationDiagnostic extends ValidationIssue {
  category: 'contract' | 'style';
}

export function isValidationRuleId(value: string): value is ValidationRuleId {
  return Object.hasOwn(VALIDATION_RULES, value);
}

export function validationMessages(issues: readonly ValidationIssue[]): string[] {
  return issues.map(issue => issue.message);
}
