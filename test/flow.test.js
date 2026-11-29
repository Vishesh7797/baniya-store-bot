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

const SELLER = "919876543210";
const JID = `${SELLER}@s.whatsapp.net`;
const SELF = `${cfg.BOT_PHONE}@s.whatsapp.net`;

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

let mid = 0;
const msg = (text, extra = {}) => ({
  key: { remoteJid: JID, id: `in-${++mid}`, fromMe: false }, pushName: "Ramesh",
  message: { conversation: text }, ...extra
});
async function say(text) { await dm.handleDM(fakeSock, msg(text)); }
async function waitQueue() { for (let i = 0; i < 60; i++) await new Promise(r => setTimeout(r, 100)); }
const toSeller = () => sent.filter(s => s.jid === JID).map(s => s.text);
const toSelf = () => sent.filter(s => s.jid === SELF).map(s => s.text);
let opener = 0;
const hello = () => say(`नमस्ते ${++opener}`);

test("full sign-up from an ad, with alert", { timeout: 60000 }, async () => {
  await setup();
  await dm.handleDM(fakeSock, msg("Hello! Can I get more info on this?", {
    message: { extendedTextMessage: { text: "Hello! Can I get more info on this?", contextInfo: { externalAdReply: { title: "ad" } } } }
  }));
  assert.equal(sheets.get(SELLER).status, "ASK_OPEN");
  assert.equal(sheets.get(SELLER).source, "ad");
  await say("हाँ");
  assert.equal(sheets.get(SELLER).status, "ASK_OWNER");
  await say("रमेश गुप्ता");
  await say("गुप्ता किराना स्टोर");
  await say("1");
  await say("45, विजय नगर, इंदौर");
  await say("Ramesh.Gupta@Gmail.com");
  await say("नहीं");
  await say("हां जी");
  await say("2");
  const rec = sheets.get(SELLER);
  assert.equal(rec.status, "DONE");
  assert.equal(rec.owner_name, "रमेश गुप्ता");
  assert.equal(rec.shop_name, "गुप्ता किराना स्टोर");
  assert.equal(rec.gst, "yes");
  assert.equal(rec.area, "45, विजय नगर, इंदौर");
  assert.equal(rec.email, "ramesh.gupta@gmail.com");
  assert.equal(rec.whatsapp_orders, "no");
  assert.equal(rec.home_delivery, "yes");
  assert.equal(rec.reach, "पूरे इंदौर में");
  await waitQueue();
  const out = toSeller();
  assert.match(out[0], /ONDC/);
  assert.match(out.at(-1), /रमेश गुप्ता जी/);
  assert.match(out.at(-1), /गुप्ता किराना स्टोर/);
  const alert = toSelf().at(-1);
  assert.match(alert, /नई दुकान जुड़ी/);
  assert.match(alert, /GST: हाँ/);
  assert.match(alert, /पूरे इंदौर में/);
  assert.match(alert, /ad से/);
});

test("no, then a later yes restarts; anything else after no gets no reply", { timeout: 60000 }, async () => {
  await setup();
  await hello();
  await say("नहीं");
  assert.equal(sheets.get(SELLER).status, "DECLINED");
  await waitQueue();
  const n = toSeller().length;
  await say("ठीक");
  await waitQueue();
  assert.equal(toSeller().length, n);
  await say("हाँ");
  assert.equal(sheets.get(SELLER).status, "ASK_OWNER");
});

test("email can be skipped; bad email and bad numbers are asked again; price question", { timeout: 60000 }, async () => {
  await setup();
  await hello();
  await say("yes");
  await say("Anil");
  await say("Sharma Dairy");
  await say("kitna charge hai?");
  assert.equal(sheets.get(SELLER).status, "ASK_GST");
  await say("2");
  await say("Scheme 54, Indore");
  await say("anil at gmail");
  assert.equal(sheets.get(SELLER).status, "ASK_EMAIL");
  await say("नहीं है");
  assert.equal(sheets.get(SELLER).email, "none");
  await say("1");
  await say("1");
  await say("9");
  assert.equal(sheets.get(SELLER).status, "ASK_REACH");
  await say("पूरे भारत में");
  assert.equal(sheets.get(SELLER).reach, "पूरे भारत में");
  await waitQueue();
  const out = toSeller();
  assert.ok(out.some(t => /टीम कॉल पर देगी/.test(t)));
  assert.ok(out.some(t => /ईमेल सही नहीं/.test(t)));
  assert.ok(out.some(t => /\*1\* से \*4\*/.test(t)));
});

test("STOP is permanent", { timeout: 60000 }, async () => {
  await setup();
  await hello();
  await say("stop");
  assert.equal(sheets.get(SELLER).status, "OPTED_OUT");
  await waitQueue();
  const n = sent.length;
  await say("हाँ");
  await waitQueue();
  assert.equal(sheets.get(SELLER).status, "OPTED_OUT");
  assert.equal(sent.length, n);
});

test("typing by hand from the phone hands the chat over; BOT gives it back", { timeout: 60000 }, async () => {
  await setup();
  await hello();
  await say("1");
  await dm.handleOwnMessage({ key: { remoteJid: JID, id: "phone-1", fromMe: true }, message: { conversation: "Namaste ji, main call karta hoon" } });
  assert.equal(sheets.get(SELLER).status, "HUMAN");
  const n = sent.length;
  await say("Gupta Stores");
  assert.equal(sent.length, n);
  await handleSelf("BOT 9876543210");
  assert.equal(sheets.get(SELLER).status, "ASK_OWNER");
});

test("the bot's own echo is not a takeover", { timeout: 60000 }, async () => {
  await setup();
  await hello();
  await waitQueue();
  const took = await dm.handleOwnMessage({ key: { remoteJid: JID, id: "unknown", fromMe: true }, message: { conversation: toSeller()[0] } });
  assert.equal(took, false);
  assert.equal(sheets.get(SELLER).status, "ASK_OPEN");
});

test("PAUSE stops replies; an ad click with no text still starts the chat", { timeout: 60000 }, async () => {
  await setup();
  await handleSelf("PAUSE");
  await hello();
  await waitQueue();
  assert.equal(toSeller().length, 0);
  await handleSelf("RESUME");

  await setup();
  dm.handlePlaceholder(fakeSock, { key: { remoteJid: JID, id: "ph1", fromMe: false }, pushName: "X" });
  await new Promise(r => setTimeout(r, 200));
  assert.equal(sheets.get(SELLER).status, "ASK_OPEN");
  assert.equal(sheets.get(SELLER).source, "ad");
});

test("partial alert after 2 hours of silence, once", { timeout: 60000 }, async () => {
  await setup();
  await hello();
  await say("1");
  await say("Mahesh Jain");
  const later = Date.now() + 3 * 3600e3;
  dm.checkPartials(later);
  dm.checkPartials(later);
  await waitQueue();
  assert.equal(toSelf().filter(t => /अधूरा/.test(t)).length, 1);
});

test("parsers", () => {
  assert.equal(dm.parseYesNo("हाँ जी"), "yes");
  assert.equal(dm.parseYesNo("नहीं"), "no");
  assert.equal(dm.parseYesNo("1"), "yes");
  assert.equal(dm.parseYesNo("maybe"), null);
  assert.equal(dm.parseReach("3"), 3);
  assert.equal(dm.parseReach("पूरे मध्यप्रदेश में"), 3);
  assert.equal(dm.parseEmail("mera email a.b@x.co.in hai"), "a.b@x.co.in");
  assert.equal(dm.parseEmail("abc"), null);
  assert.ok(dm.isStop("STOP"));
  assert.ok(!dm.isStop("how do I stop orders at night"));
});

test("one reminder to people who never answered the welcome, daytime only", { timeout: 60000 }, async () => {
  await setup();
  await hello();
  const t0 = Date.now();
  // 3 hours later at 1 PM IST-ish: find a daytime instant 3h+ after now
  let at = t0 + 3 * 3600e3;
  while (true) { const h = new Date(at + 5.5 * 3600e3).getUTCHours(); if (h >= 10 && h < 20) break; at += 3600e3; }
  let night = t0 + 3 * 3600e3;
  while (new Date(night + 5.5 * 3600e3).getUTCHours() !== 23) night += 3600e3;
  assert.equal(dm.checkNudges(night), 0);
  assert.equal(dm.checkNudges(at), 1);
  assert.equal(dm.checkNudges(at + 3600e3), 0);
  await waitQueue();
  assert.equal(toSeller().filter(t => /ONDC पर अपना ऑनलाइन स्टोर\* खोलना चाहते/.test(t)).length, 1);
  await say("1");
  assert.equal(sheets.get(SELLER).status, "ASK_OWNER");
});

test("Sheet timestamps without a leading zero still parse", () => {
  const a = sheets.parseStamp("2026-11-29 7:52");
  const b = sheets.parseStamp("2026-11-29 07:52");
  assert.ok(Number.isFinite(a));
  assert.equal(a, b);
  assert.equal(new Date(a).toISOString(), "2026-11-29T02:22:00.000Z");
});
