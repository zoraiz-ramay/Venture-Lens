---
paths:
  - "core/solve.py"
  - "core/ask.py"
  - "core/ask_present.py"
  - "core/catalogs.py"
  - "api/routes_solve.py"
  - "api/jobs.py"
  - "ui/src/pages/solve/**"
  - "tests/test_solve_flow.py"
  - "tests/test_ask*.py"
---

## Solve a Problem: results first, sharpened after

`core/solve.py` behind `/workspace`. A reviewer states a problem; within seconds they see the
startups that **applied to Siemens**, then the market (Tracxn → GlassDollar → web), and sharpen,
compare or question the shortlist from there. It runs as a job (`api/jobs.py`), and the worker
merges `interpretation` and `applicants` into `partial` as each lands — the page polls the job and
shows them while the market is still being searched.

- **Applicants are searched by meaning.** The applications workbook is embedded into
  `data/applications_index/` (`scripts/build_tool_index.py --catalog applications`, ~10s; rerun
  after any change to the workbook) and fused with word overlap, like tools. Two shared keywords
  used to be the bar, so "predict failures" missed "anomaly detection on machine data". Without
  the index it is words alone, and the page says so (`retrieval.method`).
- **An application's `status`, contact and referral never leave the server.** `core/catalogs.py`
  does not copy them into an entry, so no result built from one can carry them;
  `tests/test_solve_flow.py` pins it. The product owner asked for status not to be shown.
- **A band, not a number.** `rank` judges `strong | good | possible` against anchored definitions
  (what the description *states*), replacing a 0–100 relevance with no rubric. Offline, shared
  words can reach `good`, never `strong`.
- **The reason may be the model's; the evidence may not.** A `quote` the rank stage cites must be
  a verbatim span of the description it was shown, or it is dropped. Before ranking, an applicant
  shows `why_quote` — the pitch sentence sharing most with the problem, copied, not generated.
- **Facets are questions about the reviewer's problem**, never claims about a company, which is
  why a model may write them. `refined_brief` accepts only an offered option of an offered facet,
  in code. `POST /api/solve/{job}/refine` re-ranks what was found and searches **nothing** — the
  market is widened by starting a new search with the refined brief. The first refinement keeps
  `unrefined`, so clearing every choice restores the original result.
- **Follow-ups go through the assistant's path** (`POST /api/solve/{job}/ask` →
  `chat_assistant(run_facts=shortlist_facts(...), facts_subject=...)`): the shortlist's own facts
  first, then Tracxn, then the model's web search. Both follow-up routes read the search from the
  reviewer's own job record, never from the request.
- **Compare is not an endpoint.** Each candidate carries `facts` with their source — application
  answers (self-reported), the profile columns GlassDollar filled into the workbook, or an earlier
  evaluation of the same company (`api/routes_solve.attach_runs`, a read, never a search). A fact
  nobody stated is "—".

## Questions, not only problems: count, list, lookup

`core/ask.py` + `core/ask_present.py`. `api/routes_solve.plan_for` sends a plain problem statement
down the shortlist path above without a model call (`ask.quick_intent`); a count, list or lookup
question is planned (closed enums, enforced in code) and answered by a fixed team of roles —
interpreter, Siemens-records analyst, market scout (Tracxn), analyst — traced in `result.agents`.

- **Numbers are counted in code, never by a model.** A company is in a count only with a verbatim
  quote from its own description (core = what they do, mentions = in passing; offline never core).
  Every chart is built in code with the record ids behind each bar.
- **The analyst may choose views and write ≤4 sentences; it may not introduce a number.** Any
  sentence holding a number that is not a computed figure is dropped (`narrative.dropped`).
- **Siemens' records** are applications, stored evaluations and nothing else. The Xcelerator
  catalog only marks a known startup as a partner — as records of their own its sellers made IBM a
  "quantum startup". Each relationship carries its evidence level; a sourced one needs an http URL,
  a self-reported "Siemens is a customer" must read as one (hopes and "e.g. Siemens" are vetoed),
  a recalled HQ never enters a country count, and Siemens Healthineers is not Siemens.
- **The market figure is Tracxn's or nothing.** When Tracxn could not apply a filter
  (`market.query.unmapped`) the total is labelled unfiltered; the web never produces a count.
- **GlassDollar is rate-limited**, so a list never hydrates through it: `/details` looks up one
  company on request, cached for everyone, exact-name only. `/verify` checks up to ten market
  companies on the web with the evaluation's own Siemens-relationship gate. `/narrow` filters the
  stored answer in code and searches nothing.
