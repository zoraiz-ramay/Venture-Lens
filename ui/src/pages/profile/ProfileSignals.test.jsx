import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Reference customers are only accounts the research ties to the startup — never the application
 * form's free text split on commas — and Recent signals show dated, sourced momentum in four
 * categories, each saying which way it points in words as well as colour.
 */
vi.mock("../../api.js", () => ({ api: { runLookup: vi.fn() } }));

import { api } from "../../api.js";
import { namedCustomers } from "./ecosystem.js";
import MarketSignals, { CompanySignals } from "./MarketSignals.jsx";

beforeEach(() => vi.clearAllMocks());

describe("namedCustomers", () => {
  it("takes the customers the rubric counted, with their sources, and never the form's free text", () => {
    const res = { company: "Radical Dot",
      profile: { customers: "Industries addressed:\nChemical producers\nFor scale-up" },
      deep_profile: { reference_customers: [] },
      traction: { divisions: [{ id: "customers", items: [
        { name: "Covestro", counted: true, size: "large_enterprise", source_url: "https://cov.test/case" },
        { name: "Acme Capital", counted: false, reason: "listed as an investor" }] }] } };
    expect(namedCustomers(res)).toEqual([{ name: "Covestro", url: "https://cov.test/case", origin: "research" }]);
  });

  it("falls back to the research's named accounts, and finds none in free text", () => {
    expect(namedCustomers({ deep_profile: { reference_customers: ["Schaeffler", " "] } }).map((c) => c.name)).toEqual(["Schaeffler"]);
    expect(namedCustomers({ profile: { customers: "In parallel, For scale-up" }, deep_profile: {} })).toEqual([]);
  });
});

describe("MarketSignals", () => {
  const signal = (category, direction, what, extra = {}) => ({ category, direction, what, date: "March 2026", who: "",
    figure: "", sources: [{ title: "tech.eu", url: "https://tech.eu/a" }], ...extra });

  it("groups dated, sourced signals into the four categories, with a direction in words and a tally", async () => {
    api.runLookup.mockResolvedValue({ provider: "web", note: "", sources: [], market: "AI sales assistants for field teams", signals: [
      signal("funding", "up", "raised €2.8 million", { who: "Bliro", figure: "€2.8 million", relevance: "core" }),
      signal("competition", "down", "Plastic Energy entered administration", { relevance: "core" }),
      signal("policy", "new", "the EU AI Act entered into force", { date: "August 2024", relevance: "adjacent" })] });
    render(<MarketSignals res={{ run_id: 701, trend: { niche: "AI sales assistants" } }} />);
    const funding = (await screen.findByRole("heading", { name: "VC funding & investor momentum" })).closest("section");
    expect(within(funding).getByText("Bliro")).toBeInTheDocument();
    expect(within(funding).getByLabelText("Growth")).toBeInTheDocument();
    expect(within(funding).getByText("1 growth")).toBeInTheDocument();
    expect(within(funding).getByRole("link", { name: "tech.eu" })).toBeInTheDocument();
    const competition = screen.getByRole("heading", { name: "Competitive momentum" }).closest("section");
    expect(within(competition).getByLabelText("Decline")).toBeInTheDocument();
    const adoption = screen.getByRole("heading", { name: "Corporate & strategic adoption" }).closest("section");
    // A quiet domain says so, rather than being padded out.
    expect(within(adoption).getByText("Nothing specific to this market in the last 24 months.")).toBeInTheDocument();
    expect(screen.getByText("AI sales assistants for field teams")).toBeInTheDocument();       // how the market was understood
    const policy = screen.getByRole("heading", { name: "Government & regulatory momentum" }).closest("section");
    expect(within(policy).getByText("Adjacent")).toBeInTheDocument();
    expect(within(funding).queryByText("Adjacent")).toBeNull();
    expect(api.runLookup).toHaveBeenCalledWith(701, "signals", false);
  });

  it("shows a box's newest signals and opens all of them, with what the last Refresh added", async () => {
    const five = ["May", "April", "March", "February", "January"].map((m, i) =>
      signal("funding", "up", `round ${i + 1}`, { date: `${m} 2026`, new: i === 0, found_at: "2026-09-01T00:00:00+00:00" }));
    api.runLookup.mockResolvedValue({ provider: "web", note: "", sources: [], market: "m", signals: five });
    render(<MarketSignals res={{ run_id: 702 }} />);
    const funding = (await screen.findByRole("heading", { name: "VC funding & investor momentum" })).closest("section");
    expect(within(funding).getAllByRole("listitem").map((li) => li.textContent.slice(0, 8)))
      .toEqual(["May 2026", "April 20", "March 20"]);                                  // newest three
    expect(within(funding).getByText("Added")).toBeInTheDocument();
    fireEvent.click(within(funding).getByRole("button", { name: "View all 5 signals · 1 added" }));
    expect(screen.getByText(/5 signals, newest first/)).toBeInTheDocument();
    expect(screen.getAllByText(/^Found /)).toHaveLength(5);
  });

  it("waits for a saved run before looking anything up", () => {
    render(<MarketSignals res={{ streaming: true }} />);
    expect(api.runLookup).not.toHaveBeenCalled();
  });
});

describe("CompanySignals", () => {
  const signal = (who, what, date) => ({ category: "adoption", direction: "new", who, what, date, figure: "",
    sources: [{ title: "press", url: "https://press.test/a" }] });

  it("keeps only the signals that name the startup, at most two, with no link off to the market", async () => {
    api.runLookup.mockResolvedValue({ provider: "web", market: "humanoid robots", signals: [
      signal("Siemens / Humanoid", "Siemens tested Humanoid's HMND 01 at its Erlangen factory", "April 2026"),
      signal("Boston Dynamics", "Opened a training centre for Atlas humanoids", "September 2026"),
      signal("Humanoid", "Raised a $152M Series A", "March 2026"),
      signal("Humanoid", "Hired a COO", "January 2026")] });
    render(<CompanySignals res={{ run_id: 801, company: "Humanoid" }} />);
    const section = await screen.findByRole("region", { name: "Company signals" });
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    expect(section).toHaveTextContent("Erlangen");
    expect(section).not.toHaveTextContent("Boston Dynamics");
    expect(within(section).queryByRole("button", { name: /All market signals/ })).toBeNull();
  });

  it("counts only news about the company itself, not a market signal that uses its name as a word", async () => {
    api.runLookup.mockResolvedValue({ signals: [
      signal("Türkiye's Ministry of Industry", "Opened a grant call for humanoid robots for industrial applications", "2026"),
      signal("Tracxn", "Reported humanoid-robotics equity funding of $3 billion in 2025", "2026"),
      signal("Siemens / Humanoid", "Siemens tested Humanoid's HMND 01 at its Erlangen factory", "April 2026")] });
    render(<CompanySignals res={{ run_id: 803, company: "Humanoid" }} />);
    const section = await screen.findByRole("region", { name: "Company signals" });
    expect(within(section).getAllByRole("listitem")).toHaveLength(1);
    expect(section).toHaveTextContent("Erlangen");
  });

  it("renders nothing when no signal names the startup", async () => {
    api.runLookup.mockResolvedValue({ signals: [signal("Boston Dynamics", "Opened a training centre", "2026")] });
    render(<CompanySignals res={{ run_id: 802, company: "Humanoid" }} />);
    await waitFor(() => expect(api.runLookup).toHaveBeenCalled());
    expect(screen.queryByRole("region", { name: "Company signals" })).toBeNull();
  });
});
