import 'dotenv/config';
import { createServerClient } from '@supabase/ssr';
import { parse, serialize } from 'cookie';
import { timedFetch } from './server-timing.server';
export function publicConfig(){
 const url=process.env.SUPABASE_URL ?? '';
 const key=process.env.SUPABASE_PUBLISHABLE_KEY ?? '';
 return {url,key,configured:!!url && !!key && !url.includes('YOUR_PROJECT') && !key.startsWith('YOUR_')};
}
export function serverSupabase(request:Request){
 const {url,key,configured}=publicConfig();
 if(!configured) throw new Response('Configure Supabase in .env first.',{status:503});
 const headers=new Headers({'Cache-Control':'private, no-store'});
 const jar=parse(request.headers.get('Cookie') ?? '');
 // Match the installed Supabase client's default, including SSR cookie chunks.
 const sessionCookie = 'sb-' + new URL(url).hostname.split('.')[0] + '-auth-token';
 const hasSessionCookie = Object.keys(jar).some(name => name === sessionCookie || name.startsWith(sessionCookie + '.'));
 const supabase=createServerClient(url,key,{global:{fetch:timedFetch},cookies:{getAll(){return Object.entries(jar).flatMap(([name,value])=> value===undefined?[]:[{name,value}]);},setAll(cookies){for(const {name,value,options} of cookies){jar[name]=value;headers.append('Set-Cookie',serialize(name,value,options));}}}});
 return {supabase,headers,hasSessionCookie};
}

let anonymous: ReturnType<typeof createServerClient> | undefined;
/**
 * A client without the visitor's cookies, for reads whose result never depends on the caller.
 * It holds no session (nothing signs in with it), so one instance is shared by all requests.
 */
export function anonymousSupabase(){
 const {url,key,configured}=publicConfig();
 if(!configured) throw new Response('Configure Supabase in .env first.',{status:503});
 anonymous??=createServerClient(url,key,{global:{fetch:timedFetch},cookies:{getAll(){return [];},setAll(){}}});
 return {supabase:anonymous,headers:new Headers({'Cache-Control':'private, no-store'})};
}
