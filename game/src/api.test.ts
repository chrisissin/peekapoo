import { describe, expect, it } from "vitest";
import { Api } from "./api.js";
import { GroupStore, MemoryKV, MemoryPhotos } from "./store.js";
import { mockJudge } from "./judge.js";
import { FakeSandbox, RecordingNotifier } from "./notify.js";

const JPEG = "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");
const MIN = 60_000;

function setup() {
  let t = Date.UTC(2026, 11, 28, 18, 0);
  const notifier = new RecordingNotifier();
  const store = new GroupStore(new MemoryKV());
  const api = new Api({ store, photos: new MemoryPhotos(), judge: mockJudge, notifier, now: () => t });
  const call = async (path: string, body: Record<string, unknown> = {}) => {
    const r = await api.handle({ method: "POST", path: "/api" + path, query: {}, body });
    if (r.status !== 200) throw new Error(`${path} ${r.status} ${JSON.stringify(r.json)}`);
    return r.json as Record<string, any>;
  };
  const state = async (code: string, token: string) => (await api.handle({ method: "GET", path: "/api/state", query: { code, token }, body: {} })).json as Record<string, any>;
  const advance = (m: number) => (t += m * MIN);
  const at = (iso: string) => (t = Date.parse(iso));
  return { api, call, state, advance, at, notifier, store };
}
const SETUP = (mode = "together") => ({ mode, story: { title: "Test", narrator: "", intro: "" }, quests: [
  { text: "A mug", type: "object", after: 0, open: 4 }, { text: "Something red", type: "attribute", after: 2, open: 4 }] });

describe("hosted game", () => {
  it("runs a together game for two players with a live leaderboard and a reveal", async () => {
    const { call, state, advance, api } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting", pin: "5678" });
    await expect(call("/join", { code: gm.code, name: "ya ting", pin: "1111" })).rejects.toThrow("already has that name");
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
    expect(s.feed.map((f: any) => f.questId)).toEqual(["q1"]);

    // Ya Ting cannot see Chris's photo before the reveal.
    const photo = new URL("http://x" + s.myAnswers.q1.photo).searchParams;
    const peek = await api.handle({ method: "GET", path: "/api/photo", query: { code: gm.code, token: ya.token, key: photo.get("key")! }, body: {} });
    expect(peek.status).toBe(404);

    await expect(call("/vote", { code: gm.code, token: ya.token, questId: "q1", targetId: s.me.id })).rejects.toThrow("Post your own answer first");
    await call("/control", { code: gm.code, token: gm.token, action: "reveal" });
    await call("/vote", { code: gm.code, token: ya.token, questId: "q1", targetId: s.me.id });
    s = await state(gm.code, ya.token);
    expect(s.feed[1].entries[0]).toMatchObject({ name: "Chris", votes: 1 });
    expect(s.leaderboard[0]).toMatchObject({ name: "Chris", votes: 3, total: 13 });
    const seen = await api.handle({ method: "GET", path: "/api/photo", query: { code: gm.code, token: ya.token, key: photo.get("key")! }, body: {} });
    expect(seen.status).toBe(200);
    expect(s.history[0].leaderboard[0].name).toBe("Chris");
  });

  it("lets players start an any-time game whenever they like", async () => {
    const { call, state, advance } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting", pin: "5678" });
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
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    await call("/bots", { code: gm.code, token: gm.token, count: 2 });
    await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });
    advance(10);
    let s = await state(gm.code, gm.token);
    expect(s.players).toHaveLength(3);
    expect(s.leaderboard.filter((r: any) => r.answered === 2)).toHaveLength(2);
    await call("/control", { code: gm.code, token: gm.token, action: "reveal" });
    advance(1);
    s = await state(gm.code, gm.token);
    expect(s.feed[0].entries.every((e: any) => e.photo)).toBe(true);
    expect(s.feed.flatMap((q: any) => q.entries).reduce((n: number, e: any) => n + e.votes, 0)).toBeGreaterThan(0);
  });

  it("keeps every game's leaderboard after new games start", async () => {
    const { call, state, advance } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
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
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting", pin: "5678" });
    await expect(call("/start", { code: gm.code, token: ya.token, setup: SETUP() })).rejects.toThrow("Only the game master");
    await expect(call("/bots", { code: gm.code, token: ya.token })).rejects.toThrow("Only the game master");
    await expect(call("/answer", { code: gm.code, token: "nope", questId: "q0", image: JPEG })).rejects.toThrow("401");
  });

  it("shows a player everyone's answers and lets them vote as soon as they've posted", async () => {
    const { call, state } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting", pin: "5678" });
    await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });
    await call("/answer", { code: gm.code, token: gm.token, questId: "q0", image: JPEG });
    expect((await state(gm.code, ya.token)).feed).toEqual([]);
    await call("/answer", { code: gm.code, token: ya.token, questId: "q0", image: JPEG });
    const s = await state(gm.code, ya.token);
    expect(s.feed[0].entries.map((e: any) => [e.name, !!e.photo])).toEqual([["Chris", true], ["Ya Ting", true]]);
    await call("/vote", { code: gm.code, token: ya.token, questId: "q0", targetId: gm.playerId });
    expect((await state(gm.code, gm.token)).leaderboard[0]).toMatchObject({ name: "Chris", votes: 3, total: 13 });
  });

  it("logs players back in with their PIN and locks after too many wrong tries", async () => {
    const { call } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    await expect(call("/join", { code: gm.code, name: "Ya Ting", pin: "12" })).rejects.toThrow("4 to 8 digits");
    const ya = await call("/join", { code: gm.code, name: "Ya Ting", pin: "5678" });
    const again = await call("/login", { code: gm.code, name: "ya ting", pin: "5678" });
    expect(again.token).toBe(ya.token);
    for (let i = 0; i < 8; i++) await expect(call("/login", { code: gm.code, name: "Ya Ting", pin: "0000" })).rejects.toThrow();
    await expect(call("/login", { code: gm.code, name: "Ya Ting", pin: "5678" })).rejects.toThrow("429");
  });

  it("opens one random quest each day, notifies, and reveals it at closing time on its own", async () => {
    const { api, call, state, at, notifier, store } = setup();
    at("2026-12-29T14:00:00Z"); // 6 am in Vancouver (7 am on systems with stale time zone data)
    const gm = await call("/groups", { name: "Chris", pin: "1234", timezone: "America/Vancouver" });
    await call("/me", { code: gm.code, token: gm.token, phone: "604 555 0100" });
    await call("/daily", { code: gm.code, token: gm.token, siteUrl: "https://example.cloudfront.net", daily: { enabled: true, startMinute: 480, endMinute: 1260, timezone: "America/Vancouver", slackWebhook: "https://hooks.slack.com/services/T0/B0/xyz", sms: true } });
    expect((await state(gm.code, gm.token)).round).toBeNull();

    at("2026-12-29T16:05:00Z"); // 8:05 am
    await api.tickAll();
    await api.tickAll(); // a second tick must not make a second game
    let s = await state(gm.code, gm.token);
    expect(s.round).toMatchObject({ id: "d20261229", status: "live", auto: true, questCount: 1 });
    expect(["object", "attribute", "wild"]).toContain(s.round.quests[0].type);
    expect(notifier.sent.map((n) => n.channel).sort()).toEqual(["slack", "sms"]);
    expect(notifier.sent[0]!.text).toContain("https://example.cloudfront.net/?g=" + gm.code);
    expect(notifier.sent.find((n) => n.channel === "sms")!.to).toBe("+16045550100");

    await call("/answer", { code: gm.code, token: gm.token, questId: "q0", image: JPEG });
    at("2026-12-30T05:01:00Z"); // 9:01 pm
    await api.tickAll();
    s = await state(gm.code, gm.token);
    expect(s.round.status).toBe("revealed");

    at("2026-12-30T16:10:00Z"); // next morning
    await api.tickAll();
    s = await state(gm.code, gm.token);
    expect(s.round.id).toBe("d20261230");
    expect(s.history[0]).toMatchObject({ id: "d20261229", status: "revealed" });

    const ins = await api.insights(gm.code, gm.token);
    expect(ins.days.find((d) => d.day === "2026-12-29")).toMatchObject({ answered: 1, answerRate: 1 });
    expect((await store.events(gm.code)).map((e) => e.type)).toEqual(expect.arrayContaining(["join", "round_start", "notify", "answer", "round_end"]));
  });

  it("records the page's own events and turns them into insights", async () => {
    const { api, call } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    await call("/track", { code: gm.code, token: gm.token, type: "open", props: { src: "sms", bad: { nested: 1 } } });
    await call("/track", { code: gm.code, token: gm.token, type: "feedback", props: { fun: true } });
    await expect(call("/track", { code: gm.code, token: gm.token, type: "hack" })).rejects.toThrow("Unknown event");
    const ins = await api.insights(gm.code, gm.token);
    expect(ins.days[0]).toMatchObject({ opened: 1, fromNotification: 1, fun: 1 });
    const csv = await api.handle({ method: "GET", path: "/api/insights.csv", query: { code: gm.code, token: gm.token }, body: {} });
    expect(csv.bytes!.toString()).toContain("feedback");
  });

  it("lets one signed-in person play several games and join a new one with one tap", async () => {
    const { api, call } = setup();
    const fam = await call("/groups", { name: "Chris", pin: "1234" });
    const team = await call("/groups", { name: "Mark", pin: "9999" });
    const ya = await call("/join", { code: fam.code, name: "Ya Ting", pin: "5678" });
    expect(ya.account).toMatch(/\./);

    // A link to another game: joining with the account needs no name or PIN.
    const again = await call("/join", { code: team.code, account: ya.account });
    expect(again).toMatchObject({ name: "Ya Ting", account: ya.account });
    // Opening the same link twice returns the same player, not a second one.
    expect((await call("/join", { code: team.code, account: ya.account })).playerId).toBe(again.playerId);

    const view = (await api.handle({ method: "GET", path: "/api/account", query: { account: ya.account }, body: {} })).json as any;
    expect(view.games.map((g: any) => g.code).sort()).toEqual([fam.code, team.code].sort());

    // A new device: logging in to one game brings back the account, and with it every game.
    const login = await call("/login", { code: team.code, name: "Ya Ting", pin: "5678" });
    expect(login.account).toBe(ya.account);

    // One PIN for the person: changing it in one game changes it everywhere.
    await call("/pin", { code: fam.code, token: ya.token, pin: "2468" });
    await expect(call("/login", { code: team.code, name: "Ya Ting", pin: "5678" })).rejects.toThrow("401");
    expect((await call("/login", { code: team.code, name: "Ya Ting", pin: "2468" })).token).toBe(again.token);

    // A clashing name in the new game asks for another one.
    const other = await call("/groups", { name: "Ya Ting", pin: "1111" });
    await expect(call("/join", { code: other.code, account: ya.account })).rejects.toThrow("Pick another name");
    expect((await call("/join", { code: other.code, account: ya.account, name: "Ya Ting H" })).name).toBe("Ya Ting H");

    // Leaving a game drops it from the list.
    await call("/leave", { code: team.code, token: again.token });
    const after = (await api.handle({ method: "GET", path: "/api/account", query: { account: ya.account }, body: {} })).json as any;
    expect(after.games.map((g: any) => g.code)).not.toContain(team.code);
  });

  it("gives players from before accounts an account the first time their device asks", async () => {
    const { call, store } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    const g = (await store.load(gm.code))!;
    const p = g.players[0]!;
    await store.putPlayer(gm.code, { ...p, accountId: undefined }); // as if created before accounts
    const linked = await call("/account/link", { code: gm.code, token: gm.token });
    expect(linked.account).toMatch(/\./);
    expect((await call("/account/link", { code: gm.code, token: gm.token })).account).toBe(linked.account);
  });

  it("lets the game master add, edit and remove players, and invite them by link", async () => {
    const { api, call, state, at, notifier } = setup();
    at("2026-12-29T14:00:00Z");
    const gm = await call("/groups", { name: "Chris", pin: "1234", timezone: "America/Vancouver" });
    const added = await call("/players/add", { code: gm.code, token: gm.token, name: "Grandma", phone: "604-555-0199", siteUrl: "https://x.cloudfront.net" });
    expect(added.link).toMatch(new RegExp(`^https://x.cloudfront.net/\\?g=${gm.code}&claim=`));
    let s = await state(gm.code, gm.token);
    expect(s.gmPlayers.find((p: any) => p.name === "Grandma")).toMatchObject({ joined: false, invited: true, phone: "+16•••199" });

    // Edit the name and phone; names stay unique.
    await call("/players/update", { code: gm.code, token: gm.token, playerId: added.playerId, name: "Nana", phone: "+1 778 555 0123" });
    await expect(call("/players/update", { code: gm.code, token: gm.token, playerId: added.playerId, name: "chris" })).rejects.toThrow("already called");
    s = await state(gm.code, gm.token);
    expect(s.gmPlayers.find((p: any) => p.id === added.playerId)).toMatchObject({ name: "Nana", phone: "+17•••123" });

    // The daily text to someone who hasn't joined carries their invite link.
    await call("/daily", { code: gm.code, token: gm.token, siteUrl: "https://x.cloudfront.net", daily: { enabled: true, startMinute: 300, endMinute: 1260, timezone: "America/Vancouver", sms: true } });
    expect(notifier.sent.find((n) => n.to === "+17785550123")!.text).toContain("&claim=");

    // Opening the link: pick a PIN, logged in, link used up.
    const claim = new URL(added.link).searchParams.get("claim")!;
    expect((await api.handle({ method: "GET", path: "/api/invite", query: { code: gm.code, claim }, body: {} })).json).toMatchObject({ name: "Nana", joined: false });
    await expect(call("/login", { code: gm.code, name: "Nana", pin: "1111" })).rejects.toThrow("invite link");
    const nana = await call("/claim", { code: gm.code, claim, pin: "4321" });
    expect(nana).toMatchObject({ name: "Nana", playerId: added.playerId });
    await expect(call("/claim", { code: gm.code, claim, pin: "4321" })).rejects.toThrow("already been used");
    expect((await call("/login", { code: gm.code, name: "Nana", pin: "4321" })).token).toBe(nana.token);

    // Forgotten PIN: a new invite link lets her choose another.
    const re = await call("/players/invite", { code: gm.code, token: gm.token, playerId: added.playerId, siteUrl: "https://x.cloudfront.net" });
    await call("/claim", { code: gm.code, claim: new URL(re.link).searchParams.get("claim"), pin: "8888" });
    expect((await call("/login", { code: gm.code, name: "Nana", pin: "8888" })).token).toBe(nana.token);

    // Only the game master manages players, and can't remove themselves.
    await expect(call("/players/remove", { code: gm.code, token: nana.token, playerId: gm.playerId })).rejects.toThrow("Only the game master");
    await expect(call("/players/remove", { code: gm.code, token: gm.token, playerId: gm.playerId })).rejects.toThrow("yourself");
    await call("/players/remove", { code: gm.code, token: gm.token, playerId: added.playerId });
    expect((await state(gm.code, gm.token)).gmPlayers.map((p: any) => p.name)).toEqual(["Chris"]);
  });

  it("texts everyone when any game starts, and on the game master's reminder button", async () => {
    const { call, advance, notifier } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting", pin: "5678" });
    await call("/me", { code: gm.code, token: ya.token, phone: "+16045550111" });
    await call("/me", { code: gm.code, token: gm.token, phone: "+16045550100" });
    await expect(call("/start", { code: gm.code, token: gm.token, setup: SETUP() }).then(() => call("/notify-now", { code: gm.code, token: gm.token }))).rejects.toThrow("No reminders are set up");
    expect(notifier.sent).toHaveLength(0);

    await call("/daily", { code: gm.code, token: gm.token, siteUrl: "https://x.net", daily: { enabled: false, startMinute: 480, endMinute: 1260, timezone: "UTC", sms: true } });
    const started = await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });
    expect(started.notified).toEqual(["Texts: 2 sent"]);
    expect(notifier.sent[0]!.text).toContain("a new game is on: \"Test\", 2 quests");

    // The reminder skips people who've already answered everything.
    await call("/answer", { code: gm.code, token: gm.token, questId: "q0", image: JPEG });
    advance(2);
    await call("/answer", { code: gm.code, token: gm.token, questId: "q1", image: JPEG });
    notifier.sent = [];
    const r = await call("/notify-now", { code: gm.code, token: gm.token });
    expect(r.results).toEqual(["Texts: 1 sent, 1 skipped (already finished)"]);
    expect(notifier.sent.map((n) => n.to)).toEqual(["+16045550111"]);
    expect(notifier.sent[0]!.text).toContain("Hi Ya Ting, reminder:");
    await expect(call("/notify-now", { code: gm.code, token: gm.token })).rejects.toThrow("Wait a couple of minutes");
    advance(3);
    expect((await call("/notify-now", { code: gm.code, token: gm.token })).sent).toBe(1);
    await expect(call("/notify-now", { code: gm.code, token: ya.token })).rejects.toThrow("Only the game master");
  });

  it("texts one player on the game master's per-player button, and says why a text failed", async () => {
    const { call, notifier } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting", pin: "5678" });
    const bo = await call("/join", { code: gm.code, name: "Bo", pin: "1111" });
    await call("/me", { code: gm.code, token: ya.token, phone: "+16045550111" });
    await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });
    const r = await call("/notify-player", { code: gm.code, token: gm.token, playerId: ya.playerId });
    expect(r.result).toBe("Text sent to Ya Ting");
    expect(notifier.sent.map((n) => [n.to, n.text.startsWith("Peekapoo: Hi Ya Ting, reminder")])).toEqual([["+16045550111", true]]);
    await expect(call("/notify-player", { code: gm.code, token: gm.token, playerId: ya.playerId })).rejects.toThrow("just texted");
    await expect(call("/notify-player", { code: gm.code, token: gm.token, playerId: bo.playerId })).rejects.toThrow("no mobile number");

    // A failure from SNS comes back as a readable reason.
    notifier.sms = async () => { throw new Error("AuthorizationError: phone number is not verified in the SMS sandbox"); };
    await call("/me", { code: gm.code, token: bo.token, phone: "+16045550122" });
    await expect(call("/notify-player", { code: gm.code, token: gm.token, playerId: bo.playerId })).rejects.toThrow("not verified in the SNS SMS sandbox");
  });

  it("verifies numbers inside the game while the AWS account is in the SMS sandbox", async () => {
    const { call, state, advance, notifier } = setup();
    const sandbox = new FakeSandbox();
    notifier.sandbox = sandbox;
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting", pin: "5678" });

    // Adding a number texts a code, and texts to it wait until it's verified.
    expect((await call("/me", { code: gm.code, token: ya.token, phone: "+17785550111" })).verify).toBe("sent");
    expect((await state(gm.code, ya.token)).me.phoneStatus).toBe("needs_code");
    await call("/daily", { code: gm.code, token: gm.token, daily: { enabled: false, startMinute: 480, endMinute: 1260, timezone: "UTC", sms: true } });
    const started = await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });
    expect(started.notified).toEqual(["Texts: 0 sent, 1 skipped (number not verified yet)"]);
    await expect(call("/notify-player", { code: gm.code, token: gm.token, playerId: ya.playerId })).rejects.toThrow("isn't verified yet");

    await expect(call("/phone/verify", { code: gm.code, token: ya.token, otp: "000000" })).rejects.toThrow("doesn't match");
    await expect(call("/phone/code", { code: gm.code, token: ya.token })).rejects.toThrow("Wait a minute");
    advance(2);
    await call("/phone/code", { code: gm.code, token: ya.token }); // a fresh code
    await call("/phone/verify", { code: gm.code, token: ya.token, otp: sandbox.codes.get("+17785550111") });
    expect((await state(gm.code, ya.token)).me.phoneStatus).toBe("verified");
    expect((await call("/notify-player", { code: gm.code, token: gm.token, playerId: ya.playerId })).result).toBe("Text sent to Ya Ting");

    // The game master can verify a number they added, with the code the player reads out.
    const nana = await call("/players/add", { code: gm.code, token: gm.token, name: "Nana", phone: "+16045550199" });
    expect(nana.verify).toBe("sent");
    await call("/phone/verify", { code: gm.code, token: gm.token, playerId: nana.playerId, otp: sandbox.codes.get("+16045550199") });
    expect((await state(gm.code, gm.token)).gmPlayers.find((p: any) => p.name === "Nana").phoneStatus).toBe("verified");
    await expect(call("/phone/verify", { code: gm.code, token: ya.token, playerId: nana.playerId, otp: "123456" })).rejects.toThrow("Only the game master");

    // A number verified outside the game (say, from the AWS CLI) is picked up without a new code.
    sandbox.done.add("+16045550100");
    expect((await call("/me", { code: gm.code, token: gm.token, phone: "+16045550100" })).verify).toBe("not_needed");

    // Out of the sandbox, nobody needs a code.
    sandbox.on = false;
    expect((await call("/players/add", { code: gm.code, token: gm.token, name: "Bo", phone: "+16045550133" })).verify).toBe("not_needed");
  });

  it("removes test players and everything they did, leaving real players alone", async () => {
    const { call, state, advance, store } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    await call("/bots", { code: gm.code, token: gm.token, count: 2 });
    await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });
    await call("/answer", { code: gm.code, token: gm.token, questId: "q0", image: JPEG });
    advance(10);
    let s = await state(gm.code, gm.token);
    const bot = s.leaderboard.find((r: any) => r.name.includes("(test)"));
    await call("/vote", { code: gm.code, token: gm.token, questId: "q0", targetId: bot.playerId });
    expect((await state(gm.code, gm.token)).leaderboard).toHaveLength(3);
    expect((await call("/bots/remove", { code: gm.code, token: gm.token })).removed).toBe(2);
    s = await state(gm.code, gm.token);
    expect(s.players.map((p: any) => p.name)).toEqual(["Chris"]);
    expect(s.leaderboard.map((r: any) => r.name)).toEqual(["Chris"]);
    expect(s.feed[0].entries.map((e: any) => e.name)).toEqual(["Chris"]);
    expect(Object.keys((await store.load(gm.code))!.votes[0]!.picks)).toEqual([]);
  });

  it("reads a +778 number as North American and repairs ones saved wrongly before", async () => {
    const { call, state, store } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    await call("/me", { code: gm.code, token: gm.token, phone: "+7783213124" });
    expect((await store.load(gm.code))!.players[0]!.phone).toBe("+17783213124");
    const p = (await store.load(gm.code))!.players[0]!;
    await store.putPlayer(gm.code, { ...p, phone: "+7783213124" }); // as an older version saved it
    await state(gm.code, gm.token);
    expect((await store.load(gm.code))!.players[0]!.phone).toBe("+17783213124");
  });

  it("lets a newcomer see what the game is and play before picking a PIN", async () => {
    const { api, call, state } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting", pin: "5678" });
    await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });
    await call("/answer", { code: gm.code, token: ya.token, questId: "q0", image: JPEG });
    const added = await call("/players/add", { code: gm.code, token: gm.token, name: "Ray" });
    const claim = new URL("http://x" + added.link.replace(/^[^/]*\/\/[^/]*/, "")).searchParams.get("claim")!;

    // The welcome page: who's in, today's quest, who already found it. No photos.
    const pv = (await api.handle({ method: "GET", path: "/api/preview", query: { code: gm.code, claim }, body: {} })).json as any;
    expect(pv).toMatchObject({ gm: "Chris", invitedName: "Ray", inviteJoined: false, playerCount: 3, quest: { text: "A mug" }, posted: ["Ya Ting"] });
    expect(JSON.stringify(pv)).not.toContain("photo");

    // One tap from the invite: playing, no PIN yet.
    const ray = await call("/claim", { code: gm.code, claim });
    expect((await state(gm.code, ray.token)).me).toMatchObject({ name: "Ray", hasPin: false });
    await call("/answer", { code: gm.code, token: ray.token, questId: "q0", image: JPEG });
    // Then a PIN keeps the points on any device.
    await call("/pin", { code: gm.code, token: ray.token, pin: "2468" });
    expect((await call("/login", { code: gm.code, name: "Ray", pin: "2468" })).token).toBe(ray.token);

    // An open game link works the same way with just a name.
    const bo = await call("/join", { code: gm.code, name: "Bo" });
    expect((await state(gm.code, bo.token)).me.hasPin).toBe(false);
    await expect(call("/login", { code: gm.code, name: "Bo", pin: "1111" })).rejects.toThrow("no PIN yet");
  });

  it("lets players comment on each other's photos once they've posted", async () => {
    const { call, state, advance } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting", pin: "5678" });
    const bo = await call("/join", { code: gm.code, name: "Bo" });
    await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });
    await call("/answer", { code: gm.code, token: gm.token, questId: "q0", image: JPEG });
    await expect(call("/comment", { code: gm.code, token: ya.token, questId: "q0", targetId: gm.playerId, text: "nice" })).rejects.toThrow("Post your own answer first");
    await call("/answer", { code: gm.code, token: ya.token, questId: "q0", image: JPEG });
    await call("/comment", { code: gm.code, token: ya.token, questId: "q0", targetId: gm.playerId, text: "  Is that  your\nmug?! " });
    await expect(call("/comment", { code: gm.code, token: ya.token, questId: "q0", targetId: gm.playerId, text: "again" })).rejects.toThrow("Slow down");
    advance(1);
    await call("/comment", { code: gm.code, token: gm.token, questId: "q0", targetId: gm.playerId, text: "It is!" });
    let s = await state(gm.code, gm.token);
    const mine = s.feed[0].entries.find((e: any) => e.name === "Chris");
    expect(mine.comments.map((c: any) => [c.name, c.text])).toEqual([["Ya Ting", "Is that your mug?!"], ["Chris", "It is!"]]);
    // Bo hasn't posted, so he sees no feed and can't comment.
    expect((await state(gm.code, bo.token)).feed).toEqual([]);
    // Only the author or the game master can delete.
    const yaComment = mine.comments[0].id;
    await expect(call("/comment/delete", { code: gm.code, token: bo.token, id: yaComment })).rejects.toThrow("only delete your own");
    await call("/comment/delete", { code: gm.code, token: gm.token, id: yaComment });
    s = await state(gm.code, ya.token);
    expect(s.feed[0].entries.find((e: any) => e.name === "Chris").comments.map((c: any) => c.text)).toEqual(["It is!"]);
  });

  it("gives each player a link to paste: their own invite (kept stable), or the game link once they've joined", async () => {
    const { call } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    const nana = await call("/players/add", { code: gm.code, token: gm.token, name: "Nana", siteUrl: "https://x.net" });
    const a = await call("/players/link", { code: gm.code, token: gm.token, playerId: nana.playerId, siteUrl: "https://x.net" });
    const b = await call("/players/link", { code: gm.code, token: gm.token, playerId: nana.playerId, siteUrl: "https://x.net" });
    expect(a).toMatchObject({ kind: "invite", link: nana.link });
    expect(b.link).toBe(a.link); // pressing it again doesn't cancel a link you already sent
    const ya = await call("/join", { code: gm.code, name: "Ya Ting", pin: "5678" });
    expect(await call("/players/link", { code: gm.code, token: gm.token, playerId: ya.playerId, siteUrl: "https://x.net" })).toMatchObject({ kind: "game", link: `https://x.net/?g=${gm.code}&src=invite` });
    const bo = await call("/join", { code: gm.code, name: "Bo" }); // joined without a PIN
    expect((await call("/players/link", { code: gm.code, token: gm.token, playerId: bo.playerId, siteUrl: "https://x.net" })).kind).toBe("invite");
  });

  it("puts what's already happening in the game into invites and reminders", async () => {
    const { call, state, advance, notifier } = setup();
    const gm = await call("/groups", { name: "Chris", pin: "1234" });
    const ya = await call("/join", { code: gm.code, name: "Ya Ting", pin: "5678" });
    const ray = await call("/players/add", { code: gm.code, token: gm.token, name: "Ray", phone: "+16045550111", siteUrl: "https://x.net" });
    await call("/start", { code: gm.code, token: gm.token, setup: SETUP() });
    // Nothing has happened yet, so there's nothing to say.
    expect((await call("/players/link", { code: gm.code, token: gm.token, playerId: ray.playerId })).buzz).toEqual([]);
    await call("/answer", { code: gm.code, token: gm.token, questId: "q0", image: JPEG });
    await call("/answer", { code: gm.code, token: ya.token, questId: "q0", image: JPEG });
    const forRay = (await call("/players/link", { code: gm.code, token: gm.token, playerId: ray.playerId })).buzz as string[];
    expect(forRay[0]).toBe("Chris and Ya Ting already found theirs, you're the last one!");
    expect(forRay[1]).toMatch(/^The judge called (Chris|Ya Ting)'s "/);
    expect(forRay.length).toBe(2);
    // Someone who already posted hears about reactions to their photo instead.
    advance(1);
    await call("/comment", { code: gm.code, token: ya.token, questId: "q0", targetId: gm.playerId, text: "lol" });
    const s = await state(gm.code, gm.token);
    expect(s.buzz.length).toBeGreaterThan(0);
    // A reminder text carries the hook too.
    notifier.sent.length = 0;
    await call("/notify-player", { code: gm.code, token: gm.token, playerId: ray.playerId });
    const text = notifier.sent.map((m) => m.text).join(" ");
    expect(text).toContain("you're the last one!");
  });
});
