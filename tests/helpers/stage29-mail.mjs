import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";

export async function emailProof(address, type, stage = 29) {
  const base = ({29: 39920, 30: 39930, 31: 39940, 32: 39950, 33: 39960, 34: 39980})[stage];
  assert.ok(base, "recognized loopback stage");
  const mailbox = `http://127.0.0.1:${base + 4}`;
  const sitePort = base + 3;
  for (let attempt = 0; attempt < 20; attempt++) {
    const inbox = await fetch(mailbox + "/api/v1/messages", { redirect: "error", signal: AbortSignal.timeout(5000) });
    assert.equal(inbox.status, 200, "Mailpit inbox");
    const { messages } = await inbox.json();
    for (const message of messages ?? []) {
      if (!message.To?.some(recipient => recipient.Address === address)) continue;
      const detail = await fetch(mailbox + "/api/v1/message/" + encodeURIComponent(message.ID),
        { redirect: "error", signal: AbortSignal.timeout(5000) });
      const { HTML } = await detail.json();
      const match = new RegExp(`http://127\\.0\\.0\\.1:${sitePort}/auth/confirm\\?type=${type}(?:&amp;|&)token_hash=([A-Za-z0-9_-]{32,256})`).exec(HTML);
      if (match) return match[1];
    }
    await setTimeout(250);
  }
  assert.fail("Expected synthetic Auth mail was unavailable");
}
