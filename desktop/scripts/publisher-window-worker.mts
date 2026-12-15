// Dev-only PDF.js text decoder. No tested code path accepts a URL or
// pathname, renders, OCRs, or opens document actions/attachments.
import http from "node:http";
import https from "node:https";
import {syncBuiltinESMExports} from "node:module";
import {fileURLToPath} from "node:url";
import {parentPort,workerData} from "node:worker_threads";
import {definePDFJSModule,getResolvedPDFJS} from "unpdf";
import {maxRuns} from "./publisher-table-layout.mts";
import type {PositionedRun} from "./publisher-table-layout.mts";

export type PageRead={page:number;state:"text";text:string;positioned?:PositionedRun[]}|
  {page:number;state:"opaque"|"page-limit"|"window-limit"|"unreadable"};
export type WindowRead={state:"decoded";pageCount:number;cover:PageRead;pages:PageRead[]}|
  {state:"out-of-range"|"document-limit";pageCount:number}|{state:"unreadable"};
const pageLimit=12_000, windowLimit=48_000, fileLimit=32*1024*1024;

const denied=()=>{throw Error("Offline PDF worker cannot use transport");};
globalThis.fetch=denied;http.request=denied;https.request=denied;
syncBuiltinESMExports();

async function decode():Promise<WindowRead>{
  const {data,start,end,tablePage,mode}=workerData??{};
  if(!(data instanceof ArrayBuffer)||data.byteLength>fileLimit||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||
     start<1||end<start||end-start+1>8||end>2000||
     tablePage!==undefined&&(!Number.isSafeInteger(tablePage)||tablePage<start||tablePage>end)||
     mode!==undefined&&(mode!=="inspect-opaque-cover"||start!==end))return {state:"unreadable"};
  const base=import.meta.resolve("pdfjs-dist/package.json");
  await definePDFJSModule(()=>import("pdfjs-dist/legacy/build/pdf.mjs"));
  const {getDocument}=await getResolvedPDFJS();
  const task=getDocument({data:new Uint8Array(data),
    cMapUrl:fileURLToPath(new URL("./cmaps/",base)).replaceAll("\\","/"),cMapPacked:true,
    standardFontDataUrl:fileURLToPath(new URL("./standard_fonts/",base)).replaceAll("\\","/"),
    useWorkerFetch:false,disableFontFace:true,useSystemFonts:false,useWasm:false,
    enableXfa:false,disableRange:true,disableStream:true,disableAutoFetch:true,stopAtErrors:true,
  });
  try{
    const pdf=await task.promise, pageCount=pdf.numPages;
    if(!Number.isSafeInteger(pageCount)||pageCount<1)return {state:"unreadable"};
    if(pageCount>2000)return {state:"document-limit",pageCount};
    if(end>pageCount)return {state:"out-of-range",pageCount};
    let remaining=windowLimit;
    async function read(page:number):Promise<PageRead>{
      if(remaining<1)return {page,state:"window-limit"};
      let cleanup:(()=>void)|undefined;
      try{
        const physical=await pdf.getPage(page);
        cleanup=()=>{physical.cleanup();};
        const stream=physical.streamTextContent({includeMarkedContent:false}).getReader();
        let text="";
        // PDF.js layout observations are optional and read only from the
        // same selected page. Unsupported transforms never fall back to XY.
        let positioned:PositionedRun[]|undefined=page===tablePage&&physical.rotate===0?[]:undefined;
        const [x0,y0,x1,y1]=physical.view;
        try{
          while(true){
            const {done,value}=await stream.read();
            if(done)break;
            for(const item of value.items){
              if(typeof item.str!=="string")continue;
              const additional=item.str.length+Number(Boolean(item.hasEOL));
              const pageLeft=pageLimit-text.length, accepted=Math.min(pageLeft,remaining);
              if(additional>accepted){
                const state=remaining<=pageLeft?"window-limit":"page-limit";
                remaining-=accepted; // charge discarded/clipped prefixes too
                return {page,state};
              }
              remaining-=additional;
              text+=item.str+(item.hasEOL?"\n":"");
              if(positioned&&(item.str.trim()||item.str===" ")){
                const transform=item.transform as number[]|undefined;
                const [a,b,c,d,x,y]=Array.isArray(transform)?transform:[];
                if(positioned.length>=maxRuns||item.dir!=="ltr"||!transform||transform.length!==6||
                  ![a,b,c,d,x,y,item.width,item.height].every(Number.isFinite)||a<=0||d<=0||
                  Math.abs(b)>0.01||Math.abs(c)>0.01||item.width<=0||(item.str===" "?item.height<0:item.height<=0)||
                  x<x0-1||y<y0-1||x+item.width>x1+1||y+item.height>y1+1){
                  if(item.str!==" ")positioned=undefined;
                }else positioned.push({text:item.str===" "?" ":item.str.trim(),x,y,width:item.width,height:item.height});
              }
            }
          }
        }finally{await stream.cancel().catch(()=>undefined);}
        text=text.trim();
        if(!text)return {page,state:"opaque"};
        return {page,state:"text",text,positioned};
      }catch{return {page,state:"unreadable"};}
      finally{cleanup?.();}
    }
    const cover=await read(1);
    const pages:PageRead[]=[];
    if(cover.state==="text"||mode==="inspect-opaque-cover"&&cover.state==="opaque")for(let page=start;page<=end;page++)pages.push(page===1?cover:await read(page));
    return {state:"decoded",pageCount,cover,pages};
  }finally{await task.destroy();}
}
parentPort?.postMessage(await decode().catch(():WindowRead=>({state:"unreadable"})));
