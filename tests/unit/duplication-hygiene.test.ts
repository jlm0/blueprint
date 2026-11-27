import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collectDuplicationHygiene, type DuplicationHygieneBundle } from '../../src/core/duplication-hygiene';
import { loadProjectFromFs } from '../../src/core/load';

const REPEATED_SECTION = `
<section class="hero-card">
  <header class="hero-card__head">
    <h2>Title</h2>
    <span>Subtitle</span>
  </header>
  <div class="hero-card__body">
    <p>Copy</p>
    <div class="hero-card__meta"><span>Left</span><b>Right</b></div>
  </div>
</section>`;

const NESTED_REPEATED_OUTER = `
<section class="outer">
  <header class="outer__head"><h2>Heading</h2><span>Tag</span></header>
  <div class="inner">
    <div class="inner__top"><h3>Sub</h3><p>Desc</p></div>
    <div class="inner__bottom"><span>A</span><b>B</b></div>
  </div>
</section>`;

function makeBundle(
  screens: Array<{ id: string; name: string; page?: string; framePresetId: string; html?: string; source?: string }>
): DuplicationHygieneBundle {
  const contents: Record<string, string> = {};
  for (const screen of screens) {
    const ref = screen.source ?? `prototype/screens/${screen.id}.html`;
    if (screen.html !== undefined) contents[ref] = screen.html;
  }
  return {
    manifest: { project: { id: 'demo-app' } },
    screens: {
      screens: screens.map(screen => ({
        id: screen.id,
        name: screen.name,
        ...(screen.page !== undefined ? { page: screen.page } : {}),
        framePresetId: screen.framePresetId,
        prototype: { source: screen.source ?? `prototype/screens/${screen.id}.html` }
      }))
    },
    prototypeSourceContents: contents
  };
}

describe('duplication hygiene checks', () => {
  it('produces zero false positives across starter and all valid reference fixtures', async () => {
    for (const root of [
      'starter/design/blueprint',
      'fixtures/valid/mira-ai/design/blueprint',
      'fixtures/valid/umbra-gaming/design/blueprint',
      'fixtures/valid/meridian-finance/design/blueprint'
    ]) {
      const bundle = await loadProjectFromFs(root);
      assert.deepEqual(collectDuplicationHygiene(bundle), [], root);
    }
  });

  it('flags raw-HTML subtrees repeated across 3+ distinct screen families and checks exact thresholds', () => {
    assert.deepEqual(collectDuplicationHygiene(makeBundle([])), []);
    assert.deepEqual(
      collectDuplicationHygiene(
        makeBundle([
          { id: 'one', name: 'One', page: 'p1', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
          { id: 'two', name: 'Two', page: 'p2', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` }
        ])
      ),
      []
    );

    const bundle = makeBundle([
      { id: 'one', name: 'One', page: 'p1', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'two', name: 'Two', page: 'p2', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'three', name: 'Three', page: 'p3', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` }
    ]);

    const advisories = collectDuplicationHygiene(bundle);
    assert.equal(advisories.length, 1);
    assert.deepEqual(advisories[0], {
      boundaryId: 'demo-app/screen/one',
      kind: 'screen',
      localId: 'one',
      rule: 'repeated-screen-markup',
      location: 'prototype/screens/one.html',
      subject: '<section> (9 nodes)',
      count: 3,
      total: 9,
      message:
        'Markup block <section> (9 nodes) repeats across 3 screen families (one, two, three). ' +
        'Extract the repeated structure into a reusable component in components.json and place it with <blueprint-use>.'
    });

    // Exact lower boundaries:
    // 6 nodes, depth 3, 4 rawHtmlNodes with 3 non-homogeneous children -> PASSES (triggers advisory)
    const minPass = '<section><div><span>a</span><svg/></div><blueprint-use kind="primitive" ref="badge"></blueprint-use><p>x</p></section>';
    // 5 nodes, depth 3, 5 rawHtmlNodes -> IGNORED (< 6 totalNodes)
    const fiveNodes = '<section><header><b>1</b><i>2</i></header><p>x</p></section>';
    // 6 nodes, depth 2, 6 rawHtmlNodes -> IGNORED (< 3 depth)
    const shallowSix = '<section><b>1</b><i>2</i><p>3</p><span>4</span><em>5</em></section>';
    // 6 nodes, depth 3, 3 rawHtmlNodes (with 3 opaque leaves) -> IGNORED (< 4 rawHtmlNodes)
    const threeRaw = '<section><div><svg><path/></svg><blueprint-use kind="primitive" ref="badge"></blueprint-use></div><blueprint-use kind="primitive" ref="button"></blueprint-use><p>x</p></section>';

    assert.equal(
      collectDuplicationHygiene(makeBundle([
        { id: 'a', name: 'A', page: 'p1', framePresetId: 'd', html: `<main>${minPass}</main>` },
        { id: 'b', name: 'B', page: 'p2', framePresetId: 'd', html: `<main>${minPass}</main>` },
        { id: 'c', name: 'C', page: 'p3', framePresetId: 'd', html: `<main>${minPass}</main>` }
      ])).length,
      1
    );
    for (const belowFloor of [fiveNodes, shallowSix, threeRaw]) {
      assert.deepEqual(
        collectDuplicationHygiene(makeBundle([
          { id: 'a', name: 'A', page: 'p1', framePresetId: 'd', html: `<main>${belowFloor}</main>` },
          { id: 'b', name: 'B', page: 'p2', framePresetId: 'd', html: `<main>${belowFloor}</main>` },
          { id: 'c', name: 'C', page: 'p3', framePresetId: 'd', html: `<main>${belowFloor}</main>` }
        ])),
        [],
        belowFloor
      );
    }

    // Screen root itself meeting >=6, >=3, >=4 is ignored, and an <svg> block is collapsed to an opaque leaf.
    assert.deepEqual(
      collectDuplicationHygiene(makeBundle([
        { id: 'r1', name: 'R1', page: 'p1', framePresetId: 'd', html: '<section><header><b>1</b><i>2</i></header><p>x</p></section>' },
        { id: 'r2', name: 'R2', page: 'p2', framePresetId: 'd', html: '<section><header><b>1</b><i>2</i></header><p>x</p></section>' },
        { id: 'r3', name: 'R3', page: 'p3', framePresetId: 'd', html: '<section><header><b>1</b><i>2</i></header><p>x</p></section>' }
      ])),
      []
    );
  });

  it('deduplicates screen families across version siblings and same-page responsive pairs with case/whitespace normalization', () => {
    // Version siblings sharing page + normalized name (trimmed), plus responsive pair on same page.
    const deduped = makeBundle([
      { id: 'a-v1', name: ' Home ', page: 'page-a', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'a-v2', name: 'home', page: 'page-a', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'a-mob', name: 'Home mobile', page: 'page-a', framePresetId: 'phone', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'b', name: 'Billing', page: 'page-b', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` }
    ]);
    assert.deepEqual(collectDuplicationHygiene(deduped), []);

    // Different pages with same name or different framePresetId stay separate families; trimmed framePresetId matches.
    const acrossPages = makeBundle([
      { id: 'p1', name: 'Home', page: 'p1', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'p2', name: 'Home', page: 'p2', framePresetId: 'phone', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'p3', name: 'Home', page: 'p3', framePresetId: 'tablet', html: `<main>${REPEATED_SECTION}</main>` }
    ]);
    assert.equal(collectDuplicationHygiene(acrossPages).length, 1);

    // Same page with trimmed identical framePresetId and distinct names stays separate families.
    const samePreset = makeBundle([
      { id: 's1', name: 'Feed', page: 'mobile', framePresetId: ' phone ', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 's2', name: 'Alerts', page: 'mobile', framePresetId: 'phone', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 's3', name: 'Profile', page: 'mobile', framePresetId: 'phone', html: `<main>${REPEATED_SECTION}</main>` }
    ]);
    assert.equal(collectDuplicationHygiene(samePreset).length, 1);

    // Page, name, and framePresetId trimming + undefined/empty page normalization:
    assert.deepEqual(collectDuplicationHygiene(makeBundle([
      { id: 'nt1', name: ' Home ', page: 'page-a', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'nt2', name: 'home', page: 'page-a', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'nt3', name: 'Settings', page: 'page-a', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` }
    ])), []);
    assert.deepEqual(collectDuplicationHygiene(makeBundle([
      { id: 'pt1', name: 'Home', page: ' Page-A ', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'pt2', name: 'Home', page: 'page-a', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'pt3', name: 'Home', page: 'page-b', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` }
    ])), []);
    assert.deepEqual(collectDuplicationHygiene(makeBundle([
      { id: 'pu1', name: 'Home', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'pu2', name: 'Home', page: '', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'pu3', name: 'Home', page: 'other', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` }
    ])), []);

    // Case-folding uses .toLowerCase() rather than .toUpperCase() ('ß' stays distinct vs 'ss' across page, name, and framePresetId).
    assert.equal(collectDuplicationHygiene(makeBundle([
      { id: 'es1', name: 'A', page: 'ß', framePresetId: 'd', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'es2', name: 'A', page: 'ss', framePresetId: 'd', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'es3', name: 'A', page: 'x', framePresetId: 'd', html: `<main>${REPEATED_SECTION}</main>` }
    ])).length, 1);
    assert.equal(collectDuplicationHygiene(makeBundle([
      { id: 'en1', name: 'ß', page: 'p1', framePresetId: 'd', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'en2', name: 'ss', page: 'p1', framePresetId: 'd', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'en3', name: 'x', page: 'p1', framePresetId: 'd', html: `<main>${REPEATED_SECTION}</main>` }
    ])).length, 1);
    assert.deepEqual(collectDuplicationHygiene(makeBundle([
      { id: 'ef1', name: 'A', page: 'p1', framePresetId: 'ß', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'ef2', name: 'B', page: 'p1', framePresetId: 'ss', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'ef3', name: 'C', page: 'p2', framePresetId: 'd', html: `<main>${REPEATED_SECTION}</main>` }
    ])), []);

    // Empty page deduplicates only identical names, not different names across framePresetIds.
    const emptyPageDistinctNames = makeBundle([
      { id: 'e1', name: 'Alpha', framePresetId: 'phone', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'e2', name: 'Beta', page: '', framePresetId: 'desktop', html: `<main>${REPEATED_SECTION}</main>` },
      { id: 'e3', name: 'Gamma', framePresetId: 'tablet', html: `<main>${REPEATED_SECTION}</main>` }
    ]);
    assert.equal(collectDuplicationHygiene(emptyPageDistinctNames).length, 1);
  });

  it('collapses <blueprint-use> and <svg> leaves, ignores lists/wrappers, sorts larger first, and suppresses nested duplicates', () => {
    // Homogeneous 2-item list ignored; single-child wrapper ignored.
    const twoItemList = '<div class="wrap"><ul><li><span>A</span><b>1</b></li><li><span>B</span><b>2</b></li></ul></div>';
    assert.deepEqual(
      collectDuplicationHygiene(makeBundle([
        { id: 'l1', name: 'L1', page: 'p1', framePresetId: 'd', html: `<main>${twoItemList}</main>` },
        { id: 'l2', name: 'L2', page: 'p2', framePresetId: 'd', html: `<main>${twoItemList}</main>` },
        { id: 'l3', name: 'L3', page: 'p3', framePresetId: 'd', html: `<main>${twoItemList}</main>` }
      ])),
      []
    );

    // <blueprint-use> ignores slot children (even large blocks) and keys by kind:ref (quoted, unquoted, or absent); <svg> collapses whether paired or self-closing.
    const withUseAndSvg = (label: string, selfClosingSvg: boolean): string => `
      <section class="panel">
        <header><h2>${label}</h2><blueprint-use kind=primitive ref=badge><div class="slot-only"><header><b>1</b><i>2</i></header><p>x</p></div></blueprint-use></header>
        <div>${selfClosingSvg ? '<svg/>' : '<svg><g><rect/></g></svg>'}<p>Body</p><span>Meta</span></div>
      </section>`;
    const diffUseRef = withUseAndSvg('X', false).replace('ref=badge', 'ref="pill"');
    const bareUse = withUseAndSvg('Y', false).replace(' kind=primitive ref=badge', '');

    const useMatched = collectDuplicationHygiene(makeBundle([
      { id: 'u1', name: 'U1', page: 'p1', framePresetId: 'd', html: `<main>${withUseAndSvg('One', false)}</main>` },
      { id: 'u2', name: 'U2', page: 'p2', framePresetId: 'd', html: `<main>${withUseAndSvg('Two', true)}</main>` },
      { id: 'u3', name: 'U3', page: 'p3', framePresetId: 'd', html: `<main>${withUseAndSvg('Three', false)}</main>` },
      { id: 'u4', name: 'U4', page: 'p4', framePresetId: 'd', html: `<main>${diffUseRef}</main>` },
      { id: 'u5', name: 'U5', page: 'p5', framePresetId: 'd', html: `<main>${bareUse}</main>` }
    ]));
    assert.equal(useMatched.length, 1);
    assert.equal(useMatched[0]!.count, 3);

    // Missing vs empty kind/ref on <blueprint-use>, kind mismatch, and ignoring >=6-node slot bodies:
    const makeUsePair = (attr: string): string =>
      `<section><header><blueprint-use ${attr}><div class="slot-only"><header><b>1</b><i>2</i></header><p>x</p><span>y</span></div></blueprint-use><b>1</b></header><p>x</p><span>y</span></section>`;
    assert.equal(
      collectDuplicationHygiene(makeBundle([
        { id: 'uk1', name: 'UK1', framePresetId: 'd', html: `<main>${makeUsePair('kind="primitive"')}</main>` },
        { id: 'uk2', name: 'UK2', framePresetId: 'd', html: `<main>${makeUsePair('kind="primitive"')}</main>` },
        { id: 'uk3', name: 'UK3', framePresetId: 'd', html: `<main>${makeUsePair('kind="primitive" ref=""')}</main>` }
      ])).length,
      1
    );
    assert.equal(
      collectDuplicationHygiene(makeBundle([
        { id: 'ur1', name: 'UR1', framePresetId: 'd', html: `<main>${makeUsePair('ref="badge"')}</main>` },
        { id: 'ur2', name: 'UR2', framePresetId: 'd', html: `<main>${makeUsePair('ref="badge"')}</main>` },
        { id: 'ur3', name: 'UR3', framePresetId: 'd', html: `<main>${makeUsePair('kind="" ref="badge"')}</main>` }
      ])).length,
      1
    );
    assert.equal(
      collectDuplicationHygiene(makeBundle([
        { id: 'um1', name: 'UM1', framePresetId: 'd', html: `<main>${makeUsePair('kind="primitive"')}</main>` },
        { id: 'um2', name: 'UM2', framePresetId: 'd', html: `<main>${makeUsePair('kind="primitive"')}</main>` },
        { id: 'um3', name: 'UM3', framePresetId: 'd', html: `<main>${makeUsePair('kind="component"')}</main>` },
        { id: 'us1', name: 'US1', framePresetId: 'd', html: `<main>${makeUsePair('kind="primitive" ref="r1"')}</main>` },
        { id: 'us2', name: 'US2', framePresetId: 'd', html: `<main>${makeUsePair('kind="primitive" ref="r2"')}</main>` },
        { id: 'us3', name: 'US3', framePresetId: 'd', html: `<main>${makeUsePair('kind="primitive" ref="r3"')}</main>` }
      ])).length,
      0
    );

    // Comma separator vs concatenation in signature + empty container <div></div> vs <div/> + <svg> signature sort tie-breaker:
    const emptyDiv = '<section><header><b>1</b><div></div></header><p>x</p><span>y</span></section>';
    const selfDiv = '<section><header><b>1</b><div/></header><p>x</p><span>y</span></section>';
    assert.equal(
      collectDuplicationHygiene(makeBundle([
        { id: 'ed1', name: 'ED1', framePresetId: 'd', html: `<main>${emptyDiv}</main>` },
        { id: 'ed2', name: 'ED2', framePresetId: 'd', html: `<main>${emptyDiv}</main>` },
        { id: 'ed3', name: 'ED3', framePresetId: 'd', html: `<main>${selfDiv}</main>` }
      ])).length,
      1
    );
    const commaA = '<section><header><a></a><bc></bc></header><p>x</p><span>y</span></section>';
    const commaB = '<section><header><ab></ab><c></c></header><p>x</p><span>y</span></section>';
    assert.equal(
      collectDuplicationHygiene(makeBundle([
        { id: 'c1', name: 'C1', page: 'p1', framePresetId: 'd', html: `<main>${commaA}</main>` },
        { id: 'c2', name: 'C2', page: 'p2', framePresetId: 'd', html: `<main>${commaA}</main>` },
        { id: 'c3', name: 'C3', page: 'p3', framePresetId: 'd', html: `<main>${commaB}</main>` }
      ])).length,
      0
    );
    const svgTie = '<section><header><h2>T</h2><svg/></header><p>1</p><span>2</span><b>3</b><i>4</i><u>5</u></section>';
    const aTie = '<section><header><h2>T</h2><a></a></header><p>1</p><span>2</span><b>3</b><i>4</i><u>5</u></section>';
    assert.deepEqual(
      collectDuplicationHygiene(makeBundle([
        { id: 'svg1', name: 'S1', framePresetId: 'd', html: `<main>${svgTie}</main>` },
        { id: 'svg2', name: 'S2', framePresetId: 'd', html: `<main>${svgTie}</main>` },
        { id: 'svg3', name: 'S3', framePresetId: 'd', html: `<main>${svgTie}</main>` },
        { id: 'a1', name: 'A1', framePresetId: 'd', html: `<main>${aTie}</main>` },
        { id: 'a2', name: 'A2', framePresetId: 'd', html: `<main>${aTie}</main>` },
        { id: 'a3', name: 'A3', framePresetId: 'd', html: `<main>${aTie}</main>` }
      ])).map(advisory => advisory.localId),
      ['a1', 'svg1']
    );

    // Maximal-subtree suppression: inner repeats 2x inside outer + 1x outside (< 3 uncovered) -> suppressed;
    // independent inner across 3 other families still emits; larger subtree sorts first.
    const innerRepeated = '<div class="inner"><div class="inner__top"><h3>Sub</h3><p>Desc</p></div><div class="inner__bottom"><span>A</span><b>B</b></div></div>';
    const nestedBundle = makeBundle([
      { id: 'n1', name: 'N1', page: 'p1', framePresetId: 'd', html: `<main>${NESTED_REPEATED_OUTER}${REPEATED_SECTION}</main>` },
      { id: 'n2', name: 'N2', page: 'p2', framePresetId: 'd', html: `<main>${NESTED_REPEATED_OUTER}${REPEATED_SECTION}</main>` },
      { id: 'n3', name: 'N3', page: 'p3', framePresetId: 'd', html: `<main>${NESTED_REPEATED_OUTER}${REPEATED_SECTION}</main>` },
      { id: 'n4', name: 'N4', page: 'p4', framePresetId: 'd', html: `<main>${innerRepeated}</main>` },
      { id: 'n5', name: 'N5', page: 'p5', framePresetId: 'd', html: `<main>${innerRepeated}</main>` },
      { id: 'n6', name: 'N6', page: 'p6', framePresetId: 'd', html: `<main>${innerRepeated}</main>` }
    ]);
    const nestedAdvisories = collectDuplicationHygiene(nestedBundle);
    assert.deepEqual(
      nestedAdvisories.map(a => [a.subject, a.count]),
      [
        ['<section> (11 nodes)', 3],
        ['<section> (9 nodes)', 3],
        ['<div> (7 nodes)', 3]
      ]
    );

    const partiallyCoveredBundle = makeBundle([
      { id: 'o1', name: 'O1', page: 'p1', framePresetId: 'd', html: `<main>${NESTED_REPEATED_OUTER}</main>` },
      { id: 'o2', name: 'O2', page: 'p2', framePresetId: 'd', html: `<main>${NESTED_REPEATED_OUTER}</main>` },
      { id: 'o3', name: 'O3', page: 'p3', framePresetId: 'd', html: `<main>${NESTED_REPEATED_OUTER}</main>` },
      { id: 'o4', name: 'O4', page: 'p4', framePresetId: 'd', html: `<main>${innerRepeated}</main>` }
    ]);
    assert.equal(collectDuplicationHygiene(partiallyCoveredBundle).length, 1);
  });

  it('handles missing sources, void tags, self-closing tags, stray close tags, and unclosed tags safely', () => {
    const voidBlock = '<section><img src="a.png"><br/><div class="x"><span>1</span><em>2</em></div><p>3</p></section>';
    const voidBlockSelfClosing = '<section><img src="a.png"/><br/><div class="x"><span>1</span><em>2</em></div><p>3</p></section>';
    const tricky = makeBundle([
      { id: 'm1', name: 'M1', framePresetId: 'desktop', html: `<section class="top">${voidBlock}</section></div><blueprint-use kind="primitive">` },
      { id: 'm2', name: 'M2', framePresetId: 'desktop', html: `<section class="top">${voidBlock}</section>` },
      { id: 'm3', name: 'M3', framePresetId: 'desktop', html: `<main>${voidBlockSelfClosing}</main>` },
      { id: 'm4', name: 'M4', framePresetId: 'desktop' }
    ]);
    const advisories = collectDuplicationHygiene(tricky);
    assert.equal(advisories.length, 1);
    assert.equal(advisories[0]!.count, 3);

    // Closing tag matching stack[0] ends the root cleanly so subsequent siblings stay root-level; unclosed tags still flush at EOF.
    const rootClose = '<section><div>1</div></section><main><div><a>1</a><b>2</b></div><p>3</p><span>4</span></main>';
    assert.deepEqual(collectDuplicationHygiene(makeBundle([
      { id: 'rc1', name: 'RC1', framePresetId: 'd', html: rootClose },
      { id: 'rc2', name: 'RC2', framePresetId: 'd', html: rootClose },
      { id: 'rc3', name: 'RC3', framePresetId: 'd', html: rootClose }
    ])), []);

    const unclosedBlock = '<main><section><div><b>1</b><i>2</i></div><p>3</p><span>4</span>';
    assert.equal(collectDuplicationHygiene(makeBundle([
      { id: 'uc1', name: 'UC1', framePresetId: 'd', html: unclosedBlock },
      { id: 'uc2', name: 'UC2', framePresetId: 'd', html: unclosedBlock },
      { id: 'uc3', name: 'UC3', framePresetId: 'd', html: unclosedBlock }
    ])).length, 1);

    // Stray close tags and unmatched close tags are ignored without corrupting valid blocks.
    const mismatched = makeBundle([
      { id: 'x1', name: 'X1', framePresetId: 'd', html: '<main></div><section><div><b>1</b><i>2</i></span></div><p>3</p><span>4</span></section></main>' },
      { id: 'x2', name: 'X2', framePresetId: 'd', html: '<main><section><div><b>1</b><i>2</i></div><p>3</p><span>4</span></section></main>' },
      { id: 'x3', name: 'X3', framePresetId: 'd', html: '<main><section><div><b>1</b><i>2</i></div><p>3</p><span>4</span></section></main>' }
    ]);
    assert.equal(collectDuplicationHygiene(mismatched).length, 1);
  });
});
