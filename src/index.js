
const MODEL = "gemini-2.5-flash";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("AI Agency Chatbot is running!");
    }

    // Secure Telegram webhook setup
    if (
      request.method === "GET" &&
      url.pathname === `/${env.WEBHOOK_PATH}`
    ) {
      const webhookUrl = `${url.origin}/${env.WEBHOOK_PATH}/telegram`;

      const result = await fetch(
        `https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: webhookUrl,
            secret_token: env.WEBHOOK_PATH
          })
        }
      );

      return new Response(await result.text(), {
        headers: { "Content-Type": "application/json" }
      });
    }

    // Receive Telegram updates
    if (
      request.method === "POST" &&
      url.pathname === `/${env.WEBHOOK_PATH}/telegram`
    ) {
      const secret = request.headers.get(
        "X-Telegram-Bot-Api-Secret-Token"
      );

      if (secret !== env.WEBHOOK_PATH) {
        return new Response("Unauthorized", { status: 401 });
      }

      const update = await request.json();
      const message = update.message;

      if (!message?.text || !message.chat?.id) {
        return new Response("OK");
      }

      const chatId = message.chat.id;
      const text = message.text.trim();

      if (text === "/start") {
        await sendTelegram(
          env.BOT_TOKEN,
          chatId,
          "Welcome! I am your AI Agency Assistant powered by Gemini. Ask me anything."
        );
        return new Response("OK");
      }

      if (text === "/help") {
        await sendTelegram(
          env.BOT_TOKEN,
          chatId,
          "Send me a message and I'll answer using Gemini AI."
        );
        return new Response("OK");
      }

      try {
        const answer = await askGemini(env.GEMINI_API_KEY, text);

        await sendTelegram(
          env.BOT_TOKEN,
          chatId,
          answer
        );
      } catch (error) {
        await sendTelegram(
          env.BOT_TOKEN,
          chatId,
          "Sorry, I couldn't process that message. Please try again."
        );
      }

      return new Response("OK");
    }

    return new Response("Not found", { status: 404 });
  }
};

async function askGemini(apiKey, message) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        system_instruction: {
          parts: [{
            text: "You are a helpful AI assistant for an AI agency. Be clear, accurate, friendly, and concise."
          }]
        },
        contents: [{
          role: "user",
          parts: [{ text: message }]
        }],
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 800
        }
      })
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error?.message || "Gemini API error");
  }

  return (
    data.candidates?.[0]?.content?.parts
      ?.map(part => part.text || "")
      .join("")
      .trim() || "I couldn't generate a response. Please try again."
  );
}

async function sendTelegram(token, chatId, text) {
  const chunks = text.match(/[\s\S]{1,4000}/g) || ["No response"];

  for (const chunk of chunks) {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: chunk
      })
    });
  }
      }
