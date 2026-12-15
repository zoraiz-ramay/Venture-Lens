import React, { createContext, useContext } from "react";
import { iconUndo } from "@siemens/ix-icons/icons";
import Icon from "../../components/Icon.jsx";

/* A reviewer's own changes to Team & ecosystem, made through Zorro (api/store.py my_team): a name
   added to a list, one removed from it, or a note on one. Theirs alone and always marked as theirs —
   the research underneath is unchanged, never rewritten, never scored. A removed name stays in its
   column, struck through, so the change can be seen and undone. */

export const LIST_OF = { investor: "investors", programme: "programmes", partner: "partners", customer: "customers" };
const key = (s) => String(s || "").trim().toLowerCase();
export const TAG = { add: "Added by you", remove: "Removed by you", note: "Your note" };

/** The column's items with this reviewer's changes applied: researched names first, then their
    additions, then what they removed. */
export function withEdits(items, edits, list) {
  const mine = (edits || []).filter((e) => e.list === list);
  const byName = new Map(mine.map((e) => [key(e.name), e]));
  const base = items.map((x) => (byName.has(key(x.name)) ? { ...x, mine: byName.get(key(x.name)) } : x));
  const added = mine.filter((e) => e.op === "add" && !items.some((x) => key(x.name) === key(e.name)))
    .map((e) => ({ name: e.name, mine: e }));
  return [...base.filter((x) => x.mine?.op !== "remove"), ...added, ...base.filter((x) => x.mine?.op === "remove")];
}

export function editFor(edits, kind, name) {
  return (edits || []).find((e) => e.list === LIST_OF[kind] && key(e.name) === key(name)) || null;
}

/** The open detail's change, if the reviewer made one: read by DetailFrame. */
export const EditContext = createContext(null);

export function MineNote() {
  const ctx = useContext(EditContext);
  if (!ctx?.edit) return null;
  const { edit, undo } = ctx;
  return (
    <div className="inv-block mine-note">
      <p className="mine-note-head"><span className="answer-label">{TAG[edit.op]}</span>
        {undo && (
          <button type="button" className="mine-undo" aria-label={`Undo your change to ${edit.name}`} title="Undo"
            onClick={undo}><Icon icon={iconUndo} size={16} /></button>
        )}
      </p>
      {edit.note && <p className="inv-text">{edit.note}{edit.source_url && (
        <> <a href={edit.source_url} target="_blank" rel="noopener noreferrer">Source</a></>)}</p>}
    </div>
  );
}
