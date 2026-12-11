"""Directly readable MarketScope cross-asset data: Treasury rates and listed ETF proxies.

No foreign index data is synthesized. ETF close prices are Chinese onshore
listed fund prices, NOT underlying foreign index values. Writes only observed
rows to independent static JSON; historical publication times are unverified.
"""
from __future__ import annotations

import argparse
import json
import os
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo
from xml.etree import ElementTree as ET

import requests
import update as hithink
from closed_market import COLLECTION_READY_TIME

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs/data/global/series"
START = date(2026, 6, 10)
SHANGHAI = ZoneInfo("Asia/Shanghai")
TREASURY_URL = ("https://home.treasury.gov/resource-center/data-chart-center/"
                "interest-rates/daily-treasury-rate-archives/par-yield-curve-rates-{year}.xml")
TREASURY_FIELDS = {
    "BC_1YEAR": ("ust_1y", "美债1年收益率"),
    "BC_2YEAR": ("ust_2y", "美债2年收益率"),
    "BC_5YEAR": ("ust_5y", "美债5年收益率"),
    "BC_10YEAR": ("ust_10y", "美债10年收益率"),
    "BC_30YEAR": ("ust_30y", "美债30年收益率"),
}
# Codes are *candidates*, not verified until meta search confirms a listed ETF.
ETF_CANDIDATES = (
    ("nasdaq100_etf", "513100.SH", "A股上市纳斯达克100 ETF代理"),
    ("sp500_etf", "513500.SH", "A股上市标普500 ETF代理"),
    ("nikkei225_etf", "513520.SH", "A股上市日经225 ETF代理"),
    ("dax_etf", "513030.SH", "A股上市德国DAX ETF代理"),
    ("hstech_etf", "513130.SH", "A股上市恒生科技 ETF代理"),
    ("gold_etf", "518880.SH", "A股上市黄金 ETF代理"),
    ("hsi_etf", "159920.SZ", "A股上市恒生指数 ETF代理"),
    # Retired mixed-sector/commodity-equity proxies keep their historical files,
    # but are no longer fetched as market-benchmark substitutes.
) 
ETF_NAME_RULES = {
    "nasdaq100_etf": ("纳斯达克", "纳指"),
    "sp500_etf": ("标普", "S&P"),
    "nikkei225_etf": ("日经",),
    "dax_etf": ("德国", "DAX"),
    "hstech_etf": ("恒生科技",),
    "gold_etf": ("黄金",),
    "hsi_etf": ("恒生",),
}


def _local(tag):
    return tag.rsplit("}", 1)[-1]


def parse_treasury(payload):
    """Parse dated Atom/OData properties, ignoring empty/unpublished tenors."""
    root = ET.fromstring(payload)
    rows = []
    for entry in root.iter():
        if _local(entry.tag) != "entry":
            continue
        fields = {_local(el.tag): (el.text or "").strip() for el in entry.iter()}
        raw_date = fields.get("NEW_DATE", "")[:10]
        try:
            session = date.fromisoformat(raw_date)
        except ValueError:
            continue
        if session < START or session > date.today() + timedelta(days=1):
            continue
        rates = {}
        for field in TREASURY_FIELDS:
            val = fields.get(field, "")
            if not val:
                continue
            try:
                x = float(val)
                if not -5 < x < 35:
                    continue
                rates[field] = x
            except ValueError:
                continue
        if rates:
            rows.append((session.isoformat(), rates))
    return sorted(rows)


def write_series(series_id, name, kind, unit, source, rows, symbol=None, extra=None):
    """Idempotent per-asset historical merge. Null never overwrites observed data."""
    file = OUT / (series_id + ".json")
    prior = json.loads(file.read_text("utf-8")) if file.exists() else {}
    previous = {r["date"]: r for r in prior.get("rows", [])}
    for row in rows:
        if row.get("value") is not None and row.get("date"):
            previous[row["date"]] = row
    record = {
        "schema_version": 1,
        "asset_id": series_id, "name": name, "kind": kind, "unit": unit,
        "source": source, "symbol": symbol,
        "market_timezone": "America/New_York" if kind in ("treasury_yield", "treasury_spread") else "Asia/Shanghai",
        "point_in_time_publication": "unverified",
        "rows": [previous[k] for k in sorted(previous)],
    }
    if extra:
        record.update(extra)
    if record == prior:
        return False
    OUT.mkdir(parents=True, exist_ok=True)
    tmp = file.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(record, ensure_ascii=False, separators=(",", ":"), allow_nan=False), "utf-8")
    tmp.replace(file)
    return True


def treasury(client=None, today=None):
    """Fetch the official annual no-key Treasury feed (one request/year)."""
    today = today or datetime.now(SHANGHAI).date()
    client = client or requests.get
    total = 0
    for year in range(START.year, today.year + 1):
        # Treasury's current publisher distributes one static Atom file per year.
        source = TREASURY_URL.format(year=year)
        response = client(source, timeout=(12, 40),
                          headers={"User-Agent": "MarketScope/1.0 (daily research)"})
        response.raise_for_status()
        entries = [(day, rates) for day, rates in parse_treasury(response.content)
                   if date.fromisoformat(day).year == year]
        if not entries:
            raise ValueError(f"US Treasury {year}: empty or invalid response, refusing overwrite")
        series = {field: [] for field in TREASURY_FIELDS}
        for day, rates in entries:
            if day > today.isoformat():
                continue
            for field, value in rates.items():
                series[field].append({"date": day, "value": value})
        for field, (asset_id, name) in TREASURY_FIELDS.items():
            total += int(write_series(asset_id, name, "treasury_yield", "%", source,
                                      series[field], symbol=field))
        # A spread must be computed ONLY when both tenors have the same session date.
        spread = [{"date": day, "value": round((rates["BC_10YEAR"] - rates["BC_2YEAR"]) * 100, 3)}
                  for day, rates in entries if day <= today.isoformat()
                  and "BC_10YEAR" in rates and "BC_2YEAR" in rates]
        total += int(write_series("ust_10y2y", "美债10年−2年期限利差", "treasury_spread", "bp",
                                  source, spread, symbol="BC_10YEAR-BC_2YEAR"))
    return total


def _verified_etf(code, caller):
    result = caller("/api/meta/tickers/search", {
        "q": code, "asset_type": "fund-etf", "limit": 10
    })
    matches = [x for x in result.get("item", [])
               if x.get("thscode") == code and x.get("asset_type") == "fund-etf"]
    if len(matches) != 1:
        return None
    return matches[0].get("name") or code


def _date_ms(day):
    return hithink.since_ms(day)


def closed_domestic_through(today=None, now=None):
    """Cap the source's dated bars to sessions eligible for post-close capture."""
    clock = now or datetime.now(SHANGHAI)
    if clock.tzinfo is None:
        raise ValueError("Domestic collection clock must be timezone-aware")
    clock = clock.astimezone(SHANGHAI)
    latest = clock.date() - timedelta(days=clock.time() < COLLECTION_READY_TIME)
    return min(today, latest) if today is not None else latest


def etfs(caller=None, today=None, now=None):
    """Collect closed domestic ETF sessions, never an unfinished daily bar."""
    caller = caller or hithink.client_get
    today = closed_domestic_through(today, now)
    if today < START:
        return {"updated": 0, "verified": 0, "failed": []}
    updated, verified, failed = 0, 0, []
    for asset_id, code, label in ETF_CANDIDATES:
        existing = OUT / (asset_id + ".json")
        prior = json.loads(existing.read_text("utf-8")) if existing.exists() else {}
        # Only trust identity already verified by the exact meta endpoint.
        display = prior.get("verified_fund_name") if prior.get("symbol") == code else None
        try:
            if not display:
                display = _verified_etf(code, caller)
            if not display or not any(word.casefold() in display.casefold()
                                       for word in ETF_NAME_RULES[asset_id]):
                failed.append(f"{code}:fund_name_or_type_unverified")
                continue
            verified += 1
            last = (prior.get("rows") or [{}])[-1].get("date")
            begin = max(START, date.fromisoformat(last) - timedelta(days=2)) if last else START
            if begin > today:
                continue
            obj = caller("/api/fund/market/historical", {
                "thscode": code, "interval": "1d", "start": _date_ms(begin),
                "end": _date_ms(today + timedelta(days=1)) - 1
            })
            rows = []
            for item in obj.get("item", []):
                raw_ms = item.get("date_ms")
                value = hithink.num(item.get("close_price"))
                if raw_ms is None or value is None or value <= 0:
                    continue
                day = hithink.trading_date(raw_ms)
                if day < START.isoformat() or day > today.isoformat():
                    continue
                rows.append({"date": day, "value": value,
                             "turnover": hithink.num(item.get("turnover"))})
            if not rows and not prior.get("rows"):
                failed.append(f"{code}:no_verified_daily_bars")
                continue
            updated += int(write_series(
                asset_id, label, "listed_etf_proxy", "CNY", "hithink-finance",
                rows, symbol=code, extra={"verified_fund_name": display,
                "underlying_is_direct_quote": False,
                "price_adjustment": "forward"}))
        except (ValueError, requests.RequestException, hithink.ApiError) as exc:
            # No secrets, query strings or upstream response dumped into logs.
            failed.append(f"{code}:{type(exc).__name__}")
    return {"updated": updated, "verified": verified, "failed": failed}


def crude_sc(caller=None, today=None, now=None):
    """Verify identity then load domestic SC crude continuous daily bars.

    SC00.INE was returned by a real meta search on 2026-10-28. Its daily
    endpoint is still capability-gated: if unavailable, retain no fake data.
    """
    caller = caller or hithink.client_get
    today = closed_domestic_through(today, now)
    code = "SC00.INE"
    if today < START:
        return {"status": "no_current_bars", "code": code}
    try:
        identity = caller("/api/meta/tickers/search", {"q": code, "limit": 10})
        exact = [x for x in identity.get("item", [])
                 if x.get("thscode") == code and x.get("asset_type") == "futures"
                 and "原油" in (x.get("name") or "")]
        if len(exact) != 1:
            return {"status": "identity_unverified"}
        old_file = OUT / "sc_crude_continuous.json"
        prior = json.loads(old_file.read_text("utf-8")) if old_file.exists() else {}
        prior_rows = prior.get("rows") or []
        start_day = max(START, date.fromisoformat(prior_rows[-1]["date"]) - timedelta(days=3)) if prior_rows else START
        prices = caller("/api/futures/prices/daily", {
            "thscode": code,
            "time_period": "day_1",
            "start": _date_ms(start_day),
            "end": _date_ms(today + timedelta(days=1)) - 1,
        })
        rows = []
        for item in prices.get("item", []):
            time_ms = item.get("timestamp")
            value = hithink.num(item.get("close_price"))
            if time_ms is None or value is None or value <= 0:
                continue
            day = hithink.trading_date(time_ms)
            if START.isoformat() <= day <= today.isoformat():
                rows.append({"date": day, "value": value,
                             "turnover": hithink.num(item.get("turnover"))})
        if not rows:
            return {"status": "no_current_bars", "code": code}
        changed = write_series(
            "sc_crude_continuous", "国内SC原油连续（非WTI/Brent）",
            "domestic_futures_continuous", "CNY/barrel",
            "hithink-finance", rows, symbol=code,
            extra={"provider_roll_method": "unknown",
                   "do_not_use_roll_jumps_as_returns": True})
        return {"status": "verified_daily", "code": code,
                "observed_rows": len(rows), "file_changed": changed}
    except (ValueError, requests.RequestException, hithink.ApiError) as exc:
        return {"status": "unavailable", "reason": type(exc).__name__}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["treasury", "etf", "futures", "all"], default="all")
    args = parser.parse_args()
    done = {}
    if args.mode in ("treasury", "all"):
        done["treasury_files_changed"] = treasury()
    if args.mode in ("etf", "all"):
        if not os.getenv("HITHINK_FINANCE_API_KEY"):
            done["etf"] = "skipped: missing existing HITHINK_FINANCE_API_KEY"
        else:
            done["etf"] = etfs()
    if args.mode in ("futures", "all"):
        if not os.getenv("HITHINK_FINANCE_API_KEY"):
            done["sc_crude"] = "skipped: missing existing HITHINK_FINANCE_API_KEY"
        else:
            done["sc_crude"] = crude_sc()
    print(json.dumps(done, ensure_ascii=False))


if __name__ == "__main__":
    main()
