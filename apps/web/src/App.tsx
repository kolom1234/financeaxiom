import { useEffect, type JSX } from "react";
import { Navigate, NavLink, Route, Routes, useLocation, useNavigationType } from "react-router-dom";
import { HomePage } from "./routes/HomePage";
import { EntityPage } from "./routes/EntityPage";
import { IndicatorPage } from "./routes/IndicatorPage";
import { FilingPage } from "./routes/FilingPage";
import { LegalPage } from "./routes/LegalPage";
import { PrivacyPage } from "./routes/PrivacyPage";
import { TermsPage } from "./routes/TermsPage";
import { NotFoundPage } from "./routes/NotFoundPage";
import { DisclaimerBlock } from "./components/DisclaimerBlock";
import { SiteDirectory } from "./components/SiteDirectory";
import { applyPageMeta } from "./lib/pageHead";

export default function App(): JSX.Element {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();

  useEffect(() => {
    applyPageMeta(pathname);
    // A followed link opens the new page at its top; back and forward keep the browser's position.
    if (navigationType !== "POP") {
      window.scrollTo(0, 0);
    }
  }, [pathname, navigationType]);

  return (
    <div className="app-shell">
      <header className="topbar glass-panel">
        <div className="brand-wrap">
          <span className="brand-dot" aria-hidden />
          <span className="brand-title">Open Finance Pulse</span>
        </div>
        <nav className="nav-links" aria-label="Primary">
          <NavLink to="/" className="nav-link">
            Home
          </NavLink>
          <NavLink to="/legal" className="nav-link">
            Legal
          </NavLink>
          <NavLink to="/privacy" className="nav-link">
            Privacy
          </NavLink>
          <NavLink to="/terms" className="nav-link">
            Terms
          </NavLink>
        </nav>
      </header>

      <main className="main-shell">
        {/* The key starts each page afresh: from one company to another, nothing of the first stays. */}
        <Routes key={pathname}>
          <Route path="/" element={<HomePage />} />
          <Route path="/t/:slug" element={<EntityPage />} />
          <Route path="/i/:seriesId" element={<IndicatorPage />} />
          <Route path="/f/:accession" element={<FilingPage />} />
          {/* Removed features (accounts, alerts, GDELT news index); old links land on the dashboard. */}
          {["/alerts", "/login", "/signup", "/forgot-password", "/source/gdelt"].map((path) => (
            <Route key={path} path={path} element={<Navigate to="/" replace />} />
          ))}
          <Route path="/legal" element={<LegalPage />} />
          <Route path="/privacy" element={<PrivacyPage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </main>

      <footer className="footer-wrap">
        <SiteDirectory />
        <DisclaimerBlock />
      </footer>
    </div>
  );
}
