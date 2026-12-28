// Turns Project Gutenberg's weekly catalogue into small files the service can search.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { bookFile, wordFile, wordsOf } from "../src/shelving.js";

const SOURCE = "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv";
const TOO_COMMON = 4000;    // words in more books than this don't narrow a search

// Many countries protect a work until 70 years after its author's death. Only books whose
// every named contributor died that long ago are offered. Set to 0 to offer everything.
const YEARS_AFTER_DEATH = Number(process.env.QUIET_YEARS_AFTER_DEATH ?? 70);

export function freeToRead(authors, year = new Date().getFullYear()) {
  if (!YEARS_AFTER_DEATH) return true;
  const names = authors.split(";").map((name) => name.trim()).filter(Boolean);
  return names.length > 0 && names.every((name) => {
    const died = name.match(/-\s*(\d{3,4})\??\s*(BCE)?\s*(\[[^\]]*\]\s*)*$/);
    return died && (died[2] || Number(died[1]) + YEARS_AFTER_DEATH < year);
  });
}

function* rowsOf(text) {
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += c; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); yield row; row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); yield row; }
}

export function build(csv, folder) {
  const rows = rowsOf(csv.replace(/^\uFEFF/, ""));
  const names = rows.next().value ?? [];
  const column = (name) => {
    const at = names.indexOf(name);
    if (at < 0) throw new Error(`The catalogue has no "${name}" column any more.`);
    return at;
  };
  const [number, type, title, language, authors, subjects] =
    ["Text#", "Type", "Title", "Language", "Authors", "Subjects"].map(column);
  const books = new Map(), words = new Map();
  let count = 0;
  for (const row of rows) {
    if (row[type] !== "Text" || !freeToRead(row[authors] ?? "")) continue;
    const n = Number(row[number]);
    const name = row[title].replace(/\s+/g, " ").trim();
    const shelf = bookFile(n);
    if (!books.has(shelf)) books.set(shelf, {});
    books.get(shelf)[n] = [name, row[authors], row[language]];
    const languages = row[language].split("; ").map((l) => `lang:${l}`);
    for (const word of [...wordsOf(`${name} ${row[authors]} ${row[subjects] ?? ""}`), ...languages]) {
      if (!words.has(word)) words.set(word, []);
      words.get(word).push(n);
    }
    count++;
  }
  if (!count) throw new Error("The catalogue came back empty.");
  const files = new Map();
  for (const [word, list] of words) {
    const line = `${word} ${list.length > TOO_COMMON ? "*" : list.sort((a, b) => a - b).join(" ")}\n`;
    files.set(wordFile(word), (files.get(wordFile(word)) ?? "") + line);
  }
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(`${folder}/words`, { recursive: true });
  mkdirSync(`${folder}/books`);
  for (const [name, text] of files) writeFileSync(`${folder}/${name}`, text);
  for (const [name, shelf] of books) writeFileSync(`${folder}/${name}`, JSON.stringify(shelf));
  writeFileSync(`${folder}/books/files.json`,
    JSON.stringify([...books.keys()].map((name) => Number(name.match(/\d+/)[0]))));
  return count;
}

export async function refresh(folder, local) {
  let csv;
  if (local) csv = readFileSync(local, "utf8");
  else {
    const response = await fetch(SOURCE, { headers: { "User-Agent": "quiet-hours/1.0" } });
    if (!response.ok) throw new Error(`The catalogue could not be fetched (${response.status}).`);
    csv = await response.text();
  }
  return build(csv, folder);
}
