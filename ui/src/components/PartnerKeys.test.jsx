import React from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { getShadowRole } from "../test/shadow.js";

/** The admin's partner API keys: generated once and shown once, usage per key, revocation. */
vi.mock("../api.js", () => ({
  api: { adminPartnerKeys: vi.fn(), adminCreatePartnerKey: vi.fn(), adminRevokePartnerKey: vi.fn() },
}));

import { api } from "../api.js";
import PartnerKeys from "./PartnerKeys.jsx";

const KEY = { id: 1, name: "Acme Research", prefix: "vlp_abcdefgh", daily_limit: 100, created_at: "2026-11-25T10:00:00+00:00",
  revoked_at: null, used_today: 4, cached_today: 2, tokens_today: 51234, total: { total_tokens: 98765 } };

beforeEach(() => vi.clearAllMocks());

describe("PartnerKeys", () => {
  it("lists each key with today's calls, cached calls and tokens", async () => {
    api.adminPartnerKeys.mockResolvedValue({ keys: [KEY] });
    render(<PartnerKeys />);
    const row = within(await screen.findByRole("table", { name: "Partner API keys" })).getByText("Acme Research").closest("tr");
    expect(row).toHaveTextContent("vlp_abcdefgh…");
    expect(row).toHaveTextContent("4 / 100");
    expect(row).toHaveTextContent((51234).toLocaleString());
    expect(row).toHaveTextContent((98765).toLocaleString());
  });

  it("shows a generated key once, then hides it", async () => {
    api.adminPartnerKeys.mockResolvedValue({ keys: [] });
    api.adminCreatePartnerKey.mockResolvedValue({ ...KEY, key: "vlp_the-whole-secret" });
    const { container } = render(<PartnerKeys />);
    await screen.findByText("No API keys yet. Generate one below.");
    await userEvent.type(getShadowRole(container, "textbox", { name: /who is the key for/i }), "Acme Research");
    await userEvent.click(getShadowRole(container, "button", { name: /generate key/i }));
    expect(api.adminCreatePartnerKey).toHaveBeenCalledWith("Acme Research");
    const shown = await screen.findByRole("status", { name: "New API key" });
    expect(shown).toHaveTextContent("vlp_the-whole-secret");
    await userEvent.click(getShadowRole(container, "button", { name: /done/i }));
    expect(screen.queryByText("vlp_the-whole-secret")).not.toBeInTheDocument();
  });

  it("revokes a key and re-reads the list", async () => {
    api.adminPartnerKeys.mockResolvedValue({ keys: [KEY] });
    api.adminRevokePartnerKey.mockResolvedValue({ revoked: 1 });
    render(<PartnerKeys />);
    await userEvent.click(await screen.findByRole("button", { name: "Revoke the API key for Acme Research" }));
    expect(api.adminRevokePartnerKey).toHaveBeenCalledWith(1);
    await waitFor(() => expect(api.adminPartnerKeys).toHaveBeenCalledTimes(2));
  });

  it("says when the keys could not be loaded", async () => {
    api.adminPartnerKeys.mockRejectedValue(new Error("403"));
    render(<PartnerKeys />);
    expect(await screen.findByText("API keys could not be loaded: 403")).toBeInTheDocument();
  });
});
