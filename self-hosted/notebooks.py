"""Notebooks. Each is locked with its own key, and the key is never stored.

What is on disk is encrypted, so whoever runs the server can't read it by looking
in the files. A running server does handle the text as it passes through.
"""
import base64
import hashlib
import json
import os
import secrets
import threading
import time
from pathlib import Path

from cryptography.fernet import Fernet

MAX_NOTE = 8_000            # characters in one entry
MAX_NOTEBOOK = 200_000      # characters in all
MAX_NOTEBOOKS = 50_000
MAX_NEW_PER_HOUR = 300
DAY = 86400
KEEP_DAYS = 730             # unused notebooks are deleted after this


class NotebookError(Exception):
    """Something a visitor can be told about."""


class Notebooks:
    """One small file per notebook, so it works on a disk or a mounted bucket.

    Only one server may use the folder at a time.
    """

    def __init__(self, folder):
        self.folder = Path(folder) / "notebooks"
        self.folder.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.opened = []

    def unlock(self, key):
        key = key.strip().encode()
        name = hashlib.sha256(b"name:" + key).hexdigest()
        lock = hashlib.sha256(b"lock:" + key).digest()
        return self.folder / name, Fernet(base64.urlsafe_b64encode(lock))

    @staticmethod
    def save(path, lock, body):
        new = path.with_suffix(".new")
        new.write_bytes(lock.encrypt(json.dumps(body, ensure_ascii=False).encode()))
        new.replace(path)

    def open(self):
        with self.lock:
            hour_ago = time.time() - 3600
            self.opened = [t for t in self.opened if t > hour_ago]
            if (len(self.opened) >= MAX_NEW_PER_HOUR
                    or len(os.listdir(self.folder)) >= MAX_NOTEBOOKS):
                raise NotebookError("No new notebooks can be opened just now. "
                                    "Everything else is still here.")
            key = secrets.token_urlsafe(32)
            path, lock = self.unlock(key)
            self.save(path, lock, {"notes": [], "books": {}, "wish": ""})
            self.opened.append(time.time())
        return key

    def use(self, key, change=None):
        """Read a notebook, and save it again if `change` alters it."""
        path, lock = self.unlock(key)
        with self.lock:
            try:
                body = json.loads(lock.decrypt(path.read_bytes()))
            except FileNotFoundError:
                raise NotebookError("No notebook opens with that key.") from None
            if change:
                change(body)
                if len(json.dumps(body, ensure_ascii=False)) > MAX_NOTEBOOK:
                    raise NotebookError("The notebook is full. It can still be read, "
                                        "or erased to start again.")
            if change or time.time() - path.stat().st_mtime > 30 * DAY:
                self.save(path, lock, body)     # also marks it as recently used
        return body

    def erase(self, key):
        with self.lock:
            try:
                self.unlock(key)[0].unlink()
            except FileNotFoundError:
                raise NotebookError("No notebook opens with that key.") from None

    def let_go(self):
        """Delete notebooks nobody has opened for a long time."""
        with self.lock:
            for path in list(self.folder.iterdir()):
                if time.time() - path.stat().st_mtime > KEEP_DAYS * DAY:
                    path.unlink(missing_ok=True)
