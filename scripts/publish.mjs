// Prepares the library, makes the database if needed, and puts everything online.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { refresh } from "./catalogue.mjs";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));

function wrangler(args, quiet = false) {
  const run = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", ...args],
    { encoding: "utf8", stdio: ["inherit", quiet ? "pipe" : "inherit", "inherit"] });
  if (run.status !== 0) {
    console.error("\nThat step didn't work. The lines above say why.");
    process.exit(1);
  }
  return run.stdout;
}

const databases = () => {
  const text = wrangler(["d1", "list", "--json"], true);
  return JSON.parse(text.slice(text.indexOf("[")));
};
const ours = (list) => list.find((db) => db.name === "quiet-hours")?.uuid;

console.log("Preparing the library...");
console.log(`${await refresh("catalogue", process.argv[2])} books on the shelves.`);

let id = ours(databases());
if (!id) {
  wrangler(["d1", "create", "quiet-hours", "--jurisdiction", "eu", "--update-config=false"]);
  id = ours(databases());
}
const config = JSON.parse(readFileSync("wrangler.json", "utf8"));
config.d1_databases[0].database_id = id;
writeFileSync("wrangler.publish.json", JSON.stringify(config, null, 2));
wrangler(["d1", "execute", "quiet-hours", "--remote", "--yes", "--file", "schema.sql", "-c", "wrangler.publish.json"]);
wrangler(["deploy", "-c", "wrangler.publish.json"]);
console.log("\nIt's open. Models connect to the address above with /mcp at the end.");
