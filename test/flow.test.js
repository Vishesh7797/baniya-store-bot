const test = require("node:test");
const assert = require("node:assert");

const cfg = require("../config");
const sheets = require("../services/sheets");
const state = require("../services/state");
const outbound = require("../utils/outbound");
const dm = require("../handlers/dmHandler");
const { handleSelf } = require("../handlers/selfCommands");

cfg.PLACEHOLDER_WAIT_MS = 30;

let sent = [];
let idn = 0;
const fakeSock = {
  sendMessage: async (jid, content) => { sent.push({ jid, text: content.text }); return { key: { id: `bot-${++idn}` } }; }
};

async function setup() {
  await sheets.init({ memory: true });
  state._reset();
  outbound._reset();
  dm._reset();
  require("../utils/loopGuard").reset(SELLER);
  outbound.bind(fakeSock);
  outbound.setConnected(true);
  sent = [];
}

const SELLER = "919876543210";
const JID = `${SELLER}@s.whatsapp.net`;
const SELF = `${cfg.BOT_PHONE}@s.whatsapp.net`;
let mid = 0;
const msg = (text, extra = {}) => ({
  key: { remoteJid: JID, id: `in-${++mid}`, fromMe: false }, pushName: "Ramesh",
  message: { conversation: text }, ...extra
});
const settle = () => new Promise(r => setTimeout(r, 1500 * 2 + 600));
async function say(text) { await dm.handleDM(fakeSock, msg(text)); }
async function waitQueue() { for (let i = 0; i < 60; i++) { await new Promise(r => setTimeout(r, 100)); } }
const toSeller = () => sent.filter(s => s.jid === JID).map(s => s.text);
const toSelf = () => sent.filter(s => s.jid === SELF).map(s => s.text);

test("full Hindi sign-up from an ad, with alert", { timeout: 60000 }, async () => {
  await setup();
  await dm.handleDM(fakeSock, msg("Hi, I want to know more", {
    message: { extendedTextMessage: { text: "Hi, I want to know more", contextInfo: { externalAdReply: { title: "ad" } } } }
  }));
  assert.equal(sheets.get(SELLER).status, "ASK_LANG");
  assert.equal(sheets.get(SELLER).source, "ad");
  await say("1");
  assert.equal(sheets.get(SELLER).language, "hi");
  await say("गुप्ता किराना स्टोर");
  await say("रमेश गुप्ता");
  await say("विजय नगर");
  await say("1");
  await say("हाँ");
  await say("2");
  const rec = sheets.get(SELLER);
  assert.equal(rec.status, "DONE");
  assert.equal(rec.shop_name, "गुप्ता किराना स्टोर");
  assert.equal(rec.category, "किराना / जनरल स्टोर");
  assert.equal(rec.home_delivery, "yes");
  assert.equal(rec.whatsapp_orders, "no");
  await waitQueue();
  const out = toSeller();
  assert.match(out[0], /भाषा चुनें/);
  assert.match(out[1], /ऑनलाइन/);
  assert.match(out.at(-1), /रमेश गुप्ता जी ✅/);
  const alert = toSelf().at(-1);
  assert.match(alert, /नई दुकान जुड़ी/);
  assert.match(alert, /\+919876543210/);
  assert.match(alert, /ad से/);
});

test("English, bad choices, a price question mid-flow, STOP", { timeout: 60000 }, async () => {
  await setup();
  await say("hello");
  await say("2");
  assert.equal(sheets.get(SELLER).language, "en");
  await say("how much does it cost?");
  assert.equal(sheets.get(SELLER).status, "ASK_SHOP");
  await say("Sharma Dairy");
  await say("Anil");
  await say("Scheme 54");
  await say("9");
  assert.equal(sheets.get(SELLER).status, "ASK_CATEGORY");
  await say("milk");
  assert.equal(sheets.get(SELLER).category, "डेयरी / दूध");
  await say("stop");
  assert.equal(sheets.get(SELLER).status, "OPTED_OUT");
  const before = sent.length;
  await say("hello again");
  await waitQueue();
  const out = toSeller();
  assert.ok(out.some(t => /answer that on a call/.test(t)));
  assert.ok(out.some(t => /number from \*1\* to \*5\*/.test(t)));
  assert.match(out.at(-1), /not get any more messages/);
  assert.equal(sent.filter(s => s.jid === JID).length, out.length);
  assert.ok(sent.length >= before);
});

test("Devanagari first message skips the language question; unclear language defaults to Hindi", { timeout: 60000 }, async () => {
  await setup();
  await say("नमस्ते, जानकारी चाहिए");
  assert.equal(sheets.get(SELLER).status, "ASK_SHOP");
  assert.equal(sheets.get(SELLER).language, "hi");

  await setup();
  await say("hello");
  await say("ok");
  assert.equal(sheets.get(SELLER).status, "ASK_LANG");
  await say("ok ok");
  assert.equal(sheets.get(SELLER).language, "hi");
});

test("typing by hand from the phone hands the chat over; BOT gives it back", { timeout: 60000 }, async () => {
  await setup();
  await say("hi there 1");
  await say("1");
  await dm.handleOwnMessage({ key: { remoteJid: JID, id: "phone-1", fromMe: true }, message: { conversation: "Namaste ji, main call karta hoon" } });
  assert.equal(sheets.get(SELLER).status, "HUMAN");
  const n = sent.length;
  await say("Gupta Stores");
  assert.equal(sent.length, n);
  await handleSelf("BOT 9876543210");
  assert.equal(sheets.get(SELLER).status, "ASK_SHOP");
});

test("the bot's own echo is not a takeover", { timeout: 60000 }, async () => {
  await setup();
  await say("hi there 2");
  await waitQueue();
  const took = await dm.handleOwnMessage({ key: { remoteJid: JID, id: "unknown", fromMe: true }, message: { conversation: toSeller()[0] } });
  assert.equal(took, false);
  assert.equal(sheets.get(SELLER).status, "ASK_LANG");
});

test("PAUSE stops replies, an ad click with no text still starts the chat", { timeout: 60000 }, async () => {
  await setup();
  await handleSelf("PAUSE");
  await say("hi there 3");
  await waitQueue();
  assert.equal(toSeller().length, 0);
  await handleSelf("RESUME");

  await setup();
  dm.handlePlaceholder(fakeSock, { key: { remoteJid: JID, id: "ph1", fromMe: false }, pushName: "X" });
  await new Promise(r => setTimeout(r, 200));
  assert.equal(sheets.get(SELLER).status, "ASK_LANG");
  assert.equal(sheets.get(SELLER).source, "ad");
});

test("partial alert after 2 hours of silence, once", { timeout: 60000 }, async () => {
  await setup();
  await say("hi there 4");
  await say("1");
  await say("Jain General Store");
  const later = Date.now() + 3 * 3600e3;
  dm.checkPartials(later);
  dm.checkPartials(later);
  await waitQueue();
  assert.equal(toSelf().filter(t => /अधूरा/.test(t)).length, 1);
});

test("parsers", () => {
  assert.equal(dm.parseLang("१"), null); // raw; clean() converts digits before this
  assert.equal(dm.parseChoice("ASK_DELIVERY", "haan ji"), 1);
  assert.equal(dm.parseChoice("ASK_DELIVERY", "नहीं"), 2);
  assert.equal(dm.parseChoice("ASK_CATEGORY", "sabzi"), 3);
  assert.ok(dm.isStop("STOP"));
  assert.ok(!dm.isStop("how do I stop orders at night"));
});
