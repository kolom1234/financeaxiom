import type { JSX } from "react";
import { Link } from "react-router-dom";
import { COMPANIES, INDICATORS } from "../lib/siteCatalog";

/** Links to every indicator and company page, on every page. */
export function SiteDirectory(): JSX.Element {
  return (
    <nav className="site-directory" aria-label="Indicators and companies">
      <div>
        <h2>Indicators</h2>
        <ul>
          {INDICATORS.map((entry) => (
            <li key={entry.code}>
              <Link to={`/i/${entry.code}`}>{entry.name}</Link>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h2>SEC filings by company</h2>
        <ul>
          {COMPANIES.map((entry) => (
            <li key={entry.slug}>
              <Link to={`/t/${entry.slug}`}>
                {entry.name} ({entry.ticker})
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
