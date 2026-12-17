import { act, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppProvider } from "../state.jsx";
import { findShadowRole } from "../test/shadow.js";
import { SCORING_IN_RAIL, SCORING_ON_PROFILE } from "./profile/sections.js";

/**
 * PROF-01 / PROF-04 — profile header and navigation.
 *
 * The pipeline ribbon and the tab bar are gone; the section rail is the page's whole navigation.
 * jsdom does not do layout, so "is it actually stuck to the top" is a visual-regression concern
 * (contract row X-06) rather than something this layer can honestly assert. What it CAN verify is
 * that navigation exists as a landmark, that switching a group switches what is rendered, and
 * that the two removed pieces of chrome are really gone rather than merely hidden.
 */
const RUN = {
  found: true,
  company: "Phena",
  source: "web",
  summary: "Industrial computer vision for manufacturing quality control.",
  profile: { company_name: "Phena", founded_year: "2026", employees_count: "2-10", funding: "" },
  profile_sources: { founded_year: { origin: "web", url: "https://www.cbinsights.com/company/phena" } },
  score: { final_score: 37.5, dimensions: {}, route_scorecards: {}, missing_evidence: [], red_flags: [] },
  routing: { pillar: "Connect", secondary: [] },
  fit: { matches: [] },
  facts: [],
  verification: { claims: [], red_flags: [] },
  trend: {},
  deep_profile: { founders: [], advisors: [], programs: [], employees: "2-10", reference_customers: [] },
};

vi.mock("../api.js", () => ({
  api: {
    departments: vi.fn(async () => ({departments:[{id:"di",label:"Digital Industries",interests:["automation"],demo:true}]})),
    runDepartments: vi.fn(async () => ({company:"x", department_id:null, legacy:true, departments:[{id:"di",label:"Digital Industries",demo:true,run_id:null,current:false}]})),
    assessDepartment: vi.fn(async () => ({})),
    assessRun: vi.fn(async () => ({score:{status:"unavailable"},department_fit:{status:"unavailable",message:"Assessment unavailable"}})),
    run: vi.fn(async () => RUN),
    job: vi.fn(),
    runBusinessFlow: vi.fn(async () => ({ status: "ok", steps: [] })),
    runSiemensFit: vi.fn(() => new Promise(() => {})),
    myCanvas: vi.fn(async () => ({ items: [] })),
    runLookup: vi.fn(async () => ({})),
    startJobs: vi.fn(async (body) => ({ jobs: body.names.map((n, i) => ({ id: `job-${i}`, kind: "evaluate", query: n, status: "queued", depth: body.depth })) })),
    evaluate: vi.fn(async () => RUN),
    audit: vi.fn(async () => ({ overrides: [] })),
    ask: vi.fn(async () => ({ answer: "", evidence: [] })),
  },
  evaluateStream: vi.fn(async () => RUN),
}));

async function renderProfile(path = "/startup/1") {
  const { default: Profile } = await import("./Profile.jsx");
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppProvider>
        <Routes>
          <Route path="/startup/:id" element={<Profile />} />
        </Routes>
      </AppProvider>
    </MemoryRouter>,
  );
}

// The what-if weighting persists to localStorage, so without this one test's weighting leaks into
// the next and the failures point at the wrong place.
beforeEach(() => localStorage.clear());

describe("Profile", () => {
  it("navigates from the rail, with exactly one group open", async () => {
    await renderProfile();
    const rail = await screen.findByRole("navigation", { name: "Profile navigation" });
    const expanded = within(rail).getAllByRole("button")
      .filter((b) => b.getAttribute("aria-expanded") === "true");
    expect(expanded).toHaveLength(1);
    expect(expanded[0]).toHaveAccessibleName("Profile");
  });

  it("no longer stacks a pipeline ribbon and a tab bar above the content", async () => {
    // The ribbon rendered all seven steps as done on every finished run, so it reported nothing a
    // reader could act on while costing sticky height on every profile. Two navigation systems for
    // one page was the other half of the problem.
    const { container } = await renderProfile();
    await screen.findByRole("navigation", { name: "Profile navigation" });
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(container.querySelector(".ribbon")).toBeNull();
  });

  it("gives the open group's content a region a reader can jump to", async () => {
    await renderProfile();
    expect(await screen.findByRole("region", { name: "Profile" })).toBeInTheDocument();
  });

  it("shows a web-sourced field with its provenance link (PROF-02, X-01)", async () => {
    await renderProfile();
    // The badge's visible text is "web", but its accessible name is field-specific — see UI-01 —
    // so query by that name, exactly what a screen reader exposes.
    const link = await screen.findByRole("link", { name: /^web — founded year source$/i });
    expect(link).toHaveAttribute("href", "https://www.cbinsights.com/company/phena");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noreferrer"));
    // WCAG 2.5.3 Label in Name: the visible label ("web") must still be a prefix of the name.
    expect(link).toHaveTextContent("web");
  });

  it("shows a provenance badge on the Employees metric when profile_sources.employees_count is populated (UI-06, PROF-02, X-01)", async () => {
    const { api } = await import("../api.js");
    api.run.mockResolvedValueOnce({
      ...RUN,
      profile_sources: {
        ...RUN.profile_sources,
        employees_count: { origin: "web", url: "https://www.linkedin.com/company/phena/people" },
      },
    });
    await renderProfile();
    const metric = (await screen.findByText("Employees")).closest(".metric");
    const link = within(metric).getByRole("link", { name: /^web — employees source$/i });
    expect(link).toHaveAttribute("href", "https://www.linkedin.com/company/phena/people");
  });

  it("gives the Employees and Founded provenance badges distinguishable accessible names (UI-01, X-01, X-04)", async () => {
    // Regression for UI-01: before the fix both badges' accessible name was the literal string
    // "web", so a screen-reader user tabbing the metric row heard "web", "web" with no way to
    // tell which figure each one backs. Both sources populated in one render is the point —
    // a test that only checked one badge would still pass with both named "web".
    const { api } = await import("../api.js");
    api.run.mockResolvedValueOnce({
      ...RUN,
      profile_sources: {
        founded_year: { origin: "web", url: "https://www.cbinsights.com/company/phena" },
        employees_count: { origin: "web", url: "https://www.linkedin.com/company/phena/people" },
      },
    });
    await renderProfile();
    const employeesLink = await screen.findByRole("link", { name: /^web — employees source$/i });
    const foundedLink = screen.getByRole("link", { name: /^web — founded year source$/i });
    expect(employeesLink).not.toBe(foundedLink);
    expect(employeesLink).toHaveAttribute("href", "https://www.linkedin.com/company/phena/people");
    expect(foundedLink).toHaveAttribute("href", "https://www.cbinsights.com/company/phena");
    // Visible text is identical on purpose — only the accessible name disambiguates them.
    expect(employeesLink).toHaveTextContent("web");
    expect(foundedLink).toHaveTextContent("web");
  });

  it("marks a model-recalled value unverified rather than web-sourced", async () => {
    // core/profile.py's _recall_* passes fill a field from model knowledge when the database and
    // every web pass came back empty. Nothing evidences that value, so it must never wear the
    // "web" chip — that chip is a claim that a page was actually read, and here none was.
    const { api } = await import("../api.js");
    api.run.mockResolvedValueOnce({
      ...RUN,
      profile: { ...RUN.profile, linkedin_url: "https://www.linkedin.com/company/phena/" },
      profile_sources: { linkedin_url: { origin: "llm", url: "" } },
    });
    await renderProfile();
    expect(await screen.findByText("unverified")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^web — LinkedIn URL source$/i }))
      .not.toBeInTheDocument();
  });

  it("keeps the Siemens relationship and the web-sourced caveat out of the header", async () => {
    // The product owner took both badges out of the head: every figure carries its own provenance
    // chip, and the Siemens relationship is a Key facts row.
    const { api } = await import("../api.js");
    const pilot = { unit: "Siemens Mobility", type: "pilot", year: "2024", source_url: "https://news.example/a" };
    api.run.mockResolvedValueOnce({ ...RUN, deep_profile: { ...RUN.deep_profile, siemens_engagements: [pilot] } });
    await renderProfile();
    await railLoaded();
    const head = document.querySelector(".profile-head");
    expect(head).not.toHaveTextContent("Works with Siemens");
    expect(head).not.toHaveTextContent(/Web-sourced/);
  });

  it("shows no provenance badge on the Employees metric when no source was recorded (UI-06)", async () => {
    // RUN.profile_sources only carries founded_year — employees_count came straight from the DB
    // (or wasn't backfilled), so asserting a web source there would claim evidence that isn't there.
    await renderProfile();
    const metric = (await screen.findByText("Employees")).closest(".metric");
    expect(within(metric).queryByRole("link")).not.toBeInTheDocument();
  });

  it("renders an unevidenced field as an em dash rather than a guess (X-02)", async () => {
    await renderProfile();
    // RUN has funding: "" — the UI must show absence, never substitute a plausible number.
    const funding = (await screen.findAllByText(/^—$/)).length;
    expect(funding).toBeGreaterThan(0);
  });

});

/**
 * PROF-14 — the browser-local what-if weighting.
 *
 * The risk this feature carries is that a re-weighted number gets mistaken for the evaluation
 * result, so the assertions below are as much about what does NOT change (the stored score, on
 * every other surface) as about what does.
 */
const SCORED_RUN = {
  ...RUN,
  score: {
    ...RUN.score,
    final_score: 40.0,
    raw_score: 64.0,
    data_completeness: 0.25,
    data_confidence: 0.62,
    dimensions: { traction: 60, siemens_fit: 70, product: 80, market: 50, founder: 55, ecosystem: 65 },
  },
};

const railLoaded = () => screen.findByRole("navigation", { name: "Profile navigation" });

async function openScoringTab() {
  fireEvent.click(await screen.findByRole("button", { name: /^scoring & fit$/i }));
}

// Scoring & Fit is the advanced evaluation's and off the profile for now (SCORING_ON_PROFILE); these
// run again the moment it is switched back on.
describe.skipIf(!SCORING_IN_RAIL)("Evidence-based scoring views", () => {
  it("returns to the Scoring & Fit page, not a popup, after visiting another view", async () => {
    // The reported bug: exploring a route wrote ?pillar= into the address bar, and coming back to
    // Scoring & Fit from Market & Risk read it as a shared link and reopened Siemens Fit.
    const { api } = await import("../api.js");
    api.run.mockResolvedValueOnce(SCORED_RUN);
    await renderProfile(); await railLoaded(); await openScoringTab();
    fireEvent.click(screen.getByRole("button", { name: "Open Siemens Fit details" }));
    fireEvent.click(screen.getByRole("button", { name: /^Connect:/ }));         // explores a route
    fireEvent(document.querySelector("ix-modal"), new CustomEvent("dialogDismiss"));
    expect(document.querySelector("ix-modal")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^market & risk$/i }));
    await openScoringTab();
    expect(await screen.findByRole("button", { name: "Open Siemens Fit details" })).toBeInTheDocument();
    expect(document.querySelector("ix-modal")).toBeNull();
  });

  it("compares the three routes as selectable controls in a fixed order", async () => {
    const { api } = await import("../api.js");
    api.run.mockResolvedValueOnce(SCORED_RUN);
    await renderProfile(); await railLoaded(); await openScoringTab();
    expect(screen.queryByText(/what-if weights/i)).toBeNull();
    // The routes are in the Siemens Fit popup, which opens on request.
    fireEvent.click(screen.getByRole("button", { name: "Open Siemens Fit details" }));
    const group = screen.getByRole("group", { name: "Compare and explore partnership routes" });
    const choices = within(group).getAllByRole("button");
    expect(choices.map((b) => b.id)).toEqual(["fit-choice-Empower", "fit-choice-Connect", "fit-choice-Collaborate"]);
    expect(choices[0]).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(choices[2]);
    expect(choices[2]).toHaveAttribute("aria-pressed", "true");
    expect(choices[0]).toHaveAttribute("aria-pressed", "false");
  });
});

/* Scoring is the advanced evaluation's. While it is off the profile, nothing on the page may read
   as a verdict — not a view, not a pill in the header, not a department recommendation — even
   though the stored run still carries the assessment. */
describe.skipIf(SCORING_ON_PROFILE)("Profile without scoring", () => {
  const SCORED_HEADER_RUN = { ...RUN,
    routing: { pillar: "Connect", secondary: ["Empower"], sfs_relevant: true, portfolio_stance: { competes: true, note: "Overlaps a Siemens product" } },
    departments: { recommended: true }, department: { label: "Digital Industries" } };

  it("offers Scoring & Fit in the rail, between Profile and Market & Risk", async () => {
    await renderProfile();
    const rail = await railLoaded();
    const groups = within(rail).getAllByRole("button").filter((b) => b.hasAttribute("aria-expanded")).map((b) => b.textContent.trim());
    expect(groups.slice(0, 3)).toEqual(["Profile", "Scoring & Fit", "Market & Risk"]);
  });

  it("opens Scoring & Fit from its permalink", async () => {
    await renderProfile("/startup/1?tab=Scoring+%26+Fit");
    expect(await screen.findByRole("region", { name: "Scoring & Fit" })).toBeInTheDocument();
  });

  it("shows the old key facts in the header, by the name, and not the Siemens relationship", async () => {
    const { api } = await import("../api.js");
    api.run.mockResolvedValueOnce({ ...RUN, profile: { ...RUN.profile, website: "https://phena.ai", "Business model": "B2B SaaS",
      linkedin_url: "https://www.linkedin.com/company/phena" },
      profile_sources: { linkedin_url: { origin: "llm" } } });
    await renderProfile(); await railLoaded();
    const head = document.querySelector(".profile-head");
    expect(within(head).getByRole("link", { name: /phena\.ai/ })).toHaveAttribute("href", "https://phena.ai");
    expect(within(head).getByRole("link", { name: /LinkedIn/ })).toHaveAttribute("href", "https://www.linkedin.com/company/phena");
    expect(within(head).getByText("unverified")).toBeInTheDocument();          // a recalled URL keeps its label
    expect(head).toHaveTextContent("B2B SaaS");
    expect(head).not.toHaveTextContent(/Relation with Siemens/);
  });

  it("keeps the route verdict, SFS flag and department recommendation out of the header", async () => {
    const { api } = await import("../api.js");
    api.run.mockResolvedValueOnce(SCORED_HEADER_RUN);
    await renderProfile(); await railLoaded();
    const head = document.querySelector(".profile-head");
    expect(head.querySelector(".pill")).toBeNull();
    expect(head).not.toHaveTextContent(/Connect|Empower|Competes|SFS relevant|Best fit/);
  });
});

const RUN_WITH_FACTS = {
  ...RUN,
  profile: { ...RUN.profile, hq: "Istanbul, Turkey", funding: "EUR 2.4M seed" },
};

describe("Profile — headline facts", () => {
  const metric = (label) =>
    screen.getByText(label, { selector: ".metric .k" }).closest(".metric");

  async function renderWithFacts() {
    const { api } = await import("../api.js");
    api.run.mockResolvedValueOnce(RUN_WITH_FACTS);
    await renderProfile();
    await railLoaded();
  }

  it("shows funding and location as metric tiles", async () => {
    await renderWithFacts();
    expect(metric("Funding")).toHaveTextContent("EUR 2.4M seed");
    expect(metric("Location")).toHaveTextContent("Istanbul, Turkey");
  });

  it("no longer spends a tile on completeness or the trend label", async () => {
    await renderWithFacts();
    expect(screen.queryByText("Completeness", { selector: ".metric .k" })).not.toBeInTheDocument();
    expect(screen.queryByText("Market signal", { selector: ".metric .k" })).not.toBeInTheDocument();
  });

  it("keeps the header to what the company is: no score, no confidence, no model name", async () => {
    await renderWithFacts();
    const head = document.querySelector(".profile-head");
    expect(head).not.toHaveTextContent(/Score|Confidence/);
    expect(head).not.toHaveTextContent(/gpt|gemini|openai/i);
    // One line of facts, and none the tiles below already carry: not the funding, and not the
    // location, which the Location tile shows with its provenance.
    expect(document.querySelector(".ph-facts")).not.toHaveTextContent("Istanbul");
    expect(metric("Location")).toHaveTextContent("Istanbul");
    expect(document.querySelector(".ph-facts")).not.toHaveTextContent("2.4M");
  });

  it("shows an em dash rather than an empty tile when a fact is missing", async () => {
    await renderProfile();          // base RUN has no hq and blank funding
    await railLoaded();
    expect(metric("Funding")).toHaveTextContent("—");
    expect(metric("Location")).toHaveTextContent("—");
  });
});

/**
 * Progressive render.
 *
 * A fresh evaluation takes a minute or two and all of it used to arrive at once, so the page held
 * a skeleton until routing finished even though the profile had been ready for most of that time.
 * Measured on a real run: the profile now reaches the browser at 27s of 63s.
 *
 * What these pin is the honesty of the half-rendered state. A page showing a company with an empty
 * pillar pill and a score of 0 would be reporting a verdict the engine has not reached — worse
 * than the skeleton it replaced.
 */
async function renderStreaming(script) {
  const { api } = await import("../api.js");
  const partial = {found: true, streaming: true};
  for (const [section, data] of script) Object.assign(partial, section === "identity" || section === "profile" ? data : {[section]: data});
  const job = {id: "progress-job", kind: "evaluate", query: "Phena", status: "running", partial};
  sessionStorage.setItem("research-jobs:local", JSON.stringify([job]));
  api.job.mockResolvedValue(job);
  const { default: Profile } = await import("./Profile.jsx");
  render(<MemoryRouter initialEntries={["/startup/new?name=Phena&job=progress-job"]}>
    <AppProvider><Routes><Route path="/startup/:id" element={<Profile />} /></Routes></AppProvider>
  </MemoryRouter>);
  await waitFor(() => expect(api.job).toHaveBeenCalled());
  if (partial.profile) await screen.findByRole("heading", {name: /Phena/});

}

const IDENTITY = ["identity", { company: "Phena", source: "web" }];
const PROFILE = ["profile", {
  profile: { company_name: "Phena", hq: "Istanbul, Turkey" },
  profile_sources: {},
  deep_profile: {},
}];

describe("Profile — progressive render", () => {
  it("says the run is queued, and where, while other evaluations hold every slot", async () => {
    await renderStreaming([["queue", { position: 2 }]]);
    expect(await screen.findByRole("status")).toHaveTextContent(/Queued: Phena is number 2 in line/);
  });

  it("stops saying queued once the run has started", async () => {
    await renderStreaming([["queue", { position: 0 }]]);
    const status = await screen.findByRole("status");
    // A basic search (what every home search is): it says the profile opens once the company is found.
    expect(status).toHaveTextContent(/Finding Phena\. The profile opens as soon as the company is found/);
    expect(status).not.toHaveTextContent(/Queued/);
  });

  it("holds the skeleton until there is a profile to read", async () => {
    // The company being resolved is not yet something worth showing: a page of em dashes for the
    // seconds before enrichment finishes is worse than the skeleton.
    await renderStreaming([IDENTITY]);
    expect(document.querySelector(".skel")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Profile navigation" })).not.toBeInTheDocument();
  });

  it("renders the profile while the rest of the run is still going", async () => {
    await renderStreaming([IDENTITY, PROFILE]);
    expect(document.querySelector(".skel")).not.toBeInTheDocument();
    expect(await screen.findByRole("navigation", { name: "Profile navigation" })).toBeInTheDocument();
    expect(screen.getByText("Istanbul, Turkey", { selector: ".metric .v" })).toBeInTheDocument();
  });

  it("names the company in the header, rather than heading the page with a blank", async () => {
    // Regression: `identity` was merged under its own key instead of spread, so `res.company` was
    // undefined and the <h1> rendered empty for the whole run.
    await renderStreaming([IDENTITY, PROFILE]);
    expect(document.querySelector(".ph-title").textContent).toContain("Phena");
  });

  it.skipIf(SCORING_ON_PROFILE)("does not say it is assessing a score the profile will not show", async () => {
    await renderStreaming([IDENTITY, PROFILE]);
    expect(document.querySelector(".ph-titleline")).not.toHaveTextContent(/assessing/i);
  });

  it.skipIf(!SCORING_ON_PROFILE)("shows no pillar and no score until routing has actually run", async () => {
    await renderStreaming([IDENTITY, PROFILE]);
    // An empty pill reads as a verdict of nothing; a score of 0 reads as a bad company.
    expect(document.querySelector(".ph-titleline .pill")).toBeNull();
    expect(document.querySelector(".ph-titleline")).toHaveTextContent(/assessing/i);
    expect(document.querySelector(".profile-head")).not.toHaveTextContent(/Score 0/);
  });

  it("says a view is still running rather than showing its empty state", async () => {
    // "No competitors found" and "we have not looked yet" are opposite readings, and while the
    // run streams the second one is the true one.
    await renderStreaming([IDENTITY, PROFILE]);
    fireEvent.click(screen.getByRole("button", { name: /^market & risk$/i }));
    expect(screen.getByText(/Market analysis is still running/i)).toBeInTheDocument();
    expect(screen.queryByText(/No market analysis/i)).not.toBeInTheDocument();
  });

  it.skipIf(!SCORING_ON_PROFILE)("fills a view in once its branch reports", async () => {
    await renderStreaming([IDENTITY, PROFILE,
      ["score", { final_score: 40, dimensions: {}, route_scorecards: [] }],
      ["routing", { pillar: "Empower", secondary: [] }]]);
    expect(document.querySelector(".ph-titleline")).not.toHaveTextContent(/assessing/i);
    expect(document.querySelector(".ph-titleline .pill").textContent).toBe("Empower");
  });
});

describe("basic and advanced search", () => {
  const BASIC = { found: true, depth: "basic", company: "Phena", source: "web",
    summary: "Industrial computer vision for manufacturing quality control, sold to automotive suppliers and their plants across Europe, with a camera kit and a cloud dashboard that flags defects before parts leave the line.",
    profile: { company_name: "Phena" }, profile_sources: {}, facts: [], deep_profile: { founders: [], programs: [] } };

  it("offers the advanced search where a basic run has no score or market", async () => {
    const { api } = await import("../api.js");
    api.run.mockResolvedValueOnce(BASIC);
    await renderProfile("/startup/1?tab=Scoring%20%26%20Fit");
    const placeholder = (await screen.findByRole("heading", { name: "Scoring & Fit needs an advanced search" })).closest("section");
    fireEvent.click(within(placeholder).getByRole("button", { name: "Run advanced search" }));
    await waitFor(() => expect(api.startJobs).toHaveBeenCalled());
    expect(api.startJobs.mock.calls.at(-1)[0]).toEqual(expect.objectContaining({ names: ["Phena"], depth: "advanced" }));
  });

  it("runs it from under the rail, shows its progress over the basic profile, then opens the result", async () => {
    const { api } = await import("../api.js");
    api.run.mockResolvedValueOnce(BASIC);
    let reply = { id: "job-0", kind: "evaluate", query: "Phena", status: "running", depth: "advanced",
      partial: { found: true, streaming: true, summary: "x", profile_researching: false, verification: {}, fit: {} } };
    api.job.mockImplementation(async () => reply);
    try {
      await renderProfile("/startup/1");
      const column = (await screen.findByRole("navigation", { name: "Profile navigation" })).parentElement;
      fireEvent.click(within(column).getByRole("button", { name: "Run advanced search" }));
      await waitFor(() => expect(api.startJobs.mock.calls.at(-1)[0]).toEqual(expect.objectContaining({ depth: "advanced" })));
      // Three of the nine steps have landed: research, the claim checks and the tool match.
      const bar = await within(column).findByRole("progressbar", { name: "Advanced search progress" }, { timeout: 4000 });
      await waitFor(() => expect(bar).toHaveAttribute("aria-valuenow", "33"), { timeout: 4000 });
      expect(within(column).getByRole("status")).toHaveTextContent("Step 4 of 9");
      const log = within(within(column).getByRole("list", { name: "What the agents are doing" })).getAllByRole("listitem");
      expect(log.at(-1)).toHaveTextContent("Analysing the market: trend, size and competitors… (in progress)");
      expect(screen.getByRole("heading", { level: 1, name: "Phena" })).toBeInTheDocument();      // the basic profile stays
      api.run.mockResolvedValueOnce({ ...RUN, company: "Phena", run_id: 2 });
      reply = { ...reply, status: "complete", partial: null, result: { run_id: 2 } };
      await waitFor(() => expect(api.run).toHaveBeenLastCalledWith(2), { timeout: 4000 });
    } finally {
      api.job.mockReset();
    }
  });

  it("asks for the advanced search in Market & Risk too, and shows the whole summary with no More", async () => {
    const { api } = await import("../api.js");
    api.run.mockResolvedValueOnce(BASIC);
    await renderProfile("/startup/1?tab=Market%20%26%20Risk");
    expect(await screen.findByRole("heading", { name: "Market & Risk needs an advanced search" })).toBeInTheDocument();
    expect(screen.getByText(/flags defects before parts leave the line\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(More|Less|Show summary)$/ })).toBeNull();
  });

  it("keeps the profile and the charts Zorro drew on screen while it is being refreshed", async () => {
    // The refreshed run has no id until it finishes, and the canvas was read through a run's id:
    // it came up empty for the whole refresh, as if the charts had to be asked for again. And the
    // page itself went to a loading skeleton for as long as the company took to find again.
    const { api } = await import("../api.js");
    const chart = { id: 3, type: "table", title: "Funding by year", unit: "", columns: ["Year", "USD"], rows: [["2025", "1.2bn"]],
      sources: [{ title: "Source", url: "https://s.test" }] };
    api.run.mockResolvedValueOnce({ ...BASIC, run_id: 1 });
    api.myCanvas.mockImplementation(async (id) => ({ items: id === 1 ? [chart] : [] }));
    let reply = { id: "job-0", kind: "evaluate", query: "Phena", status: "running", depth: "basic", partial: { found: true, streaming: true } };
    api.job.mockImplementation(async () => reply);
    const chartHeading = () => screen.findByRole("heading", { name: /Funding by year/ }, { timeout: 4000 });
    try {
      await renderProfile("/startup/1");
      await screen.findByRole("navigation", { name: "Profile navigation" });
      expect(await chartHeading()).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Refresh data/ }));
      await waitFor(() => expect(api.startJobs.mock.calls.at(-1)[0]).toEqual(expect.objectContaining({ refresh: true })));
      // The company is still being found again: the profile and its canvas stay, and say so.
      expect(await screen.findByRole("button", { name: /Refreshing…/ }, { timeout: 4000 })).toBeDisabled();
      await waitFor(() => expect(api.job).toHaveBeenCalled(), { timeout: 4000 });
      expect(document.querySelector(".skel")).toBeNull();
      expect(screen.getByRole("heading", { level: 1, name: "Phena" })).toBeInTheDocument();
      expect(screen.getByText(/flags defects before parts leave the line\./)).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: /Funding by year/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Run advanced search" })).toBeDisabled();
      // The refreshed profile arrives and takes its place, with no run of its own yet: the chart stays.
      reply = { ...reply, partial: { found: true, streaming: true, company: "Phena", summary: "Refreshed summary.",
        profile: { company_name: "Phena" }, profile_sources: {}, deep_profile: {} } };
      expect(await screen.findByText("Refreshed summary.", {}, { timeout: 4000 })).toBeInTheDocument();
      expect(await chartHeading()).toBeInTheDocument();
      expect(api.myCanvas.mock.calls.every(([id]) => id === 1)).toBe(true);
    } finally {
      api.job.mockReset();
      api.myCanvas.mockImplementation(async () => ({ items: [] }));
    }
  });
});

