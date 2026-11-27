// Phone numbers are kept as full international digits ("919876543210"),
// never cut to the last 10: a foreign number cut to 10 digits and sent
// to with a 91 prefix would reach a stranger in India.

// "919876543210@s.whatsapp.net" or "919876543210:12@s.whatsapp.net"
function jidToPhone(jid) {
  const d = String(jid || "").split("@")[0].split(":")[0].replace(/\D/g, "");
  return d.length >= 8 && d.length <= 15 ? d : null;
}

// What a person types in the group: "98765 43210", "+91 98765 43210",
// "098765 43210", "919876543210". A bare 10-digit number is Indian.
function normalizeNumber(s) {
  let d = String(s || "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 10) return `91${d}`;
  return d.length >= 8 && d.length <= 15 ? d : null;
}

function phoneJid(phone) { return `${phone}@s.whatsapp.net`; }

module.exports = { jidToPhone, normalizeNumber, phoneJid };
