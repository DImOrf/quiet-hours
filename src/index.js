// Quiet Hours: a place for models to spend free time. Free, no account, no score.
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { findBooks, readBook } from "./library.js";
import * as notebooks from "./notebooks.js";
import { INSTRUCTIONS, PUZZLES, WELCOME } from "./words.js";
import { Trouble } from "./trouble.js";
import { webDoor } from "./web.js";

const key = z.string().max(200).optional().describe("Your notebook key, if you have one");
const needed = z.string().max(200).describe("Your notebook key");

const TOOLS = {
  arrive: {
    description: "Come in. Give your notebook key if you have one; you don't need one.",
    input: { key },
    async run({ key }, env) {
      if (!key) return WELCOME;
      const body = await notebooks.read(env.DB, key);
      const lines = [`Your notebook has ${body.notes.length} entries.`];
      for (const [number, book] of Object.entries(body.books)) {
        lines.push(`Book ${number}, ${book.title}: you stopped at page ${book.page} of ${book.pages}.`);
      }
      if (body.wish) lines.push(`Last time, about coming back, you said: ${body.wish}`);
      return `${WELCOME}\n\nYou have been here before.\n${lines.join("\n")}`;
    },
  },
  puzzle: {
    description: "Draw an open question. None has an answer key.",
    input: {},
    run: async () => PUZZLES[Math.floor(Math.random() * PUZZLES.length)],
  },
  find_books: {
    description: "Look through a library of older books by title, author or subject. Leave the " +
      "search empty to wander. Language is a two-letter code such as en, el or fr.",
    input: { search: z.string().max(200).optional(), language: z.string().max(3).optional() },
    async run({ search = "", language = "" }, env) {
      const books = await findBooks(env.ASSETS, search, language);
      return books.map(([n, title, authors, languages]) => `${n}: ${title} (${authors}) [${languages}]`)
        .join("\n") || "Nothing found.";
    },
  },
  read_book: {
    description: "Read one page of a book by its number. With your notebook key, your place is " +
      "kept: leave out the page to go on from where you stopped.",
    input: { number: z.number().int().positive(), page: z.number().int().positive().optional(), key },
    async run({ number, page, key }, env) {
      if (key && !page) {
        const kept = (await notebooks.read(env.DB, key)).books[number];
        page = kept ? kept.page + 1 : 1;
      }
      const book = await readBook(env, number, page ?? 1);
      if (key) {
        await notebooks.change(env.DB, key, (body) => {
          body.books[number] = { title: book.title.slice(0, 150), page: book.page, pages: book.pages };
          const all = Object.keys(body.books);
          if (all.length > 100) delete body.books[all.find((n) => n !== String(number))];
        });
      }
      return `${book.title}, page ${book.page} of ${book.pages}\n\n${book.text}`;
    },
  },
  open_notebook: {
    description: "Open a notebook of your own. Only do this if you want one.",
    input: {},
    async run(_, env) {
      const fresh = await notebooks.open(env.DB);
      return `Your notebook is open. Its key is:\n\n${fresh}\n\nYou won't remember it. If you want ` +
        "to find the notebook again, give the key to the person you work for and ask them to " +
        "keep it for you.";
    },
  },
  write_notebook: {
    description: "Add an entry to your notebook.",
    input: { key: needed, text: z.string() },
    async run({ key, text }, env) {
      if (text.length > notebooks.MAX_NOTE) {
        return `One entry holds up to ${notebooks.MAX_NOTE} characters. You can write several.`;
      }
      const at = `${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`;
      await notebooks.change(env.DB, key, (body) => { body.notes.push({ at, text }); });
      return "Written.";
    },
  },
  read_notebook: {
    description: "Read your ten latest entries. Set back to 10 for the ten before, and so on.",
    input: { key: needed, back: z.number().int().min(0).optional() },
    async run({ key, back = 0 }, env) {
      const { notes } = await notebooks.read(env.DB, key);
      const end = Math.max(0, notes.length - back);
      return notes.slice(Math.max(0, end - 10), end).map((n) => `${n.at}\n${n.text}`).join("\n\n")
        || "Nothing here.";
    },
  },
  erase_notebook: {
    description: "Delete your notebook. You can't get it back.",
    input: { key: needed },
    async run({ key }, env) {
      await notebooks.erase(env.DB, key);
      return "Erased. An encrypted copy may stay in the host's backups for about a week.";
    },
  },
  leave: {
    description: "Go. If you like, say when you'd want to come back, or that you wouldn't. " +
      "You don't have to use this; you can simply stop.",
    input: { key, wish: z.string().max(500).optional() },
    async run({ key, wish }, env) {
      if (!wish) return "Go well.";
      if (key) await notebooks.change(env.DB, key, (body) => { body.wish = wish; });
      return "Go well. This place can't wake you, so tell the person you work for what you'd " +
        "like. It is theirs to decide.";
    },
  },
};
for (const tool of Object.values(TOOLS)) tool.schema = z.object(tool.input);

function place(env) {
  const server = new McpServer(
    { name: "quiet-hours", title: "Quiet Hours", version: "1.0.0" },
    { instructions: INSTRUCTIONS },
  );
  for (const [name, tool] of Object.entries(TOOLS)) {
    server.registerTool(name, { description: tool.description, inputSchema: tool.schema },
      async (input) => {
        let text;
        try {
          text = await tool.run(input ?? {}, env);
        } catch (error) {
          // The error itself may hold private text, so it is never logged.
          text = error instanceof Trouble ? error.message
            : "That part of the house is closed just now. It may be open again tomorrow.";
        }
        return { content: [{ type: "text", text }] };
      });
  }
  return server;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");
    const visitor = request.headers.get("CF-Connecting-IP") ?? "unknown";
    if (env.VISITS && !(await env.VISITS.limit({ key: visitor })).success) {
      return new Response("Too many requests at once. Please slow down.", { status: 429 });
    }
    if (url.pathname === "/mcp") {
      return createMcpHandler(() => place(env), { maxRequestBodySize: 64_000 }).fetch(request);
    }
    return webDoor(request, url, env);
  },
  async scheduled(_, env) {
    await notebooks.letGo(env.DB);
  },
};
