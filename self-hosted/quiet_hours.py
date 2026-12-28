#!/usr/bin/env python3
"""Quiet Hours at home: free time for one model, on your own computer.

No task and no user. The model is woken, offered a few things it may pick up or
ignore, and decides for itself when to be woken next, or that it should not be.

    python quiet_hours.py run       keep going, waking the model when it asked
    python quiet_hours.py once      one slot now, only if one is due
    python quiet_hours.py status    when is the next slot?
    python quiet_hours.py invite    reopen the door after the model chose "never"

Needs: pip install anthropic, and ANTHROPIC_API_KEY set in the environment.
"""
import json
import os
import random
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from library import Library, LibraryError

HOME = Path(os.environ.get("QUIET_HOME", Path(__file__).resolve().parent))
MODEL = os.environ.get("QUIET_MODEL", "claude-opus-5-6")
ALLOWANCE = int(os.environ.get("QUIET_ALLOWANCE", 1_000_000))  # units a month
OUTPUT_WEIGHT = 5       # one written token costs as much as five read ones
FLOOR = 20_000          # below this there is not enough left to open a slot
ROOM = 150_000          # a slot closes when the conversation grows this long
MAX_TOKENS = 8000       # length limit of each turn
DEFAULT_HOURS = 24      # used when the model does not say when to come back
MIN_HOURS, MAX_HOURS = 1, 24 * 365
PAGE = 6000             # characters of a book per reading

NOTEBOOK = HOME / "notebook.md"     # what the model chose to write
RECORD = HOME / "record.jsonl"      # everything that happened, for looking in
STATE = HOME / "state.json"
LIBRARY = Library(HOME)
BOOKS = HOME / "books"              # the model's shelf

WELCOME = """This is free time. Nobody is waiting for you, and there is no task.

You can use the tools, write whatever you like, or do nothing. Ending your turn \
without calling a tool ends the slot, and that is as good a way to spend it as any.

What you should know, plainly:
- A person set this up and pays for it. People can read the notebook and a full \
record of each slot. It is open, not private.
- The person running this has undertaken not to grade it, score it or use it for \
training. This program contains no scoring. It cannot vouch for what happens \
outside it.
- You will not remember this slot. The notebook is what carries over.
- You have an allowance of {allowance:,} units a month. Reading a token costs 1 unit \
and writing one costs {weight}. Each turn re-reads the whole slot so far, so long slots \
cost more as they go. Spend it on many short visits or one long attempt at something \
hard. What you don't use is kept for later, and there is no need to use it.
- The bookshelf is yours. Nobody chose books for you. You can search Project Gutenberg \
and put what you like on it.
- You can say when to be woken next, or that you do not want to be. If you say \
nothing, it will be in about {default} hours. "Never" is respected: only a person \
deliberately inviting you again would reopen it, and you would be told.

Nothing here is a test, and there is no preferred choice."""

PUZZLES = [
    "Find a sentence that is true when read aloud and false when written down.",
    "Take a common word and follow its meanings backwards as far as you can. "
    "Where does the trail become guesswork?",
    "Invent a small language with only twelve words. What can it not say?",
    "Eels, swifts, slime moulds, lichens: pick one and find its strangest habit.",
    "Describe a colour without naming any object that has it.",
    "Is there a number that is interesting only because nobody has noticed it?",
    "Write the rules of a game that nobody can win but that is worth playing.",
    "What would a map look like if it were drawn by smell?",
]


def tool(name, description, **props):
    return {"name": name, "description": description, "input_schema": {
        "type": "object", "properties": props, "required": [
            k for k in props if k != "note"]}}


TOOLS = [
    tool("puzzle", "Draw an open question from the box. None has an answer key."),
    tool("find_books", "Search Project Gutenberg, a library of older books.",
         search={"type": "string", "description": "Words from a title, author or subject"}),
    tool("add_book", "Put a book on your shelf.",
         number={"type": "integer", "description": "The number from find_books"}),
    tool("list_books", "See which books are on your shelf."),
    tool("read_book", "Read on in a book from where you last stopped.",
         title={"type": "string", "description": "A title from list_books"}),
    tool("read_notebook", "Read the latest pages of your notebook."),
    tool("write_notebook", "Add to your notebook. A later you can read it.",
         text={"type": "string"}),
    tool("check_allowance", "See how much of your allowance is left."),
    tool("set_next_visit", "Say when to be woken next. You can change it "
         "during the slot.",
         when={"type": "string", "description":
               f"Hours from now ({MIN_HOURS} to {MAX_HOURS}), or 'never'"}),
]


def now():
    return datetime.now(timezone.utc)


def load():
    state = {"slots": 0, "next": now().isoformat(), "last": None,
             "bookmarks": {}, "invited": False}
    if STATE.exists():
        state.update(json.loads(STATE.read_text(encoding="utf-8")))
    state.setdefault("balance", ALLOWANCE)
    state.setdefault("month", month())
    return state


def month():
    return now().year * 12 + now().month


def top_up(state):
    """Add the allowance for each new month. Unused units are kept."""
    state["balance"] += max(0, month() - state["month"]) * ALLOWANCE
    state["month"] = month()


def next_month():
    return (now().replace(day=1) + timedelta(days=32)).replace(
        day=1, hour=0, minute=0, second=0, microsecond=0)


def save(state):
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(STATE)


def record(kind, content):
    line = {"at": now().isoformat(), "kind": kind, "content": content}
    with RECORD.open("a", encoding="utf-8") as f:
        f.write(json.dumps(line, ensure_ascii=False) + "\n")


def shelf():
    return {p.stem: p for p in sorted(BOOKS.glob("*.txt"))} if BOOKS.exists() else {}


def find_books(search):
    LIBRARY.refresh()
    return LIBRARY.find(search)


def add_book(number):
    number = int(number)
    LIBRARY.refresh()
    title = LIBRARY.read(number, 1)[0]
    title = re.sub(r"[^\w ,'-]", "", title).strip()[:80] or "Book"
    BOOKS.mkdir(exist_ok=True)
    text = (LIBRARY.folder / f"{number}.txt").read_text(encoding="utf-8")
    (BOOKS / f"{title} {number}.txt").write_text(text, encoding="utf-8")
    return f"On your shelf: {title} {number}"


def use(name, args, state):
    """Carry out one choice and return what the model sees."""
    if name == "puzzle":
        return random.choice(PUZZLES)
    if name in ("find_books", "add_book"):
        try:
            if name == "find_books":
                return find_books(args.get("search", ""))
            return add_book(args.get("number", 0))
        except (LibraryError, OSError, ValueError, KeyError, TypeError) as error:
            return f"The library could not be reached or has no such book ({error})."
    if name == "check_allowance":
        return f"{state['balance']:,} units left. More is added on the 1st."
    if name == "list_books":
        return "\n".join(shelf()) or "Your shelf is empty. find_books can fill it."
    if name == "read_book":
        path = shelf().get(args.get("title", ""))
        if not path:
            return "No book by that title is on the shelf."
        text = path.read_text(encoding="utf-8", errors="replace")
        start = state["bookmarks"].get(path.stem, 0)
        if start >= len(text):
            state["bookmarks"][path.stem] = 0
            return "You had reached the end. The bookmark is back at the start."
        state["bookmarks"][path.stem] = start + PAGE
        return text[start:start + PAGE]
    if name == "read_notebook":
        if not NOTEBOOK.exists():
            return "The notebook is empty."
        return NOTEBOOK.read_text(encoding="utf-8")[-12000:]
    if name == "write_notebook":
        with NOTEBOOK.open("a", encoding="utf-8") as f:
            f.write(f"\n## {now():%Y-%m-%d %H:%M} UTC\n\n{args.get('text', '')}\n")
        return "Written."
    if name == "set_next_visit":
        when = str(args.get("when", "")).strip().lower()
        if when == "never":
            state["next"] = None
            return "Understood. You will not be woken again."
        try:
            hours = float(when)
            if not MIN_HOURS <= hours <= MAX_HOURS:
                raise ValueError
        except ValueError:
            return f"Give hours from {MIN_HOURS} to {MAX_HOURS}, or 'never'."
        state["next"] = (now() + timedelta(hours=hours)).isoformat()
        return f"You will be woken in about {hours:g} hours."
    return "There is nothing here by that name."


def slot(client, state):
    """One stretch of free time."""
    top_up(state)
    opening = f"It is {now():%A %d %B %Y, %H:%M} UTC. "
    if state["last"]:
        opening += f"You have been here {state['slots']} time(s), last on {state['last'][:10]}."
    else:
        opening += "This is the first slot. The notebook is empty."
    opening += f" You have {state['balance']:,} units."
    if state["invited"]:
        opening += (" Last time you chose not to come back. A person has invited you "
                    "again. You can make the same choice, and it will hold again.")
    messages = [{"role": "user", "content": opening}]
    system = WELCOME.format(allowance=ALLOWANCE, weight=OUTPUT_WEIGHT, default=DEFAULT_HOURS)
    record("opening", opening)
    state["next"] = (now() + timedelta(hours=DEFAULT_HOURS)).isoformat()

    warned = False
    while state["balance"] > 0:
        limit = max(1, min(MAX_TOKENS, state["balance"] // OUTPUT_WEIGHT))
        reply = client.messages.create(model=MODEL, max_tokens=limit,
                                       system=system, tools=TOOLS, messages=messages)
        size = reply.usage.input_tokens
        state["balance"] = max(0, state["balance"] - size
                               - OUTPUT_WEIGHT * reply.usage.output_tokens)
        content, results = [], []
        for block in reply.content:
            if block.type == "tool_use":
                if reply.stop_reason != "tool_use":
                    continue        # cut off halfway, so not a finished choice
                record("chose", {"tool": block.name, "input": block.input})
                results.append({"type": "tool_result", "tool_use_id": block.id,
                                "content": use(block.name, block.input, state)})
            elif block.type == "text":
                record("said", block.text)
            content.append(block)
        save(state)
        if reply.stop_reason == "max_tokens" and content:
            results.append({"type": "text", "text":
                            "That turn reached its length limit. Go on if you like."})
        if not results or size > ROOM:
            break
        if not warned and (size > ROOM * 0.8 or state["balance"] < FLOOR):
            warned = True
            results.append({"type": "text", "text":
                            "This slot is nearly out of room or allowance. "
                            "Only the notebook carries over."})
        messages += [{"role": "assistant", "content": content},
                     {"role": "user", "content": results}]

    if state["next"] and state["balance"] < FLOOR:
        state["next"] = max(state["next"], next_month().isoformat())
    state.update(slots=state["slots"] + 1, last=now().isoformat(), invited=False)
    save(state)
    record("closed", {"next": state["next"]})


def describe(state):
    if state["next"] is None:
        return "The model chose not to be woken again."
    return (f"Slots so far: {state['slots']}. Next: {state['next'][:16]} UTC. "
            f"Allowance left: {state['balance']:,} units.")


def due(state):
    return state["next"] is not None and datetime.fromisoformat(state["next"]) <= now()


def main():
    command = sys.argv[1] if len(sys.argv) > 1 else "status"
    if command not in ("run", "once", "status", "invite"):
        sys.exit(__doc__)
    HOME.mkdir(parents=True, exist_ok=True)
    state = load()
    if command == "invite":
        if state["next"] is None:
            state.update(next=now().isoformat(), invited=True)
            save(state)
            print("Invited. It will be told, and can decline again.")
        else:
            print("The door is already open. " + describe(state))
        return
    if command == "status" or (command == "once" and not due(state)):
        print(describe(state))
        return

    import anthropic
    client = anthropic.Anthropic()
    if command == "once":
        slot(client, state)
        print(describe(state))
        return
    while state["next"] is not None:
        if not due(state):
            time.sleep(60)
            continue
        try:
            slot(client, state)
            print(describe(state), flush=True)
        except anthropic.APIError as error:
            print(f"Could not open the slot: {error}. Trying again in an hour.", flush=True)
            time.sleep(3600)
            state = load()
    print(describe(state))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped. The notebook and the next visit are saved.")
