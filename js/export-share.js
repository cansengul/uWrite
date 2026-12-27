export function isMobileFileShareAvailable(){
  if(typeof navigator==='undefined') return false;
  const userAgent=navigator.userAgent||'';
  const platform=navigator.userAgentData?.platform||navigator.platform||'';
  const isIOS=/iPad|iPhone|iPod/i.test(userAgent)||
    (/Mac/i.test(platform)&&navigator.maxTouchPoints>1);
  const isAndroid=/Android/i.test(userAgent)||/Android/i.test(platform);
  return (isIOS||isAndroid)&&typeof navigator.share==='function'&&typeof navigator.canShare==='function';
}

export async function tryShareFiles(files){
  if(!files?.length||!isMobileFileShareAvailable()) return 'fallback';
  try{
    if(!navigator.canShare({files})) return 'fallback';
    await navigator.share({files});
    return 'shared';
  }catch(error){
    if(error?.name==='AbortError') return 'cancelled';
    console.error('uWrite: Teilen fehlgeschlagen; klassischer Export wird verwendet.',error);
    return 'fallback';
  }
}

export async function tryShareBlob(blob,filename,type){
  if(!blob||!isMobileFileShareAvailable()) return 'fallback';
  try{
    const file=new File([blob],filename,{type:type||blob.type||'application/octet-stream'});
    return await tryShareFiles([file]);
  }catch(error){
    console.error('uWrite: Exportdatei konnte nicht zum Teilen vorbereitet werden.',error);
    return 'fallback';
  }
}

const scriptPromises = new Map();

export function createExportFilename(label,extension){
  const date=new Date();
  const pad=value=>String(value).padStart(2,'0');
  const timestamp=date.getFullYear()+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate())+
    '_'+pad(date.getHours())+'-'+pad(date.getMinutes())+'-'+pad(date.getSeconds());
  return 'uWrite_'+label+'_'+timestamp+'.'+extension;
}

export function loadScriptOnce(src){
  if(scriptPromises.has(src)) return scriptPromises.get(src);
  const promise=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src=src;
    script.onload=resolve;
    script.onerror=()=>{
      scriptPromises.delete(src);
      reject(new Error('Bibliothek konnte nicht geladen werden: '+src));
    };
    document.head.appendChild(script);
  });
  scriptPromises.set(src,promise);
  return promise;
}
