import { data, Form, useLoaderData, useSearchParams } from 'react-router';
import { publicConfig, serverSupabase } from '../lib/supabase.server';
import { ThemeSwitch } from '../components/theme-switch';
export async function loader({request}:{request:Request}){
 if(!publicConfig().configured)return data({configured:false,email:null as string|null},{headers:{'Cache-Control':'no-store'}});
 const {supabase,headers}=serverSupabase(request);
 const {data:{user}}=await supabase.auth.getUser();
 return data({configured:true,email:user?.email??null},{headers});
}
export function headers({loaderHeaders}:{loaderHeaders:Headers}){return loaderHeaders;}
export function meta(){return [{title:'Wisnip'}];}
export default function Home(){const {configured,email}=useLoaderData<typeof loader>();const [params]=useSearchParams();return <main className="mx-auto max-w-3xl p-6 sm:p-12"><header className="flex items-center justify-between border-b border-border pb-4"><h1 className="text-xl font-semibold">Wisnip</h1><ThemeSwitch/></header><section className="mt-10 rounded-xl border border-border bg-surface p-6"><h2 className="text-lg font-medium">Project foundation</h2><p className="mt-2 text-muted">{configured?'Supabase configured':'Add Supabase credentials to .env'}</p>{params.has('authError')&&<p role="alert" className="mt-3">Authentication failed. Check your Supabase settings.</p>}{configured&&(email?<Form method="post" action="/auth/logout"><p className="my-3">{email}</p><button className="rounded-lg border border-border px-4 py-2">Sign out</button></Form>:<Form method="post" action="/auth/login"><button className="mt-4 rounded-lg border border-border px-4 py-2">Continue with Google</button></Form>)}</section></main>;}
