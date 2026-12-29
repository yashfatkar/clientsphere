"""Sales numbers. Pure functions: the same input always gives the same output."""
from datetime import date, datetime

from pydantic import BaseModel, Field


class Deal(BaseModel):
    id: str
    amount: float = Field(ge=0)
    close_date: date
    stage: str
    kind: str
    probability: int = Field(ge=0, le=100)
    created_at: datetime
    closed_at: datetime | None = None
    owner: str


class ForecastRequest(BaseModel):
    today: date
    months: int = Field(default=3, ge=1, le=12)
    deals: list[Deal]


ASSUMPTIONS = [
    "Expected = deal amount × the chance set on its stage.",
    "Best case = every open deal in the period is won.",
    "Open deals past their closing date are left out and listed as overdue.",
    "Win rate = won ÷ (won + lost). Deals still open are not counted.",
    "Sales speed = open deals × win rate × average won amount ÷ average days to win.",
]


def _month(d: date, add: int = 0) -> str:
    n = d.year * 12 + d.month - 1 + add
    return f"{n // 12}-{n % 12 + 1:02d}"


def forecast(req: ForecastRequest) -> dict:
    months = [_month(req.today, i) for i in range(req.months)]
    open_deals = [d for d in req.deals if d.kind == "open"]
    won = [d for d in req.deals if d.kind == "won"]
    lost = [d for d in req.deals if d.kind == "lost"]
    overdue = [d for d in open_deals if d.close_date < req.today]
    active = [d for d in open_deals if d.close_date >= req.today and _month(d.close_date) in months]

    def part(rows: list[Deal]) -> dict:
        return {
            "weighted": round(sum(d.amount * d.probability / 100 for d in rows), 2),
            "bestCase": round(sum(d.amount for d in rows), 2),
            "deals": len(rows),
        }

    win_rate = len(won) / (len(won) + len(lost)) if won or lost else None
    days = [max((d.closed_at - d.created_at).days, 1) for d in won if d.closed_at]
    cycle = sum(days) / len(days) if days else None
    average = sum(d.amount for d in won) / len(won) if won else None
    speed = len(open_deals) * win_rate * average / cycle if cycle and average and win_rate is not None else None
    return {
        **part(active),
        "byMonth": [{"month": m, **part([d for d in active if _month(d.close_date) == m])} for m in months],
        "byOwner": [{"owner": o, **part([d for d in active if d.owner == o])} for o in sorted({d.owner for d in active})],
        "wonAmount": round(sum(d.amount for d in won), 2),
        "winRate": win_rate,
        "averageDaysToWin": round(cycle, 1) if cycle else None,
        "salesPerDay": round(speed, 2) if speed is not None else None,
        "overdueDeals": len(overdue),
        "assumptions": ASSUMPTIONS,
    }
