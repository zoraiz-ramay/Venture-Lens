import { ANSWER_FACTS, LEVEL_ORDER, LEVELS, RELATIONSHIPS, STAGES, RECORD_SOURCES } from "./labels.js";

/* Pure helpers for an answer (kind "answer"): the views to draw, which rows a bar or segment
   stands for, how a GlassDollar lookup folds into a row, and the CSV export. Nothing here invents
   a value. The views come from the backend (`result.views`, built in code); only when an answer
   has none yet — a job still running, or an older stored result — are they derived here, by
   counting the records on the page. */

const low = (v) => String(v ?? "").trim().toLowerCase();
const UNSTATED = new Set(["unknown", "not stated", "—", "-", "n/a", "none"]);

export const factValue = (r, key) => {
  const f = r.facts?.[key];
  return f && f.value != null && String(f.value).trim() !== "" ? String(f.value) : "";
};

export function yearOf(r) {
  const m = factValue(r, "founded").match(/\b(1[89]\d\d|20\d\d)\b/);
  return m ? Number(m[1]) : null;
}

const relLabel = (x) => x.label || RELATIONSHIPS[x.kind] || x.kind;

// A bar without ids (an older result) is matched to rows by its label.
const MATCH = {
  source: (r, label) => (r.sources || [r.source]).some((s) => low(s) === label || low(RECORD_SOURCES[s]) === label),
  country: (r, label) => {
    const hq = low(factValue(r, "hq"));
    return !!hq && (hq === label || hq.split(/\s*,\s*/).includes(label) || hq.endsWith(` ${label}`));
  },
  stage: (r, label) => {
    const s = low(factValue(r, "stage"));
    return !!s && (s === label || low(STAGES[s]) === label || s.includes(label));
  },
  relationship: (r, label) => (r.relationships || []).some((x) => low(x.kind) === label || low(relLabel(x)) === label),
  founded: (r, label) => {
    const y = yearOf(r);
    const [from, to] = (label.match(/\d{4}/g) || []).map(Number);
    if (y == null || from == null) return false;
    return to == null ? y === from : y >= from && y <= to;
  },
};
const FACT_OF = { country: "hq", stage: "stage", founded: "founded" };

export function matchesBar(record, dimension, bar) {
  if (Array.isArray(bar.ids)) return bar.ids.includes(record.id);
  const label = low(bar.label);
  if (UNSTATED.has(label) && FACT_OF[dimension]) return !factValue(record, FACT_OF[dimension]);
  const test = MATCH[dimension];
  return test ? test(record, label) : false;
}

const DIMENSION_OF = { by_country: "country", by_stage: "stage", by_source: "source", by_founded: "founded",
  by_relationship: "relationship" };

/** The table filter one bar stands for. */
export function barFilter(view, item) {
  const dim = DIMENSION_OF[view.id];
  return { key: `${view.id}|${item.label}`, text: `${view.title}: ${item.label}`,
    match: (r) => matchesBar(r, dim, item) };
}

/** The table filter one stacked segment stands for: the row's startups whose link of that kind is
    evidenced at that level. */
export function segmentFilter(view, row, level) {
  const kindMatches = (x) => low(relLabel(x)) === low(row.label) || low(x.kind) === low(row.label);
  return { key: `${view.id}|${row.label}|${level}`, text: `${row.label} · ${LEVELS[level] || level}`,
    // The backend lists each segment's startups (`segment_ids`); only an older result without them
    // is matched by the row's link and the level.
    match: Array.isArray(row.segment_ids?.[level]) ? (r) => row.segment_ids[level].includes(r.id)
      : (r) => (Array.isArray(row.ids) ? row.ids.includes(r.id) : true)
        && (r.relationships || []).some((x) => x.level === level && (kindMatches(x) || Array.isArray(row.ids))) };
}

/* ---- Views ---- */

const countBy = (records, keyOf) => {
  const m = new Map();
  for (const r of records) for (const k of keyOf(r)) {
    if (!k) continue;
    const e = m.get(k) || { label: k, value: 0, ids: [] };
    e.value += 1; e.ids.push(r.id); m.set(k, e);
  }
  return [...m.values()];
};

function derivedViews(view) {
  const s = view.siemens;
  const records = s.records || [];
  const market = view.market;
  const views = [{ id: "headline", type: "stat", title: view.plan?.restated || "Startups in Siemens' records",
    value: s.total, unit: s.total === 1 ? "startup" : "startups",
    parts: [{ label: "Core", value: s.core }, { label: "Mentions it", value: s.mentions }],
    secondary: typeof market?.total === "number" ? { label: "In the market (Tracxn)", value: market.total,
      scope: market.total_scope || "filtered" } : null }];
  const rels = new Map();
  for (const r of records) for (const x of r.relationships || []) {
    const label = relLabel(x);
    const e = rels.get(label) || { label, values: {}, ids: [] };
    e.values[x.level] = (e.values[x.level] || 0) + 1;
    if (!e.ids.includes(r.id)) e.ids.push(r.id);
    rels.set(label, e);
  }
  if (rels.size) views.push({ id: "relationship_by_level", type: "stacked_bar", title: "How each startup is linked to Siemens",
    series: LEVEL_ORDER.map((key) => ({ key, label: LEVELS[key] })), data: [...rels.values()] });
  const country = countBy(records, (r) => [factValue(r, "hq").split(/\s*,\s*/).pop()]);
  if (country.length) views.push({ id: "by_country", type: "bar", title: "Where they are", data: country });
  const founded = countBy(records, (r) => { const y = yearOf(r); return y ? [`${y - (y % 5)}–${y - (y % 5) + 4}`] : []; });
  if (founded.length) views.push({ id: "by_founded", type: "column", title: "When they were founded",
    data: founded.sort((a, b) => a.label.localeCompare(b.label)) });
  if (typeof market?.total === "number") views.push({ id: "siemens_vs_market", type: "compare", title: "Siemens' view of the market",
    data: [{ label: "In Siemens' records", value: s.total }, { label: "In the market (Tracxn)", value: market.total }],
    scope: market.total_scope || "filtered" });
  return views;
}

const CHART_TYPES = new Set(["bar", "column", "stacked_bar", "compare"]);

/** The stat to lead with and the charts under it, in the order to show them. While the job runs
    the views have not been chosen yet: the stat is drawn from Siemens' records as soon as they
    land, and the charts wait (as placeholders) for the analyst's choice rather than appearing,
    then changing. A finished result without views — stored before they existed — gets derived ones. */
export function viewsOf(view, { running = false } = {}) {
  if (!view.siemens && !view.views) return { stat: null, charts: [] };
  const chosen = Array.isArray(view.views) && view.views.length;
  const views = chosen ? view.views : derivedViews(view);
  return {
    stat: views.find((v) => v.type === "stat") || null,
    charts: chosen || !running ? views.filter((v) => CHART_TYPES.has(v.type) && (v.data || []).length > 0).slice(0, 4) : [],
  };
}

/* ---- Scope of Tracxn's figure ---- */

const FILTER_NAMES = {
  countries: "country", stages: "stage", partnership: "partnership sought",
  siemens_functions: "Siemens function", founded_from: "founding year", founded_to: "founding year",
  min_employees: "headcount", max_employees: "headcount", relationships: "Siemens relationship",
};

/** What Tracxn's total does not account for, when it could not apply part of the question. */
export function scopeNote(market) {
  if (!market || market.total_scope !== "unfiltered") return "";
  const ignored = [...new Set((market.query?.unmapped || []).map((f) => FILTER_NAMES[f] || f))];
  return ignored.length ? `not filtered by ${ignored.join(", ")}` : "without your filters";
}

/** A row with what GlassDollar returned on request. Its facts carry their own source; a "Siemens
    is a customer" it reports is a database-level relationship, never more. */
export function mergeDetails(record, details) {
  if (!details || details.status !== "used") return record;
  const facts = { ...(record.facts || {}), ...(details.facts || {}) };
  let relationships = record.relationships || [];
  if (details.siemens_customer === true && !relationships.some((x) => x.kind === "siemens_customer")) {
    relationships = [...relationships, { kind: "siemens_customer", label: RELATIONSHIPS.siemens_customer,
      level: "database", detail: "Listed among its customers on GlassDollar", source: "glassdollar_api", url: "" }];
  }
  return { ...record, facts, relationships };
}

/* ---- CSV ---- */

// A cell a spreadsheet would run as a formula is prefixed so it stays text: a company description
// is the startup's own words and must not execute in a reviewer's Excel.
function cell(value) {
  let s = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function answerCsv(rows) {
  const head = ["name", "membership", "quote", "website",
    ...ANSWER_FACTS.flatMap(([key]) => [key, `${key}_source`]), "relationships"];
  const lines = rows.map((r) => [
    r.name, r.membership || "", r.quote || "", r.website || "",
    ...ANSWER_FACTS.flatMap(([key]) => [factValue(r, key), factValue(r, key) ? r.facts[key].source || "" : ""]),
    (r.relationships || []).map((x) => `${relLabel(x)} (${LEVELS[x.level] || x.level})`).join("; "),
  ]);
  return [head, ...lines].map((line) => line.map(cell).join(",")).join("\r\n");
}

export function downloadCsv(text, filename) {
  // The byte-order mark makes Excel read the file as UTF-8 — names like "Zürich" survive.
  const blob = new Blob(["﻿", text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export const csvName = (question) =>
  `startups-${low(question).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "answer"}.csv`;
