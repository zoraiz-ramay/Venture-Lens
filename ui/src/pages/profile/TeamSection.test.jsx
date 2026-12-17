import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* Founders and external validation are searched once and reused; the section's own Refresh is
   where they are searched again, and what it adds is marked. On the left the people and four columns
   of names; on the right the Team agent's map. A name opens nothing, and no agent researches the
   names one by one: those details, and the model calls behind them, were dropped. */
vi.mock("../../api.js", () => ({ api: { runLookup: vi.fn() } }));

import { api } from "../../api.js";
import TeamSection from "./TeamSection.jsx";
import { listed } from "./teamTest.js";
import { amountMillions, squarify, tileValues } from "./InvestorMap.jsx";

const ADA = { name: "Ada Lovelace", role: "CEO", source_url: "https://ada.test" };
const RUN = { run_id: 7501, company: "Humanoid", trend: { niche: "humanoid robotics" },
  deep_profile: { founders: [ADA], programs: [], commercial: { investors: [] } } };
const SURVEY = { retrieved_at: "2026-12-14T10:00:00+00:00", investors: [
  { name: "SoftBank Vision Fund", total: "$2 billion", deals: "30", basis: "a database tally", backs_company: false,
    sources: [{ title: "Crunchbase", url: "https://cb.test/sb" }] },
  { name: "Prime Movers Lab", total: "$400 million", deals: "14", basis: "its portfolio page", backs_company: true,
    sources: [{ title: "PML", url: "https://pml.test" }] },
] };
const FUNDING = { rounds: [], investors: [{ name: "Prime Movers Lab", type: "Venture capital", type_detail: "Venture capital firm",
  hq: "Jackson, United States", focus: "scientific startups", portfolio: ["Figure"], sources: [{ url: "https://pml.test/about" }] }] };

/* Each lookup kind answers from its own queue, so the team lookup, the Team agent's survey, the
   funding lookup and the customer agent do not take each other's responses. */
function lookups({ team = [{ founders: [ADA], programs: [], investors: [] }], survey = [{ investors: [] }],
  funding = [{ rounds: [], investors: [] }], customers = [{ customers: [] }], relations = [{ relations: [] }] }) {
  const queues = { team: [...team], investor_industry: [...survey], funding: [...funding], customers: [...customers],
    relations: [...relations] };
  api.runLookup.mockImplementation((id, kind) => {
    const q = queues[kind];
    const next = q.length > 1 ? q.shift() : q[0];
    return next instanceof Promise ? next : Promise.resolve(next);
  });
}
const teamCalls = () => api.runLookup.mock.calls.filter(([, kind]) => kind === "team");

beforeEach(() => vi.clearAllMocks());

describe("TeamSection", () => {
  it("shows the run's founders at once, then the stored record, without searching", async () => {
    let resolve;
    lookups({ team: [new Promise((r) => { resolve = r; })] });
    render(<TeamSection res={RUN} />);
    expect(screen.getByText(/Ada Lovelace/)).toBeInTheDocument();
    expect(api.runLookup).toHaveBeenCalledWith(7501, "team", false);
    resolve({ founders: [ADA], advisors: [], key_team: [], programs: [],
      investors: [{ name: "Point Nine", source_url: "https://p9.test" }], retrieved_at: "2026-10-08T10:00:00+00:00", from_store: true });
    expect(await listed("Point Nine")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();          // no Refresh over the map
  });

  it("marks what a later search added", async () => {
    lookups({ team: [{ founders: [ADA, { name: "Grace Hopper", role: "CTO", new: true }], programs: [], investors: [], retrieved_at: "2026-10-09T10:00:00+00:00" }] });
    render(<TeamSection res={{ ...RUN, run_id: 7502 }} />);      // the lookup is cached per run
    fireEvent.click(await screen.findByRole("tab", { name: /Grace/ }));
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Grace Hopper");
    expect(screen.getByText("New")).toBeInTheDocument();
  });

  it("links a founder's background to the page it was read from, and shows no avatar", async () => {
    lookups({ team: [{
      founders: [{ ...ADA, background: "PhD, University of Cambridge", background_source: "https://cam.test/ada" }],
      programs: [], investors: [], retrieved_at: "", from_store: true }] });
    render(<TeamSection res={{ ...RUN, run_id: 7503 }} />);
    expect(await screen.findByText(/PhD, University of Cambridge/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Source" })).toHaveAttribute("href", "https://cam.test/ada");
    expect(document.querySelector("#profile-team-ecosystem svg.founder, #profile-team-ecosystem .founder-avatar, #profile-team-ecosystem img")).toBeNull();
  });

  it("holds any number of people: a strip of names and one card, chosen by click or arrow keys", async () => {
    const team = Array.from({ length: 8 }, (_, i) => ({ name: `Founder Number${i}`, role: i ? "Co-founder" : "CEO", background: `Background ${i}.` }));
    lookups({ team: [{ founders: team, advisors: [{ name: "Ada Advisor", role: "Advisor", affiliation: "MIT" }], programs: [], investors: [] }] });
    render(<TeamSection res={{ ...RUN, run_id: 7507 }} />);
    const strip = await screen.findByRole("tablist", { name: "Team, 9 people" });
    const tabs = within(strip).getAllByRole("tab");
    expect(tabs).toHaveLength(9);
    expect(tabs[0]).toHaveTextContent("Founder Number0");
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Background 0.");
    fireEvent.click(tabs[3]);
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Background 3.");
    fireEvent.keyDown(tabs[3], { key: "End" });
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Advisor · MIT");
    expect(tabs[8]).toHaveFocus();
  });

  it("shows a lone founder as a card, with no strip to choose from", async () => {
    lookups({ team: [{ founders: [{ ...ADA, background: "Built engines." }], programs: [], investors: [] }] });
    render(<TeamSection res={{ ...RUN, run_id: 7508 }} />);
    expect(await screen.findByText("Built engines.")).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("puts investors, programmes, partners and customers in four columns, with no links or counts", async () => {
    lookups({ team: [{ founders: [], programs: [{ name: "Xcelerator", type: "corporate", source_url: "https://x.test" }],
      investors: [{ name: "Bosch", source_url: "https://b.test" }, { name: "Point Nine" }],
      partners: [{ name: "TUM", type: "research", source_url: "https://tum.test" }] }] });
    render(<TeamSection res={{ ...RUN, run_id: 7509, deep_profile: { ...RUN.deep_profile, reference_customers: ["Schaeffler"] } }} />);
    await screen.findByText("Point Nine", { selector: ".team-name" });
    // Each column's card shows its full name until it is turned over.
    expect(screen.getAllByRole("button", { name: /^Show / }).map((b) => b.querySelector(".flip-label").textContent))
      .toEqual(["Investors", "Programmes and awards", "Partners", "Customers"]);
    const cols = [...document.querySelectorAll(".team-col")].map((c) => [c.getAttribute("aria-label"), c.querySelectorAll(".team-name").length]);
    expect(cols).toEqual([["Investors", 2], ["Programmes and awards", 1], ["Partners", 1], ["Customers", 1]]);
    expect(document.querySelector(".team-cols").querySelectorAll("a")).toHaveLength(0);
    expect(document.querySelector(".team-count")).toBeNull();
  });

  it("shows each name as text that opens nothing, and researches none of them one by one", async () => {
    lookups({ team: [{ founders: [], programs: [{ name: "Xcelerator", confidence: "self_asserted", source_url: "https://x.test" }],
      investors: [{ name: "Bosch" }], partners: [{ name: "TUM", type: "research" }] }] });
    render(<TeamSection res={{ ...RUN, run_id: 7511, deep_profile: { ...RUN.deep_profile, reference_customers: ["Schaeffler"] } }} />);
    for (const name of [/Xcelerator/, "Bosch", "TUM", "Schaeffler"]) await listed(name);
    expect(screen.getByRole("region", { name: "Programmes and awards" })).toHaveTextContent("Xcelerator · claimed");
    // Inside a column only the card's own turn-back control is a button; no name is.
    for (const col of document.querySelectorAll(".team-col")) {
      expect(within(col).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([`Hide ${col.getAttribute("aria-label")}`]);
    }
    expect(screen.queryByRole("complementary")).toBeNull();
    // The ecosystem and customer agents fed only the details; neither is asked any more.
    await new Promise((r) => setTimeout(r, 20));
    expect(api.runLookup.mock.calls.map(([, kind]) => kind).filter((k) => k === "relations" || k === "customers")).toEqual([]);
  });

  it("says a search is running, and names the lists a search did not answer for", async () => {
    let resolve;
    lookups({ team: [new Promise((r) => { resolve = r; })] });
    render(<TeamSection res={{ ...RUN, run_id: 7512 }} />);
    expect(screen.getByText(/Searching the web for founders, programmes, awards and partners/)).toBeInTheDocument();
    // The founders search answered; the other two timed out. Not the same as a company with neither.
    resolve({ founders: [ADA], programs: [], investors: [], partners: [], searched: ["founders"] });
    expect(await screen.findByText(/The search for programmes and awards, partners did not answer/)).toBeInTheDocument();
  });

  it("says nothing more once every list was searched, even when some came back empty", async () => {
    lookups({ team: [{ founders: [ADA], programs: [], investors: [], partners: [], searched: ["founders", "programs", "partners"] }] });
    render(<TeamSection res={{ ...RUN, run_id: 7513 }} />);
    await waitFor(() => expect(teamCalls()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(/Searching the web/)).toBeNull());
    expect(screen.queryByText(/did not answer/)).toBeNull();
  });
});

describe("the field's investor map", () => {
  it("reads an amount in millions, and nothing from an undisclosed one", () => {
    expect(amountMillions("$152 million")).toBe(152);
    expect(amountMillions("€2.4M")).toBe(2.4);
    expect(amountMillions("USD 1.2bn")).toBe(1200);
    expect(amountMillions("not disclosed")).toBeNull();
  });

  it("sizes by amount, and never mixes amounts with deal counts", () => {
    expect(tileValues([{ total: "$2 billion" }, { total: "$400 million" }, { deals: "9" }])).toEqual([2000, 400, 160]);
    expect(tileValues([{ deals: "30" }, { deals: "14" }])).toEqual([30, 14]);
  });

  it("lays every tile inside the box, with areas in proportion", () => {
    const tiles = squarify([{ value: 6 }, { value: 3 }, { value: 1 }], { x: 0, y: 0, w: 100, h: 50 });
    const area = tiles.reduce((a, t) => a + t.w * t.h, 0);
    expect(area).toBeCloseTo(5000);
    expect(tiles[0].w * tiles[0].h).toBeCloseTo(3000);
    tiles.forEach((t) => { expect(t.x + t.w).toBeLessThanOrEqual(100.0001); expect(t.y + t.h).toBeLessThanOrEqual(50.0001); });
  });

  it("maps the field's major investors by amount, the company's own in its colour, and no tile opens anything", async () => {
    lookups({ team: [{ founders: [ADA], programs: [], investors: [{ name: "Prime Movers Lab" }] }], survey: [SURVEY], funding: [FUNDING] });
    render(<TeamSection res={{ ...RUN, run_id: 7505 }} />);
    const map = await screen.findByRole("list", { name: /Major investors in humanoid robotics/ });
    // Every tile names its investor and amount; none is a control.
    expect(within(map).getByRole("img", { name: "SoftBank Vision Fund: $2 billion" })).toHaveAttribute("title", "SoftBank Vision Fund · $2 billion");
    const own = within(map).getByRole("img", { name: "Prime Movers Lab: $400 million, backs Humanoid" });
    expect(own.closest(".imap-tile")).toHaveClass("ours");
    expect(within(map).queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryByText(/Team agent/)).toBeNull();                          // no agent line or Refresh over the map
    expect(document.querySelector(".imap-legend")).toHaveTextContent(/Backs Humanoid\s*Others$/);
    // Still asked for: the map reads the company's own rounds from the stored funding lookup.
    expect(api.runLookup).toHaveBeenCalledWith(7505, "funding", false);
  });

  it("says what the agent found when nothing could be sized", async () => {
    lookups({ survey: [{ investors: [], note: "Web search is not available for this model." }] });
    render(<TeamSection res={{ ...RUN, run_id: 7506 }} />);
    expect(await screen.findByText("Web search is not available for this model.")).toBeInTheDocument();
  });
});

describe("an investor's rounds", () => {
  it("sizes its tile by the total of the rounds it joined", async () => {
    const survey = { sector: "humanoid robotics", investors: [
      { name: "NVIDIA", total: "$1.15B", total_eur: 990e6, deals: "2 rounds", as_of: "2025–2026", backs_company: true,
        rounds: [{ company: "Figure", amount: "$1 billion", date: "September 2025", lead: false },
                 { company: "Humanoid", amount: "$152 million", date: "July 2026", lead: false }],
        sources: [{ url: "https://news.test" }] },
      { name: "Parkway Venture Capital", total: "$1B", total_eur: 860e6, deals: "1 round", as_of: "2025", backs_company: false,
        rounds: [{ company: "Figure", amount: "$1 billion", date: "September 2025", lead: true }], sources: [{ url: "https://news.test" }] },
    ] };
    expect(tileValues(survey.investors)).toEqual([990, 860]);
    lookups({ team: [{ founders: [], programs: [], investors: [] }], survey: [survey] });
    render(<TeamSection res={{ ...RUN, run_id: 7510 }} />);
    expect(await screen.findByText("Major investors in humanoid robotics")).toBeInTheDocument();
    // Another field investor shows its amount on the map and opens nothing.
    expect(screen.getByRole("img", { name: "Parkway Venture Capital: $1B" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "NVIDIA: $1.15B, backs Humanoid" })).toBeInTheDocument();
  });
});
