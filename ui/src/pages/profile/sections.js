/* Every navigable place on the profile, in reading order — the single source of truth.
 *
 * The rail, the scroll-spy, the view switch and the tests all read this list. Nothing else may
 * hold a copy: an id repeated in a component and again in a test is how a table of contents
 * starts pointing at sections that no longer exist.
 *
 * A view's `id` is also its `?tab=` value. Those strings are deliberately the ones the old tab bar
 * used, so permalinks a reviewer has already shared still open the right place — the navigation
 * changed, the addresses did not.
 *
 * `label` matches each panel's own heading. A rail that renames the thing it links to makes the
 * reader do a translation on every glance.
 *
 * Declaring a section here does not make it appear: the rail lists only the sections actually on
 * the page (see useScrollSpy's `presentIds`), so a run with no market landscape simply has no
 * Competitors entry rather than an anchor pointing at nothing.
 */
/* Scoring belongs to the advanced evaluation, not to the profile a basic search returns. Until
 * that search exists the profile shows none of it: no Scoring & Fit view, no route verdict in the
 * header, no "x of 5 in the Market score" notes. The run still carries the assessment and the
 * Scoring & Fit view still exists; this is the one switch that puts them back.
 */
export const SCORING_ON_PROFILE = false;

/* The Scoring & Fit VIEW, though, is in the rail — between Profile and Market & Risk — so the
 * assessment is one click away; the profile's own view stays free of it (SCORING_ON_PROFILE). */
export const SCORING_IN_RAIL = true;

const ALL_VIEWS = [
  {
    id: "Overview",
    label: "Profile",
    // What the company is: figures and business side by side, then the team and its ecosystem, then
    // news about the company. The score is Scoring & Fit's alone (its own view, below). The one-line
    // summary and the old key facts (website, LinkedIn, Crunchbase, business model, group) are the
    // header's.
    sections: [
      // Siemens Fit is the one part of Scoring & Fit a basic search also runs (core/pipeline.py),
      // first in the top row, left of the figures.
      { id: "profile-siemens-fit", label: "Siemens Fit" },
      { id: "profile-key-metrics", label: "Key metrics" },
      { id: "profile-how-it-works", label: "How this startup works" },
      { id: "profile-team-ecosystem", label: "Team & ecosystem" },
      { id: "profile-company-signals", label: "Company signals" },
      { id: "profile-zorro-canvas", label: "Zorro canvas" },
    ],
  },
  {
    id: "Scoring & Fit",
    label: "Scoring & Fit",
    sections: [
      // scoring-decision and scoring-department now live inside the summary, and scoring-breakdown
      // and scoring-sfs inside the SFS section, as plain anchors — so links shared before the
      // redesign still land on the page (the model-score diagnostics they pointed at are gone).
      { id: "scoring-summary", label: "Recommendation" },
      { id: "scoring-routes", label: "Siemens Fit" },
      { id: "scoring-traction", label: "Traction" },
      { id: "scoring-team", label: "Team & Ecosystem" },
      { id: "scoring-market", label: "Market" },
      { id: "scoring-supplementary", label: "SFS financing" },
    ],
  },
  {
    id: "Market & Risk",
    label: "Market & Risk",
    sections: [
      { id: "market-trend", label: "Market trend" },
      { id: "market-size", label: "Market size" },
      { id: "market-competitors", label: "Competitors" },
      { id: "market-peers", label: "Funded peers" },
      // Market momentum (investors, competitors, corporates, governments). It lived on Profile and
      // was its heaviest block while being about the market, not the company; Profile keeps only
      // the signals that name the startup (profile-company-signals).
      { id: "market-recent-signals", label: "Recent signals" },
      { id: "market-signals", label: "Signals & risks" },
    ],
  },
  {
    id: "Evidence",
    label: "Evidence",
    sections: [{ id: "evidence-table", label: "All evidence" }],
  },
];

export const PROFILE_VIEWS = ALL_VIEWS.filter((v) => SCORING_IN_RAIL || v.id !== "Scoring & Fit");

export const DEFAULT_VIEW = PROFILE_VIEWS[0].id;

// id -> label, for the sections themselves. A <section> is a landmark, and a landmark without a
// name is worse than no landmark: a screen-reader user jumping by region hears "region" six times
// in a row. Reading the name from this registry rather than passing it at every call site keeps
// the rail entry and the section it points at spelled identically by construction.
// Read from every view, shown or not: the scoring panels still name their sections when rendered.
const LABELS = Object.fromEntries(
  ALL_VIEWS.flatMap((v) => v.sections.map((s) => [s.id, s.label])),
);

export function sectionLabel(id) {
  return LABELS[id] || "";
}

/** The view a `?tab=` value names, falling back to the first rather than rendering nothing. */
export function viewById(id) {
  return PROFILE_VIEWS.find((v) => v.id === id) || PROFILE_VIEWS[0];
}

// Kept for the Overview, which is the only view whose sections another module needs by name.
export const PROFILE_SECTIONS = PROFILE_VIEWS[0].sections;
export const PROFILE_SECTION_IDS = PROFILE_SECTIONS.map((s) => s.id);
