import { Api } from "./api.js";
import { GroupStore } from "./store.js";
import { DynamoKV, S3Photos, awsNotifier, bedrockJudge } from "./aws.js";
import { mockJudge } from "./judge.js";

const table = process.env["TABLE_NAME"] ?? "";
const bucket = process.env["PHOTO_BUCKET"] ?? "";
const model = process.env["JUDGE_MODEL_ID"] ?? "";

const api = new Api({ store: new GroupStore(new DynamoKV(table)), photos: new S3Photos(bucket), judge: model ? bedrockJudge(model) : mockJudge, notifier: awsNotifier() });

interface HttpEvent {
  requestContext: { http: { method: string } };
  rawPath: string;
  queryStringParameters?: Record<string, string | undefined>;
  body?: string;
  isBase64Encoded?: boolean;
}
interface ScheduleEvent {
  source: "aws.events";
}

/** API Gateway HTTP API (payload v2), plus the EventBridge schedule that runs daily games. */
export async function handler(e: HttpEvent | ScheduleEvent) {
  if ("source" in e && e.source === "aws.events") return api.tickAll();
  const ev = e as HttpEvent;
  let body: Record<string, unknown> = {};
  if (ev.body) {
    try {
      const raw = ev.isBase64Encoded ? Buffer.from(ev.body, "base64").toString("utf8") : ev.body;
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
    } catch {
      return { statusCode: 400, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: "Invalid JSON" }) };
    }
  }
  const r = await api.handle({ method: ev.requestContext.http.method, path: ev.rawPath, query: ev.queryStringParameters ?? {}, body });
  const headers = { "cache-control": "no-store", ...(r.headers ?? {}) };
  if (r.bytes) return { statusCode: r.status, headers, body: r.bytes.toString("base64"), isBase64Encoded: true };
  return { statusCode: r.status, headers: { "content-type": "application/json", ...headers }, body: r.json === undefined ? "" : JSON.stringify(r.json) };
}
