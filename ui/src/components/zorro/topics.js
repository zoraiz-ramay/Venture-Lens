/* What Zorro is asked, for each way a reviewer can bring him something. A topic is plain data:
 *   title       — what he is helping with, shown above the conversation
 *   quote       — the words on the page he was handed, if any
 *   suggestions — one-click questions
 *   frame(q)    — a question as sent, with the context it was asked in
 *
 * His voice — three short lines, only the sources he used, estimates labelled — is the server's
 * (core/chat.py _ZORRO_SYSTEM, asked with persona "zorro"), not a suffix on each question.
 */

const QUOTE_MAX = 600;
const clip = (t, n) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

/* Six questions when Zorro opens: three he answers from the web (the startup, its competitors, its
   market) and three from the app's own databases (core/db_search.py) — the applicants, the
   Xcelerator sellers and the Siemens tools. Each database question names its database, which is
   what routes it there (core/chat.py zorro_wants_database). */
export function generalTopic(company) {
  const who = company || "this startup";
  return {
    kind: "general", title: `Ask about ${who}`,
    suggestions: [`Summarise ${who} in three lines`, "Who are its closest competitors?",
      `How big is ${who}'s market, and how fast is it growing?`,
      `Which startups in our applications database are most like ${who}?`,
      `Which Xcelerator sellers already offer something like ${who}?`,
      `Which Siemens tools could ${who} build on?`],
    frame: (q) => q,
  };
}

/* The canvas: Zorro draws a table or a chart when asked (core/chat.py CANVAS). Its six questions mix
   the comparisons a reviewer most often wants drawn with what the app's databases can lay out. */
export function canvasTopic(company, sector) {
  const who = company || "this startup";
  const field = sector || "its industry";
  return {
    kind: "canvas", title: "Customize your search",
    suggestions: [`Compare ${who}'s funding with its closest competitors as a bar chart`,
      `A table of ${who}'s competitors: founded, headquarters and funding`,
      `Chart the funding raised in ${field} by year`,
      `List the applicants in our database that work on ${field}`,
      `Chart the funding of the applicants most like ${who}`,
      `Which department needs could ${who} answer?`],
    frame: (q) => `${q} (for ${who}'s profile canvas)`,
  };
}

export function stepTopic(step, company) {
  return {
    kind: "step", title: step.label, quote: step.text,
    suggestions: ["Explain the technical terms in this", "How does this work in practice?", "What is new about this compared with alternatives?"],
    frame: (q) => `${company}, "${step.label}": "${step.text}"\n\n${q}`,
  };
}

/* Each key metric has its own questions. Clicking one offers them rather than answering "what is
   revenue?", which nobody reading the profile needs told. Revenue asks for estimates on purpose:
   Zorro may give a figure from preorders or contracts, labelled as such. */
const METRIC_QUESTIONS = {
  Employees: (c) => [`How has ${c}'s headcount changed over time?`, "Is the team growing or shrinking right now?", "How does its team size compare with competitors?"],
  Founded: (c) => [`What has ${c} achieved since it was founded?`, "How old is it compared with its competitors?", "Who founded it, and what did they do before?"],
  Funding: (c) => [`How much has ${c} raised in total?`, "Who led its latest round, and at what valuation?", "How does its funding compare with its competitors?"],
  Revenue: (c) => [`What is ${c}'s revenue or ARR?`, "Is there an estimate from preorders, contracts or pilots?", `How does ${c} make money?`],
  Location: (c) => [`Why is ${c} based there?`, "Does it have other offices or sites?", "Which incentives or clusters does that location offer?"],
};

function metricTopic(field, text, company, shown) {
  const value = shown ?? text.replace(new RegExp(`^${field}\\s*`, "i"), "").trim();
  return {
    kind: "metric", title: field, quote: `${field}: ${value || "—"}`,
    suggestions: METRIC_QUESTIONS[field](company),
    frame: (q) => `${company}'s ${field.toLowerCase()} is shown on its profile as "${value || "not found"}". ${q}`,
  };
}

/* An investor: what they put into this company is on the heatmap; what they put into the whole
   industry is not recorded anywhere, so it is what Zorro is asked to find. */
export function investorTopic(investor, industry, company) {
  const field = industry || "this industry";
  return {
    kind: "investor", title: investor, quote: industry ? `${investor} · ${industry}` : investor,
    suggestions: [`How much has ${investor} invested in ${field} overall?`, `Which other ${field} startups has ${investor} backed?`,
      `How large is ${investor}'s latest fund?`],
    frame: (q) => `${investor} is an investor in ${company}${industry ? `, which works in ${industry}` : ""}. ${q}`,
  };
}

/* Anything else on the profile the reviewer clicked while Zorro was open: the words in that block
   and the section they sit in. A block can say what it is (data-zorro-field on a key metric,
   data-zorro-investor on an investor) to get its own questions. A click only hands the block over;
   Zorro offers questions and searches nothing until one is asked. */
export function pointTopic(text, section, company, hint = {}) {
  if (hint.field && METRIC_QUESTIONS[hint.field]) return metricTopic(hint.field, text, company, hint.value);
  if (hint.investor) return investorTopic(hint.investor, hint.industry, company);
  const quote = clip(text, QUOTE_MAX);
  const where = section ? `the "${section}" part of ${company}'s profile` : `${company}'s profile`;
  return {
    kind: "point", title: section || "On this profile", quote,
    suggestions: ["What does this mean?", "Why does it matter for evaluating this startup?", "Where does this come from?"],
    frame: (q) => `About this from ${where}: "${quote}"\n\n${q}`,
  };
}

/* A reply's text made ready for the chat. Web answers sometimes write their citations inline as
   markdown — "([ifr.org](https://…))" — which reads as noise in a sentence, so those come out of the
   words (inlineLinks keeps them as sources). And Zorro's kind-of-figure labels ("Estimated: …") at
   the start of a line become tags. */
export const LABELS = ["Estimated", "Reported", "Self-reported", "Projected", "Unconfirmed"];
const MD_LINK = /\[([^\]]+)\]\((https?:[^)\s]+)\)/g;
const LABEL = new RegExp(`^(\\s*(?:[-*•]\\s+)?)(?:\\*\\*)?(${LABELS.join("|")})(?:\\*\\*)?:(?:\\*\\*)?\\s*`, "gim");
export function tidy(text) {
  return String(text || "")
    // A reference list written at the end ("[1] Reuters, May 2026 …") repeats the source chips.
    .replace(/^\s*\[\d+\]\s+\S.*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .replace(/\s*\(\s*\[[^\]]+\]\(https?:[^)\s]+\)\s*\)/g, "")
    .replace(MD_LINK, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(LABEL, (m, lead, word) => `${lead}{{${LABELS.find((l) => l.toLowerCase() === word.toLowerCase())}}} `);
}
function inlineLinks(text) {
  return [...String(text || "").matchAll(MD_LINK)].map((m) => ({ title: m[1], url: m[2] }));
}

/* The links worth showing, at most three: the ones the reply cites ([n] markers, in the order it
   cites them), else the ones it wrote inline, else the first two it was given — so "only relevant
   links" holds whichever way the reply was written. */
const CITE = /\[(\d+)\]/g;
export function citedSources(text, evidence = [], max = 3) {
  const seen = new Set(), out = [];
  const add = (key, s) => { if (s?.url && !seen.has(key) && out.length < max) { seen.add(key); out.push(s); } };
  for (const m of String(text || "").matchAll(CITE)) add(`n${m[1]}`, evidence[Number(m[1]) - 1] && { n: Number(m[1]), ...evidence[Number(m[1]) - 1] });
  if (out.length) return out;
  inlineLinks(text).forEach((s, i) => add(s.url.split(/[?#]/)[0], { n: i + 1, ...s }));
  if (out.length) return out;
  return evidence.map((s, i) => ({ n: i + 1, ...s })).filter((s) => s.url).slice(0, 2);
}

export function moodFor(reply) {
  return !reply || reply.provider === "none" ? "none" : "found";
}
