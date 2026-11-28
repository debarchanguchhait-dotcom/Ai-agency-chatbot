
const MODEL = "gemini-2.5-flash";
const MAX_HISTORY = 12;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("AI Agency Chatbot with Memory is running!");
    }

    if (
      !env.BOT_TOKEN ||
      !env.GEMINI_API_KEY ||
      !env.WEBHOOK_PATH ||
      !env.DB
    ) {
      return new Response("Missing required secrets or DB binding.", {
        status: 500
      });
    }

    const webhookPath = String(env.WEBHOOK_PATH).trim();

    // Activate Telegram webhook
    if (request.method === "GET" && url.pathname === "/setup") {
      if (url.searchParams.get("key") !== webhookPath) {
        return new Response("Unauthorized", { status: 401 });
      }

      const webhookUrl = `${url.origin}/${webhookPath}/telegram`;

      const result = await fetch(
        `https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: webhookUrl,
            secret_token: webhookPath
          })
        }
      );

      return new Response(await result.text(), {
        headers: { "Content-Type": "application/json" }
      });
    }

    // Receive Telegram messages
    if (
      request.method === "POST" &&
      url.pathname === `/${webhookPath}/telegram`
    ) {
      if (
        request.headers.get("X-Telegram-Bot-Api-Secret-Token") !==
        webhookPath
      ) {
        return new Response("Unauthorized", { status: 401 });
      }

      let message;

      try {
        const update = await request.json();
        message = update.message;

        if (!message?.text || !message.chat?.id) {
          return new Response("OK");
        }

        const chatId = String(message.chat.id);
        const userMessage = message.text.trim();

        if (userMessage === "/start") {
          await sendTelegram(
            env.BOT_TOKEN,
            chatId,
            "Welcome to AI Agency Chatbot!\n\nI'm powered by Gemini AI and can remember our recent conversation.\n\nCommands:\n/start - Start\n/help - Help\n/reset - Clear conversation memory"
          );
          return new Response("OK");
        }

        if (userMessage === "/help") {
          await sendTelegram(
            env.BOT_TOKEN,
            chatId,
            "Ask me about AI, business, automation, marketing and technology.\n\nUse /reset to clear your conversation memory."
          );
          return new Response("OK");
        }

        if (userMessage === "/reset") {
          await env.DB.prepare(
            "DELETE FROM nexora_sessions WHERE telegram_chat_id = ?"
          ).bind(chatId).run();

          await sendTelegram(
            env.BOT_TOKEN,
            chatId,
            "Your conversation memory has been cleared."
          );
          return new Response("OK");
        }

        // Load this user's conversation history
        const saved = await env.DB.prepare(
          "SELECT conversation_history FROM nexora_sessions WHERE telegram_chat_id = ?"
        ).bind(chatId).first();

        let history = [];

        try {
          history = saved?.conversation_history
            ? JSON.parse(saved.conversation_history)
            : [];
        } catch {
          history = [];
        }

        if (!Array.isArray(history)) {
          history = [];
        }

        // Generate answer using conversation history
        const answer = await askGemini(
          env.GEMINI_API_KEY,
          history,
          userMessage
        );

        // Save both sides of the conversation
        history.push(
          { role: "user", parts: [{ text: userMessage }] },
          { role: "model", parts: [{ text: answer }] }
        );

        history = history.slice(-MAX_HISTORY);

        await env.DB.prepare(`
          INSERT INTO nexora_sessions
            (telegram_chat_id, conversation_history, updated_at)
          VALUES (?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(telegram_chat_id)
          DO UPDATE SET
            conversation_history = excluded.conversation_history,
            updated_at = CURRENT_TIMESTAMP
        `).bind(
          chatId,
          JSON.stringify(history)
        ).run();

        await sendTelegram(env.BOT_TOKEN, chatId, answer);

      } catch (error) {
        console.error("Bot error:", error);

        if (message?.chat?.id) {
          await sendTelegram(
            env.BOT_TOKEN,
            String(message.chat.id),
            "Sorry, something went wrong. Please try again."
          );
        }
      }

      return new Response("OK");
    }

    return new Response("Not found", { status: 404 });
  }
};


// Gemini AI with conversation memory
async function askGemini(apiKey, history, message) {
  const contents = [
    ...history,
    {
      role: "user",
      parts: [{ text: message }]
    }
  ];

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
            text:
              "You are a professional AI agency assistant. Help users with AI, automation, business, marketing, technology and productivity. Remember the conversation context provided. Be accurate, clear, friendly and concise. Never invent facts."
          }]
        },
        contents,
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 800
        }
      })
    }
  );

  const data = await response.json();

  if (!response.ok) {
    console.error("Gemini error:", data);
    throw new Error("Gemini API request failed");
  }

  const answer = data.candidates?.[0]?.content?.parts
    ?.map(part => part.text || "")
    .join("")
    .trim();

  if (!answer) {
    throw new Error("Gemini returned an empty response");
  }

  return answer;
}


// Send Telegram messages
async function sendTelegram(token, chatId, message) {
  const chunks = message.match(/[\s\S]{1,4000}/g) || [
    "No response available."
  ];

  for (const chunk of chunks) {
    const response = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: chunk
        })
      }
    );

    if (!response.ok) {
      console.error("Telegram error:", await response.text());
    }
  }
}
