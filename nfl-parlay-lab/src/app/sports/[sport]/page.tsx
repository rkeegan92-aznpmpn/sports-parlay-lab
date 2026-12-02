import type {Metadata} from 'next';
import {notFound,redirect} from 'next/navigation';
import {sportWorkspaces} from '@/lib/sports/workspaces';
import {SportsWorkspace} from '../SportsWorkspace';

type PageProps={params:Promise<{sport:string}>};

export const dynamicParams=false;

export function generateStaticParams(){
  return sportWorkspaces.map(workspace=>({sport:workspace.slug}));
}

export async function generateMetadata({params}:PageProps):Promise<Metadata>{
  const {sport}=await params;
  const workspace=sportWorkspaces.find(value=>value.slug===sport);
  if(!workspace)notFound();
  return {title:`${workspace.id} Parlay Lab`,description:`${workspace.title} player props, ticket research, and virtual paper tracking.`};
}

export default async function SportPage({params}:PageProps){
  const {sport}=await params;
  const workspace=sportWorkspaces.find(value=>value.slug===sport);
  if(!workspace)notFound();
  if(workspace.id==='NFL')redirect(workspace.href);
  return <SportsWorkspace sport={workspace.id}/>;
}
