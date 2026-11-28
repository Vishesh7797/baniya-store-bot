// Lead alerts: to the bot number's own "Message yourself" chat, plus any
// ALERT_NUMBERS. Note: a message to yourself does not ring the phone; it
// shows up in the "You" chat at the top of WhatsApp.

const cfg = require("../config");
const outbound = require("../utils/outbound");

const yesNo = v => (v === "yes" ? "हाँ" : v === "no" ? "नहीं" : "-");

function targets() {
  return [cfg.BOT_PHONE, ...cfg.ALERT_NUMBERS].map(p => `${p}@s.whatsapp.net`);
}

function post(text) {
  return Promise.all(targets().map(j => outbound.send(j, { text }, { alert: true })));
}

function card(rec) {
  return [
    `नाम: ${rec.owner_name || rec.whatsapp_name || "-"}`,
    `दुकान: ${rec.shop_name || "-"}`,
    `पता: ${rec.area || "-"}`,
    `GST: ${yesNo(rec.gst)}`,
    `ईमेल: ${rec.email && rec.email !== "none" ? rec.email : "-"}`,
    `WhatsApp ऑर्डर: ${yesNo(rec.whatsapp_orders)}`,
    `होम डिलीवरी: ${yesNo(rec.home_delivery)}`,
    `कहाँ तक: ${rec.reach || "-"}`,
    `📞 +${rec.number}`,
    rec.source === "ad" ? "आया: Facebook/Instagram ad से" : ""
  ].filter(Boolean).join("\n");
}

const newSeller = rec => post(`🛒 *नई दुकान जुड़ी*\n\n${card(rec)}`);
const partial = rec => post(`⏳ *अधूरा फ़ॉर्म* (जवाब देना बंद किया)\n\n${card(rec)}`);
const message = (rec, text) =>
  post(`💬 *${rec.shop_name || rec.whatsapp_name || "नया नंबर"}* का संदेश\n📞 +${rec.number}\n\n"${String(text).slice(0, 500)}"`);

module.exports = { post, newSeller, partial, message, card };
