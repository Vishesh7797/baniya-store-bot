// Loop guard: stops the bot from ping-ponging with other bots
// (RBI / bank / courier auto-responders reply to every message we
// send, and we reply to every message they send -> infinite loop).
//
// Three layers, cheapest first:
//  1. Hard blocklist (BLOCKED_NUMBERS env, comma-separated).
//  2. Message-shape check: template / buttons / list / interactive
//     messages can only be sent by API businesses — never a real
//     attendee typing on their phone. Ignored silently.
//  3. Circuit breaker per number: too many inbound messages in a
//     short window, or a long run of replies that never move the
//     flow forward -> status MUTED (persisted in the sheet) and the
//     team group is told once. UNMUTE <number> in the group
//     restores the number.

const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX = 20;              // >20 msgs in 5 min is not a person typing
const STALL_WINDOW_MS = 15 * 60 * 1000;
const STALL_MAX = 6;              // same message 6x in a row, bot replied each time, no progress
const STALL_MAX_ANY = 20;         // or 20 unproductive replies in a row, any text

const blocked = new Set(
  (process.env.BLOCKED_NUMBERS || "")
    .split(",").map(s => s.replace(/\D/g, "").slice(-10)).filter(s => s.length === 10)
);

const AUTOMATED_KEYS = [
  "templateMessage", "buttonsMessage", "listMessage", "interactiveMessage",
  "templateButtonReplyMessage", "highlyStructuredMessage", "productMessage",
  "orderMessage", "paymentInviteMessage"
];

function unwrap(m) {
  // viewOnce / ephemeral / documentWithCaption wrappers
  return m?.ephemeralMessage?.message || m?.viewOnceMessage?.message ||
    m?.viewOnceMessageV2?.message || m?.documentWithCaptionMessage?.message || m;
}

function isAutomatedShape(message) {
  const m = unwrap(message) || {};
  return AUTOMATED_KEYS.some(k => m[k]);
}

function isBlocked(phone) { return blocked.has(String(phone || "").slice(-10)); }

const hits = new Map();   // phone -> [timestamps]
const stall = new Map();  // phone -> { count, since, lastStatus }

// Call once per inbound DM (before handling). true => trip the breaker.
function recordInbound(phone, now = Date.now()) {
  const arr = (hits.get(phone) || []).filter(ts => now - ts < RATE_WINDOW_MS);
  arr.push(now);
  hits.set(phone, arr);
  return arr.length > RATE_MAX;
}

// Call after handling (only when the bot replied) with the status
// before/after and the inbound text. true => trip.
// Auto-responders send the SAME text every time; humans vary.
function recordOutcome(phone, before, after, text = "", now = Date.now()) {
  if (before !== after) { stall.delete(phone); return false; }
  const key = String(text).trim().toLowerCase().replace(/\d+/g, "#").slice(0, 200);
  const s = stall.get(phone);
  if (!s || now - s.since > STALL_WINDOW_MS) {
    stall.set(phone, { any: 1, same: 1, key, since: now });
    return false;
  }
  s.any += 1;
  s.same = key && key === s.key ? s.same + 1 : 1;
  s.key = key;
  return s.same >= STALL_MAX || s.any >= STALL_MAX_ANY;
}

function reset(phone) { hits.delete(phone); stall.delete(phone); }

module.exports = {
  isAutomatedShape, isBlocked, recordInbound, recordOutcome, reset,
  RATE_MAX, STALL_MAX, STALL_MAX_ANY
};
