"""Switchboard auto-context for Hermes.

Runs the same `switchboard hook` command Claude Code and Codex run, using the node and
cli.js Hermes already launches the Switchboard MCP server with (mcp_servers.switchboard in
config.yaml), so there is one source of truth for where Switchboard lives.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

TIMEOUT_START = 8
TIMEOUT_PROMPT = 5


def _hermes_home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")


def _command():
    """(argv, env) for `switchboard hook hermes`, or None when Switchboard is not set up."""
    try:
        import yaml  # Hermes ships PyYAML

        cfg = yaml.safe_load((_hermes_home() / "config.yaml").read_text()) or {}
        sb = (cfg.get("mcp_servers") or {}).get("switchboard") or {}
        cmd, args = sb.get("command"), list(sb.get("args") or [])
        if not cmd or not args:
            return None
        argv = [cmd] + [a for a in args if a != "mcp"] + ["hook", "hermes", "--format", "text"]
        env = dict(os.environ)
        env.update({k: str(v) for k, v in (sb.get("env") or {}).items()})
        return argv, env
    except Exception:
        return None


def _run(event: str, payload: dict, timeout: int) -> str:
    c = _command()
    if not c:
        return ""
    argv, env = c
    try:
        r = subprocess.run(
            argv,
            input=json.dumps({"hook_event_name": event, **payload}),
            capture_output=True,
            text=True,
            timeout=timeout,
            env=env,
            shell=False,
        )
        return r.stdout.strip() if r.returncode == 0 else ""
    except Exception:
        return ""


def _text(msg) -> str:
    if isinstance(msg, str):
        return msg
    if isinstance(msg, list):
        return "\n".join(p.get("text", "") for p in msg if isinstance(p, dict) and isinstance(p.get("text"), str))
    return ""


def _pre_llm_call(session_id: str = "", user_message=None, is_first_turn: bool = False, platform: str = "", **kwargs):
    del kwargs
    sid = str(session_id or "")
    if sid.startswith("cron_") or platform == "cron":
        return None
    event = "SessionStart" if is_first_turn else "UserPromptSubmit"
    text = _run(
        event,
        {"session_id": sid, "cwd": os.getcwd(), "prompt": _text(user_message)},
        TIMEOUT_START if is_first_turn else TIMEOUT_PROMPT,
    )
    return {"context": text} if text else None


def _background(payload: dict) -> None:
    """Run the hook detached so the turn never waits on it."""
    c = _command()
    if not c:
        return
    argv, env = c
    try:
        p = subprocess.Popen(
            argv,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env=env,
            shell=False,
            start_new_session=True,
            text=True,
        )
        p.stdin.write(json.dumps(payload))
        p.stdin.close()
    except Exception:
        pass


def _post_llm_call(session_id: str = "", assistant_response=None, platform: str = "", **kwargs):
    """Once per turn with the final reply: a closing question to Tyler becomes a Switchboard Inbox card."""
    del kwargs
    sid = str(session_id or "")
    reply = _text(assistant_response)
    if not sid or not reply or sid.startswith("cron_") or platform == "cron":
        return None
    _background({"hook_event_name": "Stop", "session_id": sid, "cwd": os.getcwd(), "last_assistant_message": reply})
    return None


def _on_session_end(session_id: str = "", **kwargs):
    """Hermes fires this after every turn, so capture in the background and never block the turn."""
    del kwargs
    if session_id:
        _background({"hook_event_name": "SessionEnd", "session_id": str(session_id)})
    return None


def register(ctx) -> None:
    ctx.register_hook("pre_llm_call", _pre_llm_call)
    ctx.register_hook("post_llm_call", _post_llm_call)
    ctx.register_hook("on_session_end", _on_session_end)
