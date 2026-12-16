
/* A reviewer's own changes to Team & ecosystem, made through Zorro (api/store.py my_team): a name
   added to a list, one removed from it, or a note on one. Theirs alone and always marked as theirs —
   the research underneath is unchanged, never rewritten, never scored. A removed name stays in its
   column, struck through, so the change can be seen and undone. */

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
