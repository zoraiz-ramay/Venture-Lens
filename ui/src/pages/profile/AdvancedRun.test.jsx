import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import AdvancedRun, { STEPS, advancedProgress } from "./AdvancedRun.jsx";

/* The advanced search's progress comes from the parts of the result that have landed, never from
   the clock. Pinned: the share done, the step named as under way, the queue, the finish, and a
   failed run offering the search again. */
const job = (partial, status = "running") => ({ id: "j", status, partial });

describe("advancedProgress", () => {
  it("counts the parts that have landed and names the first unfinished one as under way", () => {
    const p = advancedProgress(job({ summary: "x", profile_researching: false, trend: {} }));
    expect(p.pct).toBe(Math.round(200 / STEPS.length));
    expect(p.steps.filter((s) => s.state === "done").map((s) => s.id)).toEqual(["research", "trend"]);
    expect(p.steps.filter((s) => s.state === "running").map((s) => s.id)).toEqual(["verify"]);
  });

  it("does not count the research while the profile is still being researched", () => {
    expect(advancedProgress(job({ summary: "x", profile_researching: true })).steps[0].state).toBe("running");
  });

  it("is waiting, with nothing under way, while queued; and complete with a result", () => {
    const queued = advancedProgress(job(null, "queued"));
    expect(queued.queued).toBe(true);
    expect(queued.steps.every((s) => s.state === "pending")).toBe(true);
    expect(advancedProgress({ status: "complete", result: { run_id: 2 } }).pct).toBe(100);
  });
});

describe("AdvancedRun", () => {
  it("is a button until a run starts, then a progress bar with the agents' steps", () => {
    const onRun = vi.fn();
    const { rerender } = render(<AdvancedRun job={null} onRun={onRun} />);
    fireEvent.click(screen.getByRole("button", { name: "Run advanced search" }));
    expect(onRun).toHaveBeenCalled();
    rerender(<AdvancedRun job={job({ summary: "x", profile_researching: false })} onRun={onRun} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuetext", expect.stringContaining("Checking its claims"));
    // Only what has started is written: the profile it starts from, done, and the step under way, last.
    expect(screen.getAllByRole("listitem").map((li) => li.textContent.replace(/^check/, ""))).toEqual([
      "Starting from the profile already researched (done)", "Checking its claims against independent sources… (in progress)"]);
    expect(screen.getByRole("status")).toHaveTextContent("Step 2 of 9");
  });

  it("writes each step into the log in the order it finished, the one under way last", () => {
    const { rerender } = render(<AdvancedRun job={job({ summary: "x", profile_researching: false })} onRun={() => {}} />);
    rerender(<AdvancedRun job={job({ summary: "x", profile_researching: false, trend: {} })} onRun={() => {}} />);
    rerender(<AdvancedRun job={job({ summary: "x", profile_researching: false, trend: {}, verification: {} })} onRun={() => {}} />);
    const lines = screen.getAllByRole("listitem").map((li) => li.textContent.replace(/^check/, "").replace(/ \((done|in progress)\)$/, ""));
    expect(lines).toEqual(["Starting from the profile already researched", "Analysing the market: trend, size and competitors",
      "Checking its claims against independent sources", "Matching Siemens tools to what it does…"]);
  });

  it("is one square tile, the whole of it the button, saying what it adds", () => {
    render(<AdvancedRun job={null} onRun={() => {}} />);
    const tile = screen.getByRole("button", { name: "Run advanced search" });
    expect(tile).toHaveClass("adv-tile");
    expect(tile).toHaveAccessibleDescription(/^Adds Scoring & Fit and Market & Risk/);
  });

  it("says why it stopped and offers the search again", () => {
    render(<AdvancedRun job={{ id: "j", status: "error", error: "The model timed out" }} onRun={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent("The model timed out");
    expect(screen.getByRole("button", { name: "Run advanced search again" })).toBeInTheDocument();
  });

  it("waits for the basic profile to finish before it can start", () => {
    render(<AdvancedRun job={null} disabled onRun={() => {}} />);
    expect(screen.getByRole("button", { name: "Run advanced search" })).toBeDisabled();
  });
});
