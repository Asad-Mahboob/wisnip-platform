import { redirect } from 'react-router';
import { serverSupabase } from '../lib/supabase.server';
export async function loader({request}:{request:Request}){
 const code=new URL(request.url).searchParams.get('code');
 if(!code) return redirect('/?authError=callback');
 const {supabase,headers}=serverSupabase(request);
 const {error}=await supabase.auth.exchangeCodeForSession(code);
 return redirect(error?'/?authError=callback':'/',{headers});
}
