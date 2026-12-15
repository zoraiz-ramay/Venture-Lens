import React from "react";
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import MarketTab from "./MarketTab.jsx";
import { SCORING_ON_PROFILE, viewById } from "./sections.js";

/**
 * Market & Risk reads as figures first and prose on demand, every figure with its source, and an
 * empty section as one line that still says whether the run searched.
 */
const TREND = {
  label: "➡️  Stable / Emerging", momentum: 48, method: "web+llm", niche: "mixed plastic waste to platform chemicals",
  basis: "No funding events are cited; the results give 36.1% CAGR for chemical recycling.",
  summary: "The results suggest strong growth in adjacent chemical-recycling markets.",
  signals: ["Funding: zero funding events cited.", "Geography: US-focused results appear alongside global reports."],
  evidence: [{ title: "", url: "https://www.gminsights.com/chemical-recycling", snippet: "…" }, { title: "", url: "not a url" }],
  landscape: {
    competitors: [{ name: "Nexus Circular", note: "Produces pyrolysis oil.", source_url: "https://akta.pro/nexus" }],
    funded_peers: [{ company: "PureCycle", round: "Series B", amount: "$40M", date: "2025-03", investors: "Fund A, Fund B",
      source_url: "https://news.test/purecycle" }],
    active_investors: [],
    market_size: { value: "$ 815 Million", cagr: "36.1%", as_of: "2024", source_url: "https://www.gminsights.com/chemical-recycling" },
  },
};
const MARKET = { status: "assessed", figures: {
    size: { eur: 700900000, value: "$ 815 Million", as_of: "2024" }, growth: { pct: 36.1, value: "36.1%", as_of: "2024" } },
  criteria: [{ id: "market_size", label: "Market size", score: 1, anchor: "Small market", basis: "cited_figure" },
    { id: "market_growth", label: "Market growth", score: 5, anchor: "Very high growth", basis: "cited_figure" }] };
const page = (trend = TREND, routing = {}, market = MARKET) => render(<MarketTab res={{ trend, routing, market }} />);

describe("MarketTab", () => {
  it("leads with the verdict and momentum, without the label's emoji, and keeps the reasoning one press away", () => {
    page();
    const trend = screen.getByRole("region", { name: "Market trend" });
    expect(trend.querySelector(".mk-verdict")).toHaveTextContent(/Stable \/ Emerging$/);
    // The band it sits in is named under the scale, the others muted beside it.
    expect(trend.querySelector(".mk-bands .on")).toHaveTextContent("Stable / Emerging");
    expect(trend).not.toHaveTextContent("➡");
    expect(within(trend).getByRole("img", { name: "Momentum 48 of 100: Stable / Emerging" })).toBeInTheDocument();
    expect(within(trend).getByText("mixed plastic waste to platform chemicals")).toBeInTheDocument();
    const why = within(trend).getByText("How this was judged").closest("details");
    expect(why).not.toHaveAttribute("open");
    expect(why).toHaveTextContent("36.1% CAGR for chemical recycling");
    // The results the trend read are its sources; a stored value that is not a URL is not one.
    expect(within(trend).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["https://www.gminsights.com/chemical-recycling"]);
  });

  it("shows the market size and growth as figures with their source named for what it sources", () => {
    page();
    const size = screen.getByRole("region", { name: "Market size" });
    expect(within(size).getByText("$ 815 Million")).toBeInTheDocument();
    expect(within(size).getByText("Market size, 2024")).toBeInTheDocument();
    expect(within(size).getByText("36.1%")).toBeInTheDocument();
    expect(within(size).getByRole("link", { name: "gminsights.com, source for the market size" }))
      .toHaveAttribute("href", "https://www.gminsights.com/chemical-recycling");
    if (SCORING_ON_PROFILE) {
      // Each figure on the Market score's own bands, read from the same cited figure.
      expect(within(size).getByRole("img", { name: "Market size: $ 815 Million, Small market, 1 of 5" })).toBeInTheDocument();
      expect(within(size).getByText("Very high growth · 5 of 5 in the Market score")).toBeInTheDocument();
    } else {
      // Scoring is the advanced evaluation's: the figures stand without the score's bands.
      expect(within(size).queryByRole("img")).toBeNull();
      expect(within(size).queryByText(/in the Market score/)).toBeNull();
    }
  });

  it("draws no rubric band for a figure the Market score did not read from a citation", () => {
    page(TREND, {}, { ...MARKET, criteria: MARKET.criteria.map((c) => ({ ...c, basis: "model_judgment" })) });
    expect(within(screen.getByRole("region", { name: "Market size" })).queryByRole("img")).toBeNull();
    expect(screen.getByText("$ 815 Million")).toBeInTheDocument();
  });

  it("draws competitors and funded peers as cards with labelled facts and their own sources", () => {
    page();
    const [card] = within(screen.getByRole("list", { name: "Competitors" })).getAllByRole("listitem");
    expect(card).toHaveTextContent("Nexus Circular");
    expect(within(card).getByRole("link", { name: "akta.pro, source for Nexus Circular" })).toBeInTheDocument();
    const [peer] = within(screen.getByRole("list", { name: "Funded peers" })).getAllByRole("listitem");
    const facts = Object.fromEntries([...peer.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextSibling.textContent]));
    expect(facts).toEqual({ Round: "Series B", Amount: "$40M", Date: "2025-03" });
    expect(within(peer).getByRole("link", { name: "news.test, source for PureCycle" })).toBeInTheDocument();
  });

  it("labels each signal by its area, marks a risk as a risk, sets its figures in bold, and names where it was read", () => {
    page(TREND, { risks: ["Pre-revenue with one pilot."] });
    const rows = within(screen.getByRole("list", { name: "Signals and risks" })).getAllByRole("listitem");
    expect(rows.map((li) => li.querySelector(".mk-k").textContent)).toEqual(["Funding", "Geography", "Risk"]);
    expect(rows[0].querySelector(".mk-sig-text")).toHaveTextContent(/^Zero funding events cited\.$/);
    expect(within(rows[0]).getByText("Zero").tagName).toBe("STRONG");
    expect(rows[2]).toHaveClass("risk");
    expect(within(screen.getByRole("region", { name: "Signals & risks" })).getByRole("link", { name: "gminsights.com" })).toBeInTheDocument();
  });

  it("says in one line whether an empty section was searched or never researched", () => {
    const { unmount } = page({ ...TREND, landscape: { competitors: [], funded_peers: [], active_investors: [], market_size: null } });
    expect(screen.getByRole("region", { name: "Funded peers" })).toHaveTextContent("No funding round in this niche was cited in the results.");
    expect(screen.queryByText(/nearest thing to a market price/)).toBeNull();          // no explainer above nothing
    unmount();
    page({ ...TREND, landscape: undefined });
    expect(screen.getByRole("region", { name: "Competitors" })).toHaveTextContent(/Not researched on this run/);
  });

  it("lays its sections out in the rail's order, so the scroll-spy marks the one being read", () => {
    const { container } = page();
    expect([...container.querySelectorAll("section.profile-section")].map((s) => s.id)).toEqual(viewById("Market & Risk").sections.map((s) => s.id));
  });
});
