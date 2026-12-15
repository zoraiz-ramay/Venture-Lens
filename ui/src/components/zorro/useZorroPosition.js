import { useCallback, useEffect, useRef, useState } from "react";

/* Where Zorro hovers, and where his chat opens.

   He starts at the middle of the right edge and can be dragged anywhere (or moved with the arrow
   keys while focused — Shift for bigger steps); the spot is remembered per browser, a viewer's
   convenience rather than state anyone else needs, so localStorage is enough and its failure is
   harmless. His chat opens below him. When there is not room for it there, he flies up — to just
   under the sticky company header, never onto its buttons — and returns to his spot when it closes.
 */
export const AVATAR = { w: 80, h: 112 };
export const CHAT = { w: 390, min: 380, max: 600 };
const KEY = "se.zorroPos.v1";
const EDGE = 12;
const DRAG_THRESHOLD = 4;

function stickyHeight() {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--profile-sticky-h"));
  return Number.isFinite(v) ? v : 0;
}

function viewport() {
  return { w: window.innerWidth, h: window.innerHeight };
}

export function clampPos(p, vp = viewport()) {
  return { x: Math.min(Math.max(EDGE, p.x), vp.w - AVATAR.w - EDGE), y: Math.min(Math.max(EDGE, p.y), vp.h - AVATAR.h - EDGE) };
}

export function defaultPos(vp = viewport()) {
  return clampPos({ x: vp.w - AVATAR.w - 28, y: vp.h / 2 - AVATAR.h / 2 }, vp);
}

/** Where he stands while his chat is open, and where the chat goes: below him, or he flies up. */
export function layout(pos, open, vp = viewport(), top = stickyHeight()) {
  if (!open) return { avatar: pos, chat: null };
  const room = vp.h - (pos.y + AVATAR.h) - 2 * EDGE;
  const y = room >= CHAT.min ? pos.y : Math.max(top + 10, Math.min(pos.y, vp.h - AVATAR.h - CHAT.min - 2 * EDGE));
  const chatTop = y + AVATAR.h + 8;
  return {
    avatar: { x: pos.x, y },
    chat: {
      left: Math.min(Math.max(EDGE, pos.x + AVATAR.w - CHAT.w), vp.w - CHAT.w - EDGE),
      top: chatTop,
      maxHeight: Math.min(CHAT.max, vp.h - chatTop - EDGE),
    },
  };
}

function load() {
  try {
    const p = JSON.parse(window.localStorage.getItem(KEY) || "null");
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? clampPos(p) : null;
  } catch { return null; }
}
function save(p) {
  try { window.localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* a convenience: a blocked store just forgets */ }
}

export default function useZorroPosition() {
  const [pos, setPos] = useState(() => load() || defaultPos());
  const [dragging, setDragging] = useState(false);
  const drag = useRef(null);
  const moved = useRef(false);

  // Keep him on screen when the window shrinks.
  useEffect(() => {
    const fit = () => setPos((p) => clampPos(p));
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  const onPointerDown = useCallback((e) => {
    if (e.button !== 0) return;
    drag.current = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y };
    moved.current = false;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }, [pos]);
  const onPointerMove = useCallback((e) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (!moved.current && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    moved.current = true;
    setDragging(true);
    setPos(clampPos({ x: d.ox + dx, y: d.oy + dy }));
  }, []);
  const onPointerUp = useCallback(() => {
    if (!drag.current) return;
    drag.current = null;
    if (moved.current) setPos((p) => { save(p); return p; });
    setDragging(false);
  }, []);
  const onKeyDown = useCallback((e) => {
    const step = e.shiftKey ? 96 : 24;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    setPos((p) => { const n = clampPos({ x: p.x + d[0], y: p.y + d[1] }); save(n); return n; });
  }, []);
  // A drag ends in a click on the same button; that click must not also open or close the chat.
  const wasDrag = useCallback(() => { const m = moved.current; moved.current = false; return m; }, []);

  return { pos, dragging, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onKeyDown }, wasDrag };
}
