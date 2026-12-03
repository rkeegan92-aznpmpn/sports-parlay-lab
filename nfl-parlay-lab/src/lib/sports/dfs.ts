export const ENTRY_MODES=['standard','flex'] as const;
export type EntryMode=typeof ENTRY_MODES[number];
export type DfsBook='prizepicks'|'underdog';
export const DFS_PAYOUT_VERSION=1;
export const DFS_RULES={
  prizepicks:{url:'https://www.prizepicks.com/help-center/payouts',date:'October 19, 2026'},
  underdog:{url:'https://help.underdogsports.com/en/articles/13780101-pick-em-standard-flex-entry-payouts',date:'September 25, 2026'},
};
export const entryLimits=(book:'fanduel'|DfsBook,mode:EntryMode='standard')=>({
  min:book==='fanduel'?4:book==='underdog'&&mode==='flex'?3:2,max:book==='prizepicks'?6:8,
});
export const acceptsEntryCount=(book:'fanduel'|DfsBook,mode:EntryMode,count:number)=>{
  const {min,max}=entryLimits(book,mode);
  return Number.isInteger(count)&&count>=min&&count<=max&&(book!=='fanduel'||mode==='standard');
};

// Version 1, published base schedules for unmodified player-only entries.
// https://www.prizepicks.com/help-center/payouts
// https://help.underdogsports.com/en/articles/13780101-pick-em-standard-flex-entry-payouts
const power:Record<DfsBook,Record<number,number>>={
  prizepicks:{2:3,3:6,4:10,5:20,6:37.5},
  underdog:{2:3.5,3:6.5,4:12,5:20,6:35,7:65,8:120},
};
const flex:Record<DfsBook,Record<number,readonly number[]>>={
  prizepicks:{2:[2,.5],3:[3,1],4:[6,1.5],5:[10,2,.4],6:[25,2,.4]},
  underdog:{3:[3.25,1.09],4:[6,1.4],5:[10,2.5],6:[25,2.6,.25],7:[40,2.75,.5],8:[80,3,1]},
};
export function dfsMultiplier(book:DfsBook,mode:EntryMode,count:number,misses=0){
  if(mode==='flex')return flex[book][count]?.[misses]??0;
  return misses===0?(power[book][count]??0):0;
}
