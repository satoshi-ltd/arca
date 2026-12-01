export const clockTime = (value) =>
  new Date(value).toLocaleTimeString("en", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
export function pauseEnd(value, now = new Date()) {
  const end = new Date(value);
  return end.toDateString() === now.toDateString()
    ? clockTime(end)
    : `${end.toLocaleDateString("en", { weekday: "short" })} ${clockTime(end)}`;
}
export function dayTime(value, now = new Date()) {
  const at = new Date(value);
  const days = Math.round((new Date(now.toDateString()) - new Date(at.toDateString())) / 86400000);
  if (!days) return clockTime(at);
  const day = days > 0 && days < 7 ? { weekday: "long" } : { month: "short", day: "numeric" };
  return `${at.toLocaleDateString("en", day)} ${clockTime(at)}`;
}
