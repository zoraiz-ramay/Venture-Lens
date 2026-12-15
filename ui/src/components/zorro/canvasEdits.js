/* Changing a chart already on the canvas. How it is drawn (type, colours, highlight, order) is the
   reviewer's to change and costs no model call: the request is recognised here and sent as a style
   patch (PATCH /api/runs/{id}/canvas/{item}, validated by core.chat.canvas_restyle). Anything that
   changes what the chart says ("add Agility", "use the latest round") goes to Zorro with the chart
   attached, and his revision replaces it. Asked to recolour the bars, he used to search again and
   draw a second chart beside the first. */

// The most bars that can each take their own colour: the categorical palette has six, never cycled.
export const COLOR_EACH_MAX = 6;

// Words that mean the figures themselves should change: never handled as a restyle.
const CONTENT = /\b(add|include|remove|drop|delete|exclude|replace|instead|latest|refresh|more|fewer|another|other|data|figures?|numbers?|values?|sources?|competitors? like|why|what|who|how much)\b/i;
const OWN_COLOURS = /\b(different|distinct|separate|unique|own|individual)\s+colou?rs?\b|\bcolou?rs?\b.*?\b(for\s+|per\s+)?(each|every)\b|\b(each|every)\s+\w+\s+(a\s+)?(different|its own)\s+colou?r\b/i;
const ONE_COLOUR = /\b(same|one|single|uniform)\s+colou?r\b/i;

export function canColorEach(item) {
  return item.type === "bar" && (item.series || []).length === 1 && (item.labels || []).length <= COLOR_EACH_MAX;
}

/** A style patch for a request that only changes how `item` is drawn, or null when the request
    asks for anything else, or for something this chart cannot become. */
export function restyleFromText(text, item) {
  const q = String(text || "");
  if (!item || CONTENT.test(q)) return null;
  const patch = {};
  const chart = !("rows" in item);
  if (ONE_COLOUR.test(q)) patch.color_by = "series";
  else if (OWN_COLOURS.test(q)) patch.color_by = "category";
  if (chart && /\b(as|to|into|a|make it)\s+(a\s+)?line\b|\bline (chart|graph)\b/i.test(q)) patch.type = "line";
  else if (chart && /\b(as|to|into|make it)\s+(a\s+)?bars?\b|\bbar (chart|graph)\b/i.test(q)) patch.type = "bar";
  else if (/\b(as|to|into|make it)\s+(a\s+)?table\b/i.test(q)) patch.type = "table";
  if (chart && /\b(sort|order|rank)\b/i.test(q)) {
    patch.sort = /\b(asc|ascending|smallest|lowest|least)\b/i.test(q) ? "asc" : "desc";
  }
  const hl = q.match(/\bhighlight\s+(.+?)[.!?]*$/i);
  if (hl && chart) {
    const label = (item.labels || []).find((l) => l.toLowerCase() === hl[1].trim().toLowerCase().replace(/^the\s+/, ""));
    if (!label) return null;
    patch.highlight = label;
  }
  if (!Object.keys(patch).length) return null;
  if (patch.color_by === "category" && !canColorEach({ ...item, type: patch.type || item.type })) return null;
  return patch;
}

/** What Zorro says after applying a restyle himself. */
export function describeRestyle(patch) {
  const parts = [];
  if (patch.type) parts.push(`shown as a ${patch.type === "table" ? "table" : `${patch.type} chart`}`);
  if (patch.color_by === "category") parts.push("each bar in its own colour");
  if (patch.color_by === "series") parts.push("one colour for all bars");
  if (patch.sort) parts.push(patch.sort === "asc" ? "sorted smallest first" : "sorted largest first");
  if (patch.highlight) parts.push(`${patch.highlight} highlighted`);
  return `Done: ${parts.join(", ")}.`;
}

/** The spec Zorro reads when asked to change a chart's content: what it says, not its sources or id. */
export function chartBrief(item) {
  const { id, created_at: _c, sources: _s, style: _st, ...spec } = item;
  return JSON.stringify(spec);
}

/** A chart on the canvas as the thing being talked about: follow-ups change it rather than add one. */
export function chartTopic(item) {
  const suggestions = [];
  if (canColorEach(item) && item.style?.color_by !== "category") suggestions.push("Use a different colour for each bar");
  if (item.type !== "table") suggestions.push(item.type === "bar" ? "Show it as a line chart" : "Show it as a bar chart");
  suggestions.push("Draft an email with this chart", "Add another close competitor");
  return {
    kind: "chart", itemId: item.id, title: `Chart: ${item.title}`,
    suggestions: suggestions.slice(0, 3),
  };
}
