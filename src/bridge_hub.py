"""
Cautio Fleet Command — Cross-Profile Chrome Bridge Hub
Allows separate Chrome profiles (e.g., Profile 1 with CRM, Profile 2 with WhatsApp Web)
to connect independently to http://127.0.0.1:8765 and execute tasks seamlessly.
"""

import threading
import time
import uuid
from collections import deque


class BridgeHub:
    """Thread-safe long-poll task broker for Chrome extension instances across profiles."""

    def __init__(self):
        self._cond = threading.Condition()
        self._peers: dict[str, dict] = {}
        self._queues: dict[str, deque] = {"crm": deque(), "whatsapp": deque()}
        self._waiters: dict[str, dict] = {}

    def _prune_stale_locked(self):
        cutoff = time.time() - 120.0
        stale = [pid for pid, info in self._peers.items() if info.get("last_seen", 0) < cutoff]
        for pid in stale:
            self._peers.pop(pid, None)

    def peer_status(self, role: str) -> dict:
        with self._cond:
            self._prune_stale_locked()
            for info in self._peers.values():
                if info.get(role):
                    return {
                        "connected": True,
                        "via": "chrome-bridge-hub",
                        "user": info.get("crm_user") if role == "crm" else None,
                        "state": info.get("wa_state") if role == "whatsapp" else "connected",
                    }
            return {"connected": False}

    def poll(self, peer_id: str, has_crm: bool, has_wa: bool, crm_user=None, wa_state: str = "", wait_seconds: float = 10.0) -> dict | None:
        with self._cond:
            self._peers[peer_id] = {
                "last_seen": time.time(),
                "crm": bool(has_crm),
                "whatsapp": bool(has_wa),
                "crm_user": crm_user,
                "wa_state": wa_state,
            }
            self._prune_stale_locked()

            def _pop_matching():
                if has_crm and self._queues["crm"]:
                    return self._queues["crm"].popleft()
                if has_wa and self._queues["whatsapp"]:
                    return self._queues["whatsapp"].popleft()
                return None

            task = _pop_matching()
            if task is not None:
                return task

            deadline = time.time() + wait_seconds
            while True:
                remaining = deadline - time.time()
                if remaining <= 0:
                    return None
                self._cond.wait(timeout=remaining)
                self._peers[peer_id]["last_seen"] = time.time()
                task = _pop_matching()
                if task is not None:
                    return task

    def enqueue_and_wait(self, role: str, payload: dict, timeout: float = 35.0) -> dict:
        task_id = f"br_{uuid.uuid4().hex[:12]}"
        ev = threading.Event()
        holder: dict = {}
        task = {"id": task_id, "role": role, **payload}

        with self._cond:
            self._waiters[task_id] = {"event": ev, "holder": holder}
            self._queues[role].append(task)
            self._cond.notify_all()

        ok = ev.wait(timeout=timeout)
        with self._cond:
            self._waiters.pop(task_id, None)
            if not ok:
                # Clean from queue if unpicked
                picked = not any(t["id"] == task_id for t in self._queues[role])
                self._queues[role] = deque(t for t in self._queues[role] if t["id"] != task_id)
                return {"ok": False, "sendAttempted": picked and role == "whatsapp" and payload.get("action") in ("send", "confirm"),
                        "error": f"Chrome {role} bridge timed out. Verify before retrying."}
        return holder.get("result", {"ok": False, "error": "Empty bridge reply"})

    def submit_reply(self, task_id: str, result: dict, peer_id: str = "") -> bool:
        with self._cond:
            now = time.time()
            if peer_id and peer_id in self._peers:
                self._peers[peer_id]["last_seen"] = now
            elif not peer_id:
                for info in self._peers.values():
                    if info.get("whatsapp") or info.get("crm"):
                        info["last_seen"] = now
            w = self._waiters.get(task_id)
            if not w:
                return False
            w["holder"]["result"] = result
            w["event"].set()
            return True


bridge_hub = BridgeHub()
