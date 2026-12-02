"""
Email and phone extraction from free comment text. Shared by the Apify scraper and the HTML fallback.

Rules that keep false positives out:
- Obfuscated emails ("john [at] acme (dot) com") need a bracketed [at]/(at) or the word "dot".
  A plain " at " is only accepted with a well-known TLD written right after the dot ("john at acme.com"),
  so ordinary sentences ("great at sales. Thanks") never become emails.
- Phone numbers must stand alone (no digits touching either side). A bare 10-digit run without
  separators or a +country code is only accepted as an Indian mobile (starts with 6-9), so IDs,
  order numbers and dates are not reported as phones.
"""
import re
from typing import List, Optional, Tuple

_COMMON_TLDS = {
    "com", "in", "io", "ai", "co", "net", "org", "us", "uk", "ca", "de", "fr", "au", "sg", "ae", "biz",
    "info", "tech", "dev", "app", "cloud", "global", "me", "xyz", "so", "edu", "gov",
}

_EMAIL_RE = re.compile(r"[A-Za-z0-9_.+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")

_AT_BRACKET = r"\s*[\[\(\{]\s*at\s*[\]\)\}]\s*"
_DOT_BRACKET = r"\s*[\[\(\{]\s*dot\s*[\]\)\}]\s*"
_OBF_STRONG_RE = re.compile(
    r"([A-Za-z0-9_.+-]+)(?:" + _AT_BRACKET + r"|\s+at\s+)([A-Za-z0-9-]+)(?:" + _DOT_BRACKET + r"|\s+dot\s+)([A-Za-z]{2,10})\b",
    re.IGNORECASE,
)
_OBF_BRACKET_AT_RE = re.compile(
    r"([A-Za-z0-9_.+-]+)" + _AT_BRACKET + r"([A-Za-z0-9-]+)\.([A-Za-z]{2,10})\b",
    re.IGNORECASE,
)
_OBF_PLAIN_RE = re.compile(r"\b([A-Za-z0-9_.+-]+)\s+at\s+([A-Za-z0-9-]+)\.([a-z]{2,6})\b")

_PHONE_RE = re.compile(
    r"(?<![\d+])"
    r"(\+\d{1,3}[\s.-]?)?"
    r"(\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}|\d{5}[\s-]\d{5})"
    r"(?!\d)"
)


SEPARATOR = ", "


def _add(found, value):
    if value and value.lower() not in {f.lower() for f in found}:
        found.append(value)


def extract_emails(text: Optional[str]) -> List[str]:
    """Every email written in the text, in order, without duplicates."""
    found: List[str] = []
    if not text:
        return found
    for m in _EMAIL_RE.finditer(text):
        email = m.group(0).rstrip(".,;:-")
        tld = email.rsplit(".", 1)[-1]
        if tld.isalpha() and len(tld) >= 2:
            _add(found, email)
    rest = _EMAIL_RE.sub(" ", text)
    for rx in (_OBF_STRONG_RE, _OBF_BRACKET_AT_RE):
        for m in rx.finditer(rest):
            _add(found, f"{m.group(1)}@{m.group(2)}.{m.group(3)}".lower())
        rest = rx.sub(" ", rest)
    for m in _OBF_PLAIN_RE.finditer(rest):
        if m.group(3) in _COMMON_TLDS:
            _add(found, f"{m.group(1)}@{m.group(2)}.{m.group(3)}".lower())
    return found


def extract_phones(text: Optional[str]) -> List[str]:
    """Every phone number written in the text, in order, without duplicates."""
    found: List[str] = []
    if not text:
        return found
    seen_digits = set()
    for m in _PHONE_RE.finditer(text):
        country, body = m.group(1), m.group(2)
        has_separator = any(ch in body for ch in " .-()")
        digits = "".join(ch for ch in body if ch.isdigit())
        if not country and not has_separator and digits[0] not in "6789":
            continue
        if digits in seen_digits:
            continue
        seen_digits.add(digits)
        found.append(m.group(0).strip())
    return found


def extract_email(text: Optional[str]) -> Optional[str]:
    """All emails in the text joined with ", " (None when there are none)."""
    return SEPARATOR.join(extract_emails(text)) or None


def extract_phone(text: Optional[str]) -> Optional[str]:
    """All phone numbers in the text joined with ", " (None when there are none)."""
    return SEPARATOR.join(extract_phones(text)) or None


def split_values(value: Optional[str]) -> List[str]:
    """Splits a stored "a@x.com, b@y.com" value back into a list."""
    return [v.strip() for v in (value or "").split(",") if v.strip()]


def merge_values(*values: Optional[str]) -> Optional[str]:
    """Combines stored values (e.g. emails from several comments by the same person), no duplicates."""
    found: List[str] = []
    for v in values:
        for item in split_values(v):
            _add(found, item)
    return SEPARATOR.join(found) or None


def extract_contact_info(text: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
    return extract_email(text), extract_phone(text)
