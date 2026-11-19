// Curated, sourced notes on which tracked companies have a real tie to pharma / biotech /
// life sciences. This is hand-researched (10-K keyword scan plus web sources, 2026-11-19), NOT
// computed live like the cash-flow profile: a 10-K says what a company is, not how big a
// business line is, and the sizes below were read by a person from the filings. It only covers
// the symbols that were assessed — everything else is "not assessed", which is different from
// "no tie". Re-check these when a company files a new 10-K (the Markets tab shows the as-of date).

export type HealthTieLevel =
  /** The 10-K reports a healthcare / medical revenue figure. */
  | "revenue"
  /** The company runs a pharma/biotech/life-science business, but does not disclose its size. */
  | "business"
  /** Pharma/biotech appears as a customer, partner or use case, not a revenue line. */
  | "customer";

export interface HealthTie {
  level: HealthTieLevel;
  /** One-line summary shown in the tooltip. */
  note: string;
  /** Where the figures come from. */
  source: string;
}

export const HEALTH_TIES_AS_OF = "2026-11-19";

/**
 * Symbols whose latest 10-K was scanned for pharma / biotech / life-science / medical language.
 * A symbol in this set without an entry in HEALTH_TIES had only generic mentions (employee
 * medical benefits, "medical" in a list of end markets, ad-policy text) — no material tie.
 */
export const HEALTH_TIES_ASSESSED: ReadonlySet<string> = new Set(
  "MSFT META AAPL NVDA AVGO AMD QCOM CDNS CSCO AMAT LRCX ANET MPWR TER TEL TT CMI EME PWR".split(" ")
);

export const HEALTH_TIES: Record<string, HealthTie> = {
  EME: {
    level: "revenue",
    note:
      "Healthcare (hospitals, surgical centers, medical offices) was $463M in the electrical segment (9%) and $591M in the mechanical segment (8%) in 2025 — about 6% of $16.99B total revenue. Pharma/biotech/life-science plants sit inside a 'high-tech manufacturing' sector with semiconductors and are not split out.",
    source: "EMCOR FY2025 10-K, revenue by market sector",
  },
  TEL: {
    level: "revenue",
    note:
      "Medical (imaging, diagnostic, surgical, minimally invasive interventional components) was $683M in FY2026 — 7% of the Industrial segment, about 3.4% of company revenue. It was $692M (9%) a year earlier.",
    source: "TE Connectivity FY2026 10-K, Industrial Solutions end markets",
  },
  CDNS: {
    level: "business",
    note:
      "OpenEye / Cadence Molecular Sciences sells drug-discovery software (19 of the top 20 pharma companies were customers at the 2022 acquisition, about $500M). 'Life Sciences AI' is one of three stated growth pillars. Revenue is not disclosed and is small against $5.3B total.",
    source: "Cadence FY2025 10-K; 2022 OpenEye announcement",
  },
  TT: {
    level: "business",
    note:
      "Life-sciences businesses (Helmer Scientific, bought May 2023 for $266M; FARRAR; Diversified Laboratory Repair) and Thermo King pharma cold-chain storage. Revenue is not disclosed.",
    source: "Trane Technologies 10-K and company materials",
  },
  MSFT: {
    level: "business",
    note:
      "'Health and Life Sciences cloud services' (formerly Nuance Healthcare) and drug-discovery work on Azure. Reported inside the Azure line; size not disclosed.",
    source: "Microsoft FY2026 10-K",
  },
  NVDA: {
    level: "customer",
    note:
      "Pharma is a customer and use case, not a revenue line: BioNeMo drug-discovery software and a co-innovation lab with Eli Lilly (up to $1B over five years, announced January 2026). The 10-K mentions drug discovery once.",
    source: "Nvidia FY2026 10-K; January 2026 announcement",
  },
  PWR: {
    level: "customer",
    note: "Builds electrical infrastructure for healthcare and pharmaceutical facilities among many facility types; one mention in the 10-K, no size given.",
    source: "Quanta Services FY2025 10-K",
  },
};

export const HEALTH_TIE_LABEL: Record<HealthTieLevel, string> = {
  revenue: "Disclosed revenue",
  business: "Own business (size n/d)",
  customer: "Customer / use case",
};
