const currency = {
  style: "currency",
  currency: "USD",
  currencyDisplay: "narrowSymbol",
} as const;

// Display spendable credit without rounding up. Usage totals are rounded and
// individual charges can have up to nine decimal places.
function createCreditFormats(locale: string) {
  const precision = {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
    roundingMode: "trunc",
  } as const;
  const creditNumber = new Intl.NumberFormat(locale, precision);
  const creditSymbol = new Intl.NumberFormat(locale, { ...precision, ...currency });
  const creditAmount = new Intl.NumberFormat(locale, {
    ...precision,
    ...currency,
    currencyDisplay: "code",
  });
  const charge = new Intl.NumberFormat(locale, { ...currency, maximumFractionDigits: 9 });
  const total = new Intl.NumberFormat(locale, { ...currency, maximumFractionDigits: 4 });
  const formatCredit = (amount: number, formatter = creditSymbol) =>
    amount > 0 && amount < 0.0001 ? "<" + formatter.format(0.0001) : formatter.format(amount);
  return { creditNumber, creditSymbol, creditAmount, formatCredit, charge, total };
}

const formats = new Map<string, ReturnType<typeof createCreditFormats>>();

export function creditFormats(locale: string) {
  let entry = formats.get(locale);
  if (!entry) {
    entry = createCreditFormats(locale);
    formats.set(locale, entry);
  }
  return entry;
}
