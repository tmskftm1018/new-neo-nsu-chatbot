// Local OCR observation only; never emits recognized characters, a quote,
// an evidence receipt or a source link. This process can be killed as a unit.
import {once} from "node:events";
import {readFile,stat} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {definePDFJSModule,getResolvedPDFJS} from "unpdf";
import {createWorker,OEM,PSM} from "tesseract.js";

export type CoverOutcome="corroborated"|"unverified"|"decoder-unavailable"|"raster-limit";
const key=(str:string)=>str.normalize("NFC").replace(/\s+/g,"");
const fileMax=32*1024*1024, rasterWidth=1600, rasterPixels=1_900_000;

async function readCover(data:Uint8Array,title:string):Promise<CoverOutcome>{
  if(!(data instanceof Uint8Array)||data.byteLength>fileMax||typeof title!=="string"||!title||title.length>160)
    return "unverified";
  const langDirectory=new URL("./4.0.0_best_int/",import.meta.resolve("@tesseract.js-data/kor"));
  const asset=new URL("kor.traineddata.gz",langDirectory), info=await stat(asset);
  if(!info.isFile()||info.size<128||info.size>8*1024*1024)throw Error("Local OCR data not installed");
  const model=await readFile(asset);
  if(model[0]!==31||model[1]!==139)throw Error("Invalid local OCR data");
  const {createCanvas,DOMMatrix,ImageData,Path2D}=await import("@napi-rs/canvas");
  Object.assign(globalThis,{DOMMatrix,ImageData,Path2D});
  await definePDFJSModule(()=>import("pdfjs-dist/legacy/build/pdf.mjs"));
  const {getDocument}=await getResolvedPDFJS();
  const task=getDocument({data:Uint8Array.from(data),enableXfa:false,useWasm:false,useWorkerFetch:false,
    isImageDecoderSupported:false,isOffscreenCanvasSupported:false,maxImageSize:4_000_000,
    disableFontFace:true,useSystemFonts:false,disableAutoFetch:true,disableStream:true,stopAtErrors:true});
  let raster:Buffer;
  try{
    const pdf=await task.promise;
    const page=await pdf.getPage(1); // never accept or derive a later page
    if(page.rotate!==0)return "unverified";
    const nominal=page.getViewport({scale:1});
    if(!Number.isFinite(nominal.width)||!Number.isFinite(nominal.height)||
      nominal.width<1||nominal.height<1)return "raster-limit";
    const scale=Math.min(3,rasterWidth/Math.max(nominal.width,nominal.height),
      Math.sqrt(rasterPixels/(nominal.width*nominal.height)));
    const viewport=page.getViewport({scale});
    const width=Math.floor(viewport.width),height=Math.floor(viewport.height);
    if(width<200||height<150||width>rasterWidth||height>rasterWidth||width*height>rasterPixels)return "raster-limit";
    const canvas=createCanvas(width,height),canvasContext=canvas.getContext("2d");
    await page.render({canvas:canvas as never,canvasContext:canvasContext as never,viewport,annotationMode:0,
      background:"white"}).promise;
    raster=canvas.toBuffer("image/png");
    page.cleanup();
  }finally{await task.destroy();}
  if(raster.byteLength>8*1024*1024)return "raster-limit";

  const workerPath=fileURLToPath(new URL("./worker-script/node/index.js",import.meta.resolve("tesseract.js")));
  // An explicit native filesystem path is the local read branch in
  // Tesseract's Node worker. Never supply a file: or other URL,
  // and no default fallback is reachable under the outbound guard.
  const tess=await createWorker(["kor"],OEM.LSTM_ONLY,{
    workerPath,langPath:fileURLToPath(langDirectory),cacheMethod:"none"});
  try{
    await tess.setParameters({tessedit_pageseg_mode:PSM.SINGLE_BLOCK,user_defined_dpi:"200"});
    const {data}=await tess.recognize(raster,{}, {blocks:true,text:false});
    const lines=(data.blocks??[]).flatMap(b=>b.paragraphs.flatMap(p=>p.lines));
    if(!lines.length||lines.length>30)return "unverified";
    const exact=lines.filter(l=>key(l.text)===key(title));
    if(exact.length!==1)return "unverified";
    // A second apparent edition/year is ambiguity, not a reason to pick
    // whichever line matches the hoped-for metadata.
    if(lines.some(l=>l!==exact[0]&&/20\d{2}/.test(key(l.text))))return "unverified";
    const line=exact[0];
    if(!Number.isFinite(line.confidence)||line.confidence<87||!line.words.length||
      line.words.some(w=>!Number.isFinite(w.confidence)||w.confidence<80))return "unverified";
    return "corroborated";
  }finally{await tess.terminate();}
}
try{
  const [input]=await once(process,"message");
  const status=await readCover(input?.data,input?.title);
  process.send?.(status);
}catch{process.send?.("decoder-unavailable");}
