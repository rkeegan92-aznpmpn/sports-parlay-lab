'use client';

import {useEffect} from 'react';

export function InstallWorker(){
  useEffect(()=>{
    if(process.env.NODE_ENV==='production'&&window.isSecureContext&&'serviceWorker' in navigator){
      void navigator.serviceWorker.register('/sw.js',{scope:'/'}).catch(()=>{});
    }
  },[]);
  return null;
}
