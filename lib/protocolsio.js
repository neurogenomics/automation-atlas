// protocols.io → planner snapshot (#322, part of #23).
//
// The protocols.io API (https://apidoc.protocols.io, read 18 Nov 2026) returns
// a protocol whose steps are Draft.js objects: blocks of text, with entities
// for the structured parts (amount, duration, temperature, concentration,
// reagents, equipment, notes, tables). The converter writes each quantity into
// the step text where it sits, so the same reading as any other source applies,
// and also keeps them per step: durations as the prescribed time, reagents as
// inventory, equipment as devices, and every entity under `components`.
//
// Nothing here fetches: `apiPath()` says what to ask for, the caller (the
// command line in scripts/protocolsio.mjs, or the worker for the site) holds
// the token.

export const SCHEMA = 'planner/protocolsio-import/1';
export const API = 'https://www.protocols.io/api/v4/protocols/';

// What a person pastes → the identifier the API takes: a protocols.io URL
// (with or without a version), a DOI in any of its spellings, a protocol URI
// or a numeric id. Returns null when it is none of these.
export function parseProtocolRef(input) {
  let s = String(input || '').trim();
  if (!s) return null;
  const doi = s.match(/(?:10\.17504\/)?(protocols\.io\.[a-z0-9]+)(?:\/(v[0-9]+))?/i);
  if (doi && /doi\.org|^10\.17504|^protocols\.io\./i.test(s.replace(/^https?:\/\/(dx\.)?/i, ''))) return doi[1].toLowerCase() + (doi[2] ? `/${doi[2].toLowerCase()}` : '');
  const view = s.match(/protocols\.io\/(?:view|private|run|edit)\/([a-z0-9-]+)(?:\/(v[0-9]+))?/i);
  if (view) return view[1].toLowerCase() + (view[2] ? `/${view[2].toLowerCase()}` : '');
  if (/^https?:/i.test(s) || /[\s/?#]/.test(s)) return null;
  return REF_PATTERN.test(s.toLowerCase()) ? s.toLowerCase() : null;
}
// The identifier forms the API takes; the worker accepts exactly these.
export const REF_PATTERN = /^(?:[0-9]{1,12}|protocols\.io\.[a-z0-9]{4,40}|[a-z0-9][a-z0-9-]{2,200})(?:\/v[0-9]{1,4})?$/;
export const apiPath = ref => `${API}${ref.split('/').map(encodeURIComponent).join('/')}`;

const SECONDS = [[3600, 'h'], [60, 'min'], [1, 's']];
export function durationText(seconds) {
  let left = Math.round(Number(seconds) || 0);
  const out = [];
  for (const [size, unit] of SECONDS) { const n = Math.floor(left / size); if (n) { out.push(`${n} ${unit}`); left -= n * size; } }
  return out.join(' ') || '0 s';
}

const clean = s => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/[ \t]+/g, ' ').trim();
const asDraft = v => { if (v && typeof v === 'object') return v; try { const d = JSON.parse(v); return d && typeof d === 'object' ? d : null; } catch { return null; } };
// A field that is a draft object, a JSON string holding one, HTML or plain text.
export function plainText(v) {
  if (v == null || v === '') return '';
  const d = asDraft(v);
  return d && Array.isArray(d.blocks) ? d.blocks.map(b => clean(b.text)).filter(Boolean).join('\n') : clean(v);
}

// One entity → {text, component}. `text` replaces the entity's place in the
// line (null = keep what the line already says there).
function readEntity(entity, units) {
  const type = String(entity?.type || '').toLowerCase().replace(/[^a-z_]/g, '');
  const d = entity?.data || {};
  // A unit id the protocol does not define is shown, not dropped, so the reading flags it.
  const unit = id => id == null || id === '' ? '' : units.get(String(id)) ?? (/^[0-9]+$/.test(String(id)) ? `(protocols.io unit ${id} not read)` : String(id));
  const label = clean(d.label);
  const withUnit = (value, id) => [clean(value), unit(id)].filter(Boolean).join(' ');
  if (type === 'amount') return {text: [withUnit(d.amount, d.unit), label].filter(Boolean).join(' '), component: {type, value: clean(d.amount), unit: unit(d.unit), label}};
  if (type === 'concentration') return {text: [withUnit(d.concentration, d.unit), label].filter(Boolean).join(' '), component: {type, value: clean(d.concentration), unit: unit(d.unit), label}};
  if (type === 'temperature') {
    const u = unit(d.unit), room = /room/i.test(u) || /^(rt|room temperature)$/i.test(clean(d.temperature));
    return {text: room ? 'room temperature' : withUnit(d.temperature, d.unit), component: {type, value: clean(d.temperature), unit: u, label}};
  }
  if (type === 'duration') {
    const overnight = (d.preset || []).some(p => /overnight/i.test(p));
    const seconds = Number(d.duration) || 0;
    return {text: overnight ? 'overnight' : durationText(seconds), component: {type, seconds: overnight ? null : seconds, overnight, label}};
  }
  if (type === 'reagents') return {text: null, block: clean(d.name), component: {type: 'reagent', name: clean(d.name), vendor: clean(d.vendor?.name), sku: clean(d.sku), url: d.url || null}};
  if (type === 'equipment') return {text: null, block: null, component: {type, name: clean(d.name), brand: clean(d.brand), kind: clean(d.type), sku: clean(d.sku)}};
  if (type === 'notes' || type === 'safety' || type === 'result') {
    const what = {notes: 'Note', safety: 'Safety', result: 'Expected result'}[type], text = plainText(d).replace(/\n+/g, ' ');
    return {text: null, block: text ? `${what}: ${text}` : null, component: {type: what.toLowerCase(), text}};
  }
  if (type === 'tables') {
    const rows = (d.printData || d.data || []).map(r => (r || []).map(clean));
    return {text: null, block: rows.flat().filter(Boolean).join('\n') || null, component: {type: 'table', rows}};
  }
  if (type === 'gotostep') return {text: null, block: null, component: {type: 'go-to-step', stepGuid: d.step_guid || null, title: clean(d.title)}};
  // Anything else (centrifuge, shaker, pH, software, links…): keep its values
  // and say so in its own line, which the reading then reports as not understood.
  const values = Object.entries(d).filter(([, v]) => ['string', 'number'].includes(typeof v) && clean(v) !== '').map(([k, v]) => `${k} ${/unit/i.test(k) && unit(v) ? unit(v) : clean(v)}`);
  return {text: null, block: `protocols.io ${type || 'unknown'} field not read${values.length ? `: ${values.join(', ')}` : ''}`, component: {type: type || 'unknown', unread: true, data: Object.fromEntries(Object.entries(d).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v)))}};
}

// A step's draft object → {lines, components}. An entity inside a line is
// written over its range; an entity that is a block of its own (type atomic)
// becomes its own line, or nothing when it carries no instruction (an image).
export function readDraft(draft, units = new Map()) {
  const d = asDraft(draft);
  if (!d || !Array.isArray(d.blocks)) return {lines: clean(draft) ? clean(draft).split('\n') : [], components: []};
  const entities = d.entityMap || {};
  const lines = [], components = [];
  for (const block of d.blocks) {
    // Draft.js offsets count code points, not UTF-16 units.
    let chars = Array.from(String(block.text ?? ''));
    const blocks = [], inline = [];
    for (const range of [...(block.entityRanges || [])].sort((a, b) => b.offset - a.offset)) {
      const entity = entities[range.key];
      if (!entity) continue;
      const read = readEntity(entity, units);
      components.unshift(read.component);
      if (read.text != null) { chars = [...chars.slice(0, range.offset), ...Array.from(read.text), ...chars.slice(range.offset + range.length)]; inline.unshift(read.text); }
      else if (read.block) blocks.unshift(read.block);
    }
    const line = chars.join('').replace(/[ \t ]+/g, ' ').trim();
    // An atomic block has no text of its own: keep any quantity it carries.
    if (block.type === 'atomic') lines.push(...inline.filter(Boolean), ...blocks.flatMap(b => b.split('\n')));
    else { if (line) lines.push(line); lines.push(...blocks.flatMap(b => b.split('\n'))); }
  }
  return {lines, components};
}

// Steps in the order they are run: the API links each to the one before it.
function inOrder(steps) {
  const byPrev = new Map(steps.map(s => [s.previous_guid || s.previous_id || 0, s]));
  if (byPrev.size !== steps.length) return steps;
  const out = [];
  for (let s = byPrev.get(0); s && out.length < steps.length; s = byPrev.get(s.guid) || byPrev.get(s.id)) out.push(s);
  return out.length === steps.length ? out : steps;
}

const iso = seconds => seconds ? new Date(seconds * 1000).toISOString().replace('.000Z', '+00:00') : null;
const hash = text => { let h = 7; for (const c of text) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0; return `fnv:${h.toString(16).padStart(8, '0')}`; };

// The API's answer for one protocol → a snapshot. Throws when the answer is
// not a protocol with steps (a wrong link, a private protocol, an error body).
export function snapshotFromProtocolsio(response, {importedAt = null} = {}) {
  const p = response?.payload ?? response?.protocol ?? response;
  if (!p || typeof p !== 'object' || !(p.id || p.uri)) throw Error(response?.status_text || response?.error_message || 'This is not a protocols.io protocol.');
  if (!Array.isArray(p.steps) || !p.steps.length) throw Error('The protocol came back without steps: it may be a collection, a document, or private to another account.');
  const units = new Map((p.units || []).map(u => [String(u.id), u.name]));
  let section = '';
  const steps = inOrder(p.steps).map((s, i) => {
    const {lines, components} = readDraft(s.step, units);
    const heading = clean(s.section);
    const durations = components.filter(c => c.type === 'duration' && c.seconds != null);
    const step = {
      position: i + 1, guid: s.guid || String(s.id || i + 1),
      // No title of its own in protocols.io: the step number, and the section it opens.
      title: `Step ${clean(s.number) || i + 1}${heading ? `: ${heading}` : ''}`,
      section: heading || section, text: lines.join('\n'),
      inventory: components.filter(c => c.type === 'reagent' && c.name).map(c => ({name: c.name, amount: null, unit: null, resource: c.name, category: null, input: true, output: false})),
      prescribedSeconds: durations.length ? durations.reduce((t, c) => t + c.seconds, 0) : null,
      devices: [...new Set(components.filter(c => c.type === 'equipment' && c.name).map(c => c.name))],
      components,
    };
    if (heading) section = heading;
    return step;
  });
  const versions = Array.isArray(p.versions) ? p.versions : [];
  const number = Number(p.version_id ?? 0);
  const latest = versions.length ? Math.max(number, ...versions.map(v => Number(v.version_id ?? 0))) : null;
  const doi = clean(p.doi).replace(/^(https?:\/\/)?(dx\.)?doi\.org\//i, '') || null;
  return {
    schema: SCHEMA, source: 'protocolsio', id: p.id ?? p.uri, uri: p.uri || null, name: clean(p.title) || 'protocols.io protocol',
    url: p.url || (p.uri ? `https://www.protocols.io/view/${p.uri}` : ''), doi,
    version: {id: p.id ?? p.uri, number: number + 1, updated_at: iso(p.published_on || p.changed_on || p.created_on), locked_at: iso(p.published_on), is_draft: p.public === false || !p.published_on, is_last_version: latest == null ? null : number >= latest},
    versions_count: versions.length ? versions.length + 1 : null,
    public: p.public !== false, licence: clean(p.license?.title || p.license?.name || (typeof p.license === 'string' ? p.license : '')) || null,
    authors: (p.authors || []).map(a => clean(a.name)).filter(Boolean),
    materials: (p.materials || []).map(m => ({name: clean(m.name), vendor: clean(m.vendor?.name), sku: clean(m.sku)})).filter(m => m.name),
    before_start: plainText(p.before_start) || null, guidelines: plainText(p.guidelines) || null,
    content_hash: hash(JSON.stringify(steps.map(s => [s.guid, s.text]))),
    steps, imported_at: importedAt,
  };
}
