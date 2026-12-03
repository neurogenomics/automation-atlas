// Real-browser check of the protocols.io import on Protocols (#322). The
// worker route is stubbed with the synthetic API fixture; nothing leaves
// 127.0.0.1 and no real token is used.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {join} from 'node:path';
import {chromium} from 'playwright';

const fixture = JSON.parse(await readFile(new URL('../tests/fixtures/protocolsio/synthetic-api-response.json', import.meta.url), 'utf8'));
const probe = createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r)); const port = probe.address().port; await new Promise(r => probe.close(r));
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['scripts/dev.mjs'], {env: {PATH: process.env.PATH, PORT: String(port)}, stdio: ['ignore', 'pipe', 'pipe']});
let logs = '', browser; server.stdout.on('data', x => logs += x); server.stderr.on('data', x => logs += x);
const errors = [], external = [], sent = [];
const TOKEN = 'synthetic-private-token-0123456789';
try {
  for (let n = 0; n < 100; n++) { try { if ((await fetch(origin + '/web/index.html')).ok) break; } catch {} if (n === 99) throw Error(logs); await new Promise(r => setTimeout(r, 100)); }
  const options = {headless: true};
  if (process.env.BROWSER_DEPS_DIR) { const d = process.env.BROWSER_DEPS_DIR; options.env = {...process.env, LD_LIBRARY_PATH: (await readFile(join(d, 'library-path'), 'utf8')).trim(), FONTCONFIG_FILE: join(d, 'fonts.conf')}; }
  browser = await chromium.launch(options);
  const page = await (await browser.newContext()).newPage();
  page.on('pageerror', e => errors.push(e.message));
  let siteToken = false;
  await page.route('**/*', async route => {
    const u = new URL(route.request().url());
    if (u.origin !== origin) { external.push(u.href); return route.abort(); }
    if (u.pathname === '/api/protocolsio') {
      const body = JSON.parse(route.request().postData());
      sent.push(body);
      if (!siteToken && !body.token) return route.fulfill({status: 503, json: {error: 'This site has no protocols.io access yet.'}});
      return route.fulfill({json: fixture});
    }
    return route.continue();
  });
  await page.goto(origin + '/web/index.html#protocols');
  await page.locator('#pio-ref').waitFor();

  // Not a protocols.io reference: refused in the browser, nothing sent.
  await page.locator('#pio-ref').fill('https://example.org/not-a-protocol');
  await page.locator('#pio-go').click();
  await page.getByText('That is not a protocols.io link, DOI or id.').waitFor();
  assert.equal(sent.length, 0);

  // The site has no token: the message says so and nothing is added.
  await page.locator('#pio-ref').fill('https://dx.doi.org/10.17504/protocols.io.zz9synth');
  await page.locator('#pio-go').click();
  await page.getByText(/protocols\.io import failed: This site has no protocols\.io access yet/).waitFor();
  assert.deepEqual(sent[0], {ref: 'protocols.io.zz9synth'});
  assert.equal(await page.locator('#pio-ref').inputValue(), 'https://dx.doi.org/10.17504/protocols.io.zz9synth', 'link kept after a failed import');

  // A person's own token: sent for this request, never kept in the profile.
  await page.locator('#pr-protocolsio summary').click();
  await page.locator('#pio-ref').fill('https://www.protocols.io/view/synthetic-bead-clean-up-zz9synth');
  await page.locator('#pio-token').fill(TOKEN);
  await page.locator('#pio-go').click();
  await page.getByText(/Imported “Synthetic bead clean-up” \(6 steps\) from protocols\.io/).waitFor();
  assert.deepEqual(sent[1], {ref: 'synthetic-bead-clean-up-zz9synth', token: TOKEN});
  assert.equal(await page.locator('#pio-ref').inputValue(), '', 'link cleared after import');
  assert.equal(await page.locator('#pio-token').inputValue(), '', 'token cleared after import');
  const stored = await page.evaluate(() => localStorage.getItem('atlas-profile-v1'));
  assert(!stored.includes(TOKEN), 'token stored in the profile');
  const profile = JSON.parse(stored);
  assert.equal(profile.protocols.length, 1);
  assert.equal(profile.protocols[0].schema, 'planner/protocolsio-import/1');
  assert.equal(profile.protocols[0].doi, '10.17504/protocols.io.zz9synth');

  // The review opens on import: version, DOI, licence and the reading.
  const review = page.locator('tr.review');
  await review.getByText('Publication').waitFor();
  const text = await review.innerText();
  for (const s of ['10.17504/protocols.io.zz9synth', 'CC BY 4.0', 'Lines', 'operations', 'Version']) assert(text.includes(s), s);

  // The site token now works without a personal token; re-import replaces the row.
  siteToken = true;
  await page.locator('#pio-ref').fill('protocols.io.zz9synth');
  await page.locator('#pio-go').click();
  await page.getByText(/Imported “Synthetic bead clean-up”/).waitFor();
  assert.deepEqual(sent[2], {ref: 'protocols.io.zz9synth'});
  assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('atlas-profile-v1')))).protocols.length, 1);

  await page.setViewportSize({width: 390, height: 844});
  // The site-wide sidebar is wider than a phone (not this change); the card itself must not overflow.
  assert(await page.locator('#pr-protocolsio').evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'import card overflows at 390 px');
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('protocols.io browser passed: invalid reference refused locally; missing site token explained; own token sent once and not stored; DOI, licence and reading shown on import; site-token re-import replaces the row; 390 px; no errors or external requests.');
} finally {
  await browser?.close();
  server.kill();
}
