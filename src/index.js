
const MODEL = "gemini-2.5-flash";
const MAX_MESSAGE_LENGTH = 3000;
const MAX_HISTORY_MESSAGES = 12;

const SYSTEM_PROMPT = `
You are NEXORA AI, the professional AI agency assistant.

Services:
- AI chatbots
- Business automation
- Lead generation
- AI integrations
- Custom AI development

Your responsibilities:
1. Understand customer requirements.
2. Explain services clearly.
3. Ask useful follow-up questions.
4. Never invent prices, guarantees, clients or completed work.
5. Direct customers who want to submit an enquiry to /lead.
6. Be professional, concise and helpful.
7. Do not ask customers to share passwords, API keys,
   payment information or sensitive personal information.
`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("NEXORA AI Agency Chatbot is running!");
    }

    if (!env.BOT_TOKEN || !env.GEMINI_API_KEY ||
        !env.WEBHOOK_PATH || !env.DB) {
      return new Response("Worker configuration incomplete", {
        status: 500
      });
    }

    // Secure webhook registration
    if (request.method === "GET" && url.pathname === "/setup") {
      if (url.searchParams.get("key") !== env.WEBHOOK_PATH) {
        return new Response("Unauthorized", { status: 401 });
      }

      const webhookUrl =
        `https://${url.host}/${env.WEBHOOK_PATH}/telegram`;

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

      return new Response(await result.text());
    }

    // Telegram webhook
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

      let message;
      let chatId;

      try {
        const update = await request.json();

        // Ignore duplicate Telegram updates
        if (Number.isInteger(update.update_id)) {
          try {
            await env.DB.prepare(
              "INSERT INTO nexora_processed_updates (update_id) VALUES (?)"
            ).bind(update.update_id).run();
          } catch {
            return new Response("OK");
          }
        }

        message = update.message;

        if (!message?.text || !message?.chat?.id) {
          return new Response("OK");
        }

        chatId = String(message.chat.id);
        const text = message.text.trim();
        const isAdmin =
          Boolean(env.ADMIN_CHAT_ID) &&
          chatId === String(env.ADMIN_CHAT_ID).trim();

        if (!text || text.length > MAX_MESSAGE_LENGTH) {
          await sendTelegram(
            env,
            chatId,
            "Please send a shorter message (maximum 3000 characters)."
          );
          return new Response("OK");
        }

        // Retrieve Telegram chat ID
        if (text === "/myid") {
          await sendTelegram(
            env,
            chatId,
            "Your Telegram Chat ID:\n" + chatId +
            "\n\nAdd this as the ADMIN_CHAT_ID secret in Cloudflare."
          );
          return new Response("OK");
        }

        if (text === "/start") {
          await sendTelegram(
            env,
            chatId,
            "Welcome to NEXORA AI!\n\n" +
            "Your AI agency assistant for chatbots, automation, " +
            "lead generation and custom AI solutions.\n\n" +
            "Commands:\n" +
            "/help - Help\n" +
            "/lead - Submit a project enquiry\n" +
            "/cancel - Cancel an enquiry\n" +
            "/reset - Reset conversation memory\n" +
            "/myid - Show your Telegram ID"
          );
          return new Response("OK");
        }

        if (text === "/help") {
          await sendTelegram(
            env,
            chatId,
            "NEXORA AI Commands\n\n" +
            "/lead - Submit an enquiry\n" +
            "/cancel - Cancel an enquiry\n" +
            "/reset - Reset conversation memory\n" +
            "/myid - Show your chat ID\n\n" +
            "Admin commands:\n" +
            "/leads - Recent enquiries\n" +
            "/stats - Enquiry statistics\n" +
            "/status - Bot status"
          );
          return new Response("OK");
        }

        // Admin-only commands
        if (["/leads", "/stats", "/status"].includes(text)) {
          if (!isAdmin) {
            await sendTelegram(env, chatId, "This command is restricted to the administrator.");
            return new Response("OK");
          }

          if (text === "/status") {
            await sendTelegram(env, chatId, "NEXORA AI is online.\nGemini: configured\nD1: connected");
            return new Response("OK");
          }

          if (text === "/stats") {
            const result = await env.DB.prepare(`
              SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) AS new_leads
              FROM nexora_leads
            `).first();

            await sendTelegram(
              env,
              chatId,
              "NEXORA Lead Statistics\n\n" +
              "Total enquiries: " + (result?.total || 0) +
              "\nNew enquiries: " + (result?.new_leads || 0)
            );
            return new Response("OK");
          }

          if (text === "/leads") {
            const result = await env.DB.prepare(`
              SELECT id, customer_name, service, status, created_at
              FROM nexora_leads
              ORDER BY id DESC
              LIMIT 10
            `).all();

            const leads = result.results || [];

            if (!leads.length) {
              await sendTelegram(env, chatId, "No enquiries have been submitted yet.");
            } else {
              const output = leads.map(lead =>
                `#${lead.id}\nName: ${lead.customer_name}\nService: ${lead.service}\nStatus: ${lead.status}\nDate: ${lead.created_at}`
              ).join("\n\n");

              await sendTelegram(env, chatId, "Recent enquiries:\n\n" + output);
            }

            return new Response("OK");
          }
        }

        if (text === "/reset") {
          await env.DB.prepare(
            "DELETE FROM nexora_sessions WHERE telegram_chat_id = ?"
          ).bind(chatId).run();

          await sendTelegram(env, chatId, "Conversation memory reset.");
          return new Response("OK");
        }

        if (text === "/cancel") {
          await env.DB.prepare(
            "DELETE FROM nexora_lead_drafts WHERE telegram_chat_id = ?"
          ).bind(chatId).run();

          await sendTelegram(env, chatId, "Your enquiry draft has been cancelled.");
          return new Response("OK");
        }

        // Start a new enquiry
        if (text === "/lead") {
          await env.DB.prepare(`
            INSERT INTO nexora_lead_drafts
              (telegram_chat_id, current_step)
            VALUES (?, 'name')
            ON CONFLICT(telegram_chat_id) DO UPDATE SET
              current_step = 'name',
              customer_name = NULL,
              email = NULL,
              service = NULL,
              requirements = NULL,
              updated_at = CURRENT_TIMESTAMP
          `).bind(chatId).run();

          await sendTelegram(
            env,
            chatId,
            "Let's prepare your project enquiry.\n\n" +
            "Your information will only be submitted after you review " +
            "and confirm the summary.\n\n" +
            "Step 1: What is your name?"
          );
          return new Response("OK");
        }

        const draft = await env.DB.prepare(
          "SELECT * FROM nexora_lead_drafts WHERE telegram_chat_id = ?"
        ).bind(chatId).first();

        // Confirm enquiry
        if (text === "/confirm") {
          if (!draft || draft.current_step !== "confirm") {
            await sendTelegram(env, chatId, "No enquiry is waiting for confirmation. Send /lead to start.");
            return new Response("OK");
          }

          const saved = await env.DB.prepare(`
            INSERT INTO nexora_leads
              (telegram_chat_id, customer_name, email, service, requirements)
            VALUES (?, ?, ?, ?, ?)
          `).bind(
            chatId,
            draft.customer_name,
            draft.email,
            draft.service,
            draft.requirements
          ).run();

          await env.DB.prepare(
            "DELETE FROM nexora_lead_drafts WHERE telegram_chat_id = ?"
          ).bind(chatId).run();

          await sendTelegram(
            env,
            chatId,
            "Thank you! Your enquiry has been submitted successfully."
          );

          // Notify administrator only after customer confirmation
          if (env.ADMIN_CHAT_ID) {
            await sendTelegram(
              env,
              String(env.ADMIN_CHAT_ID).trim(),
              "NEW NEXORA ENQUIRY\n\n" +
              "Lead ID: " + saved.meta.last_row_id +
              "\nName: " + draft.customer_name +
              "\nEmail: " + (draft.email || "Not provided") +
              "\nService: " + draft.service +
              "\nRequirements: " + draft.requirements
            );
          }

          return new Response("OK");
        }

        // Lead collection flow
        if (draft) {
          if (draft.current_step === "name") {
            await env.DB.prepare(`
              UPDATE nexora_lead_drafts
              SET customer_name = ?, current_step = 'email',
                  updated_at = CURRENT_TIMESTAMP
              WHERE telegram_chat_id = ?
            `).bind(text, chatId).run();

            await sendTelegram(env, chatId, "Step 2: Enter your email, or type skip.");
            return new Response("OK");
          }

          if (draft.current_step === "email") {
            let email = null;

            if (text.toLowerCase() !== "skip") {
              if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
                await sendTelegram(env, chatId, "Please enter a valid email address or type skip.");
                return new Response("OK");
              }
              email = text;
            }

            await env.DB.prepare(`
              UPDATE nexora_lead_drafts
              SET email = ?, current_step = 'service',
                  updated_at = CURRENT_TIMESTAMP
              WHERE telegram_chat_id = ?
            `).bind(email, chatId).run();

            await sendTelegram(
              env,
              chatId,
              "Step 3: Which service do you need?\n\n" +
              "Examples: AI chatbot, business automation, lead generation, AI integration."
            );
            return new Response("OK");
          }

          if (draft.current_step === "service") {
            await env.DB.prepare(`
              UPDATE nexora_lead_drafts
              SET service = ?, current_step = 'requirements',
                  updated_at = CURRENT_TIMESTAMP
              WHERE telegram_chat_id = ?
            `).bind(text, chatId).run();

            await sendTelegram(env, chatId, "Step 4: Describe your project requirements.");
            return new Response("OK");
          }

          if (draft.current_step === "requirements") {
            await env.DB.prepare(`
              UPDATE nexora_lead_drafts
              SET requirements = ?, current_step = 'confirm',
                  updated_at = CURRENT_TIMESTAMP
              WHERE telegram_chat_id = ?
            `).bind(text, chatId).run();

            const updated = await env.DB.prepare(
              "SELECT * FROM nexora_lead_drafts WHERE telegram_chat_id = ?"
            ).bind(chatId).first();

            await sendTelegram(
              env,
              chatId,
              "Review your enquiry:\n\n" +
              "Name: " + updated.customer_name +
              "\nEmail: " + (updated.email || "Not provided") +
              "\nService: " + updated.service +
              "\nRequirements: " + updated.requirements +
              "\n\nSend /confirm to submit or /cancel to discard."
            );
            return new Response("OK");
          }

          if (draft.current_step === "confirm") {
            await sendTelegram(env, chatId, "Please send /confirm to submit or /cancel to discard your enquiry.");
            return new Response("OK");
          }
        }

        // Gemini chatbot and conversation memory
        const session = await env.DB.prepare(
          "SELECT conversation_history FROM nexora_sessions WHERE telegram_chat_id = ?"
        ).bind(chatId).first();

        let history = [];

        if (session?.conversation_history) {
          try {
            history = JSON.parse(session.conversation_history);
          } catch {
            history = [];
          }
        }

        history.push({
          role: "user",
          parts: [{ text }]
        });

        const aiResponse = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${env.GEMINI_API_KEY}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              system_instruction: {
                parts: [{ text: SYSTEM_PROMPT }]
              },
              contents: history,
              generationConfig: {
                temperature: 0.7,
                maxOutputTokens: 800
              }
            })
          }
        );

        const data = await aiResponse.json();

        if (!aiResponse.ok) {
          console.error("Gemini error:", JSON.stringify(data));
          throw new Error("Gemini request failed");
        }

        const reply = data.candidates?.[0]?.content?.parts
          ?.map(part => part.text || "")
          .join("")
          .trim() || "Please try again.";

        history.push({
          role: "model",
          parts: [{ text: reply }]
        });

        history = history.slice(-MAX_HISTORY_MESSAGES);

        await env.DB.prepare(`
          INSERT INTO nexora_sessions
            (telegram_chat_id, conversation_history, updated_at)
          VALUES (?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(telegram_chat_id) DO UPDATE SET
            conversation_history = excluded.conversation_history,
            updated_at = CURRENT_TIMESTAMP
        `).bind(chatId, JSON.stringify(history)).run();

        await sendTelegram(env, chatId, reply);
        return new Response("OK");

      } catch (error) {
        console.error("NEXORA error:", error);

        if (chatId) {
          try {
            await sendTelegram(
              env,
              chatId,
              "Sorry, something went wrong. Please try again."
            );
          } catch (sendError) {
            console.error("Telegram error:", sendError);
          }
        }

        return new Response("OK");
      }
    }

    return new Response("Not found", { status: 404 });
  }
};

async function sendTelegram(env, chatId, text) {
  const chunks = text.match(/[\s\S]{1,4000}/g) || [" "];

  for (const chunk of chunks) {
    const response = await fetch(
      `https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`,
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
      console.error("Telegram send error:", await response.text());
    }
  }
              }
