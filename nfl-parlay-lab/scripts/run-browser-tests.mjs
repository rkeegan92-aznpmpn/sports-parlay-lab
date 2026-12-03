import {spawnSync} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cwd=fileURLToPath(new URL('../',import.meta.url));
const windows=process.platform==='win32';
const command=process.env.PARLAY_PYTHON;
const candidates=command?[[command]]:windows?[['py','-3'],['python'],['python3']]:[['python3'],['python']];
const available=candidates.filter(([exe,...args])=>spawnSync(exe,[...args,'-c','import sys; assert sys.version_info.major == 3'],{cwd,timeout:5000}).status===0);
const python=available.find(([exe,...args])=>spawnSync(exe,[...args,'-c','import playwright.sync_api'],{cwd,timeout:5000}).status===0);
if(!python){
  console.error(available.length?'Python 3 found, but Playwright is missing. Install tests/e2e/requirements.txt in that interpreter.':
    'No Python 3 interpreter found. Set PARLAY_PYTHON to an installed Python executable if it is outside PATH.');
  process.exit(1);
}
const [exe,...args]=python;
const workflows=['security','sports_workspace','manual','grading','fanduel','first_quarter','research_preview','market_explorer','q1_game_selector','multi_provider','propline','paper','one_touch'];
const screenshotDir=process.env.PARLAY_E2E_SCREENSHOTS_DIR || mkdtempSync(join(tmpdir(),'parlay-e2e-screenshots-'));
const env={...process.env,ODDS_API_KEY:'',PROPLINE_API_KEY:'',FANDUEL_API_KEY:'',
  PARLAY_LOOPBACK_PROXY:'0',PARLAY_TUNNEL_BACKEND_ORIGIN:'',
  PYTHONDONTWRITEBYTECODE:'1',PARLAY_E2E_SCREENSHOTS_DIR:screenshotDir};
for(const workflow of workflows){
  const result=spawnSync(exe,[...args,`tests/e2e/${workflow}_workflow.py`],{cwd,env,stdio:'inherit'});
  if(result.error)console.error(result.error.message);
  if(result.status!==0)process.exit(result.status??1);
}
