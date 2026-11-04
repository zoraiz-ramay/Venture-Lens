import React, { useEffect, useId, useState } from "react";

/**
 * The first `limit` rows of a list, and the control that reveals the rest.
 *
 * Collapses again whenever `resetKey` changes, so narrowing a table to a different subset
 * starts from its first rows rather than inheriting an expansion made for another list.
 * Returns `{ visible, control, listId }`: `listId` goes on the element holding the rows so
 * the button can name what it expands; `control` is null when nothing is hidden.
 */
export function useShowMore(items, { limit = 10, resetKey, noun = "rows" } = {}) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  useEffect(() => { setExpanded(false); }, [resetKey]);

  const all = items || [];
  const hidden = all.length - limit;
  const visible = expanded || hidden <= 0 ? all : all.slice(0, limit);
  const control = hidden > 0 ? (
    <div className="show-more">
      <span className="muted">
        {expanded ? `Showing all ${all.length} ${noun}` : `Showing ${limit} of ${all.length} ${noun}`}
      </span>
      <button type="button" className="tool-btn" aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded((v) => !v)}>
        {expanded ? "Show less" : `Show more (${hidden})`}
      </button>
    </div>
  ) : null;
  return { visible, control, listId };
}
