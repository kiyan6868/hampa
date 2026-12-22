import assert from "node:assert/strict";
import test from "node:test";
import { createBot } from "../src/bot.ts";
import { mainKeyboard } from "../src/keyboards.ts";

test("mock Telegram initializes the bot and handles /start", async () => {
  const bot = createBot("123:mock");
  const methods: string[] = [];
  const replies: { text: string; reply_markup: {
    inline_keyboard?: { text: string; callback_data: string }[][];
    keyboard?: { text: string; style?: string }[][];
    is_persistent?: boolean;
    resize_keyboard?: boolean;
  } }[] = [];
  bot.api.config.use(async (_previous, method, payload) => {
    methods.push(method);
    if (method === "sendMessage") replies.push(payload as unknown as (typeof replies)[number]);
    const result = method === "getMe"
      ? { id: 123, is_bot: true, first_name: "هم‌پا", username: "hampa_test_bot" }
      : {};
    return { ok: true, result } as never;
  });
  await bot.init();
  const command = (text: string, updateId: number) => bot.handleUpdate({
    update_id: updateId,
    message: {
      message_id: updateId, date: 0, chat: { id: 20, first_name: "بازیکن", type: "private" },
      from: { id: 20, is_bot: false, first_name: "بازیکن" },
      text, entities: [{ offset: 0, length: text.length, type: "bot_command" }]
    }
  });
  await command("/start", 1);
  await command("/menu", 2);
  await command("/menu", 3);
  assert.deepEqual(methods, ["getMe", "sendMessage"]);
  assert.equal(replies[0].text, "اول بگو دنبال گروه مناسب میگردی یا گروه مناسب داری و دنبال آدمی میگردی که با گروهتون جور باشه؟");
  assert.deepEqual(replies[0].reply_markup.inline_keyboard?.flat().map(({ callback_data }) => callback_data), ["search", "organize"]);
  const menu = mainKeyboard();
  assert.equal(menu.is_persistent, true);
  assert.equal(menu.resize_keyboard, true);
  assert.deepEqual(menu.keyboard.map((row) => row.map((button) => typeof button === "string" ? button : button.text)), [
    ["🏁 شروع"],
    ["➕ افزودن سانس", "🔎 پیدا کردن گروه مناسب"], ["📨 درخواست‌های من", "🗓️ سانس‌های من"]
  ]);
  assert.deepEqual(menu.keyboard[1].map((button) => typeof button === "string" ? undefined : button.style), ["primary", "success"]);
});
