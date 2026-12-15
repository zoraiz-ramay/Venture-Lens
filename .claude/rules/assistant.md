---
paths:
  - "core/chat.py"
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
sources and writes no reference list. He may give a figure that is only estimated (preorders, a
press estimate) because he works for the one reviewer asking, but the line must carry a
`ZORRO_LABELS` word and say what it rests on, and a figure no source states is still forbidden.
His turns are not written to the reviewer's assistant thread.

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

