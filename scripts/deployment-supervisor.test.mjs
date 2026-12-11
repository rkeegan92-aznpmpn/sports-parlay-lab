import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';
import {supervise} from '../nfl-parlay-lab/scripts/supervise.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
class Child extends EventEmitter {
  signals=[];
  constructor(stubborn=false){super();this.stubborn=stubborn;}
  kill(signal){
    this.signals.push(signal);
    if(!this.stubborn||signal==='SIGKILL')queueMicrotask(()=>this.emit('close',null,signal));
    return true;
  }
}
test('deployment SIGTERM exits cleanly after stopping both children',async()=>{
  const app=new Child(),collector=new Child(),exits=[];
  const s=supervise({startApp:()=>app,startCollector:()=>collector,exit:code=>exits.push(code)});
  s.stop('SIGTERM');await tick();
  assert.deepEqual(app.signals,['SIGTERM']);assert.deepEqual(collector.signals,['SIGTERM']);
  assert.deepEqual(exits,[0]);s.stop();assert.deepEqual(exits,[0]);
});
test('unexpected web process failure is not hidden as a clean shutdown',async()=>{
  const app=new Child(),collector=new Child(),exits=[];
  supervise({startApp:()=>app,startCollector:()=>collector,exit:code=>exits.push(code)});
  app.emit('close',null,'SIGKILL');await tick();
  assert.deepEqual(exits,[1]);assert.deepEqual(collector.signals,['SIGTERM']);
});
test('unexpected nonzero web exit preserves exit code',async()=>{
  const app=new Child(),exits=[];
  supervise({startApp:()=>app,exit:code=>exits.push(code)});
  app.emit('close',7,null);assert.deepEqual(exits,[7]);
});
test('collector crash restarts worker without exiting web service',async()=>{
  const app=new Child(),workers=[],exits=[];
  const s=supervise({startApp:()=>app,startCollector:()=>{const child=new Child();workers.push(child);return child;},restartMs:5,exit:code=>exits.push(code)});
  workers[0].emit('close',1,null);
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(workers.length,2);assert.deepEqual(exits,[]);
  s.stop();await tick();assert.deepEqual(exits,[0]);
});
test('intentional stop with a stuck child cannot report an unexpected crash',async()=>{
  const app=new Child(true),exits=[];
  const s=supervise({startApp:()=>app,shutdownMs:5,exit:code=>exits.push(code)});
  s.stop();await new Promise(resolve=>setTimeout(resolve,30));
  assert.deepEqual(app.signals,['SIGTERM','SIGKILL']);assert.deepEqual(exits,[0]);
});
test('shutdown cancels scheduled collector restart',async()=>{
  const app=new Child(),collector=new Child(),exits=[];let workers=0;
  const s=supervise({startApp:()=>app,startCollector:()=>{workers++;return collector;},restartMs:10,exit:code=>exits.push(code)});
  collector.emit('close',1,null);s.stop();
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(workers,1);assert.deepEqual(exits,[0]);
});
