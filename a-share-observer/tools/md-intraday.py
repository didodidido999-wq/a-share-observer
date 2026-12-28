#!/usr/bin/env python3
"""Publish just one archived Dot snapshot. Dry run unless --publish is set.
MD_ADMIN must be injected by the private job runner. Never pass secrets on argv.
"""
import argparse
import datetime as dt
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

ROOT = "https://www.aniu999.com/api/md/admin/intraday"
CN = dt.timezone(dt.timedelta(hours=8))
SLOTS = ("09:45", "10:00", "10:15", "10:30", "10:45", "11:00", "11:15", "11:30", "13:15", "13:30", "13:45", "14:00", "14:15", "14:30", "14:40", "14:45")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def request(method, token, body=None, digest=None):
    require(method in ("GET", "PUT"), "method")
    require(re.fullmatch(r"[A-Za-z0-9_-]{64,256}", token), "MD_ADMIN missing or invalid")
    conf = ('url = "' + ROOT + '"\nheader = "Authorization: Bearer ' + token +
            '"\nheader = "Accept: application/json"\nheader = "Cache-Control: no-store"\n')
    args = ["curl", "-q", "--silent", "--show-error", "--proto", "=https", "--max-redirs", "0",
            "--connect-timeout", "6", "--max-time", "30", "--max-filesize", "262144",
            "--config", "-", "--request", method, "--write-out", "\n%{http_code}"]
    with tempfile.TemporaryDirectory(prefix="md-private-") as d:
        if body is not None:
            require(hashlib.sha256(body).hexdigest() == digest, "bad gzip digest")
            f = Path(d) / "snapshot.bin"
            f.write_bytes(body)
            args += ["--data-binary", "@" + str(f)]
            conf += ('header = "Content-Type: application/octet-stream"\n'
                     'header = "X-Content-SHA256: ' + digest + '"\n')
        child = dict(os.environ)
        child.pop("MD_ADMIN", None)
        r = subprocess.run(args, input=conf.encode(), capture_output=True, env=child, timeout=35)
        raw, _, status = r.stdout.rpartition(b"\n")
        if r.returncode or status in (b"408", b"425", b"429", b"500", b"502", b"503", b"504"):
            raise TimeoutError("transient")
        require(status == b"200", "HTTP " + (status.decode() if status.isdigit() else "error"))
        result = json.loads(raw)
        require(result.get("ok") is True, "response not accepted")
        return result


def inspect(path):
    require(24 <= path.stat().st_size <= 524288, "size")
    blob = path.read_bytes()
    with gzip.GzipFile(fileobj=io.BytesIO(blob)) as f:
        raw = f.read(4000001)
    require(len(raw) <= 4000000, "inflated size")
    q = json.loads(raw)
    require(q["schema"] == 1 and q["kind"] == "intraday_snapshot" and q["ready"] is True and
            q["scheduled_slot"] in SLOTS and q["source"] == "Tencent Finance qt.gtimg.cn", "not ready")
    n = q["expected"]
    statuses = q["statuses"]
    require(4500 <= n <= 6500 and len(q["rows"]) == q["received"] >= .99*n and
            statuses.get("fresh", 0)+statuses.get("no_trade_observed", 0) >= .97*n, "coverage")
    start = dt.datetime.fromisoformat(q["capture_started"])
    end = dt.datetime.fromisoformat(q["capture_finished"])
    slot = dt.datetime.fromisoformat(q["date"]+"T"+q["scheduled_slot"]+":00+08:00")
    require(slot <= start <= slot+dt.timedelta(minutes=15) and start <= end <= slot+dt.timedelta(minutes=20)
            and slot.weekday() < 5 and q["date"] > q["formal_baseline"], "timing")
    key = q["date"]+"-"+q["scheduled_slot"].replace(":", "")
    return q, blob, hashlib.sha256(blob).hexdigest(), key


def publish(q, blob, sha, key):
    token = os.environ.get("MD_ADMIN", "")
    # One PUT on the hot path. If its acknowledgement was lost, check the ledger before retrying.
    sent = False
    for attempt in range(3):
        try:
            if sent:
                probe = request("GET", token)
                prior = next((r for r in probe["slots"] if r["id"] == key), None)
                if prior:
                    require(prior["sha"] == sha, "slot conflict")
                    return prior, True
            sent = True
            receipt = request("PUT", token, blob, sha)
            item = receipt["item"]
            require(item["sha"] == sha and item["id"] == key and item["size"] == len(blob) and
                    item["received"] == q["received"] and item["counts"] == q["statuses"] and
                    item["end"] == q["capture_finished"], "receipt mismatch")
            return item, receipt["unchanged"]
        except (TimeoutError, subprocess.TimeoutExpired):
            if attempt >= 2:
                raise ValueError("GET admin/intraday to reconcile before retry")
            time.sleep(1.5 * (attempt+1))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("archive", type=Path)
    p.add_argument("--publish", action="store_true")
    a = p.parse_args()
    q, blob, sha, key = inspect(a.archive)
    result = dict(id=key, received=q["received"], statuses=q["statuses"], bytes=len(blob),
                  sha256=sha, capture_finished=q["capture_finished"], published=False)
    if a.publish:
        item, duplicate = publish(q, blob, sha, key)
        result.update(published=True, duplicate=duplicate, ledger=item["committed"],
                      verified_at=dt.datetime.now(CN).isoformat(timespec="seconds"))
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # No tracebacks, response bodies, headers or input rows in operational logs.
        sys.exit("Intraday publish stopped: "+(str(exc) if type(exc) is ValueError else type(exc).__name__))
