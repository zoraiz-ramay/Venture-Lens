/* Presentation-only text helpers for the profile. None of these add a word the run did not hold:
 * they remove sentences, shorten units or pick a clause, so a displayed fact still traces to the
 * same source it did before. */

/* A sentence that reports what the model was NOT told ("The provided information does not specify
   their target industries") is a remark about the prompt, not a fact about the company. The
   summariser is now told not to write them (core/summarize.py, which strips them on the same
   pattern); this filter is what cleans the runs already stored. */
const FILLER = new RegExp([
  String.raw`\b(?:the\s+)?(?:provided|available|given|supplied)\s+(?:information|data|materials?|sources?|descriptions?|pitch|details|text|records?|context)\s+(?:does|do|did)\s+not\b`,
  String.raw`\b(?:is|are|was|were)\s+not\s+(?:specified|mentioned|stated|provided|disclosed|detailed|described)\s+in\s+the\s+(?:provided|available|given|supplied)\b`,
  String.raw`\bno\s+(?:further\s+|additional\s+)?(?:information|details?)\s+(?:is|are|was|were)\s+(?:provided|available|given)\b`,
].join("|"), "i");

/* Split at sentence ends and joined again, so nothing but a filler sentence is touched. Sentences
   used to be collected by pattern, and a full stop inside one — "N.V.", "nebius.com", "$15.5
   billion" — matched none, so the text before it was dropped: Nebius's summary read "V. is a Dutch
   AI cloud company." A stop followed by a lower-case word is an abbreviation, not an end. */
export function dropFiller(text) {
  const s = String(text || "").trim();
  if (!s) return "";
  const sentences = s.split(/(?<=[.!?])\s+(?=[^a-z])/);
  return sentences.filter((x) => !FILLER.test(x)).join(" ").replace(/\s{2,}/g, " ").trim();
}

/** Whether `text` names the company as a word, not as part of another one ("Humanoid" in
 *  "Siemens / Humanoid", not in "humanoids"). */
export function namesCompany(text, company, { caseSensitive = false } = {}) {
  const name = String(company || "").trim();
  if (name.length < 2) return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, caseSensitive ? "u" : "iu").test(String(text || ""));
}

/* "$152 million Series A; total funding reported as $270 million by Humanoids Daily" is two
   facts in one tile. The headline is the first clause, the rest is the tile's tooltip. The units
   are shortened ("$152M") so a tile holds one figure at one size. */
const compactUnits = (s) => s
  .replace(/(\d[\d.,]*)\s*(?:million|mn)\b/gi, "$1M")
  .replace(/(\d[\d.,]*)\s*(?:billion|bn)\b/gi, "$1B");

export function fundingHeadline(text) {
  const s = String(text || "").trim();
  if (!s) return { headline: "", detail: "" };
  const at = s.search(/[;(]/);
  const first = (at > 0 ? s.slice(0, at) : s).trim().replace(/[,.]$/, "");
  const rest = at > 0 ? s.slice(at).replace(/^[;(\s]+|\)\s*$/g, "").trim() : "";
  return { headline: compactUnits(first), detail: rest };
}

/* LinkedIn publishes a band ("201-500", "10,001+"), not a count. A cited count inside the band
   agrees with it, whatever the two look like side by side; only one outside it is a conflict. */
export function bandConflict(count, band) {
  const n = Number(String(count || "").replace(/[^\d.]/g, ""));
  const nums = String(band || "").match(/\d[\d,]*/g)?.map((x) => Number(x.replace(/,/g, ""))) || [];
  if (!n || !nums.length) return false;
  const [lo, hi] = nums.length > 1 ? nums : [nums[0], /\+/.test(band) ? Infinity : nums[0]];
  return n < lo || n > hi;
}
