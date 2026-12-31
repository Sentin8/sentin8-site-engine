// SPDX-FileCopyrightText: Copyright Logically Magic Inc. <hello@logicallymagic.com>
// SPDX-FileCopyrightText: Copyright Hamid Jahanzad <Hamid@Jahanzad.com>
// SPDX-License-Identifier: Apache-2.0

// product-landing.test.mjs - the PRODUCT.md landing contract.
//
// A unit's product page used to be hand-written in the site repo, so it could
// drift from the service it described: change a scope, add a capability, and
// the prose stayed as it was. PRODUCT.md moves that narrative into the unit's
// own repository, where harvest picks it up like DESIGN.md or BUSINESS.md.
//
// These tests pin the contract that makes that safe:
//   * PRODUCT.md is optional - a unit without one still harvests, and no
//     warning is emitted for its absence;
//   * when present it becomes the product tree's `index.md`, so the
//     hand-written page is replaced rather than duplicated;
//   * it sorts first in the product tree;
//   * it is NOT listed in the reference tree's index, because that index is a
//     link list and a landing page linking to itself is noise.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const harvestPath = path.join(here, '..', 'scripts', 'harvest.mjs');
const source = readFileSync(harvestPath, 'utf8');

test('PRODUCT.md is declared as a source with the landing flag', () => {
  // The array entry is the whole contract: outName `index`, embed true
  // (product tree), landing true (becomes index.md).
  assert.match(
    source,
    /\['PRODUCT\.md',\s*'index',\s*'Product guide',\s*true,\s*true\]/,
    'PRODUCT.md must be declared as [file, "index", label, embed=true, landing=true]',
  );
});

test('the landing source writes the product tree index, not a separate page', () => {
  // A landing source that also wrote a page of its own would leave two
  // competing overviews in the product tree.
  assert.match(
    source,
    /if \(landing\)\s*\{[\s\S]*?writeFileWithFrontmatter\(unitDir, file, 'index'/,
    'a landing source must write unitDir/index.md',
  );
});

test('a landing source is excluded from the reference link list', () => {
  // The reference index lists harvested pages; including the landing page
  // would link the section to itself.
  assert.match(
    source,
    /resolved\.filter\(\(r\) => !r\.landing\)/,
    'the reference index must filter out landing sources',
  );
});

test('a landing page is positioned first in its tree', () => {
  // Without an explicit position Docusaurus sorts alphabetically and the
  // landing page would land between `design` and `security`.
  assert.match(
    source,
    /landing \? \['sidebar_position: 1'\]/,
    'the landing page must carry sidebar_position: 1',
  );
});

test('a missing PRODUCT.md is optional, not a warning', () => {
  // Units that have not adopted PRODUCT.md must harvest cleanly; warning on
  // every build would train maintainers to ignore harvest output.
  assert.match(
    source,
    /if \(file !== 'PRODUCT\.md'\) \{\s*\n\s*console\.warn/,
    'the not-found warning must skip PRODUCT.md',
  );
});

test('the optional sources are resolved like every other source', () => {
  // A missing file must be skipped, never fatal - the loop continues.
  assert.match(
    source,
    /const content = await resolveFile\(repo, file, org, siteDir\);\s*\n\s*if \(content === null\) \{/,
    'sources are resolved through resolveFile and null means skip',
  );
});

// ---------------------------------------------------------------------------
// Dossier-link repointing
//
// A unit README that ends with "see DESIGN.md / BUSINESS.md / SECURITY.md"
// points at sibling markdown files in its own repository. Inside the harvested
// site those targets do not exist - the sibling pages are `design`, `business`
// and `security` in the same docs directory - so the build fails on broken
// links. README and PRODUCT are placed differently (reference-only overview,
// product landing route), so they take absolute routes from the harvester;
// every other dossier is a sibling page in both trees.

import { repointDossierTargets } from '../scripts/harvest.mjs';

test('a repo-relative dossier link resolves to the harvested page', () => {
  const out = repointDossierTargets([
    '- [Architecture (DDD)](DESIGN.md) - wire-level detail',
    '- [Business rules (BRD)](BUSINESS.md) - capabilities',
    '- [Security](SECURITY.md) - the security model',
  ]);
  assert.deepEqual(out, [
    '- [Architecture (DDD)](design) - wire-level detail',
    '- [Business rules (BRD)](business) - capabilities',
    '- [Security](security) - the security model',
  ]);
});

test('parent-relative and ./ prefixed dossier links are repointed too', () => {
  const out = repointDossierTargets(['[d](../DESIGN.md)', '[s](./SECURITY.md)']);
  assert.deepEqual(out, ['[d](design)', '[s](security)']);
});

test('README resolves to the reference overview and PRODUCT to the unit landing route', () => {
  // README is reference-only and PRODUCT is the product-tree landing whose
  // slug is the folder route - a bare `overview`/`index` target breaks the
  // product tree and the reference tree respectively.
  const out = repointDossierTargets(['[o](README.md)', '[p](PRODUCT.md)'], {
    readmeHref: '/docs/reference/sms/overview',
    productHref: '/docs/services/sms/',
  });
  assert.deepEqual(out, [
    '[o](/docs/reference/sms/overview)',
    '[p](/docs/services/sms/)',
  ]);
});

test('README and PRODUCT stay untouched without resolved routes', () => {
  const out = repointDossierTargets(['[o](README.md)', '[p](PRODUCT.md)']);
  assert.deepEqual(out, ['[o](README.md)', '[p](PRODUCT.md)']);
});

test('a link to an unharvested repo document is left alone', () => {
  // Silently rewriting it would point at the wrong page; leaving it makes the
  // build fail loudly, which is the correct outcome.
  const out = repointDossierTargets(['[x](OPERATIONS.md)']);
  assert.deepEqual(out, ['[x](OPERATIONS.md)']);
});

test('prose and already-correct links are untouched', () => {
  const input = [
    'See DESIGN.md for detail.',
    '[d](design)',
    '[a](https://example.com/DESIGN.md)',
  ];
  assert.deepEqual(repointDossierTargets(input), input);
});
