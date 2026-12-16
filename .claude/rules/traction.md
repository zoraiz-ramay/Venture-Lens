---
paths:
  - "core/traction.py"
  - "core/traction_lookup.py"
  - "core/text.py"
  - "core/config.py"
---

## Traction is a points rubric, not a judgement

`core/traction.py` scores the product owner's table — Funding 30 · Customers 30 · Revenue 30 ·
Employees 10, bands in `config.TRACTION_RUBRIC` — deterministically, from facts the run already
holds. It costs nothing per run, is recomputed for every stored run as it is read
(`with_traction`, called from `api/store.py` and `api/workspace.py`), and replaces the model's
holistic `dimensions.traction`; the model's number stays beside it as `traction_llm`, because the
gap between the two across the corpus is the calibration signal.

- **An unevidenced division is dropped, never scored zero**, and the rest are normalised over what
  remains. Confidence is the share of the 100 points that were evidenced (employees only → 10%),
  so a score normalised from one small division reads as thin rather than strong. A *sourced*
  "pre-revenue" is the opposite case: a real 0 that stays in the denominator.
- **The model supplies words, never numbers.** The one extraction call it rides
  (`_extract_commercial_posture`) returns a revenue *quote*, which must appear verbatim in the
  evidence, and Python parses the figure out of it (`text.parse_money`). A model asked for a
  revenue number rounds, converts and occasionally invents one.
- **A third-party revenue estimate is never revenue.** Data brokers (Growjo, SignalHire, ZoomInfo,
  Owler…) publish modelled revenue for every company. The prompt always said so, but only the model
  enforced it: Gemini 2.5 Flash scored SignalHire's "revenue … varies between 50M and 100M" as
  30 points for Tridiagonal while the gpt-6 models left it out. `text.is_revenue_estimate` (broker
  host, or estimate wording) now marks it `estimate` at extraction and again when traction is scored
  — recomputed on read, so `VERSION` v3 corrects stored runs. It is still shown, with its source.
- **Sales a revenue can be estimated from are captured, never scored.** A hardware startup often
  publishes pre-orders, a backlog or units shipped and no revenue. The same extraction call returns
  them as `commercial.sales` (`sales_web` search; `profile._clean_sales`: verbatim quote, real
  source, broker figures dropped, amount parsed in Python), carried forward like revenue. The
  Revenue tile shows the first with an amount as "≈ amount · estimated from pre-orders, not
  revenue" only when no revenue figure is evidenced; the Revenue division never reads it.
- **Labelling a grounded customer "big name" is identifying, not evaluative** — the same kind of
  fact as a programme's prestige tier (`_grade_programs`). Whether a company is a customer at all
  stays with `_ground_customers`; the model may only label names already in that list, never add
  one, and `config.NOTABLE_COMPANIES` is the offline baseline it can upgrade but not overrule.
  This is not a third model-memory exception, and must not be widened into one.

- **The division panels look up more on request, and none of it scores.** `core/traction_lookup.py`
  (`POST /api/runs/{id}/lookup/funding|headcount`) fetches funding rounds with investor profiles, and
  sourced headcounts — the reviewer's Tracxn first, the model's own web search second, never its
  memory. The model only transcribes the gathered prose; a value is kept only if that prose states
  it, and a web row only if it cites a source the search used. The result is stored and served to
  the next reader (see "What a run produces is stored" below); it is never written into the run's
  `result_json`, so it cannot move a score.

- **The Team agent sizes investors from rounds, not from a model's totals.** Asked for each
  investor's total in a sector, the model repeated whatever one report it found, and two runs of the
  same question returned two unrelated top tens. So `INVESTOR_INDUSTRY` asks for the sector's largest
  rounds (company, date, amount, investors, each cited), adds the company's own rounds from its
  funding lookup, and `_aggregate` sums each investor's rounds in EUR (`config.FX_TO_EUR`;
  `text.parse_money` now reads "yuan"/"renminbi" as CNY, which it had taken for dollars). Placeholder
  names ("and others") are dropped. It runs on `AGENT_MODEL` when that is set, else `LLM_MODEL`.
  gpt-6.1-sol was measured slower (145s, over the 90s search limit) and no more accurate than
  gpt-6-luna. The search gets 180s (`search_timeout`), since a dozen rounds with their investors is a
  long answer.
  A second pass (`INVESTOR_ROUNDS`, one search) asks for the survey's top `DEEPEN_MAX` (6) investors'
  own rounds in the survey's sector, by name: the dozen-round sample alone credits an investor with
  only the rounds that made the cut. `_merge_rounds` keeps a round both passes found once (same
  company and month, or the next month with an amount within 15%: Agility's $400M came back dated
  March and April), joining the investors each report names; the company is never its own sector's
  investor. Measured on Humanoid: NVIDIA's three humanoid rounds held (Figure ×2, NEURA), Brookfield,
  Microsoft and OpenAI were added to Figure's rounds. gpt-6.1-sol on the second pass timed out at
  180s (Dec 2026), a second measurement of the same result. The detail says the figure is the full
  size of each round joined, since an investor's own share is rarely published.

- **The ecosystem agent** (`RELATIONS`, lookup `relations`) researches the programmes and partners
  the profile lists: what each is and what it does with the company, cited per row, names never added.

