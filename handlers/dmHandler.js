// Seller sign-up flow, one chat at a time (Papa's flow, 28 Nov 2026).
//
// NEW -> ASK_OPEN (want an ONDC store? yes/no)
//   no  -> DECLINED (a later "हाँ" / "1" / "yes" starts the questions)
//   yes -> ASK_OWNER -> ASK_SHOP -> ASK_GST -> ASK_ADDRESS -> ASK_EMAIL
//          -> ASK_WA_ORDERS -> ASK_DELIVERY -> ASK_REACH -> DONE
// Side statuses: OPTED_OUT (said stop), HUMAN (someone typed in this chat
// from the phone: the bot stays quiet), MUTED (looked like another bot).

const { normalizeMessageContent } = require("@whiskeysockets/baileys");
const cfg = require("../config");
const sheets = require("../services/sheets");
const alerts = require("../services/alerts");
const state = require("../services/state");
const outbound = require("../utils/outbound");
const inbound = require("../utils/inbound");
const loopGuard = require("../utils/loopGuard");
const { jidToPhone } = require("../utils/parse");
const { T, REACH } = require("../utils/messages");

const STEPS = ["ASK_OWNER", "ASK_SHOP", "ASK_GST", "ASK_ADDRESS", "ASK_EMAIL", "ASK_WA_ORDERS", "ASK_DELIVERY", "ASK_REACH"];
const QUESTION = {
  ASK_OWNER: T.owner, ASK_SHOP: T.shop, ASK_GST: T.gst, ASK_ADDRESS: T.address,
  ASK_EMAIL: T.email, ASK_WA_ORDERS: T.waOrders, ASK_DELIVERY: T.delivery, ASK_REACH: T.reach
};
const FIELD = {
  ASK_OWNER: "owner_name", ASK_SHOP: "shop_name", ASK_GST: "gst", ASK_ADDRESS: "area",
  ASK_EMAIL: "email", ASK_WA_ORDERS: "whatsapp_orders", ASK_DELIVERY: "home_delivery", ASK_REACH: "reach"
};
const YES_NO = new Set(["ASK_GST", "ASK_WA_ORDERS", "ASK_DELIVERY"]);

const lastAfterReply = new Map(); // number -> ms of the last "team will call" reply
const placeholderTimers = new Map();

// ---------- reading what people type ----------

const DEV_DIGITS = "०१२३४५६७८९";
function asciiDigits(s) { return String(s).replace(/[०-९]/g, d => String(DEV_DIGITS.indexOf(d))); }
const clean = s => asciiDigits(String(s || "")).trim().replace(/\s+/g, " ");

function textOf(m) {
  if (!m) return "";
  return m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption ||
    m.videoMessage?.caption || m.documentMessage?.caption || "";
}

function isStop(t) {
  const s = t.toLowerCase().replace(/[.!🙏\s]+$/u, "");
  return /^(stop|unsubscribe|बंद|बंद करो|बंद करें|मत भेजो|band karo|band)$/.test(s) ||
    /\b(don'?t message|not interested)\b/.test(s) && s.length < 40;
}

const END = "(?=$|[\\s,.!।🙏👍])";
const YES_RE = new RegExp(`^(1|ha+n?|haa|yes|y|ji|ok|okay|हाँ|हां|हा|जी|जी हाँ|ठीक है|बिल्कुल)${END}`, "iu");
const NO_RE = new RegExp(`^(2|no|nahi|nhi|na|नहीं|नही|ना|nahin)${END}`, "iu");
function parseYesNo(t) {
  const s = t.trim();
  if (YES_RE.test(s)) return "yes";
  if (NO_RE.test(s)) return "no";
  return null;
}

function parseReach(t) {
  const m = /^\s*([1-4])\b/.exec(t);
  if (m) return Number(m[1]);
  const s = t.toLowerCase();
  if (/भारत|india/.test(s)) return 4;
  if (/मध्य|\bmp\b|madhya/.test(s)) return 3;
  if (/इंदौर|indore/.test(s)) return 2;
  if (/क्षेत्र|area|इलाक/.test(s)) return 1;
  return null;
}

function parseEmail(t) {
  if (NO_RE.test(t.trim()) || /^(नहीं है|nahi hai|no email|none)$/i.test(t.trim())) return "none";
  const m = /[\w.+-]+@[\w-]+(\.[\w-]+)+/.exec(t);
  return m ? m[0].toLowerCase() : null;
}

function looksLikeQuestion(t) {
  return /\?|price|charge|fee|cost|kitna|kitne|कितना|कितने|पैसा|पैसे|paisa|kaise|कैसे|kya hai|क्या है|commission|कमीशन/i.test(t);
}

const usableText = t => t.length >= 2 && /[\p{L}\p{N}]/u.test(t) && !looksLikeQuestion(t);

function sourceOf(msg) {
  const ctx = msg.message?.extendedTextMessage?.contextInfo || msg.message?.contextInfo;
  return ctx && (ctx.externalAdReply || ctx.conversionSource || ctx.entryPointConversionSource) ? "ad" : "whatsapp";
}

function resolvePhone(msg) {
  const jid = msg.key.remoteJid;
  return jidToPhone(jid.endsWith("@lid") ? (msg.key.remoteJidAlt || "") : jid);
}

// ---------- sending ----------

function say(jid, number, text) {
  if (state.paused()) return Promise.resolve(null);
  return outbound.send(jid, { text }, { number });
}

async function startQuestions(jid, number) {
  await sheets.upsert(number, { status: "ASK_OWNER", language: "hi" });
  await say(jid, number, T.start);
  return say(jid, number, T.owner);
}

// ---------- the flow ----------

async function handleDM(sock, msg) {
  msg = { ...msg, message: inbound.unwrap(normalizeMessageContent(msg.message) || msg.message) };
  const jid = msg.key.remoteJid;
  const number = resolvePhone(msg);
  if (!number) return console.error(`[dm] cannot resolve the number for ${jid}`);
  if (number === cfg.BOT_PHONE) return;

  const text = clean(textOf(msg.message));
  const blocked = loopGuard.isBlocked(number);
  const automated = !blocked && loopGuard.isAutomatedShape(msg.message);
  const sys = blocked || automated ? null : inbound.systemEventType(msg.message);
  const dup = !blocked && !automated && !sys && inbound.alreadyHandled(number, msg.key.id);
  sheets.logMessage(number, "IN", text || (sys ? `[${sys}]` : "[media]"));
  if (blocked || automated || sys || dup) return;

  // The ad's opening text arriving late, after we already started: skip.
  const fp = inbound.fingerprint(msg.message, text);
  if (inbound.repeatsFirst(number, fp)) return;

  const timer = placeholderTimers.get(number);
  if (timer) { clearTimeout(timer); placeholderTimers.delete(number); }

  let rec = sheets.get(number);
  if (rec && ["MUTED", "HUMAN"].includes(rec.status)) return;

  if (loopGuard.recordInbound(number)) {
    await sheets.upsert(number, { status: "MUTED", notes: "too many messages (bot?)" });
    return alerts.post(`🤖 +${number} बहुत तेज़ी से संदेश भेज रहा था (शायद कोई बॉट), इसलिए बॉट ने जवाब देना बंद किया।`);
  }

  if (rec && rec.status === "OPTED_OUT") return;

  if (text && isStop(text)) {
    await sheets.upsert(number, { status: "OPTED_OUT" });
    return say(jid, number, T.stopped);
  }

  // First contact (or someone from the old flow who never finished): welcome.
  if (!rec || !rec.status || rec.status === "NEW" || /^ASK_(LANG|CATEGORY|AREA)$/.test(rec.status)) {
    inbound.rememberFirst(number, fp);
    await sheets.upsert(number, {
      status: "ASK_OPEN", whatsapp_name: msg.pushName || (rec && rec.whatsapp_name) || "",
      source: (rec && rec.source) || sourceOf(msg), language: "hi"
    });
    return say(jid, number, T.welcome);
  }

  const before = rec.status;

  if (rec.status === "ASK_OPEN" || rec.status === "DECLINED") {
    const yn = text ? parseYesNo(text) : null;
    if (yn === "yes") return startQuestions(jid, number);
    if (rec.status === "DECLINED") {
      if (text) await alerts.message(rec, text);
      return; // said no earlier; only a clear yes restarts
    }
    if (yn === "no") {
      await sheets.upsert(number, { status: "DECLINED" });
      return say(jid, number, T.declined);
    }
    if (text && looksLikeQuestion(text)) {
      await alerts.message(rec, text);
      return say(jid, number, `${T.question}\n\nक्या आप अपना स्टोर खोलना चाहते हैं?\n👉 *1* हाँ   *2* नहीं`);
    }
    if (loopGuard.recordOutcome(number, before, before, text)) {
      await sheets.upsert(number, { status: "MUTED", notes: "same reply again and again (bot?)" });
      return;
    }
    return say(jid, number, T.pickYesNo);
  }

  if (rec.status === "DONE") {
    if (text) await alerts.message(rec, text);
    const last = lastAfterReply.get(number) || 0;
    if (Date.now() - last >= cfg.DONE_REPLY_EVERY_MS) {
      lastAfterReply.set(number, Date.now());
      return say(jid, number, T.after);
    }
    return;
  }

  if (!STEPS.includes(rec.status)) return; // unknown status typed by hand: leave it

  const step = rec.status;
  if (!text) return say(jid, number, `${T.media}\n\n${QUESTION[step]}`);

  if (looksLikeQuestion(text)) {
    await alerts.message(rec, text);
    return say(jid, number, `${T.question}\n\n${QUESTION[step]}`);
  }

  let value = null;
  let retry = null;
  if (YES_NO.has(step)) {
    value = parseYesNo(text);
    retry = T.pickYesNo;
  } else if (step === "ASK_REACH") {
    const n = parseReach(text);
    value = n ? REACH[n - 1] : null;
    retry = T.pickNumber(4);
  } else if (step === "ASK_EMAIL") {
    value = parseEmail(text);
    retry = T.badEmail;
  } else {
    value = usableText(text) ? text.slice(0, 160) : null;
    retry = T.tooShort;
  }

  if (!value) {
    if (loopGuard.recordOutcome(number, before, before, text)) {
      await sheets.upsert(number, { status: "MUTED", notes: "same reply again and again (bot?)" });
      return;
    }
    return say(jid, number, `${retry}\n\n${QUESTION[step]}`);
  }

  const next = STEPS[STEPS.indexOf(step) + 1] || "DONE";
  const patch = { [FIELD[step]]: value, status: next };
  if (next === "DONE") { patch.completed_at = sheets.istStamp(); patch.alerted = "done"; }
  rec = await sheets.upsert(number, patch);
  loopGuard.recordOutcome(number, before, next, text);

  if (next === "DONE") {
    await say(jid, number, T.done(rec.owner_name || "", rec.shop_name || ""));
    return alerts.newSeller(rec);
  }
  return say(jid, number, QUESTION[next]);
}

// An ad click arrives as an empty placeholder; the text follows from the
// phone. If it never comes, start the chat anyway.
function handlePlaceholder(sock, msg) {
  const jid = msg.key.remoteJid;
  const number = resolvePhone(msg);
  if (!number || loopGuard.isBlocked(number) || sheets.get(number) || placeholderTimers.has(number)) return;
  const t = setTimeout(() => {
    placeholderTimers.delete(number);
    if (sheets.get(number)) return;
    handleDM(sock, {
      key: { ...msg.key, id: `placeholder-${msg.key.id}` }, pushName: msg.pushName,
      message: { extendedTextMessage: { text: "", contextInfo: { externalAdReply: {} } } }
    }).catch(e => console.error("[dm] placeholder start failed:", e.message));
  }, cfg.PLACEHOLDER_WAIT_MS);
  if (t.unref) t.unref();
  placeholderTimers.set(number, t);
}

// Someone typed in a seller's chat from the phone: hand the chat to them.
async function handleOwnMessage(msg) {
  const number = resolvePhone(msg);
  if (!number || number === cfg.BOT_PHONE) return false;
  if (outbound.isOwnSend(msg.key.id) || outbound.isRecentBotText(msg.key.remoteJid, textOf(msg.message))) return false;
  const rec = sheets.get(number);
  if (!rec || ["HUMAN", "OPTED_OUT", "MUTED"].includes(rec.status)) return false;
  await sheets.upsert(number, { status: "HUMAN", notes: `taken over by hand from ${rec.status}` });
  sheets.logMessage(number, "OUT (by hand)", textOf(msg.message));
  return true;
}

// Every 10 minutes: people who stopped halfway, after they gave at least their name.
function checkPartials(now = Date.now()) {
  for (const rec of sheets.all()) {
    if (!STEPS.includes(rec.status) || rec.status === "ASK_OWNER" || rec.alerted) continue;
    const last = Date.parse(String(rec.updated_at).replace(" ", "T") + ":00+05:30");
    if (Number.isFinite(last) && now - last >= cfg.PARTIAL_AFTER_MS) {
      sheets.upsert(rec.number, { alerted: "partial" });
      alerts.partial(rec);
    }
  }
}

// Every 10 minutes: one reminder to people who got the welcome but never
// answered yes/no (Vishesh, 29 Nov 2026). Once per number, 9 AM to 9 PM IST.
function checkNudges(now = Date.now()) {
  const istHour = new Date(now + 5.5 * 3600e3).getUTCHours();
  if (istHour < cfg.NUDGE_HOURS[0] || istHour >= cfg.NUDGE_HOURS[1] || state.paused()) return 0;
  let n = 0;
  for (const rec of sheets.all()) {
    if (rec.status !== "ASK_OPEN" || rec.nudged || loopGuard.isBlocked(rec.number)) continue;
    const last = Date.parse(String(rec.updated_at).replace(" ", "T") + ":00+05:30");
    if (!Number.isFinite(last) || now - last < cfg.NUDGE_AFTER_MS) continue;
    sheets.upsert(rec.number, { nudged: sheets.istStamp(now) }); // marked before sending: never twice
    outbound.send(`${rec.number}@s.whatsapp.net`, { text: T.nudge }, { number: rec.number });
    n++;
  }
  return n;
}

function _reset() {
  lastAfterReply.clear();
  for (const t of placeholderTimers.values()) clearTimeout(t);
  placeholderTimers.clear();
}

module.exports = { handleDM, handlePlaceholder, handleOwnMessage, checkPartials, checkNudges, parseYesNo, parseReach, parseEmail, isStop, _reset };
