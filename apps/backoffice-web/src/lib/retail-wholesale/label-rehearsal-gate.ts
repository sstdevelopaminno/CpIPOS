// Deliberately limited to disposable local Supabase; no Vercel/remote activation.
export function labelRehearsalAllowed(env:Record<string,string|undefined>){
 if(env.RW_LABEL_REHEARSAL_ENABLED!=="true"||env.VERCEL||env.VERCEL_ENV)return false;
 try{const url=new URL(env.NEXT_PUBLIC_SUPABASE_URL??"");return url.protocol==="http:"&&["127.0.0.1","localhost","[::1]"].includes(url.hostname)&&!url.username&&!url.password;}catch{return false;}
}

// Separate opt-in for a disposable, trusted Android USB QA station; never production.
export function labelAndroidUsbQaAllowed(env:Record<string,string|undefined>){
 return labelRehearsalAllowed(env)&&env.RW_LABEL_ANDROID_USB_QA_ENABLED==="true";
}
