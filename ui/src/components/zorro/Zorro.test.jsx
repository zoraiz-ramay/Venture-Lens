import React from "react";
import { act, fireEvent, render as rtlRender, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
// The Profile view's Siemens Fit box reads the router (?pillar=), as the real page always has one.
const render = (ui, options) => rtlRender(ui, { wrapper: MemoryRouter, ...options });
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../api.js", () => ({ api: { ask: vi.fn(), runBusinessFlow: vi.fn(() => new Promise(() => {})),
  myFields: vi.fn(async () => ({ fields: [] })), clearMyField: vi.fn(async () => ({ fields: [] })) } }));

import { api } from "../../api.js";
import { ZorroProvider, pointable, useZorro } from "./Zorro.jsx";
import { citedSources, investorTopic, pointTopic, stepTopic, tidy } from "./topics.js";
import OverviewTab from "../../pages/profile/OverviewTab.jsx";

beforeEach(() => { vi.clearAllMocks(); window.localStorage.clear(); });

// jsdom has no PointerEvent, and Testing Library then fires a bare Event with no coordinates.
if (!window.PointerEvent) {
  window.PointerEvent = class PointerEvent extends MouseEvent {
    constructor(type, init = {}) { super(type, init); this.pointerId = init.pointerId; }
  };
}

// ix-icon-button moves its aria-label into its shadow root, so the host is found by where it sits.
const sendButton = () => document.querySelector(".zorro-input ix-icon-button");
const closeButton = () => document.querySelector(".zorro-chat .zorro-head ix-icon-button");
const robot = () => screen.getByRole("button", { name: "Zorro" });
const chat = () => screen.queryByRole("dialog", { name: "Zorro" });
const reply = (over = {}) => ({ answer: "Short answer [1].", provider: "web",
  evidence: [{ url: "https://a.test", title: "A" }, { url: "https://b.test", title: "B" }], ...over });

describe("what Zorro is asked", () => {
  it("asks about a step with the sentence it is about", () => {
    const t = stepTopic({ label: "How it works", text: "KinetIQ coordinates robot fleets." }, "Humanoid");
    expect(t.frame("How does this work in practice?")).toContain("KinetIQ coordinates robot fleets.");
  });

  it("offers each key metric its own questions instead of answering what it is", () => {
    const t = pointTopic("Revenue —", "Key metrics", "Humanoid", { field: "Revenue" });
    expect(t.auto).toBeUndefined();
    expect(t.suggestions).toContain("Is there an estimate from preorders, contracts or pilots?");
    expect(t.frame("What is Humanoid's revenue or ARR?")).toContain('shown on its profile as "—"');
    expect(pointTopic("Employees 250", "Key metrics", "Humanoid", { field: "Employees" }).suggestions[0])
      .toBe("How has Humanoid's headcount changed over time?");
  });

  it("asks about an investor's money across the whole industry", () => {
    const t = investorTopic("Prime Movers Lab", "humanoid robotics", "Humanoid");
    expect(t.suggestions[0]).toBe("How much has Prime Movers Lab invested in humanoid robotics overall?");
    expect(pointTopic("Prime Movers Lab", "Team & ecosystem", "Humanoid", { investor: "Prime Movers Lab", industry: "humanoid robotics" }).title)
      .toBe("Prime Movers Lab");
  });

  it("offers questions about any other block, in its section, and searches nothing by itself", () => {
    const t = pointTopic("Turned a family business into a billion-dollar one.", "Team & ecosystem", "Humanoid");
    expect(t.auto).toBeUndefined();
    expect(t.suggestions[0]).toBe("What does this mean?");
    expect(t.frame("What does this mean?")).toContain('"Team & ecosystem" part of Humanoid\'s profile');
  });
});

describe("what Zorro's replies look like", () => {
  it("shows only the links a reply cites, three at most", () => {
    const ev = ["a", "b", "c", "d", "e"].map((x) => ({ url: `https://${x}.test`, title: x }));
    expect(citedSources("x [4] y [2] z [4]", ev).map((s) => s.title)).toEqual(["d", "b"]);
    expect(citedSources("[1][2][3][4][5]", ev)).toHaveLength(3);
    expect(citedSources("no markers", ev)).toHaveLength(2);
  });

  it("takes inline markdown links out of the words and offers them as the sources", () => {
    const text = "It repeats tasks. ([ifr.org](https://ifr.org/p?utm=x)) See [Humanoid](https://thehumanoid.ai/a).";
    expect(tidy(text)).toBe("It repeats tasks. See Humanoid.");
    expect(citedSources(text, [{ url: "https://other.test" }]).map((s) => s.url))
      .toEqual(["https://ifr.org/p?utm=x", "https://thehumanoid.ai/a"]);
  });

  it("turns his kind-of-figure labels into tags, only at the start of a line", () => {
    expect(tidy("Estimated: €40M from preorders [1].\n- **Reported:** 12 pilots\nNot estimated: here"))
      .toBe("{{Estimated}} €40M from preorders [1].\n- {{Reported}} 12 pilots\nNot estimated: here");
  });
});

describe("what a click can hand Zorro", () => {
  it("takes the whole row, says what kind of row it is, and never takes a control", () => {
    document.body.innerHTML = `
      <div class="profile-body-main"><section aria-label="Key metrics"><dl><div class="metric" data-zorro-field="Revenue">
        <dt>Revenue</dt><dd class="v">—</dd><dd><a href="#x">source</a></dd></div></dl>
        <table><tbody><tr data-zorro-investor="Bosch" data-zorro-industry="robotics"><td>Bosch</td></tr></tbody></table>
        <p>Plain words here.</p><button>Act</button></section></div>
      <p class="outside">Not on the profile.</p>`;
    const metric = pointable(document.querySelector(".v"));
    expect(metric.block).toBe(document.querySelector(".metric"));
    expect(metric.hint.field).toBe("Revenue");
    expect(pointable(document.querySelector("td")).hint).toMatchObject({ investor: "Bosch", industry: "robotics" });
    expect(pointable(document.querySelector("section p")).text).toBe("Plain words here.");
    expect(pointable(document.querySelector("a"))).toBeNull();
    expect(pointable(document.querySelector("button"))).toBeNull();
    expect(pointable(document.querySelector(".outside"))).toBeNull();
    document.body.innerHTML = "";
  });
});

describe("Zorro", () => {
  it("hovers on the page and opens his chat when clicked", () => {
    render(<ZorroProvider runId={7} company="Acme"><p>page</p></ZorroProvider>);
    expect(robot()).toHaveAttribute("aria-expanded", "false");
    expect(chat()).toBeNull();
    fireEvent.click(robot());
    expect(chat()).toBeInTheDocument();
    expect(robot()).toHaveAttribute("aria-expanded", "true");
    expect(robot()).toHaveClass("open");
  });

  it("asks as Zorro and answers with only the link the reply cites, without naming the search", async () => {
    api.ask.mockResolvedValue(reply());
    render(<ZorroProvider runId={7} company="Acme"><p>page</p></ZorroProvider>);
    fireEvent.click(robot());
    fireEvent.click(within(chat()).getByRole("button", { name: "Summarise Acme in three lines" }));
    await within(chat()).findByText(/Short answer/);
    expect(api.ask).toHaveBeenCalledWith("Summarise Acme in three lines", 7, [], "zorro");
    const links = within(within(chat()).getByRole("list", { name: "Sources" })).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://a.test"]);
    expect(chat()).not.toHaveTextContent(/web search/i);
  });

  it("opens with six questions: the startup, its competitors and market, and the app's databases", () => {
    render(<ZorroProvider runId={7} company="Acme"><p>page</p></ZorroProvider>);
    fireEvent.click(robot());
    const chips = within(within(chat()).getByLabelText("Suggested questions")).getAllByRole("button").map((b) => b.textContent);
    expect(chips).toHaveLength(6);
    expect(chips).toEqual(expect.arrayContaining(["Who are its closest competitors?",
      "Which startups in our applications database are most like Acme?", "Which Siemens tools could Acme build on?"]));
  });

  it("still warns when an answer was not checked against any source", async () => {
    api.ask.mockResolvedValue(reply({ provider: "model", evidence: [], answer: "From memory." }));
    render(<ZorroProvider runId={7} company="Acme"><p>page</p></ZorroProvider>);
    fireEvent.click(robot());
    fireEvent.click(within(chat()).getByRole("button", { name: "Who are its closest competitors?" }));
    expect(await within(chat()).findByText("Not checked against a source")).toBeInTheDocument();
  });

  it("links an answer from the app's databases to its rows and shows the query it ran", async () => {
    api.ask.mockResolvedValue(reply({ provider: "database", answer: "Axle Robotics fits [1].",
      evidence: [{ url: "/explore?db=applications&q=Axle%20Robotics", title: "Startup applications: Axle Robotics" }],
      database: { sql: "SELECT id, company FROM applications WHERE hq LIKE '%Germany%'", rows: 1, truncated: false,
        semantic: [{ table: "applications", query: "anomaly detection", method: "words" }] } }));
    render(<ZorroProvider runId={7} company="Acme"><p>page</p></ZorroProvider>);
    fireEvent.click(robot());
    fireEvent.click(within(chat()).getByRole("button", { name: "Summarise Acme in three lines" }));
    await within(chat()).findByText(/Axle Robotics fits/);
    const link = within(within(chat()).getByRole("list", { name: "Sources" })).getByRole("link");
    expect(link).toHaveAttribute("href", "/explore?db=applications&q=Axle%20Robotics");
    expect(link).toHaveTextContent("Startup applications: Axle Robotics");
    const how = within(chat()).getByText("How Zorro searched the databases").closest("details");
    expect(how).not.toHaveAttribute("open");
    expect(how).toHaveTextContent("WHERE hq LIKE '%Germany%'");
    expect(how).toHaveTextContent(/Closest in meaning among startup applications: “anomaly detection”/);
    expect(how).toHaveTextContent(/matched by words/);
  });

  it("tags an estimated figure", async () => {
    api.ask.mockResolvedValue(reply({ answer: "Estimated: €40M from preorders [1]." }));
    render(<ZorroProvider runId={7} company="Acme"><p>page</p></ZorroProvider>);
    fireEvent.click(robot());
    fireEvent.click(within(chat()).getByRole("button", { name: "Summarise Acme in three lines" }));
    expect(await within(chat()).findByText("Estimated", { selector: ".answer-label" })).toBeInTheDocument();
  });

  it("offers a clicked key metric's own questions and spends nothing until one is picked", async () => {
    api.ask.mockResolvedValue(reply());
    render(<ZorroProvider runId={7} company="Acme"><div className="profile-body-main">
      <OverviewTab res={{ company: "Acme", score: {}, profile: { company_name: "Acme" }, deep_profile: {} }} />
    </div></ZorroProvider>);
    const sheet = screen.getByRole("region", { name: "Key metrics" });
    expect(within(sheet).queryByRole("button", { name: /Zorro/ })).toBeNull();     // no Zorro buttons on the rows
    fireEvent.click(robot());
    fireEvent.click(sheet.querySelector('[data-zorro-field="Revenue"] .v'));
    expect(api.ask).not.toHaveBeenCalled();
    fireEvent.click(within(chat()).getByRole("button", { name: "Is there an estimate from preorders, contracts or pilots?" }));
    await waitFor(() => expect(api.ask).toHaveBeenCalledTimes(1));
    expect(api.ask.mock.calls[0][0]).toContain('Acme\'s revenue is shown on its profile as "—"');
  });

  it("takes up any text on the profile clicked while he is open, but searches only when asked", async () => {
    api.ask.mockResolvedValue(reply({ answer: "That is the founder's track record." }));
    render(<ZorroProvider runId={7} company="Acme">
      <div className="profile-body-main"><section aria-label="Team & ecosystem"><p>Built a billion-dollar business.</p></section></div>
    </ZorroProvider>);
    const para = screen.getByText("Built a billion-dollar business.");
    fireEvent.click(para);
    expect(api.ask).not.toHaveBeenCalled();                                     // closed, a click is just a click
    fireEvent.click(robot());
    fireEvent.click(para);
    expect(para).toHaveClass("zorro-target");
    expect(api.ask).not.toHaveBeenCalled();                                     // handed over, not searched
    fireEvent.click(within(chat()).getByRole("button", { name: "What does this mean?" }));
    await within(chat()).findByText("That is the founder's track record.");
    expect(api.ask.mock.calls[0][0]).toContain("Built a billion-dollar business.");
  });

  it("writes one heading for a box clicked again and again with nothing asked", () => {
    render(<ZorroProvider runId={7} company="Acme"><div className="profile-body-main">
      <OverviewTab res={{ company: "Acme", score: {}, profile: { company_name: "Acme" }, deep_profile: {} }} />
    </div></ZorroProvider>);
    fireEvent.click(robot());
    const revenue = document.querySelector('[data-zorro-field="Revenue"] .v');
    for (let i = 0; i < 4; i++) fireEvent.click(revenue);
    expect(chat().querySelectorAll(".zorro-context")).toHaveLength(1);
    fireEvent.click(document.querySelector('[data-zorro-field="Founded"] .v'));   // another box replaces it, still one
    expect([...chat().querySelectorAll(".zorro-context-title")].map((t) => t.textContent)).toEqual(["Founded"]);
  });

  it("keeps one conversation, sending what came before with a follow-up", async () => {
    api.ask.mockResolvedValue(reply());
    const step = { label: "How it works", text: "KinetIQ coordinates robot fleets." };
    function Asker() {
      const ask = useZorro();
      return <button type="button" onClick={(e) => ask(stepTopic(step, "Acme"), e.currentTarget)}>ask</button>;
    }
    render(<ZorroProvider runId={7} company="Acme"><Asker /></ZorroProvider>);
    fireEvent.click(screen.getByRole("button", { name: "ask" }));
    expect(api.ask).not.toHaveBeenCalled();
    fireEvent.click(within(chat()).getByRole("button", { name: "How does this work in practice?" }));
    await within(chat()).findByText(/Short answer/);
    expect(api.ask.mock.calls[0][0]).toContain("KinetIQ coordinates robot fleets.");
    fireEvent.change(within(chat()).getByRole("textbox", { name: "Ask Zorro" }), { target: { value: "Who built it?" } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(api.ask).toHaveBeenCalledTimes(2));
    expect(api.ask.mock.calls[1][2].map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("keeps the tether on what he is talking about as the page scrolls", async () => {
    api.ask.mockResolvedValue(reply());
    render(<ZorroProvider runId={7} company="Acme">
      <div className="profile-body-main"><section aria-label="Market"><p>A paragraph.</p></section></div>
    </ZorroProvider>);
    const para = screen.getByText("A paragraph.");
    let top = 100;
    para.getBoundingClientRect = () => ({ top, bottom: top + 20, left: 10, right: 200, width: 190, height: 20 });
    fireEvent.click(robot());
    fireEvent.click(para);
    await waitFor(() => expect(document.querySelector(".zorro-tether circle")).toBeInTheDocument());
    const y = () => Number(document.querySelector(".zorro-tether circle").getAttribute("cy"));
    const before = y();
    top = 300;
    await act(async () => { fireEvent.scroll(document); await new Promise((r) => requestAnimationFrame(() => r())); });
    expect(y()).not.toBe(before);
  });

  it("says so when an answer cannot be had", async () => {
    api.ask.mockRejectedValue(new Error("Assistant unavailable"));
    render(<ZorroProvider runId={7} company="Acme"><p>page</p></ZorroProvider>);
    fireEvent.click(robot());
    fireEvent.click(within(chat()).getByRole("button", { name: "Who are its closest competitors?" }));
    expect(await within(chat()).findByText("Assistant unavailable")).toBeInTheDocument();
  });

  it("closes on Escape and gives focus back to the robot", async () => {
    render(<ZorroProvider runId={7} company="Acme"><p>page</p></ZorroProvider>);
    robot().focus();
    fireEvent.click(robot());
    fireEvent.keyDown(chat(), { key: "Escape" });
    expect(chat()).toBeNull();
    await waitFor(() => expect(robot()).toHaveFocus());
  });

  it("stops listening for clicks and scrolls once closed", () => {
    const add = vi.spyOn(document, "addEventListener"), remove = vi.spyOn(document, "removeEventListener");
    render(<ZorroProvider runId={7} company="Acme"><p>page</p></ZorroProvider>);
    fireEvent.click(robot());
    const click = add.mock.calls.find(([type, , capture]) => type === "click" && capture === true);
    expect(click).toBeTruthy();
    act(() => fireEvent.click(closeButton()));
    expect(remove).toHaveBeenCalledWith("click", click[1], true);
    expect(document.body).not.toHaveClass("zorro-pointing");
  });
});

describe("Zorro on How this startup works", () => {
  it("takes questions about the wheel's step on screen, with its sentence quoted", async () => {
    const { default: BusinessWheel } = await import("../../pages/profile/BusinessWheel.jsx");
    const steps = [
      { id: "problem", label: "The problem", text: "Factories are short of labour.", sources: [] },
      { id: "how", label: "How it works", text: "KinetIQ coordinates robot fleets.", sources: [] },
    ];
    render(<ZorroProvider runId={7} company="Acme">
      <BusinessWheel steps={steps} refs={[[], []]} sources={[]} company="Acme" icons={{}} />
    </ZorroProvider>);
    fireEvent.click(screen.getByRole("tab", { name: /How it works/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ask Zorro about this" }));
    expect(within(chat()).getByText("KinetIQ coordinates robot fleets.", { selector: "blockquote" })).toBeInTheDocument();
    expect(api.ask).not.toHaveBeenCalled();
  });
});

describe("a reply's trailing reference list", () => {
  it("is dropped, since the source chips already show it", () => {
    const text = "- **Estimated:** about $2.4B from preorders. [1]\n- No public revenue.\n\n[1] Reuters, May 2026. ([yahoo.com](https://x.test/a))[1]\n[2] Profile.";
    expect(tidy(text)).toBe("- {{Estimated}} about $2.4B from preorders. [1]\n- No public revenue.");
  });
});


describe("moving Zorro", () => {
  it("can be dragged, remembers where, and a drag does not open his chat", () => {
    render(<ZorroProvider runId={7} company="Acme"><p>page</p></ZorroProvider>);
    const start = { x: parseFloat(robot().style.left), y: parseFloat(robot().style.top) };
    fireEvent.pointerDown(robot(), { button: 0, clientX: 500, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(robot(), { clientX: 400, clientY: 250, pointerId: 1 });
    expect(robot()).toHaveClass("dragging");                                    // boosters burn while he moves
    fireEvent.pointerUp(robot(), { pointerId: 1 });
    fireEvent.click(robot());
    expect(chat()).toBeNull();
    expect(parseFloat(robot().style.left)).toBe(start.x - 100);
    expect(parseFloat(robot().style.top)).toBe(start.y - 50);
    expect(JSON.parse(window.localStorage.getItem("se.zorroPos.v1"))).toEqual({ x: start.x - 100, y: start.y - 50 });
  });

  it("moves with the arrow keys too, and stays on screen", () => {
    render(<ZorroProvider runId={7} company="Acme"><p>page</p></ZorroProvider>);
    const x = parseFloat(robot().style.left);
    fireEvent.keyDown(robot(), { key: "ArrowLeft" });
    expect(parseFloat(robot().style.left)).toBe(x - 24);
    for (let i = 0; i < 60; i++) fireEvent.keyDown(robot(), { key: "ArrowUp", shiftKey: true });
    expect(parseFloat(robot().style.top)).toBe(12);
  });

  it("opens his chat below him", () => {
    render(<ZorroProvider runId={7} company="Acme"><p>page</p></ZorroProvider>);
    for (let i = 0; i < 60; i++) fireEvent.keyDown(robot(), { key: "ArrowUp", shiftKey: true });   // room below
    fireEvent.click(robot());
    expect(parseFloat(chat().style.top)).toBe(12 + 112 + 8);
  });
});

describe("a figure of the reviewer's own", () => {
  it("is set through Zorro on request, shown with just its tag, and undone from its own box", async () => {
    const saved = { field: "Revenue", value: "$80M", label: "Estimated", basis: "Seedtable range $45M–$120M", source_url: "https://seedtable.test" };
    api.ask.mockResolvedValue({ answer: "Set Revenue to $80M for you.", provider: "web", evidence: [], saved, fields: [saved] });
    render(<ZorroProvider runId={7} company="Acme"><div className="profile-body-main">
      <OverviewTab res={{ company: "Acme", score: {}, profile: { company_name: "Acme" }, deep_profile: {} }} />
    </div></ZorroProvider>);
    fireEvent.click(robot());
    fireEvent.change(within(chat()).getByRole("textbox", { name: "Ask Zorro" }), { target: { value: "label revenue as 80 million" } });
    fireEvent.click(sendButton());
    const note = await within(chat()).findByText(/Saved for you:/);
    expect(within(note.closest("p")).queryByRole("button")).toBeNull();            // no undo in the chat
    const row = document.querySelector('[data-zorro-field="Revenue"]');
    expect(row).toHaveClass("mine");
    expect(row).toHaveTextContent("$80M");
    expect(within(row).getByText("Estimated", { selector: ".answer-label" })).toBeInTheDocument();
    expect(row).not.toHaveTextContent(/via Zorro/);
    expect(within(row).queryByRole("link")).toBeNull();                           // no source link in the box
    expect(within(row).queryByRole("button", { name: /Undo/ })).toBeNull();       // only once the box is clicked

    fireEvent.click(document.querySelector(".zorro-chat .zorro-head ix-icon-button"));   // close Zorro, so the click is the box's
    fireEvent.click(within(row).getByRole("button", { name: /\$80M/ }));
    fireEvent.click(within(row).getByRole("button", { name: "Undo your revenue figure" }));
    expect(api.clearMyField).toHaveBeenCalledWith(7, "Revenue");
    await waitFor(() => expect(document.querySelector('[data-zorro-field="Revenue"]')).not.toHaveClass("mine"));
  });

  it("loads the reviewer's figures when the profile opens", async () => {
    api.myFields.mockResolvedValueOnce({ fields: [{ field: "Employees", value: "300", label: "Your figure", basis: "", source_url: "" }] });
    render(<ZorroProvider runId={9} company="Acme">
      <OverviewTab res={{ company: "Acme", score: {}, profile: { company_name: "Acme" }, deep_profile: {} }} />
    </ZorroProvider>);
    await waitFor(() => expect(api.myFields).toHaveBeenCalledWith(9));
    await waitFor(() => expect(document.querySelector('[data-zorro-field="Employees"]')).toHaveTextContent(/300\s*Your figure/));
  });
});
