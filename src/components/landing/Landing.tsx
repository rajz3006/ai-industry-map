import Link from "next/link";
import SignupForm from "@/components/auth/SignupForm";
import ThemeToggle from "@/components/auth/ThemeToggle";
import type { SignupMode } from "@/lib/auth/types";

const FEATURES = [
  {
    tag: "Understand",
    title: "The Map",
    body: "An interactive dependency graph of the AI economy: who funds, supplies and powers whom across frontier labs, clouds, chips, foundries and energy.",
  },
  {
    tag: "Understand",
    title: "AI Overview",
    body: "The circular-financing loops and the concentration risks behind the boom, written out plainly rather than buried in a chart.",
  },
  {
    tag: "Watch",
    title: "Markets & Daily Movers",
    body: "Live prices for every public company on the map, grouped by role, plus today's biggest gainers and losers with news and trend context.",
  },
  {
    tag: "Watch",
    title: "Earnings Calendar",
    body: "Upcoming report dates for mapped companies, with a per-ticker earnings playbook so a date comes with context.",
  },
  {
    tag: "Research",
    title: "Opportunities & Catalyst Radar",
    body: "A dip list of mapped stocks trading below recent highs, and forward-looking signals: peer moves, near-term earnings, SEC insider buys and 8-K filings.",
  },
  {
    tag: "Research",
    title: "Evaluator & Stock Picker",
    body: "Step-by-step fundamentals for one ticker and an end-of-day picker with entry, target and stop levels. Access to these is granted per account.",
  },
];

const AUDIENCE = [
  {
    who: "Curious about AI",
    what: "See how the industry actually fits together: which chip, cloud and power suppliers each lab depends on.",
  },
  {
    who: "Investors & analysts",
    what: "Trace exposure through the supply chain, spot circular deals, and check prices and earnings for every name in one place.",
  },
  {
    who: "Founders, writers & students",
    what: "Get a sourced, visual reference for a fast-moving sector instead of stitching together dozens of tabs.",
  },
];

const STEPS = [
  { n: "1", title: "Create a free account", body: "Name, email and a password. Nothing else." },
  { n: "2", title: "Explore the map", body: "Click any company to see its links, its ticker and its live numbers." },
  { n: "3", title: "Follow the money", body: "Use Markets, Movers and the Earnings calendar to track what moves it." },
];

export default function Landing({ mode }: { mode: SignupMode | null }) {
  return (
    <div className="lp">
      <header className="lp-nav">
        <span className="lp-brand">
          <span className="pulse" /> AI Industry Map
        </span>
        <nav className="lp-nav-links" aria-label="Page">
          <a href="#features">What&rsquo;s inside</a>
          <a href="#how">How it works</a>
          <ThemeToggle />
          <Link href="/login" className="au-btn">
            Sign in
          </Link>
        </nav>
      </header>

      <main>
        <section className="lp-hero">
          <div className="lp-hero-copy">
            <p className="edition">
              <span className="pulse" />
              Investigative map · live pricing
            </p>
            <h1 className="lp-h1">The AI industry, mapped and priced.</h1>
            <p className="lp-lede">
              AI is built on a tangle of money, chips, cloud capacity and electricity. This app draws that
              tangle as one live map, then puts a current price and earnings date on every public company in it.
            </p>
            <ul className="lp-checks">
              <li>See who depends on whom, and where the risk concentrates</li>
              <li>Track prices, daily movers and earnings for every mapped ticker</li>
              <li>Free to join, with one login for all of it</li>
            </ul>
            <p className="lp-fine">
              For research and education. Nothing here is investment advice.
            </p>
          </div>

          <div className="au-card lp-signup" id="signup" aria-labelledby="lp-signup-h">
            <div className="au-card-head">
              <div>
                <h2 id="lp-signup-h" className="au-card-h">
                  Create your free account
                </h2>
                <p className="au-card-sub">Takes under a minute. Your own login to the map and live data.</p>
              </div>
            </div>
            <SignupForm next={null} mode={mode} />
          </div>
        </section>

        <section className="lp-section" id="features" aria-labelledby="lp-features-h">
          <h2 id="lp-features-h" className="lp-h2">
            What&rsquo;s inside
          </h2>
          <div className="lp-grid">
            {FEATURES.map((f) => (
              <article key={f.title} className="lp-feature">
                <span className="lp-tag">{f.tag}</span>
                <h3>{f.title}</h3>
                <p>{f.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="lp-section" aria-labelledby="lp-who-h">
          <h2 id="lp-who-h" className="lp-h2">
            Who it helps
          </h2>
          <div className="lp-grid three">
            {AUDIENCE.map((a) => (
              <article key={a.who} className="lp-feature">
                <h3>{a.who}</h3>
                <p>{a.what}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="lp-section" id="how" aria-labelledby="lp-how-h">
          <h2 id="lp-how-h" className="lp-h2">
            How to use it
          </h2>
          <ol className="lp-steps">
            {STEPS.map((s) => (
              <li key={s.n}>
                <span className="lp-step-n">{s.n}</span>
                <div>
                  <h3>{s.title}</h3>
                  <p>{s.body}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="lp-cta">
            <a href="#signup" className="au-btn primary">
              Create your free account
            </a>
            <span>
              Already have one? <Link href="/login">Sign in</Link>
            </span>
          </div>
        </section>
      </main>

      <footer className="lp-foot">
        Market data is delayed or snapshot-based and may be inaccurate. This is a research tool, not financial
        advice.
      </footer>
    </div>
  );
}
