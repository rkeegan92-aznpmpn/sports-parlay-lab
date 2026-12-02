import type {Metadata} from 'next';
import {SportsWorkspace} from './SportsWorkspace';

export const metadata:Metadata={title:'Sports Parlay Lab'};

export default function SportsHome(){
  return <SportsWorkspace/>;
}
