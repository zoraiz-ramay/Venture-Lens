import React from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Explore from "./Explore.jsx";
import { AppProvider } from "../state.jsx";
import { api } from "../api.js";

/**
 * The Database page lists every database the app reads, and each reference catalog is searchable
 * by anyone signed in, at its own URL.
 */
const LIST = {
  databases: [
    { id: "applications", label: "Startup applications", count: 428, available: true },
    { id: "tools", label: "Siemens tools", count: 2923, available: true },
  ],
  live: [{ id: "glassdollar", label: "GlassDollar", available: false, description: "The live startup database." }],
};
const SENSEI = { id: "1", title: "Sensei Labs", text: "Anomaly detection", more: "We detect anomalies in machine data.",
  url: "https://sensei.example", evaluate: "Sensei Labs", cells: { hq: "Munich, Germany" } };
const COLUMNS = [{ key: "stage", label: "Stage", source: "Application" }, { key: "hq", label: "HQ", source: "GlassDollar profile" }];
const page = (entries, total = entries.length) => ({ id: "applications", label: "Startup applications", available: true,
  description: "Startups that applied to Siemens.", source: "glassdollar_applications.xlsx", columns: COLUMNS,
  total, offset: 0, entries });

vi.mock("../api.js", () => ({
  api: {
    departments: vi.fn(async () => ({ departments: [] })),
    myRuns: vi.fn(async () => ({ runs: [] })),
    search: vi.fn(async () => ({ results: [] })),
    views: vi.fn(async () => ({ views: [] })),
    databases: vi.fn(),
    database: vi.fn(),
  },
}));

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{loc.pathname + loc.search}</output>;
}
const open = (url) => render(
  <AppProvider><MemoryRouter initialEntries={[url]}>
    <Routes><Route path="/explore" element={<><Explore /><Where /></>} />
      <Route path="/startup/new" element={<Where />} /></Routes>
  </MemoryRouter></AppProvider>);

beforeEach(() => {
  vi.clearAllMocks();
  api.databases.mockResolvedValue(LIST);
  api.database.mockResolvedValue(page([SENSEI]));
});

describe("Database page", () => {
  it("names every database, with its size, beside the companies grid, and the live services it cannot browse", async () => {
    open("/explore");
    const nav = await screen.findByRole("navigation", { name: "Databases" });
    await within(nav).findByRole("link", { name: /Siemens tools\s*2,923/ });
    expect(within(nav).getByRole("link", { name: "Evaluated startups" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: /Startup applications/ })).toHaveAttribute("href", "/explore?db=applications");
    expect(screen.getByText("GlassDollar").closest("span")).toHaveTextContent("GlassDollar (not configured here)");
  });

  it("opens a catalog at its own URL as a table, a column per field with its source in the heading", async () => {
    open("/explore?db=applications");
    const table = await screen.findByRole("table", { name: "Startup applications results" });
    expect(api.database).toHaveBeenCalledWith("applications", "");
    expect(screen.getByText("glassdollar_applications.xlsx")).toBeInTheDocument();
    const headings = within(table).getAllByRole("columnheader").map((th) => th.textContent);
    expect(headings).toEqual(["Name", "Description", "StageApplication", "HQGlassDollar profile", "Actions"]);
    const [, row] = within(table).getAllByRole("row");
    const cells = within(row).getAllByRole("cell").map((td) => td.textContent);
    // A field the entry does not hold is a dash, never a blank that reads as "not loaded".
    expect(cells).toEqual(["Anomaly detection", "—", "Munich, Germany", "Evaluate"]);
    expect(within(row).getByRole("rowheader")).toHaveTextContent("Sensei Labs");
    expect(within(row).getByRole("link", { name: "Sensei Labs" })).toHaveAttribute("href", "https://sensei.example");
    // The full pitch the row is searched by is on hover, behind the short description.
    expect(within(row).getByText("Anomaly detection")).toHaveAttribute("title", "We detect anomalies in machine data.");
    expect(await screen.findByRole("link", { name: /Startup applications/ })).toHaveAttribute("aria-current", "page");
  });

  it("searches once typing stops, keeps the query in the URL, and says when nothing matches", async () => {
    const user = userEvent.setup();
    open("/explore?db=applications");
    await screen.findByRole("table", { name: "Startup applications results" });
    api.database.mockResolvedValue(page([]));
    await user.type(screen.getByRole("searchbox", { name: "Search Startup applications" }), "quantum robots");
    await waitFor(() => expect(api.database).toHaveBeenLastCalledWith("applications", "quantum robots"));
    // One request for the whole phrase, not one per letter.
    expect(api.database).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("where")).toHaveTextContent("/explore?db=applications&q=quantum+robots");
    expect(await screen.findByText(/No entry holds every word of "quantum robots"/)).toBeInTheDocument();
  });

  it("pages through a long catalog and evaluates an application from its card", async () => {
    const user = userEvent.setup();
    api.database.mockResolvedValueOnce(page([SENSEI], 2)).mockResolvedValueOnce(page([{ ...SENSEI, id: "2", title: "VisionCo", evaluate: "VisionCo" }], 2));
    open("/explore?db=applications");
    await user.click(await screen.findByRole("button", { name: "Show more" }));
    await screen.findByRole("link", { name: "VisionCo" });
    expect(api.database).toHaveBeenLastCalledWith("applications", "", 1);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Evaluate VisionCo" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/startup/new?name=VisionCo");
  });

  it("shows an unreadable catalog as unavailable with the reason, and a failed request as an error", async () => {
    api.database.mockResolvedValueOnce({ id: "tools", label: "Siemens tools", available: false, reason: "tools catalog file not found", total: 0, entries: [] });
    const { unmount } = open("/explore?db=tools");
    expect(await screen.findByText("Siemens tools is not available here")).toBeInTheDocument();
    expect(screen.getByText("tools catalog file not found")).toBeInTheDocument();
    unmount();
    api.database.mockRejectedValueOnce(new Error("Network down"));
    open("/explore?db=tools");
    expect(await screen.findByText(/Network down/)).toBeInTheDocument();
  });
});
