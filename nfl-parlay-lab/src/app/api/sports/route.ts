import {NextResponse} from 'next/server';
import {listSports} from '@/lib/sports/registry.ts';
import {allRiskChoices} from '@/lib/riskPresets.ts';
import {DEFAULT_PAPER_STAKE_CENTS,MIN_PAPER_STAKE_CENTS,MAX_PAPER_STAKE_CENTS} from '@/lib/stake.ts';
import {BOOKS,SPORT_FEEDS} from '@/lib/sports/slate.ts';
export const dynamic='force-dynamic';
/** Static capability listing. Makes no provider request and exposes no credentials. */
export async function GET(){return NextResponse.json({sports:listSports(),snapshotGeneration:{sports:Object.keys(SPORT_FEEDS),source:'PropLine',books:BOOKS,minPicks:4,maxPicks:8},riskChoices:allRiskChoices(),paperStake:{defaultCents:DEFAULT_PAPER_STAKE_CENTS,minCents:MIN_PAPER_STAKE_CENTS,maxCents:MAX_PAPER_STAKE_CENTS}},{headers:{'Cache-Control':'no-store'}});}
