
const MODEL = "gemini-3.5-flash-lite";
const MAX_MESSAGE_LENGTH = 3000;
const MAX_HISTORY_MESSAGES = 12;

const SYSTEM_PROMPT = `
You are NEXORA AI, a professional AI agency assistant.

Services:
- AI chatbots
- Business automation
- Lead generation
- AI integrations
- Custom AI development

Your responsibilities:
1. Understand customer requirements.
2. Explain services professionally.
3. Never invent prices, guarantees or completed projects.
4. Direct customers who want to submit enquiries to /lead.
5. Never request passwords, API keys or payment information.
6. Keep responses helpful and concise.
`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("NEXORA AI Agency Chatbot is running!");
    }

    if (
      !env.BOT_TOKEN ||
      !env.GEMINI_API_KEY ||
      !env.WEBHOOK_PATH ||
      !env.DB
    ) {
      return new Response("Worker configuration incomplete", {
        status: 500
      });
    }

    // Register Telegram webhook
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

      let updateId = null;
      let chatId = null;

      try {
        const update = await request.json();
        updateId = update.update_id;

        // Ignore already processed updates
        if (Number.isInteger(updateId)) {
          const existing = await env.DB.prepare(
            "SELECT update_id FROM nexora_processed_updates WHERE update_id = ?"
          ).bind(updateId).first();

          if (existing) {
            return new Response("OK");
          }
        }

        const message = update.message;

        if (!message?.text || !message?.chat?.id) {
          await markProcessed(env, updateId);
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
          await markProcessed(env, updateId);
          return new Response("OK");
        }

        // Show Telegram ID
        if (text === "/myid") {
          await sendTelegram(
            env,
            chatId,
            "Your Telegram Chat ID:\n" + chatId +
            "\n\nAdd this as ADMIN_CHAT_ID in Cloudflare."
          );

          await markProcessed(env, updateId);
          return new Response("OK");
        }

        // Start
        if (text === "/start") {
          await sendTelegram(
            env,
            chatId,
            "Welcome to NEXORA AI!\n\n" +
            "Your AI assistant for chatbots, automation, " +
            "lead generation and custom AI solutions.\n\n" +
            "Commands:\n" +
            "/help - Help\n" +
            "/lead - Submit an enquiry\n" +
            "/cancel - Cancel an enquiry\n" +
            "/reset - Reset conversation memory\n" +
            "/myid - Show your Telegram ID\n" +
            "/privacy - Privacy information"
          );

          await markProcessed(env, updateId);
          return new Response("OK");
        }

        if (text === "/help") {
          await sendTelegram(
            env,
            chatId,
            "NEXORA AI Commands\n\n" +
            "/lead - Submit an enquiry\n" +
            "/cancel - Cancel an enquiry\n" +
            "/confirm - Confirm an enquiry\n" +
            "/reset - Reset conversation memory\n" +
            "/myid - Show your Telegram ID\n" +
            "/privacy - Privacy information\n\n" +
            "Admin commands:\n" +
            "/leads - Recent enquiries\n" +
            "/stats - Enquiry statistics\n" +
            "/status - Bot status"
          );

          await markProcessed(env, updateId);
          return new Response("OK");
        }

        if (text === "/privacy") {
          await sendTelegram(
            env,
            chatId,
            "NEXORA AI Privacy Information\n\n" +
            "Your project enquiry is saved only after you confirm it.\n" +
            "Email is optional.\n" +
            "Do not send passwords, payment details or API keys.\n" +
            "You can cancel an unfinished enquiry with /cancel."
          );

          await markProcessed(env, updateId);
          return new Response("OK");
        }

        // Admin-only commands
        if (["/leads", "/stats", "/status"].includes(text)) {
          if (!isAdmin) {
            await sendTelegram(
              env,
              chatId,
              "This command is restricted to the administrator."
            );

            await markProcessed(env, updateId);
            return new Response("OK");
          }

          if (text === "/status") {
            await sendTelegram(
              env,
              chatId,
              "NEXORA AI is online.\n" +
              "Gemini: configured\n" +
              "D1: connected"
            );

            await markProcessed(env, updateId);
            return new Response("OK");
          }

          if (text === "/stats") {
            const result = await env.DB.prepare(`
              SELECT
                COUNT(*) AS total,
                SUM(
                  CASE WHEN status = 'new' THEN 1 ELSE 0 END
                ) AS new_leads
              FROM nexora_leads
            `).first();

            await sendTelegram(
              env,
              chatId,
              "NEXORA Lead Statistics\n\n" +
              "Total enquiries: " + (result?.total || 0) +
              "\nNew enquiries: " + (result?.new_leads || 0)
            );

            await markProcessed(env, updateId);
            return new Response("OK");
          }

          if (text === "/leads") {
            const result = await env.DB.prepare(`
              SELECT
                id,
                intent,
                contact,
                last_message,
                status,
                created_at
              FROM nexora_leads
              ORDER BY id DESC
              LIMIT 10
            `).all();

            const leads = result.results || [];

            if (!leads.length) {
              await sendTelegram(
                env,
                chatId,
                "No enquiries submitted yet."
              );
            } else {
              const output = leads.map(lead =>
                `#${lead.id}\n` +
                `Contact: ${lead.contact || "Not provided"}\n` +
                `Service: ${lead.intent || "Not provided"}\n` +
                `Requirements: ${lead.last_message || "Not provided"}\n` +
                `Status: ${lead.status}`
              ).join("\n\n");

              await sendTelegram(
                env,
                chatId,
                "Recent enquiries:\n\n" + output
              );
            }

            await markProcessed(env, updateId);
            return new Response("OK");
          }
        }

        // Reset AI conversation memory
        if (text === "/reset") {
          await env.DB.prepare(
            "DELETE FROM nexora_sessions WHERE chat_id = ?"
          ).bind(chatId).run();

          await sendTelegram(
            env,
            chatId,
            "Your conversation memory has been reset."
          );

          await markProcessed(env, updateId);
          return new Response("OK");
        }

        // Cancel lead draft
        if (text === "/cancel") {
          await env.DB.prepare(
            "DELETE FROM nexora_lead_drafts WHERE telegram_chat_id = ?"
          ).bind(chatId).run();

          await sendTelegram(
            env,
            chatId,
            "Your enquiry draft has been cancelled."
          );

          await markProcessed(env, updateId);
          return new Response("OK");
        }

        // Start lead collection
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
            "Your information will only be submitted after you " +
            "review and confirm the summary.\n\n" +
            "Step 1: What is your name?"
          );

          await markProcessed(env, updateId);
          return new Response("OK");
        }

        const draft = await env.DB.prepare(
          "SELECT * FROM nexora_lead_drafts WHERE telegram_chat_id = ?"
        ).bind(chatId).first();

        // Confirm lead
        if (text === "/confirm") {
          if (!draft || draft.current_step !== "confirm") {
            await sendTelegram(
              env,
              chatId,
              "No enquiry is waiting for confirmation. Send /lead to start."
            );

            await markProcessed(env, updateId);
            return new Response("OK");
          }

          // Map new enquiry information to existing NEXORA REALTY columns.
          const contact =
            "Name: " + draft.customer_name +
            "\nEmail: " + (draft.email || "Not provided");

          await env.DB.prepare(`
            INSERT INTO nexora_leads
              (chat_id, intent, contact, last_message, status)
            VALUES (?, ?, ?, ?, 'new')
          `).bind(
            chatId,
            draft.service,
            contact,
            draft.requirements
          ).run();

          await env.DB.prepare(
            "DELETE FROM nexora_lead_drafts WHERE telegram_chat_id = ?"
          ).bind(chatId).run();

          await sendTelegram(
            env,
            chatId,
            "Thank you! Your project enquiry has been submitted successfully."
          );

          // Notify administrator after customer confirmation
          if (env.ADMIN_CHAT_ID) {
            await sendTelegram(
              env,
              String(env.ADMIN_CHAT_ID).trim(),
              "NEW NEXORA ENQUIRY\n\n" +
              "Name: " + draft.customer_name +
              "\nEmail: " + (draft.email || "Not provided") +
              "\nService: " + draft.service +
              "\nRequirements: " + draft.requirements
            );
          }

          await markProcessed(env, updateId);
          return new Response("OK");
        }

        // Lead collection flow
        if (draft) {
          if (draft.current_step === "name") {
            await env.DB.prepare(`
              UPDATE nexora_lead_drafts
              SET customer_name = ?,
                  current_step = 'email',
                  updated_at = CURRENT_TIMESTAMP
              WHERE telegram_chat_id = ?
            `).bind(text, chatId).run();

            await sendTelegram(
              env,
              chatId,
              "Step 2: Enter your email address, or type skip."
            );

            await markProcessed(env, updateId);
            return new Response("OK");
          }

          if (draft.current_step === "email") {
            let email = null;

            if (text.toLowerCase() !== "skip") {
              if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
                await sendTelegram(
                  env,
                  chatId,
                  "Please enter a valid email address or type skip."
                );

                await markProcessed(env, updateId);
                return new Response("OK");
              }

              email = text;
            }

            await env.DB.prepare(`
              UPDATE nexora_lead_drafts
              SET email = ?,
                  current_step = 'service',
                  updated_at = CURRENT_TIMESTAMP
              WHERE telegram_chat_id = ?
            `).bind(email, chatId).run();

            await sendTelegram(
              env,
              chatId,
              "Step 3: Which service do you need?\n\n" +
              "Examples: AI chatbot, business automation, " +
              "lead generation or AI integration."
            );

            await markProcessed(env, updateId);
            return new Response("OK");
          }

          if (draft.current_step === "service") {
            await env.DB.prepare(`
              UPDATE nexora_lead_drafts
              SET service = ?,
                  current_step = 'requirements',
                  updated_at = CURRENT_TIMESTAMP
              WHERE telegram_chat_id = ?
            `).bind(text, chatId).run();

            await sendTelegram(
              env,
              chatId,
              "Step 4: Briefly describe your project requirements."
            );

            await markProcessed(env, updateId);
            return new Response("OK");
          }

          if (draft.current_step === "requirements") {
            await env.DB.prepare(`
              UPDATE nexora_lead_drafts
              SET requirements = ?,
                  current_step = 'confirm',
                  updated_at = CURRENT_TIMESTAMP
              WHERE telegram_chat_id = ?
            `).bind(text, chatId).run();

            const updated = await env.DB.prepare(
              "SELECT * FROM nexora_lead_drafts WHERE telegram_chat_id = ?"
            ).bind(chatId).first();

            await sendTelegram(
              env,
              chatId,
              "Please review your enquiry:\n\n" +
              "Name: " + updated.customer_name +
              "\nEmail: " + (updated.email || "Not provided") +
              "\nService: " + updated.service +
              "\nRequirements: " + updated.requirements +
              "\n\nSend /confirm to submit.\n" +
              "Send /cancel to discard."
            );

            await markProcessed(env, updateId);
            return new Response("OK");
          }

          if (draft.current_step === "confirm") {
            await sendTelegram(
              env,
              chatId,
              "Your enquiry is ready. Send /confirm to submit or /cancel to discard."
            );

            await markProcessed(env, updateId);
            return new Response("OK");
          }
        }

        // Load existing conversation history.
        // Use the original database columns chat_id and history.
        const session = await env.DB.prepare(
          "SELECT history FROM nexora_sessions WHERE chat_id = ?"
        ).bind(chatId).first();

        let history = [];

        if (session?.history) {
          try {
            const parsed = JSON.parse(session.history);

            if (Array.isArray(parsed)) {
              history = parsed.filter(item =>
                ["user", "model"].includes(item.role) &&
                Array.isArray(item.parts)
              );
            }
          } catch {
            history = [];
          }
        }

        history.push({
          role: "user",
          parts: [{ text }]
        });

        // Gemini API
        const aiResponse = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${env.GEMINI_API_KEY}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json"
            },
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
          console.error(
            "Gemini API error:",
            JSON.stringify(data)
          );

          throw new Error(
            "Gemini API returned HTTP " + aiResponse.status
          );
        }

        const reply =
          data.candidates?.[0]?.content?.parts
            ?.map(part => part.text || "")
            .join("")
            .trim();

        if (!reply) {
          console.error("Gemini returned no text:", JSON.stringify(data));
          throw new Error("Gemini returned an empty response");
        }

        history.push({
          role: "model",
          parts: [{ text: reply }]
        });

        history = history.slice(-MAX_HISTORY_MESSAGES);

        // Save using original session schema.
        await env.DB.prepare(`
          INSERT INTO nexora_sessions
            (chat_id, history, updated_at)
          VALUES (?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(chat_id) DO UPDATE SET
            history = excluded.history,
            updated_at = CURRENT_TIMESTAMP
        `).bind(
          chatId,
          JSON.stringify(history)
        ).run();

        await sendTelegram(env, chatId, reply);

        await markProcessed(env, updateId);
        return new Response("OK");

      } catch (error) {
        console.error("NEXORA ERROR:", error);

        if (chatId) {
          await sendTelegram(
            env,
            chatId,
            "NEXORA encountered an error. Please try again shortly."
          );
        }

        // Allow Telegram to retry an unsuccessful update.
        return new Response("Internal error", { status: 500 });
      }
    }

    return new Response("Not found", { status: 404 });
  }
};

// Mark a successfully handled Telegram update.
async function markProcessed(env, updateId) {
  if (!Number.isInteger(updateId)) return;

  await env.DB.prepare(
    "INSERT OR IGNORE INTO nexora_processed_updates (update_id) VALUES (?)"
  ).bind(updateId).run();
}

// Send Telegram messages.
async function sendTelegram(env, chatId, text) {
  const chunks = text.match(/[\s\S]{1,4000}/g) || [" "];

  for (const chunk of chunks) {
    try {
      const response = await fetch(
        `https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`,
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
        console.error(
          "Telegram API error:",
          await response.text()
        );
      }
    } catch (error) {
      console.error("Telegram send failure:", error);
    }
  }
        }
     
