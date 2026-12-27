// Point the Lumcroft shelf bot's menu button at the Telegram mini app page,
// and set its commands.
//
//     TELEGRAM_SHELF_BOT_TOKEN="..." node tools/set-telegram-menu.mjs [page-url]
//
// The deploy workflow runs this with the TELEGRAM_SHELF_BOT_TOKEN repository
// secret and the site address, so the shelf bot's menu button opens the mini
// app. Only the shelf bot @lumcroft_shelf_bot is changed here; the contact bot
// @artems_ai_assistent_bot menu button is reset by tools/reset-telegram-menu.mjs.
// The token is read from the environment and never printed.

const token = (process.env.TELEGRAM_SHELF_BOT_TOKEN ?? "").trim();
const pageUrl = (
  process.argv[2] ??
  process.env.MINI_APP_URL ??
  `${(process.env.SITE_ORIGIN ?? "https://lumcroft.pages.dev").replace(/\/+$/, "")}/telegram.html`
).trim();

if (!token) {
  console.error("Set TELEGRAM_SHELF_BOT_TOKEN to the shelf bot token. It is not printed.");
  process.exit(1);
}

let parsed;
try {
  parsed = new URL(pageUrl);
} catch {
  console.error("The mini app page address is not a URL.");
  process.exit(1);
}
if (parsed.protocol !== "https:") {
  console.error("The mini app page must be an https address.");
  process.exit(1);
}

async function botApi(method, payload) {
  let response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error(`${method} could not reach the Telegram Bot API.`);
  }
  const answer = await response.json().catch(() => null);
  if (!response.ok || answer?.ok !== true) {
    const detail = typeof answer?.description === "string" ? answer.description : `status ${response.status}`;
    throw new Error(`${method} was refused: ${detail}`);
  }
  return answer.result;
}

try {
  await botApi("setChatMenuButton", {
    menu_button: {
      type: "web_app",
      text: "My shelf",
      web_app: { url: parsed.toString() },
    },
  });
  console.log(`The shelf bot menu button opens ${parsed.toString()}.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : "The shelf bot menu button was not set.");
  process.exit(1);
}

try {
  await botApi("setMyCommands", {
    commands: [
      { command: "start", description: "Open your shelf" },
      { command: "help", description: "How linking works" },
    ],
    scope: { type: "all_private_chats" },
  });
  console.log("The shelf bot commands /start and /help are set.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "The shelf bot commands were not set.");
  process.exit(1);
}
