import { fireEvent, render as rtlRender, screen, within, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
// The Profile view's Siemens Fit box reads the router (?pillar=), as the real page always has one.
const render = (ui, options) => rtlRender(ui, { wrapper: MemoryRouter, ...options });
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "How this startup works" is a short story in plain words — the problem, what they offer, how
 * it works, who buys it, how it makes money — each sentence cited (checked on the server), drawn
 * as a wheel of headings around the company with the chosen step's sentence beside it. Each
 * footnote number opens its own source, so no sources line is needed underneath.
 */
vi.mock("../../api.js", () => ({ api: { runBusinessFlow: vi.fn() } }));

import { api } from "../../api.js";
import BusinessFlow from "./BusinessFlow.jsx";
import OverviewTab from "./OverviewTab.jsx";

const src = (id, source, quote, url = "") => ({ id, source, quote, url });
const FLOW = { version: "business-flow-v1", status: "ok", message: "", steps: [
  { id: "problem", label: "The problem", text: "Mixed plastic waste cannot be recycled today.", sources: [src("E1", "summary", "unrecyclable plastic waste")] },
  { id: "offer", label: "What they offer", text: "A technology that turns plastic waste into chemicals.", sources: [src("E1", "summary", "chemical recycling")] },
  { id: "customers", label: "Who buys it", text: "Chemical producers.", sources: [src("E11", "profile.Reference customers", "Chemical producers"),
    src("E68", "deep_profile.customer_segment", "chemical producers", "https://seg.test")] },
] };

beforeEach(() => vi.clearAllMocks());

describe("BusinessFlow", () => {
  it("sends one request for a run however many times it mounts while that request is pending", async () => {
    let resolve;
    api.runBusinessFlow.mockReturnValue(new Promise((r) => { resolve = r; }));
    render(<><BusinessFlow res={{ run_id: 7301 }} /><BusinessFlow res={{ run_id: 7301 }} /></>);
    resolve(FLOW);
    await waitFor(() => expect(screen.getAllByText("Mixed plastic waste cannot be recycled today.")).toHaveLength(2));
    expect(api.runBusinessFlow).toHaveBeenCalledTimes(1);
  });

  const wheel = () => screen.findByRole("tablist", { name: "How this startup works, step by step" });
  const panel = () => screen.getByRole("tabpanel");

  it("tells the business one step at a time, each sentence footnoted to the source it came from", async () => {
    api.runBusinessFlow.mockResolvedValue(FLOW);
    render(<BusinessFlow res={{ run_id: 601, company: "Radical Dot" }} />);
    const tabs = within(await wheel()).getAllByRole("tab");
    expect(tabs.map((t) => t.querySelector(".biz-node-label").textContent)).toEqual(["The problem", "What they offer", "Who buys it"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(panel()).toHaveTextContent("Mixed plastic waste cannot be recycled today.");
    // No source name printed on the sentence: only a number, named for screen readers.
    expect(panel().querySelector(".biz-detail-text").firstChild.textContent).toBe("Mixed plastic waste cannot be recycled today.");
    expect(panel().querySelector(".biz-ref [title]")).toHaveAttribute("title", "Research summary");
    expect(panel()).toHaveAttribute("title", "unrecyclable plastic waste");     // the sentence it came from, on hover
    // One source, one number, however many steps cite it. A source with no page still names itself.
    fireEvent.click(tabs[1]);
    expect(panel().querySelector(".biz-ref")).toHaveTextContent("1: source, Research summary");
    fireEvent.click(tabs[2]);
    expect([...panel().querySelectorAll(".biz-ref")].map((r) => r.textContent.slice(0, 1))).toEqual(["2", "3"]);
    // A source with a page is a link to it, named for screen readers and on hover.
    const link = within(panel()).getByRole("link", { name: /^Source 3: / });
    expect(link).toHaveAttribute("href", "https://seg.test");
    expect(link).toHaveAttribute("target", "_blank");
    expect(document.querySelector(".biz-sources")).toBeNull();
    expect(api.runBusinessFlow).toHaveBeenCalledWith(601, expect.any(Function));
  });

  it("draws the steps the research covers at once, and adds the ones still searched for without moving the reader", async () => {
    // Searching for a missing step took 20s, and the whole wheel waited for it behind a skeleton.
    let hear, finish;
    api.runBusinessFlow.mockImplementation((id, onPartial) => { hear = onPartial; return new Promise((r) => { finish = r; }); });
    render(<BusinessFlow res={{ run_id: 621, company: "Radical Dot" }} />);
    expect(screen.getByRole("status", { name: "Writing how this startup works" })).toBeInTheDocument();
    const [problem, offer, customers] = FLOW.steps;
    hear({ pending: true, partial: { status: "ok", steps: [problem, customers], searching: ["What they offer", "How it makes money"] } });
    const labels = async () => within(await wheel()).getAllByRole("tab").map((t) => t.querySelector(".biz-node-label").textContent);
    expect(await labels()).toEqual(["The problem", "Who buys it"]);
    expect(screen.queryByRole("status", { name: "Writing how this startup works" })).toBeNull();
    expect(screen.getByText(/Still looking for: what they offer, how it makes money\./)).toBeInTheDocument();
    // The reader moves on to the second sentence; a step found later lands before it on the rim.
    fireEvent.click(screen.getByRole("tab", { name: "Who buys it" }));
    expect(panel()).toHaveTextContent("Chemical producers.");
    finish({ ...FLOW, steps: [problem, offer, customers] });
    await waitFor(async () => expect(await labels()).toEqual(["The problem", "What they offer", "Who buys it"]));
    expect(panel()).toHaveTextContent("Chemical producers.");                    // still the sentence being read
    expect(screen.getByRole("tab", { name: "Who buys it" })).toHaveAttribute("aria-selected", "true");
    expect(panel()).toHaveTextContent("3 / 3");
    expect(screen.queryByText(/Still looking for/)).toBeNull();
  });

  it("opens on the first step, even one found after the wheel was drawn, until the reader chooses", async () => {
    let hear, finish;
    api.runBusinessFlow.mockImplementation((id, onPartial) => { hear = onPartial; return new Promise((r) => { finish = r; }); });
    render(<BusinessFlow res={{ run_id: 622, company: "Radical Dot" }} />);
    const [problem, offer, customers] = FLOW.steps;
    hear({ pending: true, partial: { status: "ok", steps: [offer, customers], searching: ["The problem"] } });
    await wheel();
    expect(panel()).toHaveTextContent("A technology that turns plastic waste into chemicals.");
    finish({ ...FLOW, steps: [problem, offer, customers] });
    await waitFor(() => expect(panel()).toHaveTextContent("Mixed plastic waste cannot be recycled today."));
    expect(panel()).toHaveTextContent("1 / 3");
  });

  it("shows nothing of the last run once the run under it has no flow to show yet", async () => {
    // A refresh keeps the page mounted while its run changes: the old wheel stayed up under
    // "Available once the evaluation has finished."
    api.runBusinessFlow.mockResolvedValue(FLOW);
    const { rerender } = render(<BusinessFlow res={{ run_id: 623, company: "Radical Dot" }} />);
    await wheel();
    rerender(<BusinessFlow res={{ streaming: true, company: "Radical Dot" }} />);
    expect(screen.getByText("Available once the evaluation has finished.")).toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: /step by step/ })).toBeNull();
    rerender(<BusinessFlow res={{ run_id: 623, company: "Radical Dot" }} />);      // back on a run already read
    expect(await wheel()).toBeInTheDocument();
    expect(api.runBusinessFlow).toHaveBeenCalledTimes(1);
  });

  it("shows the chosen step's sentence and steps through them with the arrow keys", async () => {
    api.runBusinessFlow.mockResolvedValue(FLOW);
    render(<BusinessFlow res={{ run_id: 611, company: "Radical Dot" }} />);   // run ids are cached per module
    const tabs = within(await wheel()).getAllByRole("tab");
    expect(screen.getByText("Radical Dot")).toBeInTheDocument();
    expect(within(await wheel()).queryByText("Radical Dot")).toBeNull();        // the hub is not a step

    fireEvent.click(screen.getByRole("tab", { name: "Who buys it" }));
    expect(panel()).toHaveTextContent("Chemical producers.");
    expect(panel()).toHaveTextContent("3 / 3");
    expect(panel()).toHaveAccessibleName("Who buys it");

    fireEvent.keyDown(tabs[2], { key: "ArrowRight" });                          // wraps round
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[0]).toHaveFocus();
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);                    // one tab stop
    fireEvent.keyDown(tabs[0], { key: "End" });
    expect(tabs[2]).toHaveAttribute("aria-selected", "true");

    expect(screen.queryByRole("button", { name: /Next|Previous/ })).toBeNull();  // the wheel is the control
  });

  it("says when the research does not describe enough, instead of drawing a thin story", async () => {
    api.runBusinessFlow.mockResolvedValue({ status: "insufficient", steps: [], message: "The research does not describe enough of how this business works." });
    render(<BusinessFlow res={{ run_id: 602 }} />);
    expect(await screen.findByText("The research does not describe enough of how this business works.")).toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: /step by step/ })).toBeNull();
  });

  it("waits for a saved run, and shows an error instead of an empty section", async () => {
    const { unmount } = render(<BusinessFlow res={{ streaming: true }} />);
    expect(screen.getByText("Available once the evaluation has finished.")).toBeInTheDocument();
    expect(api.runBusinessFlow).not.toHaveBeenCalled();
    unmount();
    api.runBusinessFlow.mockRejectedValue(new Error("Could not write the flow"));
    render(<BusinessFlow res={{ run_id: 603 }} />);
    expect(await screen.findByText("Could not write the flow")).toBeInTheDocument();
  });
});

describe("Revenue tile", () => {
  const tile = (division) => {
    render(<OverviewTab res={{ company: "X", score: {}, traction: { divisions: division ? [division] : [] } }} />);
    return screen.getByText("Revenue").closest(".metric");
  };

  it("shows a sourced figure with its link", () => {
    const t = tile({ id: "revenue", status: "evidenced", value_eur: 1200000, basis: "arr", source_url: "https://arr.test" });
    expect(t).toHaveTextContent("€1.2M");
    expect(t).toHaveTextContent("ARR");
    expect(within(t).getByRole("link", { name: /source/ })).toHaveAttribute("href", "https://arr.test");
  });

  it("says pre-revenue only when a source says so", () => {
    expect(tile({ id: "revenue", status: "zero_evidenced", source_url: "https://pre.test" })).toHaveTextContent("Pre-revenue");
  });

  it("is a dash with no sourced revenue", async () => {
    const t = tile({ id: "revenue", status: "unknown", source_url: "" });
    expect(within(t).getByText("—")).toBeInTheDocument();
    expect(within(t).queryByRole("link")).toBeNull();
    await waitFor(() => expect(api.runBusinessFlow).not.toHaveBeenCalled());   // no run id, no request
  });

  it("estimates from sourced pre-orders when no revenue is published, and says it is not revenue", () => {
    render(<OverviewTab res={{ company: "X", score: {}, traction: { divisions: [{ id: "revenue", status: "unknown" }] },
      deep_profile: { commercial: { sales: [
        { kind: "preorders", quote: "over 1,000 pre-orders worth $12 million", amount: "$12 million", source_url: "https://po.test" },
        { kind: "units_sold", quote: "shipped 40 units to date", amount: "", source_url: "https://units.test" }] } } }} />);
    const t = screen.getByText("Revenue").closest(".metric");
    expect(t).toHaveTextContent("≈ $12 million");
    expect(t).toHaveTextContent("estimated from pre-orders, not revenue");
    expect(t).toHaveTextContent("units sold: reported");
    expect(within(t).getAllByRole("link", { name: /source/ }).map((a) => a.getAttribute("href"))).toEqual(["https://po.test", "https://units.test"]);
  });

  it("keeps a published revenue figure over any pre-orders", () => {
    render(<OverviewTab res={{ company: "X", score: {}, traction: { divisions: [{ id: "revenue", status: "evidenced", value_eur: 3e6, source_url: "https://rev.test" }] },
      deep_profile: { commercial: { sales: [{ kind: "preorders", quote: "pre-orders worth $12 million", amount: "$12 million", source_url: "https://po.test" }] } } }} />);
    const t = screen.getByText("Revenue").closest(".metric");
    expect(t).toHaveTextContent(/€3(.0)?M/);
    expect(t).not.toHaveTextContent("pre-orders");
  });
});

describe("BusinessFlow repetition", () => {
  const step = (id, label, text) => ({ id, label, text, sources: [src("E1", "summary", text)] });

  it("drops what an earlier step already said, and a step with nothing new left", async () => {
    api.runBusinessFlow.mockResolvedValue({ status: "ok", steps: [
      step("problem", "The problem", "Factories are short of labour. The provided information does not specify which ones."),
      step("offer", "What they offer", "It develops humanoid robots for industrial and commercial use; its products are Alpha Wheeled and Alpha Bipedal."),
      step("customers", "Who buys it", "Its target customers are manufacturers; Schaeffler has deployment agreements."),
      step("money", "How it makes money", "It develops humanoid robots for industrial and commercial use; its commercial deployment is hardware, and Schaeffler has deployment agreements."),
      step("how", "How it works", "It develops humanoid robots for industrial and commercial use."),
    ] });
    render(<BusinessFlow res={{ run_id: 7401, company: "Humanoid" }} />);
    const story = await screen.findByRole("tablist", { name: "How this startup works, step by step" });
    const text = (label) => {
      fireEvent.click(within(story).getByRole("tab", { name: label }));
      return screen.getByRole("tabpanel").querySelector(".biz-detail-text").firstChild.textContent;
    };
    expect(text("The problem")).toBe("Factories are short of labour.");
    expect(text("How it makes money")).toBe("Its commercial deployment is hardware.");
    expect(within(story).queryByRole("tab", { name: "How it works" })).toBeNull();
  });

  it("keeps the words before a full stop that does not end the sentence", async () => {
    // Collected by pattern, "Nebius Group N.V. sells …" lost everything up to "V."
    const sentence = "Nebius Group N.V. sells GPU capacity worth $15.5 billion to Meta.";
    api.runBusinessFlow.mockResolvedValue({ status: "ok", steps: [
      step("offer", "What they offer", sentence), step("customers", "Who buys it", "AI builders rent it by the hour.")] });
    render(<BusinessFlow res={{ run_id: 7402, company: "Nebius" }} />);
    const story = await screen.findByRole("tablist", { name: "How this startup works, step by step" });
    fireEvent.click(within(story).getByRole("tab", { name: "What they offer" }));
    expect(screen.getByRole("tabpanel").querySelector(".biz-detail-text").firstChild.textContent).toBe(sentence);
  });
});

describe("spinTo", () => {
  it("puts the chosen step at the pointer by the shortest way round", async () => {
    const { spinTo } = await import("./BusinessWheel.jsx");
    expect(spinTo(0, 0, 5)).toBe(90);                     // first step starts at the pointer
    expect(spinTo(90, 1, 5)).toBe(18);                    // next step: one fifth of a turn back
    expect(spinTo(90, 4, 5)).toBe(162);                   // last step: one fifth forward, not four back
    expect(spinTo(162, 0, 5)).toBe(90 + 0);               // and round again without unwinding
  });
});
