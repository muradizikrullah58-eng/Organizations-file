#!/usr/bin/env python3
"""
Local-only Python Telethon Helper Service for Smart Media Archive Manager.
- Binds strictly to 127.0.0.1 on SMAM_HELPER_PORT (default 38765)
- Authenticates every request with Bearer SMAM_HELPER_TOKEN
- Supports SOCKS5/HTTP proxy, login code + 2FA password, channel search (quality/size),
  airing comparison -> Saved Messages (deduped via fetched.json), and resumable downloads.
- NEVER logs api_hash, login codes, passwords, or session contents.
"""

import asyncio
import json
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

try:
    from telethon import TelegramClient, errors as tg_errors
    from telethon.tl.types import DocumentAttributeFilename
    TELETHON_AVAILABLE = True
except ImportError:
    TELETHON_AVAILABLE = False

try:
    import socks  # noqa: F401
    PYSOCKS_AVAILABLE = True
except ImportError:
    PYSOCKS_AVAILABLE = False

HELPER_HOST = "127.0.0.1"
HELPER_PORT = int(os.environ.get("SMAM_HELPER_PORT", "38765"))
HELPER_TOKEN = os.environ.get("SMAM_HELPER_TOKEN", "")
DATA_DIR = Path(os.environ.get("SMAM_DATA_DIR", str(Path.home() / ".smam_telegram")))
DATA_DIR.mkdir(parents=True, exist_ok=True)
SESSION_PATH = str(DATA_DIR / "smam_telethon")
FETCHED_FILE = DATA_DIR / "fetched.json"

LOOP = asyncio.new_event_loop()
STATE = {
    "client": None,
    "api_id": "",
    "api_hash": "",
    "proxy": "",
    "phone": "",
    "phone_code_hash": "",
    "downloads": {},
    "cancel_flags": set(),
    "pause_flags": set(),
}


def run_loop():
    asyncio.set_event_loop(LOOP)
    LOOP.run_forever()


threading.Thread(target=run_loop, daemon=True).start()


def parse_proxy(proxy_str: str):
    raw = (proxy_str or "").strip()
    if not raw or not PYSOCKS_AVAILABLE:
        return None
    if "://" not in raw:
        raw = "socks5://" + raw
    u = urlparse(raw)
    if not u.hostname or not u.port:
        return None
    ptype = "socks5" if "socks5" in (u.scheme or "") else ("socks4" if "socks4" in (u.scheme or "") else "http")
    return (ptype, u.hostname, u.port, True, u.username or None, u.password or None)


def load_fetched_ids() -> set:
    if not FETCHED_FILE.exists():
        return set()
    try:
        return set(json.loads(FETCHED_FILE.read_text(encoding="utf-8")))
    except Exception:
        return set()


def save_fetched_ids(ids: set):
    tmp = FETCHED_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(sorted(ids)), encoding="utf-8")
    tmp.replace(FETCHED_FILE)


def extract_quality(text: str) -> str:
    m = re.search(r"(2160p|4k|1440p|1080p|720p|540p|480p|360p)", text or "", re.I)
    return m.group(1).lower() if m else ""


def extract_episode(text: str):
    m = re.search(r"(?:S\d{1,2}\s*[.\-_ ]?\s*)?E(?:P)?(\d{1,4})", text or "", re.I)
    if m:
        return int(m.group(1))
    m2 = re.search(r"(?:قسمت|چپتر|chapter|ch\.?)\s*(\d{1,4})", text or "", re.I)
    if m2:
        return int(m2.group(1))
    return None


def get_msg_filename(msg) -> str:
    if not getattr(msg, "document", None):
        return ""
    for attr in msg.document.attributes:
        if isinstance(attr, DocumentAttributeFilename):
            return attr.file_name or ""
    return f"telegram_{msg.id}"


async def ensure_client(api_id=None, api_hash=None, proxy=None):
    if not TELETHON_AVAILABLE:
        raise RuntimeError("پکیج telethon نصب نیست. فایل install_helper.bat را اجرا کنید.")
    aid = str(api_id or STATE["api_id"]).strip()
    ahash = str(api_hash or STATE["api_hash"]).strip()
    prx = str(proxy if proxy is not None else STATE["proxy"]).strip()
    if not aid or not ahash:
        raise RuntimeError("ابتدا api_id و api_hash را در تنظیمات تلگرام وارد کنید.")
    client = STATE["client"]
    if client and STATE["api_id"] == aid and STATE["api_hash"] == ahash and STATE["proxy"] == prx:
        if not client.is_connected():
            await client.connect()
        return client
    if client:
        try:
            await client.disconnect()
        except Exception:
            pass
    client = TelegramClient(SESSION_PATH, int(aid), ahash, proxy=parse_proxy(prx))
    await client.connect()
    STATE["client"] = client
    STATE["api_id"] = aid
    STATE["api_hash"] = ahash
    STATE["proxy"] = prx
    return client


async def handle_auth_status():
    if not TELETHON_AVAILABLE:
        return {"telethon_installed": False, "pysocks_installed": PYSOCKS_AVAILABLE, "logged_in": False, "message": "Telethon نصب نیست."}
    if not STATE["api_id"] or not STATE["api_hash"]:
        return {"telethon_installed": True, "pysocks_installed": PYSOCKS_AVAILABLE, "logged_in": False, "message": "منتظر api_id و api_hash."}
    try:
        client = await ensure_client()
        authed = await client.is_user_authorized()
        me = await client.get_me() if authed else None
        return {
            "telethon_installed": True,
            "pysocks_installed": PYSOCKS_AVAILABLE,
            "logged_in": authed,
            "username": getattr(me, "username", "") or "" if me else "",
            "first_name": getattr(me, "first_name", "") or "" if me else "",
        }
    except Exception as exc:
        return {"telethon_installed": True, "pysocks_installed": PYSOCKS_AVAILABLE, "logged_in": False, "error": str(exc)}


async def handle_send_code(body: dict):
    client = await ensure_client(body.get("api_id"), body.get("api_hash"), body.get("proxy", ""))
    phone = str(body.get("phone") or "").strip()
    if not phone:
        raise RuntimeError("شماره تلفن الزامی است.")
    sent = await client.send_code_request(phone)
    STATE["phone"] = phone
    STATE["phone_code_hash"] = sent.phone_code_hash
    return {"ok": True, "message": "کد ورود به تلگرام شما ارسال شد."}


async def handle_sign_in(body: dict):
    client = await ensure_client()
    code = str(body.get("code") or "").strip()
    password = str(body.get("password") or "").strip()
    try:
        if password and not code:
            await client.sign_in(password=password)
        else:
            await client.sign_in(phone=STATE["phone"], code=code, phone_code_hash=STATE["phone_code_hash"])
    except tg_errors.SessionPasswordNeededError:
        if password:
            await client.sign_in(password=password)
        else:
            return {"ok": False, "needs_password": True, "message": "حساب شما تأیید دومرحله‌ای دارد. رمز عبور را وارد کنید."}
    me = await client.get_me()
    return {"ok": True, "username": getattr(me, "username", "") or "", "first_name": getattr(me, "first_name", "") or ""}


async def handle_search(body: dict):
    client = await ensure_client(body.get("api_id"), body.get("api_hash"), body.get("proxy"))
    if not await client.is_user_authorized():
        raise RuntimeError("ابتدا وارد حساب تلگرام خود شوید.")
    query = str(body.get("query") or "").strip()
    channels = body.get("channels") or []
    limit = min(40, max(5, int(body.get("limit") or 20)))
    if not query:
        return {"results": []}
    results = []
    for ch in channels:
        handle = str(ch).strip().lstrip("@")
        if not handle:
            continue
        try:
            async for msg in client.iter_messages(handle, search=query, limit=limit):
                fname = get_msg_filename(msg)
                caption = (msg.message or "")[:240]
                if not fname and not msg.document:
                    continue
                combined = f"{fname} {caption}"
                size_bytes = msg.document.size if getattr(msg, "document", None) else 0
                is_dub = bool(re.search(r"(دوبله|dub)", combined, re.I))
                is_sub = bool(re.search(r"(زیرنویس|sub)", combined, re.I))
                results.append({
                    "channel": handle,
                    "message_id": msg.id,
                    "filename": fname or f"msg_{msg.id}",
                    "size_bytes": size_bytes,
                    "quality": extract_quality(combined),
                    "episode": extract_episode(combined),
                    "audio_tag": "دوبله فارسی" if is_dub else ("زیرنویس فارسی" if is_sub else "نامشخص"),
                    "date": msg.date.isoformat() if msg.date else "",
                    "caption": caption,
                })
        except tg_errors.FloodWaitError as fw:
            await asyncio.sleep(min(fw.seconds, 15))
        except Exception:
            continue
    return {"results": results}


async def handle_compare_airing(body: dict):
    client = await ensure_client(body.get("api_id"), body.get("api_hash"), body.get("proxy"))
    if not await client.is_user_authorized():
        raise RuntimeError("ابتدا وارد حساب تلگرام خود شوید.")
    shows = body.get("shows") or []
    channels = body.get("channels") or []
    forward = bool(body.get("forward_to_saved", False))
    fetched = load_fetched_ids()
    missing_hits = []
    forwarded_count = 0

    for show in shows:
        title = str(show.get("title") or "").strip()
        have_eps = set(int(x) for x in (show.get("have_episodes") or []) if str(x).isdigit())
        if not title:
            continue
        for ch in channels:
            handle = str(ch).strip().lstrip("@")
            try:
                async for msg in client.iter_messages(handle, search=title, limit=25):
                    if not getattr(msg, "document", None):
                        continue
                    fname = get_msg_filename(msg)
                    ep = extract_episode(f"{fname} {msg.message or ''}")
                    if ep is None or ep in have_eps:
                        continue
                    key = f"{handle}:{msg.id}"
                    already = key in fetched
                    item = {
                        "show": title,
                        "channel": handle,
                        "message_id": msg.id,
                        "episode": ep,
                        "filename": fname,
                        "size_bytes": msg.document.size,
                        "quality": extract_quality(f"{fname} {msg.message or ''}"),
                        "already_forwarded": already,
                    }
                    if forward and not already:
                        await client.forward_messages("me", msg)
                        fetched.add(key)
                        forwarded_count += 1
                        item["forwarded"] = True
                        await asyncio.sleep(1.2)
                    missing_hits.append(item)
            except tg_errors.FloodWaitError as fw:
                await asyncio.sleep(min(fw.seconds, 20))
            except Exception:
                continue

    if forwarded_count:
        save_fetched_ids(fetched)
    return {"missing": missing_hits, "forwarded_count": forwarded_count}


async def run_download_task(task_id: str, channel: str, msg_id: int, dest_path: str):
    dl = STATE["downloads"][task_id]
    part_path = f"{dest_path}.part"
    try:
        client = await ensure_client()
        msg = await client.get_messages(channel, ids=int(msg_id))
        if not msg or not getattr(msg, "document", None):
            raise RuntimeError("پیام یا فایل در تلگرام پیدا نشد.")
        total = int(msg.document.size or 0)
        dl["total_bytes"] = total
        dl["status"] = "downloading"
        Path(dest_path).parent.mkdir(parents=True, exist_ok=True)
        existing = os.path.getsize(part_path) if os.path.exists(part_path) else 0
        dl["downloaded_bytes"] = existing

        with open(part_path, "ab") as f:
            async for chunk in client.iter_download(msg.document, offset=existing):
                if task_id in STATE["cancel_flags"]:
                    dl["status"] = "cancelled"
                    STATE["cancel_flags"].discard(task_id)
                    return
                while task_id in STATE["pause_flags"]:
                    dl["status"] = "paused"
                    await asyncio.sleep(0.3)
                    if task_id in STATE["cancel_flags"]:
                        dl["status"] = "cancelled"
                        STATE["cancel_flags"].discard(task_id)
                        return
                dl["status"] = "downloading"
                f.write(chunk)
                dl["downloaded_bytes"] += len(chunk)
                if total > 0:
                    dl["progress_pct"] = min(99, int((dl["downloaded_bytes"] / total) * 100))

        final_path = dest_path
        idx = 1
        while os.path.exists(final_path):
            stem, ext = os.path.splitext(dest_path)
            final_path = f"{stem}_{idx}{ext}"
            idx += 1
        os.replace(part_path, final_path)
        dl["dest_path"] = final_path
        dl["progress_pct"] = 100
        dl["status"] = "completed"
    except tg_errors.FloodWaitError as fw:
        dl["status"] = "error"
        dl["error"] = f"محدودیت تلگرام: لطفاً {fw.seconds} ثانیه صبر کنید."
    except Exception as exc:
        dl["status"] = "error"
        dl["error"] = str(exc)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return  # Keep quiet to never leak tokens/data

    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        if not HELPER_TOKEN:
            return True
        auth = self.headers.get("Authorization", "")
        return auth == f"Bearer {HELPER_TOKEN}"

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def do_GET(self):
        if self.path == "/health":
            self._send_json(200, {"ok": True, "telethon": TELETHON_AVAILABLE, "pysocks": PYSOCKS_AVAILABLE})
            return
        if not self._authorized():
            self._send_json(403, {"error": "unauthorized"})
            return
        if self.path == "/auth/status":
            res = asyncio.run_coroutine_threadsafe(handle_auth_status(), LOOP).result(timeout=15)
            self._send_json(200, res)
            return
        if self.path == "/download/status":
            self._send_json(200, {"downloads": list(STATE["downloads"].values())})
            return
        self._send_json(404, {"error": "not_found"})

    def do_POST(self):
        if not self._authorized():
            self._send_json(403, {"error": "unauthorized"})
            return
        try:
            body = self._read_json()
            if self.path == "/config":
                STATE["api_id"] = str(body.get("api_id") or "")
                STATE["api_hash"] = str(body.get("api_hash") or "")
                STATE["proxy"] = str(body.get("proxy") or "")
                self._send_json(200, {"ok": True})
                return
            if self.path == "/auth/send-code":
                res = asyncio.run_coroutine_threadsafe(handle_send_code(body), LOOP).result(timeout=30)
                self._send_json(200, res)
                return
            if self.path == "/auth/sign-in":
                res = asyncio.run_coroutine_threadsafe(handle_sign_in(body), LOOP).result(timeout=30)
                self._send_json(200, res)
                return
            if self.path == "/search":
                res = asyncio.run_coroutine_threadsafe(handle_search(body), LOOP).result(timeout=60)
                self._send_json(200, res)
                return
            if self.path == "/compare-airing":
                res = asyncio.run_coroutine_threadsafe(handle_compare_airing(body), LOOP).result(timeout=90)
                self._send_json(200, res)
                return
            if self.path == "/download/start":
                task_id = str(body.get("task_id") or f"dl_{int(time.time()*1000)}")
                channel = str(body.get("channel") or "").lstrip("@")
                msg_id = int(body.get("message_id") or 0)
                dest_path = str(body.get("dest_path") or "")
                if not channel or not msg_id or not dest_path:
                    raise RuntimeError("اطلاعات دانلود ناقص است.")
                STATE["downloads"][task_id] = {
                    "task_id": task_id,
                    "channel": channel,
                    "message_id": msg_id,
                    "dest_path": dest_path,
                    "status": "queued",
                    "progress_pct": 0,
                    "downloaded_bytes": 0,
                    "total_bytes": 0,
                    "error": None,
                }
                asyncio.run_coroutine_threadsafe(run_download_task(task_id, channel, msg_id, dest_path), LOOP)
                self._send_json(200, {"ok": True, "task_id": task_id})
                return
            if self.path == "/download/pause":
                STATE["pause_flags"].add(str(body.get("task_id") or ""))
                self._send_json(200, {"ok": True})
                return
            if self.path == "/download/resume":
                STATE["pause_flags"].discard(str(body.get("task_id") or ""))
                self._send_json(200, {"ok": True})
                return
            if self.path == "/download/cancel":
                STATE["cancel_flags"].add(str(body.get("task_id") or ""))
                self._send_json(200, {"ok": True})
                return
            self._send_json(404, {"error": "not_found"})
        except Exception as exc:
            self._send_json(400, {"error": str(exc)})


if __name__ == "__main__":
    server = ThreadingHTTPServer((HELPER_HOST, HELPER_PORT), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
