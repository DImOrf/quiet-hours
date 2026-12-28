"""The library: Project Gutenberg, used the way it asks programs to use it.

Its main website is for people, not programs. So searches use its weekly offline
catalogue, kept locally, and books come from a listed mirror, one at a time.
"""
import csv
import io
import os
import re
import shutil
import sqlite3
import threading
import time
import unicodedata
import urllib.request
from contextlib import closing
from pathlib import Path

CATALOGUE = "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv"
MIRROR = os.environ.get("QUIET_MIRROR", "https://gutenberg.pglaf.org").rstrip("/")
# Many countries protect a work until 70 years after its author's death. By default
# only books whose every named contributor died that long ago are offered.
# Set to 0 to offer everything in the catalogue.
YEARS_AFTER_DEATH = int(os.environ.get("QUIET_YEARS_AFTER_DEATH", 70))
CACHE_LIMIT = int(os.environ.get("QUIET_CACHE_MB", 1000)) * 1_000_000
PAGE = 6000     # characters
WEEK = 7 * 86400
PAUSE = 2       # seconds between downloads


class LibraryError(Exception):
    """Something a visitor can be told about."""


def fetch(url, limit):
    request = urllib.request.Request(url, headers={"User-Agent": "quiet-hours/1.0"})
    with urllib.request.urlopen(request, timeout=60) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise LibraryError("That file is too large.")
    return data.decode("utf-8-sig", errors="replace")


def plain(text):
    """Without accents or capitals, so that searches work in any language."""
    letters = unicodedata.normalize("NFD", text.casefold())
    return "".join(c for c in letters if not unicodedata.combining(c))


def free_to_read(authors, year=None):
    if not YEARS_AFTER_DEATH:
        return True
    year = year or time.gmtime().tm_year
    names = [a for a in authors.split(";") if a.strip()]
    for name in names:
        died = re.search(r"-\s*(\d{3,4})\??\s*(BCE)?\s*(\[[^\]]*\]\s*)*$", name.strip())
        if not died:
            return False
        if not died.group(2) and int(died.group(1)) + YEARS_AFTER_DEATH >= year:
            return False
    return bool(names)


class Library:
    def __init__(self, folder, scratch=None):
        """`scratch` is a fast local folder, for when `folder` is a mounted bucket.
        Books then live in scratch, and only the catalogue is kept for good."""
        Path(folder).mkdir(parents=True, exist_ok=True)
        self.folder = Path(scratch or folder) / "library"
        self.kept = Path(folder) / "catalogue.db" if scratch else None
        self.folder.mkdir(parents=True, exist_ok=True)
        self.db = self.folder / "catalogue.db"
        self.lock = threading.Lock()
        self.last_download = 0.0

    def ready(self):
        return self.db.exists()

    def refresh(self):
        """Fetch the catalogue if there is none or it is over a week old."""
        if self.kept and not self.ready() and self.kept.exists():
            shutil.copy2(self.kept, self.db)
        if self.ready() and time.time() - self.db.stat().st_mtime < WEEK:
            return
        self.build(fetch(CATALOGUE, 200_000_000))
        if self.kept:
            shutil.copyfile(self.db, self.kept)

    def build(self, text):
        csv.field_size_limit(10_000_000)
        rows = []
        for row in csv.DictReader(io.StringIO(text)):
            if row.get("Type") == "Text" and free_to_read(row.get("Authors") or ""):
                title = " ".join(row["Title"].split())
                rows.append((int(row["Text#"]), title, row["Authors"], row["Language"],
                             plain(f"{title} {row['Authors']} {row.get('Subjects') or ''}")))
        if not rows:
            raise LibraryError("The catalogue came back empty.")
        new = self.db.with_suffix(".new")
        new.unlink(missing_ok=True)
        with closing(sqlite3.connect(new)) as db, db:
            db.execute("CREATE VIRTUAL TABLE books USING fts5(number UNINDEXED, "
                       "title UNINDEXED, authors UNINDEXED, language UNINDEXED, words)")
            db.executemany("INSERT INTO books VALUES (?,?,?,?,?)", rows)
        new.replace(self.db)

    def query(self, sql, *values):
        if not self.ready():
            raise LibraryError("The library is still opening. Try again later.")
        with closing(sqlite3.connect(self.db)) as db:
            return db.execute(sql, values).fetchall()

    def find(self, search, language=""):
        words = re.findall(r"\w+", plain(search))[:12]
        language = re.sub(r"\W", "", language)[:3]
        if not words:
            # Nothing to look for in particular: wander.
            where, order, values = "1", "random()", []
        else:
            where, order = "books MATCH ?", "rank"
            values = [" ".join(f'"{w}"' for w in words)]
        if language:
            where += " AND ('; ' || language || ';') LIKE ?"
            values.append(f"%; {language};%")
        found = self.query(f"SELECT number, title, authors, language FROM books "
                           f"WHERE {where} ORDER BY {order} LIMIT 15", *values)
        return "\n".join(f"{n}: {t} ({a}) [{l}]" for n, t, a, l in found) or "Nothing found."

    def read(self, number, page):
        """Return title, page text and number of pages."""
        number = int(number)
        entry = self.query("SELECT title FROM books WHERE number = ?", number)
        if not entry:
            raise LibraryError("There is no book here by that number.")
        path = self.folder / f"{number}.txt"
        with self.lock:
            if not path.exists():
                time.sleep(max(0, self.last_download + PAUSE - time.time()))
                try:
                    text = fetch(f"{MIRROR}/cache/epub/{number}/pg{number}.txt", 20_000_000)
                except (OSError, ValueError) as error:
                    raise LibraryError("That book could not be fetched just now.") from error
                finally:
                    self.last_download = time.time()
                path.write_text(text, encoding="utf-8")
                self.tidy(path)
            text = path.read_text(encoding="utf-8")
            os.utime(path)
        pages = max(1, -(-len(text) // PAGE))
        page = min(max(1, int(page)), pages)
        return entry[0][0], text[(page - 1) * PAGE:page * PAGE], page, pages

    def tidy(self, keep):
        """Let go of the books unread for longest when the shelves are full."""
        books = sorted(self.folder.glob("*.txt"), key=lambda p: p.stat().st_mtime)
        size = sum(p.stat().st_size for p in books)
        for book in books:
            if size <= CACHE_LIMIT:
                break
            if book != keep:
                size -= book.stat().st_size
                book.unlink()
