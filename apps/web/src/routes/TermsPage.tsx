import type { JSX } from "react";
export function TermsPage(): JSX.Element {
  return (
    <section className="page-wrap">
      <article className="glass-panel card-stack">
        <h1>Terms</h1>
        <p>Effective date: 2026-12-19.</p>
        <h2>Service Scope</h2>
        <p>
          Open Finance Pulse is a public data dashboard of official statistics and SEC filing metadata, with links to
          the official source pages.
        </p>
        <h2>Not Investment Advice</h2>
        <p>
          All content is informational only and does not constitute financial, legal, tax, accounting, or investment
          advice.
        </p>
        <h2>Source Rights</h2>
        <p>
          Publisher article body text, publisher images, and publisher-original headlines are not republished. Source
          links are provided for original content access.
        </p>
        <h2>Acceptable Use</h2>
        <p>
          You agree not to abuse, interfere with, or attempt unauthorized access to the service, including automated
          activity that degrades reliability or bypasses rate limits.
        </p>
        <h2>Availability and Changes</h2>
        <p>
          Features, data coverage, and source availability may change without notice due to technical, policy, or
          licensing constraints.
        </p>
        <h2>Privacy</h2>
        <p>
          How request data is handled is described on the <a href="/privacy">Privacy</a> page.
        </p>
        <h2>Contact</h2>
        <p>
          For legal/privacy requests, contact <a href="mailto:contact@financeaxiom.com">contact@financeaxiom.com</a>.
        </p>
        <h2>Disputes</h2>
        <p>
          Unless local mandatory law states otherwise, disputes are handled under the law of the service operator's
          principal place of business.
        </p>
      </article>
    </section>
  );
}
