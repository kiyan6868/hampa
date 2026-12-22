import { InlineKeyboard as TelegramInlineKeyboard, Keyboard } from "grammy";

const icons: Record<string, string> = {
  search: "🔎", organize: "➕", "new-session": "➕", "my-requests": "📨", requests: "📨",
  sessions: "🗓️", start: "🏁", discard: "↩️",
  manage: "⚽", capacity: "👥", admission: "🚪", decide: "📣", edit: "✏️",
  "edit-field": "✏️", outcomes: "📋", outcome: "📋", attendance: "👤", next: "➡️",
  subscribe: "🔔", unsubscribe: "🔕", apply: "📩", reconfirm: "✅", leave: "↩️",
  approve: "✅", reject: "❌", option: "🔎", feedback: "💬",
  "request-card": "📨", "staff-request": "📨"
};
const primary = new Set(["search", "organize", "new-session", "edit"]);
const success = new Set(["apply", "approve", "reconfirm"]);
const danger = new Set(["reject"]);
const styled: Record<string, "primary" | "success" | "danger"> = {
  "رد درخواست": "danger", "لغو بازی": "danger", "انصراف": "danger",
  "قطعی کردن بازی": "success", "بازی برگزار شد": "success"
};

function caption(label: string, route: string, icon?: string) {
  return `${icon ?? icons[route] ?? "▫️"} ${label}`;
}

export class InlineKeyboard extends TelegramInlineKeyboard {
  override text(label: Parameters<TelegramInlineKeyboard["text"]>[0], data?: string) {
    return typeof label === "string" ? this.action(label, data ?? label) : super.text(label, data);
  }

  action(label: string, data: string, route = data, icon?: string) {
    const style = styled[label] ?? (success.has(route) ? "success" : danger.has(route) ? "danger" : primary.has(route) ? "primary" : undefined);
    return this.add({ text: caption(label, route, icon), callback_data: data, ...(style ? { style } : {}) });
  }
}

const menuRows = [
  [["شروع", "start"]],
  [["افزودن سانس", "organize", "primary"], ["پیدا کردن گروه مناسب", "search", "success"]],
  [["درخواست‌های من", "my-requests"], ["سانس‌های من", "sessions"]]
] as const;

const menuRoutes = new Map<string, string>(
  menuRows.flatMap((row) => row.map(([label, route]) => [caption(label, route), route]))
);

export function menuAction(text: string) {
  return menuRoutes.get(text.trim());
}

export function mainKeyboard() {
  const keys = new Keyboard().resized().persistent();
  for (const [index, row] of menuRows.entries()) {
    if (index > 0) keys.row();
    for (const [label, route, style] of row) keys.text(caption(label, route), style);
  }
  return keys;
}
