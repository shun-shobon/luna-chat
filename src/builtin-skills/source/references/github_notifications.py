#!/usr/bin/env python3
"""GitHubの新しい通知を1行1JSONで書き出して終わる。sources.toml に interval_seconds = 60 で登録する。"""

import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

STATE_PATH = Path(os.environ["LUNA_HOME"]) / "state" / "sources" / "github.json"
API = "https://api.github.com"
TIMEOUT_SECONDS = 30
BODY_LENGTH = 4000
PAGE_SIZE = 50


def request(url: str, token: str, headers: dict[str, str] | None = None):
    return urllib.request.urlopen(
        urllib.request.Request(
            url,
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {token}",
                "User-Agent": "luna-source",
                **(headers or {}),
            },
        ),
        timeout=TIMEOUT_SECONDS,
    )


def save(state: dict) -> None:
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    temporary = STATE_PATH.with_suffix(".tmp")
    temporary.write_text(json.dumps(state))
    temporary.replace(STATE_PATH)


def describe(notification: dict, token: str) -> dict:
    """最新のコメントを読む。なければIssueやPR自体を読む。CIの結果のようにどちらもない通知もある。"""
    subject = notification["subject"]
    url = subject.get("latest_comment_url") or subject.get("url")
    if url is None:
        return {}
    try:
        with request(url, token) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        # 消されたコメントや読めないリポジトリがあっても、通知そのものは届ける。
        if error.code in (403, 404, 410):
            return {}
        raise


def main() -> int:
    token = subprocess.run(
        ["gh", "auth", "token"], check=True, capture_output=True, text=True, timeout=TIMEOUT_SECONDS
    ).stdout.strip()

    if not STATE_PATH.exists():
        # 最初の実行では今を起点にし、過去の通知は知らせない。
        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        save({"since": now, "seen": []})
        return 0

    state = json.loads(STATE_PATH.read_text())
    query = urllib.parse.urlencode({"all": "true", "since": state["since"], "per_page": PAGE_SIZE})
    headers = {}
    if "last_modified" in state:
        headers["If-Modified-Since"] = state["last_modified"]
    try:
        with request(f"{API}/notifications?{query}", token, headers) as response:
            last_modified = response.headers.get("Last-Modified")
            page = json.load(response)
    except urllib.error.HTTPError as error:
        if error.code == 304:
            return 0
        raise

    # 新しい順に返るため、止まっていた間に溜まった古い通知は次のページにある。
    notifications = [*page]
    number_of_pages = 1
    while len(page) == PAGE_SIZE:
        number_of_pages += 1
        with request(f"{API}/notifications?{query}&page={number_of_pages}", token) as response:
            page = json.load(response)
        notifications.extend(page)

    for notification in sorted(notifications, key=lambda item: item["updated_at"]):
        updated_at = notification["updated_at"]
        # 同じ時刻に更新された別の通知を落とさないよう、その時刻に知らせたものを覚えておく。
        if updated_at < state["since"]:
            continue
        if updated_at == state["since"] and notification["id"] in state["seen"]:
            continue

        latest = describe(notification, token)
        subject = notification["subject"]
        repository = notification["repository"]["full_name"]
        number = (subject.get("url") or "").rsplit("/", 1)[-1]
        event = {
            "event": "notification",
            "subject": f"{repository}#{number}" if number else f"{repository} {subject['title']}",
            "occurred_at": updated_at,
            "fields": {
                "repository": repository,
                "reason": notification["reason"],
                "subject_type": subject["type"],
                "author": (latest.get("user") or {}).get("login"),
            },
            "detail": {
                "title": subject["title"],
                "url": latest.get("html_url") or notification["repository"]["html_url"],
                "body": (latest.get("body") or "")[:BODY_LENGTH],
            },
        }
        print(json.dumps(event, ensure_ascii=False), flush=True)

        # 書き出してから記録する。逆だと、間で止まった時に出来事を失う。
        seen = state["seen"] if updated_at == state["since"] else []
        state.update({"since": updated_at, "seen": [*seen, notification["id"]]})
        save(state)

    if last_modified is not None:
        save({**state, "last_modified": last_modified})
    return 0


if __name__ == "__main__":
    sys.exit(main())
