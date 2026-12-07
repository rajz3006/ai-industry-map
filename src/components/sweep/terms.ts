// One plain explanation per term of the Sweep Setups tab (ASD-STE100 style: short sentences,
// active voice, one idea per sentence). Every InfoTip for a term uses the text here, so the
// tab explains each term in the same words everywhere.

export const TIP = {
  sweep:
    "A sweep: the price goes just past a pool, then turns back. Stop orders rest at the pool, and the sweep fills them.",
  pool: "A pool is a recent low or high that the price has not gone past yet. Many stop orders rest there.",
  poolBelow: "A pool below the price: a recent low that the price has not gone below. The long setup uses it.",
  poolAbove: "A pool above the price: a recent high that the price has not gone above. The short setup uses it.",
  floor: "The floor is the lowest price a long sweep can reach. If the price goes lower, the setup fails.",
  ceiling: "The ceiling is the highest price a short sweep can reach. If the price goes higher, the setup fails.",
  displacement:
    "Displacement: one strong day that moves the price back past the pool. The day needs a wide range, a close near its end and high volume.",
  hold: "Hold: the next two closes must stay on the correct side of the pool.",
  momentum:
    "Momentum: a close past the best price since the displacement. The MACD bar must also grow in the trade direction.",
  atr: "ATR (average true range) is the average size of one day's price move over 14 days. The rules measure distances in ATR.",
  macd: "MACD is a trend indicator. Its histogram bar shows if the trend gets stronger or weaker.",
  r: "R is the risk of one trade: the distance from entry to stop. A result of +1R is a gain equal to that risk. A result of −1R is a full loss.",
  oneR: "1R is the risk per share: the distance from entry to stop. The tab gives all results in R.",
  profitFactor: "Profit factor: all gains divided by all losses. A value above 1 means that the gains were larger.",
  drawdown:
    "The largest fall of the running total from its highest point. The tab shows it in R. It also shows it as a percent of an account that risks 0.5% on each trade.",
  exits:
    "Stop: the price hit the stop. Breakeven: the price came back to the entry after the trade took half. Target: the price hit the target. Time stop: the trade closed on its last day.",
  timeStop: "The time stop: on this day, sell all shares that are left at the close.",
  basisPoint: "A basis point is 0.01%. So 5 basis points is 0.05% of the price.",
  inSample: "In sample: the years that we used to set the rules. Out of sample: later years that we did not use. Only the out-of-sample result is a fair test.",
  perYear: "The first percent is the total return. The percent \"a year\" is the average growth each year (compound annual growth).",
} as const;

/** The four steps of a setup, by step number. */
export const STEP_TIPS: Record<number, string> = {
  1: `${TIP.sweep} The sweep must not go past the floor (long) or the ceiling (short).`,
  2: TIP.displacement,
  3: TIP.hold,
  4: TIP.momentum,
};
