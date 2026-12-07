import {useSyncExternalStore} from "react";
const event="fixture:navigate";
const subscribe=(fn:()=>void)=>{window.addEventListener("popstate",fn);window.addEventListener(event,fn);return()=>{window.removeEventListener("popstate",fn);window.removeEventListener(event,fn);};};
const getUrl=()=>window.location.pathname+window.location.search;
const useUrl=()=>useSyncExternalStore(subscribe,getUrl,()=>"/preview/pos");
export function usePathname(){return useUrl().split("?")[0];}
export function useSearchParams(){return new URLSearchParams(useUrl().split("?")[1]??"");}
export function useRouter(){return {refresh(){window.dispatchEvent(new Event("fixture:refresh"));}};}
export function navigate(url:string){window.history.pushState(null,"",url);window.dispatchEvent(new Event(event));}
