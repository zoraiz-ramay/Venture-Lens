import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { findShadowRole, getAllShadowRole, getShadowRole } from "./test/shadow.js";

vi.mock("./api.js", () => ({
  api: {
    me: vi.fn(),
    tracxnStatus: vi.fn(async () => ({connected: false})),
    search: vi.fn(async () => ({ results: [] })),
    myRuns: vi.fn(async () => ({ runs: [] })),
    views: vi.fn(async () => ({ views: [] })),
    challenges: vi.fn(async () => ({ challenges: [] })),
    logout: vi.fn(async () => ({ ok: true })),
    departments: vi.fn(async () => ({ departments: [] })),
  },
  setUnauthorizedHandler: vi.fn(),
  ApiError: class extends Error {},
}));

import { api } from "./api.js";
import App from "./App.jsx";

const renderApp = () => render(<MemoryRouter><App /></MemoryRouter>);

describe("authentication gate", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the sign-in screen when nobody is signed in", async () => {
    api.me.mockResolvedValue({ authenticated: false, mode: "entra" });
    renderApp();
    // IxButton (button.js) has `encapsulation: "shadow"` — MIG-28 moved SignIn's button onto
    // it, so its real <button> needs the same shadow-piercing query as the rail below.
    expect(await findShadowRole(document.body, "button", { name: /sign in with siemens/i })).toBeInTheDocument();
  });

  it("never calls the API for data while signed out", async () => {
    // The shell's command bar searches as soon as it mounts, so a gate placed inside the
    // shell instead of above it would fire a guaranteed-401 request on first paint. This
    // asserts the gate is in the right place, which no rendering assertion would catch.
    api.me.mockResolvedValue({ authenticated: false, mode: "entra" });
    renderApp();
    await findShadowRole(document.body, "button", { name: /sign in with siemens/i });
    expect(api.search).not.toHaveBeenCalled();
    expect(api.myRuns).not.toHaveBeenCalled();
  });

  it("renders the app shell once signed in", async () => {
    api.me.mockResolvedValue({
      authenticated: true, mode: "entra",
      user: { name: "Ada Lovelace", email: "ada@siemens.com", initials: "AL", oid: "9f" },
    });
    renderApp();
    // MIG-08: the rail is now an IxMenu, whose landmark <nav aria-label> lives inside its
    // shadow root (encapsulation: "shadow" in the compiled source) — not the light DOM
    // Testing Library's plain `screen` queries can see, hence the shadow-piercing helper.
    expect(await findShadowRole(document.body, "navigation", { name: /primary/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sign in with siemens/i })).not.toBeInTheDocument();
  });

  it("warns unmissably when the sign-in is stubbed", async () => {
    api.me.mockResolvedValue({
      authenticated: true, mode: "stub",
      user: { name: "E2E Reviewer", email: "e2e@siemens.com", initials: "ER", oid: "1" },
    });
    renderApp();
    expect(await screen.findByText(/authentication is stubbed/i)).toBeInTheDocument();
  });
});

/**
 * The assistant dock opens itself, and the rail is the only way back.
 *
 * The width condition is not cosmetic. Below 1180px `.content.with-dock` stops reserving
 * room for the panel (styles.css), so an auto-opened dock would sit on top of the page
 * instead of beside it — which on a phone means covering nearly all of it.
 */
const signedIn = () => api.me.mockResolvedValue({
  authenticated: true, mode: "entra",
  user: { name: "Ada Lovelace", email: "ada@siemens.com", initials: "AL", oid: "9f" },
});

const widthIs = (wide) => {
  globalThis.matchMedia = (query) => ({
    matches: wide, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  });
};

describe("rail", () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

  it("offers neither Ask AI nor Solve a Problem any more", async () => {
    // Solve a Problem was removed, and the Ask AI assistant with it: Zorro, on the profile, is the
    // assistant now.
    widthIs(true);
    signedIn();
    renderApp();
    await findShadowRole(document.body, "navigation", { name: /primary/i });
    expect(getAllShadowRole(document.body, "menuitem", { name: /ask ai|solve a problem/i })).toHaveLength(0);
    expect(screen.queryByRole("complementary", { name: /ai assistant/i })).not.toBeInTheDocument();
  });
});

