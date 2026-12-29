/**
 * Local server: the same API as Lambda, with a file-backed store and photos in .dev-data/.
 * It reads web/index.html on every request, so edit the page and refresh the browser.
 * `npm run dev` restarts this server by itself when a .ts file changes; the game survives restarts.
 *
 *   PORT=3000                       port
 *   ANTHROPIC_API_KEY=...           real judge through the Anthropic API (optional)
 *   JUDGE_MODEL=claude-sonnet-5-5   model for the line above
 *   JUDGE_MODEL_ID=...              or: real judge through Bedrock with your AWS profile
 *
 * Daily games are checked every 30 seconds. Slack reminders really post; SMS is printed here.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Api } from "./api.js";
import { DiskPhotos, GroupStore, MemoryKV } from "./store.js";
import { anthropicJudge, mockJudge } from "./judge.js";
import { devNotifier } from "./notify.js";
import type { JudgeFn } from "./judge.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const PORT = Number(process.env["PORT"] ?? 3000);
const dataDir = join(root, ".dev-data");

async function pickJudge(): Promise<[JudgeFn, string]> {
  const key = process.env["ANTHROPIC_API_KEY"];
  if (key) return [anthropicJudge(key, process.env["JUDGE_MODEL"] ?? "claude-sonnet-5-5"), "Anthropic API"];
  const bedrockModel = process.env["JUDGE_MODEL_ID"];
  if (bedrockModel) {
    const { bedrockJudge } = await import("./aws.js");
    return [bedrockJudge(bedrockModel), `Bedrock ${bedrockModel}`];
  }
  return [mockJudge, "mock (accepts every photo)"];
}

const [judge, judgeName] = await pickJudge();
const api = new Api({ store: new GroupStore(new MemoryKV(join(dataDir, "store.json"))), photos: new DiskPhotos(join(dataDir, "photos")), judge, notifier: devNotifier });

// Same job the EventBridge schedule runs in AWS: opens and closes daily games.
setInterval(() => void api.tickAll().catch((e) => console.error("tick failed", e)), 30_000);

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (!url.pathname.startsWith("/api/")) {
      const html = await readFile(join(root, "web", "index.html"));
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return void res.end(html);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > 4_000_000) {
        res.writeHead(413, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ error: "That photo is too large" }));
      }
      chunks.push(c as Buffer);
    }
    let body: Record<string, unknown> = {};
    if (chunks.length) {
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      } catch {
        res.writeHead(400, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ error: "Invalid JSON" }));
      }
    }
    const r = await api.handle({ method: req.method ?? "GET", path: url.pathname, query: Object.fromEntries(url.searchParams), body });
    res.writeHead(r.status, { "cache-control": "no-store", ...(r.bytes ? {} : { "content-type": "application/json" }), ...(r.headers ?? {}) });
    res.end(r.bytes ?? (r.json === undefined ? "" : JSON.stringify(r.json)));
  } catch (e) {
    console.error(e);
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Something went wrong" }));
  }
}).listen(PORT, () => {
  console.log(`\nPeekapoo dev server: http://localhost:${PORT}   (judge: ${judgeName})`);
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) console.log(`  on your Wi-Fi:      http://${a.address}:${PORT}`);
  console.log("  Edit web/index.html and refresh. Data lives in apps/aws/.dev-data (delete it to start over).\n");
});
