export const STATS_REFRESH = "owner_stats_refresh_v1";
const timestamp = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow", dateStyle: "short", timeStyle: "medium",
});
const count = new Intl.NumberFormat("ru-RU");

function formattedCount(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw Error("invalid_owner_stats");
  return count.format(value);
}

export function formatOwnerStats(stats) {
  const collected = Date.parse(stats.room_tracking_started_at);
  const sampled = Date.parse(stats.as_of);
  if (!Number.isFinite(collected) || !Number.isFinite(sampled) || collected > sampled) {
    throw Error("invalid_owner_stats_dates");
  }
  const f = formattedCount;
  const lines = [
    "📊 Статистика LOOPA",
    "",
    "Зарегистрировано: " + f(stats.registered),
    ...(stats.audience_registered == null ? [] : [
      "Аудитория (без известных тестовых): " + f(stats.audience_registered),
      "Собственные / тестовые регистрации: " + f(stats.test_registered),
      "Активные за сутки без тестовых: " + f(stats.audience_active_24h),
      "Активные за месяц без тестовых: " + f(stats.audience_active_30d),
    ]),
    "Онлайн: " + f(stats.online),
    "Новые регистрации:",
    "• Сегодня: " + f(stats.new_today),
    "• За 7 дней: " + f(stats.new_7d),
    "• За 30 дней: " + f(stats.new_30d),
    "Активные за 24 часа: " + f(stats.active_24h),
    "Активные за 30 дней: " + f(stats.active_30d),
    "",
    "Активные комнаты: " + f(stats.active_rooms),
    "Сейчас смотрят вместе: " + f(stats.watching_together),
    "Создано комнат за 24 часа: " + f(stats.rooms_created_24h),
    "",
    "Выбор платформы в комнатах за 30 дней:",
    "• YouTube: " + f(stats.providers.youtube),
    "• VK Видео: " + f(stats.providers.vk),
    "• RUTUBE: " + f(stats.providers.rutube),
  ];
  if (stats.platform_playback) {
    const a=stats.platform_playback;
    lines.push("", "▶ Воспроизведение за 30 дней (без известных тестовых)");
    for (const [k,name] of [["youtube","YouTube"],["vk","VK Видео"],["rutube","RUTUBE"]]) {
      const p=a.providers[k];
      const duration = s => s < 60 ? f(s)+" сек." : (s >= 3600 ? f(Math.floor(s/3600))+" ч " : "")+f(Math.floor(s/60)%60)+" мин "+f(s%60)+" сек.";
      lines.push("", name, "• Ведущие, запустившие видео: "+f(p.hosts));
      if (p.rooms == null) {
        lines.push("• Дни просмотра по комнатам: "+f(p.room_days), "• Дни совместного просмотра по комнатам: "+f(p.shared_room_days));
      } else {
        lines.push("• Комнаты с воспроизведением: "+f(p.rooms), "• Комнаты с совместным просмотром: "+f(p.shared_rooms));
      }
      lines.push("• Время воспроизведения: "+duration(p.seconds));
      lines.push("Тесты: "+f(p.test_rooms ?? p.test_room_days)+(p.test_rooms == null ? " дней по комнатам, " : " комнат, ")+duration(p.test_seconds));
    }
    lines.push("Оценка по движению позиции ведущего; совместность — по присутствию гостя.", "Сбор с "+timestamp.format(Date.parse(a.started_at))+" МСК.");
  }
  if (stats.retention) {
    const r = stats.retention;
    const rate = (n, d) => d > 0 ? Math.round(100*n/d) + "% (" + f(n) + "/" + f(d) + ")" : "Недостаточно данных";
    lines.push("", "📈 Возвращаемость (без известных тестовых)",
      "Наблюдаемые пользователи: " + f(r.observed),
      "Вернулись в другой день: " + f(r.returned),
      "D1: " + rate(r.d1_returned,r.d1_eligible),
      "D7: " + rate(r.d7_returned,r.d7_eligible),
      "Отсчёт от первого учтённого дня активности.",
      "Сбор с " + timestamp.format(Date.parse(r.started_at)) + " МСК.");
  }
  if (sampled - collected < 30 * 86400000) {
    lines.push("", "События комнат учитываются с " + timestamp.format(collected) + " МСК.");
  }
  lines.push("", "Обновлено " + timestamp.format(sampled) + " МСК");
  return lines.join("\n");
}

function isOwnerChat(message, actorId, ownerId) {
  return Number.isSafeInteger(ownerId) && ownerId > 0 && actorId === ownerId
    && message?.chat?.type === "private" && message.chat.id === ownerId;
}

export async function handleOwnerStats({ ownerId, message, callback, load, api }) {
  const target = callback ? callback.message : message;
  const actorId = callback ? callback.from?.id : message?.from?.id;
  if (!isOwnerChat(target, actorId, ownerId)) return;
  if (callback && (callback.data !== STATS_REFRESH || typeof callback.id !== "string"
    || !callback.id.length || callback.id.length > 128 || !Number.isSafeInteger(target.message_id)
    || target.message_id <= 0 || !Number.isSafeInteger(target.date) || target.date <= 0)) return;

  let text;
  try {
    text = formatOwnerStats(await load());
  } catch {
    const unavailable = "Статистика временно недоступна. Попробуй ещё раз.";
    if (callback) {
      await api("answerCallbackQuery", { callback_query_id: callback.id, text: unavailable, show_alert: true });
    } else {
      await api("sendMessage", { chat_id: ownerId, text: unavailable });
    }
    return;
  }
  const payload = {
    chat_id: ownerId, text,
    reply_markup: { inline_keyboard: [[{ text: "Обновить статистику", callback_data: STATS_REFRESH, style: "primary" }]] },
  };
  if (callback) {
    await api("answerCallbackQuery", { callback_query_id: callback.id });
    try {
      await api("editMessageText", { ...payload, message_id: target.message_id });
    } catch (error) {
      if (error?.code !== "message_not_modified") throw error;
    }
  } else {
    await api("sendMessage", { ...payload, protect_content: true });
  }
}
