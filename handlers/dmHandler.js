// Seller sign-up flow, one chat at a time.
//
// NEW -> ASK_LANG -> ASK_SHOP -> ASK_OWNER -> ASK_AREA -> ASK_CATEGORY
//     -> ASK_DELIVERY -> ASK_WA_ORDERS -> DONE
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
const { T, CATEGORIES } = require("../utils/messages");

const STEPS = ["ASK_SHOP", "ASK_OWNER", "ASK_AREA", "ASK_CATEGORY", "ASK_DELIVERY", "ASK_WA_ORDERS"];
const QUESTION_KEY = {
  ASK_SHOP: "shop", ASK_OWNER: "owner", ASK_AREA: "area",
  ASK_CATEGORY: "category", ASK_DELIVERY: "delivery", ASK_WA_ORDERS: "waOrders"
};
const FIELD = {
  ASK_SHOP: "shop_name", ASK_OWNER: "owner_name", ASK_AREA: "area",
  ASK_CATEGORY: "category", ASK_DELIVERY: "home_delivery", ASK_WA_ORDERS: "whatsapp_orders"
};
const CHOICE_MAX = { ASK_CATEGORY: 5, ASK_DELIVERY: 2, ASK_WA_ORDERS: 2 };

const langMisses = new Map();     // number -> wrong answers to the language question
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

function parseLang(t) {
  const s = t.toLowerCase();
  if (/^1\b/.test(s) || /हिंदी|हिन्दी|hindi/.test(s)) return "hi";
  if (/^2\b/.test(s) || /^(english|eng|अंग्रेज़ी|अंग्रेजी)/.test(s)) return "en";
  return null;
}

function parseChoice(step, t) {
  const s = t.toLowerCase();
  const max = CHOICE_MAX[step];
  const m = /^\s*(\d)\b/.exec(s);
  if (m) {
    const n = Number(m[1]);
    return n >= 1 && n <= max ? n : null;
  }
  if (max === 2) {
    const END = "(?=$|[\\s,.!])";
    if (new RegExp(`^(ha+n?|haa|yes|y|ji|हाँ|हां|हा|जी|ok)${END}`, "u").test(s)) return 1;
    if (new RegExp(`^(no|nahi|nhi|na|नहीं|नही|ना)${END}`, "u").test(s)) return 2;
    return null;
  }
  // Category by word
  const words = [
    /kirana|किराना|general|जनरल|grocery|ग्रोसरी|provision/,
    /dairy|डेयरी|milk|दूध|doodh/,
    /fruit|फल|sabzi|sabji|सब्ज़ी|सब्जी|vegetable/,
    /medical|मेडिकल|pharma|chemist|दवा/
  ];
  const i = words.findIndex(r => r.test(s));
  return i >= 0 ? i + 1 : null;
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

function question(lang, step) { return T[lang][QUESTION_KEY[step]]; }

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
    return say(jid, number, T[(rec && rec.language) || "hi"].stopped);
  }

  // First contact
  if (!rec || !rec.status || rec.status === "NEW") {
    inbound.rememberFirst(number, fp);
    rec = await sheets.upsert(number, {
      status: "ASK_LANG", whatsapp_name: msg.pushName || "", source: sourceOf(msg)
    });
    // A first message already in Devanagari: Hindi, no language question.
    if (/[ऀ-ॿ]/.test(text) && !parseLang(text)) {
      return startQuestions(jid, number, "hi");
    }
    return say(jid, number, T.chooseLang);
  }

  const before = rec.status;

  if (rec.status === "ASK_LANG") {
    const lang = text ? parseLang(text) : null;
    if (lang) return startQuestions(jid, number, lang);
    const misses = (langMisses.get(number) || 0) + 1;
    langMisses.set(number, misses);
    if (misses >= 2 || /[ऀ-ॿ]/.test(text)) return startQuestions(jid, number, "hi");
    return say(jid, number, T.langAgain);
  }

  const lang = rec.language === "en" ? "en" : "hi";

  if (rec.status === "DONE") {
    if (text) await alerts.message(rec, text);
    const last = lastAfterReply.get(number) || 0;
    if (Date.now() - last >= cfg.DONE_REPLY_EVERY_MS) {
      lastAfterReply.set(number, Date.now());
      return say(jid, number, T[lang].after);
    }
    return;
  }

  if (!STEPS.includes(rec.status)) return; // unknown status typed by hand: leave it

  const step = rec.status;
  if (!text) return say(jid, number, `${T[lang].media}\n\n${question(lang, step)}`);

  if (looksLikeQuestion(text)) {
    await alerts.message(rec, text);
    return say(jid, number, `${T[lang].question}\n\n${question(lang, step)}`);
  }

  let value;
  if (CHOICE_MAX[step]) {
    const n = parseChoice(step, text);
    if (!n) {
      if (loopGuard.recordOutcome(number, before, before, text)) {
        await sheets.upsert(number, { status: "MUTED", notes: "same reply again and again (bot?)" });
        return;
      }
      return say(jid, number, `${T[lang].pickNumber(CHOICE_MAX[step])}\n\n${question(lang, step)}`);
    }
    value = step === "ASK_CATEGORY" ? CATEGORIES.hi[n - 1] : n === 1 ? "yes" : "no";
  } else {
    if (!usableText(text)) return say(jid, number, `${T[lang].tooShort}\n\n${question(lang, step)}`);
    value = text.slice(0, 120);
  }

  const next = STEPS[STEPS.indexOf(step) + 1] || "DONE";
  const patch = { [FIELD[step]]: value, status: next };
  if (next === "DONE") { patch.completed_at = sheets.istStamp(); patch.alerted = "done"; }
  rec = await sheets.upsert(number, patch);
  loopGuard.recordOutcome(number, before, next, text);

  if (next === "DONE") {
    await say(jid, number, T[lang].done(rec.owner_name || "", rec.shop_name || ""));
    return alerts.newSeller(rec);
  }
  return say(jid, number, question(lang, next));
}

async function startQuestions(jid, number, lang) {
  langMisses.delete(number);
  await sheets.upsert(number, { language: lang, status: "ASK_SHOP" });
  await say(jid, number, T[lang].pitch);
  return say(jid, number, T[lang].shop);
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

// Every 10 minutes: people who stopped halfway, after they answered at least one question.
function checkPartials(now = Date.now()) {
  for (const rec of sheets.all()) {
    if (!STEPS.includes(rec.status) || rec.status === "ASK_SHOP" || rec.alerted) continue;
    const last = Date.parse(String(rec.updated_at).replace(" ", "T") + ":00+05:30");
    if (Number.isFinite(last) && now - last >= cfg.PARTIAL_AFTER_MS) {
      sheets.upsert(rec.number, { alerted: "partial" });
      alerts.partial(rec);
    }
  }
}

function _reset() {
  langMisses.clear(); lastAfterReply.clear();
  for (const t of placeholderTimers.values()) clearTimeout(t);
  placeholderTimers.clear();
}

module.exports = { handleDM, handlePlaceholder, handleOwnMessage, checkPartials, parseChoice, parseLang, isStop, _reset };
