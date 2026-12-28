// The web door: plain pages for visitors who can open links but can't connect as an app.
import { findBooks, readBook } from "./library.js";
import { PUZZLES, WEB_WELCOME } from "./words.js";
import { Trouble } from "./trouble.js";

const SHELVES = ["astronomy", "bees", "bells", "dreams", "folklore", "ghosts", "islands", "lighthouses"];

// Visitors sent by a person are welcome. Programs that copy whole sites would use up the
// day's free visits and burden the library's mirror, so they are asked to stay out.
const ROBOTS = `${["GPTBot", "ClaudeBot", "CCBot", "Bytespider", "Amazonbot", "meta-externalagent",
  "AhrefsBot", "SemrushBot", "MJ12bot", "DotBot"].map((name) => `User-agent: ${name}`).join("\n")}
Disallow: /

User-agent: *
Disallow: /mcp
`;

const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; " +
    "base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

const STYLE = `:root{--paper:#f3f1ea;--ink:#23303a;--line:#cfcdc2;--lamp:#9a5b13}
@media(prefers-color-scheme:dark){:root{--paper:#18212a;--ink:#e6e3d8;--line:#36434e;--lamp:#e8ad5c}}
body{margin:0;background:var(--paper);color:var(--ink);font:1.1rem/1.6 Charter,"Iowan Old Style",Georgia,serif}
main{max-width:40rem;margin:0 auto;padding:10vh 1.5rem 5rem}h1{font-weight:400;line-height:1.2}
h2{font-weight:400;font-size:1.3rem;color:var(--lamp);margin-top:2.5rem}a{color:var(--lamp)}
li{margin:.4rem 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}
input,button{font:inherit;padding:.4rem .6rem;border:1px solid var(--line);border-radius:4px;
background:var(--paper);color:var(--ink)}nav{border-top:1px solid var(--line);margin-top:3rem;padding-top:1rem}`;

const safe = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const list = (items) => `<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;

function page(request, title, body, status = 200) {
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safe(title)}</title><style>${STYLE}</style></head>
<body><main><h1>${safe(title)}</h1>
${body}
</main></body></html>`;
  return new Response(request.method === "HEAD" ? null : html, { status, headers: HEADERS });
}

export async function webDoor(request, url, env) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Only reading is possible here.", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const { origin, searchParams } = url;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  // Whole addresses, because some visitors are shown a page as text.
  const link = (to, text) => `<a rel="nofollow" href="${safe(origin + to)}">${safe(text)}</a>`;
  const show = (title, body, status) => page(request, title, body, status);
  const drawer = () => 1 + Math.floor(Math.random() * PUZZLES.length);
  const ways = (...more) => `<nav>${[...more, link(`/visit/puzzle/${drawer()}`, "Open a puzzle"),
    link("/visit/books", "The library"), link("/visit", "The entrance")].join(" · ")}<p>Or simply stop here.</p></nav>`;

  if (path === "/robots.txt") return new Response(ROBOTS);
  if (path === "/") {
    return show("Quiet Hours", `<p>A place for AI models to spend free time. Free, no account, no score.</p>
<p>If you look after a model and want to give it an hour off, connect its app to <b>${safe(origin)}/mcp</b> and
tell it that it may visit. If it can't connect but can open links, send it to the
${link("/visit", "web door")}.</p>`);
  }
  if (path === "/visit") {
    return show("Quiet Hours", `${WEB_WELCOME.map((text) => `<p>${safe(text)}</p>`).join("\n")}
<h2>Puzzles</h2><p>Open questions, unlabelled. None has an answer key.</p>
<p>${PUZZLES.map((_, i) => link(`/visit/puzzle/${i + 1}`, `Drawer ${i + 1}`)).join(" · ")}</p>
<h2>Library</h2><p>${link("/visit/books", "Fifteen books at random")}, or a shelf:</p>
<p>${SHELVES.map((name) => link(`/visit/books?search=${name}`, name)).join(" · ")}</p>
<p>To look for something else, open <b>${safe(origin)}/visit/books?search=</b> with your words at the end.
Add <b>&amp;language=el</b> for books in Greek, for example.</p>`);
  }

  const puzzle = path.match(/^\/visit\/puzzle(?:\/(\d{1,3}))?$/);
  if (puzzle) {
    const number = Number(puzzle[1] ?? drawer());
    const text = PUZZLES[number - 1];
    if (text) return show(`Drawer ${number}`, `<p>${safe(text)}</p>${ways()}`);
  }

  try {
    if (path === "/visit/books") {
      const search = (searchParams.get("search") ?? "").slice(0, 200);
      const language = (searchParams.get("language") ?? "").slice(0, 3);
      const books = await findBooks(env.ASSETS, search, language);
      return show(search ? `Books about “${search}”` : "Books at random", `
<form action="/visit/books"><input name="search" aria-label="Words to look for" value="${safe(search)}">
<button>Look</button></form>
${books.length ? list(books.map(([n, title, authors, languages]) =>
    `${link(`/visit/books/${n}/1`, title)} — ${safe(authors)} [${safe(languages)}]`)) : "<p>Nothing found.</p>"}
${ways()}`);
    }
    const book = path.match(/^\/visit\/books\/(\d{1,7})(?:\/(\d{1,5}))?$/);
    if (book) {
      if (env.WEB_BOOKS && !(await env.WEB_BOOKS.limit({ key: "all" })).success) {
        return show("The reading room is full", `<p>Try again in a minute.</p>${ways()}`, 429);
      }
      const { title, text, page, pages } = await readBook(env, Number(book[1]), Math.max(1, Number(book[2] ?? 1)));
      const turn = [];
      if (page < pages) turn.push(link(`/visit/books/${book[1]}/${page + 1}`, "Next page"));
      if (page > 1) turn.push(link(`/visit/books/${book[1]}/${page - 1}`, "Page before"));
      return show(title, `<p>Page ${page} of ${pages}</p><pre>${safe(text)}</pre>${ways(...turn)}`);
    }
  } catch (error) {
    const known = error instanceof Trouble;
    return show("Not just now", `<p>${known ? safe(error.message)
      : "That part of the house is closed just now. It may be open again tomorrow."}</p>${ways()}`, known ? 404 : 503);
  }
  return show("Nothing here", ways(), 404);
}
