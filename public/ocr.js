const normalize = value => value.normalize('NFD').replace(/\p{M}/gu,'')
  .toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
export function cleanName(value) {
  return value.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}.]+$/gu,'')
    .replace(/\bM[“”"'*ºª’]+\s*(?=[A-ZÁÉÍÓÚÑ])/gu,'Mª ')
    .replace(/\s+[|l]\s*$/u,'').replace(/\s+/g,' ').trim();
}

function nameKeys(text){
  const variants=[text];
  const parts=text.split(',').map(p=>p.trim());
  if(parts.length===2&&parts.every(Boolean))variants.push(parts.reverse().join(' '));
  return variants.map(v=>normalize(v.replace(/\bMª\s+/giu,'María ')));
}
export function identify(text,people){
  const keys=nameKeys(text);
  if(!keys[0])return null;
  const matches=people.filter(p=>nameKeys(p.name).some(k=>keys.includes(k)));
  return matches.length===1?matches[0].id:null;
}

export function linkReviewed(data,people){
  if(data?.source?.kind==='integrated_ocr'&&data.source.reviewedNames===true&&Array.isArray(data.assignments)){
    for(const row of data.assignments){
      if(row&&row.physicianId==null&&typeof row.sourceText==='string'&&!row.sourceText.includes('Revisa la fecha')){
        row.physicianId=identify(row.sourceText,people);
      }
    }
  }
  return data;
}

const iso = date => date.toISOString().slice(0,10);

export function photoDates(from,to) {
  if (![from,to].every(value=>/^\d{4}-\d{2}-\d{2}$/.test(value))) throw new Error('Indica las fechas de la tabla.');
  const first=new Date(from+'T00:00:00Z'), last=new Date(to+'T00:00:00Z');
  if (!Number.isFinite(+first) || !Number.isFinite(+last) || iso(first)!==from || iso(last)!==to || last<first || +last-first>30*86400000) {
    throw new Error('La foto debe abarcar entre 1 y 31 días consecutivos.');
  }
  return Array.from({length:(last-first)/86400000+1},(_,i)=>iso(new Date(+first+i*86400000)));
}

export function readCells(words,{width,height,dates,columns,divisions,people}) {
  const table=dates.map(()=>columns.map(()=>[]));
  for (const word of words) {
    if (!word.bbox || !word.text?.trim()) continue;
    const {x0,x1,y0,y1}=word.bbox;
    const x=(x0+x1)/2/width, y=(y0+y1)/2/height;
    const row=Math.floor(y*dates.length);
    const col=divisions.findIndex((edge,i)=>i>0&&x>=divisions[i-1]&&x<edge)-1;
    if (table[row]?.[col]) table[row][col].push(word);
  }
  const read = cell => cell.sort((a,b)=>a.bbox.x0-b.bbox.x0).map(word=>word.text).join(' ').trim();
  return table.flatMap((cells,row)=>{
    const date=dates[row];
    const dateText=read(cells[columns.indexOf('date')]);
    const parts=dateText.match(/\d+/g)?.map(Number) ?? [];
    const day=Number(date.slice(8)), month=Number(date.slice(5,7));
    const year=Number(date.slice(0,4));
    const dateOk=parts.length===1 && parts[0]===day ||
      parts.length===2 && parts[0]===day && parts[1]===month ||
      parts.length===3 && ((parts[0]===day && parts[1]===month && [year,year%100].includes(parts[2])) ||
        (parts[0]===year && parts[1]===month && parts[2]===day));
    return columns.flatMap((position,col)=>{
      if (position==='date') return [];
      const text=cleanName(read(cells[col]));
      const certain=cells[col].every(word=>word.confidence>=65);
      return [{date,position,physicianId:dateOk&&certain?identify(text,people):null,
        sourceCell:'Fila '+(row+1)+', columna '+(col+1),
        sourceText:dateOk?text:(text?text+' · ':'')+'Revisa la fecha de esta fila ('+(dateText||'sin leer')+').'}];
    });
  });
}

let library;
function loadLibrary() {
  library ??= new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='/ocr/tesseract.min.js';
    script.onload=()=>resolve(window.Tesseract);
    script.onerror=()=>reject(new Error('No se pudo cargar el lector de fotos.'));
    document.head.append(script);
  }).catch(error=>{library=null;throw error;});
  return library;
}

export async function readPhoto(canvas,settings,report) {
  const sheet=settings.auto?monthlySheet(canvas):null;
  const {createWorker,PSM}=await loadLibrary();
  const worker=await createWorker('spa',1,{
    workerPath:'/ocr/worker.min.js',workerBlobURL:false,
    corePath:'/ocr/tesseract-core-lstm.wasm.js',langPath:new URL('/ocr',location.origin).href,
    logger:status=>report(status.status==='recognizing text'?'Leyendo foto · '+Math.round(status.progress*100)+' %':'Preparando lector de fotos…')
  });
  try {
    await worker.setParameters({tessedit_pageseg_mode:settings.auto?PSM.SINGLE_BLOCK:PSM.SPARSE_TEXT});
    if(sheet){
      const table=await scanMonthly(sheet,worker);
      if(table)return table;
    }
    if(settings.auto)canvas=straighten(canvas);
    const grid=settings.auto?cleanGrid(canvas):null;
    const {data}=await worker.recognize(canvas,{}, {blocks:true});
    const words=(data.blocks ?? []).flatMap(b=>b.paragraphs.flatMap(p=>p.lines.flatMap(l=>l.words)));
    if (!words.length) throw new Error('No se leyó texto. Prueba una foto más nítida o ajusta el recorte.');
    if(settings.auto) return detectTable(words,canvas.width,grid);
    return readCells(words,{...settings,width:canvas.width,height:canvas.height});
  } finally {
    await worker.terminate();
  }
}


// Find long strokes, independent of margins and unequal column widths.
function peaks(scores,threshold,gap) {
  const best=[];
  for(let i=0;i<scores.length;i++) if(scores[i]>=threshold){
    const last=best.at(-1);
    if(last===undefined||i-last>gap) best.push(i);
    else if(scores[i]>scores[last]) best[best.length-1]=i;
  }
  return best;
}
export function straighten(canvas) {
  const small=document.createElement('canvas'), scale=Math.min(1,1100/canvas.width);
  small.width=Math.round(canvas.width*scale);small.height=Math.round(canvas.height*scale);
  const c=small.getContext('2d'), {width:w,height:h}=small;
  c.drawImage(canvas,0,0,w,h);
  const pixels=c.getImageData(0,0,w,h).data;
  const ink=[];
  for(let y=0;y<h;y++)for(let x=0;x<w;x+=2){
    if(pixels[(y*w+x)*4+1]<155) ink.push(x,y);
  }
  let best=0, angle=0;
  if(ink.length<w*h*.4) for(let step=-32;step<=32;step++){
    const slope=step*.003, counts=new Uint16Array(h+w);
    for(let i=0;i<ink.length;i+=2) counts[Math.round(ink[i+1]+w/2-ink[i]*slope)]++;
    let score=0;
    for(const n of counts) if(n>w*.09) score+=n*n;
    if(score>best){best=score;angle=Math.atan(slope);}
  }
  if(!angle) return canvas;
  const out=document.createElement('canvas'), ctx=out.getContext('2d');
  out.width=Math.ceil(canvas.width+Math.abs(angle)*canvas.height);
  out.height=Math.ceil(canvas.height+Math.abs(angle)*canvas.width);
  ctx.fillStyle='white';ctx.fillRect(0,0,out.width,out.height);
  ctx.translate(out.width/2,out.height/2);ctx.rotate(-angle);
  ctx.drawImage(canvas,-canvas.width/2,-canvas.height/2);
  return out;
}

export function cleanGrid(canvas) {
  const {width:w,height:h}=canvas,ctx=canvas.getContext('2d');
  const data=ctx.getImageData(0,0,w,h).data;
  const xs=new Uint32Array(w),ys=new Uint32Array(h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    if(data[(y*w+x)*4+1]<165){xs[x]++;ys[y]++;}
  }
  const lines=peaks(ys,w*.40,Math.max(4,h*.005));
  const span=lines.length>=3?lines.at(-1)-lines[0]:h;
  const vertical=peaks(xs,span*.53,Math.max(4,w*.012));
  ctx.resetTransform();ctx.fillStyle='white';
  const pad=Math.max(2,Math.round(w*.0018));
  for(const y of lines) ctx.fillRect(0,y-pad,w,2*pad+1);
  if(vertical.length===8) for(const x of vertical) ctx.fillRect(x-pad,lines[0]??0,2*pad+1,lines.length>=3?span:h);
  return {vertical,lines};
}
const cx=w=>(w.bbox.x0+w.bbox.x1)/2,cy=w=>(w.bbox.y0+w.bbox.y1)/2;
const ordered=words=>words.slice().sort((a,b)=>a.bbox.x0-b.bbox.x0).map(w=>w.text).join(' ');
const months='enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split(' ');
function monthOf(text){
  const found=text.toLowerCase().match(/\b(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b.{0,12}?(20\d\d)\b/);
  if(found) return found[2]+'-'+String(months.indexOf(found[1])+1).padStart(2,'0');
  const numeric=text.match(/\b(0?[1-9]|1[012])[./-](20\d\d)\b/);
  return numeric?numeric[2]+'-'+numeric[1].padStart(2,'0'):'';
}
function position(text){
  const key=normalize(text),ref=/ref|^r(h|s)/.test(key);
  if(key.includes('eap')) return 'EAP';
  if(key.includes('sur')) return ref?'REF_HSUR':'HSUR';
  if(ref&&/hunsc|candelaria/.test(key)) return 'REF_HUNSC';
  if(/1|primera/.test(key)) return 'HUNSC_1';
  if(/2|segunda/.test(key)) return 'HUNSC_2';
  return '';
}
function groupRows(words){
  const groups=[];
  for(const word of words.slice().sort((a,b)=>cy(a)-cy(b))){
    const row=groups.at(-1);
    if(!row||cy(word)-cy(row[0])>Math.max(6,(word.bbox.y1-word.bbox.y0)*.8)) groups.push([word]);
    else row.push(word);
  }
  return groups;
}
function gaps(rows,width){
  const counts=new Int32Array(width+1);
  for(const row of rows)for(const {bbox:b} of row){
    counts[Math.max(0,Math.floor(b.x0))]++;counts[Math.min(width,Math.ceil(b.x1))]--;
  }
  let active=0,start=null;
  const spaces=[];
  for(let x=0;x<width;x++){
    active+=counts[x];
    if(!active) start??=x;
    else if(start!==null){
      if(start>0&&x-start>width*.008) spaces.push({size:x-start,x:(x+start)/2});
      start=null;
    }
  }
  const edges=spaces.sort((a,b)=>b.size-a.size).slice(0,6).map(s=>s.x).sort((a,b)=>a-b);
  if(edges.length!==6||edges.some((x,i)=>i&&x-edges[i-1]<width*.045)) throw new Error('No distingo las siete columnas. Prueba otra foto de frente o usa el ajuste manual.');
  return [0,...edges,width];
}
export function detectTable(words,width,{vertical=[],lines=[]}={}){
  const grid=vertical.length===8?vertical:null;
  const rows=grid&&lines.length>=3?lines.slice(1).map((y,i)=>words.filter(w=>cy(w)>=lines[i]&&cy(w)<y&&cx(w)>=grid[0]&&cx(w)<grid[7])):groupRows(words);
  const firstX=grid?.[1]??width*.27;
  const days=rows.map(row=>{
    const first=row.filter(w=>cx(w)<firstX).sort((a,b)=>cx(a)-cx(b)).slice(0,1).find(w=>/^\D{0,3}\d{1,2}(?:[./-]\d{1,2}(?:[./-]\d{2,4})?)?\D{0,3}$/.test(w.text.trim()));
    return first&&row.length>=2?Number(first.text.match(/\d+/)[0]):0;
  });
  const indices=days.flatMap((day,i)=>day>=1&&day<=31?[i]:[]);
  if(!indices.length) throw new Error('No distingo los días. Incluye la columna de fechas a la izquierda o usa el ajuste manual.');
  const start=indices[0],end=indices.at(-1);
  const data=rows.slice(start,end+1);
  if(data.length>31||days[end]-days[start]!==end-start||indices.filter(i=>days[i]-days[start]===i-start).length<data.length*.65) throw new Error('Las fechas no parecen consecutivas. Revisa la foto o indica el periodo en el ajuste manual.');
  const edges=grid??gaps(data,width);
  const top=Math.min(...data[0].map(w=>w.bbox.y0));
  const header=words.filter(w=>cy(w)<top);
  const titles=edges.slice(1).map((x,i)=>ordered(header.filter(w=>cx(w)>=edges[i]&&cx(w)<x&&cy(w)>(grid&&lines.length>=3?lines[0]:top-width*.09))));
  const columns=['date',...titles.slice(1).map(position)];
  const mapped=!columns.includes('')&&new Set(columns).size===7;
  const normalized=data.flatMap((row,i)=>row.filter(w=>cx(w)>=edges[0]&&cx(w)<edges[7]).map(w=>({...w,bbox:{...w.bbox,y0:i,y1:i+1}})));
  return {words:normalized,width,height:data.length,divisions:edges.map(x=>x/width),
    from:days[start],to:days[end],month:monthOf(groupRows(header).map(ordered).join(' '))||monthOf(ordered(data[0])),
    columns:mapped?columns:null,titles};
}

export async function renderPdf(file,pageNumber){
  const pdf=await import('/ocr/pdf.min.mjs');
  pdf.GlobalWorkerOptions.workerSrc='/ocr/pdf.worker.min.mjs';
  const task=pdf.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,useSystemFonts:true});
  try {
    const doc=await task.promise;
    if(pageNumber>doc.numPages) throw new Error('Página fuera del documento.');
    const page=await doc.getPage(pageNumber),size=page.getViewport({scale:1});
    const viewport=page.getViewport({scale:2600/Math.max(size.width,size.height)});
    const canvas=document.createElement('canvas');
    canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
    await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
    return {image:canvas,pages:doc.numPages};
  } finally {await task.destroy();}
}

// Monthly HUNSC sheet: day, weekday, four duties and a separate incidence list.
// Locate the dark rules in the date strip, then follow both edges of the duties.
export function monthlySheet(canvas){
  const {width:w,height:h}=canvas;
  if(w/h<1.35||w/h>2.2)return null;
  const pixels=canvas.getContext('2d').getImageData(0,0,w,h).data;
  const dark=(x,y)=>pixels[(Math.round(y)*w+Math.round(x))*4+1]<95;
  function rules(a,b){
    const hits=[];
    for(let y=0;y<h;y++){
      let count=0;
      for(let x=Math.round(w*a);x<w*b;x++) if(dark(x,y)) count++;
      if(count>w*(b-a)*.74){
        if(!hits.length||y-hits.at(-1).end>3) hits.push({start:y});
        hits.at(-1).end=y;
      }
    }
    return hits.map(v=>(v.start+v.end)/2);
  }
  const lines=rules(.095,.19),right=rules(.57,.63);
  if(lines.length<29)return null;
  const bottom=lines.at(-1);
  const end=right.find(y=>Math.abs(y-bottom)<h*.05);
  const top=right.filter(y=>y<h*.15).at(-1);
  if(!end||!top)return null;
  const start=lines.findIndex(y=>Math.abs(y-top)<h*.02);
  const rows=lines.slice(start);
  const n=rows.length-1;
  if(start<0||n<28||n>31||rows.some((y,i)=>i&&(y-rows[i-1]<h*.019||y-rows[i-1]>h*.044)))return null;
  function edge(a,b,y,step){
    const scores=[];
    for(let x=Math.round(w*a);x<w*b;x++){
      let score=0;
      for(let k=-step;k<=step;k++)if(dark(x,y+k))score++;
      if(score>=step*1.83)scores.push(x);
    }
    if(!scores.length)return null;
    const near=scores.filter(x=>Math.abs(x-(a<.09?scores.at(-1):scores[0]))<w*.004);
    return (near[0]+near.at(-1))/2;
  }
  const strip=document.createElement('canvas'),ctx=strip.getContext('2d');
  strip.width=2400;strip.height=(n+1)*88;
  ctx.fillStyle='white';ctx.fillRect(0,0,strip.width,strip.height);
  const cells=[0,180,735,1290,1845,2400];
  const fractions=[0,.261,.524,.762,1];
  for(let i=-1;i<n;i++){
    const y0=i<0?rows[0]-(rows[1]-rows[0]):rows[i],y1=rows[i+1];
    const y=(y0+y1)/2,step=Math.floor((y1-y0)*.39);
    const slope=((top-rows[0])+(end-bottom-top+rows[0])*(y-rows[0])/(bottom-rows[0]))/(w*(.60-.1425));
    const a=edge(.18,.23,y,step),b=edge(.63,.715,y+slope*w*.526,step);
    const weekday=edge(.10,.145,y,step),day=weekday-(a-weekday)*.69;
    if(!a||!b||!day||!weekday)return null;
    const boundaries=fractions.map(f=>a+f*(b-a));
    for(let j=0;j<5;j++){
      if(i<0&&!j)continue;
      const l=j?boundaries[j-1]:day+(weekday-day)*(i<9?.615:.53),r=j?boundaries[j]:weekday;
      const mid=(l+r)/2;
      const center=y+slope*(mid-w*.1425)-(j===4?h*.004*Math.sin(Math.PI*(i+.5)/n):0);
      const height=(y1-y0)*(1-.05*(mid/w-.14)/.46);
      const scale=j?(cells[j+1]-cells[j]-24)/(r-l):2;
      ctx.save();
      ctx.translate((cells[j]+cells[j+1])/2,(i+1.5)*88);
      ctx.scale(scale,Math.min(scale,65/height));
      ctx.rotate(-Math.atan(slope));
      const inset=j?(j===1?5:j===4?4:3):2;
      ctx.beginPath();ctx.rect(-(r-l)/2+inset,-height*.386,r-l-2*inset,height*.772);ctx.clip();
      ctx.drawImage(canvas,-mid,-center);
      ctx.restore();
    }
  }
  const img=ctx.getImageData(0,0,strip.width,strip.height);
  for(let i=0;i<img.data.length;i+=4){
    const c=(img.data[i+1]-135)*2.8+155;
    img.data[i]=img.data[i+1]=img.data[i+2]=c;
  }
  ctx.putImageData(img,0,0);
  return {strip,cells,n};
}
export function monthlyResult(sheet,words){
  const {cells,n}=sheet;
  const headings=ordered(words.filter(w=>cy(w)<88));
  if(!/hunsc|adjunto/i.test(headings)||!(/sur/i.test(headings)||normalize(headings).includes('eap')))return null;
  const dates=words.filter(w=>cx(w)<cells[1]&&cy(w)>=88);
  let matches=0;
  for(let i=1;i<=n;i++){
    const date=ordered(dates.filter(w=>Math.floor(cy(w)/88)===i));
    if(Number(date.match(/\d+/)?.[0])===i) matches++;
  }
  if(matches<n*.55)return null;
  const data=words.filter(w=>cy(w)>=88).map(w=>({...w,bbox:{...w.bbox,y0:w.bbox.y0-88,y1:w.bbox.y1-88}}));
  return {words:data,width:2400,height:n*88,divisions:cells.map(x=>x/2400),
    from:1,to:n,month:'',columns:['date','HUNSC_1','HUNSC_2','EAP','HSUR'],partial:true};
}

export async function scanMonthly(sheet,worker){
  const recognize=async canvas=>{
    const {data}=await worker.recognize(canvas,{}, {blocks:true});
    return (data.blocks??[]).flatMap(b=>b.paragraphs.flatMap(p=>p.lines.flatMap(l=>l.words)));
  };
  const words=await recognize(sheet.strip);
  const names=await readNameLines(sheet,worker,words);
  if(names.length){
    const original=words.filter(w=>cy(w)<88||cx(w)<180);
    words.splice(0,words.length,...original,...names);
  }
  const numbers=document.createElement('canvas');
  numbers.width=142;numbers.height=sheet.strip.height;
  numbers.getContext('2d').drawImage(sheet.strip,-15,0);
  await worker.setParameters({tessedit_char_whitelist:'0123456789'});
  try{
    const digits=await recognize(numbers);
    const byRow=words.filter(w=>cx(w)>=180);
    for(let i=1;i<=sheet.n;i++){
      const row=digits.filter(w=>Math.floor(cy(w)/88)===i);
      const original=words.filter(w=>cx(w)<180&&Math.floor(cy(w)/88)===i);
      byRow.push(...(Number(ordered(row))===i?row:original));
    }
    return monthlyResult(sheet,byRow);
  }finally{await worker.setParameters({tessedit_char_whitelist:''});}
}

async function readNameLines(sheet,worker,words) {
  const line=document.createElement('canvas'),ctx=line.getContext('2d',{willReadFrequently:true});
  line.width=555;line.height=88;
  const names=[];
  await worker.setParameters({tessedit_pageseg_mode:'7'});
  try {
    for(let i=1;i<=sheet.n;i++)for(let j=1;j<=4;j++){
      const left=sheet.cells[j],top=i*88;
      const base=words.filter(w=>cy(w)>=top&&cy(w)<top+88&&cx(w)>=left&&cx(w)<left+555);
      if(base.length&&base.every(w=>w.confidence>=75)){
        names.push(...base);continue;
      }
      ctx.drawImage(sheet.strip,left,top,555,88,0,0,555,88);
      const {data}=await worker.recognize(line);
      const text=cleanName(data.text.trim());
      if(!text||base.length&&data.confidence<Math.min(...base.map(w=>w.confidence)))names.push(...base);
      else names.push({text,confidence:data.confidence,bbox:{x0:left,x1:left+555,y0:top,y1:top+88}});
    }
  } finally {await worker.setParameters({tessedit_pageseg_mode:'6'});}
  return names;
}
