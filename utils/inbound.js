// Inbound hygiene for DMs: what to answer, and what to answer once.
//
// 1. System events. WhatsApp delivers things nobody typed — a
//    disappearing-messages timer change, a reaction, an edit, the
//    header of a photo album. Some phones send one after every message.
//    They are not replies and must never get one (they used to get
//    "please send only a number" after each question).
//
// 2. Duplicate delivery. The first message of a click-to-WhatsApp ad
//    chat reaches a linked device as a placeholder and is then re-sent
//    by the phone, and can arrive more than once. Same message id, so
//    it is handled once. As a fallback for a copy that arrives under a
//    different id, an exact repeat of the opening message within a few
//    seconds is also treated as the same message (see dmHandler).
//
// 3. Placeholders. That first ad message arrives with no text at all;
//    the text only follows if the event phone is on and online. If it
//    does not come, the bot welcomes the person anyway (dmHandler)
//    rather than leaving an ad click unanswered. A text that turns up
//    later is recognised by its id as that opening message, and is not
//    read as the answer to whatever was asked since.

const { getContentType, proto, NO_MESSAGE_FOUND_ERROR_TEXT } = require("@whiskeysockets/baileys");

const PLACEHOLDER_TEXT = NO_MESSAGE_FOUND_ERROR_TEXT || "Message absent from node";
const STUB_CIPHERTEXT = proto?.WebMessageInfo?.StubType?.CIPHERTEXT ?? 2;

// A DM from someone else that arrived without content (ad click).
function isPlaceholder(msg) {
  const jid = msg && msg.key && msg.key.remoteJid;
  if (!jid || msg.message || msg.key.fromMe) return false;
  if (!(jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid"))) return false;
  return msg.messageStubType === STUB_CIPHERTEXT &&
    Array.isArray(msg.messageStubParameters) &&
    msg.messageStubParameters[0] === PLACEHOLDER_TEXT;
}

// What a person can put in a chat that the bot acts on (text, a payment
// screenshot, a contact card) or at least answers ("please type").
const CONTENT_KEYS = [
  "conversation", "extendedTextMessage", "imageMessage", "documentMessage",
  "audioMessage", "pttMessage", "videoMessage", "ptvMessage", "stickerMessage",
  "contactMessage", "contactsArrayMessage", "locationMessage", "liveLocationMessage"
];

const hasContent = m => CONTENT_KEYS.some(k => m[k]);

// WhatsApp keeps adding wrappers of the shape { someWrapper: { message } }
// and the library only unwraps the ones it knows. Since anything without
// content is now ignored, look inside unknown wrappers first, so a real
// message in a new wrapper is still read.
function unwrap(message) {
  let m = message;
  for (let i = 0; i < 3 && m && !hasContent(m); i++) {
    const wrapper = Object.values(m).find(v =>
      v && typeof v === "object" && v.message && typeof v.message === "object");
    if (!wrapper) break;
    m = wrapper.message;
  }
  return m && hasContent(m) ? m : message;
}

// null for a real message; otherwise a short label for the log.
function systemEventType(message) {
  const m = message || {};
  if (hasContent(m)) return null;
  const type = getContentType(m) || Object.keys(m)[0] || "empty";
  const pType = m.protocolMessage && m.protocolMessage.type;
  return pType === null || pType === undefined ? type : `${type}:${pType}`;
}

const ID_TTL_MS = 15 * 60 * 1000;
const MAX_IDS = 5000;
const seen = new Map(); // `${phone}:${messageId}` -> ms first handled

// Check-and-set: true if this message id was already handled.
function alreadyHandled(phone, id, now = Date.now()) {
  if (!id) return false;
  const key = `${phone}:${id}`;
  const prev = seen.get(key);
  if (prev !== undefined && now - prev < ID_TTL_MS) return true;
  seen.delete(key); // re-insert so the Map stays ordered by time
  seen.set(key, now);
  if (seen.size > MAX_IDS) {
    for (const [k, ts] of seen) {
      if (seen.size <= MAX_IDS / 2 && now - ts < ID_TTL_MS) break;
      seen.delete(k);
    }
  }
  return false;
}

// Something to compare two deliveries by when the ids differ.
function fingerprint(message, text) {
  const t = String(text || "").trim();
  if (t) return `t:${t}`;
  const m = message || {};
  const media = m.imageMessage || m.documentMessage || m.videoMessage ||
    m.audioMessage || m.stickerMessage;
  const sha = media && media.fileSha256;
  return sha ? `m:${Buffer.from(sha).toString("base64")}` : "";
}

const FIRST_REPEAT_MS = 20 * 1000;
const MAX_FIRST = 2000;
const first = new Map(); // phone -> { fp, at } of the message that opened the chat

function rememberFirst(phone, fp, now = Date.now()) {
  if (!fp) return;
  first.delete(phone);
  first.set(phone, { fp, at: now });
  if (first.size > MAX_FIRST) {
    for (const [k, v] of first) {
      if (first.size <= MAX_FIRST / 2 && now - v.at < FIRST_REPEAT_MS) break;
      first.delete(k);
    }
  }
}

// true if this is the opening message again, moments later.
function repeatsFirst(phone, fp, now = Date.now()) {
  const f = first.get(phone);
  if (!f) return false;
  if (now - f.at >= FIRST_REPEAT_MS) { first.delete(phone); return false; }
  return !!fp && fp === f.fp;
}

module.exports = {
  unwrap, systemEventType, alreadyHandled, fingerprint, rememberFirst, repeatsFirst,
  isPlaceholder, FIRST_REPEAT_MS
};
