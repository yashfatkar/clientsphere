import asyncio
import json
from datetime import date
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import ai, leads
from app.analytics import Deal, ForecastRequest, forecast
from app.main import TOKEN, app

client = TestClient(app, headers={"x-internal-token": TOKEN})
SAMPLE = (Path(__file__).parents[2] / "samples/leads.csv").read_text()


def test_other_callers_are_refused():
    assert TestClient(app).post("/leads/process", json={"csv": SAMPLE}).status_code == 401


def test_sample_file_is_cleaned_and_checked():
    rows = client.post("/leads/process", json={"csv": SAMPLE}).json()["rows"]
    assert [r["status"] for r in rows] == ["ready", "ready", "ready", "duplicate", "invalid", "invalid", "ready"]
    assert rows[0]["lead"]["phone"] == "+919822211001"
    assert rows[1]["lead"]["email"] == "arjun@satpura.example"
    assert rows[3]["errors"] == ["Same email as line 2"]


@pytest.mark.parametrize("text,message", [("", "empty"), ("name,phone\nA,1", "email"), ("name,email\n", "no rows"), ('name,email\n"A,b', "damaged")])
def test_unusable_files_say_why(text, message):
    res = client.post("/leads/process", json={"csv": text})
    assert res.status_code == 400 and message in res.json()["detail"]


def test_score_equals_its_explanation():
    best = leads.score(leads.LeadFacts(email="a@firm.example", phone="+91", company="F", job_title="Founder", source="referral", consent=True))
    assert best["score"] == 100 == sum(f["points"] for f in best["factors"])
    assert leads.score(leads.LeadFacts(email="a@gmail.com"))["score"] == 0


def deal(**k):
    return Deal(**{"id": "1", "amount": 1000, "close_date": "2027-01-20", "stage": "x", "kind": "open", "probability": 40,
                   "created_at": "2026-12-01T00:00:00Z", "owner": "Riya", **k})


def test_forecast_by_hand():
    deals = [deal(), deal(amount=500, probability=10, close_date="2027-02-01"), deal(close_date="2026-12-01"), deal(close_date="2027-09-01"),
             deal(kind="won", amount=300, closed_at="2026-12-11T00:00:00Z"), deal(kind="lost", closed_at="2026-12-11T00:00:00Z")]
    f = forecast(ForecastRequest(today=date(2026, 12, 29), months=3, deals=deals))
    assert (f["weighted"], f["bestCase"], f["overdueDeals"], f["winRate"], f["averageDaysToWin"]) == (450, 1500, 1, 0.5, 10)
    assert [m["month"] for m in f["byMonth"]] == ["2026-12", "2027-01", "2027-02"]
    assert f["salesPerDay"] == 4 * 0.5 * 300 / 10


def test_forecast_with_no_deals():
    f = forecast(ForecastRequest(today=date(2026, 12, 29), deals=[]))
    assert f["weighted"] == 0 and f["winRate"] is None and f["salesPerDay"] is None


GOLDEN = json.loads((Path(__file__).parent / "golden.json").read_text())


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=lambda c: c["question"])
def test_golden_questions(case):
    r = client.post("/ai/answer", json={"question": case["question"], "docs": GOLDEN["docs"]}).json()
    assert (r["sources"][0] if r["sources"] else None) == case["expect"]


FACTS = ai.PlanRequest(recordType="lead", name="Neha", person="Neha", status="new", canEmail=False, lastActivity=None, daysSinceActivity=None)


class Broken:
    name = "broken"

    async def answer(self, *_):
        raise RuntimeError

    async def plan(self, *_):
        return ai.Plan(reason="x", steps=[ai.Step(tool="send_email", subject="Hi", body="Hi")]), 5


def test_model_outage_falls_back():
    docs = [ai.Doc(**d) for d in GOLDEN["docs"]]
    r = asyncio.run(ai.answer(ai.AskRequest(question="biggest deals", docs=docs), Broken()))
    assert r["provider"] == "built-in" and r["sources"]


def test_unsafe_plan_is_replaced():
    r = asyncio.run(ai.plan(FACTS, Broken()))
    assert r["provider"] == "built-in" and [s["tool"] for s in r["steps"]] == ["create_task"]
