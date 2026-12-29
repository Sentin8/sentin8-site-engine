// SPDX-FileCopyrightText: Copyright Logically Magic Inc. <hello@logicallymagic.com>
// SPDX-FileCopyrightText: Copyright Contributors to the Sentin8:Site-Engine
// SPDX-License-Identifier: Apache-2.0

// og-card.test.mjs - node:test for the site.json `ogCard` contract that the
// social-card renderer (scripts/make-og-card.py) reads: a site declares its
// motif, two-line descriptor, and capability footer; the renderer must know
// every motif key and every site in the family must use a known one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const engineDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const rendererPath = join(engineDir, 'scripts', 'make-og-card.py');

/** Motif keys the renderer's MOTIFS registry implements. */
function rendererMotifs() {
  const source = readFileSync(rendererPath, 'utf8');
  const block = source.match(/MOTIFS\s*=\s*\{([\s\S]*?)\n\}/);
  assert.ok(block, 'MOTIFS registry not found in make-og-card.py');
  return [...block[1].matchAll(/^\s*"([a-z0-9_]+)"\s*:/gm)].map((m) => m[1]);
}

test('every motif the renderer is asked for exists in its registry', () => {
  const motifs = rendererMotifs();
  assert.ok(motifs.length >= 12, `expected the 12 family motifs, found ${motifs.length}`);
  for (const key of ['hub', 'ledger', 'recurring', 'chain', 'envelope', 'orderbook',
    'keycard', 'consent', 'ticket', 'simulators', 'candles', 'credential']) {
    assert.ok(motifs.includes(key), `missing motif: ${key}`);
  }
});

test('every family site.json carries an ogCard block with a known motif', () => {
  const motifs = new Set(rendererMotifs());
  // The site repos live beside the platform group in the aggregation tree:
  // {tree}/{vertical}/{vertical}-site/site.json. Resolve the tree from this
  // checkout (engine sits at {tree}/sentin8/sentin8-site-engine); skip when
  // the suite is run outside the full tree (a published package, CI slice).
  const tree = process.env.SENTIN8_TREE || join(engineDir, '..', '..');
  if (!existsSync(join(tree, 'sentin8', 'sentin8-site-engine'))) {
    console.log('og-card: not inside the aggregation tree - skipping');
    return;
  }
  let checked = 0;
  for (const v of readdirSync(tree, { withFileTypes: true })) {
    if (!v.isDirectory()) continue;
    const siteFile = join(tree, v.name, `${v.name}-site`, 'site.json');
    if (!existsSync(siteFile)) continue;
    const site = JSON.parse(readFileSync(siteFile, 'utf8'));
    const og = site.ogCard;
    assert.ok(og, `${v.name}: site.json has no ogCard block`);
    assert.ok(motifs.has(og.motif), `${v.name}: unknown motif ${og.motif}`);
    assert.equal(og.descriptor.length, 2, `${v.name}: descriptor must be two lines`);
    assert.ok(og.footer, `${v.name}: footer must be set`);
    checked += 1;
  }
  assert.ok(checked >= 12, `expected at least 12 sites, checked ${checked}`);
});
