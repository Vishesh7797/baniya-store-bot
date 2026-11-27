// Paced send queue. Every send goes through here. Remembers the ids of the
// bot's own messages, so a message typed by hand on the phone (same number,
// different id) can be told apart: that is a person taking over the chat.

const cfg = require("../config");

const MIN_GAP_MS = 1200;

let sock = null;
let connected = false;
const queue = [];
let running = false;
const sentIds = new Set();
let logger = () => {};

function bind(s) { sock = s; }
function setConnected(v) { connected = !!v; }
function isConnected() { return connected && !!sock; }
function onSend(fn) { logger = fn; }
function isOwnSend(id) { return !!id && sentIds.has(id); }

// The texts the bot sent to each chat in the last minute. A message typed on
// the phone is told apart from the bot's own echo by id and by this.
const recent = new Map(); // jid -> [{ text, at }]
function isRecentBotText(jid, text, now = Date.now()) {
  const t = String(text || "").trim();
  return !!t && (recent.get(jid) || []).some(r => r.text === t && now - r.at < 60 * 1000);
}

function send(jid, content, meta = {}) {
  logger(jid, content, meta);
  if (content && content.text) {
    const arr = (recent.get(jid) || []).filter(r => Date.now() - r.at < 60 * 1000);
    arr.push({ text: String(content.text).trim(), at: Date.now() });
    recent.set(jid, arr);
  }
  if (cfg.dryRun()) return Promise.resolve(null);
  return new Promise(resolve => {
    queue.push({ jid, content, resolve });
    drain();
  });
}

async function drain() {
  if (running) return;
  running = true;
  while (queue.length) {
    const job = queue.shift();
    try {
      const res = await sock.sendMessage(job.jid, job.content);
      if (res && res.key && res.key.id) {
        sentIds.add(res.key.id);
        if (sentIds.size > 5000) sentIds.delete(sentIds.values().next().value);
      }
      job.resolve(res);
    } catch (e) {
      // A failed send is dropped, never retried.
      console.error(`[outbound] send failed to ${job.jid}:`, e.message);
      job.resolve(null);
    }
    await new Promise(r => setTimeout(r, MIN_GAP_MS + Math.random() * 800));
  }
  running = false;
}

module.exports = {
  bind, send, setConnected, isConnected, isOwnSend, isRecentBotText, onSend,
  _reset: () => { sentIds.clear(); recent.clear(); queue.length = 0; }
};
