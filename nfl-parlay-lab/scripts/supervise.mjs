// Own the web process and optional settlement worker as one deployment lifecycle.
export function supervise({startApp, startCollector, restartMs=30_000, shutdownMs=5_000, exit=code=>process.exit(code)}) {
  let app=null, collector=null, restart=null, deadline=null, stopping=false, finished=false, exitCode=1;
  function finish() {
    if(finished)return;
    finished=true;
    clearTimeout(deadline);
    exit(exitCode);
  }
  function finishIfStopped() {
    if(stopping&&!app&&!collector)finish();
  }
  function stop(signal='SIGTERM',code=0) {
    if(stopping)return;
    stopping=true;
    exitCode=code;
    clearTimeout(restart);
    restart=null;
    console.log(`[supervisor] shutdown requested (${signal}); exit status ${code}`);
    // Install the deadline before signalling either child.
    deadline=setTimeout(()=>{
      console.warn('[supervisor] grace period expired; stopping remaining children');
      app?.kill('SIGKILL');
      collector?.kill('SIGKILL');
      finish();
    },shutdownMs);
    app?.kill(signal);
    collector?.kill(signal);
    finishIfStopped();
  }
  function launchCollector(){
    if(stopping||!startCollector)return;
    try{
      const child=startCollector();
      collector=child;
      child.on('error',()=>console.error('[supervisor] collector failed to start'));
      child.once('close',(code,signal)=>{
        if(collector!==child)return;
        collector=null;
        if(stopping){finishIfStopped();return;}
        console.warn(`[supervisor] collector exited (code=${code}, signal=${signal}); retry scheduled`);
        restart=setTimeout(launchCollector,restartMs);
      });
    }catch{
      console.error('[supervisor] collector spawn failed; retry scheduled');
      restart=setTimeout(launchCollector,restartMs);
    }
  }
  try{
    const child=startApp();
    app=child;
    child.on('error',()=>{
      console.error('[supervisor] web process failed to start');
      stop('SIGTERM',1);
    });
    child.once('close',(code,signal)=>{
      if(app!==child)return;
      app=null;
      if(stopping){finishIfStopped();return;}
      console.error(`[supervisor] unexpected web process exit (code=${code}, signal=${signal})`);
      stop('SIGTERM',typeof code==='number'&&code>0?code:1);
    });
    launchCollector();
  }catch{
    console.error('[supervisor] web process spawn failed');
    stop('SIGTERM',1);
  }
  return {stop};
}
