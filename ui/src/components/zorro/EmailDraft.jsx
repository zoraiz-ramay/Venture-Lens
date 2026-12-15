import React, { useEffect, useRef, useState } from "react";
import { iconClose, iconCopy, iconMail } from "@siemens/ix-icons/icons";
import Icon from "../Icon.jsx";
import { URL_MAX, mailtoUrl } from "./emailDraft.js";

/* The draft, editable, before it leaves for Outlook: the reviewer adds who it is for and reads what it
   says. Opening it creates a new message in their own mail client; nothing is sent from here. */
export default function EmailDraft({ draft, onClose }) {
  const [d, setD] = useState(draft);
  const [copied, setCopied] = useState(false);
  const first = useRef(null);
  const back = useRef(null);
  useEffect(() => {
    back.current = document.activeElement;
    first.current?.focus();
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); back.current?.focus?.({ preventScroll: true }); };
  }, [onClose]);
  const set = (k) => (e) => { setD((x) => ({ ...x, [k]: e.target.value })); setCopied(false); };
  // A mailto: link opens the laptop's mail app — Outlook on a Siemens machine — with the draft in it.
  const mailto = mailtoUrl(d);
  const tooLong = mailto.length > URL_MAX;
  const copy = async () => {
    try { await navigator.clipboard.writeText(`Subject: ${d.subject}\n\n${d.body}`); setCopied(true); } catch { setCopied(false); }
  };
  return (
    <div className="email-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="email-draft" role="dialog" aria-modal="true" aria-labelledby="email-draft-title">
        <header>
          <h3 id="email-draft-title"><Icon icon={iconMail} size={16} />Email draft</h3>
          <button type="button" className="zc-remove" aria-label="Close the draft" onClick={onClose}><Icon icon={iconClose} size={14} /></button>
        </header>
        <label>To<input ref={first} type="email" multiple value={d.to} onChange={set("to")} placeholder="name@siemens.com" /></label>
        <label>Subject<input value={d.subject} onChange={set("subject")} /></label>
        <label>Message<textarea rows={12} value={d.body} onChange={set("body")} /></label>
        {tooLong && <p className="email-note" role="status">Too long to open as a new message directly. Copy it and paste it into a new email.</p>}
        <footer>
          <a className={`email-open${tooLong ? " off" : ""}`} href={tooLong ? undefined : mailto} aria-disabled={tooLong}>
            <Icon icon={iconMail} size={14} />Open in Outlook</a>
          <button type="button" className="email-alt" onClick={copy}><Icon icon={iconCopy} size={14} />{copied ? "Copied" : "Copy"}</button>
        </footer>
      </div>
    </div>
  );
}
