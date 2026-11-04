import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import Admin from "./Admin.jsx";
import { api } from "../api.js";
import { getShadowRole, findShadowText } from "../test/shadow.js";

/**
 * The admin page is now the place access is granted, so the behaviour that matters is who
 * can be removed and who cannot.
 *
 * ADMIN_UPNS-seeded admins exist so a deployment can never end up with nobody able to
 * administer it. The server refuses to revoke them; if the page offered the control anyway,
 * the only way to find that out would be to press it and read an error. So the assertion
 * here is about the control being *absent*, not disabled.
 */
const OVERVIEW = {
  window_days: 30,
  users: { total: 2, recent: 1, searched_recent: 1 }, sessions: { total: 5 }, searches: { total: 9 },
  companies: { searched: 3, evaluated: 3 }, cache_hit_rate: 0.5,
  per_user: [], top_companies: [],
};

const ADMINS = {
  you: "e2e.reviewer@siemens.com",
  admins: [
    { upn: "e2e.reviewer@siemens.com", source: "env", granted_by: "", granted_at: "", note: "" },
    { upn: "colleague@siemens.com", source: "db", granted_by: "e2e.reviewer@siemens.com",
      granted_at: "2026-08-12T09:00:00+00:00", note: "" },
  ],
};

const renderAdmin = () => render(<MemoryRouter><Admin /></MemoryRouter>).container;

// IxInput has `encapsulation: "shadow"` (input.js), so its <label> and the native <input> it
// labels both live in a shadow root — screen.getByLabelText only ever walks the light DOM and
// finds neither. The shadow-piercing role query is the fix; the accessible name still comes
// from the `label` prop, so the query by name is unchanged from what getByLabelText expressed.
const grantField = (container) => getShadowRole(container, "textbox", { name: /sign-in name/i });
// IxButton (button.js) is also shadow-encapsulated — its rendered <button> is not a light-DOM
// descendant either, so the "Grant access" click needs the same shadow-piercing query.
const grantButton = (container) => getShadowRole(container, "button", { name: /grant access/i });

// Matched on the first cell, scoped to the administrators table: the granting admin's own
// name also appears in the "granted by" column, so a bare getByText finds two elements.
const rowFor = (upn) => {
  const table = screen.getByRole("heading", { name: /^administrators/i })
    .closest(".panel").querySelector("table");
  const row = within(table).getAllByRole("row")
    .find((r) => r.querySelector("td")?.textContent.startsWith(upn));
  if (!row) throw new Error(`no administrators row for ${upn}`);
  return row;
};

beforeEach(() => {
  vi.spyOn(api, "adminOverview").mockResolvedValue(OVERVIEW);
  vi.spyOn(api, "adminSearches").mockResolvedValue({ searches: [] });
  vi.spyOn(api, "runs").mockResolvedValue({ runs: [] });
  vi.spyOn(api, "adminList").mockResolvedValue(ADMINS);
});

afterEach(() => vi.restoreAllMocks());

describe("Admin — administrators", () => {
  it("lists both sources and says which is which", async () => {
    renderAdmin();
    await screen.findByRole("heading", { name: /administrators/i });

    expect(within(rowFor("e2e.reviewer@siemens.com")).getByText(/server setting/i)).toBeInTheDocument();
    expect(within(rowFor("colleague@siemens.com")).getByText(/granted in app/i)).toBeInTheDocument();
  });

  it("offers no remove control for a server-setting admin", async () => {
    renderAdmin();
    await screen.findByRole("heading", { name: /administrators/i });

    // The server would refuse this, so the button must not exist at all.
    expect(
      within(rowFor("e2e.reviewer@siemens.com")).queryByRole("button", { name: /remove/i }),
    ).not.toBeInTheDocument();
    expect(
      within(rowFor("colleague@siemens.com")).getByRole("button", { name: /remove/i }),
    ).toBeInTheDocument();
  });

  it("grants access and re-reads the list rather than guessing the new state", async () => {
    const grant = vi.spyOn(api, "adminGrant").mockResolvedValue({ upn: "new@siemens.com" });
    const container = renderAdmin();
    await screen.findByRole("heading", { name: /administrators/i });

    await userEvent.type(grantField(container), "new@siemens.com");
    await userEvent.click(grantButton(container));

    expect(grant).toHaveBeenCalledWith("new@siemens.com");
    // Two calls: the initial load and the reload after the change.
    await waitFor(() => expect(api.adminList).toHaveBeenCalledTimes(2));
  });

  it("surfaces a refused grant instead of clearing the field", async () => {
    vi.spyOn(api, "adminGrant").mockRejectedValue(new Error("already an administrator"));
    const container = renderAdmin();
    await screen.findByRole("heading", { name: /administrators/i });

    const field = grantField(container);
    await userEvent.type(field, "colleague@siemens.com");
    await userEvent.click(grantButton(container));

    expect(await screen.findByText(/already an administrator/i)).toBeInTheDocument();
    expect(field).toHaveValue("colleague@siemens.com");
  });

  it("explains a 403 rather than showing an error box", async () => {
    const forbidden = Object.assign(new Error("Administrator access required."), { status: 403 });
    api.adminOverview.mockRejectedValue(forbidden);
    api.adminSearches.mockRejectedValue(forbidden);
    api.runs.mockRejectedValue(forbidden);
    api.adminList.mockRejectedValue(forbidden);

    const container = renderAdmin();
    // IxEmptyState (empty-state.js) is also shadow-encapsulated, so its header text needs the
    // same shadow-piercing query as the grant field above.
    expect(await findShadowText(container, /administrator access required/i)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /^administrators/i })).not.toBeInTheDocument();
  });

  it("says so when the deployment has no administrators at all", async () => {
    api.adminList.mockResolvedValue({ you: "", admins: [] });
    renderAdmin();
    expect(await screen.findByText(/nobody is an administrator/i)).toBeInTheDocument();
  });
});

/**
 * Three sign-in numbers sit together on this page because each is misleading alone: five
 * sign-ins by one person and five by five people are the same total and different facts.
 */
describe("Admin — sign-in metrics", () => {
  // "Reviewers" is both a stat label and the heading of the table below it, so the lookup is
  // pinned to the label element rather than to the text.
  const tile = (label) => [...document.querySelectorAll("ix-kpi")].find((el) => el.label === label);

  it("separates how many people from how many sign-ins", async () => {
    renderAdmin();
    await waitFor(() => expect(tile("Reviewers")).toBeTruthy());

    expect(await findShadowText(tile("Reviewers"), "2")).toBeInTheDocument();
    expect(await findShadowText(tile("Sign-ins"), "5")).toBeInTheDocument();
  });

  it("reports unique sign-ins for the window, labelled with its length", async () => {
    renderAdmin();
    await waitFor(() => expect(tile("Signed in (30d)")).toBeTruthy());
    expect(await findShadowText(tile("Signed in (30d)"), "1")).toBeInTheDocument();
  });

  it("lists a reviewer who signed in but never searched", async () => {
    api.adminOverview.mockResolvedValue({
      ...OVERVIEW,
      per_user: [{ oid: "oid-lurker", upn: "lurker@siemens.com", sign_ins: 2, searches: 0,
                   companies: 0, last_seen: "", last_sign_in: "2026-08-14T09:00:00+00:00" }],
    });
    renderAdmin();

    const row = (await screen.findByText("lurker@siemens.com")).closest("tr");
    const cells = within(row).getAllByRole("cell").map((c) => c.textContent);
    // Sign-ins is a real count; the search columns show an em dash rather than a 0 that
    // would read as "searched nothing" instead of "has not searched".
    expect(cells[1]).toBe("2");
    expect(cells[2]).toBe("—");
    expect(cells[3]).toBe("—");
    expect(cells[4]).toContain("2026-08-14");
  });
});

describe("Admin — how long a search took", () => {
  const tile = (label) => [...document.querySelectorAll("ix-kpi")].find((el) => el.label === label);

  it("shows the typical evaluation time for the window", async () => {
    api.adminOverview.mockResolvedValue({ ...OVERVIEW, evaluation_time: { timed: 3, median_ms: 68_600, longest_ms: 200_000 } });
    renderAdmin();
    await waitFor(() => expect(tile("Typical evaluation time (30d)")).toBeTruthy());
    expect(await findShadowText(tile("Typical evaluation time (30d)"), "1m 09s")).toBeInTheDocument();
  });

  it("times each search, and leaves an untimed one blank rather than instant", async () => {
    api.adminSearches.mockResolvedValue({ searches: [
      { id: 2, user_upn: "a@siemens.com", query: "wandelbots", company: "Wandelbots", served_from: "fresh",
        created_at: "2026-10-07T09:00:00+00:00", duration_ms: 72_400 },
      { id: 1, user_upn: "a@siemens.com", query: "phena", company: "Phena", served_from: "cache",
        created_at: "2026-10-06T09:00:00+00:00", duration_ms: null },
    ] });
    renderAdmin();
    const took = async (query) => {
      const cells = within((await screen.findByText(query)).closest("tr")).getAllByRole("cell");
      return cells[cells.length - 1].textContent;
    };
    expect(await took("wandelbots")).toBe("1m 12s");
    expect(await took("phena")).toBe("—");
  });
});

/**
 * Every usage list pages at ten, and a reviewer's name narrows "All companies evaluated" to the
 * companies that reviewer checked. The lists are uncapped server-side, so paging is the only
 * thing between a long tenant and an unreadable page.
 */
describe("Admin — reviewers and the companies they checked", () => {
  const reviewer = (i, names = []) => ({ oid: `oid-${i}`, upn: `r${i}@siemens.com`, sign_ins: 1,
    searches: names.length, companies: names.length, last_sign_in: "", company_names: names });
  const run = (id, company) => ({ id, company, pillar: "Connect", final_score: 70, hq: "", created_at: "2026-10-01" });
  const panel = (heading) => screen.getByRole("heading", { name: heading }).closest(".panel");
  const bodyRows = (el) => el.querySelectorAll("tbody tr").length;

  it("lists an eleventh reviewer behind show more, and collapses again", async () => {
    api.adminOverview.mockResolvedValue({ ...OVERVIEW,
      per_user: Array.from({ length: 11 }, (_, i) => reviewer(i)) });
    renderAdmin();
    await screen.findByRole("heading", { name: "Reviewers (11)" });
    const reviewers = panel("Reviewers (11)");
    expect(bodyRows(reviewers)).toBe(10);
    expect(within(reviewers).queryByText("r10@siemens.com")).not.toBeInTheDocument();

    await userEvent.click(within(reviewers).getByRole("button", { name: "Show more (1)" }));
    expect(within(reviewers).getByText("r10@siemens.com")).toBeInTheDocument();
    await userEvent.click(within(reviewers).getByRole("button", { name: "Show less" }));
    expect(bodyRows(reviewers)).toBe(10);
  });

  it("narrows the companies to the selected reviewer's, and back to all", async () => {
    api.adminOverview.mockResolvedValue({ ...OVERVIEW,
      per_user: [reviewer(1, ["aeroview"]), reviewer(2, ["Phena", "Wandelbots"])] });
    api.runs.mockResolvedValue({ runs: [run(3, "Wandelbots"), run(2, "Phena"), run(1, "Aeroview")] });
    renderAdmin();
    await screen.findByRole("heading", { name: "All companies evaluated (3)" });

    await userEvent.click(screen.getByRole("button", { name: "r1@siemens.com" }));
    const mine = panel("Companies evaluated by r1@siemens.com (1)");
    expect(within(mine).getByText("Aeroview")).toBeInTheDocument();       // matched case-blind
    expect(within(mine).queryByText("Phena")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "r1@siemens.com" })).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(screen.getByRole("button", { name: "r2@siemens.com" }));
    expect(screen.getByRole("heading", { name: "Companies evaluated by r2@siemens.com (2)" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Show all companies" }));
    expect(screen.getByRole("heading", { name: "All companies evaluated (3)" })).toBeInTheDocument();
  });

  it("pages the companies, most-searched and recent activity at ten", async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => i);
    api.adminOverview.mockResolvedValue({ ...OVERVIEW,
      top_companies: twelve.map((i) => ({ company: `Top ${i}`, searches: 12 - i })) });
    api.runs.mockResolvedValue({ runs: twelve.map((i) => run(i + 1, `Co ${i}`)) });
    api.adminSearches.mockResolvedValue({ searches: twelve.map((i) => ({ id: i + 1, user_upn: "a@siemens.com",
      query: `q${i}`, company: "", served_from: "fresh", created_at: "", duration_ms: null })) });
    renderAdmin();
    await screen.findByRole("heading", { name: "All companies evaluated (12)" });

    for (const heading of ["Most-searched companies", "All companies evaluated (12)", "Recent activity (12)"]) {
      const el = panel(heading);
      expect(bodyRows(el)).toBe(10);
      await userEvent.click(within(el).getByRole("button", { name: "Show more (2)" }));
      expect(bodyRows(el)).toBe(12);
    }
  });

  it("asks for every stored run, not the default first page", async () => {
    renderAdmin();
    await screen.findByRole("heading", { name: /all companies evaluated/i });
    expect(api.runs).toHaveBeenCalledWith(1000);
  });
});
