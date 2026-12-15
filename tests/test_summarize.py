"""The summary states what the material says, never what it leaves out."""
import pandas as pd

from core.summarize import drop_filler, summarize_offering


class _LLM:
    available = True

    def __init__(self, reply):
        self.reply = reply

    def complete(self, prompt, max_tokens=0):
        return self.reply


def test_a_sentence_about_missing_information_is_dropped():
    text = ("Humanoid is a London-based AI and robotics company developing humanoid robots for "
            "industrial use. The provided information does not specify their target industries.")
    assert drop_filler(text) == ("Humanoid is a London-based AI and robotics company developing "
                                 "humanoid robots for industrial use.")


def test_other_phrasings_of_the_same_remark_are_dropped():
    assert drop_filler("It sells sensors. Pricing is not stated in the provided pitch.") == "It sells sensors."
    assert drop_filler("It sells sensors. No further information is available.") == "It sells sensors."


def test_a_factual_negative_about_the_company_is_kept():
    text = "The company does not sell hardware. It licenses software."
    assert drop_filler(text) == text


def test_the_model_reply_is_cleaned_before_it_becomes_the_summary():
    row = pd.Series({"company_name": "Acme", "short_description": "Sensors."})
    llm = _LLM("Acme sells sensors. The available data does not mention customers.")
    assert summarize_offering(row, "", llm) == "Acme sells sensors."
