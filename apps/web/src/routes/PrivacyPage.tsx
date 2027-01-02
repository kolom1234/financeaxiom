import type { JSX } from "react";
export function PrivacyPage(): JSX.Element {
  return (
    <section className="page-wrap">
      <article className="glass-panel card-stack">
        <h1>Privacy</h1>
        <p>Effective date: 2026-12-19.</p>
        <p>
          Open Finance Pulse is a public data dashboard. There are no accounts or sign-in, and the site sets no
          cookies, stores nothing about you in your browser, and loads no advertising, analytics or tracking scripts.
        </p>
        <h2>Request data</h2>
        <p>
          The site and its API are served by Cloudflare. Like any web host, Cloudflare processes the request data your
          browser sends (such as your IP address) to deliver and protect the service. We use the IP address only to
          rate-limit API requests, in a short-lived counter that expires within minutes, and do not combine it with
          other data.
        </p>
        <h2>Discontinued features</h2>
        <p>
          Accounts, alert rules and push notifications were discontinued in December 2026. If you had an account, you
          can ask us to delete any remaining data.
        </p>
        <h2>Requests and contact</h2>
        <p>
          Privacy requests (access, correction, deletion, objection) can be sent to{" "}
          <a href="mailto:contact@financeaxiom.com">contact@financeaxiom.com</a>.
        </p>
      </article>
    </section>
  );
}
