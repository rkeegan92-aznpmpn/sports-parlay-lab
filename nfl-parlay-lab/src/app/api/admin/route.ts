import {sportWorkspaces,sportsDashboard} from '@/lib/sports/workspaces';

export const dynamic='force-dynamic';

export function GET(request:Request){
  const next=new URL(request.url).searchParams.get('next');
  const destination=next==='sports'?sportsDashboard:sportWorkspaces.find(workspace=>workspace.slug===next)?.href??'/';
  return new Response(null,{status:303,headers:{Location:destination,'Cache-Control':'no-store'}});
}
