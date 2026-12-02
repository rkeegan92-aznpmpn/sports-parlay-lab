import type {FeedSport} from './slate.ts';

export const sportsDashboard='/sports';
export const sportWorkspaces=[
  {id:'NFL',slug:'nfl',title:'Football',href:'/'},
  {id:'NBA',slug:'nba',title:'Basketball',href:'/sports/nba'},
  {id:'MLB',slug:'mlb',title:'Baseball',href:'/sports/mlb'},
  {id:'MMA',slug:'mma',title:'Mixed Martial Arts',href:'/sports/mma'},
] as const satisfies readonly {id:FeedSport;slug:string;title:string;href:string}[];
