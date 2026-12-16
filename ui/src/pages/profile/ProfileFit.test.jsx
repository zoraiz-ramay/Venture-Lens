import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

/* Siemens Fit on the Profile view, which a basic search assesses too. Pinned: the card names the
   best route with its 0–100 figure and a bar per route (alternatives, never percentage shares), the
   whole card opens the route comparison, and a run that never assessed Siemens Fit says so instead
   of drawing empty routes. */
vi.mock("../../../api.js", () => ({ api: {} }));

import ProfileFit from "./ProfileFit.jsx";

const crit = (ids) => ids.map(([id, label, score]) => ({ id, label, score, anchor: `${label} anchor`, rationale: "r",
  evidence: [], catalog: [] }));
const pillar = (total) => ({ status: "assessed", total, band: total >= 6 ? "strong" : "review", notes: [],
  criteria: crit([["a", "A", 1], ["b", "B", 1], ["c", "C", 1]]) });
const BASIC = {
  company: "Acme", depth: "basic", department: { id: "di", label: "Digital Industries" },
  routing: { version: "pillar-route-v1", pillar: "Empower" },
  assessment: { pillars: { Empower: pillar(7), Connect: pillar(2), Collaborate: pillar(1) },
    siemens_fit: { score: 78, winner: "Empower", partial: false, status: "assessed" }, team_ecosystem: null, total: null },
};
const renderFit = (res) => render(<MemoryRouter initialEntries={["/startup/1"]}><ProfileFit res={res} /></MemoryRouter>);
const dialog = () => document.querySelector("ix-modal");

describe("ProfileFit", () => {
  it("shows the best route's figure and a bar per route, and opens the route comparison from the whole card", () => {
    renderFit(BASIC);
    const card = screen.getByRole("region", { name: "Siemens Fit" });
    expect(card).toHaveAttribute("id", "profile-siemens-fit");
    // The best route is named as its pillar above the chart, not as a "Best route:" line.
    expect(card.querySelector(".fit-route")).toHaveTextContent("Empower");
    expect(card).not.toHaveTextContent("Best route");
    expect(within(card).getByRole("img", { name: "Siemens Fit 78 of 100" })).toBeInTheDocument();
    expect(within(card).getByRole("img", { name: "Empower 78 of 100" })).toBeInTheDocument();
    expect(within(card).getByRole("img", { name: "Connect 22 of 100" })).toBeInTheDocument();
    expect(within(card).getByRole("img", { name: "Collaborate 11 of 100" })).toBeInTheDocument();
    expect(card).not.toHaveTextContent("%");
    expect(dialog()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Siemens Fit details" }));
    expect(within(dialog()).getByRole("group", { name: "Compare and explore partnership routes" })).toBeInTheDocument();
    fireEvent(dialog(), new CustomEvent("dialogDismiss"));
    expect(dialog()).toBeNull();
  });

  it("says Siemens Fit was not assessed on a run without it", () => {
    renderFit({ company: "Acme", depth: "basic" });
    expect(screen.getByRole("status")).toHaveTextContent("Not assessed on this run");
    expect(screen.queryByRole("button", { name: "Open Siemens Fit details" })).toBeNull();
  });

  it("shows the routes as being assessed while the run streams", () => {
    renderFit({ company: "Acme", depth: "basic", streaming: true });
    expect(screen.getByRole("img", { name: "Siemens Fit not available" })).toBeInTheDocument();
    expect(screen.getAllByText("Assessing…").length).toBe(3);
  });
});
