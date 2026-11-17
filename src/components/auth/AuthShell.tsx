import type { ReactNode } from "react";
import ThemeToggle from "./ThemeToggle";

/**
 * Two-column frame shared by /login and /signup: the app's masthead voice on the left, the form
 * card on the right (stacked on narrow screens).
 */
export default function AuthShell({
  heading,
  sub,
  children,
}: {
  heading: string;
  sub?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="au-page">
      <section className="au-intro" aria-label="About this app">
        <p className="edition">
          <span className="pulse" />
          Investigative map · live pricing
        </p>
        <p className="au-title">The AI industry, mapped and priced</p>
        <p className="au-dek">
          A live dependency map of the AI economy — <strong>capital, compute, chips and power</strong> — with
          market data for every public ticker on it.
        </p>
        <ul className="au-points">
          <li>
            <b>The Map</b>
            <span>Who funds, supplies and powers whom, across labs, clouds, silicon and energy.</span>
          </li>
          <li>
            <b>Markets</b>
            <span>Prices and daily movers for every mapped company, refreshed through the day.</span>
          </li>
          <li>
            <b>Earnings</b>
            <span>A calendar of upcoming reports for the companies on the map.</span>
          </li>
        </ul>
      </section>

      <section className="au-card" aria-labelledby="au-heading">
        <div className="au-card-head">
          <div>
            <h1 id="au-heading" className="au-card-h">
              {heading}
            </h1>
            {sub ? <p className="au-card-sub">{sub}</p> : null}
          </div>
          <ThemeToggle />
        </div>
        {children}
      </section>
    </main>
  );
}
