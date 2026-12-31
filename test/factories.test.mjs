// SPDX-FileCopyrightText: Copyright Logically Magic Inc. <hello@logicallymagic.com>
// SPDX-FileCopyrightText: Copyright Hamid Jahanzad <Hamid@Jahanzad.com>
// SPDX-FileCopyrightText: Copyright Contributors to the Sentin8:Site-Engine
// SPDX-License-Identifier: Apache-2.0

// factories.test.mjs - node:test smoke for the config/sidebar factories.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { makeSiteConfig, makeSidebars } from '../src/index.mjs';

/** Run `makeSidebars()` in a temp site dir (optionally carrying API slice
 * files) - isolates the cwd-dependent `process.cwd()` read from wherever the
 * suite happens to be launched. */
function runInTempSiteDir(slices) {
  const cwd = mkdtempSync(join(tmpdir(), 'sb-factories-'));
  try {
    for (const [slug, json] of Object.entries(slices)) {
      const dir = join(cwd, 'docs', 'api', slug);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'sidebar.json'), JSON.stringify(json));
    }
    const mod = join(cwd, 'run.mjs');
    writeFileSync(
      mod,
      `import { makeSidebars } from ${JSON.stringify(
        'file://' + join(dirname(fileURLToPath(import.meta.url)), '..') + '/src/index.mjs',
      )};
console.log(JSON.stringify(makeSidebars()));`,
    );
    const res = spawnSync(process.execPath, [mod], { encoding: 'utf8', cwd });
    if (res.status !== 0) throw new Error(res.stderr);
    return JSON.parse(res.stdout);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const site = {
  vertical: 'bank8',
  name: 'Bank8',
  org: 'Bank8-dev',
  domain: 'bank8.dev',
  tagline: 'Banking, payments, and open banking on Sentin8',
  accent: '#1B6CA8',
  units: [
    { slug: 'ledger', kind: 'service', name: 'Bank8:Ledger', repo: 'bank8-ledger', summary: 'Core ledger' },
  ],
  apps: [{ slug: 'ebank', kind: 'app', name: 'eBank', repo: 'bank8-ebank', summary: 'Customer banking' }],
  sdks: [],
};

test('makeSiteConfig produces a valid Docusaurus config shape', () => {
  const cfg = makeSiteConfig(site);
  assert.equal(cfg.url, 'https://bank8.dev');
  assert.equal(cfg.title, 'Bank8');
  assert.ok(cfg.presets[0][1].docs.sidebarPath, './sidebars.js');
  assert.ok(cfg.themes.includes('@docusaurus/theme-mermaid'));
  assert.equal(cfg.markdown.mermaid, true);
  // navbar: Products dropdown, Apps dropdown, Security, Developers, Samples, site dropdown, GitHub
  const labels = cfg.themeConfig.navbar.items.map((i) => i.label);
  assert.ok(labels.includes('Products'));
  assert.ok(labels.includes('Apps'));
  assert.ok(labels.includes('Security'));
  assert.ok(labels.includes('GitHub'));
  // footer carries all 8 family links (the "All sites" column - the cert
  // lockup is a separate, title-less first column)
  const allSitesCol = cfg.themeConfig.footer.links.find((c) => c.title === 'All sites');
  const footerSites = allSitesCol.items.map((i) => i.label);
  assert.ok(footerSites.includes('Sentin8'));
  assert.ok(footerSites.includes('Email8'));
  assert.ok(footerSites.includes('Chain8'));
  const chain8 = allSitesCol.items.find((i) => i.label === 'Chain8');
  assert.equal(chain8.href, 'https://chain8.dev/');
  // Extensions carry an explicit host (neither lives at {key}.dev).
  assert.ok(footerSites.includes('Simul8'));
  const simul8 = allSitesCol.items.find((i) => i.label === 'Simul8');
  assert.equal(simul8.href, 'https://simul.sentin8.dev/');
});

test('makeSiteConfig groups vertical accent and custom fields', () => {
  const cfg = makeSiteConfig(site);
  assert.equal(cfg.customFields.accent, '#1B6CA8');
  assert.equal(cfg.customFields.domain, 'bank8.dev');
});

test('footer copyright is the community-attribution line, never a per-project variant', () => {
  const cfg = makeSiteConfig(site);
  const cp = cfg.themeConfig.footer.copyright;
  assert.ok(
    cp.includes('PRIME is now Sentin8! We’ve officially rebranded and migrated our codebase from SVN to GitHub.'),
    'PRIME lineage present',
  );
  assert.ok(cp.includes('Designed by'), 'spark attribution present');
  assert.ok(cp.includes('https://www.linkedin.com/in/hamidjahanzad/'), 'spark author link present');
  assert.ok(cp.includes('https://www.logicallymagic.com'), 'fuel link present');
  assert.ok(cp.includes('Released under the Apache 2.0 License'), 'license note present');
  assert.ok(cp.includes('<svg'), 'company wordmark svg present');
  assert.ok(!cp.includes('Docusaurus'), 'no per-project variant');
});

test('Quicksand is the default font family, self-hosted with no external fetch', () => {
  const cfg = makeSiteConfig(site);
  const linkTags = cfg.headTags.filter((t) => t.tagName === 'link');
  // Self-hosted (2026-12-05): the typeface must never cost an external
  // request - no Google Fonts preconnect and no remote stylesheet.
  const remote = linkTags.filter((t) =>
    /fonts\.(googleapis|gstatic)\.com/.test(t.attributes.href || ''),
  );
  assert.equal(remote.length, 0, 'no Google Fonts link or preconnect');
  // The @font-face rules ship in the engine theme CSS, next to the family.
  const theme = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'theme.css'),
    'utf8',
  );
  assert.match(theme, /@font-face[\s\S]*?font-family:\s*'Quicksand'/, '@font-face for Quicksand present');
  assert.match(theme, /url\('\/fonts\/quicksand\/quicksand-latin\.woff2'\)/, 'local latin file referenced');
  assert.match(theme, /--ifm-font-family-base:\s*'Quicksand'/, 'Quicksand is the base family');
});

test('makeSidebars: no api slices - only the autogenerated docs sidebar', () => {
  // cwd-sensitivity: makeSidebars() reads docs/api from process.cwd() (the
  // real invocation is the Docusaurus build at the site root). Run in a temp
  // site dir WITHOUT slices so the assertion holds regardless of where the
  // suite is launched from (running it from a real site cwd previously
  // failed - the site's own docs/api leaked into the fixture).
  const sb = runInTempSiteDir([]);
  assert.deepEqual(sb, { docs: [{ type: 'autogenerated', dirName: '.' }] });
});

test('platform site uses Services label and services/ routes', () => {
  const cfg = makeSiteConfig({ ...site, vertical: 'sentin8', name: 'Sentin8', domain: 'sentin8.dev' });
  const labels = cfg.themeConfig.navbar.items.map((i) => i.label);
  assert.ok(labels.includes('Services'));
  assert.ok(!labels.includes('Products'));
});

test('the Services/Products menu lists services and starters alphabetically (owner request 2026-12-07)', () => {
  // Deliberately unsorted inventory: the menu must sort by label regardless
  // of the order site.json carries (that order still drives the landing page
  // and sidebar grouping).
  const unsorted = {
    ...site,
    units: [
      { slug: 'risk', kind: 'service', name: 'Bank8:Risk', repo: 'bank8-risk' },
      { slug: 'ledger', kind: 'service', name: 'Bank8:Ledger', repo: 'bank8-ledger' },
      { slug: 'payments', kind: 'service', name: 'Bank8:Payments', repo: 'bank8-payments' },
      { slug: 'accounting', kind: 'service', name: 'Bank8:Accounting', repo: 'bank8-accounting' },
      // non-service units are excluded from this dropdown entirely
      { slug: 'ebank', kind: 'app', name: 'eBank', repo: 'bank8-ebank' },
    ],
    // Starters carry docs in the same tree and DO belong in the menu - this is
    // the defect that hid Sentin8:CLI and Sentin8:Captain from the platform's
    // Services dropdown (owner report 2026-12-07).
    starters: [
      { slug: 'cli', kind: 'starter', name: 'Sentin8:CLI', repo: 'sentin8-cli' },
      { slug: 'captain', kind: 'starter', name: 'Sentin8:Captain', repo: 'sentin8-captain' },
    ],
  };
  for (const vertical of ['bank8', 'sentin8']) {
    const cfg = makeSiteConfig({ ...unsorted, vertical, domain: `${vertical}.dev` });
    const menu = cfg.themeConfig.navbar.items.find(
      (i) => i.label === (vertical === 'sentin8' ? 'Services' : 'Products'),
    );
    const labels = menu.items.map((i) => i.label);
    assert.deepEqual(
      labels,
      [
        'Bank8:Accounting',
        'Bank8:Ledger',
        'Bank8:Payments',
        'Bank8:Risk',
        'Sentin8:Captain',
        'Sentin8:CLI',
      ],
      `${vertical}: alphabetical order, starters included`,
    );
    assert.ok(!labels.includes('eBank'), `${vertical}: apps excluded from the services menu`);
    assert.ok(labels.includes('Sentin8:CLI'), `${vertical}: CLI starter present`);
    assert.ok(labels.includes('Sentin8:Captain'), `${vertical}: Captain starter present`);
  }
});

test('footer Site column ends with the site legal links (LEGAL-2)', () => {
  const cfg = makeSiteConfig(site);
  const siteCol = cfg.themeConfig.footer.links.find((c) => c.title === 'Site');
  const labels = siteCol.items.map((i) => i.label);
  assert.deepEqual(labels.slice(-2), ['Privacy Policy', 'Terms of Service']);
  assert.deepEqual(
    siteCol.items.slice(-2).map((i) => i.to),
    ['/privacy', '/terms'],
  );
});

test('footer carries the OpenID Certified lockup linking to the certification record (OIDF-CERT)', () => {
  const cfg = makeSiteConfig(site);
  // The lockup is the FIRST footer column, ahead of "Site" (owner request
  // 2026-11-25) - not part of the copyright block.
  const first = cfg.themeConfig.footer.links[0];
  assert.equal(first.className, 's8-footer-cert-col', 'first column is the cert column');
  assert.equal(first.title, null, 'cert column carries no title');

  const cp = first.items[0].html;
  assert.ok(cp, 'cert column renders an html item');
  assert.ok(cp.includes('s8-footer-cert'), 'cert lockup class present');
  assert.ok(
    cp.includes('href="https://sentin8.dev/certification"'),
    'lockup links the sentin8.dev certification page',
  );
  assert.ok(cp.includes('img/openid-certified.png'), 'official mark image referenced');
  assert.ok(cp.includes('alt="OpenID Certified"'), 'mark has accessible alt text');
  assert.ok(cp.includes('Sentin8 is'), 'the statement text is present');

  // "Site" must still be the second column, and the lockup must not leak
  // back into the copyright block.
  assert.equal(cfg.themeConfig.footer.links[1].title, 'Site');
  assert.ok(
    !cfg.themeConfig.footer.copyright.includes('s8-footer-cert'),
    'lockup is not duplicated in copyright',
  );
});

test('engine ships the OpenID Certified mark through staticDirectories (OIDF-CERT)', () => {
  const cfg = makeSiteConfig(site);
  assert.deepEqual(cfg.staticDirectories, [
    'static',
    'node_modules/@sentin8/site-engine/static',
  ]);
});