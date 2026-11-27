import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { starterBrandPlaceholderIssues, starterNeutralTokenIssues } from '../../src/core/brand-lint';
import { loadProjectFromFs } from '../../src/core/load';
import { createReadinessReport, validateProject } from '../../src/prototype/validate-project';

const STARTER = 'starter/design/blueprint';
const MERIDIAN = 'fixtures/valid/meridian-finance/design/blueprint';

const CUSTOM_MARK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M2 2h20v20H2z"/></svg>';

async function customizedStarterBrand() {
  const bundle = await loadProjectFromFs(STARTER);
  const brand = bundle.brand!;
  brand.name = 'Acme Ledger';
  brand.tagline = 'Fast treasury for growing teams.';
  brand.personality = [{ name: 'Direct', description: 'Numbers first, short context second.' }];
  brand.voice = { summary: 'Concise and factual.', do: ['Paid $420 on Tuesday.'], dont: ['Oops!'] };
  brand.marks = [
    {
      ...brand.marks[0]!,
      id: 'acme-mark',
      name: 'Acme Mark',
      description: 'Geometric square representing a ledger block.',
      source: 'brand/acme-mark.svg'
    }
  ];
  bundle.prototypeSourceContents['brand/acme-mark.svg'] = CUSTOM_MARK_SVG;
  return bundle;
}

describe('starter brand and token readiness blockers', () => {
  it('flags starter brand placeholders across SVGs, descriptions, tagline, and full starter copy while ignoring brand.usage alone', async () => {
    const starter = await loadProjectFromFs(STARTER);
    const issues = starterBrandPlaceholderIssues(starter);
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.ruleId, 'brand-starter-placeholder');
    assert.equal(issues[0]?.location, 'brand.json');
    assert.match(
      issues[0]!.message,
      /starter mark SVG \(brand\/mark\.svg, brand\/wordmark\.svg\); starter mark description \(mark, wordmark\); starter tagline, personality, and voice\)\. Fix:/
    );

    // Baseline ignores starter placeholders; strict and readiness block on them.
    assert.equal(validateProject(starter).errors.some(e => e.includes('starter placeholder')), false);
    const strict = validateProject(starter, { mode: 'strict' });
    assert.ok(strict.diagnostics.some(d => d.ruleId === 'brand-starter-placeholder'));
    const readiness = createReadinessReport(starter);
    assert.equal(readiness.tier, 'blocked');
    assert.ok(readiness.blockers.some(b => b.path === 'brand.starterPlaceholder'));

    // Missing brand.json emits no starter-placeholder issue.
    const noBrand = await loadProjectFromFs(STARTER);
    delete noBrand.brand;
    assert.deepEqual(starterBrandPlaceholderIssues(noBrand), []);

    // Custom brand keeping only starter brand.usage stays clean.
    const customClean = await customizedStarterBrand();
    assert.deepEqual(starterBrandPlaceholderIssues(customClean), []);

    // Keeping only starter personality + voice (with custom tagline and marks) does not trigger.
    const partialCopyOnly = await customizedStarterBrand();
    partialCopyOnly.brand!.personality = structuredClone(starter.brand!.personality);
    partialCopyOnly.brand!.voice = structuredClone(starter.brand!.voice);
    assert.deepEqual(starterBrandPlaceholderIssues(partialCopyOnly), []);

    // Re-introducing starter tagline alone (or with personality mismatch / voice mismatch) emits 'starter tagline' only.
    const taglineOnly = await customizedStarterBrand();
    taglineOnly.brand!.tagline = ` ${starter.brand!.tagline} `;
    const taglineIssues = starterBrandPlaceholderIssues(taglineOnly);
    assert.match(taglineIssues[0]!.message, /\(starter tagline\)\. Fix:/);

    const taglineAndDiffVoice = await customizedStarterBrand();
    taglineAndDiffVoice.brand!.tagline = starter.brand!.tagline;
    taglineAndDiffVoice.brand!.personality = structuredClone(starter.brand!.personality);
    taglineAndDiffVoice.brand!.voice = { ...structuredClone(starter.brand!.voice!), summary: 'Different summary.' };
    assert.match(starterBrandPlaceholderIssues(taglineAndDiffVoice)[0]!.message, /\(starter tagline\)\. Fix:/);

    const taglineAndDiffVoiceDo = await customizedStarterBrand();
    taglineAndDiffVoiceDo.brand!.tagline = starter.brand!.tagline;
    taglineAndDiffVoiceDo.brand!.personality = structuredClone(starter.brand!.personality);
    const diffDo = [...starter.brand!.voice!.do];
    diffDo[diffDo.length - 1] = 'Other';
    taglineAndDiffVoiceDo.brand!.voice = { ...structuredClone(starter.brand!.voice!), do: diffDo };
    assert.match(starterBrandPlaceholderIssues(taglineAndDiffVoiceDo)[0]!.message, /\(starter tagline\)\. Fix:/);

    const taglineAndLongerVoiceDo = await customizedStarterBrand();
    taglineAndLongerVoiceDo.brand!.tagline = starter.brand!.tagline;
    taglineAndLongerVoiceDo.brand!.personality = structuredClone(starter.brand!.personality);
    taglineAndLongerVoiceDo.brand!.voice = { ...structuredClone(starter.brand!.voice!), do: [...starter.brand!.voice!.do, 'Extra'] };
    assert.match(starterBrandPlaceholderIssues(taglineAndLongerVoiceDo)[0]!.message, /\(starter tagline\)\. Fix:/);

    const taglineAndDiffVoiceDont = await customizedStarterBrand();
    taglineAndDiffVoiceDont.brand!.tagline = starter.brand!.tagline;
    taglineAndDiffVoiceDont.brand!.personality = structuredClone(starter.brand!.personality);
    const diffDont = [...starter.brand!.voice!.dont];
    diffDont[diffDont.length - 1] = 'Other';
    taglineAndDiffVoiceDont.brand!.voice = { ...structuredClone(starter.brand!.voice!), dont: diffDont };
    assert.match(starterBrandPlaceholderIssues(taglineAndDiffVoiceDont)[0]!.message, /\(starter tagline\)\. Fix:/);

    const taglineAndDiffPersonalityDesc = await customizedStarterBrand();
    taglineAndDiffPersonalityDesc.brand!.tagline = starter.brand!.tagline;
    taglineAndDiffPersonalityDesc.brand!.voice = structuredClone(starter.brand!.voice);
    taglineAndDiffPersonalityDesc.brand!.personality = structuredClone(starter.brand!.personality);
    taglineAndDiffPersonalityDesc.brand!.personality![0]!.description = 'Different trait description.';
    assert.match(starterBrandPlaceholderIssues(taglineAndDiffPersonalityDesc)[0]!.message, /\(starter tagline\)\. Fix:/);

    const taglineAndDiffPersonalityName = await customizedStarterBrand();
    taglineAndDiffPersonalityName.brand!.tagline = starter.brand!.tagline;
    taglineAndDiffPersonalityName.brand!.voice = structuredClone(starter.brand!.voice);
    taglineAndDiffPersonalityName.brand!.personality = structuredClone(starter.brand!.personality);
    taglineAndDiffPersonalityName.brand!.personality![0]!.name = 'Bold';
    assert.match(starterBrandPlaceholderIssues(taglineAndDiffPersonalityName)[0]!.message, /\(starter tagline\)\. Fix:/);

    // Re-introducing starter mark description alone triggers (even with surrounding spaces).
    const descOnly = await customizedStarterBrand();
    descOnly.brand!.marks[0]!.description = ` ${starter.brand!.marks[0]!.description} `;
    assert.match(starterBrandPlaceholderIssues(descOnly)[0]!.message, /\(starter mark description \(acme-mark\)\)/);

    // Missing mark source, missing tagline/personality/voice, extra personality trait, and whitespace-padded starter copy:
    const missingMarkSvg = await customizedStarterBrand();
    delete missingMarkSvg.prototypeSourceContents['brand/acme-mark.svg'];
    assert.deepEqual(starterBrandPlaceholderIssues(missingMarkSvg), []);

    const noTagline = await customizedStarterBrand();
    delete noTagline.brand!.tagline;
    noTagline.brand!.personality = structuredClone(starter.brand!.personality);
    noTagline.brand!.voice = structuredClone(starter.brand!.voice);
    assert.deepEqual(starterBrandPlaceholderIssues(noTagline), []);

    const missingPersonalityOrVoice = await customizedStarterBrand();
    missingPersonalityOrVoice.brand!.tagline = starter.brand!.tagline;
    delete missingPersonalityOrVoice.brand!.personality;
    missingPersonalityOrVoice.brand!.voice = structuredClone(starter.brand!.voice);
    assert.match(starterBrandPlaceholderIssues(missingPersonalityOrVoice)[0]!.message, /\(starter tagline\)\. Fix:/);
    missingPersonalityOrVoice.brand!.personality = structuredClone(starter.brand!.personality);
    delete missingPersonalityOrVoice.brand!.voice;
    assert.match(starterBrandPlaceholderIssues(missingPersonalityOrVoice)[0]!.message, /\(starter tagline\)\. Fix:/);

    const extraPersonalityTrait = await customizedStarterBrand();
    extraPersonalityTrait.brand!.tagline = starter.brand!.tagline;
    extraPersonalityTrait.brand!.voice = structuredClone(starter.brand!.voice);
    extraPersonalityTrait.brand!.personality = [...structuredClone(starter.brand!.personality!), { name: 'Extra', description: 'Extra' }];
    assert.match(starterBrandPlaceholderIssues(extraPersonalityTrait)[0]!.message, /\(starter tagline\)\. Fix:/);

    const paddedFullCopy = await customizedStarterBrand();
    paddedFullCopy.brand!.tagline = starter.brand!.tagline;
    paddedFullCopy.brand!.personality = starter.brand!.personality!.map(trait => ({ name: ` ${trait.name} `, description: ` ${trait.description} ` }));
    paddedFullCopy.brand!.voice = {
      summary: ` ${starter.brand!.voice!.summary} `,
      do: starter.brand!.voice!.do.map(item => ` ${item} `),
      dont: starter.brand!.voice!.dont.map(item => ` ${item} `)
    };
    assert.match(starterBrandPlaceholderIssues(paddedFullCopy)[0]!.message, /\(starter tagline, personality, and voice\)\. Fix:/);

    // Re-introducing starter mark.svg (reformatted with spaces & CRLF) or wordmark.svg triggers.
    const markSvgOnly = await customizedStarterBrand();
    markSvgOnly.prototypeSourceContents['brand/acme-mark.svg'] = `${starter.prototypeSourceContents['brand/mark.svg']!
      .replace('viewBox=', '\r\n  viewBox=')
      .replace('><', '>\r\n  <')}\n`;
    assert.match(starterBrandPlaceholderIssues(markSvgOnly)[0]!.message, /\(starter mark SVG \(brand\/acme-mark\.svg\)\)/);

    const wordmarkSvgOnly = await customizedStarterBrand();
    wordmarkSvgOnly.prototypeSourceContents['brand/acme-mark.svg'] = starter.prototypeSourceContents['brand/wordmark.svg']!;
    assert.equal(starterBrandPlaceholderIssues(wordmarkSvgOnly).length, 1);
  });

  it('flags neutral starter tokens only when >= 12 of 14 core colors AND all 3 starter font stacks remain defaults', async () => {
    const starter = await loadProjectFromFs(STARTER);
    const issues = starterNeutralTokenIssues(starter);
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.ruleId, 'tokens-starter-defaults');
    assert.equal(issues[0]?.boundary, 'token-group.color');
    assert.equal(issues[0]?.location, 'tokens.json');
    assert.match(issues[0]!.message, /14 of 14 core color tokens.*Fix:/);

    // Never fires in baseline; fires in strict & readiness.
    assert.equal(validateProject(starter).errors.some(e => e.includes('neutral starter palette')), false);
    assert.ok(validateProject(starter, { mode: 'strict' }).diagnostics.some(d => d.ruleId === 'tokens-starter-defaults'));
    assert.ok(createReadinessReport(starter).blockers.some(b => b.path === 'tokens.starterDefaults'));

    // Tightened muted token (#63636b) and var()-referenced starter token (at exact 12/14 threshold) still count.
    const tightenedMuted = await loadProjectFromFs(STARTER);
    const mutedTokens = tightenedMuted.tokens.tokenGroups.find(g => g.id === 'color')!.tokens;
    mutedTokens.find(t => t.id === 'muted')!.value = '#63636b';
    mutedTokens.find(t => t.id === 'surface')!.value = '#123456';
    mutedTokens.find(t => t.id === 'border')!.value = '#654321';
    mutedTokens.push({ id: 'alias-bg', name: 'Alias Bg', type: 'color', description: 'Alias background', value: '#fafafa', styleRef: '--app-color-alias-bg' });
    mutedTokens.find(t => t.id === 'background')!.value = 'var(--app-color-alias-bg)';
    assert.equal(starterNeutralTokenIssues(tightenedMuted).length, 1);

    const legacyMuted = await loadProjectFromFs(STARTER);
    const legacyTokens = legacyMuted.tokens.tokenGroups.find(g => g.id === 'color')!.tokens;
    legacyTokens.find(t => t.id === 'muted')!.value = '#71717a';
    legacyTokens.find(t => t.id === 'surface')!.value = '#123456';
    legacyTokens.find(t => t.id === 'border')!.value = '#654321';
    assert.equal(starterNeutralTokenIssues(legacyMuted).length, 1);

    // Changing 2 core colors via single-channel R/G shifts (12/14 remaining) still triggers; changing 3rd via B shift clears it.
    const channelShifts = await loadProjectFromFs(STARTER);
    const colorTokens = channelShifts.tokens.tokenGroups.find(g => g.id === 'color')!.tokens;
    colorTokens.find(t => t.id === 'background')!.value = '#fbfafa'; // R channel only
    colorTokens.find(t => t.id === 'surface')!.value = '#feffff'; // R channel only
    assert.equal(starterNeutralTokenIssues(channelShifts).length, 1);
    colorTokens.find(t => t.id === 'foreground')!.value = '#18191b'; // G channel only -> 11/14
    assert.deepEqual(starterNeutralTokenIssues(channelShifts), []);

    const blueShift = await loadProjectFromFs(STARTER);
    const blueTokens = blueShift.tokens.tokenGroups.find(g => g.id === 'color')!.tokens;
    blueTokens.find(t => t.id === 'background')!.value = '#fafafb'; // B channel only
    blueTokens.find(t => t.id === 'surface')!.value = '#fffffe'; // B channel only
    blueTokens.find(t => t.id === 'accent')!.value = '#2563ec'; // B channel only -> 11/14
    assert.deepEqual(starterNeutralTokenIssues(blueShift), []);

    // Missing core color token also reduces count.
    const missingColor = await loadProjectFromFs(STARTER);
    const mcTokens = missingColor.tokens.tokenGroups.find(g => g.id === 'color')!.tokens;
    missingColor.tokens.tokenGroups.find(g => g.id === 'color')!.tokens = mcTokens.filter(t => !['background', 'surface', 'accent'].includes(t.id));
    assert.deepEqual(starterNeutralTokenIssues(missingColor), []);

    // Changing or removing any of font-display, font-body, or font-mono clears it.
    for (const fontId of ['font-display', 'font-body', 'font-mono'] as const) {
      const fontChanged = await loadProjectFromFs(STARTER);
      const typeGroup = fontChanged.tokens.tokenGroups.find(g => g.id === 'typography')!;
      typeGroup.tokens.find(t => t.id === fontId)!.value = fontId === 'font-mono' ? '"JetBrains Mono", monospace' : '"Inter", sans-serif';
      assert.deepEqual(starterNeutralTokenIssues(fontChanged), [], fontId);

      const fontRemoved = await loadProjectFromFs(STARTER);
      const rg = fontRemoved.tokens.tokenGroups.find(g => g.id === 'typography')!;
      rg.tokens = rg.tokens.filter(t => t.id !== fontId);
      assert.deepEqual(starterNeutralTokenIssues(fontRemoved), [], `removed:${fontId}`);
    }

    // Meridian passes cleanly.
    const meridian = await loadProjectFromFs(MERIDIAN);
    assert.deepEqual(starterBrandPlaceholderIssues(meridian), []);
    assert.deepEqual(starterNeutralTokenIssues(meridian), []);
  });
});
