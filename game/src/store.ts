import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Account, Answer, Comment, GameEvent, GroupData, GroupMeta, Player, Round, Run, Vote } from "./core.js";

/**
 * Storage is one partition per group: pk "G#<code>", with an item per record.
 *   META                          group settings
 *   P#<player>                    player
 *   R#<round>                     round (a game)
 *   A#<round>#<player>#<quest>    answer
 *   U#<round>#<player>            any-time run start
 *   V#<round>#<player>            votes
 *   C#<round>#<comment id>        comments on answers
 * One query loads a whole group, which stays small (30 players, a few rounds a day).
 *
 * Analytics events live in their own partition, "E#<code>", so they never slow down a game.
 * Groups with a daily game are listed in the partition "DAILY", one item per group code.
 * Accounts (one person across games) are "ACCT#<id>" / "META".
 */
export interface Item {
  sk: string;
  data: Record<string, unknown>;
}
export interface KV {
  list(pk: string): Promise<Item[]>;
  put(pk: string, sk: string, data: object): Promise<void>;
  /** Writes only if absent. Returns false if the item exists. */
  create(pk: string, sk: string, data: object): Promise<boolean>;
  del(pk: string, sk: string): Promise<void>;
}

export interface Photos {
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  /** Either the bytes (local) or a short-lived URL to redirect to (S3). */
  get(key: string): Promise<{ bytes: Buffer; contentType: string } | { url: string } | null>;
}

const pk = (code: string) => `G#${code}`;

export class GroupStore {
  constructor(readonly kv: KV) {}

  async load(code: string): Promise<GroupData | null> {
    const items = await this.kv.list(pk(code));
    const meta = items.find((i) => i.sk === "META");
    if (!meta) return null;
    const of = <T>(prefix: string) => items.filter((i) => i.sk.startsWith(prefix)).map((i) => i.data as unknown as T);
    return {
      meta: meta.data as unknown as GroupMeta,
      players: of<Player>("P#").sort((a, b) => a.joinedAt - b.joinedAt),
      rounds: of<Round>("R#").sort((a, b) => a.startedAt - b.startedAt),
      answers: of<Answer>("A#"),
      runs: of<Run>("U#"),
      votes: of<Vote>("V#"),
      comments: of<Comment>("C#").sort((a, b) => a.at - b.at),
    };
  }

  createGroup = (m: GroupMeta) => this.kv.create(pk(m.code), "META", m);
  putMeta = (m: GroupMeta) => this.kv.put(pk(m.code), "META", m);
  putPlayer = (code: string, p: Player) => this.kv.put(pk(code), `P#${p.id}`, p);
  delPlayer = (code: string, id: string) => this.kv.del(pk(code), `P#${id}`);
  putRound = (code: string, r: Round) => this.kv.put(pk(code), `R#${r.id}`, r);
  putAnswer = (code: string, a: Answer) => this.kv.put(pk(code), `A#${a.roundId}#${a.playerId}#${a.questId}`, a);
  putRun = (code: string, r: Run) => this.kv.create(pk(code), `U#${r.roundId}#${r.playerId}`, r);
  /** Creates a round only if it doesn't exist yet. Daily rounds use a fixed id per date, so two schedulers can't both create one. */
  createRound = (code: string, r: Round) => this.kv.create(pk(code), `R#${r.id}`, r);

  addEvent = (code: string, e: GameEvent) => this.kv.put(`E#${code}`, `${e.t.toString(36).padStart(9, "0")}#${Math.random().toString(36).slice(2, 8)}`, e);
  async events(code: string): Promise<GameEvent[]> {
    return (await this.kv.list(`E#${code}`)).map((i) => i.data as unknown as GameEvent).sort((a, b) => a.t - b.t);
  }

  async account(id: string): Promise<Account | null> {
    const items = await this.kv.list(`ACCT#${id}`);
    return (items.find((i) => i.sk === "META")?.data as unknown as Account) ?? null;
  }
  putAccount = (a: Account) => this.kv.put(`ACCT#${a.id}`, "META", a);

  setDaily = (code: string, on: boolean) => (on ? this.kv.put("DAILY", code, { code }) : this.kv.del("DAILY", code));
  async dailyCodes(): Promise<string[]> {
    return (await this.kv.list("DAILY")).map((i) => i.sk);
  }
  putVote = (code: string, v: Vote) => this.kv.put(pk(code), `V#${v.roundId}#${v.playerId}`, v);
  putComment = (code: string, c: Comment) => this.kv.put(pk(code), `C#${c.roundId}#${c.id}`, c);
  delComment = (code: string, c: Comment) => this.kv.del(pk(code), `C#${c.roundId}#${c.id}`);

  /** Deletes everything a player left in a group: the player, their answers, runs and votes. */
  async purgePlayer(code: string, g: GroupData, playerId: string) {
    for (const a of g.answers.filter((x) => x.playerId === playerId)) await this.kv.del(pk(code), `A#${a.roundId}#${a.playerId}#${a.questId}`);
    for (const r of g.runs.filter((x) => x.playerId === playerId)) await this.kv.del(pk(code), `U#${r.roundId}#${r.playerId}`);
    for (const v of g.votes.filter((x) => x.playerId === playerId)) await this.kv.del(pk(code), `V#${v.roundId}#${v.playerId}`);
    for (const c of g.comments.filter((x) => x.authorId === playerId || x.targetId === playerId)) await this.kv.del(pk(code), `C#${c.roundId}#${c.id}`);
    await this.kv.del(pk(code), `P#${playerId}`);
  }
}

/** In-memory store for tests and local dev. With a file path it survives restarts of the dev server. */
export class MemoryKV implements KV {
  private data = new Map<string, Map<string, Record<string, unknown>>>();
  constructor(private readonly file?: string) {
    if (file && existsSync(file)) {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, Record<string, unknown>>>;
      for (const [p, items] of Object.entries(raw)) this.data.set(p, new Map(Object.entries(items)));
    }
  }
  private save() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const out: Record<string, Record<string, unknown>> = {};
    for (const [p, items] of this.data) out[p] = Object.fromEntries(items);
    writeFileSync(this.file, JSON.stringify(out));
  }
  private part(p: string) {
    let m = this.data.get(p);
    if (!m) this.data.set(p, (m = new Map()));
    return m;
  }
  async list(p: string) {
    return [...(this.data.get(p) ?? new Map<string, Record<string, unknown>>())].map(([sk, data]) => ({ sk, data: structuredClone(data) }));
  }
  async put(p: string, sk: string, data: object) {
    this.part(p).set(sk, structuredClone(data) as Record<string, unknown>);
    this.save();
  }
  async create(p: string, sk: string, data: object) {
    if (this.part(p).has(sk)) return false;
    await this.put(p, sk, data);
    return true;
  }
  async del(p: string, sk: string) {
    this.data.get(p)?.delete(sk);
    this.save();
  }
}

export class DiskPhotos implements Photos {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }
  private path = (key: string) => join(this.dir, key.replace(/[^a-zA-Z0-9._-]/g, "_"));
  async put(key: string, bytes: Buffer, contentType: string) {
    writeFileSync(this.path(key), bytes);
    writeFileSync(this.path(key) + ".type", contentType);
  }
  async get(key: string) {
    const p = this.path(key);
    if (!existsSync(p)) return null;
    return { bytes: readFileSync(p), contentType: readFileSync(p + ".type", "utf8") };
  }
}

export class MemoryPhotos implements Photos {
  private m = new Map<string, { bytes: Buffer; contentType: string }>();
  async put(key: string, bytes: Buffer, contentType: string) {
    this.m.set(key, { bytes, contentType });
  }
  async get(key: string) {
    return this.m.get(key) ?? null;
  }
}
