// SPDX-FileCopyrightText: Copyright Logically Magic Inc. <hello@logicallymagic.com>
// SPDX-FileCopyrightText: Copyright Hamid Jahanzad <Hamid@Jahanzad.com>
// SPDX-License-Identifier: Apache-2.0

// unit-category-label.test.mjs - the sidebar names each unit.
//
// The docs sidebar listed every product as "Product guide", one identical
// collapse row per unit. A unit folder (docs/{products,services}/{slug}/,
// docs/apps/{slug}/, docs/sdk/{slug}/) carried no `_category_.json` of its
// own, so Docusaurus derived the CATEGORY label from the folder's landing
// document - the PRODUCT.md landing, whose `sidebar_label` is the generic
// "Product guide" for every unit. The label is right on the page
// ("Bank8:Ledger - Product guide" in the title) and wrong as a category name.
//
// The reference tree already got a per-unit `_category_.json`; only the
// product/app/sdk trees did not. These tests pin the folder metadata so the
// sidebar cannot regress to a list of repeated labels.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const harvestPath = path.join(here, '..', 'scripts', 'harvest.mjs');
const source = readFileSync(harvestPath, 'utf8');

test('a unit folder gets its own category metadata', () => {
  assert.ok(
    source.includes("path.join(unitDir, '_category_.json')"),
    'harvest must write _category_.json into the unit folder, otherwise the category label falls back to the landing document',
  );
});

test('the unit category is labelled with the unit name', () => {
  assert.ok(
    source.includes('label: unit.name || slug'),
    'the unit category label must be unit.name (falling back to the slug), never the shared landing label',
  );
});

test('the unit category keeps the site.json inventory order', () => {
  // Falling back to alphabetical would order the sidebar differently from the
  // product table and the landing grid, which both read site.json order.
  assert.ok(
    source.includes('position: units.indexOf(unit) + 1'),
    'the unit category position must follow the site.json inventory order',
  );
});
