// Commands typed on the bot phone in its own "Message yourself" chat:
//   STATUS          counts
//   PAUSE / RESUME  stop / start all bot replies (alerts keep coming)
//   BOT 98xxxxxxxx  hand a chat taken over by hand back to the bot
//   HELP            this list

const sheets = require("../services/sheets");
const state = require("../services/state");
const alerts = require("../services/alerts");
const { normalizeNumber } = require("../utils/parse");

const HELP =
  "*बॉट कमांड* (इसी चैट में लिखें)\n\n" +
  "*STATUS*  अब तक की गिनती\n" +
  "*PAUSE*  बॉट जवाब देना बंद करे\n" +
  "*RESUME*  बॉट फिर से जवाब दे\n" +
  "*BOT 98xxxxxxxx*  आपने जिस चैट में खुद जवाब दिया, वह बॉट को वापस दें";

async function handleSelf(text) {
  const t = String(text || "").trim();
  const cmd = t.toUpperCase();
  if (cmd === "HELP" || cmd === "COMMANDS") return alerts.post(HELP);
  if (cmd === "PAUSE") { state.setPaused(true); return alerts.post("⏸️ बॉट रुका। अब कोई जवाब नहीं जाएगा। चालू करने के लिए *RESUME* लिखें।"); }
  if (cmd === "RESUME") { state.setPaused(false); return alerts.post("▶️ बॉट फिर से चालू।"); }
  if (cmd === "STATUS") {
    const rows = sheets.all();
    const by = s => rows.filter(r => r.status === s).length;
    const inFlow = rows.filter(r => /^ASK_/.test(r.status)).length;
    const fromAds = rows.filter(r => r.source === "ad").length;
    return alerts.post(
      `📊 *Baniya Store बॉट*\n\n` +
      `कुल नंबर: ${rows.length} (ad से ${fromAds})\n` +
      `✅ दुकानें जुड़ीं: ${by("DONE")}\n` +
      `⏳ बीच में: ${inFlow}\n` +
      `🙋 आप खुद बात कर रहे: ${by("HUMAN")}\n` +
      `🙅 मना किया: ${by("DECLINED")}\n` +
      `🚫 STOP: ${by("OPTED_OUT")}\n` +
      `बॉट: ${state.paused() ? "रुका हुआ (PAUSE)" : "चालू"}`
    );
  }
  const m = /^BOT\s+(.+)$/i.exec(t);
  if (m) {
    const number = normalizeNumber(m[1]);
    const rec = number && sheets.get(number);
    if (!rec) return alerts.post(`यह नंबर नहीं मिला: ${m[1]}`);
    const back = rec.notes && /from (ASK_\w+|DONE|ASK_LANG)/.exec(rec.notes);
    await sheets.upsert(number, { status: back ? back[1] : "DONE" });
    return alerts.post(`✅ +${number} की चैट फिर से बॉट के पास।`);
  }
  return null; // anything else in the self chat is a note to self
}

module.exports = { handleSelf, HELP };
