"""Plain-language summary of what a startup does, for a Siemens reviewer."""
from __future__ import annotations

import re

import pandas as pd

from .llm import LLMClient

# A sentence about what the model was NOT told ("The provided information does not specify their
# target industries") is a remark about the prompt, not a fact about the company, and it sat in
# the profile header word for word. The prompt asks for none; this removes the ones written anyway.
# ui/src/pages/profile/text.js::dropFiller applies the same pattern to summaries already stored.
_FILLER = re.compile("|".join((
    r"\b(?:the\s+)?(?:provided|available|given|supplied)\s+(?:information|data|materials?|sources?|"
    r"descriptions?|pitch|details|text|records?|context)\s+(?:does|do|did)\s+not\b",
    r"\b(?:is|are|was|were)\s+not\s+(?:specified|mentioned|stated|provided|disclosed|detailed|"
    r"described)\s+in\s+the\s+(?:provided|available|given|supplied)\b",
    r"\bno\s+(?:further\s+|additional\s+)?(?:information|details?)\s+(?:is|are|was|were)\s+"
    r"(?:provided|available|given)\b",
)), re.I)
_SENTENCE = re.compile(r"[^.!?]+(?:[.!?]+(?=\s|$)|$)")


def drop_filler(text: str) -> str:
    sentences = _SENTENCE.findall(str(text or "").strip())
    return re.sub(r"\s{2,}", " ", " ".join(s for s in sentences if not _FILLER.search(s))).strip()


def summarize_offering(row: pd.Series, pitch_pdf: str, llm: LLMClient) -> str:
    pitch = " ".join(str(row.get(c, "")) for c in
                     ("Your pitch", "short_description", "Differentiation", "about_enriched"))
    if llm.available:
        prompt = (f"Summarize what this startup does in 2-3 plain sentences for a Siemens reviewer. "
                  f"State only what the material says; do not comment on what it leaves out.\n\n"
                  f"Company: {row.get('company_name','')}\nPitch/desc: {pitch}\n"
                  f"Deck excerpt: {pitch_pdf[:2000]}")
        out = drop_filler(llm.complete(prompt, max_tokens=300).strip())
        if out:
            return out
    # offline fallback
    sd = str(row.get("short_description", "")).strip() or str(row.get("Your pitch", "")).strip()
    return (sd[:400] + ("…" if len(sd) > 400 else "")) or "No description available."
