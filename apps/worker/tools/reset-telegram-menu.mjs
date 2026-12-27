// Put the contact bot's menu button back to the normal chat menu button.
//
//     TELEGRAM_BOT_TOKEN="..." node tools/reset-telegram-menu.mjs
//
// The contact bot @artems_ai_assistent_bot once had an old mini app and menu
// button. The mini app is gone from BotFather, but the menu button can still
// carry the old web app address. setChatMenuButton with type "default" and no
// chat_id puts the menu button of every private chat back to the normal one,
// so the bot opens no web app. The token is read from the environment and
// never printed. Only the contact bot is changed here; the shelf bot menu
// button is set by tools/set-telegram-menu.mjs.

const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();

if (!token) {
  console.error("Set TELEGRAM_BOT_TOKEN to the contact bot token. It is not printed.");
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
  return answer;
}

// The menu button before the reset is only a log line. A failure to read it
// does not stop the reset.
try {
  const before = await botApi("getChatMenuButton", {});
  const old = before?.result;
  const shown =
    old?.type === "web_app" && old?.web_app?.url
      ? `web_app ${String(old.web_app.url)}`
      : String(old?.type ?? "unknown");
  console.log(`The contact bot menu button before: ${shown}.`);
} catch (error) {
  console.log(
    `The contact bot menu button before could not be read: ${
      error instanceof Error ? error.message : "unknown error"
    }.`,
  );
}

try {
  const reset = await botApi("setChatMenuButton", { menu_button: { type: "default" } });
  console.log(
    `Telegram answered ok=${String(reset.ok)} result=${String(reset.result)}: the contact bot menu button is the normal chat menu button.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : "The contact bot menu button was not reset.");
  process.exit(1);
}

// The read back shows what Telegram now serves for the menu button.
try {
  const after = await botApi("getChatMenuButton", {});
  console.log(`The contact bot menu button after: ${String(after?.result?.type ?? "unknown")}.`);
} catch {
  // The reset already succeeded; the read back is only a log line.
}
