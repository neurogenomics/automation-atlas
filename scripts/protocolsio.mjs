#!/usr/bin/env node
// protocols.io imports (#322, part of #23).
//
//   npm run protocolsio -- import <url | DOI | id>...   one snapshot per protocol
//   npm run protocolsio -- convert <api-response.json>   a saved API answer → snapshot
//   npm run protocolsio -- report                        run every snapshot through the planner
//
// The protocols.io API needs an access token even for public protocols. Get a
// client access token at https://www.protocols.io/developers and give it as
// PROTOCOLS_IO_TOKEN, or put it alone in
// ~/.config/lab-automation-planner/protocolsio-token (mode 600). It is sent
// only to www.protocols.io and never written anywhere by this script.
//
// Snapshots go to the git-ignored imports/protocolsio/ (PROTOCOLSIO_IMPORT_DIR
// to write elsewhere); upload them on the Protocols page like any export.
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {apiPath, parseProtocolRef, snapshotFromProtocolsio} from '../lib/protocolsio.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.env.PROTOCOLSIO_IMPORT_DIR || join(root, 'imports', 'protocolsio');
const tokenFile = join(homedir(), '.config', 'lab-automation-planner', 'protocolsio-token');

export function readToken(env = process.env) {
  const t = (env.PROTOCOLS_IO_TOKEN || (existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8') : '')).trim();
  if (!t) throw Error(`No protocols.io token. Get a client access token at https://www.protocols.io/developers, then set PROTOCOLS_IO_TOKEN or save it alone in ${tokenFile}.`);
  return t;
}

// What the API says went wrong, in words a person can act on.
export function apiProblem(status, body) {
  const code = body?.status_code, said = body?.status_text || body?.error_message || '';
  if (code === 1218 || code === 1219) return `protocols.io refused the token (${said || 'not correct or expired'}). Get a new client access token at https://www.protocols.io/developers.`;
  if (status === 429 || code === 1266) return 'protocols.io rate limit reached (100 requests a minute); try again in a minute.';
  if (status === 404 || /not found|does not exist/i.test(said)) return 'protocols.io has no protocol at that link, or it is private to another account.';
  return `protocols.io answered ${status}${said ? `: ${said}` : ''}.`;
}

export async function fetchProtocol(ref, token, fetcher = fetch) {
  const res = await fetcher(apiPath(ref), {headers: {Authorization: `Bearer ${token}`, Accept: 'application/json'}});
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok || !body || (body.status_code ?? 0) !== 0) throw Error(apiProblem(res.status, body));
  return body;
}

const fileFor = snap => join(dir, `${String(snap.uri || snap.id).replace(/[^a-z0-9.-]/gi, '_')}.json`);
function save(snap) { mkdirSync(dir, {recursive: true}); writeFileSync(fileFor(snap), JSON.stringify(snap, null, 1) + '\n'); return fileFor(snap); }

async function main([command, ...rest]) {
  if (command === 'import') {
    if (!rest.length) throw Error('Give at least one protocols.io link, DOI or id.');
    const token = readToken();
    let failed = 0;
    for (const given of rest) {
      const ref = parseProtocolRef(given);
      try {
        if (!ref) throw Error('not a protocols.io link, DOI or id');
        const snap = snapshotFromProtocolsio(await fetchProtocol(ref, token), {importedAt: new Date().toISOString()});
        console.log(`${snap.name}\n  version ${snap.version.number}, ${snap.steps.length} steps, ${snap.steps.filter(s => s.prescribedSeconds != null).length} with a duration, ${snap.steps.filter(s => s.inventory.length).length} with reagents, ${snap.steps.filter(s => s.devices.length).length} with equipment\n  ${save(snap)}`);
      } catch (e) { failed++; console.error(`${given}: ${e.message}`); }
    }
    if (failed) process.exitCode = 1;
    return;
  }
  if (command === 'convert') {
    if (!rest[0]) throw Error('Give the saved API answer (JSON).');
    const snap = snapshotFromProtocolsio(JSON.parse(readFileSync(rest[0], 'utf8')), {importedAt: new Date().toISOString()});
    console.log(save(snap));
    return;
  }
  if (command === 'report') {
    const {report} = await import('./protocolsio-report.mjs');
    const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json')).map(f => join(dir, f)) : [];
    if (!files.length) throw Error(`No snapshots in ${dir}; import some first.`);
    const out = report(files.map(f => JSON.parse(readFileSync(f, 'utf8'))), rest);
    const to = join(dir, 'report.md');
    writeFileSync(to, out.markdown);
    writeFileSync(join(dir, 'report.json'), JSON.stringify(out.rows, null, 1) + '\n');
    console.log(out.summary + `\n${to}`);
    return;
  }
  throw Error('Usage: npm run protocolsio -- import <url | DOI | id>... | convert <file> | report');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exit(1); });
