import { validatedMutationOrigin } from "../lib/request-origin.server";
import { redirect } from 'react-router';
import { serverSupabase } from '../lib/supabase.server';
export async function action({request}:{request:Request}){
 if (!validatedMutationOrigin(request)) throw new Response("Invalid request origin.", { status: 403 });
 const {supabase,headers}=serverSupabase(request);
 const {error}=await supabase.auth.signOut();
 return redirect(error?'/?authError=logout':'/',{headers});
}
