#!/usr/bin/env python3
"""AYRIKDESIGN CLOUD panel: static UI + read-only live data from OpenMausBot.

Runs on the same computer as OpenMausBot. Binds to 127.0.0.1 by default.
Never writes to the app data and never exposes secrets.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import time
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

HERE = Path(__file__).resolve().parent
APP_DIR = Path(os.environ.get("OPENMAUSBOT_HOME", Path.home() / ".openmausbot"))
TEAM = os.environ.get("PANEL_TEAM", "AYRIK CORE")
SNAPSHOT = HERE / "api" / "state.json"


def write_snapshot(payload: dict) -> None:
    """Save the same real payload as a static file for the published site."""
    try:
        SNAPSHOT.parent.mkdir(parents=True, exist_ok=True)
        tmp = SNAPSHOT.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, SNAPSHOT)
    except Exception:
        pass


def read_json(name: str, default):
    try:
        with open(APP_DIR / name, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return default


def ro_connect(name: str) -> sqlite3.Connection:
    path = (APP_DIR / name).resolve()
    uri = "file:" + path.as_posix() + "?mode=ro"
    con = sqlite3.connect(uri, uri=True, timeout=2)
    con.row_factory = sqlite3.Row
    return con


def clean(value, limit: int = 300) -> str:
    if value is None:
        return ""
    text = re.sub(r"\s+", " ", str(value)).strip()
    return text[:limit]


def iso(ms) -> str | None:
    try:
        return datetime.fromtimestamp(int(ms) / 1000, tz=timezone.utc).isoformat()
    except Exception:
        return None


def assignments_for(con, bot_ids):
    if not bot_ids:
        return []
    marks = ",".join("?" for _ in bot_ids)
    rows = con.execute(
        f"""select id, root_id, status, assignee_bot_id, assignee_thread_id,
                   created_at, finished_at, json
            from assignments
            where assignee_bot_id in ({marks})
            order by created_at desc limit 80""",
        list(bot_ids),
    ).fetchall()
    out = []
    for row in rows:
        try:
            data = json.loads(row["json"])
        except Exception:
            data = {}
        brief = data.get("brief")
        if isinstance(brief, dict):
            brief = brief.get("prompt") or brief.get("text") or json.dumps(brief, ensure_ascii=False)
        origin = data.get("origin") or {}
        quoted = origin.get("quote") if isinstance(origin, dict) else None
        title_text = clean(brief, 140)
        if not title_text or title_text.lower().startswith("your last run in this thread"):
            title_text = clean(quoted, 160) or title_text
        if title_text.startswith("<pasted-text"):
            title_text = re.sub(r"^<pasted-text[^>]*>\s*", "", title_text)
            title_text = re.sub(r"\s*</pasted-text>\s*$", "", title_text).strip()
            title_text = title_text[:140]
        result = data.get("result")
        if isinstance(result, dict):
            result = result.get("text") or json.dumps(result, ensure_ascii=False)
        out.append(
            {
                "id": row["id"],
                "status": row["status"],
                "assigneeBotId": row["assignee_bot_id"],
                "assigneeThreadId": row["assignee_thread_id"],
                "createdAt": iso(row["created_at"]),
                "finishedAt": iso(row["finished_at"]),
                "title": title_text,
                "originKind": origin.get("kind") if isinstance(origin, dict) else None,
                "result": clean(result, 600),
                "outcome": clean(data.get("outcome"), 60),
                "rework": bool(data.get("rework")),
            }
        )
    return out


def notifications_for(con, bot_ids):
    if not bot_ids:
        return []
    marks = ",".join("?" for _ in bot_ids)
    rows = con.execute(
        f"""select at, kind, bot_id, bot_name, thread_id, title, body
            from notification_log
            where bot_id in ({marks})
            order by at desc limit 40""",
        list(bot_ids),
    ).fetchall()
    return [
        {
            "at": iso(row["at"]),
            "kind": row["kind"],
            "botId": row["bot_id"],
            "botName": row["bot_name"],
            "threadId": row["thread_id"],
            "title": clean(row["title"], 140),
            "body": clean(row["body"], 700),
        }
        for row in rows
    ]


def memory_for(con, bot_ids):
    if not bot_ids:
        return {}
    marks = ",".join("?" for _ in bot_ids)
    rows = con.execute(
        f"""select bot_id, count(*) as files, coalesce(sum(bytes),0) as bytes,
                   max(mtime_ms) as updated
            from memory_files where bot_id in ({marks}) group by bot_id""",
        list(bot_ids),
    ).fetchall()
    return {
        row["bot_id"]: {
            "files": row["files"],
            "bytes": row["bytes"],
            "updatedAt": iso(row["updated"]),
        }
        for row in rows
    }


def threads_for(con, bot_ids):
    if not bot_ids:
        return []
    marks = ",".join("?" for _ in bot_ids)
    rows = con.execute(
        f"""select thread_id, owner_id, record from threads
            where owner_kind='bot' and owner_id in ({marks})
            order by order_at desc limit 60""",
        list(bot_ids),
    ).fetchall()
    out = []
    for row in rows:
        try:
            rec = json.loads(row["record"])
        except Exception:
            rec = {}
        out.append(
            {
                "threadId": row["thread_id"],
                "botId": row["owner_id"],
                "title": clean(rec.get("title"), 90) or "بدون عنوان",
                "updatedAt": iso(rec.get("updatedAt")),
                "unread": bool(rec.get("unread")),
                "routineRunId": rec.get("routineRunId"),
            }
        )
    return out


def build_state() -> dict:
    started = time.time()
    now_ms = int(time.time() * 1000)
    bots_raw = read_json("bots.json", [])
    routines_raw = read_json("routines.json", {}).get("routines", [])
    groups = read_json("groups.json", [])

    team = [b for b in bots_raw if b.get("section") == TEAM]
    bot_ids = [b.get("id") for b in team if b.get("id")]

    tasks, reports, memory, threads = [], [], {}, []
    notify = []
    db_errors = []

    try:
        con = ro_connect("runtime.db")
        tasks = assignments_for(con, bot_ids)
        con.close()
    except Exception as exc:
        db_errors.append(f"runtime.db: {clean(exc, 120)}")

    try:
        con = ro_connect("messages.db")
        reports = notifications_for(con, bot_ids)
        memory = memory_for(con, bot_ids)
        con.close()
    except Exception as exc:
        db_errors.append(f"messages.db: {clean(exc, 120)}")

    try:
        con = ro_connect("registry.db")
        threads = threads_for(con, bot_ids)
        con.close()
    except Exception as exc:
        db_errors.append(f"registry.db: {clean(exc, 120)}")

    # Tasks that share the same raw brief text are hard to tell apart in the panel;
    # when that happens, show the thread's own title instead.
    thread_titles = {
        t["threadId"]: t["title"]
        for t in threads
        if t.get("title") and t["title"] not in ("بدون عنوان", "New thread")
    }
    for task in tasks:
        # The thread title is the readable name of the job; the brief is often
        # the same long instruction repeated across agents.
        better = thread_titles.get(task["assigneeThreadId"])
        if better:
            task["title"] = better

    now_ms = time.time() * 1000
    agents = []
    for bot in team:
        bid = bot.get("id")
        mine = [t for t in tasks if t["assigneeBotId"] == bid]
        running = [t for t in mine if t["status"] == "running"]
        failed = [t for t in mine if t["status"] == "failed"]
        done = [t for t in mine if t["status"] == "completed"]
        latest = mine[0] if mine else None
        latest_failed = bool(latest and latest["status"] == "failed")
        recent_fail = latest_failed and bool(
            latest["finishedAt"]
            and (now_ms - datetime.fromisoformat(latest["finishedAt"]).timestamp() * 1000) < 86400000
        )
        if running:
            status = "active"
        elif recent_fail:
            status = "error"
        elif latest:
            status = "ready"
        else:
            status = "idle"
        my_threads = [t for t in threads if t["botId"] == bid]
        mem = memory.get(bid, {"files": 0, "bytes": 0, "updatedAt": None})
        agents.append(
            {
                "id": bid,
                "name": bot.get("name"),
                "title": bot.get("title"),
                "description": bot.get("description"),
                "department": bot.get("section"),
                "model": (bot.get("modelSelection") or {}).get("model"),
                "engine": (bot.get("modelSelection") or {}).get("instanceId"),
                "color": bot.get("color"),
                "unread": bool(bot.get("unread")),
                "createdAt": iso(bot.get("createdAt")),
                "status": status,
                "openTasks": len(running),
                "doneTasks": len(done),
                "failedTasks": len(failed),
                "tasksTotal": len(mine),
                "threadCount": len(my_threads),
                "lastActivity": my_threads[0]["updatedAt"] if my_threads else None,
                "currentTask": running[0]["title"] if running else None,
                "memoryFiles": mem["files"],
                "memoryBytes": mem["bytes"],
                "memoryUpdatedAt": mem["updatedAt"],
                "connected": True,
            }
        )

    routine_rows = []
    for r in routines_raw if isinstance(routines_raw, list) else []:
        if r.get("botId") in bot_ids or r.get("section") == TEAM:
            routine_rows.append(
                {
                    "id": r.get("id"),
                    "name": clean(r.get("name"), 90),
                    "enabled": r.get("enabled", True),
                    "nextRunAt": r.get("nextRunAt") or r.get("nextRun"),
                    "botId": r.get("botId"),
                }
            )

    open_tasks = [t for t in tasks if t["status"] == "running"]
    recent_reports = reports[:]
    day_ago = now_ms - 86400000
    failed_24h = [
        t for t in tasks
        if t["status"] == "failed" and t["finishedAt"]
        and datetime.fromisoformat(t["finishedAt"]).timestamp() * 1000 >= day_ago
    ]

    # Real connection states (no secrets). Telegram/Instagram require tokens not present in this workspace.
    tg_conf = APP_DIR / "telegram.json"
    ig_conf = APP_DIR / "instagram.json"
    connections = [
        {"id":"mausbot","name":"MausBot (local)","status":"connected" if not db_errors else "error","detail":"read-only local data","real":True},
        {"id":"telegram","name":"Telegram","status":"connected" if tg_conf.exists() else "not_connected","detail":"token required (not configured)" if not tg_conf.exists() else "config present","real":tg_conf.exists()},
        {"id":"instagram","name":"Instagram @ayri.kdesign08","status":"connected" if ig_conf.exists() else "not_connected","detail":"after Telegram; official API/login required" if not ig_conf.exists() else "config present","real":ig_conf.exists()},
        {"id":"cloudflare","name":"Cloudflare Pages/Access","status":"not_connected","detail":"deploy/access needs AYRIK permission","real":False},
        {"id":"oracle","name":"Oracle VPS","status":"not_connected","detail":"VPS not created yet","real":False},
    ]
    return {
        "ok": True,
        "source": "openmausbot",
        "team": TEAM,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "latencyMs": round((time.time() - started) * 1000, 1),
        "agents": agents,
        "tasks": tasks,
        "reports": recent_reports,
        "threads": threads,
        "routines": routine_rows,
        "connections": connections,
        "groups": [g.get("name") for g in groups] if isinstance(groups, list) else [],
        "totals": {
            "agents": len(agents),
            "activeAgents": sum(1 for a in agents if a["status"] == "active"),
            "openTasks": len(open_tasks),
            "failed24h": len(failed_24h),
            "reports24h": sum(
                1 for r in reports
                if r.get("at") and datetime.fromisoformat(r["at"]).timestamp() * 1000 >= day_ago
            )
            + sum(
                1 for t in tasks
                if t.get("finishedAt")
                and t["status"] in ("completed", "failed")
                and datetime.fromisoformat(t["finishedAt"]).timestamp() * 1000 >= day_ago
            ),
            "memoryFiles": sum(a["memoryFiles"] for a in agents),
        },
        "health": {
            "databases": not db_errors,
            "errors": db_errors,
        },
    }


class Handler(SimpleHTTPRequestHandler):
    server_version = "AYRIKDESIGN-CLOUD/0.3"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(HERE), **kwargs)

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/state":
            try:
                payload_obj = build_state()
                write_snapshot(payload_obj)
                payload = json.dumps(payload_obj, ensure_ascii=False).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
            except Exception as exc:
                payload = json.dumps(
                    {"ok": False, "error": clean(exc, 200)}, ensure_ascii=False
                ).encode("utf-8")
                self.send_response(503)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
            return
        if path == "/api/health":
            payload = b'{"ok":true}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        return super().do_GET()

    def translate_path(self, path):
        raw = unquote(urlparse(path).path)
        if raw in ("", "/"):
            raw = "/index.html"
        norm = raw.replace("\\", "/").lstrip("/")
        if norm.startswith("..") or "/../" in norm:
            return str(HERE / "__not_found__")
        candidate = (HERE / norm).resolve()
        if HERE not in candidate.parents and candidate != HERE:
            return str(HERE / "__not_found__")
        return str(candidate)

    def log_message(self, fmt, *args):
        print("[%s] %s" % (time.strftime("%H:%M:%S"), fmt % args))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument(
        "--snapshot",
        action="store_true",
        help="Read the real state once, write api/state.json for the published site, then exit.",
    )
    args = parser.parse_args()
    if args.snapshot:
        state = build_state()
        write_snapshot(state)
        print(f"Snapshot written: {SNAPSHOT} ({len(state.get('agents', []))} agents)")
        return
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"AYRIKDESIGN CLOUD panel on http://{args.host}:{args.port}")
    print(f"OpenMausBot data: {APP_DIR}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
