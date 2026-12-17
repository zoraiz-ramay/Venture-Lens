import { afterEach, describe, expect, it, vi } from "vitest";
import { pollLookup } from "./api.js";

const reply = (body, status = 200) => Promise.resolve({ status, ok: status < 400, json: () => Promise.resolve(body) });

describe("pollLookup", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks again while the server says pending and returns the finished lookup", async () => {
    const fetch = vi.fn()
      .mockReturnValueOnce(reply({ pending: true }))
      .mockReturnValueOnce(reply({ pending: true }))
      .mockReturnValueOnce(reply({ provider: "web", signals: [{ who: "UVC Partners" }] }));
    vi.stubGlobal("fetch", fetch);
    const out = await pollLookup("/api/runs/7/lookup/signals", { everyMs: 1 });
    expect(out.signals[0].who).toBe("UVC Partners");
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls.every(([url, init]) => url.endsWith("/api/runs/7/lookup/signals") && init.method === "POST")).toBe(true);
  });

  it("surfaces a failed lookup as the server's error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(reply({ pending: true }))
      .mockReturnValueOnce(reply({ detail: "The lookup failed. Please try again." }, 502)));
    await expect(pollLookup("/api/runs/7/lookup/funding", { everyMs: 1 })).rejects.toThrow("The lookup failed. Please try again.");
  });

  it("gives up with a message instead of polling forever", async () => {
    vi.stubGlobal("fetch", vi.fn(() => reply({ pending: true })));
    await expect(pollLookup("/api/runs/7/lookup/funding", { everyMs: 1, maxMs: 5 })).rejects.toThrow(/longer than usual/);
  });

  it("polls a lookup once however many sections wait for it", async () => {
    const fetch = vi.fn()
      .mockReturnValueOnce(reply({ pending: true }))
      .mockReturnValueOnce(reply({ pending: true }))
      .mockReturnValueOnce(reply({ investors: [{ name: "Accel" }] }));
    vi.stubGlobal("fetch", fetch);
    const [map, column] = await Promise.all([
      pollLookup("/api/runs/9/lookup/investor_industry", { everyMs: 1 }),
      pollLookup("/api/runs/9/lookup/investor_industry", { everyMs: 1 })]);
    expect(map).toBe(column);
    expect(fetch).toHaveBeenCalledTimes(3);                     // not six: the two share one loop
  });

  it("waits out the request limit instead of showing it: the lookup is still running", async () => {
    const fetch = vi.fn()
      .mockReturnValueOnce(reply({ pending: true }))
      .mockReturnValueOnce(reply({ detail: "Rate limit exceeded — slow down.", code: "rate_limited" }, 429))
      .mockReturnValueOnce(reply({ investors: [{ name: "Accel" }] }));
    vi.stubGlobal("fetch", fetch);
    const out = await pollLookup("/api/runs/9/lookup/investor_industry", { everyMs: 1 });
    expect(out.investors[0].name).toBe("Accel");
  });

  it("says so when the request limit never lifts", async () => {
    vi.stubGlobal("fetch", vi.fn(() => reply({ detail: "Rate limit exceeded — slow down." }, 429)));
    await expect(pollLookup("/api/runs/9/lookup/team", { everyMs: 1, maxMs: 5 })).rejects.toThrow(/Rate limit exceeded/);
  });

  it("tells every caller how far the work has got, the one that joined a running loop included", async () => {
    // React's development double-mount: the second mount joins the first one's loop and must hear it.
    vi.stubGlobal("fetch", vi.fn()
      .mockReturnValueOnce(reply({ pending: true, steps: { concepts: { state: "running" } } }))
      .mockReturnValueOnce(reply({ status: "done" })));
    const first = vi.fn();
    const second = vi.fn();
    const a = pollLookup("/api/runs/9/siemens-fit", { everyMs: 1, onPending: first });
    const b = pollLookup("/api/runs/9/siemens-fit", { everyMs: 1, onPending: second });
    expect(await a).toEqual({ status: "done" });
    expect(await b).toEqual({ status: "done" });
    for (const heard of [first, second]) {
      expect(heard).toHaveBeenCalledTimes(1);
      expect(heard).toHaveBeenCalledWith({ pending: true, steps: { concepts: { state: "running" } } });
    }
  });
});

describe("errorText", () => {
  it("says a request the server's validation rejected in words, never [object Object]", async () => {
    const { errorText } = await import("./api.js");
    const kind = [{ type: "literal_error", loc: ["path", "kind"], msg: "Input should be 'funding', 'headcount' or 'signals'" }];
    expect(errorText(kind, 422, "x")).toBe("The server is older than this page. Restart the API with the latest code, then try again.");
    expect(errorText([{ loc: ["body", "question"], msg: "Field required" }], 422, "x")).toBe("Field required");
    expect(errorText("Run 9 not found.", 404, "x")).toBe("Run 9 not found.");
    expect(errorText({ message: "Busy" }, 503, "x")).toBe("Busy");
    expect(errorText(undefined, 500, "Request failed (500)")).toBe("Request failed (500)");
  });
});
