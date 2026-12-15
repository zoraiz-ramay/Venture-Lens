/* The names in Team & ecosystem's columns, read off the run. Kept apart from the components so the
   columns, the detail panel and their tests share one reading. */

export const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function findByName(rows, name) {
  return (rows || []).find((r) => norm(r.name) === norm(name)) || null;
}

/* Reference customers: only accounts the research ties to this startup, never a split of free text.
   It used to fall back to the application form's "Reference customers" box cut on line breaks,
   which put "Industries addressed:" and "For scale-up" on screen as customers. Named customers are
   the ones the traction rubric counted — grounded to this company, a customer relationship rather
   than an investor or partner, and a name rather than a fragment (core/traction.py,
   core/text.is_named_org) — with the source it was found in. */
export function namedCustomers(res) {
  const division = (res?.traction?.divisions || []).find((d) => d.id === "customers");
  const counted = (division?.items || []).filter((i) => i.counted);
  if (counted.length) {
    return counted.map((i) => ({ name: i.name, url: i.source_url || "", origin: i.origin || "research" }));
  }
  return (res?.deep_profile?.reference_customers || []).filter((n) => typeof n === "string" && n.trim())
    .map((n) => ({ name: n.trim(), url: "", origin: "research" }));
}
