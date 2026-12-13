export const GAME_MODES=['all','one','two','multiple'] as const;
export type GameMode=typeof GAME_MODES[number];
export type GameSelection={mode:GameMode;ids:string[];date?:string};
export const ALL_GAMES:GameSelection={mode:'all',ids:[]};
export const NFL_WINDOWS=['week','sunday','sunday-early','sunday-late','sunday-night','monday','thursday'] as const;
export type NflWindow=typeof NFL_WINDOWS[number];

export function parseGameSelection(mode:unknown,ids:unknown,date:unknown):GameSelection|null{
  if(!GAME_MODES.includes(mode as GameMode)||!Array.isArray(ids)||ids.length>32||
    ids.some(id=>typeof id!=='string'||!id.length||id.length>80)||new Set(ids).size!==ids.length||
    mode==='all'&&ids.length||mode==='one'&&ids.length>1||mode==='two'&&ids.length>2)return null;
  if(date!==undefined&&(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||
    !Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date))return null;
  return {mode:mode as GameMode,ids,date:date as string|undefined};
}

export function selectionRequirement(selection:GameSelection):string|null{
  const {mode,ids}=selection;
  if(mode==='one'&&ids.length!==1)return 'Select exactly one upcoming game.';
  if(mode==='two'&&ids.length!==2)return 'Select exactly two upcoming games.';
  if(mode==='multiple'&&ids.length<3)return 'Select at least three upcoming games.';
  return null;
}
