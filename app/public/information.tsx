import { Link } from "react-router";
import { brandDefinition, instagramUrl } from "./seo";

export const informationPages = [
  { path: "/about", title: "About Us", description: brandDefinition },
  { path: "/contact", title: "Contact Us", description: "Get in touch with Wisnip for general enquiries, feedback, educational collaborations, technical support and business enquiries." },
  { path: "/privacy", title: "Privacy Policy", description: "See how Wisnip handles Google sign-in, learning activity, browser storage, Cluster posts and privacy requests." },
  { path: "/terms", title: "Terms of Service", description: "Read Wisnip’s terms for using educational content, managing an account and taking part in Cluster discussions." },
] as const;

export const contactEmail = "wisnip.info@gmail.com";

export function InstagramMark() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true" focusable="false">
    <rect x="3" y="3" width="18" height="18" rx="5"/>
    <circle cx="12" cy="12" r="4"/>
    <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/>
  </svg>;
}

export function InstagramLink({ showLabel = false }: { showLabel?: boolean }) {
  return <a className="wp-instagram-link" href={instagramUrl} target="_blank" rel="noopener noreferrer"
    aria-label={showLabel ? "Instagram @wisnip.in (opens in a new tab)" : "Wisnip on Instagram (opens in a new tab)"}>
    <InstagramMark/>
    {showLabel && <span>Instagram @wisnip.in</span>}
  </a>;
}

export function InformationLinks() {
  return <nav aria-label="Wisnip information" className="wp-info-links">
    <ul>{informationPages.map(({ path, title }) => <li key={path}><Link to={path}>{title}</Link></li>)}</ul>
  </nav>;
}
