/* A finished answer to "How many startups in quantum have Siemens in collaboration or Siemens as
   customer", in the shape the backend stores (ask-contract v2). Shared by the answer's component
   tests; the Playwright journey keeps its own copy, since it runs outside the bundle. */

export const QUESTION = "How many startups in quantum have Siemens in collaboration or Siemens as customer?";

export const QANT = { id: "rec:q-ant", name: "Q.ANT", website: "https://qant.com", sources: ["applications", "xcelerator"],
  membership: "core", quote: "We build photonic quantum computing chips for industrial workloads.", run_id: 12,
  facts: { hq: { value: "Stuttgart, Germany", source: "glassdollar_profile" }, founded: { value: "2018", source: "application" },
    stage: { value: "Growth", source: "application" } },
  relationships: [
    { kind: "siemens_engagement", label: "Works with Siemens", level: "sourced", detail: "Pilot with Siemens Digital Industries (2024)",
      source: "evaluation", url: "https://example.com/qant-siemens-pilot" },
    { kind: "xcelerator_partner", label: "Siemens Xcelerator partner", level: "siemens_record", source: "xcelerator", url: "" },
  ] };
export const QUBIT = { id: "rec:qubitline", name: "Qubitline", website: "", sources: ["applications"], membership: "mentions",
  quote: "Our scheduler can also target quantum annealers.", run_id: null,
  facts: { hq: { value: "Paris, France", source: "application" }, founded: { value: "2021", source: "application" } },
  relationships: [
    { kind: "siemens_customer", label: "Siemens is a customer", level: "self_reported", detail: "Reference customers: Siemens",
      source: "application", url: "" },
  ] };
export const KIPU = { id: "rec:kipu", name: "Kipu Quantum", website: "https://kipu-quantum.com", sources: ["evaluated"],
  membership: "core", quote: "Kipu develops quantum algorithms for optimisation in manufacturing.", run_id: 31,
  facts: { hq: { value: "Karlsruhe, Germany", source: "evaluation" }, founded: { value: "2019", source: "evaluation" } },
  relationships: [
    { kind: "siemens_customer", label: "Siemens is a customer", level: "sourced", detail: "Case study with Siemens",
      source: "evaluation", url: "https://example.com/kipu-siemens" },
  ] };

export const PLAN = { intent: "count", topic: "quantum computing", topic_terms: ["quantum"], company: "",
  filters: { countries: [], stages: [], partnership: [], siemens_functions: [], founded_from: null, founded_to: null,
    min_employees: null, max_employees: null },
  relationships: ["siemens_engagement", "siemens_programme", "xcelerator_partner", "siemens_customer"], relationship_match: "any",
  restated: "Quantum startups that work with Siemens or have Siemens as a customer", method: "llm",
  understanding: {
    assumptions: ["'Collaboration' read as: works with Siemens (pilot, partner, joint project), a Siemens programme, or a Siemens Xcelerator partner."],
    ambiguities: [{ id: "relationship_scope", question: "Count applications to Siemens as collaboration?", options: ["No", "Yes"] }],
  } };

export const MARKET_COMPANIES = Array.from({ length: 11 }, (_, i) => ({ id: `mkt:${i + 1}`, name: `Quantum Market ${i + 1}`,
  website: "", description: `Quantum software company number ${i + 1}.`, facts: {}, source: "tracxn", relationships: [] }));

export const MARKET = { provider: "tracxn", status: "used", total: 312, total_label: "Tracxn's figure", total_scope: "unfiltered",
  companies: MARKET_COMPANIES, query: { tool: "search_companies", arguments: {}, unmapped: ["relationships"] } };

export const VIEWS = [
  { id: "headline", type: "stat", title: "Quantum startups with a Siemens relationship", value: 3, unit: "startups",
    parts: [{ label: "Core", value: 2 }, { label: "Mentions it", value: 1 }],
    secondary: { label: "Quantum startups in the market (Tracxn)", value: 312, scope: "unfiltered" } },
  { id: "relationship_by_level", type: "stacked_bar", title: "How each startup is linked to Siemens",
    series: [{ key: "sourced", label: "Sourced" }, { key: "siemens_record", label: "Siemens record" },
      { key: "database", label: "Database" }, { key: "self_reported", label: "Self-reported" }, { key: "internal", label: "Our evaluation" }],
    data: [{ label: "Siemens is a customer", values: { sourced: 1, self_reported: 1 }, ids: ["rec:kipu", "rec:qubitline"] },
      { label: "Works with Siemens", values: { sourced: 1 }, ids: ["rec:q-ant"] },
      { label: "Siemens Xcelerator partner", values: { siemens_record: 1 }, ids: ["rec:q-ant"] }] },
  { id: "by_country", type: "bar", title: "Where they are",
    data: [{ label: "Germany", value: 2, ids: ["rec:q-ant", "rec:kipu"] }, { label: "France", value: 1, ids: ["rec:qubitline"] }] },
  { id: "by_founded", type: "column", title: "When they were founded",
    data: [{ label: "2015–2019", value: 2, ids: ["rec:q-ant", "rec:kipu"] }, { label: "2020–2024", value: 1, ids: ["rec:qubitline"] }] },
  { id: "siemens_vs_market", type: "compare", title: "Siemens' view of the market",
    data: [{ label: "In Siemens' records", value: 3 }, { label: "In the market (Tracxn)", value: 312 }], scope: "unfiltered" },
  { id: "records", type: "table", title: "The startups behind the number" },
];

export const SIEMENS = { total: 3, core: 2, mentions: 1, checked: 74, method: "semantic", records: [QANT, KIPU, QUBIT],
  breakdowns: {} };

export const ANSWER = { kind: "answer", question: QUESTION, intent: "count", plan: PLAN,
  headline: "Siemens' records: 3 startups (2 core, 1 mention it) · Market (Tracxn): 312",
  siemens: SIEMENS, market: MARKET, views: VIEWS,
  narrative: { text: "Three quantum startups in Siemens' records have a Siemens link; two of them are sourced on the web.", dropped: 0, method: "llm" },
  agents: [
    { role: "interpreter", label: "Understood the question", status: "done", ms: 820, summary: "Count, topic quantum computing, any of four links" },
    { role: "siemens_records", label: "Counted Siemens' records", status: "done", ms: 140, summary: "3 of 74 records matched" },
    { role: "market", label: "Asked the market (Tracxn)", status: "done", ms: 2300, summary: "312 companies, not filtered by Siemens relationship" },
    { role: "analyst", label: "Chose the charts and wrote the summary", status: "done", ms: 1100, summary: "4 charts, 2 sentences" },
  ],
  notes: ["Tracxn could not filter by Siemens relationship, so its 312 covers every quantum startup it tracks."],
  sources: [], narrowed: null };
