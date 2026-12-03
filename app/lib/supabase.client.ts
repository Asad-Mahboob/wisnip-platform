import { createBrowserClient } from '@supabase/ssr';
export function browserSupabase(url:string,key:string){return createBrowserClient(url,key);}
