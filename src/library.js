// The library: Project Gutenberg, used the way it asks programs to use it.
//
// Its main website is for people, not programs. So searches use its offline catalogue,
// prepared by scripts/catalogue.mjs, and books come page by page from a listed mirror.
import { bookFile, wordFile, wordsOf } from "./shelving.js";
import { Trouble } from "./trouble.js";

const PAGE = 6000;      // bytes
const LOOK_AT = 20;     // catalogue files opened for one search
const SHOW = 15;

async function file(assets, name) {
  const response = await assets.fetch(new Request(`https://library/${name}`));
  return response.ok ? response : null;
}

/** Numbers of the books holding a word: a list, or "common" if there are too many. */
async function holding(assets, word) {
  const text = `\n${(await (await file(assets, wordFile(word)))?.text()) ?? ""}`;
  const start = text.indexOf(`\n${word} `);
  if (start < 0) return [];
  const list = text.slice(start + word.length + 2, text.indexOf("\n", start + 1));
  return list === "*" ? "common" : list.split(" ").map(Number);
}

function pick(list, count) {
  const left = [...list];
  const out = [];
  while (left.length && out.length < count) {
    out.push(left.splice(Math.floor(Math.random() * left.length), 1)[0]);
  }
  return out;
}

export async function findBooks(assets, search, language) {
  const words = wordsOf(search).slice(0, 8);
  language = language.toLowerCase().replace(/[^a-z]/g, "");
  const lists = await Promise.all(words.map((word) => holding(assets, word)));
  const spoken = language ? await holding(assets, `lang:${language}`) : "common";
  const telling = [...lists, spoken].filter((list) => list !== "common");

  let numbers;
  if (words.length && lists.every((list) => list === "common")) {
    throw new Trouble("Too many books hold those words. Try something more particular.");
  } else if (telling.length) {
    telling.sort((a, b) => a.length - b.length);
    numbers = telling[0];
    for (const list of telling.slice(1)) {
      const there = new Set(list);
      numbers = numbers.filter((n) => there.has(n));
    }
  }

  const found = [];
  if (numbers) {
    const chosen = words.length ? numbers.slice(0, LOOK_AT) : pick(numbers, SHOW);
    found.push(...await Promise.all(chosen.map((n) => entry(assets, n))));
  } else {
    // Nothing to look for in particular: wander.
    const files = await (await file(assets, "books/files.json"))?.json();
    if (!files) throw new Trouble("The library isn't open yet.");
    const shelves = await Promise.all(pick(files, 5).map(async (n) =>
      Object.entries(await (await file(assets, `books/${n}.json`)).json())));
    for (const shelf of shelves) {
      for (const [n, book] of pick(shelf, language ? shelf.length : 3)) found.push([n, ...book]);
    }
  }
  return found
    .filter((book) => book && (!language || book[3].split("; ").includes(language)))
    .slice(0, SHOW)
    .map(([n, title, authors, languages]) => `${n}: ${title} (${authors}) [${languages}]`)
    .join("\n") || "Nothing found.";
}

async function entry(assets, number) {
  const book = (await (await file(assets, bookFile(number)))?.json())?.[number];
  return book ? [number, ...book] : null;
}

/** One page out of a whole book, for mirrors that can't send a part. The three extra
 * bytes are there in case a letter is cut in two. */
async function slice(response, start) {
  const bytes = new Uint8Array(PAGE + 3);
  let size = 0, kept = 0;
  for await (const chunk of response.body) {
    const part = chunk.subarray(Math.max(0, start - size), Math.max(0, start + bytes.length - size));
    bytes.set(part, kept);
    kept += part.length;
    size += chunk.length;
  }
  return { bytes: bytes.subarray(0, kept), size };
}

export async function readBook(env, number, page) {
  const book = await entry(env.ASSETS, number);
  if (!book) throw new Trouble("There is no book here by that number.");
  const shut = new Trouble("That book could not be fetched just now.");
  const get = async (page) => {
    const start = (page - 1) * PAGE;
    const response = await fetch(`${env.MIRROR}/cache/epub/${number}/pg${number}.txt`, {
      headers: {
        "User-Agent": "quiet-hours/1.0",
        "Accept-Encoding": "identity",
        Range: `bytes=${start}-${start + PAGE + 2}`,
      },
      signal: AbortSignal.timeout(20_000),
    }).catch(() => { throw shut; });
    if (response.status === 200) return slice(response, start);     // sent the whole book
    const size = Number(response.headers.get("Content-Range")?.split("/")[1]);
    if (response.status !== 206 && response.status !== 416 || !size) {
      await response.body?.cancel();
      throw shut;
    }
    return { bytes: new Uint8Array(await response.arrayBuffer()), size };
  };
  let { bytes, size } = await get(page).catch(() => { throw shut; });
  const pages = Math.max(1, Math.ceil(size / PAGE));
  if (page > pages) {
    page = pages;
    ({ bytes } = await get(page).catch(() => { throw shut; }));
  }
  const middle = (i) => i < bytes.length && (bytes[i] & 0xc0) === 0x80;
  let from = 0;
  let to = Math.min(PAGE, bytes.length);
  while (page > 1 && middle(from)) from++;
  while (middle(to)) to++;
  return { title: book[1], text: new TextDecoder().decode(bytes.subarray(from, to)), page, pages };
}
