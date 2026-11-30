const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(path,opt={}){
  const o={method:opt.method||'GET',headers:{'X-Requested-With':'mhscs'},credentials:'same-origin'};
  if(opt.json!==undefined){o.method=opt.method||'POST';o.headers['Content-Type']='application/json';o.body=JSON.stringify(opt.json)}
  if(opt.raw){o.method='POST';o.headers['Content-Type']=opt.raw.type;o.body=opt.raw}
  const r=await fetch(path,o);let d=null;try{d=await r.json()}catch(e){}
  if(!r.ok)throw Object.assign(new Error(d&&d.error||r.statusText),{status:r.status});return d}
function flash(el,text,err){el.innerHTML=text?`<div class="msg${err?' err':''}" role="${err?'alert':'status'}">${esc(text)}</div>`:''}
const DAYS=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const fmtDate=d=>new Date(d+'T12:00:00Z').toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'});
function download(name,text,type='text/csv'){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click()}
function csvParse(t){const rows=[];let r=[],c='',q=false;t=t.replace(/^﻿/,'');for(let i=0;i<t.length;i++){const ch=t[i];
  if(q){if(ch=='"'){if(t[i+1]=='"'){c+='"';i++}else q=false}else c+=ch}
  else if(ch=='"')q=true;else if(ch==','||ch=='\t'){r.push(c);c=''}else if(ch=='\n'||ch=='\r'){if(ch=='\r'&&t[i+1]=='\n')i++;r.push(c);rows.push(r);r=[];c=''}else c+=ch}
  if(c||r.length){r.push(c);rows.push(r)}return rows.filter(r=>r.some(x=>x.trim()))}
// Reads .csv/.tsv/.txt or .xlsx/.xls (via SheetJS, loaded only when needed) into an array of rows.
async function readSheet(file){
  if(/\.(xlsx|xls|ods)$/i.test(file.name)){
    if(!window.XLSX)await new Promise((ok,no)=>{const s=document.createElement('script');s.src='https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';s.onload=ok;s.onerror=()=>no(new Error('Could not load the Excel reader. Save the sheet as CSV and upload that instead.'));document.head.appendChild(s)});
    const wb=XLSX.read(await file.arrayBuffer());return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{header:1,raw:false,defval:''}).filter(r=>r.some(x=>String(x).trim()))}
  return csvParse(await file.text())}
// Map header row -> objects, tolerating different column names.
function sheetToObjects(rows,aliases){if(!rows.length)return[];const head=rows[0].map(h=>String(h).toLowerCase().replace(/[^a-z]/g,''));
  const hasHead=Object.values(aliases).some(a=>head.some(h=>a.includes(h)));const body=hasHead?rows.slice(1):rows;const idx={};
  Object.keys(aliases).forEach((k,n)=>{const i=head.findIndex(h=>aliases[k].includes(h));idx[k]=hasHead?i:n});
  return body.map(r=>{const o={};for(const k in idx)o[k]=idx[k]>=0?String(r[idx[k]]??'').trim():'';return o})}
const LOGO='<img src="/logo.png" alt="MHSCS" onerror="this.onerror=null;this.src=\'/logo.svg\'">';
