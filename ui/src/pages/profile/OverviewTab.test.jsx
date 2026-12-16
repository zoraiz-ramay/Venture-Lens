import { describe, it, expect, vi } from "vitest";
import { fireEvent, getNodeText, render as rtlRender, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
// The Profile view's Siemens Fit box reads the router (?pillar=), as the real page always has one.
const render = (ui, options) => rtlRender(ui, { wrapper: MemoryRouter, ...options });

/* The profile streams in before its research finishes, so an empty section can mean "not found
   yet". These pin that the page only states a finding once the finished profile has arrived. */
vi.mock("../../api.js", () => ({ api: { runBusinessFlow: vi.fn() } }));

import OverviewTab from "./OverviewTab.jsx";

const base = { company: "Acme", score: {}, profile: { company_name: "Acme" }, deep_profile: {} };

describe("OverviewTab while the profile is still being researched", () => {
  it("says the team is still being researched, not that none was found", () => {
    render(<OverviewTab res={{ ...base, streaming: true, profile_researching: true }} />);
    expect(screen.getByText(/Still researching founders/)).toBeInTheDocument();
    expect(screen.queryByText(/No researched team data/)).not.toBeInTheDocument();
  });

  it("states the empty findings once the finished profile has arrived", () => {
    render(<OverviewTab res={{ ...base, streaming: true, profile_researching: false }} />);
    expect(screen.getByText(/No researched team data/)).toBeInTheDocument();
  });

  it("treats a stored run as finished whatever it carries", () => {
    render(<OverviewTab res={{ ...base, profile_researching: true }} />);
    expect(screen.getByText(/No researched team data/)).toBeInTheDocument();
  });
});

describe("OverviewTab says each fact once", () => {
  const run = {
    ...base, summary: "Acme builds robots. It sells them to factories.",
    profile: { company_name: "Acme", hq: "London, United Kingdom", "Development stage of your solution": "Series A",
      "Business model": "B2B hardware", funding: "$152 million Series A; total funding reported as $270 million by Humanoids Daily",
      employees_count: "250", linkedin_url: "https://www.linkedin.com/company/acme/" },
    deep_profile: { linkedin_size_band: "201-500" },
  };

  it("shows the location once, on its tile, and has no Key facts or headcount trend section", () => {
    render(<OverviewTab res={run} />);
    expect(screen.getAllByText(/London, United Kingdom/)).toHaveLength(1);     // the Location tile
    expect(screen.queryByRole("region", { name: "Key facts" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Headcount trend" })).toBeNull();
  });

  it("puts the headline round on the Funding tile and the rest in its help tip", () => {
    render(<OverviewTab res={run} />);
    const tile = screen.getByText("Funding").closest(".metric");
    expect(tile).toHaveTextContent("$152M Series A");
    expect(screen.getByRole("button", { name: "More about funding" })).toHaveAccessibleDescription(/\$270 million by Humanoids Daily/);
  });

  it("marks a headcount only when it falls outside LinkedIn's band", () => {
    const { unmount } = render(<OverviewTab res={run} />);
    const tile = screen.getByText("Employees").closest(".metric");
    expect(tile).toHaveTextContent("LinkedIn 201-500");
    expect(tile).not.toHaveTextContent("conflicting");
    unmount();
    render(<OverviewTab res={{ ...run, profile: { ...run.profile, employees_count: "80" } }} />);
    expect(screen.getByText("Employees").closest(".metric")).toHaveTextContent("conflicting");
  });
});

describe("OverviewTab describes the company and leaves the score to Scoring & Fit", () => {
  const scored = {
    ...base, routing: { pillar: "Connect", next_steps: ["Book an intro call"], risks: ["Thin revenue evidence"] },
    assessment: { total: 72, pillars: { Connect: { statement: "Strong fit for Connect.", next_step: "Book an intro call" } } },
    profile: { company_name: "Acme", founded_year: "2019", hq: "Berlin, Germany" },
  };

  it("shows no total score, route verdict, risk or next step", () => {
    render(<OverviewTab res={scored} />);
    expect(screen.queryByText("72")).not.toBeInTheDocument();
    expect(screen.queryByText(/\/100/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Recommended/)).not.toBeInTheDocument();
    expect(screen.queryByText("Book an intro call")).not.toBeInTheDocument();
    expect(screen.queryByText(/How this was scored/)).not.toBeInTheDocument();
  });

  it("lists the five figures as labelled facts, with a dash where nothing was evidenced", () => {
    render(<OverviewTab res={scored} />);
    const sheet = screen.getByRole("region", { name: "Key metrics" });
    // getNodeText: the term's own words, not its decorative icon.
    expect(within(sheet).getAllByRole("term").map(getNodeText))
      .toEqual(["Employees", "Founded", "Funding", "Revenue", "Location"]);
    const value = (label) => within(sheet).getByText(label, { selector: "dt" }).nextElementSibling;
    expect(value("Founded")).toHaveTextContent("2019");
    expect(value("Location")).toHaveTextContent("Berlin, Germany");
    expect(value("Funding")).toHaveTextContent("—");
  });
});
