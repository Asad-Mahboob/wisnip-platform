import { Links, Meta, Outlet, Scripts, ScrollRestoration } from 'react-router';
import type { ReactNode } from 'react';
import './app.css';
const themeInit=`try{var t=localStorage.getItem('wisnip-theme');if(t!=='light'&&t!=='dark')t='system';document.documentElement.dataset.theme=t==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):t;}catch(e){}`;
export function Layout({children}:{children:ReactNode}){return <html lang="en" suppressHydrationWarning><head><meta charSet="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><Meta/><Links/><script dangerouslySetInnerHTML={{__html:themeInit}}/></head><body>{children}<ScrollRestoration/><Scripts/></body></html>;}
export default function App(){return <Outlet/>;}
