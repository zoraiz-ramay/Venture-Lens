import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "../../api.js";
import ZorroBot from "./ZorroBot.jsx";
import ZorroChat from "./ZorroChat.jsx";
import { chartBrief, chartTopic, describeRestyle, restyleFromText } from "./canvasEdits.js";
import EmailDraft from "./EmailDraft.jsx";
import { asksForEmail, chartEmail } from "./emailDraft.js";
import { generalTopic, moodFor, pointTopic } from "./topics.js";
import useZorroPosition, { layout } from "./useZorroPosition.js";

/* Zorro: the profile's helper, a small robot hovering at the middle of the right edge — or wherever
   the reviewer drags him (useZorroPosition).

   Click him and his chat opens below him; when there is no room there he flies up first, boosters
   firing. Ask anything; or, while
   he is open, click any text or figure on the profile and he takes it up (pointTopic — a key metric
   or an investor offers its own questions). The wheel's "Ask Zorro about this" hands him the step
   on screen. He answers as persona "zorro" (core/chat.py): he searches for himself, keeps to three
   lines, cites only what he used, and labels estimated figures.

   A dashed tether joins his chat to the thing he is talking about, redrawn on every scroll frame so
   it stays on it. The chat is a non-modal dialog: the page stays usable, Escape closes it, and focus
   goes back to where it was. Desktop only (Windows and Mac). */

const ZorroContext = createContext(null);
const MyFieldsContext = createContext(null);
const CanvasContext = createContext(null);
const MyTeamContext = createContext(null);

/** {edits, clear(list, name)} — the reviewer's own changes to Team & ecosystem (api/store.py my_team). */
export function useMyTeam() {
  return useContext(MyTeamContext);
}

/** {items, remove(id)} — the tables and charts this reviewer asked Zorro for on this company
    (api/store.py my_canvas), newest first. Null outside a ZorroProvider. */
export function useZorroCanvas() {
  return useContext(CanvasContext);
}

/** {byField, clear(field)} — the figures this reviewer set for themselves through Zorro ("label
    revenue as $80M"). Theirs alone (api/store.py my_fields): the fact sheet shows them as theirs,
    with an undo, and nothing else reads them. Null outside a ZorroProvider. */
export function useMyFields() {
  return useContext(MyFieldsContext);
}

/** ask(topic, anchor) — or null outside a ZorroProvider, so a component offers Zorro only where he
    exists. `anchor` is the element the topic is about: highlighted and tethered. */
export function useZorro() {
  return useContext(ZorroContext);
}

const HISTORY_TURNS = 10;
const LOOK_PX = 2.5;
const FLIGHT_MS = 900;          // how long the boosters burn: the length of the CSS flight, plus a little

/* What a click on the profile can hand him. Controls keep their own behaviour, and so does his own
   window; everything else is a block of words worth explaining — a whole row where there is one. */
const CONTROLS = "a, button, input, textarea, select, summary, label, [role='button'], [role='tab'], [role='link'], "
  + "ix-button, ix-icon-button, ix-select, ix-toggle, ix-checkbox, .zorro-chat, .zorro-avatar";
const ROWS = "[data-zorro-field], [data-zorro-investor], .metric, .biz-detail, li, tr, .list-row, ix-key-value";
const TEXT = "p, blockquote, h1, h2, h3, h4, dd, dt";
const SCOPE = ".profile-body-main, .profile-head";

/* The words a reader sees in a block: decoration (icons, marked aria-hidden) is left out, so an
   icon's name never ends up in the question. */
function readable(el) {
  if (!el) return "";
  const copy = el.cloneNode(true);
  copy.querySelectorAll?.("[aria-hidden='true']").forEach((n) => n.remove());
  return (copy.innerText || copy.textContent || "").replace(/\s+/g, " ").trim();
}

export function pointable(target) {
  if (!target?.closest || target.closest(CONTROLS) || !target.closest(SCOPE)) return null;
  const block = target.closest(ROWS) || target.closest(TEXT);
  if (!block || !block.closest(SCOPE)) return null;
  const text = readable(block);
  if (text.length < 2) return null;
  const { zorroField: field, zorroInvestor: investor, zorroIndustry: industry } = block.dataset || {};
  // A key metric's figure is its own cell, without the label or the notes under it.
  const value = field ? readable(block.querySelector(".v")) : undefined;
  return { block, text, hint: { field, investor, industry, value } };
}

function sectionOf(el) {
  if (el.closest(".profile-head")) return "Header";
  return el.closest("section[aria-label]")?.getAttribute("aria-label") || "";
}

/* While the chat is open, the profile is pointable: hovering marks the block a click would hand
   him, and the click (unless it ends a text selection) hands it over instead of doing nothing. */
function usePointing(active, onPoint) {
  useEffect(() => {
    if (!active) return undefined;
    let marked = null;
    const mark = (el) => { if (marked !== el) { marked?.classList.remove("zorro-hover"); marked = el; el?.classList.add("zorro-hover"); } };
    const move = (e) => mark(pointable(e.target)?.block || null);
    const click = (e) => {
      if (String(window.getSelection?.() || "").trim()) return;
      const hit = pointable(e.target);
      if (!hit) return;
      e.preventDefault(); e.stopPropagation();
      onPoint(hit);
    };
    document.body.classList.add("zorro-pointing");
    document.addEventListener("mousemove", move, true);
    document.addEventListener("click", click, true);
    return () => {
      mark(null);
      document.body.classList.remove("zorro-pointing");
      document.removeEventListener("mousemove", move, true);
      document.removeEventListener("click", click, true);
    };
  }, [active, onPoint]);
}

/* His eyes follow the pointer: two custom properties on the floating robot, a few pixels at most. */
function useLook(ref) {
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return undefined;
    let frame = 0;
    const move = (e) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const el = ref.current;
        if (!el) return;
        const r = el.getBoundingClientRect();
        const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 3);
        const d = Math.hypot(dx, dy) || 1;
        el.style.setProperty("--zorro-look-x", `${(dx / d) * LOOK_PX}px`);
        el.style.setProperty("--zorro-look-y", `${(dy / d) * LOOK_PX}px`);
      });
    };
    document.addEventListener("mousemove", move);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("mousemove", move); };
  }, [ref]);
}

/* Both ends of the tether, re-read on every animation frame while the page scrolls or resizes, so the
   line stays on the thing it points at instead of catching up after the scroll stops. */
function useTether(anchor, chatRef, active) {
  const [ends, setEnds] = useState(null);
  useEffect(() => {
    if (!active || !anchor) { setEnds(null); return undefined; }
    let frame = 0;
    const read = () => {
      const chatEl = chatRef.current;
      setEnds(anchor.isConnected && chatEl ? { from: anchor.getBoundingClientRect(), to: chatEl.getBoundingClientRect() } : null);
    };
    const onMove = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read); };
    read();
    // The chat drops open under Zorro; read again once it has landed.
    const settle = setTimeout(read, FLIGHT_MS);
    document.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      cancelAnimationFrame(frame); clearTimeout(settle);
      document.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, [anchor, chatRef, active]);
  return ends;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/* The dashed line between the nearest edges of the thing and the chat. Not drawn when the thing has
   scrolled out of view: a line to the screen's edge points at nothing. */
function Tether({ ends }) {
  if (!ends) return null;
  const { from, to } = ends;
  if (from.bottom < 0 || from.top > window.innerHeight) return null;
  const fx = clamp(to.left + to.width / 2, from.left, from.right), fy = clamp(to.top + to.height / 2, from.top, from.bottom);
  const tx = clamp(fx, to.left, to.right), ty = clamp(fy, to.top, to.bottom);
  return (
    <svg className="zorro-tether" aria-hidden="true" width="100%" height="100%">
      <line x1={fx} y1={fy} x2={tx} y2={ty} /><circle cx={fx} cy={fy} r="4" /><circle cx={tx} cy={ty} r="3" />
    </svg>
  );
}

/* The boosters burn while he flies: on arrival, and each time the chat opens or closes. */
function useFlight(open) {
  const [moving, setMoving] = useState(true);
  useEffect(() => {
    setMoving(true);
    const t = setTimeout(() => setMoving(false), FLIGHT_MS);
    return () => clearTimeout(t);
  }, [open]);
  return moving;
}

export function ZorroProvider({ runId, company, children }) {
  const avatarRef = useRef(null);
  const chatRef = useRef(null);
  const returnTo = useRef(null);
  const closing = useRef(false);
  const [open, setOpen] = useState(false);
  const [topic, setTopic] = useState(null);
  const [anchor, setAnchor] = useState(null);
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mood, setMood] = useState("idle");
  const [unread, setUnread] = useState(false);
  // Read by send() rather than captured: a state updater runs at the next render, after the
  // request has already gone without its history.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const openRef = useRef(open);
  openRef.current = open;
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  useLook(avatarRef);
  const { pos, dragging, handlers, wasDrag } = useZorroPosition();
  const place = layout(pos, open);
  const moving = useFlight(open) || dragging;
  const ends = useTether(anchor, chatRef, open);

  const [fields, setFieldsState] = useState([]);
  // Once Zorro has saved or undone a figure, the list the server sent with that is the newest; a
  // first load that lands after it must not put the older list back.
  const fieldsChanged = useRef(false);
  const setFields = useCallback((f) => { fieldsChanged.current = true; setFieldsState(f); }, []);
  useEffect(() => {
    if (runId == null) return undefined;
    let on = true;
    fieldsChanged.current = false;
    // Started inside a promise so any failure — the server, or an API without the call — only
    // means no figures of their own are shown; the profile itself never depends on them.
    Promise.resolve().then(() => api.myFields(runId))
      .then((r) => { if (on && !fieldsChanged.current) setFieldsState(r?.fields || []); }).catch(() => {});
    return () => { on = false; };
  }, [runId]);
  const clearField = useCallback(async (field) => {
    try { setFields((await api.clearMyField(runId, field))?.fields || []); } catch (e) { setError(e.message || "Could not undo that."); }
  }, [runId, setFields]);
  const [team, setTeamState] = useState([]);
  const teamChanged = useRef(false);
  const setTeam = useCallback((t) => { teamChanged.current = true; setTeamState(t); }, []);
  useEffect(() => {
    if (runId == null) return undefined;
    let on = true;
    teamChanged.current = false;
    Promise.resolve().then(() => api.myTeam(runId))
      .then((r) => { if (on && !teamChanged.current) setTeamState(r?.team || []); }).catch(() => {});
    return () => { on = false; };
  }, [runId]);
  const clearTeam = useCallback(async (list, name) => {
    try { setTeam((await api.clearMyTeam(runId, list, name))?.team || []); } catch (e) { setError(e.message || "Could not undo that."); }
  }, [runId, setTeam]);
  const myTeam = React.useMemo(() => ({ edits: team, clear: clearTeam }), [team, clearTeam]);
  const [canvas, setCanvas] = useState([]);
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;
  useEffect(() => {
    if (runId == null) return undefined;
    let on = true;
    Promise.resolve().then(() => api.myCanvas(runId)).then((r) => { if (on) setCanvas((c) => (c.length ? c : r?.items || [])); }).catch(() => {});
    return () => { on = false; };
  }, [runId]);
  const removeCanvas = useCallback(async (id) => {
    setCanvas((c) => c.filter((x) => x.id !== id));
    try { await api.removeCanvas(runId, id); } catch { /* the next load shows it again if it stayed */ }
  }, [runId]);
  // How a chart is drawn, changed in place with no model call (canvasEdits.js).
  const restyleCanvas = useCallback(async (id, patch) => {
    const r = await api.restyleCanvas(runId, id, patch);
    if (r?.item) setCanvas((c) => c.map((x) => (x.id === id ? r.item : x)));
    return r?.item;
  }, [runId]);
  const myFields = React.useMemo(() => ({ byField: Object.fromEntries(fields.map((f) => [f.field, f])), clear: clearField }), [fields, clearField]);

  // The email draft on screen, if any: opened from a canvas card, a chart's chat, or Zorro's EMAIL reply.
  const [email, setEmail] = useState(null);
  const closeEmail = useCallback(() => setEmail(null), []);

  const send = useCallback(async (shown, topic) => {
    // A chart being talked about: a restyle is applied here, free; anything else goes to Zorro with
    // the chart attached, and his revision replaces it on the canvas instead of adding a second one.
    const chart = topic?.kind === "chart" ? canvasRef.current.find((x) => x.id === topic.itemId) : null;
    // "Email this chart": its own figures and sources make the email, with no model call.
    if (chart && asksForEmail(shown) && !restyleFromText(shown, chart)) {
      setItems((m) => [...m, { role: "user", text: shown },
        { role: "assistant", text: "Here is the chart as an email draft. Add who it is for, then open it in Outlook.",
          provider: "zorro", email: chartEmail(chart, company) }]);
      setEmail(chartEmail(chart, company));
      return;
    }
    const patch = chart && restyleFromText(shown, chart);
    if (patch) {
      setItems((m) => [...m, { role: "user", text: shown }]);
      setError("");
      try {
        await restyleCanvas(chart.id, patch);
        if (live.current) setItems((m) => [...m, { role: "assistant", text: describeRestyle(patch), provider: "zorro" }]);
      } catch (e) {
        if (live.current) setError(e.message || "That change does not fit this chart.");
      }
      return;
    }
    const sent = chart ? `${shown}\nCURRENT CHART: ${chartBrief(chart)}` : topic?.frame ? topic.frame(shown) : shown;
    const history = itemsRef.current.filter((m) => m.role !== "context").slice(-HISTORY_TURNS).map(({ role, text }) => ({ role, text }));
    setItems((m) => [...m, { role: "user", text: shown }]);
    setBusy(true); setError(""); setMood("thinking");
    try {
      const r = await (chart ? api.ask(sent, runId, history, "zorro", chart.id) : api.ask(sent, runId, history, "zorro"));
      if (!live.current) return;
      setItems((m) => [...m, { role: "assistant", text: r.answer, provider: r.provider, evidence: r.evidence, saved: r.saved,
        drawn: r.canvas_item?.title, undrawn: r.canvas_note, email: r.email && { to: "", ...r.email }, teamSaved: r.team_saved,
        database: r.database }]);
      if (r.team) setTeam(r.team);
      if (r.email) setEmail({ to: "", ...r.email });
      if (r.fields) setFields(r.fields);
      if (r.canvas_item) {
        setCanvas((c) => (c.some((x) => x.id === r.canvas_item.id)
          ? c.map((x) => (x.id === r.canvas_item.id ? r.canvas_item : x)) : [r.canvas_item, ...c]));
        // What was just drawn is what a follow-up ("colour each bar") is about.
        setTopic(chartTopic(r.canvas_item));
      }
      setMood(r.refused ? "none" : moodFor(r));
      if (!openRef.current) setUnread(true);
    } catch (e) {
      if (!live.current) return;
      setError(e.message || "Zorro could not get an answer."); setMood("none");
    } finally {
      if (live.current) setBusy(false);
    }
  }, [runId, company, setFields, setTeam, restyleCanvas]);

  // A new thing to talk about: a chapter heading in the one conversation, then its questions. A
  // heading nothing was asked under is replaced, not stacked: clicking Revenue four times wrote
  // "Revenue" four times. Nothing is searched until the reviewer asks.
  const ask = useCallback((t, el = null) => {
    if (!openRef.current) returnTo.current = document.activeElement;
    setOpen(true); setUnread(false); setTopic(t); setAnchor(el);
    setItems((m) => {
      const entry = { role: "context", title: t.title, quote: t.quote };
      return m[m.length - 1]?.role === "context" ? [...m.slice(0, -1), entry] : [...m, entry];
    });
  }, []);

  const canvasValue = React.useMemo(() => ({
    items: canvas, remove: removeCanvas, restyle: restyleCanvas,
    edit: (item, el) => ask(chartTopic(item), el),
    email: (item) => setEmail(chartEmail(item, company)),
  }), [canvas, removeCanvas, restyleCanvas, ask, company]);

  const onPoint = useCallback(({ block, text, hint }) => ask(pointTopic(text, sectionOf(block), company, hint), block), [ask, company]);
  usePointing(open, onPoint);

  useEffect(() => {
    anchor?.classList?.add("zorro-target");
    return () => anchor?.classList?.remove("zorro-target");
  }, [anchor]);

  // Focus goes back once the chat has gone, to whatever opened it.
  const close = () => { closing.current = true; setOpen(false); setAnchor(null); };
  useEffect(() => {
    if (open || !closing.current) return;
    closing.current = false;
    (returnTo.current?.isConnected ? returnTo.current : avatarRef.current)?.focus?.({ preventScroll: true });
  }, [open]);
  const toggle = () => {
    if (open) { close(); return; }
    returnTo.current = avatarRef.current;
    setOpen(true); setUnread(false);
  };

  const current = topic || generalTopic(company);
  const asked = new Set(items.filter((m) => m.role === "user").map((m) => m.text));
  const suggestions = current.suggestions.filter((s) => !asked.has(s));

  return (
    <ZorroContext.Provider value={ask}>
    <MyFieldsContext.Provider value={myFields}>
    <CanvasContext.Provider value={canvasValue}>
    <MyTeamContext.Provider value={myTeam}>
      {children}
      <button ref={avatarRef} type="button" className={`zorro-avatar mood-${mood}${open ? " open" : ""}${moving ? " moving" : ""}${dragging ? " dragging" : ""}`}
        style={{ left: place.avatar.x, top: place.avatar.y }} aria-label="Zorro" aria-expanded={open}
        aria-describedby="zorro-hint" {...handlers} onClick={() => { if (!wasDrag()) toggle(); }}>
        <ZorroBot mood={mood} size={64} />
        <span className="zorro-boosters" aria-hidden="true"><span /><span /></span>
        <span className="zorro-tag" aria-hidden="true">Zorro</span>
        {unread && <span className="zorro-unread" aria-hidden="true" />}
        <span id="zorro-hint" className="sr-only">Drag, or use the arrow keys, to move him.</span>
      </button>
      {open && <Tether ends={ends} />}
      {open && (
        <ZorroChat chatRef={chatRef} place={place.chat} items={items} busy={busy} error={error} mood={mood} company={company}
          suggestions={suggestions} onSend={(text) => send(text, current)} onClose={close} onEmail={setEmail} />
      )}
      {email && <EmailDraft draft={email} onClose={closeEmail} />}
    </MyTeamContext.Provider>
    </CanvasContext.Provider>
    </MyFieldsContext.Provider>
    </ZorroContext.Provider>
  );
}
