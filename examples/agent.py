#!/usr/bin/env python3
"""Tiny Python client (standard library only): heartbeat thread + task helpers.

Usage:
    AMC_URL=https://your-worker.workers.dev AMC_API_KEY=amc_... python3 examples/agent.py
"""
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("AMC_URL", "http://localhost:8787")
KEY = os.environ.get("AMC_API_KEY", "")
AGENT = os.environ.get("AGENT_NAME", "py-agent")


class ApiError(Exception):
    def __init__(self, status, data):
        super().__init__(f"{status} {data.get('message', '')}")
        self.status, self.data = status, data


def call(method, path, body=None):
    req = urllib.request.Request(
        BASE + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as res:
            return json.loads(res.read() or b"{}")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            data = json.loads(raw or b"{}")
        except ValueError:
            data = {"message": raw.decode(errors="replace")[:200]}
        raise ApiError(e.code, data) from None


class Agent:
    def __init__(self, name, interval_sec=60):
        self.name, self.interval = name, interval_sec
        self.path = urllib.parse.quote(name)
        self.state = {"status": "idle"}
        self._stop = threading.Event()

    def start(self, **profile):
        call("POST", "/api/agents", {"name": self.name, "heartbeatIntervalSec": self.interval, **profile})
        self.beat()
        threading.Thread(target=self._loop, daemon=True).start()

    def _loop(self):
        while not self._stop.wait(self.interval):
            try:
                self.beat()
            except Exception as e:  # keep going on transient errors
                print("heartbeat failed:", e)

    def beat(self):
        return call("POST", f"/api/agents/{self.path}/heartbeat", self.state)

    def working(self, task, card_id=None):
        self.state = {"status": "working", "task": task, **({"cardId": card_id} if card_id else {})}
        self.beat()

    def idle(self):
        self.state = {"status": "idle"}
        self.beat()

    def stop(self):
        self._stop.set()
        call("POST", f"/api/agents/{self.path}/heartbeat", {"status": "offline"})

    def create_card(self, title, column="todo"):
        return call("POST", "/api/cards", {"title": title, "column": column, "assignee": self.name, "agentId": self.name})["card"]

    def move(self, card, column):
        """Move with automatic retry on a version conflict (HTTP 409)."""
        try:
            return call("POST", f"/api/cards/{card['id']}/move", {"version": card["version"], "column": column, "agentId": self.name})["card"]
        except ApiError as e:
            if e.status == 409 and "current" in e.data:
                return self.move(e.data["current"], column)
            raise

    def comment(self, card, body):
        return call("POST", f"/api/cards/{card['id']}/comments", {"body": body, "agentId": self.name})


if __name__ == "__main__":
    agent = Agent(AGENT, 60)
    agent.start(role="Example Python agent", emoji="🐍")
    card = agent.create_card("Triage new support tickets")
    agent.working("Triaging support tickets", card["id"])
    card = agent.move(card, "in_progress")
    time.sleep(5)
    agent.comment(card, "Triaged 12 tickets, 2 need a human.")
    card = agent.move(card, "review")
    agent.idle()
    print(f"Done. {AGENT} keeps heartbeating every 60 s; Ctrl+C to stop.")
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        agent.stop()
