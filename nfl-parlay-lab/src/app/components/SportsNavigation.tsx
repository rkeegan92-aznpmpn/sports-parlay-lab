'use client';

import Link from 'next/link';
import {usePathname} from 'next/navigation';
import {sportWorkspaces,sportsDashboard} from '@/lib/sports/workspaces';

export function SportsNavigation(){
  const pathname=usePathname();
  const linkClass='rounded border border-line px-3 py-2 hover:border-neon aria-[current=page]:border-neon aria-[current=page]:text-neon';
  return <footer className="border-t border-line">
    <nav aria-label="Parlay Lab workspaces" className="mx-auto flex max-w-6xl flex-wrap gap-2 p-4">
      <Link href={sportsDashboard} className={linkClass} aria-current={pathname===sportsDashboard?'page':undefined}>Sports dashboard</Link>
      {sportWorkspaces.map(sport=><Link key={sport.id} href={sport.href} className={linkClass}
        aria-current={pathname===sport.href?'page':undefined}>{sport.id} Parlay Lab</Link>)}
    </nav>
  </footer>;
}
