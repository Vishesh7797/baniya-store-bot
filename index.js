require("dotenv").config();
const {
  default: makeWASocket, useMultiFileAuthState, DisconnectReason
} = require("@whiskeysockets/baileys");
const { resolveWaVersion, reconnectDelayMs } = require("./utils/waVersion");
const pino = require("pino");
const qrcode = require("qrcode-terminal");
const express = require("express");
const path = require("path");

const cfg = require("./config");
const sheets = require("./services/sheets");
const state = require("./services/state");
const outbound = require("./utils/outbound");
const inbound = require("./utils/inbound");
const { jidToPhone } = require("./utils/parse");
const { handleDM, handlePlaceholder, handleOwnMessage, checkPartials, checkNudges } = require("./handlers/dmHandler");
const { handleSelf } = require("./handlers/selfCommands");
const VERSION = require("./package.json").version;

// The WhatsApp login lives here (Railway volume mounted at /data).
// Never change AUTH_DIR or detach the volume: the number would have to be linked again.
const AUTH_DIR = process.env.AUTH_DIR || "./auth";
let pairingCode = null;
let lastQr = null;

outbound.onSend((jid, content, meta) => {
  const number = meta.number || jidToPhone(jid);
  if (number && !meta.alert) sheets.logMessage(number, cfg.dryRun() ? "OUT (dry run)" : "OUT", content.text || "[media]");
});

function isSelfChat(sock, jid) {
  const me = sock.user || {};
  const ids = [me.id, me.lid].filter(Boolean).map(j => j.split(":")[0].split("@")[0]);
  return ids.includes(String(jid).split("@")[0]) || jidToPhone(jid) === cfg.BOT_PHONE;
}

let failures = 0; // connection failures in a row, for the reconnect backoff

// A failed start (version lookup, auth folder) is retried with the same backoff.
function scheduleConnect(ms) {
  setTimeout(() => connect().catch(e => {
    failures++;
    console.error(`[wa] start failed: ${e.message}`);
    scheduleConnect(reconnectDelayMs(failures));
  }), ms);
}

async function connect() {
  const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version, source } = await resolveWaVersion();
  console.log(`[wa] WhatsApp Web version ${version ? version.join(".") : "Baileys default"} (${source})`);
  const sock = makeWASocket({ version, auth, logger: pino({ level: "warn" }), markOnlineOnConnect: false });
  outbound.bind(sock);
  sock.ev.on("creds.update", saveCreds);

  // First link: an 8-character code for "Link with phone number instead".
  if (!sock.authState.creds.registered && process.env.PAIRING_PHONE) {
    setTimeout(async () => {
      try {
        pairingCode = await sock.requestPairingCode(process.env.PAIRING_PHONE.replace(/\D/g, ""));
        console.log(`\n==============================\nPAIRING CODE: ${pairingCode}\n==============================\n`);
      } catch (e) { console.error("[wa] pairing code failed:", e.message); }
    }, 4000);
  }

  sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
    if (qr) lastQr = qr;
    if (qr && !process.env.PAIRING_PHONE) {
      console.log("Scan this QR on the bot phone (WhatsApp, Linked devices):");
      qrcode.generate(qr, { small: true });
    }
    if (connection === "open") {
      pairingCode = null; lastQr = null;
      outbound.setConnected(true);
      failures = 0;
      console.log("[wa] connected");
    }
    if (connection === "close") {
      outbound.setConnected(false);
      const code = lastDisconnect?.error?.output?.statusCode;
      // 401 = this login is dead (logged out, or a half-finished link).
      // Clear it and start fresh, so /link shows a new QR. No volume wipe needed.
      if (code === DisconnectReason.loggedOut) {
        console.error("[wa] login is dead (401): clearing it, a new QR will be on /link");
        try { require("fs").rmSync(AUTH_DIR, { recursive: true, force: true }); } catch (e) { console.error("[wa] clear failed:", e.message); }
        scheduleConnect(3000);
      } else {
        failures++;
        const wait = reconnectDelayMs(failures);
        console.log(`[wa] disconnected (${code}), reconnecting in ${Math.round(wait / 1000)}s`);
        scheduleConnect(wait);
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const msg of messages) {
      try {
        const jid = msg.key.remoteJid;
        if (!jid || jid === "status@broadcast" || jid.endsWith("@g.us") || jid.endsWith("@newsletter")) continue;
        if (!msg.message) {
          if (inbound.isPlaceholder(msg)) handlePlaceholder(sock, msg);
          continue;
        }
        if (msg.key.fromMe) {
          if (outbound.isOwnSend(msg.key.id)) continue;
          const m = inbound.unwrap(msg.message);
          const text = m.conversation || m.extendedTextMessage?.text || "";
          if (isSelfChat(sock, jid)) await handleSelf(text);
          else if (text || m.imageMessage || m.audioMessage) await handleOwnMessage(msg);
          continue;
        }
        await handleDM(sock, msg);
      } catch (e) {
        console.error("[router] handler error:", e);
      }
    }
  });
}

async function main() {
  await sheets.init();
  state.init(path.dirname(AUTH_DIR));
  await connect();
  setInterval(() => { try { checkPartials(); } catch (e) { console.error("[partials]", e.message); }
    try { const n = checkNudges(); if (n) console.log(`[nudge] sent ${n}`); } catch (e) { console.error("[nudge]", e.message); } }, 10 * 60 * 1000);

  const app = express();
  app.get("/", (_req, res) => {
    const wa = outbound.isConnected();
    let body = `baniya-store-bot ${wa ? "ok" : "WHATSAPP OFFLINE"} v${VERSION} wa=${wa ? "connected" : "OFFLINE"} ` +
      `paused=${state.paused() ? "yes" : "no"} dry_run=${cfg.dryRun() ? "on" : "off"} sellers=${sheets.all().length} done=${sheets.all().filter(r => r.status === "DONE").length} midway=${sheets.all().filter(r => /^ASK_(OWNER|SHOP|GST|ADDRESS|EMAIL|WA_ORDERS|DELIVERY|REACH)$/.test(r.status)).length} no_reply=${sheets.all().filter(r => r.status === "ASK_OPEN").length} declined=${sheets.all().filter(r => r.status === "DECLINED").length} sheet=${sheets.connected() ? "connected" : "MEMORY ONLY"}`;
    if (!wa && pairingCode) body += `\n\nPAIRING CODE: ${pairingCode}\nWhatsApp > Linked devices > Link a device > Link with phone number instead`;
    else if (!wa && lastQr) body += "\n\nNot linked yet: open /link on this address and scan the QR with the bot phone.";
    res.type("text/plain").send(body);
  });
  // Ad images (public, so Meta can fetch them by URL).
  app.use("/assets", express.static(path.join(__dirname, "public")));

  // Linking page: the current QR as an image, refreshed every 5 s (WhatsApp
  // rotates it about every 20 s). Open on a laptop, scan with the bot phone.
  app.get("/link", async (_req, res) => {
    const head = '<meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="5">' +
      '<body style="font-family:sans-serif;text-align:center;padding:30px">';
    if (outbound.isConnected()) return res.send(`${head}<h2>✅ WhatsApp is linked</h2></body>`);
    if (!lastQr) return res.send(`${head}<h2>Waiting for a QR code…</h2><p>This page refreshes by itself.</p></body>`);
    const svg = await require("qrcode").toString(lastQr, { type: "svg", margin: 2, width: 320 });
    res.send(`${head}<h2>Scan with WhatsApp on 95220 72727</h2>` +
      `<p>WhatsApp Business → Linked devices → Link a device → scan</p>` +
      `<div style="width:320px;margin:auto">${svg}</div><p style="color:#888">Refreshes every 5 seconds</p></body>`);
  });

  app.listen(process.env.PORT || 3000, () => console.log("[http] health endpoint up"));
}

main().catch(e => { console.error("fatal:", e); process.exit(1); });
