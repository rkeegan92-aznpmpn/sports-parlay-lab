export const dynamic='force-dynamic';

export function GET(request:Request){
  const destination=new URL(request.url).searchParams.get('next')==='sports'?'/sports':'/';
  return new Response(null,{status:303,headers:{Location:destination,'Cache-Control':'no-store'}});
}
