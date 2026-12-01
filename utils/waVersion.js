// WhatsApp Web version the socket announces, and how long to wait between
// reconnects. Ported from the main ALTRcare bot (whatsapp-macro-bot v4.47.1).
//
// 30 Nov / 1 Dec 2026: WhatsApp retired the version announced by every bot
// that read it from fetchLatestBaileysVersion() (a file in the Baileys GitHub
// repo, which had gone stale at 2.3000.1043857760) and answered every login
// with 405. WhatsApp's own page (web.whatsapp.com/sw.js, fetchLatestWaWebVersion)
// is current by definition, so it comes first.
//
// Order: WA_VERSION env (set on Railway, no deploy) -> WhatsApp's own page ->
// the Baileys repo file -> undefined (Baileys' built-in default).
// If the log shows "Connection closed / disconnected (405)" on repeat: read
// client_revision from https://web.whatsapp.com/sw.js and set
// WA_VERSION=2.3000.<revision> on Railway. A 405 is a version rejection, not a
// logout: do not relink or clear the auth folder.

function parseVersion(s) {
  const m = /^\s*(\d+)\.(\d+)\.(\d+)\s*$/.exec(String(s == null ? "" : s));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function valid(v) {
  return Array.isArray(v) && v.length === 3 && v.every(n => Number.isInteger(n) && n > 0);
}

// Returns { version: [a,b,c] | undefined, source: "env" | "whatsapp" | "baileys" | "default" }.
// Never throws: a failed lookup must not stop a reconnect.
async function resolveWaVersion(baileys) {
  baileys = baileys || require("@whiskeysockets/baileys");
  const raw = process.env.WA_VERSION;
  if (raw && String(raw).trim()) {
    const pinned = parseVersion(raw);
    if (pinned) return { version: pinned, source: "env" };
    console.error("[wa] WA_VERSION is not like 2.3000.1056653580, ignoring it");
  }
  try {
    const r = await baileys.fetchLatestWaWebVersion();
    // isLatest false = page fetched but no revision found; Baileys then hands
    // back its own built-in number, which is not news.
    if (r && r.isLatest && valid(r.version)) return { version: r.version, source: "whatsapp" };
  } catch (e) { /* fall through */ }
  try {
    const r = await baileys.fetchLatestBaileysVersion();
    if (r && valid(r.version)) return { version: r.version, source: "baileys" };
  } catch (e) { /* fall through */ }
  return { version: undefined, source: "default" };
}

// Wait after the nth failure in a row (1-based): 5 s, 10 s, 20 s ... capped at 5 min.
function reconnectDelayMs(failures) {
  const n = Math.max(1, Math.floor(Number(failures) || 1));
  return Math.min(5000 * Math.pow(2, Math.min(n - 1, 10)), 5 * 60 * 1000);
}

module.exports = { resolveWaVersion, reconnectDelayMs, parseVersion };
