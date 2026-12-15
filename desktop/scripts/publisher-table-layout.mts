// Position matching is only an observation. Only the publisher window may
// attach approved source metadata to a result from this helper.
export type PositionedRun={text:string;x:number;y:number;width:number;height:number};
export type RowSelector={section:string;closing:string;headers:readonly string[];rowKeys:readonly string[];rowKey:string};
export const maxRuns=256;
const literal=(s:string)=>typeof s==="string"&&s.length>0&&s.length<=160&&s.trim()===s&&
  !/[\r\n\u202a-\u202e\u2066-\u2069]/u.test(s);
const unique=(items:readonly string[])=>new Set(items.map(s=>s.normalize("NFKC").replace(/\s+/g,"").toLowerCase())).size===items.length;

export function matchPublisherRow(runs:readonly PositionedRun[],ask:RowSelector){
  const {section,closing,headers,rowKeys,rowKey}=ask;
  if(!literal(section)||!literal(closing)||section===closing||!Array.isArray(headers)||!Array.isArray(rowKeys)||
     ![2,3].includes(headers.length)||rowKeys.length<1||rowKeys.length>12||
     !headers.every(literal)||!rowKeys.every(literal)||!unique(headers)||!unique(rowKeys)||!rowKeys.includes(rowKey)||
     !runs.length||runs.length>maxRuns)return;
  const lines:PositionedRun[][]=[];
  for(const run of [...runs].sort((a,b)=>b.y-a.y||a.x-b.x)){
    if((run.text!==" "&&!literal(run.text))||![run.x,run.y,run.width,run.height].every(Number.isFinite)||
       run.width<=0||(run.text===" "?run.height<0:run.height<=0))return;
    let row=lines.at(-1);
    if(!row||Math.abs(row[0].y-run.y)>1){row=[];lines.push(row);}
    row.push(run);
  }
  for(let index=0;index<lines.length;index++){
    const raw=lines[index].sort((a,b)=>a.x-b.x), words:PositionedRun[]=[];
    for(let i=0;i<raw.length;i++){
      const r=raw[i], left=words.at(-1), right=raw[i+1];
      if(r.text!==" "){words.push(r);continue;}
      // Join only PDF.js' own explicit short spacer flanked at its two
      // measured edges on this baseline. A column gap is never a space.
      if(!left||!right||right.text===" "||r.width>Math.min(left.height,right.height)*0.9||
         Math.abs(left.x+left.width-r.x)>0.8||Math.abs(r.x+r.width-right.x)>0.8||
         Math.abs(left.y-right.y)>0.5||Math.abs(r.y-right.y)>0.5)continue;
      const text=left.text+" "+right.text;
      if(!literal(text))return;
      words[words.length-1]={text,x:left.x,y:left.y,width:right.x+right.width-left.x,
        height:Math.max(left.height,right.height)};
      i++;
    }
    if(!words.length)return;
    lines[index]=words;
  }
  function one(literal:string){
    return lines.flatMap((r,i)=>r.length===1&&r[0].text===literal?[i]:[]);
  }
  const top=one(section), bottom=one(closing);
  if(top.length!==1||bottom.length!==1||bottom[0]-top[0]!==rowKeys.length+2)return;
  const selected=lines.slice(top[0],bottom[0]+1), header=selected[1];
  if(header.length!==headers.length||header.some((item,i)=>item.text!==headers[i]))return;
  const clear=(row:PositionedRun[])=>row.every((item,i)=>!row[i+1]||
    row[i+1].x-(item.x+item.width)>=4);
  if(!clear(header))return;
  // Separate baselines with a full-font-height gap reject close stacked
  // wraps. A column is admitted only by a whole left-aligned cell; never
  // join PDF content-stream order, vertical neighbours, or broken spans.
  for(let i=1;i<selected.length;i++){
    const above=selected[i-1], below=selected[i];
    if(Math.min(...above.map(run=>run.y))-Math.max(...below.map(run=>run.y))<
      Math.max(...above.map(run=>run.height),...below.map(run=>run.height))*1.2)return;
  }
  const body=selected.slice(2,-1);
  if(body.some((row,k)=>row.length!==headers.length||row[0].text!==rowKeys[k]||!clear(row)||
    row.some((cell,i)=>Math.abs(header[i].x-cell.x)>2||
      (header[i+1]&&header[i+1].x-(cell.x+cell.width)<4))))return;
  const proof=body[rowKeys.indexOf(rowKey)];
  return {section,closing,rowKey,rowBaseline:proof[0].y,cells:proof.slice(1).map((r,i)=>
    ({header:header[i+1].text,literal:r.text,columnX:r.x}))};
}
