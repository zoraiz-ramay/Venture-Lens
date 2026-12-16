import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* Email drafts: reviewed in the app, opened in the reviewer's own Outlook; nothing is sent from here. */
vi.mock("../../api.js", () => ({ api: { ask: vi.fn(), myFields: vi.fn(async () => ({ fields: [] })), clearMyField: vi.fn(),
  myCanvas: vi.fn(), removeCanvas: vi.fn(), restyleCanvas: vi.fn() } }));

import { api } from "../../api.js";
import { ZorroProvider } from "./Zorro.jsx";
import ZorroCanvas from "../../pages/profile/ZorroCanvas.jsx";
import EmailDraft from "./EmailDraft.jsx";
import { URL_MAX, chartEmail, mailtoUrl } from "./emailDraft.js";

const SRC = [{ title: "Reuters", url: "https://reuters.test/a" }];
const BAR = { id: 1, type: "bar", title: "Funding raised", unit: "$M", note: "Disclosed rounds only.", sources: SRC,
  labels: ["Humanoid", "Figure"], series: [{ name: "Raised", values: [152, 1675] }] };
const RES = { run_id: 7, company: "Humanoid", trend: { niche: "humanoid robotics" } };
const page = () => render(<ZorroProvider runId={7} company="Humanoid"><ZorroCanvas res={RES} /></ZorroProvider>);
const draft = () => screen.getByRole("dialog", { name: "Email draft" });

beforeEach(() => { vi.clearAllMocks(); window.localStorage.clear(); });

describe("email drafts", () => {
  it("turns a canvas chart into an email from its own figures and sources, with no model call", async () => {
    api.myCanvas.mockResolvedValue({ items: [BAR] });
    page();
    fireEvent.click(await screen.findByRole("button", { name: "Draft email" }));
    expect(within(draft()).getByRole("textbox", { name: "Subject" })).toHaveValue("Humanoid: Funding raised");
    const body = within(draft()).getByRole("textbox", { name: "Message" }).value;
    expect(body).toContain("• Figure: 1,675 $M");
    expect(body).toContain("Disclosed rounds only.");
    expect(body).toContain("Sources:\n[1] Reuters — https://reuters.test/a");
    fireEvent.change(within(draft()).getByRole("textbox", { name: "To" }), { target: { value: "lead@siemens.com" } });
    // The desktop mail app (Outlook), never a separate web version.
    const [open] = within(draft()).getAllByRole("link");
    expect(open).toHaveAccessibleName("Open in Outlook");
    expect(open.getAttribute("href")).toMatch(/^mailto:lead@siemens\.com\?subject=Humanoid%3A%20Funding%20raised&body=Hi%2C/);
    expect(api.ask).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Email draft" })).toBeNull();
  });

  it("asked in a chart's chat, emails the chart without searching", async () => {
    api.myCanvas.mockResolvedValue({ items: [BAR] });
    page();
    fireEvent.click(await screen.findByRole("button", { name: "Change with Zorro" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Zorro" })).getByRole("button", { name: "Draft an email with this chart" }));
    expect(within(draft()).getByRole("textbox", { name: "Subject" })).toHaveValue("Humanoid: Funding raised");
    expect(api.ask).not.toHaveBeenCalled();
  });

  it("opens the email Zorro writes, and lets it be reopened from the chat", async () => {
    api.myCanvas.mockResolvedValue({ items: [] });
    api.ask.mockResolvedValue({ answer: "It covers their Series A.", provider: "web", evidence: SRC,
      email: { subject: "Humanoid's Series A", body: "Hi,\n\nHumanoid raised $152M [1].\n\nSources:\n[1] Reuters — https://reuters.test/a" } });
    page();
    fireEvent.click(await screen.findByRole("button", { name: /Customize your search with Zorro/ }));
    const chat = screen.getByRole("dialog", { name: "Zorro" });
    fireEvent.change(within(chat).getByRole("textbox", { name: "Ask Zorro" }), { target: { value: "Draft an email about their round" } });
    fireEvent.click(chat.querySelector(".zorro-input ix-icon-button"));
    await waitFor(() => expect(within(draft()).getByRole("textbox", { name: "Subject" })).toHaveValue("Humanoid's Series A"));
    fireEvent.click(within(draft()).getByRole("button", { name: "Close the draft" }));
    fireEvent.click(within(chat).getByRole("button", { name: /Open the email draft/ }));
    expect(within(draft()).getByRole("textbox", { name: "Message" }).value).toContain("[1] Reuters");
  });

  it("offers copying instead when the email is too long to open as a link", () => {
    render(<EmailDraft draft={{ to: "", subject: "Long", body: "word ".repeat(600) }} onClose={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent("Too long to open as a new message directly");
    expect(screen.getByText("Open in Outlook").closest("a")).not.toHaveAttribute("href");
    expect(mailtoUrl({ to: "", subject: "s", body: "b" }).length).toBeLessThan(URL_MAX);
    expect(mailtoUrl({ to: "a@x.com,b@x.com", subject: "s", body: "" })).toBe("mailto:a@x.com,b@x.com?subject=s");
    expect(chartEmail({ ...BAR, title: "Humanoid vs peers" }, "Humanoid").subject).toBe("Humanoid vs peers");
  });
});
