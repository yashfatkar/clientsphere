"""CSV lead import: read, clean, check, find duplicates, score."""
import csv
import io
import re

from pydantic import BaseModel

MAX_ROWS = 5000
EMAIL = re.compile(r"^[^@\s,;]+@[^@\s,;]+\.[^@\s,;.]{2,}$")
FREE_MAIL = {"gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "rediffmail.com"}
SOURCES = {"website", "referral", "event", "advert", "cold_call", "import", "other"}
# Accepted spellings of each column heading.
HEADINGS = {
    "name": {"name", "full name", "lead name", "contact name"},
    "email": {"email", "e-mail", "email address", "mail"},
    "phone": {"phone", "mobile", "phone number", "contact number"},
    "company": {"company", "company name", "organisation", "organization"},
    "job_title": {"job title", "title", "designation", "role"},
    "source": {"source", "lead source"},
    "consent": {"consent", "opt in", "can contact"},
}
# Change these numbers to change scoring. Everything adds up to at most 100.
SOURCE_POINTS = {
    "referral": (25, "Came from a referral"),
    "event": (20, "Met at an event"),
    "website": (15, "Came from the website"),
    "advert": (10, "Came from an advert"),
    "cold_call": (5, "Came from a cold call"),
}
SENIOR = re.compile(r"\b(owner|founder|director|ceo|cto|cfo|coo|president|partner|vp|head|chief)\b", re.I)
MIDDLE = re.compile(r"\b(manager|lead|supervisor)\b", re.I)


class LeadFacts(BaseModel):
    email: str
    phone: str | None = None
    company: str | None = None
    job_title: str | None = None
    source: str = "other"
    consent: bool = False


def score(lead: LeadFacts) -> dict:
    factors = []
    if lead.source in SOURCE_POINTS:
        points, label = SOURCE_POINTS[lead.source]
        factors.append({"label": label, "points": points})
    if lead.job_title and SENIOR.search(lead.job_title):
        factors.append({"label": "Senior job title", "points": 25})
    elif lead.job_title and MIDDLE.search(lead.job_title):
        factors.append({"label": "Manager job title", "points": 15})
    if lead.email.rsplit("@", 1)[-1].lower() not in FREE_MAIL:
        factors.append({"label": "Work email address", "points": 15})
    if lead.company:
        factors.append({"label": "Company name known", "points": 15})
    if lead.phone:
        factors.append({"label": "Phone number given", "points": 10})
    if lead.consent:
        factors.append({"label": "Agreed to be contacted", "points": 10})
    return {"score": sum(f["points"] for f in factors), "factors": factors}


def normalize_phone(raw: str) -> str | None:
    digits = re.sub(r"\D", "", raw)
    if not 8 <= len(digits) <= 15 or re.search(r"[^\d+\s()-]", raw):
        return None
    return f"+91{digits}" if len(digits) == 10 else f"+{digits}"


def process(text: str) -> list[dict]:
    """Returns one result per row. Raises ValueError when the file itself is unusable."""
    reader = csv.reader(io.StringIO(text.lstrip("\ufeff")), strict=True)
    try:
        table = [(reader.line_num, row) for row in reader if any(c.strip() for c in row)]
    except csv.Error as error:
        raise ValueError(f"The CSV file is damaged near line {reader.line_num}: {error}.") from error
    if not table:
        raise ValueError("The file is empty.")
    headings = [h.strip().lower().replace("_", " ") for h in table[0][1]]
    columns = {f: next((i for i, h in enumerate(headings) if h in names), None) for f, names in HEADINGS.items()}
    missing = [f for f in ("name", "email") if columns[f] is None]
    if missing:
        raise ValueError(f"The file needs a column called: {', '.join(missing)}.")
    if len(table) == 1:
        raise ValueError("The file has headings but no rows.")
    if len(table) - 1 > MAX_ROWS:
        raise ValueError(f"The file has more than {MAX_ROWS} rows. Split it into smaller files.")

    results, first_seen = [], {}
    for line, row in table[1:]:
        def cell(field: str, row=row) -> str:
            i = columns[field]
            return " ".join(row[i].split())[:200] if i is not None and i < len(row) else ""

        errors = []
        email, raw_phone = cell("email").lower(), cell("phone")
        source = cell("source").lower().replace(" ", "_")
        lead = {
            "name": cell("name"),
            "email": email,
            "phone": normalize_phone(raw_phone) if raw_phone else None,
            "company": cell("company") or None,
            "job_title": cell("job_title") or None,
            "source": source if source in SOURCES else "import",
            "consent": cell("consent").lower() in {"yes", "y", "true", "1"},
        }
        if not lead["name"]:
            errors.append("Name is missing")
        if not EMAIL.match(email):
            errors.append("Email is missing or not valid")
        if raw_phone and lead["phone"] is None:
            errors.append("Phone number is not valid")
        status = "invalid" if errors else "ready"
        if not errors and email in first_seen:
            status, errors = "duplicate", [f"Same email as line {first_seen[email]}"]
        elif not errors:
            first_seen[email] = line
        results.append({"line": line, "status": status, "errors": errors, "lead": lead, **score(LeadFacts(**lead))})
    return results
