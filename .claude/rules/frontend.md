---
paths:
  - "ui/**"
---

## Frontend map

Routes (`ui/src/App.jsx`): `/` Home, a bare search landing that evaluates whatever you type ·
`/explore` the companies grid, labelled **Databases** (route deliberately
unchanged so saved-view links keep resolving); `?db=applications|tools|xcelerator|needs` opens one of
the reference catalogs instead (`pages/DatabaseCatalog.jsx`, served by `api/databases.py`, word search,
no model call), and the tab strip above both names every database the app reads · `/startup/:id` Profile · `/saved` · `/alerts` ·
`/settings` · `/admin` (rail entry hidden unless `/api/auth/me` reports `is_admin`; the
page itself explains a 403 rather than 404ing, so a shared link is diagnosable). API client:
`ui/src/api.js`. Shared state: `ui/src/state.jsx`.

The Profile is **one scrolling page with a section rail**, not a tab set: Profile → Scoring & Fit →
Market & Risk → Evidence, each anchored and scroll-spied (`SECTIONS` / `useScrollSpy` in
`Profile.jsx`). A rail entry is rendered only when its anchor exists (`present`), so no destination
scrolls nowhere.

Icons are Siemens iX, via `ui/src/components/Icon.jsx`. It inlines the SVG and repaints it in
`currentColor` because the shipped glyphs carry `fill='none'` and expect the host to paint them —
an `<img>` or a CSS mask renders them blank. Do not reintroduce Unicode or emoji glyphs in chrome.

The six weight sliders (`ui/src/components/WeightSliders.jsx`) and the single
`se.whatIfWeights.v1` behind them are shared by the profile what-if and Explore's portfolio
re-weighting on purpose: "my weighting" is something a reviewer has, not a per-screen setting.

`ui/src/tokens.css` is the **single source of truth for design tokens** — chrome (product shell),
canvas (data surface), text, semantic, pillar ramp, type scale. Components reference tokens, never
raw colours. `docs/ui-inventory.json` is generated from source by `scripts/ui_inventory.py`; read
it instead of recalling the component list from memory.

## Design contract: Siemens iX owns styling and information architecture

Siemens iX (`@siemens/ix`) is now authoritative for both styling **and** information architecture.
The Tracxn-modelled shell — icon rail, top command bar, collapsible secondary side-nav, dense data
canvas — is being retired in favour of iX's own shell and layout primitives. Where an old Tracxn
rule had a purpose, here is what replaces it, not just what's deleted:

- **App shell.** The fixed icon rail + top bar + conditional side-nav stack (`App.jsx`) is replaced
  by iX's own shell composition (`IxApplication` as the single root, holding the application header,
  application menu and content components as children rather than hand-rolled fixed-position
  siblings — see `docs/ix/guidance.md`). The exact shell composition is a Phase 3 decision; this
  entry records the authority, not the final component list.
- **Command bar.** The Ctrl/Cmd-K global search-and-slash-command palette has no iX equivalent and
  needs a fresh IA decision in Phase 3 rather than a re-skin.
- **Dense data tables.** iX ships no `IxTable`/`IxBasicTable` (verify any component name against
  `docs/ix/components.md` before it enters a design) — Explore's sticky-column, customisable,
  URL-state-persisted grid needs an explicit Phase 3 decision on what iX primitive(s) it's rebuilt
  from.
- **Pillar colour ramp.** The hand-derived four-way Connect/Collaborate/Empower/Pass ramp has no
  anchor in iX's palette; Phase 3 decides whether it stays a hand-derived app-level overlay or is
  redrawn onto an iX-supported scale.
- **Dark chrome over a light canvas.** iX has no "dark chrome, light workspace" construct. This
  seam either gets an iX-sanctioned equivalent or an explicit, documented exception in Phase 3 —
  it does not survive by default just because it existed before.

Rules that are mechanically enforced by `scripts/ix_lint.mjs`, not left to judgement: no raw
hex/rgb outside `tokens.css`; interactive elements need accessible names; every data view needs
visible loading, empty and error states.

## Frontend source-file rules

- Target <= 300 lines per hand-written source file; 400 is the hard ceiling.
- Split by coherent responsibility, never by line count. Do not manufacture wrapper components to
  get under the limit — a 40-line component that only forwards props is worse than a long file.
- `styles.css` and `tokens.css` are exempt: they are the app's single stylesheet and its token
  source, and slicing them per-component would invent an architecture nothing else follows.
- Prefer existing components, utilities and tokens. Do not add a dependency for something a
  browser API does cleanly (the Overview's scroll-spy is ~140 lines of IntersectionObserver).
- Keep configuration in one place. `ui/src/pages/profile/sections.js` is the only list of the
  Overview's sections; the rail, the scroll-spy and the tests all read it.
- Clean up observers, subscriptions and listeners. Every one of them has a disconnect test.
- Run `bash scripts/gates.sh` before finishing. Do not reformat unrelated code.

## The profile reads top to bottom, and that is load-bearing

Every view under `ui/src/pages/profile/` is a single column of `<section>`s, with the rail beside
it (`ProfileSectionNav` + `useScrollSpy` + `ProfileLayout`), modelled on Tracxn's profile
navigation.

They used to be two-column `grid2`s. **Do not put them back.** A table of contents needs a reading
order, and in two columns "Team & ecosystem" sits beside "Executive summary" at the same scroll
position — there is no single current section to mark and the indicator flickers between the pair.

**One deliberate exception: Scoring & Fit's score blocks** (`scoring/ScoreGrid.jsx`). The product
owner asked for Siemens Fit · Traction, Team & Ecosystem · Market and SFS as equal-height boxes two
to a row; the whole box is the control, and it opens the full panel it replaces in an iX modal
(`IxModal`, rendered inline so the panels keep the router), one at a time, so the grid never moves.
The panel renders bare in the popup (`Section bare`) and the box keeps the id, rail entry and
landmark; a rail click or a shared `#anchor` opens the box's popup. The cost above is accepted
knowingly: the two boxes of a row share a top, so the rail marks the later one of the pair. Do not
spread the pattern to other views. SFS has no popup — its verdict is a finding nobody should have
to open — and the old "Total score" panel is gone: it repeated the summary's total and component
tiles (its formula is in the summary's detailed view; `#scoring-total` still lands there).
iX moves an `aria-label` off the `<ix-modal>` host, so tests find a popup by its header text.

**Second exception: the Profile view's opening pair.** The product owner asked for the score to
leave the Profile view and for the figures and the business to open it side by side: the fact sheet
(`profile-key-metrics`, `FactSheet` in `OverviewTab.jsx` — Employees, Founded, Funding, Revenue,
Location as an icon-led `<dl>`, each with its provenance chip) beside "How this startup works"
drawn as a hub (`BusinessFlow.jsx` — the company in the centre, the five steps clockwise from the
top as CSS grid areas, numbered; the `<ol>` stays in reading order for screen readers). The pair is
a flex "sidebar" row (`.profile-glance`) that wraps to full width when the hub's 560px no longer
fits beside the sheet, and the hub itself falls back to a numbered column below 620px of its own
width (a container query). Same cost as ScoreGrid: the two share a top, so the rail marks How this
startup works while the pair is in view. Everything below them stays one column.
Siemens Fit opens the row, left of the sheet (`ProfileFit.jsx`): Scoring & Fit's FitCard (the best
route's 0–100 ring over a bar per route) stacked for the narrow box; it opens FitComparison. A donut
of percentage shares was tried and dropped as confusing: the routes are alternatives, each 0–100.

**Scoring & Fit is a rail view, between Profile and Market & Risk (`SCORING_IN_RAIL`).** The Profile
view itself shows no scores (`SCORING_ON_PROFILE` stays false: no route pills, SFS badge,
department line or "assessing…" in the header, no "x of 5 in the Market score" bands) — with one
exception: Siemens Fit (`ProfileFit.jsx`, `#profile-siemens-fit`), Scoring & Fit's own FitCard opening
FitComparison in a popup, because a basic search's run holds it too. A run without an assessment
and with none to wait for says "Not assessed on this run" rather than drawing empty routes.

**Basic and advanced search.** Every home search is basic (no choice on the home page): the profile,
then its Siemens Fit; `research.start({depth})` → `/api/jobs` → `pipeline.evaluate(depth)`. The job
ends when the profile is researched. Siemens Fit is assessed after it, into the same run
(`api.runSiemensFit` → `POST /api/runs/{id}/siemens-fit`), and until it lands the Siemens Fit box is
`FitProgress.jsx`: a ring that fills as steps finish and, under it, each finished step ticked in the
order it finished and each one under way with a spinner (the three routes are matched at once, so
several run together). Its first two steps are read off the run on the page, the rest are what the
server reports on each poll; nothing is estimated from the clock. The card replaces the ring in
place (`onRun` hands the assessed run back to the page), so the address, the scroll position and
the lookups already running are kept. A basic
profile carries "Run advanced search" under its rail (`AdvancedRun.jsx`, `railFooter` of
`ProfileLayout`, in a sticky `.profile-rail-col`), and Scoring & Fit / Market & Risk show the same
control in `AdvancedSearch.jsx`. The advanced run is a job whose id rides in `?adv=`; the basic profile
stays on screen with a progress bar and the agents' steps, read from the job's `partial` (a step is
done when its part has landed — never from the clock), and the page opens the advanced run when it
finishes. Refresh data keeps the run's own depth, **and keeps the page**: the address carries the
run being refreshed (`?from=`), the profile on screen stays (button "Refreshing…") until the
refreshed run has a profile of its own to show, and what the reviewer owns on the company — Zorro's
canvas, their figures and team edits — is read through that run until the new one has an id
(`ownRunId`). It used to drop to a loading skeleton for as long as the company took to find again
(40s measured), and the canvas came up empty for the whole refresh, so charts Zorro had drawn looked
lost and were asked for again. Sections therefore outlive the run they were drawn for: one that
keeps per-run state must reset it when its run id changes or goes away (`BusinessFlow`,
`useSiemensFit`). The control is one square tile in the accent colour,
the whole of it the button (`.adv-tile`, `aspect-ratio: 1`); clicked, the same square holds the run: the
percentage, the bar, "Step n of 9", and a log written one line at a time, each step added as it
finishes, in the order it finished (`useLog`; the branches are concurrent, so a fixed order put ticks
under a step still running), with the step under way last. Steps not yet started are not listed. The
running square grows with its log and never clips (`overflow: visible`: clipped, it squeezed the bar
to nothing).

**Header.** Name, stage, age and the whole summary (no More/Less: everything in the head is shown),
then the old Key facts (`HeaderLinks.jsx`): the business model as its label only ("B2B" —
`modelLabel`; the sentence after it repeated the summary), group, website, LinkedIn, Crunchbase. A recalled link keeps its "unverified" chip (`WebSourced.jsx`).
No Key facts section, no Siemens-relationship line. The actions are one quiet group, Refresh data |
Watch (a toggle with a filled star), plus a Companies back link.

**Zorro canvas** (`ZorroCanvas.jsx`, `profile-zorro-canvas`, after Company signals). This holds the
tables and charts a reviewer asked Zorro for, theirs alone (`store.my_canvas`), newest first. Each is a
spec validated by `core.chat.zorro_canvas` and kept only with the sources its reply cited. Bar and line
charts are drawn here in iX's categorical order (`--canvas-s1..6`, six series at most): one y-axis,
thin marks, recessive grid, a legend for two or more series, a tooltip per mark, and the numbers as
a hidden table. The way in is one large dashed tile, the whole of it a button with a plus, lit on hover: "Customize your search with Zorro" (`AddTile`). Empty, it fills the canvas; with charts drawn it is the grid's last card, in the next empty spot (cards ≥ 520px, charts 280 units tall). It opens Zorro on `canvasTopic`'s six questions. Zorro's own opening (`generalTopic`) also offers six: three for the web (summary, competitors, market) and three for the app's databases, each naming its database so `zorro_wants_database` routes it there.

**The Profile view says what the company is; the score is Scoring & Fit's alone.** No total, route
verdict, top risk or next step on Profile (the old `DecisionCard` is gone). Each fact appears once:
the one-line summary is the header's alone (no Executive summary section repeats it), location is
the fact sheet's (it carries the provenance chip), stage is the header's, and the Siemens
relationship is a Key facts row (always shown, "None found" included). Key facts and Headcount
trend open folded (`Section collapsible`; a link to a folded section opens it). Market-wide Recent
signals live under Market & Risk; Profile shows only the ≤2 that name the startup (`CompanySignals`,
same cached lookup; no link off to Market & Risk). Text helpers in
`profile/text.js` only remove or shorten — `dropFiller` strips "the provided information does not
specify…" sentences (mirrors `core/summarize.drop_filler`), `BusinessFlow.distinctSteps` drops a
clause an earlier step already said.

**Zorro, the profile's helper (`components/zorro/`).** A robot hovering at the middle of the right
edge. He can be dragged anywhere, or moved with the arrow keys (Shift for bigger steps), and
`useZorroPosition` remembers the spot in localStorage, a per-viewer convenience. His chat opens
below him; when there is no room he flies up to just under the sticky header (`--profile-sticky-h`)
with his boosters lit (`.moving`, also while dragged), then returns. While the chat is open,
clicking any text or figure on the profile hands it to him (`pointable`: a row or paragraph inside
`.profile-body-main`/`.profile-head`, never a control; `aria-hidden` icon text left out).
`data-zorro-field` on a key metric offers that metric's own questions and answers nothing until one
is picked; `data-zorro-investor` offers the investor's industry-wide investing. The wheel's "Ask
Zorro about this" is the only Zorro button on the page. He asks `/api/ask` with `persona: "zorro"`
(`core/chat.py` `_ZORRO_SYSTEM`): he always searches, keeps to three lines, cites only what he used,
and labels estimated figures (rendered as tags via `AnswerText`'s `{{Label}}` token).

**A reviewer's own figures.** Asked to set or label a key metric ("label revenue as 80 million"),
Zorro ends his reply with a `SET_FIELD` line. `core.chat.zorro_action` validates it: only the five
fact-sheet fields, a short value, a known label (else "Your figure") and a real URL. The API saves it
for that reviewer alone (`store.my_fields`). On the fact sheet it shows as just the value and its
yellow label tag; the basis is the tooltip. The figure is a button, and clicking it reveals an undo
icon for that box only; the chat confirms the save but carries no undo. It is never written into a
run, never shown to anyone else, never read by scoring.

**A click hands a box to Zorro; it never searches by itself.** Clicking boxes without asking replaces
the last heading in the chat rather than stacking one per click.

The chat names no provider, except "Not checked against a source" for an answer from model memory,
and shows only the links a reply cites (`citedSources`, max 3). An answer from the app's databases
links each cited row to its page in the app and adds a folded "How Zorro searched the databases"
(`DatabaseQuery` in `ZorroChat.jsx`: the SQL and any search by meaning). The tether is re-read on every
scroll frame. His face (`ZorroBot.jsx`) is an SVG placeholder with four moods and pointer-following
eyes; the Rive file will replace it on the same moods. Desktop only.

**Team & ecosystem: team | the sector's investor map.** On the left are the people
(`TeamPeople.jsx`: a strip of name tabs that scrolls sideways however many there are, and one card at
reading size; no avatar) and four columns of names: Investors, Programmes and awards, Partners,
Customers — each a card that flips (`Column` in `TeamSection.jsx`): the front is the column's full
name in its own `--card-*` hue with its icon as a faint watermark, lifting slightly on hover
(no shine or glow: kept professional), the back its names; two by two beside the map. No counts, no
"New" on a programme, no links. **A name is text: nothing opens from it.** Under the pointer a name's row lights up
exactly like a Key metrics row (accent glow fading across, accent bar on the left), with the default cursor. Every name used to open a
detail fed by its own agent — the ecosystem agent (lookup `relations`, re-asked as the team search
added names) for programmes and partners, the customer agent (lookup `customers`) for customers, the
funding lookup's investor profile for investors — and those agents ran on every profile for names a
reviewer mostly never opened. The product owner dropped the details to save those model calls; do not
bring a per-name detail or agent back. The API still serves `relations` and `customers` if asked; the
UI never asks. Zorro can change the names for the reviewer alone (`TeamEdits.jsx`, `store.my_team`): an
addition or note carries a yellow tag, a removal stays struck through, the note is the name's tooltip,
and an undo button sits beside the name. Each column scrolls on its own. A column with no names is
not drawn, so the section says in a line under the columns when that is not a finding: while the
team search is running, and afterwards which lists its search did not answer for (the lookup's
`searched`). **A lookup is polled once per page, not once per section** (`api.pollLookup`): the
session's request budget is 120 a minute (`api/security.py`), several sections read the same
lookup, and the investor map's survey runs for minutes. Each section polling for itself every 2s
went over it, and the map showed "Rate limit exceeded" for a lookup that finished unread. The
wait grows from 2s to 5s and a 429 is waited out. Do not poll a lookup outside `pollLookup`.
Reference customers are the
Customers column (`ecosystem.namedCustomers`). On the right is the Team agent's treemap
(`InvestorMap.jsx`, lookup `investor_industry`, `aspect-ratio` 100/64, filling its column's width); no
tile opens anything, and each tile's amount is in its tooltip. The agent names the broader sector,
finds its largest rounds, and adds the company's own from the stored funding lookup, which is why the
section still asks for `funding` though it shows none of it. `core/traction_lookup._aggregate` sums
each investor's rounds, displayed in their own currency when they share one ($152M beside a "$152
million" round, never €131M) and "≈$" when they do not. The company's backers are always kept, in the
`--flow-how` hue. The map carries no agent line or Refresh; its legend is "Backs <company> · Others",
and its tooltip says tiles are sized by the rounds backed.

**Profile header and signals.** The head carries no "Web-sourced" or "Works with Siemens" badge; the
relationship is a Key facts row. Company signals match the company's name case-sensitively
(`namesCompany(…, {caseSensitive: true})`), because "Humanoid" is also an ordinary word and every
market signal about "humanoid robots" had passed as its news. The headcount trend is off the
profile.

**Zorro's scope.** He helps only with the startup, its industry and the companies around it. A request
for code is refused before any model call (`core.chat.zorro_out_of_scope`); anything else off-topic
comes back as `OFF_TOPIC`, which the API turns into `ZORRO_REFUSAL`. Solve a Problem and the Ask AI
dock were removed: Zorro is the only assistant.

**The rail is the page's only navigation.** A pipeline ribbon (`Input › Enrich › … › Route`) and a
tab bar used to stack above it. The ribbon rendered all seven steps as done on every finished run,
so it reported nothing a reader could act on while costing ~70px of sticky chrome; two navigation
systems for one page was the other half of the problem. The Ask tab went with them — the ✦
Assistant button opens the same conversation in the dock, from any view.

Consequences worth knowing before changing any of it:

- `ui/src/pages/profile/sections.js` is the **only** list of views and sections. A view's `id` is
  also its `?tab=` value, deliberately unchanged from the old tab labels so permalinks a reviewer
  already shared still resolve.
- Exactly one rail group is open, and the open group **is** the rendered view. Rail state and
  `?tab=` are the same fact; do not add a second source of truth.
- A group header is a disclosure (`aria-expanded` + `aria-controls`), not a tab — a tablist's
  children must be tabs, and these own a list. Sections are real anchors.
- The rail must never be `display: none`. It was hidden below 1000px back when the tab bar carried
  navigation there; now that would leave a phone with no way to reach Scoring & Fit at all. Below
  1000px it becomes a full-width block above the content — same markup, same state.
- `Section` takes its accessible name from the registry. Six unnamed `<section>`s in a row are read
  out as "region, region, region".

Three numbers have to stay in step, and there is one source for each:

- `--profile-sticky-h` is *measured at runtime* by `useStickyOffset`, because `.profile-head` is
  itself sticky and its height depends on how long the company's summary is. On a real profile it
  is ~408px, which is why the scroll-spy's activation band is a fraction of the space *below* the
  chrome and not of the viewport: a percentage of the viewport produced a negative root rect and
  the observer silently stopped firing.
- `.profile-section { scroll-margin-top }` puts a clicked section a few pixels below that line;
  `CROSS_TOLERANCE_PX` in `useScrollSpy.js` must cover that gap, or a section scrolled to by a
  click counts as not yet reached and the marker snaps back to its neighbour.
- The active rule is "the last section whose top has crossed the line" — the same in both scroll
  directions. Not "first intersecting entry" (IntersectionObserver's entry order is unspecified)
  and not "most visible" (that tracks panel height, so a two-chip panel can never win).
