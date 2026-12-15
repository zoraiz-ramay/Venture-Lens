import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* Founders and external validation are searched once and reused; the section's own Refresh is
   where they are searched again, and what it adds is marked. On the left the people and four columns
   of names; on the right the Team agent's map; any name opens its detail between them, its sources
   as numbers rather than links. */
vi.mock("../../api.js", () => ({ api: { runLookup: vi.fn() } }));

import { api } from "../../api.js";
import TeamSection from "./TeamSection.jsx";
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
    expect(await screen.findByRole("button", { name: "Point Nine" })).toBeInTheDocument();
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
    await screen.findByRole("button", { name: "Point Nine" });
    const cols = [...document.querySelectorAll(".team-col")].map((c) => [c.getAttribute("aria-label"), c.querySelectorAll(".team-pick").length]);
    expect(cols).toEqual([["Investors", 2], ["Programmes and awards", 1], ["Partners", 1], ["Customers", 1]]);
    expect(document.querySelector(".team-cols").querySelectorAll("a")).toHaveLength(0);
    expect(document.querySelector(".team-count")).toBeNull();
  });

  it("opens a programme, a partner or a customer in the middle, its sources as numbers", async () => {
    lookups({ team: [{ founders: [], programs: [{ name: "Xcelerator", type: "corporate accelerator", confidence: "self_asserted", source_url: "https://x.test" }],
      investors: [], partners: [{ name: "TUM", type: "research", source_url: "https://tum.test" }] }],
      customers: [{ customers: [{ name: "Schaeffler", about: "A German motion-technology group.", relationship: "Signed a deployment agreement.",
        kind: "deployment", status: "", date: "May 2026", sources: [{ title: "Reuters", url: "https://reuters.test" }] }] }] });
    render(<TeamSection res={{ ...RUN, run_id: 7511, deep_profile: { ...RUN.deep_profile, reference_customers: ["Schaeffler"] } }} />);
    fireEvent.click(await screen.findByRole("button", { name: /Xcelerator/ }));
    let detail = screen.getByRole("complementary", { name: "Xcelerator" });
    expect(detail).toHaveTextContent("Company-claimed");
    expect(within(detail).getByRole("link", { name: "Source 1: x.test" })).toHaveAttribute("href", "https://x.test");
    expect(within(detail).getByRole("link")).toHaveTextContent("1");

    fireEvent.click(screen.getByRole("button", { name: "TUM" }));
    detail = screen.getByRole("complementary", { name: "TUM" });
    expect(detail).toHaveTextContent("Research partner");

    fireEvent.click(await screen.findByRole("button", { name: "Schaeffler" }));
    await waitFor(() => expect(screen.getByRole("complementary", { name: "Schaeffler" })).toHaveTextContent("A German motion-technology group."));
    detail = screen.getByRole("complementary", { name: "Schaeffler" });
    expect(detail).toHaveTextContent("Deployment");
    expect(detail).toHaveTextContent("With HumanoidSigned a deployment agreement. · May 2026");
    expect(within(detail).getAllByRole("link", { name: /Source 1: Reuters/ })[0]).toHaveAttribute("href", "https://reuters.test");
    expect(detail).not.toHaveTextContent(/Big-name/);
  });
});

describe("programmes and partners", () => {
  it("show what the ecosystem agent found: who they are and what they do with the startup", async () => {
    lookups({ team: [{ founders: [], investors: [], programs: [{ name: "STARTUP AUTOBAHN", type: "corporate accelerator", new: true,
      source_url: "https://autobahn.test" }],
      partners: [{ name: "SAP", type: "technology" }] }],
      relations: [{ relations: [
        { name: "STARTUP AUTOBAHN", about: "An open-innovation platform run by Plug and Play.", relationship: "Humanoid joined its 2026 cohort.",
          date: "2026", sources: [{ title: "Plug and Play", url: "https://pnp.test" }] },
        { name: "SAP", about: "A German enterprise-software company.", relationship: "Co-developing fleet software; the contract value is **not reported**.",
          date: "", sources: [{ title: "SAP news", url: "https://sap.test" }] }] }] });
    render(<TeamSection res={{ ...RUN, run_id: 7601 }} />);
    fireEvent.click(await screen.findByRole("button", { name: "STARTUP AUTOBAHN" }));
    await waitFor(() => expect(screen.getByRole("complementary", { name: "STARTUP AUTOBAHN" })).toHaveTextContent("Humanoid joined its 2026 cohort."));
    const programme = screen.getByRole("complementary", { name: "STARTUP AUTOBAHN" });
    expect(programme).toHaveTextContent("An open-innovation platform run by Plug and Play.");
    // Neither "New" beside it in the list nor its kind in the detail; its own source stays, as number 1.
    expect(screen.getByRole("region", { name: "Programmes and awards" })).not.toHaveTextContent("New");
    expect(programme).not.toHaveTextContent("Kind of programme");
    expect(programme).not.toHaveTextContent("corporate accelerator");
    expect(within(programme).getAllByRole("link", { name: /Source 1:/ })[0]).toHaveAttribute("href", "https://autobahn.test");
    expect(within(programme).getAllByRole("link", { name: /Source 2: Plug and Play/ })[0]).toHaveAttribute("href", "https://pnp.test");
    fireEvent.click(screen.getByRole("button", { name: "SAP" }));
    // Shown as text: the Markdown emphasis the agent slipped in is dropped, not printed as asterisks.
    expect(screen.getByRole("complementary", { name: "SAP" })).toHaveTextContent("the contract value is not reported.");
    expect(screen.getByRole("complementary", { name: "SAP" })).not.toHaveTextContent("**");
    expect(api.runLookup).toHaveBeenCalledWith(7601, "relations", false);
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

  it("maps the field's major investors, marks the company's own, and opens one's detail between team and map", async () => {
    lookups({ team: [{ founders: [ADA], programs: [], investors: [{ name: "Prime Movers Lab" }] }], survey: [SURVEY], funding: [FUNDING] });
    render(<TeamSection res={{ ...RUN, run_id: 7505 }} />);
    const map = await screen.findByRole("list", { name: /Major investors in humanoid robotics/ });
    const tiles = within(map).getAllByRole("button");
    expect(tiles.map((t) => t.getAttribute("aria-label"))).toEqual([
      "SoftBank Vision Fund: $2 billion, 30 deals", "Prime Movers Lab: $400 million, 14 deals, backs Humanoid"]);
    expect(screen.queryByText(/Team agent/)).toBeNull();                          // no agent line or Refresh over the map
    expect(within(map.closest("section")).queryByRole("button", { name: "Refresh" })).toBeNull();
    expect(document.querySelector(".imap-legend")).toHaveTextContent(/Backs Humanoid\s*Others$/);

    fireEvent.click(tiles[1]);
    const detail = screen.getByRole("complementary", { name: "Prime Movers Lab" });
    expect(detail).toHaveTextContent("Backs Humanoid");
    expect(detail).toHaveTextContent("$400 million");
    expect(detail).toHaveTextContent("its portfolio page");
    expect(detail).toHaveTextContent("Jackson, United States");
    // Sources as superscript numbers, each still a link to its page.
    expect(within(detail).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")]))
      .toEqual([["1", "https://pml.test"], ["2", "https://pml.test/about"]]);
    expect(document.querySelector(".team-layout")).toHaveClass("with-detail");

    fireEvent.click(screen.getByRole("button", { name: "Prime Movers Lab" }));      // the list's chip toggles it shut
    expect(screen.queryByRole("complementary", { name: "Prime Movers Lab" })).toBeNull();
  });

  it("says what the agent found when nothing could be sized", async () => {
    lookups({ survey: [{ investors: [], note: "Web search is not available for this model." }] });
    render(<TeamSection res={{ ...RUN, run_id: 7506 }} />);
    expect(await screen.findByText("Web search is not available for this model.")).toBeInTheDocument();
  });
});

describe("an investor's rounds", () => {
  it("lists the rounds its total adds up, and sizes its tile by that total", async () => {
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
    fireEvent.click(screen.getByRole("button", { name: /^Parkway Venture Capital/ }));
    const detail = screen.getByRole("complementary", { name: "Parkway Venture Capital" });
    expect(detail).toHaveTextContent("$1B · 1 round");                      // reads like the round it adds up
    expect(detail).toHaveTextContent(/The full size of each .+ round it joined, 2025. Its own share is rarely published./);
    expect(within(detail).getByRole("listitem")).toHaveTextContent("Figure $1 billion · September 2025Lead");
  });
});
