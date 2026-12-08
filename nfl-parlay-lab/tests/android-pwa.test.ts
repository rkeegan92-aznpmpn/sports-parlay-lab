import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import manifest from '../src/app/manifest.ts';

test('Android manifest starts at Sports and lists valid install icons',()=>{
  const config=manifest();
  assert.equal(config.start_url,'/sports');
  assert.equal(config.display,'standalone');
  assert.equal(config.scope,'/');
  for(const size of [192,512]){
    const icon=config.icons?.find(item=>item.sizes===`${size}x${size}`&&item.purpose==='any');
    assert.ok(icon);
  }
  assert.ok(config.icons?.some(icon=>icon.purpose==='maskable'));
  for(const icon of config.icons??[]){
    const png=readFileSync(new URL(`../public${icon.src}`,import.meta.url));
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`,icon.sizes);
  }
});

test('the install worker only provides an offline message for public sports navigation',async()=>{
  let handler:(event:unknown)=>void=()=>{};
  let calls=0;
  let offline=false;
  const origin='https://parlay.example';
  vm.runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{
    URL,Response,self:{location:{origin},addEventListener:(type:string,listener:typeof handler)=>{
      assert.equal(type,'fetch');
      handler=listener;
    }},
    fetch:async()=>{calls++;if(offline)throw Error('offline');return new Response('network');},
  });
  const load=(url:string,mode:string)=>{
    let response:Promise<Response>|undefined;
    handler({request:{url,mode},respondWith:(value:Promise<Response>)=>{response=value;}});
    return response;
  };
  assert.equal(load(origin+'/api/sports/odds','cors'),undefined);
  assert.equal(load(origin+'/api/sports/paper','navigate'),undefined);
  assert.equal(load('https://elsewhere.example/sports','navigate'),undefined);
  assert.equal(await (await load(origin+'/sports/nfl','navigate'))?.text(),'network');
  offline=true;
  const fallback=await load(origin+'/sports','navigate');
  assert.equal(fallback?.status,503);
  assert.equal(fallback?.headers.get('cache-control'),'no-store');
  assert.equal(calls,2);
});
