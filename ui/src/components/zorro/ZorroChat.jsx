import React, { useEffect, useRef, useState } from "react";
import { IxIconButton } from "@siemens/ix-react";
import { iconClose, iconMail, iconSendRight } from "@siemens/ix-icons/icons";
import AnswerText from "../AnswerText.jsx";
import ErrorBox from "../ErrorBox.jsx";
import Icon from "../Icon.jsx";
import ZorroBot from "./ZorroBot.jsx";
import { citedSources, tidy } from "./topics.js";

/* Zorro's chat window. One conversation for the whole visit: each thing the reviewer hands him
   (the wheel's step, a block they clicked) starts a new chapter in it, headed by the words it is
   about, so a follow-up can still lean on what came before.

   Replies are short by the server's instruction (persona "zorro") and show only the links they
   cite. Where a reply came from is not announced — searching is simply what Zorro does — except
   the one case a reviewer must not miss: an answer from the model's memory, with nothing checked. */

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
}

/* What a reply saved for the reviewer, when they asked Zorro to set a figure: said once, plainly.
   Undoing it is the box's own business (click the figure on the fact sheet), not the chat's. */
function Saved({ saved }) {
  return (
    <p className="zorro-saved" role="status">
      Saved for you: <strong>{saved.field}</strong> {saved.value} <span className="answer-label">{saved.label}</span>
    </p>
  );
}

const TABLE_LABELS = { applications: "startup applications", tools: "Siemens tools",
  xcelerator_sellers: "Xcelerator sellers", department_needs: "department needs" };

/* An answer from the app's own databases (core/db_search.py) shows how its rows were found: the
   SQL Zorro ran and any search by meaning. Closed by default; it is there for the reviewer who wants
   to check a list before trusting it, or to see why something is missing from it. */
function DatabaseQuery({ db }) {
  return (
    <details className="zorro-db">
      <summary>How Zorro searched the databases</summary>
      {db.semantic.map((s, i) => (
        <p key={i}>Closest in meaning among {TABLE_LABELS[s.table] || s.table}: “{s.query}”
          {s.method === "words" && " (matched by words: search by meaning is not available here)"}</p>
      ))}
      <code className="zorro-sql">{db.sql}</code>
      {db.truncated && <p>More rows matched; Zorro read the first {db.rows}.</p>}
    </details>
  );
}

function Reply({ m, onEmail }) {
  const links = citedSources(m.text, m.evidence);
  return (
    <div className="zorro-reply">
      {m.provider === "model" && <span className="dock-src warn">Not checked against a source</span>}
      <div className="dock-text"><AnswerText text={tidy(m.text)} sources={m.evidence} /></div>
      {links.length > 0 && (
        <ul className="zorro-links" aria-label="Sources">
          {links.map((s) => (
            <li key={s.n}><a href={s.url} target="_blank" rel="noopener noreferrer">
              <span className="zorro-link-n">{s.n}</span>{s.title && !/^https?:/.test(s.title) ? s.title : hostOf(s.url)}</a></li>
          ))}
        </ul>
      )}
      {m.database?.sql && <DatabaseQuery db={m.database} />}
      {m.saved && <Saved saved={m.saved} />}
      {m.teamSaved && (
        <p className="zorro-saved" role="status">Saved to your Team &amp; ecosystem: <strong>{m.teamSaved.name}</strong>
          {" "}({{ add: "added", remove: "removed", note: "note added" }[m.teamSaved.op]})</p>
      )}
      {m.email && (
        <button type="button" className="zorro-email" onClick={() => onEmail(m.email)}>
          <Icon icon={iconMail} size={14} />Open the email draft: {m.email.subject}</button>
      )}
      {m.undrawn && <p className="zorro-saved muted" role="status">{m.undrawn}</p>}
      {m.drawn && (
        <p className="zorro-saved" role="status">Drawn on your canvas: <strong>{m.drawn}</strong>{" "}
          <a href="#profile-zorro-canvas">See it</a></p>
      )}
    </div>
  );
}

function Typing() {
  return <div className="zorro-typing" role="status" aria-label="Zorro is thinking"><span /><span /><span /></div>;
}

export default function ZorroChat({ chatRef, place, items, busy, error, mood, suggestions, company, onSend, onClose, onEmail }) {
  const [q, setQ] = useState("");
  const input = useRef(null);
  const body = useRef(null);
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { body.current?.scrollTo?.({ top: body.current.scrollHeight, behavior: "smooth" }); }, [items, busy]);
  const send = (text) => { if (text.trim() && !busy) { onSend(text.trim()); setQ(""); } };

  return (
    <div ref={chatRef} className="zorro-chat" role="dialog" aria-modal="false" aria-labelledby="zorro-name"
      style={place ? { left: place.left, top: place.top, maxHeight: place.maxHeight } : undefined}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <div className="zorro-head">
        <ZorroBot mood={mood} size={36} />
        <div className="zorro-who">
          <strong id="zorro-name">Zorro</strong>
          <span className="zorro-topic">{company ? `on ${company}` : "your profile helper"}</span>
        </div>
        <IxIconButton icon={iconClose} variant="subtle-tertiary" size="24" aria-label="Close Zorro" onClick={onClose} />
      </div>
      <div className="zorro-body" ref={body} aria-live="polite">
        {items.length === 0 && (
          <p className="zorro-intro">Ask me anything about {company || "this startup"}, or ask me to set a figure
            for you. While I'm open, click any text or figure on the page and I'll take it up.</p>
        )}
        {items.map((m, i) => {
          if (m.role === "context") {
            return (
              <div key={i} className="zorro-context">
                <span className="zorro-context-title">{m.title}</span>
                {m.quote && <blockquote className="zorro-quote">{m.quote}</blockquote>}
              </div>
            );
          }
          return m.role === "user" ? <div key={i} className="dock-msg user">{m.text}</div> : <Reply key={i} m={m} onEmail={onEmail} />;
        })}
        {busy && <Typing />}
        {error && <ErrorBox message={error} />}
        {!busy && suggestions.length > 0 && (
          <div className="zorro-chips" aria-label="Suggested questions">
            {suggestions.map((s) => <button key={s} type="button" onClick={() => send(s)}>{s}</button>)}
          </div>
        )}
      </div>
      <div className="zorro-input">
        <textarea ref={input} className="input dock-field" rows={1} value={q} aria-label="Ask Zorro" placeholder="Ask Zorro…"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(q); } }} />
        <IxIconButton icon={iconSendRight} variant="primary" disabled={busy || !q.trim()} aria-label="Send to Zorro" onClick={() => send(q)} />
      </div>
    </div>
  );
}
