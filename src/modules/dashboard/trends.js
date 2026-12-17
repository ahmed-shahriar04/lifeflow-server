const day = 86_400_000;
const dhakaOffset = 6 * 3_600_000;

export function trendWindow(period, now = new Date()) {
  const shifted = new Date(now.getTime() + dhakaOffset);
  shifted.setUTCHours(0, 0, 0, 0);
  if (period === "week") shifted.setUTCDate(shifted.getUTCDate() - (shifted.getUTCDay() + 6) % 7);
  if (period === "month") shifted.setUTCDate(1);
  const length = { day: 7, week: 8, month: 6 }[period];

  function boundary(offset) {
    const date = new Date(shifted);
    if (period === "month") date.setUTCMonth(date.getUTCMonth() + offset);
    else date.setTime(date.getTime() + offset * day * (period === "week" ? 7 : 1));
    return { key: date.toISOString().slice(0, 10), instant: new Date(date.getTime() - dhakaOffset) };
  }
  const points = Array.from({ length }, (_, i) => boundary(i - length + 1));
  return { points, start: points[0].instant, end: boundary(1).instant };
}
