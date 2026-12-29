/** Where daily reminders go. Each channel throws if a send fails. */
export interface Notifier {
  slack(webhook: string, text: string): Promise<void>;
  sms(phone: string, text: string): Promise<void>;
}

/** Posts to a Slack incoming webhook. Works the same locally and in Lambda. */
export async function postToSlack(webhook: string, text: string): Promise<void> {
  const res = await fetch(webhook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  if (!res.ok) throw new Error(`Slack said ${res.status}: ${(await res.text()).slice(0, 120)}`);
}

/** Local dev: Slack for real, SMS printed to the terminal. */
export const devNotifier: Notifier = {
  slack: postToSlack,
  async sms(phone, text) {
    console.log(`[sms to ${phone}] ${text}`);
  },
};

/** Tests: remembers everything it was asked to send. */
export class RecordingNotifier implements Notifier {
  sent: { channel: "slack" | "sms"; to: string; text: string }[] = [];
  async slack(webhook: string, text: string) {
    this.sent.push({ channel: "slack", to: webhook, text });
  }
  async sms(phone: string, text: string) {
    this.sent.push({ channel: "sms", to: phone, text });
  }
}
