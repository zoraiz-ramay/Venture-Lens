# Partner API and API keys: what it is, how it works, what was done

Written in plain words. The technical details are at the bottom.

---

## 1. What this is, in one paragraph

Other platforms can use Venture Lens without opening it. We give a platform an **API key**, which
is a long secret password for computers. When one of their users searches for a research topic
(for example *"AI for predictive maintenance in factories"*), their server sends that topic and
the key to Venture Lens. Venture Lens searches the web through the **Siemens search API**, uses
the AI model to find the startups working on it, and sends back **up to 10 startups**. Each comes
with its basic profile: the same facts as the **Overview** section of a startup's profile in our
app. More fields can be added later.

## 2. What happens on one call, step by step

1. The partner's server sends `POST /api/partner/v1/startups/search` with the topic and the key.
2. Venture Lens checks the key. Wrong, missing or revoked keys are refused.
3. If someone asked **the same topic in the last 24 hours**, the saved answer is sent back right away. This is **free**: it does not count towards the day's 100 calls.
4. Otherwise it is a **new research call**, and it counts as 1 of the key's 100 calls for the day:
   - The AI turns the topic into a few search phrases.
   - The Siemens search API looks them up on the web.
   - The AI picks out the startup names in the results. A startup is kept **only if a search result actually names it**.
   - The AI ranks them as `strong` (does exactly this), `good` (close, would need adapting) or `possible` (same field, fit not confirmed). Best first, 10 at most.
   - For each of the 10, a second small search finds its **Overview facts**: headquarters, founded year, employees, funding, website, LinkedIn and Crunchbase.
5. The answer is saved for 24 hours and sent back. The tokens the AI used are added to that key's usage.

## 3. API keys

### Making a key (admin)
1. Open **Admin** in the app. Only administrators can see it.
2. Go to the **Partner API keys** section.
3. Type who the key is for (for example *Acme Research*) and press **Generate key**.
4. The key appears **once**. Press **Copy key** and send it to the partner over a safe channel, such as an encrypted message rather than a public chat.
5. Press **Done**. The key is never shown again, not even to admins.

### Why can't we see the key again?
We only store a scrambled fingerprint of it (a SHA-256 hash). If someone ever copied our database,
they still could not use the keys. If a partner loses their key, **revoke it and make a new one**.

### Stopping a key
Press **Revoke** next to it. From that moment every call with that key is refused. You cannot undo
this; make a new key if needed.

### What the admin table shows for each key
| Column | Meaning |
|---|---|
| For | Who the key was made for (and "revoked" if stopped) |
| Key starts | The first characters of the key, to recognise it (e.g. `vlp_AbC123x…`) |
| Calls today | New research calls today out of the daily limit, e.g. `12 / 100` |
| Cached today | Calls answered from the saved answers today (free) |
| Tokens today | AI tokens used today by this key's new research calls |
| Tokens all time | AI tokens used by this key since it was made |
| Created | The date it was made |

### Rules for the partner
- The key goes on their **server only**, never in a website or mobile app that users download. Browsers are blocked from calling the API directly on purpose.
- They send it as a header: `Authorization: Bearer <key>`.
- A partner key works **only** on the partner API. It cannot open anything else in Venture Lens.

## 4. Limits and cost

| Limit | Value | Notes |
|---|---|---|
| New research calls per key per day | **100** | Resets at midnight UTC |
| Repeated topic within 24 h | **Free** | Served from saved answers, not counted |
| Calls per minute per key | 10 | Protects us from bursts |
| Startups per call | up to **10** | The partner can ask for fewer with `limit` |

**Why tokens matter:** a new research call costs real AI usage. Roughly, one call does about 13
AI calls and about 55 web searches through the Siemens search API, because each of the 10
startups gets its own Overview search. The exact number of tokens for every key is in the admin
table, so the cost per partner is visible.

## 5. What the partner sends and gets back

**Request**
```http
POST /api/partner/v1/startups/search
Authorization: Bearer vlp_...
Content-Type: application/json

{"query": "AI for predictive maintenance in factories", "limit": 10}
```

**Answer (shortened to one startup)**
```json
{
  "query": "AI for predictive maintenance in factories",
  "count": 10,
  "cached": false,
  "generated_at": "2026-11-25T14:50:00+00:00",
  "usage": {"used_today": 1, "daily_limit": 100},
  "notes": "description and evidence_quote are copied from the listed sources; ...",
  "results": [
    {
      "name": "Acme Sensors",
      "website": "https://acmesensors.io",
      "description": "Acme Sensors detects bearing failures from vibration data in factories.",
      "match": "strong",
      "why_relevant": "It detects machine failures before they happen.",
      "evidence_quote": "detects bearing failures from vibration data",
      "sources": ["https://acmesensors.io/product", "https://news.example/top"],
      "overview": {
        "headquarters": {"value": "Munich, Germany", "source": "https://acmesensors.io/about"},
        "founded_year": {"value": "2021", "source": "https://acmesensors.io/about"},
        "employees":    {"value": "11-50", "source": "https://www.linkedin.com/company/acme-sensors/"},
        "funding":      null,
        "linkedin_url": "https://www.linkedin.com/company/acme-sensors/",
        "crunchbase_url": null
      }
    }
  ]
}
```

`null` means *"we could not find a source for this"*, not *"zero"*.

## 6. Where the information comes from, and the honesty rules

The app's main rule also applies here: **every fact we show must come from a source, or we leave it empty.**

- **Search engine:** the Siemens search API (the gateway's web search). It is used automatically when the Siemens gateway key (`OPENAI_API_KEY`) is configured. On a laptop without it, the app falls back to DuckDuckGo.
- **What is never used for partners:** Siemens' startup applications, a reviewer's Tracxn licence, our saved evaluations and GlassDollar. Those belong to Siemens, not to partners. Partner topics are also not added to our internal "challenges" list.
- **A startup** is listed only if a search result names it.
- **`description`** is copied word for word from a search result, not written by the AI.
- **`evidence_quote`** must be an exact piece of that description, or it is left out.
- **`why_relevant`** is the AI's own short explanation. The `notes` field says so.
- **`website`** is given only if a search result links to that exact site. An address the AI only suggested is dropped.
- **Overview facts** (headquarters, founded year, employees, funding) each carry the page they were read from. If the AI names a page that our search did not actually return, or names none, the fact is dropped.
- **LinkedIn and Crunchbase** links are taken only from search results, and only when the link's name matches the company.

## 7. Errors a partner can get

| Code | Meaning |
|---|---|
| 401 | The key is missing, wrong or revoked |
| 422 | The topic is under 3 or over 500 characters, or `limit` is not 1–10 |
| 429 | Too fast (over 10 per minute), or the 100 new research calls for today are used up. Already-asked topics still work. |
| 503 | The AI or search service is down, or its key is rejected. The call is not counted. |

A new research call can take a while, because it searches for 10 startups and their facts. Its
speed has not been measured yet, so partners should use a generous client timeout (about 120 seconds).

## 8. Settings (server environment variables)

| Name | Default | What it changes |
|---|---|---|
| `PARTNER_DAILY_LIMIT` | 100 | Daily new-research calls for a new key |
| `RATE_LIMIT_PARTNER` | 10 | Calls per minute per key |
| `PARTNER_CACHE_TTL_DAYS` | 1 | How long a topic's answer is reused for free |
| `SEARCH_BACKEND` | auto | `auto` uses the Siemens search API when the gateway is configured |
| `SCOUTING_LLM_MODEL` | provider default | The AI model used |

For local testing without the admin page: `scripts/partner_keys.py create "Name"`, then `list` or
`revoke <id>`. It only touches the local database and never uploads to S3.

---

## 9. Change log

### 2026-11-25 — First version
- Built the partner endpoint, API-key login, the per-key daily quota and per-minute limit, and a 1-day answer cache.
- Results were up to 3 startups, from web search, with sources.
- Admins could manage keys through the API; there was also a local script.

### 2026-11-25 — Second round (this request)
- **10 startups per call** instead of 3. `possible` matches now fill the list after `strong` and `good`, and are labelled.
- **Overview facts per startup**: headquarters, founded year, employees and funding, each with a source, plus website, LinkedIn and Crunchbase.
- **Siemens search API**: the research goes through the engine's search, which uses the Siemens gateway search when configured. The search now covers more phrases and results, so that 10 startups can be found.
- **Admin menu key generator**: the new *Partner API keys* section on the Admin page can generate (shown once, with a copy button), list and revoke keys.
- **Token tracking per key**: for each key, per day and in total, we record researched calls, cached calls, AI calls, and input, output and total tokens.
- **Cached answers are free**: they no longer count towards the 100 per day, and they are still served after the limit is reached.
- **Daily quota** stays at 100 new research calls per key.
- A small fix in the main app: the employee count found by the evaluation's extra search now keeps its source link, like founded year, funding and headquarters already did.

### 2026-11-26 — Live test
A real server was started on this laptop, using a throwaway database with S3 sync off, so no real data was touched.

**What worked (live):**
- An admin can generate a key, and the list never shows the key itself.
- Calls are refused with no key, a wrong key, a revoked key, or only a signed-in session. A partner key does not open other parts of the app.
- `limit` above 10 is refused.
- Revoking a key stops it immediately.

**What could not be tested:** the actual research. Both AI keys on this laptop are rejected:
- `OPENAI_API_KEY` — the Siemens gateway answers **"Key Expired"** (`consumer_key_expired`).
- `GEMINI_API_KEY` — Google answers **"API key not valid"**.

Without a working AI key, nothing can be searched or ranked. So the 10 startups, the Overview facts, the cache, the token counts and the speed still need a live run.

**Bug found and fixed:** during that outage, the API answered "0 startups" and still counted the call against the day's 100. Now, when every AI call fails, the partner gets **503** and the call is **not counted**. A test checks this.

## 10. Files

| File | What it does |
|---|---|
| `api/partner.py` | The partner endpoint and the admin key endpoints |
| `api/security.py` | Checks the API key on `/api/partner/*` and applies the per-minute limit |
| `api/store.py` | Stores keys (hash only) and daily usage, including tokens |
| `core/solve.py` | `research_topic`: finds and ranks up to 10 startups from the search results |
| `core/profile.py` | `overview`: finds one startup's Overview facts with their sources |
| `ui/src/components/PartnerKeys.jsx` | The admin page section: generate, copy, list and revoke |
| `ui/src/api.js`, `ui/src/pages/Admin.jsx` | Wire that section into the Admin page |
| `scripts/partner_keys.py` | Local key tool |
| `tests/test_partner_api.py`, `ui/src/components/PartnerKeys.test.jsx` | Tests |

## 11. Testing done
- **Backend partner tests: 13 passing.** They cover: key shown once and hashed; only admins manage keys; no access without a key; a key opens nothing else; revoked keys refused; 10 results by default; `limit` caps them; cached answers free; tokens recorded per key; quota refuses new research but still serves cached answers; no charge when the AI is down or its key is rejected; only sourced startups; Overview facts kept only with a searched source.
- **Full backend suite: 1555 passing, 8 failing.** I ran it after this round. The 8 failures are the known Windows-only S3 tests, which have nothing to do with this work.
- **New admin section UI tests and Admin page tests: 19 passing.** The iX design lint is clean, and the UI inventory was regenerated.
- **Full UI suite:** 3 tests fail in files this work does not touch (Explore saved views, the Profile rail and ProgrammeCriteria). They also fail when run alone and look pre-existing.
- **Live test (2026-11-26):** all security and key-management checks passed on a real server. The research itself could not run because both AI keys on this laptop are rejected (see the change log).

## 12. Next steps
1. **Renew the Siemens gateway key** (`OPENAI_API_KEY`, currently "Key Expired"), or fix `GEMINI_API_KEY`. Then rerun the live test: generate a key on the Admin page, call the endpoint with a real topic, and check the 10 startups, their facts, the time taken, and the tokens shown in the admin table.
2. Measure how long a new call takes, and tell partners what timeout to use.
3. Later: add more profile fields beyond Overview, and write partner terms of use.
