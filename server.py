#!/usr/bin/env python3
"""Local server so QR scans can reach this computer and load saved media."""

from __future__ import annotations

import base64
import json
import mimetypes
import os
import re
import smtplib
import socket
import subprocess
import sys
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import parseaddr
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "media-data"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
CODE_RE = re.compile(r"^[a-z0-9]{3,32}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def lan_ip() -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        if ip and not ip.startswith("127."):
            return ip
    except OSError:
        pass
    finally:
        sock.close()

    try:
        import subprocess

        route = subprocess.run(
            ["route", "-n", "get", "default"],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
        iface = ""
        for line in route.stdout.splitlines():
            if "interface:" in line:
                iface = line.split(":", 1)[1].strip()
                break
        if iface:
            addr = subprocess.run(
                ["ipconfig", "getifaddr", iface],
                capture_output=True,
                text=True,
                timeout=2,
                check=False,
            )
            ip = addr.stdout.strip()
            if ip and not ip.startswith("127."):
                return ip
    except OSError:
        pass
    return "127.0.0.1"


def share_origin() -> str:
    return f"http://{lan_ip()}:{PORT}"


def safe_code(value: str) -> str | None:
    code = unquote(value or "").strip().lower()
    return code if CODE_RE.match(code) else None


def parse_multipart(headers, body: bytes):
    content_type = headers.get("Content-Type", "")
    header_blob = f"MIME-Version: 1.0\r\nContent-Type: {content_type}\r\n".encode("utf-8")
    message = BytesParser(policy=policy.default).parsebytes(header_blob + b"\r\n" + body)
    fields: dict[str, bytes] = {}
    files: dict[str, list[tuple[str, str, bytes]]] = {}
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not name:
            continue
        payload = part.get_payload(decode=True) or b""
        filename = part.get_filename()
        if filename:
            ctype = part.get_content_type() or "application/octet-stream"
            files.setdefault(name, []).append((filename, ctype, payload))
        else:
            fields[name] = payload
    return fields, files


def valid_email(value: str) -> str | None:
    address = parseaddr(value or "")[1].strip()
    return address if address and EMAIL_RE.match(address) else None


def send_ticket_email(
    to_addr: str,
    place: str,
    passenger: str,
    image: bytes,
    filename: str,
    ticket_url: str = "",
) -> str:
    subject = f"Ticket: {place or 'Memory'}"
    body = (
        f"Here is your 4x6 ticket"
        f"{f' for {place}' if place else ''}"
        f"{f' ({passenger})' if passenger else ''}."
        f"\n\nThe JPEG is attached."
    )
    if ticket_url:
        body += f"\n\nOpen the ticket online:\n{ticket_url}"
    host = (os.environ.get("SMTP_HOST") or "").strip()
    if host:
        port = int(os.environ.get("SMTP_PORT") or "587")
        user = (os.environ.get("SMTP_USER") or "").strip()
        password = os.environ.get("SMTP_PASS") or ""
        from_addr = (os.environ.get("SMTP_FROM") or user or to_addr).strip()
        message = EmailMessage()
        message["Subject"] = subject
        message["From"] = from_addr
        message["To"] = to_addr
        message.set_content(body)
        message.add_attachment(image, maintype="image", subtype="jpeg", filename=filename)
        with smtplib.SMTP(host, port, timeout=30) as smtp:
            smtp.ehlo()
            if port != 25:
                try:
                    smtp.starttls()
                    smtp.ehlo()
                except smtplib.SMTPException:
                    pass
            if user:
                smtp.login(user, password)
            smtp.send_message(message)
        return "smtp"

    if sys.platform == "darwin":
        # Send through Mail without opening a compose window or activating the app.
        outbox = DATA / "outbox"
        outbox.mkdir(parents=True, exist_ok=True)
        path = outbox / filename
        path.write_bytes(image)

        def applescript_string(value: str) -> str:
            return value.replace("\\", "\\\\").replace('"', '\\"')

        script = f'''
tell application "Mail"
  set newMessage to make new outgoing message with properties {{subject:"{applescript_string(subject)}", content:"{applescript_string(body)}\\n\\n", visible:false}}
  tell newMessage
    make new to recipient at end of to recipients with properties {{address:"{applescript_string(to_addr)}"}}
    make new attachment with properties {{file name:POSIX file "{path}"}} at after the last paragraph
    send
  end tell
end tell
'''
        result = subprocess.run(
            ["osascript", "-e", script],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        if result.returncode != 0:
            raise RuntimeError((result.stderr or result.stdout or "Mail could not send.").strip())
        return "mail"

    raise RuntimeError(
        "Email is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and SMTP_FROM."
    )


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, format, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), format % args))

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, HEAD, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _write(self, data: bytes):
        if getattr(self, "_suppress_body", False):
            return
        self.wfile.write(data)

    def send_json(self, payload, status=200):
        data = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self._write(data)

    def send_index(self):
        path = ROOT / "index.html"
        body = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self._write(body)

    def _request_path(self) -> str:
        path = unquote(self.path.split("?", 1)[0])
        for prefix in (
            share_origin(),
            f"http://127.0.0.1:{PORT}",
            f"http://localhost:{PORT}",
        ):
            if path.startswith(prefix):
                path = path[len(prefix) :] or "/"
                break
        return path

    def _redirect(self, location: str):
        if "?" in self.path:
            location += "?" + self.path.split("?", 1)[1]
        self.send_response(302)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _serve_app(self, path: str) -> bool:
        # Phone scanners often keep the old "#/m/code" link as a real path.
        if path.startswith("/#/"):
            self._redirect(path[2:] or "/")
            return True
        if path == "/api/origin":
            self.send_json({"origin": share_origin(), "local": f"http://127.0.0.1:{PORT}"})
            return True
        if path == "/api/tickets":
            tickets_path = DATA / "tickets.json"
            if not tickets_path.exists():
                self.send_json([])
                return True
            try:
                payload = json.loads(tickets_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                payload = []
            if not isinstance(payload, list):
                payload = []
            self.send_json(payload)
            return True
        media_meta = re.match(r"^/api/media/([^/]+)/?$", path)
        if media_meta:
            code = safe_code(media_meta.group(1))
            if not code:
                self.send_json({"error": "invalid code"}, 400)
                return True
            meta_path = DATA / code / "meta.json"
            if not meta_path.exists():
                self.send_json({"error": "not found"}, 404)
                return True
            self.send_json(json.loads(meta_path.read_text(encoding="utf-8")))
            return True
        media_file = re.match(r"^/media/([^/]+)/([^/]+)$", path)
        if media_file:
            code = safe_code(media_file.group(1))
            name = Path(media_file.group(2)).name
            if not code or name.startswith("."):
                self.send_error(400)
                return True
            file_path = DATA / code / name
            if not file_path.exists() or not file_path.is_file():
                self.send_error(404)
                return True
            ctype = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
            data = file_path.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self._write(data)
            return True
        if path == "/" or path == "/m" or path.startswith("/m/"):
            self.send_index()
            return True
        return False

    def do_HEAD(self):
        # Scanners probe the QR link with HEAD. The default handler looks for a
        # file named "m/<code>" and answers 404, which is the page the phone shows.
        self._suppress_body = True
        try:
            if self._serve_app(self._request_path()):
                return
            super().do_HEAD()
        finally:
            self._suppress_body = False

    def do_GET(self):
        if self._serve_app(self._request_path()):
            return
        super().do_GET()

    def do_POST(self):
        path = unquote(self.path.split("?", 1)[0])
        length = int(self.headers.get("Content-Length") or 0)
        if length > 80 * 1024 * 1024:
            self.send_json({"error": "too large"}, 413)
            return
        body = self.rfile.read(length) if length else b""

        if path == "/api/tickets":
            try:
                payload = json.loads(body.decode("utf-8") if body else "[]")
            except (UnicodeDecodeError, json.JSONDecodeError):
                self.send_json({"error": "invalid tickets"}, 400)
                return
            if not isinstance(payload, list):
                self.send_json({"error": "tickets must be a list"}, 400)
                return
            DATA.mkdir(parents=True, exist_ok=True)
            (DATA / "tickets.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
            self.send_json({"ok": True, "count": len(payload)})
            return

        if path == "/api/email-ticket":
            content_type = (self.headers.get("Content-Type") or "").lower()
            to_addr = ""
            place = ""
            passenger = ""
            payload = b""
            safe_name = "ticket-4x6.jpg"

            if "application/json" in content_type:
                try:
                    data = json.loads(body.decode("utf-8") if body else "{}")
                except (UnicodeDecodeError, json.JSONDecodeError):
                    self.send_json({"error": "Invalid email request."}, 400)
                    return
                to_addr = valid_email(str(data.get("email") or ""))
                place = str(data.get("place") or "").strip()
                passenger = str(data.get("passenger") or "").strip()
                ticket_url = str(data.get("ticketUrl") or "").strip()
                filename = str(data.get("filename") or "ticket-4x6.jpg")
                raw_b64 = str(data.get("imageBase64") or "")
                if raw_b64.startswith("data:"):
                    raw_b64 = raw_b64.split(",", 1)[-1]
                try:
                    payload = base64.b64decode(raw_b64, validate=False)
                except Exception:  # noqa: BLE001
                    payload = b""
                safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "-", Path(filename).name)[:80] or "ticket-4x6.jpg"
            else:
                fields, files = parse_multipart(self.headers, body)
                to_addr = valid_email((fields.get("email") or b"").decode("utf-8", errors="ignore"))
                ticket_url = (fields.get("ticketUrl") or b"").decode("utf-8", errors="ignore").strip()
                uploads = files.get("image") or []
                if uploads:
                    filename, ctype, payload = uploads[0]
                    if "jpeg" not in (ctype or "") and "jpg" not in (ctype or "") and not str(filename).lower().endswith((".jpg", ".jpeg")):
                        if not payload.startswith(b"\xff\xd8"):
                            self.send_json({"error": "Ticket image must be a JPEG."}, 400)
                            return
                    safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "-", Path(filename).name)[:80] or "ticket-4x6.jpg"
                place = (fields.get("place") or b"").decode("utf-8", errors="ignore").strip()
                passenger = (fields.get("passenger") or b"").decode("utf-8", errors="ignore").strip()

            if not to_addr:
                self.send_json({"error": "Enter a valid email address."}, 400)
                return
            if not payload:
                self.send_json({"error": "Missing ticket image."}, 400)
                return
            if not payload.startswith(b"\xff\xd8"):
                self.send_json({"error": "Ticket image must be a JPEG."}, 400)
                return
            if not safe_name.lower().endswith((".jpg", ".jpeg")):
                safe_name += ".jpg"
            try:
                method = send_ticket_email(to_addr, place, passenger, payload, safe_name, ticket_url)
            except Exception as exc:  # noqa: BLE001 - return the send failure to the page
                self.send_json({"error": str(exc) or "Could not send the email."}, 500)
                return
            self.send_json({"ok": True, "email": to_addr, "method": method})
            return

        match = re.match(r"^/api/media/([^/]+)/?$", path)
        if not match:
            self.send_error(404)
            return
        code = safe_code(match.group(1))
        if not code:
            self.send_json({"error": "invalid code"}, 400)
            return
        fields, files = parse_multipart(self.headers, body)
        try:
            meta = json.loads(fields.get("meta", b"{}").decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self.send_json({"error": "invalid meta"}, 400)
            return
        folder = DATA / code
        folder.mkdir(parents=True, exist_ok=True)
        for old in folder.iterdir():
            if old.is_file():
                old.unlink()

        texts = []
        for item in meta.get("texts") or []:
            body_text = str(item.get("body") or "").strip()
            if not body_text:
                continue
            texts.append({"id": str(item.get("id") or f"t{len(texts)+1}"), "body": body_text})

        voice_titles = {}
        for item in meta.get("voices") or []:
            if isinstance(item, dict):
                voice_titles[str(item.get("id") or "")] = str(item.get("title") or "").strip()[:48]
        voices = []
        for key, uploads in files.items():
            if not key.startswith("voice-"):
                continue
            item_id = key[6:]
            filename, ctype, payload = uploads[0]
            suffix = Path(filename).suffix.lower()
            if suffix not in {".webm", ".m4a", ".mp3", ".wav", ".ogg", ".aac", ".mp4"}:
                suffix = ".m4a" if "mp4" in (ctype or "") else ".webm"
            stored = f"voice-{item_id}{suffix}"
            (folder / stored).write_bytes(payload)
            voices.append(
                {
                    "id": item_id,
                    "filename": stored,
                    "type": ctype or "audio/webm",
                    "title": voice_titles.get(item_id, ""),
                }
            )

        attachments = []
        for key, uploads in files.items():
            if not key.startswith("file-"):
                continue
            item_id = key[5:]
            filename, ctype, payload = uploads[0]
            safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "-", Path(filename).name)[:80] or "file"
            stored = f"file-{item_id}-{safe_name}"
            (folder / stored).write_bytes(payload)
            attachments.append(
                {
                    "id": item_id,
                    "filename": stored,
                    "name": Path(filename).name,
                    "type": ctype or "application/octet-stream",
                }
            )

        saved = {
            "code": code,
            "place": str(meta.get("place") or ""),
            "passenger": str(meta.get("passenger") or ""),
            "date": str(meta.get("date") or ""),
            "memory": str(meta.get("memory") or ""),
            "ombreStart": str(meta.get("ombreStart") or "#e9ca30"),
            "ombreEnd": str(meta.get("ombreEnd") or "#e4451a"),
            "typeColor": str(meta.get("typeColor") or "#000000"),
            "texts": texts,
            "voices": voices,
            "files": attachments,
        }
        (folder / "meta.json").write_text(json.dumps(saved, indent=2), encoding="utf-8")
        self.send_json(saved)


def main():
    DATA.mkdir(exist_ok=True)
    os.chdir(ROOT)
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    local = f"http://127.0.0.1:{PORT}"
    share = share_origin()
    print(f"Serving {ROOT}")
    print(f"  This computer: {local}")
    print(f"  Phone QR URL:  {share}")
    print("Keep this window open while people scan tickets.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
