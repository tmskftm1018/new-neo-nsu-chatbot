// Offline and read only. Run against a disposable local copy of the public
// notice catalogue, never a whole user profile or a sealed evaluation file:
// node scripts/measure-catalog-coverage.mts <catalog-directory> <scope-manifest.json>
import {readFile,stat} from "node:fs/promises";
import {join} from "node:path";
import {createCampusCatalog} from "../src/campus-catalog.ts";
import type {CoverageInput} from "../src/campus-catalog-coverage.ts";

const denied=():never=>{throw new Error("Offline catalogue measurement never calls source adapters");};
try {
  const [directory,manifest,...extra]=process.argv.slice(2);
  if(!directory||!manifest||extra.length)throw new Error();
  const [local,input]=(await Promise.all([stat(join(directory,"nsu-notices.json")),stat(manifest)]));
  if(!local.isFile()||!input.isFile()||input.size>256*1024)throw new Error();
  const raw=JSON.parse(await readFile(manifest,"utf8")) as CoverageInput;
  if(!raw||!Array.isArray(raw.boardIds)||raw.boardIds.some(id=>!Number.isSafeInteger(id))||
    raw.originals!==undefined&&(!Array.isArray(raw.originals)||raw.originals.some(ref=>
      !ref||!Number.isSafeInteger(ref.boardId)||!Number.isSafeInteger(ref.id)||ref.id<1))||
    raw.dateWindow!==undefined&&(!raw.dateWindow||typeof raw.dateWindow.fromDay!=="string"||
      typeof raw.dateWindow.throughDay!=="string")||typeof raw.asOf!=="string")throw new Error();
  const catalog=createCampusCatalog(directory,{read:denied,localPdf:denied,image:denied},
    {list:denied,read:denied,readTrialBody:denied});
  const result=await catalog.coverage(raw);
  if(!result)throw new Error();
  process.stdout.write(JSON.stringify(result,null,2)+"\n");
}catch{
  process.stderr.write("Coverage could not be measured: use an isolated saved catalogue and a valid local scope manifest.\n");
  process.exitCode=1;
}
