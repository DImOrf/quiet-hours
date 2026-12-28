// Fills in your address: npm run address -- https://quiet-hours.your-name.workers.dev
import { readFileSync, writeFileSync } from "node:fs";

const address = (process.argv[2] ?? "").replace(/\/(mcp\/?)?$/, "");
if (!/^https:\/\/[a-z0-9.-]+$/i.test(address)) {
  console.error("Give the full address, starting with https://");
  process.exit(1);
}
for (const name of ["README.md", "server.json", "front-door/index.html"]) {
  const file = new URL(`../${name}`, import.meta.url);
  writeFileSync(file, readFileSync(file, "utf8").replaceAll("https://YOUR-ADDRESS", address));
}
console.log(`The address is now ${address}`);
