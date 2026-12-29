/** Where daily reminders go. Each channel throws if a send fails. */
export interface Notifier {
  slack(webhook: string, text: string): Promise<void>;
  sms(phone: string, text: string): Promise<void>;
  /** The SMS sandbox of a new AWS account: only verified numbers get texts. Absent where there's no sandbox. */
  sandbox?: SmsSandbox;
}

export interface SmsSandbox {
  inSandbox(): Promise<boolean>;
  /** Numbers already verified, in E.164. */
  verified(): Promise<Set<string>>;
  /** Texts a one-time code to the number (replacing any earlier pending code). */
  sendCode(phone: string): Promise<void>;
  /** Throws if the code is wrong or expired. */
  verify(phone: string, code: string): Promise<void>;
}

/** A pretend sandbox for local dev and tests: codes are printed (dev) or remembered (tests). */
export class FakeSandbox implements SmsSandbox {
  on = true;
  codes = new Map<string, string>();
  done = new Set<string>();
  constructor(private readonly log = false) {}
  async inSandbox() { return this.on; }
  async verified() { return new Set(this.done); }
  async sendCode(phone: string) {
    const code = String(100000 + Math.floor(Math.random() * 900000));
    this.codes.set(phone, code);
    if (this.log) console.log(`[sms sandbox] verification code for ${phone}: ${code}`);
  }
  async verify(phone: string, code: string) {
    if (this.codes.get(phone) !== code.trim()) throw new Error("That code doesn't match. Check the text, or send a new code.");
    this.done.add(phone);
    this.codes.delete(phone);
  }
}

/** Posts to a Slack incoming webhook. Works the same locally and in Lambda. */
export async function postToSlack(webhook: string, text: string): Promise<void> {
  const res = await fetch(webhook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  if (!res.ok) throw new Error(`Slack said ${res.status}: ${(await res.text()).slice(0, 120)}`);
}

/** Local dev: Slack for real, SMS printed to the terminal. Set SMS_SANDBOX=1 to try the verification flow. */
export const devNotifier: Notifier = {
  slack: postToSlack,
  async sms(phone, text) {
    console.log(`[sms to ${phone}] ${text}`);
  },
  ...(process.env["SMS_SANDBOX"] === "1" ? { sandbox: new FakeSandbox(true) } : {}),
};

/** Tests: remembers everything it was asked to send. */
export class RecordingNotifier implements Notifier {
  sent: { channel: "slack" | "sms"; to: string; text: string }[] = [];
  sandbox?: FakeSandbox;
  async slack(webhook: string, text: string) {
    this.sent.push({ channel: "slack", to: webhook, text });
  }
  async sms(phone: string, text: string) {
    this.sent.push({ channel: "sms", to: phone, text });
  }
}
