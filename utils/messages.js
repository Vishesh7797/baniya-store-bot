// Every text the bot sends. Two languages: hi (Hindi) and en (English).
// Offer (Vishesh, 27 Nov 2026): "get your business online, compete with
// Blinkit and Zepto, sell online via baniya.store". No price, fee or
// "free" promise anywhere until Vishesh gives one.

const CATEGORIES = {
  hi: ["किराना / जनरल स्टोर", "डेयरी / दूध", "फल और सब्ज़ी", "मेडिकल स्टोर", "कुछ और"],
  en: ["Kirana / general store", "Dairy / milk", "Fruits and vegetables", "Medical store", "Something else"]
};

const list = items => items.map((t, i) => `*${i + 1}*  ${t}`).join("\n");

const T = {
  // First reply, before we know the language: both, short.
  chooseLang:
    "नमस्ते 🙏 *Baniya Store* में आपका स्वागत है।\n" +
    "Welcome to *Baniya Store*.\n\n" +
    "भाषा चुनें / Choose language:\n" +
    "*1*  हिंदी\n" +
    "*2*  English",

  langAgain: "कृपया *1* (हिंदी) या *2* (English) लिखकर भेजें।",

  hi: {
    pitch:
      "*Baniya Store* आपकी दुकान को ऑनलाइन लाता है 🛒\n\n" +
      "Blinkit और Zepto की तरह, अब आपके इलाके के ग्राहक *baniya.store* पर सीधे आपकी दुकान से ऑर्डर कर सकेंगे।\n\n" +
      "अपनी दुकान जोड़ने के लिए बस 6 छोटे सवाल 👇",
    shop: "1️⃣ आपकी *दुकान का नाम* क्या है?",
    owner: "2️⃣ आपका *नाम* क्या है?",
    area: "3️⃣ दुकान *किस इलाके* में है? (जैसे: विजय नगर, स्कीम 78, राजवाड़ा)",
    category: `4️⃣ आप *क्या बेचते* हैं? नंबर लिखकर भेजें:\n\n${list(CATEGORIES.hi)}`,
    delivery: "5️⃣ क्या आप *होम डिलीवरी* करते हैं?\n\n*1*  हाँ\n*2*  नहीं",
    waOrders: "6️⃣ क्या आप अभी *WhatsApp पर ऑर्डर* लेते हैं?\n\n*1*  हाँ\n*2*  नहीं",
    pickNumber: max => `कृपया *1* से *${max}* में से एक नंबर लिखकर भेजें।`,
    tooShort: "कृपया थोड़ा साफ़ लिखकर भेजें।",
    question: "आपके सवाल का जवाब हमारी टीम कॉल पर देगी 👍\nपहले यह बता दीजिए:",
    done: (owner, shop) =>
      `धन्यवाद ${owner} जी ✅\n\n` +
      `आपकी दुकान *${shop}* Baniya Store पर दर्ज हो गई है।\n` +
      "हमारी टीम जल्द ही आपको कॉल करके आगे की पूरी जानकारी देगी।\n\n" +
      "टीम Baniya Store",
    after: "धन्यवाद 🙏 आपका संदेश हमारी टीम तक पहुँच गया है। हम जल्द ही आपसे बात करेंगे।\nटीम Baniya Store",
    stopped: "ठीक है, अब आपको इस नंबर से कोई संदेश नहीं आएगा। 🙏",
    media: "कृपया जवाब *लिखकर* भेजें 🙏"
  },

  en: {
    pitch:
      "*Baniya Store* takes your shop online 🛒\n\n" +
      "Like Blinkit and Zepto, customers in your area can now order from your shop directly on *baniya.store*.\n\n" +
      "Just 6 short questions to add your shop 👇",
    shop: "1️⃣ What is your *shop's name*?",
    owner: "2️⃣ What is *your name*?",
    area: "3️⃣ Which *area* is the shop in? (for example: Vijay Nagar, Scheme 78, Rajwada)",
    category: `4️⃣ What do you *sell*? Send the number:\n\n${list(CATEGORIES.en)}`,
    delivery: "5️⃣ Do you do *home delivery*?\n\n*1*  Yes\n*2*  No",
    waOrders: "6️⃣ Do you take *orders on WhatsApp* today?\n\n*1*  Yes\n*2*  No",
    pickNumber: max => `Please send a number from *1* to *${max}*.`,
    tooShort: "Please type that a little more clearly.",
    question: "Our team will answer that on a call 👍\nFirst, please tell us:",
    done: (owner, shop) =>
      `Thank you, ${owner} ✅\n\n` +
      `Your shop *${shop}* is now registered with Baniya Store.\n` +
      "Our team will call you soon with the next steps.\n\n" +
      "Team Baniya Store",
    after: "Thank you 🙏 Your message has reached our team. We will speak to you soon.\nTeam Baniya Store",
    stopped: "Okay, you will not get any more messages from this number. 🙏",
    media: "Please *type* your answer 🙏"
  }
};

module.exports = { T, CATEGORIES };
