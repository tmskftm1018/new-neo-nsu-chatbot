// Build from a clean desktop build. No profile, local index or development dependency.
import {readFileSync,writeFileSync,mkdirSync,cpSync,existsSync,lstatSync} from "node:fs";
import {join,basename,relative,resolve,sep} from "node:path";
import {createHash} from "node:crypto";
const [target,licenses]=process.argv.slice(2).map(s=>resolve(s));
if(process.platform!=="win32"||process.arch!=="x64"||!target||!licenses||existsSync(target))throw Error("Use a new staging directory on Windows x64");
const lock=JSON.parse(readFileSync("package-lock.json","utf8")).packages;
const inventory=[];
function copy(src,name=src){
 const dest=resolve(target,name);
 if(!dest.startsWith(target+sep))throw Error(name);
 cpSync(src,dest,{recursive:true,errorOnExist:true,force:false,filter:f=>{
  const path=relative(src,f).replaceAll("\\","/");
  if (/(^|\/)(node_modules|\.git|\.env[^/]*|coverage)(\/|$)|\.map$/.test(path))return false;
  if(lstatSync(f).isSymbolicLink())throw Error(f);
  return true;
 }});
}
mkdirSync(target,{recursive:true});
copy(process.execPath,"node.exe");
copy(join(licenses,"node.txt"),"licenses/Node-LICENSE.txt");
copy(join(licenses,"e5license.txt"),"licenses/E5-LICENSE.txt");
copy("build/renderer");
for(const n of ["local-server","embedding-worker","pdf-worker","campus-ocr-worker","hangul-worker"])copy("build/"+n+".mjs");
for(const n of ["tokenizer.json","tokenizer_config.json","model_quantized.onnx"])copy("models/e5/"+n);
for(const [path,pkg] of Object.entries(lock)){
 if(!path||pkg.dev||pkg.devOptional||path.startsWith("node_modules/electron-squirrel-startup")||path.startsWith("node_modules/@types/"))continue;
 if(!existsSync(path)){if(pkg.optional)continue;throw Error("missing "+path)}
 const meta=JSON.parse(readFileSync(join(path,"package.json"),"utf8"));
 if(meta.version!==pkg.version)throw Error("version "+path);
 copy(path);
 inventory.push(meta.name+" "+meta.version+" "+(meta.license??"see module"));
}
for(const name of ["react","react-dom","scheduler","@tesseract.js-data/kor","@tesseract.js-data/eng"]){
 const src=join("node_modules",name,"LICENSE");
 if(existsSync(src))copy(src,"licenses/"+basename(name)+"-LICENSE.txt");
}
writeFileSync(join(target,"licenses","components.txt"),["Node.js "+process.version,"https://huggingface.co/Xenova/multilingual-e5-small","https://github.com/microsoft/unilm/tree/master/e5",...inventory].join("\r\n"));
writeFileSync(join(target,"Start-New-Neo.cmd"),'@echo off\r\ncd /d "%~dp0"\r\n"node.exe" "build\\local-server.mjs" --open\r\n');
console.log("Production packages",inventory.length,"runtime",process.version,"entry",createHash("sha256").update(readFileSync(join(target,"build/local-server.mjs"))).digest("hex"));
