import { useEffect,useState } from 'react';
type Theme='light'|'dark'|'system';
export function ThemeSwitch(){
 const [theme,setTheme]=useState<Theme>('system');
 const [ready,setReady]=useState(false);
 useEffect(()=>{try{const t=localStorage.getItem('wisnip-theme');if(t==='light'||t==='dark'||t==='system')setTheme(t);}catch{}setReady(true);},[]);
 useEffect(()=>{if(!ready)return;const media=matchMedia('(prefers-color-scheme: dark)');const apply=()=>{document.documentElement.dataset.theme=theme==='system'?(media.matches?'dark':'light'):theme;};apply();try{localStorage.setItem('wisnip-theme',theme);}catch{}media.addEventListener('change',apply);return()=>media.removeEventListener('change',apply);},[theme,ready]);
 return <select aria-label="Theme" value={theme} onChange={e=>setTheme(e.target.value as Theme)} className="rounded-lg border border-border bg-surface px-3 py-2 text-text"><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select>;
}
