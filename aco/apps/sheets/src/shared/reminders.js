// 工作簿里能看到提醒内容的协作者不一定是收件人。
// 选中账号的提醒按访问者身份发送。只有旧数据和未识别的手填姓名使用显示名。
export function reminderFor(reminder, visitor) {
  if (!Array.isArray(reminder?.users)) return false;
  const accounts = Array.isArray(reminder.accounts) ? reminder.accounts : [];
  if (visitor?.id && accounts.some((v) => v?.id === visitor.id && v.kind === visitor.kind && reminder.users.includes(v.label))) return true;
  const name = visitor?.label ?? "我";
  return reminder.users.includes(name) && !accounts.some((v) => v?.label === name);
}

export const MAX_REMINDER_RECIPIENTS = 500;
export const MAX_REMINDER_NOTE = 1000;

// 一个显示名称可对应多个明确选中的账号。只有未绑定账号的姓名才单独计一人。
export function reminderProblem(remind, value) {
  if (!Number.isFinite(value)) return "日期提醒只能放在日期单元格中";
  if (typeof remind?.at !== "string" || !Number.isFinite(Date.parse(remind.at))) return "请选择有效的提醒时间";
  if (remind.note != null && (typeof remind.note !== "string" || remind.note.length > MAX_REMINDER_NOTE))
    return "提醒备注不能超过 1,000 个字";
  const { users, accounts = [] } = remind;
  if (!Array.isArray(users) || !users.length || users.some((name) => typeof name !== "string" || !name.trim()))
    return "请选择提醒人";
  if (!Array.isArray(accounts)) return "请选择有效的提醒账号";
  const limit = "最多可添加 500 位提醒人";
  if (users.length > MAX_REMINDER_RECIPIENTS || accounts.length > MAX_REMINDER_RECIPIENTS) return limit;
  const names = new Set(users);
  const bound = new Set(), ids = new Set();
  for (const v of accounts) {
    const key = JSON.stringify([v?.kind, v?.id]);
    if (!v || typeof v.id !== "string" || !v.id || typeof v.kind !== "string" || !v.kind ||
        !names.has(v.label) || ids.has(key)) return "请选择有效且不重复的提醒账号";
    ids.add(key);
    bound.add(v.label);
  }
  if (names.size - bound.size + ids.size > MAX_REMINDER_RECIPIENTS) return limit;
  return "";
}

// 已经过期的提醒仍随单元格保存。按当前工作簿计算，插行、剪切和取消后不留旧记录。
export function personalReminders(sheets, visitor) {
  const items = [];
  for (const sheet of sheets) {
    if (sheet.hidden) continue;
    for (const ref in sheet.styles) {
      const r = sheet.styles[ref]?.remind;
      if (!r?.on || !Number.isFinite(sheet.cells[ref]) || !reminderFor(r, visitor)) continue;
      const time = Date.parse(r.at);
      if (Number.isFinite(time)) items.push({
        sheet: sheet.id, name: sheet.name, ref, time, at: r.at, id: r.id,
        note: typeof r.note === "string" ? r.note : "",
      });
    }
  }
  return items.sort((a, b) => a.time - b.time);
}

export function resolveReminder(sheets, visitor, evt) {
  const matches = personalReminders(sheets, visitor).filter((item) => item.at === evt.at &&
    (evt.id ? evt.id === item.id : !item.id && evt.sheet === item.sheet && evt.cell === item.ref && (evt.note ?? "") === item.note));
  return matches.length === 1 ? matches[0] : undefined;
}
