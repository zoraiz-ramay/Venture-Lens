"""Zorro's database search: read-only SQL and semantic search over the app's own databases.

A reviewer asks Zorro things the web cannot answer and the app already knows: "which applicants
from Germany do predictive maintenance?", "how many Xcelerator sellers cover Food and beverages?",
"which startups we evaluated share an investor with this one?". The answer is a filter plus a
judgement of meaning, so it is two tools in one query:

- **SQL** over one SQLite connection holding the four reference catalogs (the same entries the
  Databases page shows and Siemens Fit matches against, ``core/catalogs.py``) and, attached
  read-only, views over the shared research tables in ``runs.db``;
- **semantic search** through the catalogs' existing vector indexes (``core/tool_search.py``): a
  plan names a table and what to look for, the ranked ids land in ``semantic_hits``, and the SQL
  joins them. The ranking is by similarity, not relevance, so the answer step reads the rows and
  judges which actually fit; that is the reasoning a WHERE clause cannot do.

What may be read is enforced by SQLite, not asked of the model. The connection is a private copy,
``query_only``, and an authorizer allows SELECT and reads of the allow-listed tables and views only.
Anything else is refused at prepare time: writes, PRAGMA, ATTACH, ``sqlite_master``, and every
``runs.db`` table that is not behind a view below. Those are a reviewer's own (``my_*``,
``chat_threads``, ``private_runs``), who did what (``searches``, ``sessions``, ``overrides``), or
credentials (``partner_keys``). A query also has a time budget and a row cap.

Every row the answer uses is cited, and every citation leads back to a page in the app: the catalog
entry on the Databases page, the evaluated company's profile, or the source URL the research stored
with that row. Nothing here reaches the web or a model's memory for a fact.

Engine only: ``core`` never imports ``api``, so the caller passes the research database's path.
"""
from __future__ import annotations

import logging
import pathlib
import re
import sqlite3
import threading
import time
from urllib.parse import quote

from . import catalogs, tool_search
from .config import DEFAULT_GLASSDOLLAR
from .llm import LLMClient

log = logging.getLogger(__name__)

MAX_ROWS = 40               # rows the answer step reads; more is a list nobody reads in a chat reply
SEMANTIC_HITS = 40          # how deep each semantic lookup goes into its ranking
QUERY_SECONDS = 2.0         # a query that runs longer is stopped, not waited for
_CELL_CHARS = 300           # a pitch runs to pages; the answer needs what the entry is
_ROW_CHARS = 900
_ROWS_CHARS = 14000

# Catalog tables: (Databases-page id, label, how a row is named). The id column's prefix tells
# which catalog a cited id came from, so a row is linked to its entry whatever the query selected.
CATALOG_TABLES = {
    "applications": ("applications", "Startup applications", "company"),
    "tools": ("tools", "Siemens tools", "name"),
    "xcelerator_sellers": ("xcelerator", "Xcelerator sellers", "name"),
    "department_needs": ("needs", "Department needs", "capability"),
}
_ID_PREFIX = {"app": "applications", "tool": "tools", "seller": "xcelerator_sellers", "need": "department_needs"}

# The research tables, exposed only as these views. A column not listed is not readable: `runs`
# keeps its result_json (the whole run, megabytes) and nothing here names a reviewer.
RESEARCH_VIEWS = {
    "companies": "SELECT id, name, website, domain, hq, founded_year, parent_group, employees, funding, stage, "
                 "latest_run_id, updated_at FROM research.companies",
    "evaluations": "SELECT id, company, company_id, pillar, secondary, final_score, sfs, department_id, created_at, "
                   "summary, CASE WHEN COALESCE(assessment_key, '') = '' THEN 'basic' ELSE 'advanced' END AS depth "
                   "FROM research.runs",
    "investors": "SELECT company_id, name, type, hq, focus, source_url, provider FROM research.investors",
    "funding_rounds": "SELECT company_id, date, stage, amount, lead_investors, investors, sources, provider "
                      "FROM research.funding_rounds",
    "headcounts": "SELECT company_id, count, as_of, sources, provider FROM research.headcounts",
    "people": "SELECT company_id, kind, name, role, background, affiliation, linkedin, source_url FROM research.people",
    "programmes": "SELECT company_id, name, type, source_url FROM research.programs",
    "reference_customers": "SELECT company_id, name, status FROM research.reference_customers",
    "market_signals": "SELECT company_id, market, category, date, who, what, figure, direction, relevance, sources "
                      "FROM research.market_signals",
    "tool_matches": "SELECT run_id, company_id, tool, division, relation, confidence, rationale FROM research.tool_matches",
    "assessment_criteria": "SELECT run_id, company_id, block, criterion, label, score, max, anchor, rationale "
                           "FROM research.assessment_criteria",
    "evidence_facts": "SELECT run_id, company_id, key, value, source_url, method, source_type, verified, retrieved_at "
                      "FROM research.evidence_facts",
}

_SCHEMA = """CATALOG TABLES (the reference databases, the same entries the Databases page shows)
applications(id 'app:<n>', company, website, short_description, pitch, differentiation, stage, business_model,
  reference_customers, siemens_functions, partnership, hq, founded INTEGER, employees INTEGER, funding TEXT as shown,
  funding_amount REAL parsed from it, customers)
  -- startups that applied to Siemens through GlassDollar. pitch/differentiation/stage/business_model/
  reference_customers/siemens_functions/partnership are the startup's own words; hq, founded, employees, funding,
  customers were filled from GlassDollar's profile. hq is free text ('Berlin, Germany', 'Tel-aviv, IL'), so match a
  country by name AND code. funding_amount: the source states no currency (the app shows €); NULL when unknown.
tools(id 'tool:<slug>', name, category, division, description, url) -- Siemens products and software (Empower).
xcelerator_sellers(id 'seller:<slug>', name, industries, topics, regions, motion, description, url)
  -- partners selling on the Siemens Xcelerator marketplace; list columns are '; '-separated (use tags to filter).
department_needs(id 'need:<slug>', department, category, capability, description, keywords)
  -- capabilities each Siemens department says it needs (Collaborate).
tags(id, kind, value) -- one row per value of a list column, joined on id:
  applications: kind stage | siemens_function | partnership; xcelerator_sellers: industry | topic | region | motion;
  department_needs: keyword.
semantic_hits(tbl, id, rank) -- filled from your "semantic" lookups: the ids of tbl ranked by similarity of meaning
  to your query, rank 1 closest. Ranked, NOT filtered: join it and ORDER BY rank to read the closest first.
"""

_RESEARCH_SCHEMA = """RESEARCH TABLES (startups this app has evaluated; every row came from that research)
companies(id, name, website, domain, hq, founded_year, parent_group, employees, funding, stage, latest_run_id, updated_at)
evaluations(id, company, company_id, pillar, secondary, final_score, sfs, department_id, created_at, summary, depth)
  -- one row per evaluation run; pillar Connect|Collaborate|Empower|Pass; depth basic|advanced.
investors(company_id, name, type, hq, focus, source_url, provider)
funding_rounds(company_id, date, stage, amount, lead_investors, investors, sources, provider)
headcounts(company_id, count, as_of, sources, provider)
people(company_id, kind founder|advisor|key_team, name, role, background, affiliation, linkedin, source_url)
programmes(company_id, name, type, source_url) -- incubators, accelerators, corporate programmes
reference_customers(company_id, name, status verified|partial|unverified|contradicted)
market_signals(company_id, market, category, date, who, what, figure, direction, relevance, sources)
tool_matches(run_id, company_id, tool, division, relation, confidence, rationale) -- Siemens tools matched to a startup
assessment_criteria(run_id, company_id, block, criterion, label, score, max, anchor, rationale)
evidence_facts(run_id, company_id, key, value, source_url, method, source_type, verified, retrieved_at)
"""

_DENIED_FUNCTIONS = {"load_extension", "fts3_tokenizer", "readfile", "writefile", "edit", "zipfile"}


# ------------------------------------------------------------------ the catalogs as tables

def _amount(shown: str):
    """The figure `format_funding` wrote, back as a number: '€2.8M' → 2800000. Rounded as shown."""
    m = re.fullmatch(r"€\s*([\d.]+)\s*([KMB]?)", str(shown or "").strip())
    if not m:
        return None
    return float(m.group(1)) * {"": 1, "K": 1e3, "M": 1e6, "B": 1e9}[m.group(2)]


def _int(value):
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return None


def _sources() -> dict:
    return {"applications": catalogs.applications_catalog(DEFAULT_GLASSDOLLAR), "tools": catalogs.tools_catalog(),
            "xcelerator_sellers": catalogs.xcelerator_catalog(), "department_needs": catalogs.needs_index_catalog()}


def _ro_uri(path: str) -> str:
    """A read-only SQLite URI for a path, Windows drive letters and spaces included."""
    return "file:" + quote(pathlib.Path(path).resolve().as_posix(), safe="/:") + "?mode=ro"


def _build(cats: dict) -> sqlite3.Connection:
    con = sqlite3.connect(":memory:", check_same_thread=False)
    con.executescript("""
        CREATE TABLE applications(id TEXT PRIMARY KEY, company, website, short_description, pitch, differentiation,
            stage, business_model, reference_customers, siemens_functions, partnership, hq, founded INTEGER,
            employees INTEGER, funding, funding_amount REAL, customers);
        CREATE TABLE tools(id TEXT PRIMARY KEY, name, category, division, description, url);
        CREATE TABLE xcelerator_sellers(id TEXT PRIMARY KEY, name, industries, topics, regions, motion, description, url);
        CREATE TABLE department_needs(id TEXT PRIMARY KEY, department, category, capability, description, keywords);
        CREATE TABLE tags(id TEXT, kind TEXT, value TEXT);
        CREATE INDEX tags_id ON tags(id); CREATE INDEX tags_kv ON tags(kind, value);""")
    tags = []
    for e in cats["applications"].get("entries", []):
        f = {k: v["value"] for k, v in (e.get("facts") or {}).items()}
        aid = f"app:{e['name']}"
        con.execute("INSERT INTO applications VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (
            aid, e["company"], e.get("website", ""), e.get("short_description", ""), e.get("pitch", ""),
            e.get("differentiation", ""), f.get("stage", ""), f.get("business_model", ""),
            f.get("reference_customers", ""), f.get("siemens_functions", ""), f.get("partnership", ""),
            f.get("hq", ""), _int(f.get("founded")), _int(f.get("employees")), f.get("funding", ""),
            _amount(f.get("funding", "")), f.get("customers", "")))
        for key, kind in (("stage", "stage"), ("siemens_functions", "siemens_function"), ("partnership", "partnership")):
            tags += [(aid, kind, v.strip()) for v in f.get(key, "").split("|") if v.strip()]
    for e in cats["tools"].get("entries", []):
        con.execute("INSERT INTO tools VALUES (?,?,?,?,?,?)", (e["id"], e["name"], e.get("category", ""),
                                                               e.get("division", ""), e.get("description", ""), e.get("url", "")))
    for e in cats["xcelerator_sellers"].get("entries", []):
        con.execute("INSERT INTO xcelerator_sellers VALUES (?,?,?,?,?,?,?,?)", (
            e["id"], e["name"], *("; ".join(e.get(k) or []) for k in ("industries", "topics", "regions", "motion")),
            e.get("description", ""), e.get("url", "")))
        for key, kind in (("industries", "industry"), ("topics", "topic"), ("regions", "region"), ("motion", "motion")):
            tags += [(e["id"], kind, v) for v in e.get(key) or []]
    for e in cats["department_needs"].get("entries", []):
        con.execute("INSERT INTO department_needs VALUES (?,?,?,?,?,?)", (
            e["id"], e.get("department", ""), e.get("category", ""), e.get("capability", ""),
            e.get("description", ""), "; ".join(e.get("keywords") or [])))
        tags += [(e["id"], "keyword", k) for k in e.get("keywords") or []]
    con.executemany("INSERT INTO tags VALUES (?,?,?)", tags)
    con.commit()
    return con


_master_lock = threading.Lock()
_master: dict = {}          # checksums -> the built catalog connection, copied per query
_vocab: dict = {}


def _key(cats: dict) -> tuple:
    return tuple(cats[t].get("checksum", "") for t in CATALOG_TABLES)


def _catalog_db(cats: dict) -> sqlite3.Connection:
    key = _key(cats)
    with _master_lock:
        if key not in _master:
            _master.clear()
            _master[key] = _build(cats)
        # A private copy per query: the temp tables, the attachment and the authorizer are its own.
        # URI mode so the research database can be attached read-only.
        con = sqlite3.connect(":memory:", check_same_thread=False, uri=True)
        _master[key].backup(con)
    return con


def vocabulary(cats: dict | None = None) -> str:
    """The closed values worth filtering on, so a plan matches 'Food and beverages', not 'food'."""
    cats = cats or _sources()
    key = _key(cats)
    if key in _vocab:
        return _vocab[key]
    con = _catalog_db(cats)
    try:
        lines = []
        for label, sql in (
                ("department_needs.department", "SELECT DISTINCT department FROM department_needs"),
                ("tools.division", "SELECT DISTINCT division FROM tools WHERE division != ''"),
                ("tags industry", "SELECT DISTINCT value FROM tags WHERE kind='industry'"),
                ("tags topic", "SELECT DISTINCT value FROM tags WHERE kind='topic'"),
                ("tags siemens_function", "SELECT DISTINCT value FROM tags WHERE kind='siemens_function'"),
                ("tags partnership", "SELECT DISTINCT value FROM tags WHERE kind='partnership'"),
                ("tags stage", "SELECT DISTINCT value FROM tags WHERE kind='stage'")):
            values = [str(r[0]) for r in con.execute(sql + " ORDER BY 1 LIMIT 40")]
            if values:
                lines.append(f"{label}: " + "; ".join(values))
        _vocab.clear()
        _vocab[key] = "\n".join(lines)
        return _vocab[key]
    finally:
        con.close()


# ------------------------------------------------------------------ semantic lookups

def _word_rank(query: str, rows: list[tuple[str, str]]) -> list[str]:
    words = {w for w in re.findall(r"[a-z0-9]{3,}", query.casefold())}
    scored = [(sum(w in text.casefold() for w in words), i, rid) for i, (rid, text) in enumerate(rows)]
    return [rid for s, _, rid in sorted(scored, key=lambda t: (-t[0], t[1])) if s]


def semantic_lookup(table: str, query: str, cats: dict, llm) -> tuple[list[str], str]:
    """(ids of ``table`` closest in meaning to ``query``, how they were ranked)."""
    cat = cats[table]
    entries = cat.get("entries", [])
    if not entries:
        return [], "unavailable"
    to_id = ({e["name"]: f"app:{e['name']}" for e in entries} if table == "applications"
             else {e["name"]: e["id"] for e in entries})
    text_for = tool_search._text_for(cat)
    ranked, why = tool_search.semantic_ranking(query, cat, llm)
    words = _word_rank(query, [(to_id[e["name"]], text_for(e)) for e in entries])
    if not ranked:
        log.info("[db_search] %s by words: %s", table, why)
        return words[:SEMANTIC_HITS], "words"
    # Fused as every other shortlist in the app is: an exact name still ranks, a synonym is found.
    fused = tool_search.fuse(words, [to_id[n] for n in ranked if n in to_id], SEMANTIC_HITS)
    return fused, "semantic"


# ------------------------------------------------------------------ running a query

class QueryRefused(ValueError):
    """The SQL is not a single read of what may be read."""


def _authorizer(allowed_main: set, views: set, read: set):
    def check(action, arg1, arg2, db, source):
        if action == sqlite3.SQLITE_SELECT:
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_READ:
            if db == "main" and arg1 in allowed_main:
                read.add(arg1)
                return sqlite3.SQLITE_OK
            if db == "temp" and (arg1 in views or arg1 == "semantic_hits"):
                if arg1 != "semantic_hits":
                    read.add(arg1)
                return sqlite3.SQLITE_OK
            # A research table only through one of the views, which is what names its columns.
            if db == "research" and source in views:
                return sqlite3.SQLITE_OK
            # A recursive CTE reading itself has no database: it is the query's own rows.
            if db is None:
                return sqlite3.SQLITE_OK
            return sqlite3.SQLITE_DENY
        if action == sqlite3.SQLITE_FUNCTION:
            return sqlite3.SQLITE_DENY if str(arg2 or "").lower() in _DENIED_FUNCTIONS else sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_RECURSIVE:
            return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY
    return check


def _clean_sql(sql: str) -> str:
    sql = re.sub(r"^```(?:sql)?|```$", "", str(sql or "").strip(), flags=re.I).strip().rstrip(";").strip()
    if not sql:
        raise QueryRefused("no SQL")
    if len(sql) > 4000:
        raise QueryRefused("the SQL is too long")
    if not re.match(r"(?is)^(select|with)\b", sql):
        raise QueryRefused("only a SELECT may run")
    if ";" in re.sub(r"'(?:[^']|'')*'", "", sql):
        raise QueryRefused("one statement only")
    return sql


def run_query(sql: str, *, semantic: dict | None = None, research_db: str | None = None,
              cats: dict | None = None) -> dict:
    """Run one SELECT. ``semantic`` maps a table to its ranked ids (``semantic_hits``).

    Returns {columns, rows, truncated, tables} or raises QueryRefused / sqlite3.Error."""
    sql = _clean_sql(sql)
    cats = cats or _sources()
    con = _catalog_db(cats)
    try:
        con.execute("CREATE TEMP TABLE semantic_hits(tbl TEXT, id TEXT, rank INTEGER)")
        for table, ids in (semantic or {}).items():
            con.executemany("INSERT INTO semantic_hits VALUES (?,?,?)",
                            [(table, rid, n) for n, rid in enumerate(ids, 1)])
        views = set()
        if research_db:
            try:
                con.execute("ATTACH DATABASE ? AS research", (_ro_uri(research_db),))
                present = {r[0] for r in con.execute("SELECT name FROM research.sqlite_master WHERE type='table'")}
                for name, body in RESEARCH_VIEWS.items():
                    table = re.search(r"FROM research\.(\w+)", body).group(1)
                    if table in present:
                        con.execute(f"CREATE TEMP VIEW {name} AS {body}")
                        views.add(name)
            except sqlite3.Error:
                log.warning("[db_search] research database not readable; catalogs only", exc_info=True)
        con.execute("PRAGMA query_only = 1")
        read: set = set()
        con.set_authorizer(_authorizer({*CATALOG_TABLES, "tags"}, views, read))
        deadline = time.monotonic() + QUERY_SECONDS
        con.set_progress_handler(lambda: 1 if time.monotonic() > deadline else 0, 2000)
        try:
            cur = con.execute(sql)
        except sqlite3.DatabaseError as exc:
            if "not authorized" in str(exc) or "prohibited" in str(exc):
                # The message names what was refused, which is what a repair needs to know.
                raise QueryRefused(f"not readable here ({exc}); use only the tables listed") from exc
            if "interrupted" in str(exc):
                raise QueryRefused(f"the query ran past {QUERY_SECONDS:g}s") from exc
            raise
        columns = [d[0] for d in cur.description or []]
        try:
            rows = cur.fetchmany(MAX_ROWS + 1)
        except sqlite3.OperationalError as exc:
            if "interrupted" in str(exc):
                raise QueryRefused(f"the query ran past {QUERY_SECONDS:g}s") from exc
            raise
        return {"columns": columns, "rows": rows[:MAX_ROWS], "truncated": len(rows) > MAX_ROWS,
                "tables": sorted(read)}
    finally:
        con.close()


# ------------------------------------------------------------------ citing a row

def _first_http(text) -> str:
    m = re.search(r"https?://[^\s\"'\],]+", str(text or ""))
    return m.group(0) if m else ""


def _research_names(research_db: str | None, company_ids: set) -> dict:
    """company id -> (name, latest run id), read outside the query's sandbox by this module."""
    if not (research_db and company_ids):
        return {}
    try:
        con = sqlite3.connect(_ro_uri(research_db), uri=True)
        try:
            marks = ",".join("?" * len(company_ids))
            return {r[0]: (r[1], r[2]) for r in con.execute(
                f"SELECT id, name, latest_run_id FROM companies WHERE id IN ({marks})", list(company_ids))}
        finally:
            con.close()
    except sqlite3.Error:
        return {}


def _catalog_link(table: str, name: str = "") -> str:
    db = CATALOG_TABLES[table][0]
    return f"/explore?db={db}" + (f"&q={quote(name)}" if name else "")


def _entries(cats: dict) -> dict:
    """catalog id -> (table, name, what the entry says it is)."""
    out = {}
    for table, (_, _, field) in CATALOG_TABLES.items():
        for e in cats[table].get("entries", []):
            if table == "applications":
                rid, text = f"app:{e['name']}", " ".join(filter(None, (e.get("short_description"), e.get("pitch"))))
            else:
                rid, text = e["id"], e.get("description", "")
            out[rid] = (table, str(e.get(field) or e.get("name") or rid), str(text or ""))
    return out


def cite_rows(result: dict, cats: dict, research_db: str | None = None) -> list[dict]:
    """One source per row: where a reviewer can see that row for themselves.

    A catalog id links to its entry on the Databases page; a research row to the page its research
    stored with it, else the evaluated company's profile; an aggregate to the databases it read."""
    columns, rows = result["columns"], result["rows"]
    lower = [c.lower() for c in columns]
    names = _entries(cats)
    # A bare integer `id` is a company's when only `companies` was read, a run's when only `evaluations`.
    id_is = next((t for t in ("companies", "evaluations") if t in result["tables"]), "")
    company_ids = set()
    for row in rows:
        cells = dict(zip(lower, row))
        cid = cells.get("company_id", cells.get("id") if id_is == "companies" else None)
        if isinstance(cid, int):
            company_ids.add(cid)
    research = _research_names(research_db, company_ids)
    fallback_table = next((t for t in result["tables"] if t in CATALOG_TABLES), "")
    out = []
    for row in rows:
        cells = dict(zip(lower, row))
        src = None
        for v in row:
            if isinstance(v, str) and v in names:
                table, name, _ = names[v]
                src = {"title": f"{CATALOG_TABLES[table][1]}: {name}", "url": _catalog_link(table, name)}
                break
        if src is None:
            url = _first_http(cells.get("source_url")) or _first_http(cells.get("sources"))
            bare = cells.get("id") if isinstance(cells.get("id"), int) else None
            cid = cells.get("company_id", bare if id_is == "companies" else None)
            who, run = research.get(cid, ("", None))
            run = cells.get("run_id") or cells.get("latest_run_id") or (bare if id_is == "evaluations" else None) or run
            if url:
                host = re.sub(r"^www\.", "", url.split("/")[2]) if url.count("/") >= 2 else url
                src = {"title": f"Research{f' on {who}' if who else ''} · {host}", "url": url}
            elif run:
                src = {"title": f"Evaluated startup: {who or cells.get('company') or f'run {run}'}",
                       "url": f"/startup/{run}"}
        if src is None:
            label = ", ".join(CATALOG_TABLES[t][1] if t in CATALOG_TABLES else t.replace("_", " ")
                              for t in result["tables"]) or "the app's databases"
            src = {"title": f"Database: {label}",
                   "url": _catalog_link(fallback_table) if fallback_table else "/explore"}
        out.append({**src, "snippet": "", "kind": "database"})
    return out


_TEXT_COLUMNS = {"short_description", "pitch", "description", "differentiation"}


def _cell(c, v) -> str:
    s = str(v).replace("\n", " ").strip()
    return f"{c}={s[:_CELL_CHARS] + ('…' if len(s) > _CELL_CHARS else '')}"


def rows_as_facts(result: dict, cats: dict | None = None) -> str:
    """The rows as numbered facts. A catalog row whose query selected none of its text gets the
    entry's own description added: measured live, a plan for "applicants doing predictive maintenance"
    selected id, company and hq, and the answer could judge none of the semantic matches it was given."""
    entries = _entries(cats) if cats and not _TEXT_COLUMNS & {c.lower() for c in result["columns"]} else {}
    lines, total = [], 0
    for n, row in enumerate(result["rows"], 1):
        cells = [_cell(c, v) for c, v in zip(result["columns"], row) if v not in (None, "")]
        about = next((entries[v][2] for v in row if isinstance(v, str) and v in entries and entries[v][2]), "")
        if about:
            cells.append(_cell("about", about))
        line = f"D{n}: " + "; ".join(cells)[:_ROW_CHARS]
        total += len(line)
        if total > _ROWS_CHARS:
            break
        lines.append(line)
    return "\n".join(lines)


# ------------------------------------------------------------------ the agent: plan, run, answer

_PLAN_SYSTEM = ("You plan read-only queries over a Siemens startup-scouting app's own SQLite databases. You write "
                "SQLite SQL only, and reply with one JSON object and nothing else.")


def _plan_prompt(question: str, ctx: str, research: bool, vocab: str, retry: str = "") -> str:
    return (
        f"{_SCHEMA}\n{_RESEARCH_SCHEMA if research else ''}\nVALUES WORTH FILTERING ON:\n{vocab}\n\n{ctx}"
        f"QUESTION: {question}\n\n"
        "Plan how to answer the question from these databases. Reply with JSON:\n"
        '{"semantic": [{"table": "applications|tools|xcelerator_sellers|department_needs", "query": "<what to find, '
        'described in plain words>"}], "sql": "<one SELECT>"}\n'
        "- Use a semantic lookup when the question is about what something does or means (\"startups doing "
        "anomaly detection\", \"sellers like this startup\", \"tools for simulation\"); describe it in the words "
        "an entry would use, and for 'like this startup' describe the startup in focus. Then JOIN semantic_hits "
        "(tbl, id, rank) and ORDER BY rank. Use plain WHERE filters for names, places, numbers and listed values.\n"
        "- Select the columns that answer the question and ALWAYS the row's id (or company_id/run_id), so every "
        "row can be cited. Prefer LIKE with % for free text, case-insensitive. LIMIT 25 at most.\n"
        "- For counts or rankings, aggregate in SQL (COUNT, GROUP BY, ORDER BY).\n"
        '- If these databases cannot answer it at all (it needs news, the web or facts they do not hold), reply '
        '{"web": true}.\n'
        f"{retry}")


def plan(question: str, llm, ctx: str = "", research: bool = False, retry: str = "",
         cats: dict | None = None) -> dict | None:
    text = llm.complete(_plan_prompt(question, ctx, research, vocabulary(cats), retry), system=_PLAN_SYSTEM,
                        max_tokens=800, reasoning="none")
    parsed = LLMClient.parse_json(text) if isinstance(text, str) else None
    return parsed if isinstance(parsed, dict) else None


def _semantic(plan_: dict, cats: dict, llm) -> tuple[dict, list]:
    hits, used = {}, []
    for item in (plan_.get("semantic") or [])[:3]:
        if not isinstance(item, dict):
            continue
        table, query = str(item.get("table", "")), str(item.get("query", "")).strip()[:500]
        if table in CATALOG_TABLES and query:
            ids, method = semantic_lookup(table, query, cats, llm)
            hits[table] = ids
            used.append({"table": table, "query": query, "method": method})
    return hits, used


def search(question: str, llm, *, ctx: str = "", research_db: str | None = None) -> dict:
    """Plan → run (one repair on an error or an empty result) → the rows and how they were found.

    Returns {"web": True} when the plan says the databases cannot answer, else
    {sql, semantic, columns, rows, truncated, tables, error, sources}."""
    cats = _sources()
    research = bool(research_db)
    p = plan(question, llm, ctx, research, cats=cats)
    if not p or p.get("web") or not p.get("sql"):
        return {"web": True}
    attempt, retry = 0, ""
    while True:
        hits, used = _semantic(p, cats, llm)
        trace = {"sql": _tidy(p["sql"]), "semantic": used}
        try:
            result = run_query(p["sql"], semantic=hits, research_db=research_db, cats=cats)
            error = ""
        except (QueryRefused, sqlite3.Error) as exc:
            result, error = None, str(exc)
        if attempt == 0 and (error or not result["rows"]):
            attempt = 1
            retry = (f"\nYour previous SQL was:\n{p['sql']}\nIt " + (f"failed: {error}." if error else
                     "returned no rows. If a filter may be too strict (spelling, country codes, case, a value "
                     "not in the lists above), loosen it; if the answer really is none, return the same SQL.")
                     + " Reply with the corrected JSON.")
            p2 = plan(question, llm, ctx, research, retry, cats)
            if p2 and p2.get("sql") and not p2.get("web"):
                p = p2
                continue
        if error:
            return {**trace, "error": error, "columns": [], "rows": [], "truncated": False, "tables": [], "sources": []}
        return {**trace, **result, "error": "", "sources": cite_rows(result, cats, research_db)}


def _tidy(sql: str) -> str:
    return re.sub(r"\s+", " ", str(sql or "")).strip()
