import { redirect } from 'react-router';
import { serverSupabase } from '../lib/supabase.server';
export async function action({request}:{request:Request}){
 const {supabase,headers}=serverSupabase(request);
 const {error}=await supabase.auth.signOut();
 return redirect(error?'/?authError=logout':'/',{headers});
}
