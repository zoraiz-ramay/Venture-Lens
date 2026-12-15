/* Email drafts for the reviewer to send from their own mail client — nothing is sent from the app.
   A canvas chart becomes an email here, from its own figures and sources, with no model call; an
   email Zorro writes on request comes back from /api/ask with its sources already listed. Both open
   as a new message in desktop Outlook through a mailto: link, so they need no mailbox permission, at the cost of plain text
   and a length cap: mail clients and browsers cut a link at about 2,000 characters. */

export const URL_MAX = 2000;

const num = (v) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 });

export function chartEmail(item, company) {
  const who = company || "this startup";
  const unit = item.unit ? ` ${item.unit}` : "";
  const lines = "rows" in item
    // One value per row needs no column name ("Artem Sokolov: CEO", not "…: Role CEO").
    ? item.rows.map((r) => `• ${r[0]}: ${r.slice(1).map((c, i) => (r.length > 2 ? `${item.columns[i + 1]} ${c}` : c)).join(" · ")}`)
    : item.labels.map((l, i) => `• ${l}: ${item.series
      .map((s) => `${item.series.length > 1 ? `${s.name} ` : ""}${num(s.values[i])}${unit}`).join(" · ")}`);
  const refs = (item.sources || []).map((s, i) => `[${i + 1}] ${s.title || s.url} — ${s.url}`);
  const body = ["Hi,", `Here is "${item.title}" from ${who}'s profile in Venture Lens:`, lines.join("\n"), item.note,
    refs.length ? `Sources:\n${refs.join("\n")}` : ""].filter(Boolean).join("\n\n");
  const subject = item.title.toLowerCase().includes(who.toLowerCase()) ? item.title : `${who}: ${item.title}`;
  return { to: "", subject, body };
}

const query = (d) => [["subject", d.subject], ["body", d.body]]
  .filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");

/** A new message in the computer's own mail app: desktop Outlook on a Siemens laptop. */
export function mailtoUrl(d) {
  return `mailto:${encodeURIComponent(d.to || "").replace(/%40/g, "@").replace(/%2C/g, ",")}?${query(d)}`;
}

/** "draft an email about this chart": a chart's email needs no model call. Null for anything else. */
export function asksForEmail(text) {
  return /\b(e-?mail|mail)\b/i.test(String(text || "")) ? true : null;
}
