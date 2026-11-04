import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useParams, useSearchParams } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Scoring & Fit after the redesign (output/ui-review/scoring-fit-ui-plan.md). What is pinned:
 * one recommendation instead of repeated criterion scores, pillar bars on one scale that never
 * override the backend band, a gap drawn as a gap, a pending total that never shows a partial
 * sum, and one keyboard-reachable detail interaction.
 */
vi.mock("../../../api.js", () => ({
  api: { runDepartments: vi.fn(), assessDepartment: vi.fn(), decideRun: vi.fn() },
}));

import { api } from "../../../api.js";
import FitSummary from "./FitSummary.jsx";
import FitComparison from "./FitComparison.jsx";
import TeamPanel from "./TeamPanel.jsx";
import MarketScorePanel from "./MarketScorePanel.jsx";
import DepartmentPanel from "./DepartmentPanel.jsx";

const crit = (rows) => rows.map(([id, label, score, anchor]) => ({ id, label, score, anchor, rationale: `${label} because`,
  evidence: [{ id: "E1", source: "deep_profile.founders[0].name", quote: "Oxolysis scale-up", url: "https://crunchbase.com/x" },
    { id: "E1", source: "summary", quote: "Oxolysis scale-up", url: "https://crunchbase.com/x" }],
  catalog: [{ id: "tool:gproms", name: "gPROMS", url: "https://siemens.test/gproms" }] }));
const EMPOWER = { status: "assessed", total: 9, band: "strong",
  criteria: crit([["tool_fit", "Tool fit", 3, "Tool directly supports a core startup activity"],
    ["benefit_fit", "Benefit fit", 3, "Material benefit"], ["actionability", "Actionability", 3, "Clear tool + next step"]]),
  statement: "gPROMS could help the startup scale Oxolysis by simulating the process.", next_step: "Book a gPROMS session.",
  notes: [], catalog: { name: "siemens_tools", checksum: "abcdef0123456789" } };
const CONNECT = { ...EMPOWER, criteria: crit([["industry_fit", "Industry fit", 3, "Directly targets"],
  ["topic_fit", "Topic fit", 3, "Core match"], ["ecosystem_value", "Ecosystem value", 3, "Clear target"]]),
  statement: "The startup could be relevant to the Xcelerator ecosystem because Oxolysis addresses circularity for chemicals." };
const COLLAB = { status: "assessed", total: 0, band: "no_match", provisional: true, needs: ["automation", "inspection"],
  criteria: crit([["capability_fit", "Capability fit", 0, "Does not provide"], ["need_fit", "Need fit", 0, "Does not address"],
    ["actionability", "Actionability", 0, "No plausible collaboration"]]).map((c) => ({ ...c, catalog: [] })),
  statement: "", next_step: "", notes: [] };
const RUN = {
  company: "Radical Dot", department: { id: "di", label: "Digital Industries", interests: ["automation"], demo: true },
  routing: { version: "pillar-route-v1", status: "assessed", pillar: "Empower",
    reasons: ["Empower is a strong match (9/9).", "Tool fit 3/3: because"], next_steps: ["Book a gPROMS session."], evidence: [] },
  assessment: {
    concepts: { needs_gaps: [{ term: "process scale-up" }], capabilities: [{ term: "chemical recycling" }], use_cases: [{ term: "circular chemicals" }] },
    siemens_fit: { score: 100, winner: "Empower", raw: 9, partial: false, status: "assessed" },
    scales: { pillars: { Empower: { tool_fit: ["No relevant capability", "Broad/indirect relevance", "Clearly relevant",
      "Tool directly supports a core startup activity"] } },
    team_ecosystem: { founder_experience: ["None", "First-time", "Some", "Relevant", "Significant leadership experience", "Serial"] } },
    pillars: { Empower: EMPOWER, Connect: CONNECT, Collaborate: COLLAB },
    weights: { traction: 0.3, siemens_fit: 0.35, team_ecosystem: 0.2, market: 0.15 },
    components: { traction: 65.7, siemens_fit: 100, team_ecosystem: 75, market: null }, total: null,
    team_ecosystem: { status: "assessed", points: 15, score_0_100: 75, band: "Strong",
      criteria: crit([["founder_experience", "Founder experience", 4, "Significant leadership experience"],
        ["domain_expertise", "Domain expertise", 4, "Strong domain expertise"],
        ["external_validation", "External validation", 4, "Well-known accelerator"], ["strategic_network", "Strategic network", 3, "Several partnerships"]]) },
  },
};

function Pillar() { return <p data-testid="pillar">{useSearchParams()[0].get("pillar") || "none"}</p>; }
function Opened() { return <p>opened run {useParams().id}</p>; }
const withRouter = (ui, entry = "/startup/1") => render(<MemoryRouter initialEntries={[entry]}><Routes>
  <Route path="/startup/1" element={<>{ui}<Pillar /></>} /><Route path="/startup/:id" element={<Opened />} /></Routes></MemoryRouter>);

beforeEach(() => { vi.clearAllMocks(); api.runDepartments.mockResolvedValue({ departments: [] }); });

describe("FitSummary", () => {
  it("leads with one recommendation, one opportunity and one next step — no criterion scores", () => {
    withRouter(<FitSummary res={RUN} runId={1} detailed />);
    expect(screen.getByText("Recommended · Empower")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: EMPOWER.statement })).toBeInTheDocument();
    expect(screen.getByText("Book a gPROMS session.")).toBeInTheDocument();
    expect(screen.getByText("Connect is an equally strong alternative in this assessment.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Siemens Fit 100 out of 100" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Total score pending" })).toBeInTheDocument();
    // The four components as tiles; an unscored one says so rather than showing 0.
    const tiles = within(screen.getByRole("list", { name: "Score components" })).getAllByRole("listitem");
    expect(tiles.map((t) => t.textContent)).toEqual([
      "Traction6619.7 of 30 points", "Siemens Fit10035 of 35 points",
      "Team & Ecosystem7515 of 20 points", "Marketnot scoredup to 15 points"]);
    // The route's own reason strings, with their 3/3s, stay only in the audit disclosure.
    const audit = screen.getByText("Route reasoning (audit)").closest("details");
    expect(within(audit).getByText("Tool fit 3/3: because")).toBeInTheDocument();
    expect(screen.getAllByText(/3\/3/).every((el) => audit.contains(el))).toBe(true);
  });
});

describe("FitSummary hero", () => {
  it("states the route's strength and lists the other routes with their scores", () => {
    withRouter(<FitSummary res={RUN} runId={1} />);
    expect(screen.getByText("Recommended · Empower").parentElement).toHaveTextContent("Recommended · Empower9/9 · Strong match");
    const others = within(screen.getByRole("list", { name: "Other routes" })).getAllByRole("listitem");
    expect(others.map((li) => li.textContent)).toEqual(["Connect 9/9 · Strong match", "Collaborate 0/9 · No match"]);
  });

  it("names the department for Collaborate, leads with one sentence and hides catalog ids", () => {
    const collab = { ...COLLAB, total: 7, band: "strong", next_step: "Book a pilot.",
      statement: "Digital Industries could pilot Oxolysis for Predictive Maintenance (need:di-02-3). It fits a second need too." };
    const res = { ...RUN, routing: { ...RUN.routing, pillar: "Collaborate" },
      assessment: { ...RUN.assessment, pillars: { ...RUN.assessment.pillars, Collaborate: collab } } };
    withRouter(<FitSummary res={res} runId={1} />);
    expect(screen.getByText("Recommended · Collaborate")).toBeInTheDocument();
    expect(screen.getByText("7/9 · Strong match · Digital Industries")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Digital Industries could pilot Oxolysis for Predictive Maintenance." }))
      .toBeInTheDocument();
    expect(screen.getByText("It fits a second need too.")).toBeInTheDocument();
    expect(screen.queryByText(/need:di-02-3/)).not.toBeInTheDocument();
  });
});

describe("FitComparison", () => {
  it("shows all three routes on one scale, the tie honestly, and only the backend pick as Recommended", () => {
    withRouter(<FitComparison res={RUN} />);
    const empower = screen.getByRole("button", { name: /^Empower: 100 out of 100, Recommended/ });
    expect(screen.getByRole("button", { name: /^Connect: 100 out of 100, Alternative/ })).toBeInTheDocument();
    const collab = screen.getByRole("button", { name: /^Collaborate: 0 out of 100, No match to current needs, provisional/ });
    expect(empower).toHaveAttribute("aria-pressed", "true");
    expect(collab.querySelector(".ring-value").textContent).toBe("0");   // a scored zero reads 0, not a blank
  });

  it("moves between routes with the arrow keys and records the choice in ?pillar=", () => {
    withRouter(<FitComparison res={RUN} />);
    const empower = screen.getByRole("button", { name: /^Empower/ });
    empower.focus();
    fireEvent.keyDown(empower, { key: "ArrowRight" });
    expect(screen.getByTestId("pillar")).toHaveTextContent("Connect");
    expect(screen.getByRole("button", { name: /^Connect/ })).toHaveFocus();
    expect(screen.getByRole("heading", { name: "Why Siemens could partner with it" })).toBeInTheDocument();
  });

  it("draws a no-match as a labelled gap, not a fabricated connection", () => {
    withRouter(<FitComparison res={RUN} detailed />, "/startup/1?pillar=Collaborate");
    expect(screen.getByRole("heading", { name: "No supported link to the current needs" })).toBeInTheDocument();
    expect(screen.getByText("No specific department use case identified")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "The department: Department needs" })).getByText("inspection")).toBeInTheDocument();
    // Cited needs with no supported link are what it was assessed against, never "matched".
    expect(screen.getByText(/^The needs it was assessed against/)).toBeInTheDocument();
    expect(screen.getByText(/next step needs definition/)).toBeInTheDocument();
  });

  it("keeps exact scores in a row per criterion in Scoring method, with the band the engine chose", () => {
    withRouter(<FitComparison res={RUN} detailed />);
    const method = screen.getByRole("heading", { name: "Scoring method" }).closest("section");
    expect(within(method).getByRole("row", { name: /Tool fit 3\/3 Tool directly supports a core startup activity/ })).toBeInTheDocument();
    expect(within(method).getByRole("img", { name: "Empower total 9 of 9, band Strong" })).toBeInTheDocument();
    expect(screen.getAllByText(/\d\/3/).every((el) => method.contains(el))).toBe(true);
  });

  it("opens one criterion at a time from its cell, against its whole scale, and closes on a second press", async () => {
    const user = userEvent.setup();
    withRouter(<FitComparison res={RUN} />);
    const tool = screen.getByRole("button", { name: /^Tool fit: 3 of 3/ });
    await user.click(tool);
    expect(tool).toHaveAttribute("aria-expanded", "true");
    const region = screen.getByRole("region", { name: "Empower · criterion 1 of 3: Tool fit" });
    expect(within(region).getByText("Does a Siemens tool support something the startup actually does?")).toBeInTheDocument();
    // Every level of the rubric, with the one reached marked; the others are context, not claims.
    const levels = within(region).getAllByRole("listitem").filter((li) => li.closest(".crit-scale"));
    expect(levels.map((li) => li.querySelector(".crit-level").textContent)).toEqual(["3", "2", "1", "0"]);
    expect(levels[0]).toHaveAttribute("aria-current", "true");
    expect(within(region).getByText("Matched Siemens tools")).toBeInTheDocument();
    // Tool fit ends with who at Siemens works on the matched tools, not the startup's evidence.
    expect(within(region).getByRole("heading", { name: "Relevant Siemens Contact" })).toBeInTheDocument();
    expect(within(region).queryByText("Startup evidence")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Benefit fit: 3 of 3/ }));
    const benefit = screen.getByRole("region", { name: "Empower · criterion 2 of 3: Benefit fit" });
    // Two records with the same quote and link are one entry, under a human label.
    expect(within(benefit).getAllByText("Oxolysis scale-up")).toHaveLength(1);
    expect(within(benefit).getByText("Founder background · crunchbase.com")).toBeInTheDocument();
    expect(within(benefit).queryByText("Record path")).toBeNull();     // the audit trail lives under Evidence
    await user.click(screen.getByRole("button", { name: /^Benefit fit: 3 of 3/ }));
    expect(screen.queryByRole("region", { name: /criterion/ })).toBeNull();
  });

  it("opening another route's criterion explores that route; Escape closes and keeps focus on the cell", async () => {
    const user = userEvent.setup();
    // A zero that still names the need it was held against.
    const collab = { ...COLLAB, criteria: COLLAB.criteria.map((c) => (c.id === "need_fit" ? { ...c, catalog: [{ id: "need:automation", name: "automation" }] } : c)) };
    withRouter(<FitComparison res={{ ...RUN, assessment: { ...RUN.assessment, pillars: { ...RUN.assessment.pillars, Collaborate: collab } } }} />);
    const need = screen.getByRole("button", { name: /^Need fit: 0 of 3/ });
    await user.click(need);
    expect(screen.getByTestId("pillar")).toHaveTextContent("Collaborate");
    expect(within(screen.getByRole("region", { name: /Need fit/ })).getByText("Compared against department needs")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: /Need fit/ })).toBeNull();
    expect(need).toHaveFocus();
  });

  it("shows Connect's ecosystem gap as the nearest sellers, not as matches, and keeps them out of the audience", async () => {
    const user = userEvent.setup();
    const seller = (id, name, overlap, differentiator = "") => ({ id: `seller:${id}`, name, url: `https://${id}.test`, overlap, differentiator, evidence: [] });
    const gap = { id: "ecosystem_gap", label: "Ecosystem gap", score: 1, basis: "derived", anchor: "Partially represented",
      rationale: "1 seller(s) already offer this", evidence: [], catalog: [{ id: "seller:plas", name: "PlasCo" }],
      neighbours: [seller("dist", "Elsewhere", "distinct"), seller("plas", "PlasCo", "equivalent"),
        seller("chem", "ChemLoop", "equivalent", "Runs at ambient pressure")] };
    const connect = { ...CONNECT, criteria: [gap, ...CONNECT.criteria.slice(1)] };
    withRouter(<FitComparison res={{ ...RUN, assessment: { ...RUN.assessment, pillars: { ...RUN.assessment.pillars, Connect: connect } } }} />);
    await user.click(screen.getByRole("button", { name: /^Ecosystem gap: 1 of 3/ }));
    const region = screen.getByRole("region", { name: /Ecosystem gap/ });
    expect(within(region).getByText("Nearest Xcelerator sellers")).toBeInTheDocument();
    const names = within(region).getAllByRole("link").map((a) => a.textContent);
    expect(names.slice(0, 3)).toEqual(["PlasCo", "ChemLoop", "Elsewhere"]);          // same offering first
    expect(within(region).getByText("Differs: Runs at ambient pressure")).toBeInTheDocument();
    expect(within(region).getByText("Nothing evidenced sets the startup apart.")).toBeInTheDocument();
    expect(within(region).queryByText(/^Matched/)).toBeNull();
  });

  it("says in Connect's third step whether partnering makes sense, point by point, with sources", async () => {
    const user = userEvent.setup();
    const value = { id: "ecosystem_value", label: "Ecosystem value", score: 2, basis: "derived", path: "partnership",
      anchor: "A clear fit and one good market signal, or several good market signals without it", rationale: "Fit and growth.",
      signals: { industry_topic: true, market_size: false, market_growth: true, funded_peers: false }, evidence: [], catalog: [] };
    const connect = { ...CONNECT, criteria: [...CONNECT.criteria.slice(0, 2), value],
      case: { verdict: "worth_exploring", title: "Worth exploring, with open questions", summary: "Nobody in the ecosystem uses it yet.",
        points: [{ tone: "plus", text: "Good market signals: growth 12% CAGR.", sources: ["https://m.test/report"] },
          { tone: "minus", text: "Already done by 1 member(s) of the ecosystem with nothing evidenced to set it apart: PlasCo.", sources: [] }] } };
    withRouter(<FitComparison res={{ ...RUN, assessment: { ...RUN.assessment, pillars: { ...RUN.assessment.pillars, Connect: connect } } }} />, "/startup/1?pillar=Connect");
    const map = screen.getByRole("group", { name: "Connect opportunity map" });
    expect(within(map).getByText("Worth exploring, with open questions")).toBeInTheDocument();
    const points = within(map).getByRole("list", { name: "Why" });
    expect(within(points).getByText(/Good market signals/).closest("li")).toHaveTextContent("In favour:");
    expect(within(points).getByRole("link", { name: "m.test" })).toHaveAttribute("href", "https://m.test/report");
    expect(within(points).getByText(/Already done by/).closest("li")).toHaveTextContent("Against:");
    await user.click(screen.getByRole("button", { name: /^Ecosystem value: 2 of 3/ }));
    const region = screen.getByRole("region", { name: /Ecosystem value/ });
    expect(within(region).getByText("Direct partnership: fit plus market signals")).toBeInTheDocument();
    const signals = within(region).getAllByRole("listitem").filter((li) => li.closest(".value-signals")).map((li) => li.textContent);
    expect(signals).toEqual(["Yes A clear industry & topic fit", "No A good cited market size",
      "Yes A good cited market growth", "No Funded peers in the niche"]);              // no audience row
  });

  it("scores a crowded Connect from its similar sellers, fading the cells it did not add up", async () => {
    const user = userEvent.setup();
    const seller = (i) => ({ id: `seller:s${i}`, name: `Seller ${i}`, url: `https://s${i}.test`, label: "same",
      differentiator: i === 0 ? "Runs at ambient pressure" : "", evidence: [] });
    const sellers = [0, 1, 2, 3, 4, 5, 6].map(seller);
    const uncounted = (c) => ({ ...c, counted: false });
    const connect = { ...CONNECT, total: 2, band: "no_match",
      criteria: crit([["industry_topic_fit", "Industry & topic fit", 3, "Directly targets"],
        ["market_signals", "Market signals", 2, "Two good market signals"], ["offering", "Offering", 3, "Clear and differentiated"]]).map(uncounted),
      similar: { case: "crowded", count: 7, searched: 30, at_least: false, shown: sellers.slice(0, 5), more: 2, sellers, skipped: 0 } };
    withRouter(<FitComparison res={{ ...RUN, assessment: { ...RUN.assessment, pillars: { ...RUN.assessment.pillars, Connect: connect } } }} />);
    expect(screen.getByText(/Crowded: 7 similar sellers · scored from the count/)).toBeInTheDocument();
    const offering = screen.getByRole("button", { name: /^Offering: 3 of 3, .*, not counted$/ });
    expect(offering).toHaveClass("uncounted");
    await user.click(offering);
    const region = screen.getByRole("region", { name: /Offering/ });
    expect(within(region).getByText(/^Not counted: other sellers already sell this/)).toBeInTheDocument();
    expect(within(region).getByText("Similar sellers in Xcelerator")).toBeInTheDocument();
    expect(within(region).getAllByRole("link").map((a) => a.textContent).slice(0, 7)).toEqual(sellers.map((s) => s.name));
    expect(within(region).getByText("Differs: Runs at ambient pressure")).toBeInTheDocument();
  });

  it("explains a criterion's scale from a ? beside it, on Siemens Fit only", async () => {
    const user = userEvent.setup();
    withRouter(<FitComparison res={RUN} />);
    await user.click(screen.getByRole("button", { name: /^Tool fit: 3 of 3/ }));
    const help = screen.getByRole("button", { name: "How Tool fit is scored" });
    expect(help).toHaveAccessibleDescription(/This is how Tool fit is scored\. Each level is a score from 0 to 3/);
    withRouter(<TeamPanel res={RUN} />);
    await user.click(screen.getAllByRole("button", { name: /Founder experience/ })[0]);
    expect(screen.queryByRole("button", { name: "How Founder experience is scored" })).toBeNull();
  });

  it("opens a criterion from Scoring method too", async () => {
    const user = userEvent.setup();
    withRouter(<FitComparison res={RUN} detailed />);
    await user.click(screen.getByRole("button", { name: "How Actionability was scored" }));
    expect(screen.getByRole("region", { name: "Empower · criterion 3 of 3: Actionability" })).toBeInTheDocument();
  });

  it("stops following the window once a criterion is closed", async () => {
    const off = vi.spyOn(window, "removeEventListener");
    const user = userEvent.setup();
    withRouter(<FitComparison res={RUN} />);
    await user.click(screen.getByRole("button", { name: /^Tool fit: 3 of 3/ }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(off).toHaveBeenCalledWith("resize", expect.any(Function));
    off.mockRestore();
  });

  it("says a pillar was not assessed and how to retry, which is not a no-match", () => {
    const res = { ...RUN, assessment: { ...RUN.assessment, pillars: { ...RUN.assessment.pillars,
      Empower: { status: "unassessed", message: "The assessment model is not configured." } } } };
    withRouter(<FitComparison res={res} />);
    expect(screen.getByText("Not assessed", { selector: ".verdict" })).toBeInTheDocument();
    expect(screen.getByText(/Refresh the evaluation/)).toBeInTheDocument();
  });

  it("shows a skeleton while a pillar is still being assessed", () => {
    withRouter(<FitComparison res={{ streaming: true, department: RUN.department }} />);
    expect(screen.getByRole("status", { name: "Empower is being assessed" })).toBeInTheDocument();
  });

  it("leads a route with its verdict and score, with no catalog ids in the model's prose", () => {
    const connect = { ...CONNECT, total: 7, statement: "Siemens could partner with it for Chemical recycling (industry:chemical-recycling). It fits." };
    withRouter(<FitComparison res={{ ...RUN, assessment: { ...RUN.assessment, pillars: { ...RUN.assessment.pillars, Connect: connect } } }} />,
      "/startup/1?pillar=Connect");
    const map = screen.getByRole("group", { name: "Connect opportunity map" });
    expect(within(map).getByText("Siemens could partner with it for Chemical recycling.")).toBeInTheDocument();
    expect(screen.queryByText(/industry:chemical-recycling/)).toBeNull();
    expect(screen.getByRole("img", { name: "Connect 7 of 9, Strong" })).toBeInTheDocument();
  });

  it("draws each side of the match as a static comb in its own panel, a tool once, with its card open in the summary", () => {
    const empower = { ...EMPOWER, recommended_tools: [{ id: "tool:gproms", rank: 1, name: "gPROMS", relation: "complement",
      reason: "Simulates the process.", check: "verified", url: "https://siemens.test/gproms" }] };
    withRouter(<FitComparison res={{ ...RUN, assessment: { ...RUN.assessment, pillars: { ...RUN.assessment.pillars, Empower: empower } } }} />);
    const comb = screen.getByRole("list", { name: "Siemens: Siemens tool" });
    expect(within(comb).getAllByRole("listitem")).toHaveLength(1);                   // cited and ranked: one hexagon
    expect(within(comb).getByText("Siemens tool: gPROMS, strongest match")).toBeInTheDocument();
    expect(within(comb).queryByRole("button")).toBeNull();                            // a picture, not a control
    // Siemens' legend and sources are its own: the startup's panel names none of Siemens' kinds.
    expect(within(screen.getByRole("list", { name: "Siemens colours" })).getByText("Siemens tool")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "The startup colours" })).queryByText("Siemens tool")).toBeNull();
    // The tool's relation, reason, check and link are on its card, not behind a disclosure.
    const [card] = within(screen.getByRole("list", { name: /strongest first/ })).getAllByRole("listitem");
    expect(card).toBeVisible();
    expect(card).toHaveTextContent("complement");
    expect(within(card).getByText("Simulates the process.")).toBeInTheDocument();
    expect(within(card).getByText(/Confirmed as a Siemens offering/)).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "siemens.com" })).toHaveAttribute("href", "https://siemens.test/gproms");
    expect(card.closest(".match-panel")).toBe(comb.closest(".match-panel"));        // beside its hexagon
    expect(screen.getAllByText("Simulates the process.")).toHaveLength(1);            // said once
  });

  it("keeps a long department need whole for a screen reader and in its sources, and marks the closest ones", () => {
    const need = "Technologies that measurably improve productivity, quality, cost, throughput, or flexibility of factories";
    const collab = { ...COLLAB, provisional: false, needs: ["inspection", need], closest_needs: [need] };
    withRouter(<FitComparison res={{ ...RUN, assessment: { ...RUN.assessment, pillars: { ...RUN.assessment.pillars, Collaborate: collab } } }} />,
      "/startup/1?pillar=Collaborate");
    const comb = screen.getByRole("list", { name: "The department: Department needs" });
    const hex = within(comb).getByText(`Department need: ${need}, closest to the startup`).closest("[role=listitem]");
    expect(hex).toHaveAttribute("title", need);
    expect(within(hex).getByText("Technologies that measurably improve…")).toBeInTheDocument();
    expect(within(comb.closest(".match-panel").querySelector(".hex-sources")).getByText(need)).toBeInTheDocument();
  });

  it("gives each criterion its level in words and its meter, and flags a missing next step beside the level", () => {
    const collab = { ...COLLAB, total: 4, band: "review", criteria: COLLAB.criteria.map((c) => ({ ...c, score: c.id === "actionability" ? 1 : 2 })) };
    withRouter(<FitComparison res={{ ...RUN, assessment: { ...RUN.assessment, pillars: { ...RUN.assessment.pillars, Collaborate: collab } } }} />,
      "/startup/1?pillar=Collaborate");
    const why = screen.getByRole("heading", { name: "Why this score" }).closest("section");
    const rows = within(why).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(within(rows[2]).getByText("No plausible collaboration")).toBeInTheDocument();
    expect(within(rows[2]).getByText("Next step needs definition")).toBeInTheDocument();
    expect(within(rows[0]).getByRole("img", { name: "2 of 3" })).toBeInTheDocument();
    expect(within(why).queryByText(/\d\/3/)).toBeNull();        // exact n/3 stays in Scoring method
  });
});

describe("Team & Ecosystem", () => {
  it("draws the radar with names only and puts each criterion in a box that opens its reasoning", async () => {
    const user = userEvent.setup();
    render(<TeamPanel res={RUN} />);
    const radar = screen.getByRole("img", { name: /^Team and ecosystem: Founder experience 4 of 5, Domain expertise 4 of 5/ });
    expect([...radar.querySelectorAll("text")].map((t) => t.textContent)).toEqual(["Founder", "Domain", "Validation", "Network"]);
    const boxes = within(screen.getByRole("group", { name: "Team and ecosystem criteria" })).getAllByRole("button");
    expect(boxes).toHaveLength(4);
    const founder = screen.getByRole("button", { name: "Founder experience: 4 of 5, Significant leadership experience" });
    await user.click(founder);
    const region = screen.getByRole("region", { name: "Team & Ecosystem: Founder experience" });
    expect(within(region).getByText("Founder experience because")).toBeInTheDocument();
    expect(within(region).getAllByRole("listitem").filter((li) => li.closest(".crit-scale"))).toHaveLength(6);
    expect(radar.querySelector("text.on")).toHaveTextContent("Founder");
    await user.click(founder);
    expect(screen.queryByRole("region", { name: /Founder experience/ })).toBeNull();
  });

  it("says where each market score came from", () => {
    const market = { status: "assessed", points: 11, score_0_100: 73.3, band: "Attractive Market", notes: [],
      criteria: [{ id: "market_size", label: "Market size", score: 4, anchor: "Very large market", basis: "cited_figure",
        value: "USD 26.88 billion", source_url: "https://reports.test/m", evidence: [], areas: [] },
      { id: "market_growth", label: "Market growth", score: 2, anchor: "Low growth", basis: "model_judgment", evidence: [], areas: [] },
      { id: "strategic_relevance", label: "Strategic relevance", score: 5, anchor: "Core strategic area", basis: "model_judgment",
        evidence: [], areas: ["Plastics"] }] };
    render(<MarketScorePanel res={{ market }} detailed />);
    expect(screen.getByRole("link", { name: "source" })).toHaveAttribute("href", "https://reports.test/m");
    expect(screen.getByText(/no figure cited \(max 2\)/)).toBeInTheDocument();
    expect(screen.getByText("Plastics")).toBeInTheDocument();
  });

  it("says why market was not assessed instead of showing a score", () => {
    render(<MarketScorePanel res={{ market: { status: "unassessed", message: "The assessment model is not configured." } }} />);
    expect(screen.getByText("Not assessed")).toBeInTheDocument();
  });
});

const pick = async (id) => {
  await waitFor(() => expect(document.querySelector("ix-select")).not.toBeNull());
  fireEvent(document.querySelector("ix-select"), new CustomEvent("valueChange", { detail: id }));
};

describe("DepartmentPanel", () => {
  it("opens the other department's saved current run", async () => {
    api.runDepartments.mockResolvedValue({ departments: [
      { id: "di", label: "Digital Industries", demo: true, run_id: 1, current: true },
      { id: "si", label: "Smart Infrastructure", demo: false, run_id: 42, current: true }] });
    withRouter(<DepartmentPanel res={RUN} runId={1} />);
    await pick("si");
    expect(await screen.findByText("opened run 42")).toBeInTheDocument();
  });

  it("offers an explicit assessment when that department has no run", async () => {
    api.runDepartments.mockResolvedValue({ departments: [
      { id: "di", label: "Digital Industries", demo: true, run_id: 1, current: true },
      { id: "si", label: "Smart Infrastructure", demo: false, run_id: null, current: false }] });
    api.assessDepartment.mockResolvedValue({ run_id: 77 });
    withRouter(<DepartmentPanel res={RUN} runId={1} />);
    await pick("si");
    fireEvent.click(await screen.findByText("Assess for Smart Infrastructure"));
    expect(await screen.findByText("opened run 77")).toBeInTheDocument();
  });

  it("labels a legacy run", async () => {
    withRouter(<DepartmentPanel res={{ company: "Old" }} runId={5} />);
    expect(await screen.findByText(/Legacy run: assessed before departments existed/)).toBeInTheDocument();
  });
});
