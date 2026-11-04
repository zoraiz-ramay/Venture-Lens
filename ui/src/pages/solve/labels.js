/* Words for what the problem search returns (core/solve.py). Shared by the list, the comparison
   and the tests, so a source is called the same thing wherever it appears. */

// The rank stage's bands, in plain language: business users read "Strong match", not "84".
export const BANDS = {
  strong: "Strong match",
  good: "Good match",
  possible: "Possible match",
};

export const PROVIDERS = {
  applications: "Applied to Siemens",
  tracxn: "Tracxn",
  glassdollar: "GlassDollar",
  web: "Web",
};

// Where a single fact came from. "Self-reported" stays in the label: a pitch-form answer is the
// startup's own claim, and a reader comparing two startups should weigh it as one.
export const FACT_SOURCES = {
  application: "Their application (self-reported)",
  glassdollar_profile: "GlassDollar profile",
  evaluation: "Earlier evaluation",
  glassdollar_api: "GlassDollar",
  tracxn: "Tracxn",
  xcelerator: "Siemens Xcelerator",
};

// Comparison rows, in reading order. Customers fall back to the profile's list when the pitch
// form left "Reference customers" blank.
export const FACT_ROWS = [
  ["stage", "Development stage"],
  ["business_model", "Business model"],
  ["reference_customers", "Reference customers", "customers"],
  ["siemens_functions", "Siemens functions it serves"],
  ["partnership", "Partnership sought"],
  ["hq", "Headquarters"],
  ["founded", "Founded"],
  ["employees", "Employees"],
  ["funding", "Total funding"],
];

export const fact = (candidate, [key, , fallback]) =>
  candidate.facts?.[key] || (fallback ? candidate.facts?.[fallback] : null) || null;

/** The quote shown under a name: one the rank stage verified, else the application's own sentence. */
export function quoteOf(c) {
  if (c.quote) return { text: c.quote, from: "From its description" };
  if (c.why_quote) return { text: c.why_quote, from: "From its application" };
  return null;
}

export function evaluateHref(c) {
  return c.run_id ? `/startup/${c.run_id}` : `/startup/new?name=${encodeURIComponent(c.name)}`;
}

export const clip = (text, n) => {
  const s = String(text || "").trim();
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
};

/* ---- Answers to counting and listing questions (kind "answer", core/ask.py) ---- */

// How much a stated relationship with Siemens is worth. "Self-reported" stays in
// the word for the same reason as above: an application is the startup's own claim.
export const LEVELS = {
  siemens_record: "Siemens record",
  sourced: "Sourced",
  database: "Database",
  self_reported: "Self-reported",
  internal: "Our evaluation",
};

// The same levels, most to least trustworthy: the order of the evidence ramp (--viz-level-1..5),
// of every legend, and of the tags on a row.
export const LEVEL_ORDER = ["sourced", "siemens_record", "internal", "database", "self_reported"];
export const LEVEL_TONE = {
  sourced: "var(--viz-level-1)",
  siemens_record: "var(--viz-level-2)",
  internal: "var(--viz-level-3)",
  database: "var(--viz-level-4)",
  self_reported: "var(--viz-level-5)",
};

export const RELATIONSHIPS = {
  applied: "Applied to Siemens",
  xcelerator_partner: "Siemens Xcelerator partner",
  siemens_programme: "In a Siemens programme",
  siemens_customer: "Siemens is a customer",
  siemens_engagement: "Works with Siemens",
  evaluated: "Evaluated by us",
};

export const INTENTS = { find: "Find", count: "Count", list: "List", lookup: "Look up", compare: "Compare" };

export const STAGES = { idea: "Idea", prototype: "Prototype", early_market: "Early market", growth: "Growth" };

export const MEMBERSHIP = {
  core: { label: "Core", hint: "It is what they do" },
  mentions: { label: "Mentions it", hint: "It comes up in their description" },
};

// The Siemens records an answer is counted from, and the market source beside them.
export const RECORD_SOURCES = {
  applications: "Applications",
  evaluated: "Evaluated by us",
  xcelerator: "Siemens Xcelerator",
  tracxn: "Tracxn",
};

// The facts a result row shows, in reading order; the export writes every one of them.
export const ANSWER_FACTS = [
  ["hq", "HQ"],
  ["founded", "Founded"],
  ["stage", "Stage"],
  ["employees", "Employees"],
  ["funding", "Funding"],
  ["partnership", "Partnership sought"],
  ["siemens_functions", "Siemens functions"],
];
