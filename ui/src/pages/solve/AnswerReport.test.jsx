import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../../api.js";
import { ask, ixButton, mount, respondWith } from "./answerTestKit.jsx";
import { ANSWER, PLAN, QUESTION, SIEMENS } from "./answerFixtures.js";

const SIEMENS_TITLE = PLAN.restated;

vi.mock("../../api.js", () => ({ api: {
  tracxnStatus: vi.fn(), tracxnConnect: vi.fn(), tracxnDisconnect: vi.fn(), startJobs: vi.fn(), job: vi.fn(),
  solveRefine: vi.fn(), solveAsk: vi.fn(), solveNarrow: vi.fn(), solveDetails: vi.fn(), solveVerify: vi.fn(),
} }));

const table = () => screen.getByRole("table", { name: "Startups in Siemens' records" });
const rowOf = (name) => within(table()).getAllByRole("row").find((tr) => within(tr).queryByRole("link", { name }));
const namesInTable = () => within(table()).getAllByRole("rowheader").map((th) => th.querySelector("a").textContent);

async function open(result = ANSWER) {
  respondWith({ status: "complete", result }, QUESTION);
  const { container } = mount();
  await ask(container, QUESTION);
  await screen.findByRole("table", { name: "Startups in Siemens' records" });
  return container;
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  api.tracxnStatus.mockResolvedValue({ connected: false });
});

describe("An answer reads as a report", () => {
  it("leads with the count, its split and Tracxn's figure labelled with what it does not cover", async () => {
    await open();
    const stat = screen.getByRole("region", { name: "Quantum startups with a Siemens relationship" });
    expect(within(stat).getByText("3")).toBeInTheDocument();
    expect(within(stat).getByRole("img", { name: "2 core, 1 mentions it" })).toBeInTheDocument();
    expect(within(stat).getByText("312")).toBeInTheDocument();
    expect(within(stat).getByText("Tracxn's figure, not filtered by Siemens relationship")).toBeInTheDocument();
    expect(screen.getByText(/Three quantum startups in Siemens' records/)).toBeInTheDocument();
  });

  it("says how the question was understood, in words, with its assumptions", async () => {
    await open();
    expect(screen.getByText(/Counting startups working on quantum computing where Siemens' records show/)).toBeInTheDocument();
    expect(screen.getByText(/“Works with Siemens”, .* or “Siemens is a customer”/)).toBeInTheDocument();
    expect(screen.getByText(/'Collaboration' read as/)).toBeInTheDocument();
  });

  it("re-asks with the reviewer's choice when the question was ambiguous", async () => {
    await open();
    fireEvent.click(ixButton("Yes"));
    await waitFor(() => expect(api.startJobs).toHaveBeenCalledTimes(2));
    expect(api.startJobs.mock.calls[1][0].problem).toBe(`${QUESTION} — Count applications to Siemens as collaboration: Yes`);
  });

  it("lists every startup with its quote, facts and sources, and relationships by evidence level", async () => {
    await open();
    expect(namesInTable()).toEqual(["Q.ANT", "Kipu Quantum", "Qubitline"]);
    const qant = rowOf("Q.ANT");
    expect(within(qant).getByRole("link", { name: "Q.ANT" })).toHaveAttribute("href", "/startup/12");
    expect(within(qant).getByText("We build photonic quantum computing chips for industrial workloads.")).toBeInTheDocument();
    expect(within(qant).getByRole("cell", { name: /Stuttgart, Germany/ })).toHaveTextContent("GlassDollar");
    expect(within(qant).getByRole("cell", { name: /^2018/ })).toHaveTextContent("Self-reported");
    expect(within(qant).getByText("Sourced")).toBeInTheDocument();
    expect(within(qant).getByText("Siemens record")).toBeInTheDocument();
    expect(within(qant).getByRole("link", { name: "Source: Works with Siemens" }))
      .toHaveAttribute("href", "https://example.com/qant-siemens-pilot");
    expect(within(rowOf("Qubitline")).getByRole("cell", { name: /Siemens is a customer/ })).toHaveTextContent("Self-reported");
    expect(within(rowOf("Qubitline")).getByRole("link", { name: "Qubitline" })).toHaveAttribute("href", "/startup/new?name=Qubitline");
  });

  it("sorts by a column header, and says so to assistive technology", async () => {
    await open();
    const founded = within(table()).getByRole("columnheader", { name: /Founded/ });
    await userEvent.click(within(founded).getByRole("button"));
    expect(founded).toHaveAttribute("aria-sort", "ascending");
    expect(namesInTable()).toEqual(["Q.ANT", "Kipu Quantum", "Qubitline"]);
    await userEvent.click(within(founded).getByRole("button"));
    expect(founded).toHaveAttribute("aria-sort", "descending");
    expect(namesInTable()).toEqual(["Qubitline", "Kipu Quantum", "Q.ANT"]);
  });

  it("filters the table from a bar and from an evidence segment, and clears back to all", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "France, 1 startup" }));
    expect(namesInTable()).toEqual(["Qubitline"]);
    expect(screen.getByText("Where they are: France")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "France, 1 startup" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "Siemens is a customer, Sourced: 1 startup" }));
    expect(namesInTable()).toEqual(["Kipu Quantum"]);
    fireEvent.click(ixButton("Clear filter"));
    expect(namesInTable()).toHaveLength(3);
    expect(screen.queryByText(/Siemens is a customer · Sourced/)).toBeNull();
  });

  it("filters by a founding period from the column chart", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "2015–2019, 2 startups" }));
    expect(namesInTable()).toEqual(["Q.ANT", "Kipu Quantum"]);
  });

  it("states a tiny share as a ratio in words, since its bar would read as nothing", async () => {
    await open();
    const compare = screen.getByRole("figure", { name: "Siemens' view of the market" });
    expect(within(compare).getByText("3 of 312")).toBeInTheDocument();
    expect(within(compare).getByText("about 1.0%")).toBeInTheDocument();
  });

  it("shows how it was answered, collapsed, with each agent's step", async () => {
    await open();
    const trace = screen.getByText(/How this was answered · 4 steps · 4.4s/);
    expect(trace.closest("details")).not.toHaveAttribute("open");
    const steps = within(screen.getByRole("list", { name: "Steps of the answer" })).getAllByRole("listitem");
    expect(steps.map((li) => li.querySelector(".viz-step-role").textContent)).toEqual([
      "Understood the question", "Counted Siemens' records", "Asked the market (Tracxn)", "Chose the charts and wrote the summary"]);
    expect(within(steps[1]).getByText("3 of 74 records matched")).toBeInTheDocument();
  });

  it("draws the final layout with placeholders while running, then the Siemens half before the market", async () => {
    respondWith({ status: "running", partial: { plan: PLAN } }, QUESTION);
    const { container } = mount();
    await ask(container, QUESTION);
    expect(await screen.findByText("Counting Siemens' records…")).toBeInTheDocument();
    expect(screen.getByText("Finding the startups…")).toBeInTheDocument();
    expect(screen.getByText(/How this is being answered — counting Siemens' records…/)).toBeInTheDocument();
    respondWith({ status: "running", partial: { plan: PLAN, siemens: SIEMENS, agents: ANSWER.agents.slice(0, 2) } }, QUESTION);
    expect(await screen.findByRole("table", { name: "Startups in Siemens' records" }, { timeout: 4000 })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: SIEMENS_TITLE })).getByText("3")).toBeInTheDocument();
    expect(screen.getAllByText(/Asking Tracxn for the market/).length).toBeGreaterThan(0);
    expect(screen.getByText(/How this is being answered — asking the market…/)).toBeInTheDocument();
    // The charts wait for the analyst's choice instead of appearing and then changing.
    expect(screen.queryByRole("button", { name: "Germany, 2 startups" })).toBeNull();
    expect(screen.queryByText(/Searching the applications/)).toBeNull();
  });
});
