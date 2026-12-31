#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright Logically Magic Inc. <hello@logicallymagic.com>
// SPDX-FileCopyrightText: Copyright Hamid Jahanzad <Hamid@Jahanzad.com>
// SPDX-FileCopyrightText: Copyright Contributors to the Sentin8:Site-Engine
// SPDX-License-Identifier: Apache-2.0

// harvest.mjs - build-time docs harvester (design/sentin8-websites-design.md §4.2).
//
// For every unit in site.json: pull README.md / DESIGN.md / BUSINESS.md /
// SECURITY.md / CHANGELOG.md from the unit's own repository, and emit them
// under docs/reference/{unit}/ as reference pages:
//   - README.md   → overview.mdx (format: md - maintainer prose may contain
//                   raw HTML/angle brackets that MDX would reject)
//   - DESIGN.md   → design.md
//   - BUSINESS.md → business.md
//   - SECURITY.md → security.md
//   - CHANGELOG.md → changelog.md
//
// Resolution order: local sibling folder (../../{repo}/) first - local dev
// and the aggregation tree never need the network - then
// raw.githubusercontent.com/{org}/{repo}/main/{file}. A missing remote file
// fails the build (docs never silently trail).
//
// Usage: node harvest.mjs [site-dir]   (default: CWD)

import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';

const DEFAULT_BRANCH = 'main';
const SIBLING_DIRS = ['../../', '../', './'];

// Repair origin for leaked license link targets (defense-in-depth,
// unconditional per): any repo-relative `../../LICENSE` /
// `../LICENSE` / `LICENSE` link target in the body re-points to the
// unit's own GitHub blob URL. Exported pure (no fs/network) for tests.
export function repointLicenseTargets(lines, { org, repo } = {}) {
  const ghBase = org && repo ? `https://github.com/${org}/${repo.replace(new RegExp(`^${org}/`), '')}/blob/main/LICENSE` : null;
  if (!ghBase) return lines;
  return lines.map((ln) =>
    ln
      .replace(/\]\((?:\.\.\/)+(?:LICENSE)\)/g, `](${ghBase})`)
      .replace(/\]\(LICENSE\)/g, `](${ghBase})`),
  );
}

// Dossier-link repointing (site rendering rule, WEB §4.2). A unit README
// commonly ends with "see DESIGN.md / BUSINESS.md / SECURITY.md" pointing at
// sibling markdown files in the unit's own repository. Those resolve to
// nothing inside the harvested site - the sibling pages are `design`,
// `business` and `security` in the same docs directory - so the build fails
// on broken links.
//
// Page placement decides the target:
//   - DESIGN/BUSINESS/SECURITY/CHANGELOG embed in BOTH the product/app tree
//     and the reference tree, so the sibling page name resolves identically
//     in either tree.
//   - README.md is reference-only (the product landing comes from
//     PRODUCT.md), so it resolves to the absolute reference page.
//   - PRODUCT.md is the unit's product-tree landing (index.md), whose
//     Docusaurus slug is the folder route, so it resolves to the absolute
//     unit landing route.
//
// An explicit `.md`/`../`-prefixed target is unambiguously a repo document,
// so rewriting it cannot break a legitimate site route. An unmapped repo
// file keeps its target so the build fails loudly.
export function repointDossierTargets(lines, { readmeHref, productHref } = {}) {
  const siblingFor = {
    'DESIGN.md': 'design',
    'BUSINESS.md': 'business',
    'SECURITY.md': 'security',
    'CHANGELOG.md': 'changelog',
  };
  const absoluteFor = {
    'README.md': readmeHref,
    'PRODUCT.md': productHref,
  };
  return lines.map((ln) =>
    ln.replace(/\]\(((?:\.\.\/)*|\.\/)?([A-Z][A-Z0-9_]*\.md)\)/g, (whole, _pfx, file) => {
      if (file in siblingFor) return `](${siblingFor[file]})`;
      if (file in absoluteFor && absoluteFor[file]) return `](${absoluteFor[file]})`;
      return whole;
    }),
  );
}

// Badge-block stripping (site rendering rule, WEB §4.2): source READMEs
// open with shields.io badge lines whose LINK TARGETS are repo-relative
// (`../../LICENSE`, `../LICENSE`) or repo-doc routes
// (`/docs/services/{slug}`) - both resolve to broken links inside the
// harvested site pages (the sites render their own footer/nav license
// links, so the badges carry no information the site lacks). Layouts
// shipped so far: badges directly after the H1, badges after H1 + blank
// line, badges after a quote-lead paragraph, and badges after a short
// intro prose paragraph (example-risk). The strip treats the
// badge block as a contiguous RUN: a badge-image line plus the
// continuation line of a hard-wrapped badge link (URL and target split
// across lines), ending at the first non-badge content line. The window
// search is PROSE-TOLERANT: blank lines, quote-lead prose, and a bounded
// amount of H1-lead intro prose may separate the H1 from the first badge
// line. Exported pure for node:test.
export function stripBadgeLines(s, { org, repo, readmeHref, productHref } = {}) {
  const lines = s.split('\n');
  const startsBadge = (ln) => ln.trim().startsWith('[![');
  const isQuote = (ln) => ln.trimStart().startsWith('> ');
  const isProse = (ln) => {
    // Prose = a wrapped fragment of the H1-lead intro paragraph: not a
    // heading, not quote-lead, not empty. A bounded prose budget keeps
    // the window anchored to the document lead (mid-document paragraphs
    // after a heading never pull badges into the window).
    return !ln.startsWith('# ') && !isQuote(ln) && ln.trim() !== '';
  };
  // Find the H1 (first line beginning '# ').
  const h1 = lines.findIndex((ln) => ln.startsWith('# '));
  if (h1 === -1) return repointDossierTargets(repointLicenseTargets(lines, { org, repo }), { readmeHref, productHref }).join('\n');
  // Search window: the first badge line after the H1 (skipping blanks,
  // quote-lead prose, and a bounded H1-lead prose run).
  let start = -1;
  let proseBudget = 4; // lines of H1-lead intro prose tolerated
  for (let i = h1 + 1; i < lines.length && i < h1 + 24; i += 1) {
    if (startsBadge(lines[i])) { start = i; break; }
    if (isProse(lines[i])) {
      if (proseBudget <= 0) break;
      proseBudget -= 1;
      continue;
    }
  }
  // The run: consecutive badge lines, where a badge line followed by a
  // line starting with `)](` makes both part of one wrapped badge link -
  // the continuation line belongs to the run too.
  let out;
  if (start === -1) {
    out = lines;
  } else {
    let end = start;
    while (end < lines.length) {
      if (startsBadge(lines[end])) { end += 1; continue; }
      if (end > start && lines[end].trimStart().startsWith(')](') ) { end += 1; continue; }
      break;
    }
    out = lines.slice(0, start).concat(lines.slice(end));
    // Repair the blank-line seam the strip can leave (badge block was the
    // whole paragraph between two blanks).
    while (out[start - 1] !== undefined && out[start] !== undefined && out[start - 1].trim() === '' && out[start].trim() === '') out.splice(start, 1);
  }
  return repointDossierTargets(repointLicenseTargets(out, { org, repo }), { readmeHref, productHref }).join('\n');
}

// Main-module guard (same idiom as openapi-api-docs.mjs): the harvest
// pipeline runs only when this file is the node entry point, so tests (and
// any future importer) can import the pure helpers without side effects.
// Hard fetch failures counted by resolveFile. Declared at MODULE scope and
// BEFORE the main() call: resolveFile is a module-level helper, so a counter
// inside main() was invisible to it and the first fetch error threw
// `ReferenceError: failures is not defined`, hiding the real failure.
let failures = 0;

const THIS_MODULE = fileURLToPath(import.meta.url);
const ENTRY_POINT = process.argv[1] ? realpathSync(process.argv[1]) : '';
if (ENTRY_POINT === THIS_MODULE) await main();

async function main() {
const arg = process.argv[2] || process.cwd();
const siteDir = path.resolve(arg);
const siteJsonPath = path.join(siteDir, 'site.json');
if (!existsSync(siteJsonPath)) {
  console.error(`harvest: no site.json at ${siteJsonPath}`);
  process.exit(1);
}
const site = JSON.parse(readFileSync(siteJsonPath, 'utf8'));

const outRoot = path.join(siteDir, 'docs', 'reference');
rmSync(outRoot, { recursive: true, force: true });
mkdirSync(outRoot, { recursive: true });

// Section landing for the harvested tree (the wipe removed any
// scaffolder-written copy; this one is always current).
writeFileSync(
  path.join(outRoot, 'index.md'),
  [
    '---',
    'sidebar_position: 1',
    '---',
    '',
    '# Reference',
    '',
    `Architecture deep-dives harvested at build time from each unit's own`,
    'repository - README (overview), DESIGN (DDD), BUSINESS (BRD), and the',
    'canonical SECURITY. The repositories stay the source of truth; the',
    'harvester re-renders this section on every build.',
    '',
  ].join('\n'),
);

// Category metadata for the section itself (label + position).
writeFileSync(
  path.join(outRoot, '_category_.json'),
  JSON.stringify({ label: 'Reference (harvested)', position: 60 }, null, 2) + '\n',
);

const units = [
  ...site.units.filter((u) => u.kind === 'service' || u.kind === 'starter'),
  ...(site.starters || []).map((s) => ({ ...s, kind: 'starter' })),
  ...(site.apps || []).map((a) => ({ ...a, kind: 'app' })),
  ...(site.sdks || []).map((s) => ({ ...s, kind: 'sdk' })),
];

// Sidebar category ranks, computed once over the WHOLE unit set so every
// tree (product/app/sdk/reference) shares one alphabetical order and a rank
// is unique across trees. Alphabetical by unit name (owner request
// 2026-12-07: the sidebar is a lookup, the same reasoning as the
// Services/Products dropdown). The landing grid and sidebar tables keep the
// curated site.json inventory order - only the sidebar categories sort.
const sidebarRank = new Map(
  [...units]
    .sort((a, b) => (a.name || a.slug || '').localeCompare(b.name || b.slug || ''))
    .map((u, i) => [u, i + 1]),
);

let harvested = 0;

const isPlatform = site.vertical === 'sentin8';
const productDir = isPlatform ? 'services' : 'products';

for (const unit of units) {
  const { slug, repo, org } = unit;
  if (!slug || !repo) continue;

  // Routing (WEB §4.5, the product dossier): service/starter docs embed
  // INSIDE the product tree; app docs inside the app tree; everything also
  // lands in the consolidated reference tree.
  const unitDir =
    unit.kind === 'service' || unit.kind === 'starter'
      ? path.join(siteDir, 'docs', productDir, slug)
      : unit.kind === 'app'
        ? path.join(siteDir, 'docs', 'apps', slug)
        : path.join(siteDir, 'docs', 'sdk', slug);
  mkdirSync(unitDir, { recursive: true });

  // The unit folder is its own sidebar category, so it must be named after
  // the unit. Without this file Docusaurus falls back to the landing page's
  // `sidebar_label` - which every unit shares ("Product guide") - and the
  // sidebar renders the same label once per product. Position is the shared
  // alphabetical rank, so the sidebar reads A-Z even though site.json keeps
  // its curated landing-grid order.
  writeFileSync(
    path.join(unitDir, '_category_.json'),
    JSON.stringify({ label: unit.name || slug, position: sidebarRank.get(unit) }, null, 2) + '\n',
  );

  const refDir = path.join(outRoot, slug);
  mkdirSync(refDir, { recursive: true });
  // Category metadata for the reference subtree - same alphabetical rank so
  // the reference tree lists units in the same order as the product tree.
  writeFileSync(
    path.join(refDir, '_category_.json'),
    JSON.stringify({ label: unit.name || slug, position: 100 + sidebarRank.get(unit) * 10 }, null, 2) + '\n',
  );

  // The per-unit source files: file → output name → label → embed-in-product?
  // The hand-authored {slug}/index.md owns the overview voice, so README
  // stays reference-only; the dossier (DESIGN/BUSINESS/SECURITY/CHANGELOG)
  // embeds inside the product tree AND mirrors into the reference tree.
  // docs/openapi.json is NOT harvested to a page: the interactive
  // docusaurus-plugin-openapi-docs layer (openapi-api-docs.mjs below) renders
  // every endpoint under /docs/api/{slug}/** with the store-backed explorer.
  //
  // `embed` controls the product/app tree; the last flag marks a source as the
  // unit's LANDING page (rendered as `index.md` rather than its own page).
  // PRODUCT.md is optional and owns the narrative voice for the product
  // dossier: use cases, how the unit fits the others, its scope surface. It
  // lives in the unit's own repository so it cannot drift from the code the
  // way a hand-written site page does.
  const sources = [
    ['README.md', 'overview', 'Overview', false, false],
    ['PRODUCT.md', 'index', 'Product guide', true, true],
    ['DESIGN.md', 'design', 'Architecture (DDD)', true, false],
    ['BUSINESS.md', 'business', 'Business rules (BRD)', true, false],
    ['SECURITY.md', 'security', 'Security', true, false],
    ['CHANGELOG.md', 'changelog', 'Changelog', true, false],
  ];

  // Typography normalization (site typography rule): the sites render with
  // plain hyphens; source-repo prose may use long dashes and is normalized at
  // render time so the sites stay consistent without touching the sources.
  const normalizeTypography = (s) => s.replaceAll(' \u2014 ', ' - ').replaceAll('\u2014', '-');

  // Absolute site routes a dossier link resolves to (WEB §4.2): README is
  // reference-only, PRODUCT is the unit landing page (whose Docusaurus slug
  // is the folder route, not `.../index`).
  const unitRoute =
    unit.kind === 'service' || unit.kind === 'starter'
      ? `/docs/${productDir}/${slug}/`
      : unit.kind === 'app'
        ? `/docs/apps/${slug}/`
        : `/docs/sdk/${slug}/`;
  const dossierRoutes = {
    readmeHref: `/docs/reference/${slug}/overview`,
    productHref: unitRoute,
  };

  const writeFileWithFrontmatter = (dir, file, outName, label, content, { org: unitOrg, repo: unitRepo, landing = false } = {}) => {
    // Repair origin for leaked license link targets: prefer the unit's own
    // org/repo, fall back to the harvest-level org/repo pair.
    const rOrg = unitOrg || org;
    const rRepo = unitRepo || repo;
    const fm = [
      '---',
      // A landing page sits first in the product tree; the dossier pages
      // follow it alphabetically, which is the reading order.
      ...(landing ? ['sidebar_position: 1'] : []),
      `title: ${JSON.stringify(`${unit.name || slug} - ${label}`)}`,
      `sidebar_label: ${JSON.stringify(label)}`,
      // Docusaurus 3.10: per-file format lives under the mdx frontmatter
      // key (mdx-loader reads frontMatter.mdx.format) - keeps raw HTML /
      // angle brackets in maintainer docs from being parsed as JSX.
      'mdx:',
      '  format: md',
      `custom_edit_url: https://github.com/${rOrg}/${rRepo}/edit/main/${file}`,
      '---',
      '',
    ].join('\n');
    writeFileSync(
      path.join(dir, `${outName}.md`),
      fm + normalizeTypography(stripBadgeLines(content, { org: rOrg, repo: rRepo, ...dossierRoutes })) + '\n',
    );
  };

    // Resolve all sources up front so indexes list only what exists.
    const resolved = [];
    for (const [file, outName, label, embed, landing] of sources) {
      const content = await resolveFile(repo, file, org, siteDir);
      if (content === null) {
        // A missing PRODUCT.md is expected for units that have not written
        // one; it is optional, so this is a note rather than a warning.
        if (file !== 'PRODUCT.md') {
          console.warn(`harvest: ${repo}: ${file} not found (skipped)`);
        }
        continue;
      }
      resolved.push({ file, outName, label, landing: Boolean(landing) });
      if (landing) {
        // The landing source IS the product tree's index page. It does not
        // also land in the reference tree, whose index is a link list.
        writeFileWithFrontmatter(unitDir, file, 'index', label, content, { org, repo, landing: true });
      } else {
        // Every other source lands in the consolidated reference tree...
        writeFileWithFrontmatter(refDir, file, outName, label, content, { org, repo });
        // ...and the dossier sources also embed inside the product/app tree.
        if (embed) writeFileWithFrontmatter(unitDir, file, outName, label, content, { org, repo });
      }
      harvested++;
    }

  // Reference landing: lists only what was actually harvested. A landing
  // source is excluded because this index IS the reference landing - linking
  // to it from itself would be a self-reference.
  writeFileSync(
    path.join(refDir, 'index.md'),
    [
      '---',
      `title: ${JSON.stringify(unit.name || slug)}`,
      `sidebar_label: ${JSON.stringify(unit.name || slug)}`,
      '---',
      '',
      `# ${unit.name || slug} - reference`,
      '',
      `Rendered at build time from \`github.com/${org}/${repo}\` - the`,
      'repository stays the source of truth.',
      '',
      ...resolved.filter((r) => !r.landing).map((r) => `- [${r.label}](${r.outName})`),
      '',
    ].join('\n'),
  );
}

if (failures > 0) {
  console.error(`harvest: ${failures} hard failures`);
  process.exit(1);
}
console.log(`harvest: ${harvested} reference pages written to docs/reference/`);

// Interactive OpenAPI reference (OQ-4 upgrade): stage the unit specs + the
// per-unit plugin config sidecar, then run the plugin's generator per unit -
// its MDX lands under `api/{slug}/` and merges into the docs sidebar via the
// engine sidebars factory. This is the ONLY API reference rendering: the
// previous static api.md fallback is retired (target state has no
// transitional paths).
try {
  const { execFileSync } = await import('node:child_process');
  const engineScriptsDir = path.dirname(fileURLToPath(import.meta.url));
  execFileSync(process.execPath, [path.join(engineScriptsDir, 'openapi-api-docs.mjs'), siteDir], { stdio: 'inherit' });
  const configJson = path.join(siteDir, 'openapi', 'config.json');
  if (existsSync(configJson)) {
    for (const slug of Object.keys(JSON.parse(readFileSync(configJson, 'utf8')))) {
      try {
        execFileSync('npx', ['docusaurus', 'gen-api-docs', slug], { cwd: siteDir, stdio: ['ignore', 'ignore', 'inherit'] });
        console.log(`harvest: gen-api-docs: ${slug}`);
      } catch (err) {
        console.warn(`harvest: gen-api-docs ${slug} failed (${err.status ?? err.message})`);
      }
    }
  }
  // Hierarchical API sidebar: path-segment trie per unit, built from the
  // generated pages (WEB design §2 OQ-4 sidebar rule). Consumed by the
  // engine's makeSidebars() at config time.
  const { writeHierarchicalSidebar } = await import(path.join(engineScriptsDir, 'openapi-api-docs.mjs'));
  if (existsSync(configJson)) {
    for (const slug of Object.keys(JSON.parse(readFileSync(configJson, 'utf8')))) {
      // Stale slice first: the plugin skips rewriting existing pages, but the
      // tree must reflect the current generated set.
      rmSync(path.join(siteDir, 'docs', 'api', slug, 'sidebar.json'), { force: true });
      const n = writeHierarchicalSidebar(siteDir, slug);
      if (n > 0) console.log(`harvest: api tree: ${slug} (${n} operations)`);
    }
  }
} catch (err) {
  console.warn(`harvest: interactive API stage skipped (${err.message})`);
}
}

/* ---------------------------------------------------------------- */

async function resolveFile(repo, file, org, siteDir) {
  for (const base of SIBLING_DIRS) {
    const local = path.join(siteDir, base, repo, file);
    if (existsSync(local)) return readFileSync(local, 'utf8');
  }
  try {
    const url = `https://raw.githubusercontent.com/${org}/${repo}/${DEFAULT_BRANCH}/${file}`;
    const res = await fetch(url);
    if (res.ok) return await res.text();
    if (res.status === 404) return null;
    throw new Error(`harvest: HTTP ${res.status} for ${url}`);
  } catch (err) {
    failures++;
    console.error(String(err));
    return null;
  }
}
