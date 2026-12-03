// protocols.io import (#322): the converter on a synthetic answer in the shape
// the API documents (https://apidoc.protocols.io, read 18 Nov 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseProtocolRef, apiPath, durationText, readDraft, snapshotFromProtocolsio, SCHEMA} from '../lib/protocolsio.js';
import {normaliseSnapshot} from '../lib/snapshots.js';
import {reviewImport} from '../lib/work.js';
import {fetchProtocol, apiProblem, readToken} from '../scripts/protocolsio.mjs';
import {assess, report} from '../scripts/protocolsio-report.mjs';

const response = JSON.parse(readFileSync(new URL('./fixtures/protocolsio/synthetic-api-response.json', import.meta.url), 'utf8'));
const snap = snapshotFromProtocolsio(response, {importedAt: '2026-11-18T00:00:00Z'});

test('a link, DOI, URI or id becomes the identifier the API takes', () => {
  const uri = 'synthetic-bead-clean-up-zz9synth';
  assert.equal(parseProtocolRef(`https://www.protocols.io/view/${uri}`), uri);
  assert.equal(parseProtocolRef(`https://www.protocols.io/view/${uri}/v2?step=3`), `${uri}/v2`);
  assert.equal(parseProtocolRef(` www.protocols.io/view/${uri}/abstract `), uri);
  for (const doi of ['dx.doi.org/10.17504/protocols.io.zz9synth', 'https://doi.org/10.17504/protocols.io.ZZ9synth', '10.17504/protocols.io.zz9synth', 'protocols.io.zz9synth']) assert.equal(parseProtocolRef(doi), 'protocols.io.zz9synth');
  assert.equal(parseProtocolRef('10.17504/protocols.io.zz9synth/v3'), 'protocols.io.zz9synth/v3');
  assert.equal(parseProtocolRef('30756'), '30756');
  assert.equal(parseProtocolRef(uri), uri);
  for (const bad of ['', 'https://example.org/view/x', 'two words', 'https://www.protocols.io/workspaces/x', '../etc']) assert.equal(parseProtocolRef(bad), null, bad);
  assert.equal(apiPath(`${uri}/v2`), `https://www.protocols.io/api/v4/protocols/${uri}/v2`);
});

test('durations are written the way the planner reads them', () => {
  assert.equal(durationText(300), '5 min');
  assert.equal(durationText(5400), '1 h 30 min');
  assert.equal(durationText(45), '45 s');
});

test('steps come out in run order with quantities written into the text', () => {
  assert.equal(snap.schema, SCHEMA);
  assert.deepEqual(snap.steps.map(s => s.guid), ['A1', 'B2', 'C3', 'D4', 'E5', 'F6']);
  assert.equal(snap.steps[0].text, 'Add 90 µL magnetic beads to each well and mix by pipetting 10 times.\nSPRIselect beads');
  assert.equal(snap.steps[1].text, 'Incubate for 5 min at room temperature.');
  assert.match(snap.steps[4].text, /Add 25 µL elution buffer and incubate at 37 °C for 10 min\./);
  assert.match(snap.steps[5].text, /Store at 4 °C overnight\./);
  assert.match(snap.steps[3].text, /Note: Do not disturb the beads\./);
  assert.match(snap.steps[5].text, /Tube\nVolume\nA\n25$/, 'a table gives one cell per line, with formulas as shown');
});

test('durations, reagents and equipment are also kept per step', () => {
  assert.deepEqual(snap.steps.map(s => s.prescribedSeconds), [null, 300, 120, 30, 600, null], 'overnight has no stated length');
  assert.deepEqual(snap.steps[0].inventory.map(f => f.name), ['SPRIselect beads']);
  assert.deepEqual(snap.steps[2].devices, ['96-well magnet']);
  assert.equal(snap.steps[0].title, 'Step 1: Bind');
  assert.equal(snap.steps[1].section, 'Bind', 'a step without a heading stays in the section before it');
  assert.ok(snap.steps[4].components.some(c => c.type === 'temperature' && c.value === '37'));
});

test('version, DOI, licence and authors are kept', () => {
  assert.equal(snap.id, 900001);
  assert.equal(snap.doi, '10.17504/protocols.io.zz9synth');
  assert.deepEqual(snap.version, {id: 900001, number: 2, updated_at: '2023-11-14T22:13:20+00:00', locked_at: '2023-11-14T22:13:20+00:00', is_draft: false, is_last_version: true});
  assert.equal(snap.licence, 'CC BY 4.0');
  assert.deepEqual(snap.authors, ['A. Synthetic']);
  assert.match(snap.content_hash, /^fnv:[0-9a-f]{8}$/);
  assert.equal(snapshotFromProtocolsio(response).content_hash, snap.content_hash, 'the hash does not depend on when it was imported');
});

test('the planner reads the import: volumes, waits and temperatures without retyping', () => {
  const s = normaliseSnapshot(snap);
  assert.equal(s.source, 'protocolsio');
  assert.equal(s.steps.length, 6);
  const r = reviewImport(snap);
  assert.equal(r.reading.notUnderstood.length, 0, JSON.stringify(r.reading.notUnderstood));
  assert.ok(r.reading.operations >= 8, `${r.reading.operations} operations`);
  assert.equal(r.steps.timers, 4);
  assert.ok(!r.flags.some(f => /draft/i.test(f.text)), 'a published protocol is not a draft');
  const row = assess(snap, 384);
  assert.equal(row.error, undefined);
  assert.ok(row.recommended?.handler, 'four plates of clean-ups are worth a setup');
  // One plate of a short clean-up: setting an instrument up takes longer than doing it.
  assert.match(report([snap]).markdown, /Synthetic bead clean-up.*nothing saves time/);
});

test('what is not a protocol with steps is refused with the reason', () => {
  assert.throws(() => snapshotFromProtocolsio({status_code: 1218, status_text: 'Authorization token is not correct'}), /Authorization token/);
  assert.throws(() => snapshotFromProtocolsio({payload: {id: 1, title: 'x', steps: []}}), /without steps/);
  assert.throws(() => normaliseSnapshot({schema: SCHEMA, id: 1, name: 'x'}), /missing its version or steps/);
  assert.deepEqual(readDraft('plain text step').lines, ['plain text step']);
  assert.deepEqual(readDraft('{"blocks":[{"text":"Spin @ briefly","entityRanges":[{"offset":5,"length":1,"key":9}]}],"entityMap":{}}').lines, ['Spin @ briefly'], 'an entity that is missing leaves the line alone');
});

test('fetching sends the token only as a bearer header and explains refusals', async () => {
  const seen = [];
  const ok = async (url, init) => { seen.push([url, init.headers.Authorization]); return {ok: true, status: 200, json: async () => response}; };
  assert.equal((await fetchProtocol('protocols.io.zz9synth', 'tok-123', ok)).payload.id, 900001);
  assert.deepEqual(seen, [['https://www.protocols.io/api/v4/protocols/protocols.io.zz9synth', 'Bearer tok-123']]);
  const refused = async () => ({ok: false, status: 400, json: async () => ({status_code: 1218, status_text: 'Authorization token is not correct'})});
  await assert.rejects(fetchProtocol('x', 'secret-token', refused), e => /refused the token/.test(e.message) && !e.message.includes('secret-token'));
  assert.match(apiProblem(429, {}), /rate limit/);
  assert.match(apiProblem(404, {}), /no protocol at that link/);
  assert.equal(readToken({PROTOCOLS_IO_TOKEN: ' abc '}), 'abc');
});

// Worker route (#322 review): sign-in for the site token, public check, limits.
import {handle, PROTOCOLSIO_REF_PATTERN} from '../worker/app.js';
import {REF_PATTERN} from '../lib/protocolsio.js';
test('browser and worker reference patterns are identical', () => assert.equal(PROTOCOLSIO_REF_PATTERN.source, REF_PATTERN.source));
import {memoryD1} from '../scripts/memory-d1.mjs';
const route = async ({body, user = null, env = {}, payload = response.payload, status = 200}) => {
  const headers = {'content-type': 'application/json'};
  if (user) headers['oai-authenticated-user-id'] = user;
  const calls = [];
  const fetcher = async (url, init) => { calls.push({url, init}); return new Response(JSON.stringify({status_code: 0, payload}), {status}); };
  const r = await handle(new Request('https://atlas.example/api/protocolsio', {method: 'POST', headers, body: JSON.stringify(body)}), {DB: memoryD1(), PROTOCOLS_IO_TOKEN: 'site-token-0123456789abcdef', ...env}, {}, {fetcher});
  return {status: r.status, json: await r.json(), calls};
};
test('the site token needs a signed-in person; an own token does not', async () => {
  assert.equal((await route({body: {ref: 'protocols.io.zz9synth'}})).status, 401);
  const own = await route({body: {ref: 'protocols.io.zz9synth', token: 'own-token-0123456789abcdef'}});
  assert.equal(own.status, 200);
  assert.equal(own.calls[0].init.headers.Authorization, 'Bearer own-token-0123456789abcdef');
  assert.equal(own.calls[0].init.redirect, 'manual');
  assert.equal((await route({body: {ref: 'protocols.io.zz9synth'}, user: 'u-signed-in'})).status, 200);
});
test('the site token passes on public protocols only, whether public is true or 1', async () => {
  assert.equal((await route({body: {ref: 'protocols.io.zz9synth'}, user: 'u-public', payload: {...response.payload, public: 1}})).status, 200);
  assert.equal((await route({body: {ref: 'protocols.io.zz9synth'}, user: 'u-public', payload: {...response.payload, public: false}})).status, 404);
  assert.equal((await route({body: {ref: 'protocols.io.zz9synth'}, user: 'u-public', payload: {...response.payload, public: '1'}})).status, 404);
});
test('site-token imports are limited per person per minute', async () => {
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await route({body: {ref: 'protocols.io.zz9synth'}, user: 'u-burst'})).status);
  assert.deepEqual(codes.slice(0, 10), Array(10).fill(200));
  assert.equal(codes[10], 429);
});
test('references the browser accepts are the ones the worker accepts', async () => {
  for (const ref of ['1234', 'protocols.io.zz9synth/v2', 'a.b.c', '../x', 'x?y']) {
    const parsed = parseProtocolRef(ref);
    const r = await route({body: {ref}, user: 'u-refs'});
    assert.equal(parsed !== null, r.status === 200, ref);
  }
});
test('unread protocols.io fields become visible lines; atomic quantities and astral text survive', () => {
  const units = new Map([['5', 'x g']]);
  const draft = {blocks: [
    {text: '😀 Spin at X.', type: 'unstyled', entityRanges: [{offset: 10, length: 1, key: 0}]},
    {text: ' ', type: 'atomic', entityRanges: [{offset: 0, length: 1, key: 1}]},
    {text: 'Mix.', type: 'unstyled', entityRanges: [{offset: 0, length: 3, key: 2}]},
  ], entityMap: {
    0: {type: 'amount', data: {amount: '10', unit: 'µL'}},
    1: {type: 'temperature', data: {temperature: '4', unit: '°C'}},
    2: {type: 'centrifuge', data: {centrifuge: '1000', unit: '5'}},
  }};
  const {lines, components} = readDraft(draft, units);
  assert.equal(lines[0], '😀 Spin at 10 µL.');
  assert.equal(lines[1], '4 °C');
  assert(lines.some(l => /protocols\.io centrifuge field not read: centrifuge 1000, unit x g/.test(l)), lines.join('|'));
  assert(components.some(c => c.type === 'centrifuge' && c.unread));
});
test('a licence object without a title is not printed as [object Object]', () => {
  const s = snapshotFromProtocolsio({...response, payload: {...response.payload, license: {id: 3}}});
  assert.equal(s.licence, null);
});

test('a unit id the protocol does not define is shown, not dropped', () => {
  const {lines} = readDraft({blocks: [{text: 'Add X.', type: 'unstyled', entityRanges: [{offset: 4, length: 1, key: 0}]}], entityMap: {0: {type: 'amount', data: {amount: '90', unit: 77}}}}, new Map());
  assert.equal(lines[0], 'Add 90 (protocols.io unit 77 not read).');
});
test('own-token imports are limited too', async () => {
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await route({body: {ref: 'protocols.io.zz9synth', token: 'burst-token-0123456789abcdef'}})).status);
  assert.equal(codes[9], 200); assert.equal(codes[10], 429);
});
