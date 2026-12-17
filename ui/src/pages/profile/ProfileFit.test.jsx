import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

/* Siemens Fit on the Profile view. Pinned: the card names the best route with its 0–100 figure and
   a bar per route (alternatives, never percentage shares), the whole card opens the route
   comparison, and a run with nothing to assess says so instead of drawing empty routes. A basic
   search returns without it: the box is then a progress ring with the steps under way, and the card
   takes its place when the assessment lands. */
vi.mock("../../api.js", () => ({ api: { runSiemensFit: vi.fn(), run: vi.fn() } }));

import { api } from "../../api.js";
import ProfileFit from "./ProfileFit.jsx";
import { fitProgress } from "./FitProgress.jsx";

beforeEach(() => vi.clearAllMocks());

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
const renderFit = (res, props = {}) =>
  render(<MemoryRouter initialEntries={["/startup/1"]}><ProfileFit res={res} {...props} /></MemoryRouter>);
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

  it("says Siemens Fit was not assessed on a run that has none to assess", async () => {
    renderFit({ company: "Acme" });                                   // an old run, not a basic search's
    expect(screen.getByRole("status")).toHaveTextContent("Not assessed on this run");
    expect(screen.queryByRole("button", { name: "Open Siemens Fit details" })).toBeNull();
    expect(api.runSiemensFit).not.toHaveBeenCalled();
    // A private run is assessed with its evaluation: the server says there is nothing to wait for.
    api.runSiemensFit.mockResolvedValue({ status: "none" });
    renderFit({ company: "Other", depth: "basic", run_id: 12 });
    await waitFor(() => expect(screen.getAllByText(/Not assessed on this run/)).toHaveLength(2));
  });

  it("shows the routes as being assessed while an advanced run streams", () => {
    renderFit({ company: "Acme", streaming: true });
    expect(screen.getByRole("img", { name: "Siemens Fit not available" })).toBeInTheDocument();
    expect(screen.getAllByText("Assessing…").length).toBe(3);
  });
});

describe("Siemens Fit after a basic search", () => {
  const STORED = { company: "Acme", depth: "basic", run_id: 7, fit: { matches: [] } };
  const steps = (states, finished = []) => ({ pending: true, finished,
    steps: Object.fromEntries(Object.entries(states).map(([id, s]) => [id, typeof s === "string" ? { state: s, detail: "" } : s])) });

  it("counts a step when its work has landed, never from the clock", () => {
    // While the search streams: nothing is done until the tool match lands.
    expect(fitProgress({ streaming: true }, null).pct).toBe(0);
    expect(fitProgress({ streaming: true, fit: {} }, null).steps.filter((s) => s.state === "done").map((s) => s.id)).toEqual(["tools"]);
    // Stored: the profile and the tool match are done, the rest as the server reports them.
    const p = fitProgress(STORED, steps({ concepts: "done", empower: "running", connect: "done", collaborate: "running" }, ["concepts", "connect"]));
    expect(p.pct).toBe(Math.round(400 / 7));
    expect(p.finished).toEqual(["research", "tools", "concepts", "connect"]);
    expect(fitProgress(STORED, steps({ queue: "running" })).queued).toBe(true);
  });

  it("is a ring that fills with the steps under way beneath it, then the card in its place", async () => {
    let hear, finish;
    api.runSiemensFit.mockImplementation((id, onProgress) => { hear = onProgress; return new Promise((r) => { finish = r; }); });
    api.run.mockResolvedValue({ ...BASIC, run_id: 7 });
    const onRun = vi.fn();
    renderFit(STORED, { onRun });
    expect(api.runSiemensFit).toHaveBeenCalledWith(7, expect.any(Function));
    const ring = screen.getByRole("progressbar", { name: "Siemens Fit assessment" });
    expect(ring).toHaveAttribute("aria-valuenow", String(Math.round(200 / 7)));
    expect(screen.queryByRole("button", { name: "Open Siemens Fit details" })).toBeNull();

    hear(steps({ concepts: { state: "done", detail: "12 grounded concepts" }, empower: "running", connect: "done",
      collaborate: { state: "running", detail: "Digital Industries, Mobility" } }, ["concepts", "connect"]));
    await waitFor(() => expect(ring).toHaveAttribute("aria-valuenow", String(Math.round(400 / 7))));
    const lines = within(screen.getByRole("list", { name: "What is being assessed" })).getAllByRole("listitem")
      .map((li) => li.textContent.replace(/^check/, ""));
    // Finished steps in the order they finished; the two routes still being matched, both under way.
    expect(lines).toEqual([
      "Researching the company profile (done)", "Matching Siemens tools to what it does (done)",
      "Reading the research: what it builds, for whom, in which industries 12 grounded concepts (done)",
      "Connect: Xcelerator Marketplace offerings it complements (done)",
      "Empower: Siemens tools it could build on… (in progress)",
      "Collaborate: what each department needs… Digital Industries, Mobility (in progress)"]);

    finish({ status: "done" });
    expect(await screen.findByRole("img", { name: "Siemens Fit 78 of 100" })).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(api.run).toHaveBeenCalledWith(7);
    expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ run_id: 7, assessment: expect.anything() }));
  });

  it("waits for the profile while the search still streams, and asks nothing yet", () => {
    renderFit({ company: "Acme", streaming: true, fit: { matches: [] } }, { basic: true });
    expect(screen.getByRole("progressbar", { name: "Siemens Fit assessment" })).toHaveAttribute("aria-valuenow", String(Math.round(100 / 7)));
    expect(screen.getByText("Starts when the profile is researched.")).toBeInTheDocument();
    expect(api.runSiemensFit).not.toHaveBeenCalled();
  });

  it("says when the assessment failed and assesses again on request", async () => {
    api.runSiemensFit.mockRejectedValueOnce(new Error("The lookup failed. Please try again."))
      .mockReturnValue(new Promise(() => {}));
    renderFit(STORED);
    expect(await screen.findByRole("alert")).toHaveTextContent("Siemens Fit could not be assessed: The lookup failed");
    fireEvent.click(screen.getByRole("button", { name: "Assess again" }));
    await waitFor(() => expect(api.runSiemensFit).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("progressbar", { name: "Siemens Fit assessment" })).toBeInTheDocument();
  });
});
