
const MODEL = "gemini-2.5-flash";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("AI Agency Chatbot is running!");
    }

    // Check required secrets
    if (!env.BOT_TOKEN || !env.GEMINI_API_KEY || !env.WEBHOOK_PATH) {
      return new Response("Missing required Cloudflare secrets.", {
        status: 500
      });
    }

    const webhookPath = String(env.WEBHOOK_PATH).trim();

    // Activate Telegram webhook securely
    if (request.method === "GET" && url.pathname === "/setup") {
      const suppliedKey = url.searchParams.get("key");

      if (suppliedKey !== webhookPath) {
        return new Response("Unauthorized", { status: 401 });
      }

      const webhookUrl =
        `${url.origin}/${webhookPath}/telegram`;

      const telegramResponse = await fetch(
        `https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            url: webhookUrl,
            secret_token: webhookPath
          })
        }
      );

      return new Response(await telegramResponse.text(), {
        headers: {
          "Content-Type": "application/json"
        }
      });
    }

    // Receive Telegram messages
    if (
      request.method === "POST" &&
      url.pathname === `/${webhookPath}/telegram`
    ) {
      const telegramSecret = request.headers.get(
        "X-Telegram-Bot-Api-Secret-Token"
      );

      if (telegramSecret !== webhookPath) {
        return new Response("Unauthorized", { status: 401 });
      }

      try {
        const update = await request.json();
        const message = update.message;

        if (!message?.text || !message?.chat?.id) {
          return new Response("OK");
        }

        const chatId = message.chat.id;
        const userMessage = message.text.trim();

        if (userMessage === "/start") {
          await sendTelegram(
            env.BOT_TOKEN,
            chatId,
            "Welcome to AI Agency Chatbot!\n\nI am powered by Google Gemini AI. Send me a message to get started.\n\nCommands:\n/start - Start the bot\n/help - Help"
          );

          return new Response("OK");
        }

        if (userMessage === "/help") {
          await sendTelegram(
            env.BOT_TOKEN,
            chatId,
            "I'm your AI assistant. Ask me questions about AI, business, technology, marketing, automation and more."
          );

          return new Response("OK");
        }

        const answer = await askGemini(
          env.GEMINI_API_KEY,
          userMessage
        );

        await sendTelegram(
          env.BOT_TOKEN,
          chatId,
          answer
        );

      } catch (error) {
        console.error("Telegram processing error:", error);

        if (message?.chat?.id) {
          await sendTelegram(
            env.BOT_TOKEN,
            message.chat.id,
            "Sorry, something went wrong. Please try again."
          );
        }
      }

      return new Response("OK");
    }

    return new Response("Not found", { status: 404 });
  }
};


// Gemini AI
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
          parts: [
            {
              text:
                "You are a professional AI agency assistant. Help users with AI, automation, business, marketing, technology and productivity. Be accurate, clear, friendly and concise. Never invent facts."
            }
          ]
        },
        contents: [
          {
            role: "user",
            parts: [
              { text: message }
            ]
          }
        ],
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 800
        }
      })
    }
  );

  const data = await response.json();

  if (!response.ok) {
    console.error("Gemini API error:", data);
    throw new Error("Gemini API request failed");
  }

  const answer = data.candidates?.[0]?.content?.parts
    ?.map(part => part.text || "")
    .join("")
    .trim();

  return answer || "I couldn't generate a response. Please try again.";
}


// Send Telegram message
async function sendTelegram(token, chatId, message) {
  const chunks = message.match(/[\s\S]{1,4000}/g) || [
    "No response available."
  ];

  for (const chunk of chunks) {
    const response = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          chat_id: chatId,
          text: chunk
        })
      }
    );

    if (!response.ok) {
      console.error("Telegram send error:", await response.text());
    }
  }
}
