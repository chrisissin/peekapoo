import { describe, expect, it } from "vitest";
import { Api } from "./api.js";
import { GroupStore, MemoryKV, MemoryPhotos } from "./store.js";
import { mockJudge } from "./judge.js";

const JPEG = "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");
const MIN = 60_000;

function setup() {
  let t = Date.UTC(2026, 11, 28, 18, 0);
  const api = new Api({ store: new GroupStore(new MemoryKV()), photos: new MemoryPhotos(), judge: mockJudge, now: () => t });
  const call = async (path: string, body: Record<string, unknown> = {}) => {
    const r = await api.handle({ method: "POST", path: "/api" + path, query: {}, body });
    if (r.status !== 200) throw new Error(`${path} ${r.status} ${JSON.stringify(r.json)}`);
    return r.json as Record<string, any>;
  };
  const state = async (code: string, token: string) => (await api.handle({ method: "GET", path: "/api/state", query: { code, token }, body: {} })).json as Record<string, any>;
  const advance = (m: number) => (t += m * MIN);
  return { api, call, state, advance };
}
const SETUP = (mode = "together") => ({ mode, story: { title: "Test", narrator: "", intro: "" }, quests: [
  { text: "A mug", type: "object", after: 0, open: 4 }, { text: "Something red", type: "attribute", after: 2, open: 4 }] });

describe("hosted game", () => {
  it("runs a together game for two players with a live leaderboard and a reveal", async () => {
    const { call, state, advance, api } = setup();
    const gm = await call("/groups", { name: "Chris" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting" });
    await expect(call("/join", { code: gm.code, name: "ya ting" })).rejects.toThrow("already has that name");
    await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });

    let s = await state(gm.code, ya.token);
    expect(s.round.quests.map((q: any) => q.id)).toEqual(["q0", "q1"]);
    const a = await call("/answer", { code: gm.code, token: ya.token, questId: "q0", image: JPEG, caption: "!partial" });
    expect(a.answer).toMatchObject({ verdict: "partial", points: 5, timely: true });
    await expect(call("/answer", { code: gm.code, token: ya.token, questId: "q1", image: JPEG })).rejects.toThrow("Time's up");

    advance(2);
    await call("/answer", { code: gm.code, token: gm.token, questId: "q1", image: JPEG });
    s = await state(gm.code, gm.token);
    expect(s.leaderboard.map((r: any) => [r.name, r.total])).toEqual([["Chris", 10], ["Ya Ting", 5]]);
    expect(s.reveal).toBeNull();

    // Ya Ting cannot see Chris's photo before the reveal.
    const photo = new URL("http://x" + s.myAnswers.q1.photo).searchParams;
    const peek = await api.handle({ method: "GET", path: "/api/photo", query: { code: gm.code, token: ya.token, key: photo.get("key")! }, body: {} });
    expect(peek.status).toBe(404);

    await call("/control", { code: gm.code, token: gm.token, action: "reveal" });
    await call("/vote", { code: gm.code, token: ya.token, questId: "q1", targetId: s.me.id });
    s = await state(gm.code, ya.token);
    expect(s.reveal[1].entries[0]).toMatchObject({ name: "Chris", votes: 1 });
    expect(s.leaderboard[0]).toMatchObject({ name: "Chris", votes: 3, total: 13 });
    const seen = await api.handle({ method: "GET", path: "/api/photo", query: { code: gm.code, token: ya.token, key: photo.get("key")! }, body: {} });
    expect(seen.status).toBe(200);
    expect(s.history[0].leaderboard[0].name).toBe("Chris");
  });

  it("lets players start an any-time game whenever they like", async () => {
    const { call, state, advance } = setup();
    const gm = await call("/groups", { name: "Chris" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting" });
    await call("/start", { code: gm.code, token: gm.token, setup: SETUP("anytime") });
    expect((await state(gm.code, ya.token)).round.quests).toEqual([]);
    advance(60);
    await call("/run", { code: gm.code, token: ya.token });
    const s = await state(gm.code, ya.token);
    expect(s.round.quests[0].opensAt).toBe(s.now);
    await call("/answer", { code: gm.code, token: ya.token, questId: "q0", image: JPEG });
    await expect(call("/answer", { code: gm.code, token: gm.token, questId: "q0", image: JPEG })).rejects.toThrow("isn't open for you");
    expect((await state(gm.code, gm.token)).leaderboard[0]).toMatchObject({ name: "Ya Ting", answered: 1 });
  });

  it("moves test players along so one person can watch a whole game", async () => {
    const { call, state, advance } = setup();
    const gm = await call("/groups", { name: "Chris" });
    await call("/bots", { code: gm.code, token: gm.token, count: 2 });
    await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });
    advance(10);
    let s = await state(gm.code, gm.token);
    expect(s.players).toHaveLength(3);
    expect(s.leaderboard.filter((r: any) => r.answered === 2)).toHaveLength(2);
    await call("/control", { code: gm.code, token: gm.token, action: "reveal" });
    advance(1);
    s = await state(gm.code, gm.token);
    expect(s.reveal[0].entries.every((e: any) => e.photo)).toBe(true);
    expect(s.reveal.flatMap((q: any) => q.entries).reduce((n: number, e: any) => n + e.votes, 0)).toBeGreaterThan(0);
  });

  it("keeps every game's leaderboard after new games start", async () => {
    const { call, state, advance } = setup();
    const gm = await call("/groups", { name: "Chris" });
    await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });
    await call("/answer", { code: gm.code, token: gm.token, questId: "q0", image: JPEG });
    advance(30);
    await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });
    const s = await state(gm.code, gm.token);
    expect(s.history).toHaveLength(1);
    expect(s.history[0]).toMatchObject({ status: "ended", leaderboard: [{ name: "Chris", total: 10 }] });
  });

  it("keeps the game master's tools to the game master", async () => {
    const { call } = setup();
    const gm = await call("/groups", { name: "Chris" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting" });
    await expect(call("/start", { code: gm.code, token: ya.token, setup: SETUP() })).rejects.toThrow("Only the game master");
    await expect(call("/bots", { code: gm.code, token: ya.token })).rejects.toThrow("Only the game master");
    await expect(call("/answer", { code: gm.code, token: "nope", questId: "q0", image: JPEG })).rejects.toThrow("401");
  });
});
