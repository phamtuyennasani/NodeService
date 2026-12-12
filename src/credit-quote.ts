// Shared by CRM, the embedded widget and the API. Prices remain server-side.
export interface CreditQuote {
  credit_hold?: number
  credit_holds?: { through: number, amount: number }[]
}

export function creditHoldAt(quote: CreditQuote | undefined, words?: number | null) {
  if (!words || !quote?.credit_holds?.length) return quote?.credit_hold
  return (quote.credit_holds.find(tier => words <= tier.through) ?? quote.credit_holds.at(-1))?.amount
}
