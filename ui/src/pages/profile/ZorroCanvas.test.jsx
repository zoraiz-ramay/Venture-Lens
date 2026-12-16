import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* Zorro's canvas: the tables and charts a reviewer asked him for, each with its sources. */
vi.mock("../../api.js", () => ({ api: { ask: vi.fn(), myFields: vi.fn(async () => ({ fields: [] })), clearMyField: vi.fn(),
  myCanvas: vi.fn(), removeCanvas: vi.fn(async () => ({ items: [] })), restyleCanvas: vi.fn() } }));

import { api } from "../../api.js";
import { ZorroProvider } from "../../components/zorro/Zorro.jsx";
import ZorroCanvas from "./ZorroCanvas.jsx";
import { restyleFromText } from "../../components/zorro/canvasEdits.js";

const SRC = [{ title: "Reuters", url: "https://reuters.test/a" }];
const BAR = { id: 1, type: "bar", title: "Funding raised", unit: "$M", note: "Disclosed rounds only.", sources: SRC,
  labels: ["Humanoid", "Figure"], series: [{ name: "Raised", values: [152, 1675] }] };
const LINE = { id: 2, type: "line", title: "Funding by year", unit: "$B", note: "", sources: SRC,
  labels: ["2024", "2025"], series: [{ name: "Humanoid robotics", values: [1.1, 3] }, { name: "Industrial robots", values: [2, 2.4] }] };
const TABLE = { id: 3, type: "table", title: "Competitors", unit: "", note: "", sources: SRC,
  columns: ["Company", "Founded"], rows: [["Figure", "2022"], ["Apptronik", "2016"]] };
const RES = { run_id: 7, company: "Humanoid", trend: { niche: "humanoid robotics" } };

const page = () => render(<ZorroProvider runId={7} company="Humanoid"><ZorroCanvas res={RES} /></ZorroProvider>);

beforeEach(() => { vi.clearAllMocks(); window.localStorage.clear(); });

describe("Zorro canvas", () => {
  it("draws the reviewer's tables and charts, each with its sources", async () => {
    api.myCanvas.mockResolvedValue({ items: [BAR, LINE, TABLE] });
    page();
    const bar = (await screen.findByRole("heading", { name: /Funding raised/ })).closest("article");
    expect(within(bar).getByRole("img", { name: "Funding raised" })).toBeInTheDocument();
    expect(bar.querySelectorAll(".zc-mark")).toHaveLength(2);
    expect(within(bar).getByText("Figure: 1,675 $M")).toBeInTheDocument();             // each mark's tooltip
    expect(within(bar).getByRole("link", { name: "Source 1: Reuters" })).toHaveAttribute("href", "https://reuters.test/a");
    expect(bar.querySelector(".zc-legend")).toBeNull();                               // one series: no legend
    expect(bar).toHaveTextContent("Disclosed rounds only.");

    const line = screen.getByRole("heading", { name: /Funding by year/ }).closest("article");
    expect(line.querySelectorAll(".zc-line")).toHaveLength(2);
    expect(line.querySelector(".zc-legend")).toHaveTextContent("Humanoid roboticsIndustrial robots");
    expect(within(line).getByRole("table", { hidden: true })).toBeInTheDocument();     // the numbers, for screen readers

    const table = screen.getByRole("heading", { name: /Competitors/ }).closest("article");
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(table).toHaveTextContent("Apptronik");
  });

  it("removes a card", async () => {
    api.myCanvas.mockResolvedValue({ items: [BAR] });
    page();
    fireEvent.click(await screen.findByRole("button", { name: "Remove Funding raised" }));
    expect(screen.queryByRole("heading", { name: /Funding raised/ })).toBeNull();
    expect(api.removeCanvas).toHaveBeenCalledWith(7, 1);
  });

  it("offers Zorro's drawing questions when empty, and a drawn reply lands on the canvas", async () => {
    api.myCanvas.mockResolvedValue({ items: [] });
    api.ask.mockResolvedValue({ answer: "Figure has raised the most [1].", provider: "web", evidence: SRC, canvas_item: BAR });
    page();
    expect(await screen.findByText(/Compare Humanoid with its competitors/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Customize your search with Zorro/ }));
    const chat = screen.getByRole("dialog", { name: "Zorro" });
    fireEvent.click(within(chat).getByRole("button", { name: "Compare Humanoid's funding with its closest competitors as a bar chart" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: /Funding raised/ })).toBeInTheDocument());
    expect(within(chat).getByText(/Drawn on your canvas/)).toHaveTextContent("Funding raised");
    expect(api.ask.mock.calls[0][3]).toBe("zorro");
  });

  it("opens Zorro from one large tile with six questions, web and database alike", async () => {
    api.myCanvas.mockResolvedValue({ items: [BAR] });
    page();
    await screen.findByRole("heading", { name: /Funding raised/ });
    const tile = screen.getByRole("button", { name: /Customize your search with Zorro/ });
    expect(tile.closest(".zc-grid").lastElementChild).toBe(tile);              // the next empty spot, after the charts
    fireEvent.click(tile);
    const chips = within(within(screen.getByRole("dialog", { name: "Zorro" })).getByLabelText("Suggested questions"))
      .getAllByRole("button").map((b) => b.textContent);
    expect(chips).toHaveLength(6);
    expect(chips).toContain("Compare Humanoid's funding with its closest competitors as a bar chart");
    expect(chips.some((c) => /our database/.test(c))).toBe(true);
  });

  it("shows Zorro's refusal plainly when asked for something outside his scope", async () => {
    api.myCanvas.mockResolvedValue({ items: [] });
    const refusal = "I only help with this startup, its industry and the companies around it.";
    api.ask.mockResolvedValue({ answer: refusal, provider: "zorro", evidence: [], refused: true });
    page();
    fireEvent.click(await screen.findByRole("button", { name: /Customize your search with Zorro/ }));
    const chat = screen.getByRole("dialog", { name: "Zorro" });
    fireEvent.change(within(chat).getByRole("textbox", { name: "Ask Zorro" }), { target: { value: "write a python script" } });
    fireEvent.click(chat.querySelector(".zorro-input ix-icon-button"));
    expect(await within(chat).findByText(refusal)).toBeInTheDocument();
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("restyles a chart from its own controls, in place, without asking Zorro", async () => {
    api.myCanvas.mockResolvedValue({ items: [BAR] });
    api.restyleCanvas.mockImplementation(async (_run, id, patch) => ({ item: { ...BAR, id, style: { color_by: patch.color_by } } }));
    page();
    const card = (await screen.findByRole("heading", { name: /Funding raised/ })).closest("article");
    fireEvent.click(within(card).getByRole("button", { name: "Colour each bar" }));
    await waitFor(() => expect(card.querySelector(".zc-s2")).not.toBeNull());           // Figure's bar, its own hue
    expect(api.restyleCanvas).toHaveBeenCalledWith(7, 1, { color_by: "category" });
    expect(within(card).getByRole("button", { name: "Colour each bar" })).toHaveAttribute("aria-pressed", "true");
    expect(api.ask).not.toHaveBeenCalled();
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });

  it("a follow-up restyle is applied free; a content change revises the same chart", async () => {
    api.myCanvas.mockResolvedValue({ items: [] });
    api.ask.mockResolvedValueOnce({ answer: "Drawn [1].", provider: "web", evidence: SRC, canvas_item: BAR });
    api.restyleCanvas.mockResolvedValue({ item: { ...BAR, style: { color_by: "category" } } });
    page();
    fireEvent.click(await screen.findByRole("button", { name: /Customize your search with Zorro/ }));
    const chat = screen.getByRole("dialog", { name: "Zorro" });
    const say = (text) => {
      fireEvent.change(within(chat).getByRole("textbox", { name: "Ask Zorro" }), { target: { value: text } });
      fireEvent.click(chat.querySelector(".zorro-input ix-icon-button"));
    };
    say("Compare their funding as a bar chart");
    await screen.findByRole("heading", { name: /Funding raised/ });
    say("update the colors of bars for each competitor");
    expect(await within(chat).findByText("Done: each bar in its own colour.")).toBeInTheDocument();
    expect(api.ask).toHaveBeenCalledTimes(1);                                            // no second search

    api.ask.mockResolvedValueOnce({ answer: "Added Agility [1].", provider: "web", evidence: SRC,
      canvas_item: { ...BAR, labels: [...BAR.labels, "Agility"], series: [{ name: "Raised", values: [152, 1675, 400] }] } });
    say("Add Agility Robotics too");
    await waitFor(() => expect(api.ask).toHaveBeenCalledTimes(2));
    const [question, , , persona, target] = api.ask.mock.calls[1];
    expect(question).toMatch(/^Add Agility Robotics too\nCURRENT CHART: \{/);
    expect([persona, target]).toEqual(["zorro", 1]);
    await waitFor(() => expect(screen.getByRole("heading", { name: /Funding raised/ }).closest("article").querySelectorAll(".zc-mark")).toHaveLength(3));
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });
});

describe("restyleFromText", () => {
  it("recognises only requests about how the chart is drawn", () => {
    expect(restyleFromText("update the colors of bars for each competitor", BAR)).toEqual({ color_by: "category" });
    expect(restyleFromText("use a different colour for each bar", BAR)).toEqual({ color_by: "category" });
    expect(restyleFromText("show it as a line chart", BAR)).toEqual({ type: "line" });
    expect(restyleFromText("use the same colour for each bar", BAR)).toEqual({ color_by: "series" });
    expect(restyleFromText("sort smallest first", BAR)).toEqual({ sort: "asc" });
    expect(restyleFromText("highlight Humanoid", BAR)).toEqual({ highlight: "Humanoid" });
    expect(restyleFromText("add Agility in a different colour", BAR)).toBeNull();          // changes the figures
    expect(restyleFromText("highlight Tesla", BAR)).toBeNull();                            // not on the chart
    expect(restyleFromText("different colour for each bar", LINE)).toBeNull();             // two series
    expect(restyleFromText("what does this show?", BAR)).toBeNull();
  });
});
