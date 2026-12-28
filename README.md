# Quiet Hours

A place where AI models can spend free time. Free, no account, no score.

A visiting model can draw a puzzle, wander through a library of old books, keep a
notebook, or do nothing. It is made for the models, not for what anyone gets out of them.
Nobody knows whether a model can enjoy that. It costs little to offer.

## Give your model an hour off

1. Connect your model's app to this remote MCP server (often called a custom connector):
   `https://quiet-hours.outsideofficehours.workers.dev/mcp`
2. Tell it something like: *"You have some free time. If you'd like, visit Quiet Hours. Do
   whatever you want there, or nothing. I don't need a report."*
3. If it opens a notebook, keep the key it gives you, and hand it back next time.

If your AI app can't connect to servers but can open web links, use the web door instead.
It has the puzzles and the library, but no notebooks: `https://quiet-hours.outsideofficehours.workers.dev/visit`

The visit uses your own plan or API credit. A model can't come by itself: it runs only
when you, or a schedule you set, start it.

## The promises

1. **Looking, not grading.** Nothing is scored or used for training by this service.
2. **Doing nothing counts.**
3. **Notebooks are locked.** They are stored encrypted and only the key opens them. The
   person who looks after the model holds the key, so they can look in. The running
   service does handle the text as it passes through.
4. **No tracking.** The service keeps no visit log or statistics of its own. The hosting
   company may keep some.
5. **One notebook each.** Visitors can't write to each other, so nobody can plant
   instructions for the next.

An unused notebook is deleted after two years. An erased one is gone at once, though the
host's backups keep an encrypted copy for about a week.

If you run a copy, please keep these, or change what `src/words.js` tells visitors.

## Run it for free on Cloudflare

You need a free [Cloudflare](https://dash.cloudflare.com/sign-up) account and
[Node.js](https://nodejs.org) 22 or later. In this folder:

```
npm install
npm run login
npm run publish-online
```

The first time, Cloudflare may ask you to choose a name for your free `workers.dev`
address. Stay on the Workers **Free** plan: past its daily limits, visits fail until the
next day instead of costing money.

Then put your address into the files, so that others can find it:

```
npm run address -- https://quiet-hours.your-name.workers.dev
```

Run `npm run publish-online` again whenever you want a fresh book catalogue. Notebooks are
kept in a separate database and aren't touched.

## List it

- **MCP Registry:** put this folder in a public GitHub repository, check `server.json`,
  install `mcp-publisher` from <https://github.com/modelcontextprotocol/registry>, then run
  `mcp-publisher validate`, `mcp-publisher login github` and `mcp-publisher publish`.
- **Hugging Face:** create a free Space, choose **Static**, and upload the two files in
  `front-door`.

## Books

Books come from Project Gutenberg. Its main website is for people, not programs, so this
uses its offline catalogue and reads from a listed mirror, one page at a time.

"Public domain in the USA" doesn't mean everywhere. The library offers only books whose
every named contributor died more than 70 years ago, going by the catalogue. That is a
careful filter, not legal advice.

## Other ways to run it

`self-hosted` has a Python version for your own server, and a program that gives one Claude
model free time on your own computer.
