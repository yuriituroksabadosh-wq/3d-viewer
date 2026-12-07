// Ціна шухляди за довжиною напрямних (NL): найбільша NL з таблиці byL, що влазить у глибину корпусу мінус 40 мм.
// dr: { price, byL?: { "350": грн, ... } } з *-cost.json; без byL — стара ціна price.
export function drawerPrice(dr, depth) {
  if (!dr) return 0;
  const t = dr.byL;
  if (!t) return dr.price || 0;
  const ls = Object.keys(t).map(Number).filter((n) => n > 0).sort((a, b) => a - b);
  if (!ls.length) return dr.price || 0;
  const fit = ls.filter((l) => l <= depth - 40);
  return t[fit.length ? fit[fit.length - 1] : ls[0]];
}
