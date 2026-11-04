import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../../api.js";
import { ask, ixButton, mount, respondWith } from "./answerTestKit.jsx";
import { ANSWER, KIPU, MARKET, PLAN, QANT, QUESTION, SIEMENS } from "./answerFixtures.js";

vi.mock("../../api.js", () => ({ api: {
  tracxnStatus: vi.fn(), tracxnConnect: vi.fn(), tracxnDisconnect: vi.fn(), startJobs: vi.fn(), job: vi.fn(),
  solveRefine: vi.fn(), solveAsk: vi.fn(), solveNarrow: vi.fn(), solveDetails: vi.fn(), solveVerify: vi.fn(),
} }));

const table = (name = "Startups in Siemens' records") => screen.getByRole("table", { name });
const rowOf = (name, t = table()) => within(t).getAllByRole("row").find((tr) => within(tr).queryByRole("link", { name }));

async function open(result = ANSWER) {
  respondWith({ status: "complete", result }, QUESTION);
  const { container } = mount();
  await ask(container, QUESTION);
  await screen.findByRole("table", { name: "Startups in Siemens' records" });
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  api.tracxnStatus.mockResolvedValue({ connected: false });
});
afterEach(() => { vi.restoreAllMocks(); });

describe("Working with an answer", () => {
  it("narrows through the server and offers the way back", async () => {
    const narrowed = { ...ANSWER, siemens: { ...SIEMENS, total: 2, core: 2, mentions: 0, records: [QANT, KIPU] },
      views: ANSWER.views.filter((v) => v.type !== "stat"), narrowed: { text: "only Germany", filters: { countries: ["Germany"] }, before: 3 } };
    api.solveNarrow.mockResolvedValueOnce(narrowed).mockResolvedValueOnce(ANSWER);
    await open();
    await userEvent.type(screen.getByRole("textbox", { name: "Narrow these results" }), "only Germany{Enter}");
    await waitFor(() => expect(api.solveNarrow).toHaveBeenCalledWith("job1", { text: "only Germany" }));
    expect(await screen.findByText("Showing 2 of 3 — only Germany")).toBeInTheDocument();
    expect(rowOf("Qubitline")).toBeUndefined();
    fireEvent.click(ixButton("Show all"));
    await waitFor(() => expect(api.solveNarrow).toHaveBeenLastCalledWith("job1", {}));
    await waitFor(() => expect(rowOf("Qubitline")).toBeDefined());
    expect(api.startJobs).toHaveBeenCalledOnce();
  });

  it("merges a GlassDollar lookup into its row, and says when there is none", async () => {
    api.solveDetails.mockImplementation(async (job, id) => (id === "rec:q-ant"
      ? { id, status: "used", siemens_customer: true, facts: { stage: { value: "Series A", source: "glassdollar_api" } } }
      : { id, status: "rate_limited", facts: {} }));
    await open();
    fireEvent.click(ixButton("Details for Q.ANT"));
    await waitFor(() => expect(api.solveDetails).toHaveBeenCalledWith("job1", "rec:q-ant"));
    expect(await within(rowOf("Q.ANT")).findByText("Series A")).toBeInTheDocument();
    expect(within(rowOf("Q.ANT")).getByRole("cell", { name: /^Series A/ })).toHaveTextContent("GlassDollar");
    expect(within(rowOf("Q.ANT")).getByText("Siemens is a customer")).toBeInTheDocument();
    expect(within(rowOf("Q.ANT")).getByText("Database")).toBeInTheDocument();
    fireEvent.click(ixButton("Details for Qubitline"));
    expect(await screen.findByText(/GlassDollar's limit was reached/)).toBeInTheDocument();
  });

  it("exports the rows on screen as CSV, with each fact's source and each relationship's level", async () => {
    let blob = null;
    URL.createObjectURL = vi.fn((b) => { blob = b; return "blob:answer"; });
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Germany, 2 startups" }));
    fireEvent.click(ixButton("Export CSV"));
    expect(click).toHaveBeenCalledOnce();
    const text = await new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsText(blob); });
    const lines = text.replace(/^﻿/, "").split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^name,membership,quote,website,hq,hq_source,/);
    expect(lines[1]).toContain('Q.ANT,core,We build photonic quantum computing chips for industrial workloads.,https://qant.com,"Stuttgart, Germany",glassdollar_profile');
    expect(lines[1]).toContain("Works with Siemens (Sourced); Siemens Xcelerator partner (Siemens record)");
    expect(lines[2]).toMatch(/^Kipu Quantum,core,/);
  });

  it("checks up to ten market companies for a Siemens relationship and shows what was found", async () => {
    const found = { ...MARKET, verified: { checked: 10, with_relationship: 1, at: "2026-10-27T10:00:00Z" },
      companies: MARKET.companies.map((c) => (c.id === "mkt:2" ? { ...c, relationships: [{ kind: "siemens_engagement",
        label: "Works with Siemens", level: "sourced", detail: "Pilot with Siemens Mobility (2024)", url: "https://example.com/m2" }] } : c)) };
    let resolve;
    api.solveVerify.mockImplementation(() => new Promise((r) => { resolve = r; }));
    await open();
    fireEvent.click(ixButton("Check Siemens relationships (up to 10)"));
    await waitFor(() => expect(api.solveVerify).toHaveBeenCalledOnce());
    expect(api.solveVerify.mock.calls[0][1]).toEqual(MARKET.companies.slice(0, 10).map((c) => c.id));
    expect(await screen.findByText(/Checking 10 companies for a Siemens relationship/)).toBeInTheDocument();
    resolve({ ...ANSWER, market: found });
    const market = await screen.findByRole("table", { name: "Companies Tracxn returned" });
    const m2 = rowOf("Quantum Market 2", market);
    expect(await within(m2).findByText("Sourced")).toBeInTheDocument();
    const section = screen.getByRole("region", { name: "The wider market" });
    expect(within(section).getByText(/checked have a sourced Siemens relationship/).closest("[role=status]")).toHaveTextContent("1 of 10");
    expect(screen.getByRole("region", { name: "Quantum startups with a Siemens relationship" })).toHaveTextContent(/1 of 10/);
  });

  it("says Tracxn is not connected rather than showing a market figure", async () => {
    await open({ ...ANSWER, market: { provider: "tracxn", status: "not_connected", total: null, companies: [] },
      views: ANSWER.views.map((v) => (v.type === "stat" ? { ...v, secondary: null } : v)).filter((v) => v.type !== "compare"),
      notes: ["Tracxn is not connected, so there is no market-wide count."] });
    expect(screen.getByText(/Tracxn is not connected, so there is no market-wide figure or company list/)).toBeInTheDocument();
    expect(screen.getByText("No market-wide figure for this question.")).toBeInTheDocument();
    expect(screen.queryByText("312")).toBeNull();
  });

  it("answers a lookup question with its source, and says it is looking while it runs", async () => {
    const LOOKUP = { ...PLAN, intent: "lookup", company: "Q.ANT", topic: "", understanding: {} };
    respondWith({ status: "running", partial: { plan: LOOKUP } });
    const { container } = mount();
    await ask(container, "How much has Q.ANT raised?");
    expect(await screen.findByText("Looking it up…")).toBeInTheDocument();
    expect(screen.getByText("Looking up Q.ANT.")).toBeInTheDocument();
    respondWith({ status: "complete", result: { kind: "lookup", question: "How much has Q.ANT raised?", plan: LOOKUP,
      answer: { answer: "Q.ANT has raised EUR 62 million [1].", source: "Tracxn", provider: "tracxn", note: "",
        evidence: [{ title: "Q.ANT funding rounds", url: "https://tracxn.com/q-ant", snippet: "" }] } } });
    expect(await screen.findByText(/Q.ANT has raised EUR 62 million/, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Sources" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Ask a question about these startups" })).toBeNull();
  });

  it("still shows a problem search as the two ranked lists", async () => {
    respondWith({ status: "complete", result: { problem: "predict failures", interpretation: { restatement: "Predictive maintenance.", facets: [] },
      applicants: [{ id: "app:1", name: "Sensei Labs", source: "applications", band: "strong", facts: {} }], market: [],
      sources: [{ provider: "applications", status: "used" }] } });
    const { container } = mount();
    await ask(container, "predict failures");
    expect(await screen.findByRole("heading", { name: /Startups that applied to Siemens/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /From the market/ })).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Startups in Siemens' records" })).toBeNull();
  });
});
