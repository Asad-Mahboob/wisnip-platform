import { Links, Meta, Outlet, Scripts, ScrollRestoration, useLocation } from "react-router";
import type { ReactNode } from "react";
import "./app.css";

const themeInit = `try{var t=localStorage.getItem('wisnip-theme');if(t!=='light'&&t!=='dark')t='system';document.documentElement.dataset.theme=t==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):t;}catch(e){}`;

export function Layout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const admin = /^\/admin(?:\/|$)/.test(pathname);
  return <html lang="en" suppressHydrationWarning>
    <head>
      <meta charSet="utf-8"/>
      <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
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

export default function App() {
  return <Outlet/>;
}
