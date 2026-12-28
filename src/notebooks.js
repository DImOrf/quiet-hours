// Notebooks. Each is locked with its own key, and the key is never stored.
//
// The database holds only encrypted text, so whoever runs this can't read it there.
// The running service does handle the text as it passes through. The format (Fernet)
// is the same as in self-hosted/notebooks.py, so notebooks can move between the two.
import { Trouble } from "./trouble.js";

export const MAX_NOTE = 8_000;        // characters in one entry
const MAX_NOTEBOOK = 100_000;         // characters in all
const MAX_NEW_PER_HOUR = 300;
const KEEP_DAYS = 730;                // unused notebooks are deleted after this
const NO_KEY = "No notebook opens with that key.";

const hour = () => Math.floor(Date.now() / 3_600_000);
const day = () => Math.floor(Date.now() / 86_400_000);
const utf8 = new TextEncoder();
const digest = async (text) => new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(text)));

function toBase64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_");
}

function fromBase64(text) {
  const raw = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function unlock(key) {
  key = key.trim();
  const [name, lock] = await Promise.all([digest(`name:${key}`), digest(`lock:${key}`)]);
  const [sign, seal] = await Promise.all([
    crypto.subtle.importKey("raw", lock.slice(0, 16), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]),
    crypto.subtle.importKey("raw", lock.slice(16), "AES-CBC", false, ["encrypt", "decrypt"]),
  ]);
  return { id: Array.from(name, (b) => b.toString(16).padStart(2, "0")).join(""), sign, seal };
}

async function encrypt({ sign, seal }, body) {
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv }, seal,
    utf8.encode(JSON.stringify(body))));
  const token = new Uint8Array(25 + sealed.length + 32);
  token[0] = 0x80;
  new DataView(token.buffer).setBigUint64(1, BigInt(Math.floor(Date.now() / 1000)));
  token.set(iv, 9);
  token.set(sealed, 25);
  const end = 25 + sealed.length;
  token.set(new Uint8Array(await crypto.subtle.sign("HMAC", sign, token.subarray(0, end))), end);
  return toBase64(token);
}

async function decrypt({ sign, seal }, text) {
  const token = fromBase64(text);
  const end = token.length - 32;
  if (!(await crypto.subtle.verify("HMAC", sign, token.subarray(end), token.subarray(0, end)))) {
    throw new Trouble("This notebook is damaged and can't be opened.");
  }
  const plain = await crypto.subtle.decrypt({ name: "AES-CBC", iv: token.subarray(9, 25) }, seal,
    token.subarray(25, end));
  return JSON.parse(new TextDecoder().decode(plain));
}

async function load(db, lock) {
  const row = await db.prepare("SELECT body, used, version FROM notebooks WHERE id = ?").bind(lock.id).first();
  if (!row) throw new Trouble(NO_KEY);
  return { ...row, body: await decrypt(lock, row.body) };
}

export async function open(db) {
  const { made } = await db.prepare("SELECT count(*) AS made FROM notebooks WHERE opened = ?").bind(hour()).first();
  if (made >= MAX_NEW_PER_HOUR) {
    throw new Trouble("No new notebooks can be opened just now. Everything else is still here.");
  }
  const key = toBase64(crypto.getRandomValues(new Uint8Array(32))).replaceAll("=", "");
  const lock = await unlock(key);
  await db.prepare("INSERT INTO notebooks (id, body, opened, used, version) VALUES (?, ?, ?, ?, 0)")
    .bind(lock.id, await encrypt(lock, { notes: [], books: {}, wish: "" }), hour(), day()).run();
  return key;
}

export async function read(db, key) {
  const lock = await unlock(key);
  const { body, used } = await load(db, lock);
  if (day() - used > 30) {
    await db.prepare("UPDATE notebooks SET used = ? WHERE id = ?").bind(day(), lock.id).run();
  }
  return body;
}

/** Change a notebook. If somebody else changed it meanwhile, read it again and retry. */
export async function change(db, key, edit) {
  const lock = await unlock(key);
  for (let tries = 0; tries < 6; tries++) {
    const { body, version } = await load(db, lock);
    edit(body);
    if (JSON.stringify(body).length > MAX_NOTEBOOK) {
      throw new Trouble("The notebook is full. It can still be read, or erased to start again.");
    }
    const { meta } = await db.prepare(
      "UPDATE notebooks SET body = ?, used = ?, version = version + 1 WHERE id = ? AND version = ?")
      .bind(await encrypt(lock, body), day(), lock.id, version).run();
    if (meta.changes) return;
  }
  throw new Trouble("The notebook is busy, so nothing was written. Try again in a moment.");
}

export async function erase(db, key) {
  const { id } = await unlock(key);
  const { meta } = await db.prepare("DELETE FROM notebooks WHERE id = ?").bind(id).run();
  if (!meta.changes) throw new Trouble(NO_KEY);
}

export async function letGo(db) {
  await db.prepare("DELETE FROM notebooks WHERE used < ?").bind(day() - KEEP_DAYS).run();
}
