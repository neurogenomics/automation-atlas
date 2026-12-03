// Run imported protocols.io snapshots through the planner and say, per
// protocol, how it was read and what the planner would automate (#322).
//
// With an entry in data/protocolsio-automated.json (protocols whose authors
// say how they automated them), the report sets the planner's best setup on
// the authors' own platform beside what the authors did. A mismatch is a lead
// to look at, not a verdict: the report is written to the git-ignored
// imports/protocolsio/ and nothing here is a test of the wet-lab method.
import {readFileSync} from 'node:fs';
import {buildWorkflowModel, createDecisionRequest, decide, physicalLint, reviewImport} from '../lib/work.js';
import {normaliseSnapshot} from '../lib/snapshots.js';

const known = JSON.parse(readFileSync(new URL('../data/protocolsio-automated.json', import.meta.url), 'utf8'));
const span = v => !v ? '—' : Math.round(v.lo) === Math.round(v.hi) ? `${Math.round(v.lo)}` : `${Math.round(v.lo)}–${Math.round(v.hi)}`;
const cell = s => String(s ?? '—').replace(/\|/g, '/').replace(/\n/g, ' ');

// One row per protocol: the import review, then the decision at `workload`.
export function assess(raw, workload = 96) {
  const s = normaliseSnapshot(raw);
  const review = reviewImport(raw);
  const row = {
    key: `${s.source}:${s.id}`, name: s.name, url: s.url, doi: raw.doi || null, version: s.version.number, steps: s.steps.length,
    structured: {durations: (raw.steps || []).filter(x => x.prescribedSeconds != null).length, reagents: (raw.steps || []).filter(x => x.inventory?.length).length, equipment: [...new Set((raw.steps || []).flatMap(x => x.devices || []))]},
    lines: review.reading.lines, operations: review.reading.operations, notUnderstood: review.reading.notUnderstood, noDuration: review.reading.noDuration.map(x => x.line),
    flags: review.flags, workload,
  };
  const expect = known.protocols.find(k => [raw.uri, raw.doi, String(raw.id)].filter(Boolean).some(x => String(x).toLowerCase().endsWith(String(k.ref).toLowerCase().replace(/^protocols\.io\./, ''))));
  row.authors = expect ? {platform: expect.platform, handler: expect.handler || null, how: expect.how, tricks: expect.tricks || []} : null;
  try {
    const labware = physicalLint(raw).labwareId;
    const model = buildWorkflowModel({id: `report:${row.key}`, name: s.name, parts: [{source: s.source, id: s.id, versionId: s.version.id}], labware, defaultWorkload: workload}, [raw]);
    const d = decide({...createDecisionRequest(model), workload}, {model});
    const brief = c => c && {handler: c.config.name, route: c.route, setup: c.setupLabel, active: span(c.metrics.active), visits: span(c.metrics.visits), personMoves: c.metrics.moves?.person ?? 0,
      byHand: c.timeline.filter(t => t.type === 'H' && !t.overhead).map(t => t.label), methodChanges: [...new Set(c.timeline.map(t => t.substitution).filter(Boolean))], questions: (c.facts || []).filter(f => f.status === 'unknown').length};
    row.labware = model.labware?.label || labware;
    row.byHand = span(d.baseline.active);
    row.recommended = brief(d.recommended);
    const fam = expect?.handler && d.families.find(f => f.config.id === expect.handler);
    row.onAuthorsPlatform = expect?.handler ? fam?.best ? brief(fam.best) : {none: fam?.excludedBecause || 'no setup in scope on this handler'} : null;
  } catch (e) { row.error = e.message; }
  return row;
}

export function report(raws, args = []) {
  const i = args.indexOf('--workload');
  const workload = i >= 0 ? Number(args[i + 1]) : 96;
  const rows = raws.map(r => { try { return assess(r, workload); } catch (e) { return {name: r?.name || '?', error: e.message}; } });
  const out = ['# protocols.io imports through the planner (#322)', '',
    `${rows.length} protocols at ${workload} samples. Hands-on minutes are planning estimates. "Authors" is how the protocol's own authors say they automated it (data/protocolsio-automated.json); where the planner differs, that is a lead to check, not a finding about the method.`, '',
    '| Protocol | Steps | Lines not understood | Timed steps without a duration | By hand (min) | Planner recommends | Hands-on (min) | Left to a person |', '|---|---|---|---|---|---|---|---|'];
  for (const r of rows) out.push(r.error && !r.recommended ? `| ${cell(r.name)} | ${r.steps ?? '—'} | ${r.notUnderstood?.length ?? '—'} | ${r.noDuration?.length ?? '—'} | — | could not be assessed: ${cell(r.error)} | — | — |`
    : `| ${r.url ? `[${cell(r.name)}](${r.url})` : cell(r.name)} | ${r.steps} | ${r.notUnderstood.length} | ${r.noDuration.length} | ${r.byHand} | ${cell(r.recommended ? `${r.recommended.handler} (${r.recommended.route})` : 'nothing saves time')} | ${r.recommended?.active ?? '—'} | ${r.recommended?.byHand.length ?? '—'} steps |`);
  for (const r of rows.filter(x => x.steps)) {
    out.push('', `## ${r.name}`, '', `${r.url || ''}${r.doi ? ` · DOI ${r.doi}` : ''} · version ${r.version} · ${r.steps} steps, ${r.structured.durations} with a protocols.io duration, ${r.structured.reagents} with reagents${r.structured.equipment.length ? ` · equipment named: ${r.structured.equipment.join(', ')}` : ''}`, '',
      `Read as: ${Object.entries(r.lines).map(([k, n]) => `${n} ${k}`).join(', ')}; ${r.operations} operations. Run in ${r.labware || '—'}.`);
    for (const f of r.flags.filter(f => f.level !== 'ok')) out.push(`- ${f.level === 'stop' ? 'Settle first' : 'Check'}: ${f.text}`);
    if (r.notUnderstood.length) out.push('', 'Not understood:', ...r.notUnderstood.slice(0, 25).map(x => `- ${cell(x.line)}`), ...(r.notUnderstood.length > 25 ? [`- … and ${r.notUnderstood.length - 25} more (report.json has all)`] : []));
    if (r.error) out.push('', `Could not be assessed: ${r.error}`);
    const show = (what, c) => c?.none ? [`- ${what}: ${c.none}`] : c ? [`- ${what}: ${c.handler}, ${c.route}: ${c.setup}. Hands-on ${c.active} min over ${c.visits} visits; ${c.byHand.length} steps left to a person; ${c.questions} open questions${c.methodChanges.length ? `; method changes: ${c.methodChanges.join(', ')}` : ''}.`, ...c.byHand.slice(0, 12).map(l => `  - by hand: ${cell(l)}`)] : [];
    out.push('', ...show('Planner recommends', r.recommended));
    if (r.authors) {
      out.push(`- Authors: ${r.authors.platform}. ${r.authors.how}`, ...r.authors.tricks.map(t => `  - trick: ${t}`), ...show('Planner on the authors\' platform', r.onAuthorsPlatform));
    }
  }
  const failed = rows.filter(r => r.error && !r.recommended).length;
  return {rows, markdown: out.join('\n') + '\n', summary: `${rows.length} protocols: ${rows.length - failed} assessed, ${failed} not; ${rows.reduce((t, r) => t + (r.notUnderstood?.length || 0), 0)} lines not understood in all.`};
}
