import { Links, Meta, Outlet, Scripts, ScrollRestoration, UNSAFE_FrameworkContext, useLocation, useMatches } from "react-router";
import { useContext, type ReactNode } from "react";
import { preload } from "react-dom";
import "./app.css";

const themeInit = `try{var t=localStorage.getItem('wisnip-theme');if(t!=='light'&&t!=='dark')t='system';document.documentElement.dataset.theme=t==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):t;}catch(e){}`;

export function Layout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const admin = /^\/admin(?:\/|$)/.test(pathname);
  return <html lang="en" suppressHydrationWarning>
    <head>
      <meta charSet="utf-8"/>
      <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
      <StylesFirst/>
      <Meta/>
      <Links/>
      <link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48"/>
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" sizes="any"/>
      <link rel="icon" href="/favicon-96.png" type="image/png" sizes="96x96"/>
      <link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180"/>
      {!admin && <link rel="manifest" href="/site.webmanifest"/>}
      {admin && <meta name="robots" content="noindex, nofollow"/>}
      <script dangerouslySetInnerHTML={{ __html: themeInit }}/>
    </head>
    <body>{children}<ScrollRestoration/><Scripts/></body>
  </html>;
}

/**
 * Requests the page's render-blocking stylesheets before the route module preloads. React
 * emits resource hints in call order, and <Scripts/> (rendered last) adds two dozen module
 * preloads that otherwise take the first connections and bandwidth while first paint waits
 * for CSS. Measured on a Flow page under Slow 4G and 4x CPU: LCP 1.96 -> 1.70 s.
 */
function StylesFirst() {
  const framework = useContext(UNSAFE_FrameworkContext);
  const matches = useMatches();
  if (framework) for (const match of matches)
    for (const href of framework.manifest.routes[match.id]?.css ?? []) preload(href, { as: "style", fetchPriority: "high" });
  return null;
}

export default function App() {
  return <Outlet/>;
}
