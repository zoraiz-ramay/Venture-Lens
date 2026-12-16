---
paths:
  - "core/chat.py"
  - "core/db_search.py"
  - "tests/test_db_search.py"
  - "core/llm.py"
  - "core/tracxn.py"
  - "api/tracxn.py"
  - "ui/src/components/AssistantDock.jsx"
  - "ui/src/components/AnswerText.jsx"
  - "ui/src/components/TracxnConnection.jsx"
  - "tests/test_assistant.py"
---

## The assistant: the evaluation first, Tracxn second, the model's own web search third

`POST /api/ask` → `core/chat.py::chat_assistant`. With a run in focus, `run_brief` turns what the
evaluation already researched into ≤ ~700 tokens of numbered facts (`R1…`), each with its source —
profile, scores, pillars, market, competitors, claim checks, then founders/investors/programmes —
and one **non-thinking** call answers from them, citing `[R#]` (renumbered to `[1]…`, the same
scheme as a web answer, so the dock links both alike). Measured on Radical Dot's four suggestion
chips, two were answered there with no search at all. Python, not the prompt, decides what falls
through: an answer citing no fact, or one that says `Not covered:`, goes to search, and a
`SEARCH: <query>` reply hands the search a sharper query (always naming the company — without
it "top risks" came back as generic industry risks). The search then gets only the headline
facts, not the whole brief, and a capped thinking budget (`CHAT_SEARCH_THINKING`, 512): a
grounded Gemini answer spent up to ~3,900 thinking tokens otherwise. History is the last four
turns, assistant turns cut to 400 chars. Answers follow one shape (`_CHAT_STYLES`): a sentence
that answers, cited bullets, a table only for comparisons, a `Not covered:` line — rendered by
`ui/src/components/AnswerText.jsx`, never as HTML. A grounded answer the model writes twice is
cut to its first copy (`llm._drop_repeat`).

With the reviewer's Tracxn account connected,
`TracxnClient.research` plans up to three calls over the MCP server's **read-only** tools (schemas
discovered, arguments validated against them, anything named for a write refused) and the answer
is written from that data only. Without a connection — or when Tracxn fails or has nothing — the
model searches the web itself (`LLMClient.web_answer`: Google Search grounding on Gemini, the
Responses API `web_search` tool on the gateway) and cites what it used. **No DuckDuckGo here**:
`tests/test_assistant.py` fails if the path touches it. A provider that cannot search answers from
memory labelled *unverified* — never under a web label. The gateway's `web_search` support cannot
be checked from outside the Siemens network; if it is missing, answers degrade to that label.

**Zorro (`persona: "zorro"`).** The profile's helper asks through the same endpoint with his own
system prompt (`_ZORRO_SYSTEM`). He skips the run-facts step and always goes to Tracxn or the web,
with the run's headline facts as context. Asked "how does this work in practice?", the run-facts
step answered by quoting the sentence's own source. He keeps to three lines, cites at most three
sources and writes no reference list. A set of items (startups, competitors, investors, tools…) is a bullet list, one item per line, which may run past three lines; a table only when asked for or when items are compared across two or more figures. He may give a figure that is only estimated (preorders, a
press estimate) because he works for the one reviewer asking, but the line must carry a
`ZORRO_LABELS` word and say what it rests on, and a figure no source states is still forbidden.
His turns are not written to the reviewer's assistant thread.

**Zorro answers from the app's own databases first, when asked about them** (`core/db_search.py`).
`zorro_wants_database` decides in Python, before any call, from the words a reviewer uses for what the
app holds (the Databases page's names, "applicants", "we evaluated"; the previous user turn counts, so
a follow-up stays on them); every other question goes to Tracxn/the web exactly as before, with no
extra call. A matching question gets one non-thinking **plan** call (JSON: optional `semantic` lookups +
one `sql`), the query runs, one **repair** call follows only on an error or an empty result, and one
**answer** call reads the rows (`D1…`, ≤ 40, cells cut to 300 chars) and cites them as `[D#]`, renumbered
to `[1]…`. Semantic lookups go through the catalogs' existing vector indexes (`tool_search`, fused with
words; words alone when no index/embedding, and the trace says so) and land in `semantic_hits(tbl, id,
rank)` for the SQL to join. They are ranked, not filtered, and the answer prompt makes the model judge
each row's fit; that is the semantic reasoning. The plan saying `{"web": true}`, an answer citing no
row, or a `SEARCH:` reply falls through to Tracxn/the web with a note. An empty result after the repair
is answered deterministically ("No entry in … matches that"), cited to the database tab, with the SQL
shown. The reply carries `database: {sql, semantic, tables, rows, truncated}`, which the chat shows
folded as "How Zorro searched the databases".

What SQL may read is **enforced by SQLite, not the prompt**: each query gets a private in-memory copy
of the four catalogs (`applications`, `tools`, `xcelerator_sellers`, `department_needs`, plus `tags`
for list columns), with `runs.db` attached `mode=ro` and exposed only through the temp views in
`RESEARCH_VIEWS` (companies, evaluations, investors, funding rounds, headcounts, people, programmes,
reference customers, market signals, tool matches, assessment criteria, evidence facts; no
`result_json`). The authorizer allows SELECT and reads of those alone: no writes, PRAGMA, ATTACH,
`sqlite_master`, and no reviewer's or auth table (`my_*`, `chat_threads`, `private_*`, `searches`,
`sessions`, `overrides`, `partner_*`, `admins`, `saved_views`, `web_cache`, `llm_calls`). Plus
`query_only`, a 2 s budget and a 40-row cap. **Add a research table only as a view, and never one that
records a reviewer.** Each row is cited where a reviewer can check it: a catalog id → its entry on
`/explore?db=…&q=…`, a research row → the `source_url`/`sources` stored with it, else `/startup/{run}`,
an aggregate → the database tab. `core.chat.citable` accepts these in-app links, so a chart drawn from
rows keeps its sources, and an email names them ("Venture Lens databases") rather than linking. Asked to
"write a SQL query for the applicants…", Zorro runs it rather than refusing it as code; a request that
names no database, or asks for any other language, is still refused.

**Zorro's scope and canvas.** He answers only about the startup, its industry, market, competitors,
investors, customers, partners and technology. `zorro_out_of_scope` refuses an obvious code request
before any model call. The prompt tells him to answer anything else off-topic with `OFF_TOPIC`, which
`api/main._zorro_reply` replaces with `ZORRO_REFUSAL`. Asked for a table or chart, he ends with a
`CANVAS {…}` line. `zorro_canvas` validates it (table: ≤8 columns × ≤30 rows; bar/line: ≤30 labels ×
≤6 series of finite numbers), and it is stored (`store.my_canvas`) only if the reply cited sources.

**Changing a chart.** How it is drawn is the reviewer's and costs no model call: the card's own controls
(Bar/Line/Table, Colour each bar, Sort) and a typed restyle Zorro recognises (`ui canvasEdits.restyleFromText`,
e.g. "different colour for each bar") both send `PATCH /api/runs/{id}/canvas/{item}`, validated by
`core.chat.canvas_restyle` into the item's `style`. A change to what it says ("add Agility") goes to Zorro
with `CURRENT CHART: {spec}` and `canvas_target`, and his CANVAS replaces that item. Asked to recolour
bars, he used to search again and draw a second chart, with one series per company to get the colours.

**Email drafts, opened in the reviewer's own Outlook.** Nothing is sent from the app, and it holds no
mailbox permission (sign-in asks for none; drafting into Outlook through Graph would need
Mail.ReadWrite and Siemens IT's consent). A canvas card's "Draft email" and "email this chart" in a
chart's chat build the email from the chart's own figures and sources, with no model call
(`ui zorro/emailDraft.chartEmail`). Asked for any other email, Zorro ends with an `EMAIL {subject, body}`
line; `core.chat.zorro_email` validates it and `email_with_sources` lists, under the body, the pages
its [n] marks point to. `EmailDraft.jsx` shows it editable (To, Subject, Message), then opens it in
the laptop's mail app — desktop Outlook — through a `mailto:` link, or copies it. There is no separate
Outlook-on-the-web button: the product owner wants the installed app. A link over `URL_MAX` (2,000 characters)
is cut by mail clients, so past that only Copy is offered.

**Zorro edits Team & ecosystem on request**, for that reviewer alone: a `TEAM {list, op, name, note,
source}` line (`core.chat.zorro_team`; lists investors/programmes/partners/customers, ops
add/remove/note) is saved to `store.my_team` and shown as the reviewer's own, never as research.

