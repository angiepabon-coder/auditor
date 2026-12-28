import {validateProjectEvidence} from '../data/projectTypes';
import {readPrivateEvidence,refreshPrivateEvidence} from '../data/privateEvidence';
export const projectUrl='https://ctelyszqiulavfsowged.supabase.co';
// Publishable client key only. Access to private records is enforced by RLS.
const publicKey=import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY||'sb_publishable_x4hmozbrJuv7kP6HnZNDAg_EVFF0nq9';
export const databaseConfigured=!!publicKey;
export const workspaceKeys=['nigma_ce_audit_workspace_v1','nigma_ce_indicators_v1','nigma_ce_daily_tasks','nigma_ce_review_checklists_v1','nigma_ce_almera_indicator_checklists','nigma_ce_evidence_v1','nigma_ce_project_reviews_v1','nigma_ce_executive_v1'] as const;
type Session={access_token:string;refresh_token?:string;expires_at?:number;expires_in?:number;user:{id:string;email?:string}};
type Snapshot={schemaVersion:1;savedAt:string;local:Record<string,unknown>;evidence:{centers:unknown;indicators:unknown;entries:unknown;projects?:unknown;certifications?:unknown;directory?:unknown}};
type ProjectProgress={actual:number;planned:number;compliance:number};
export type Workspace={owner_id:string;revision:number;payload:Snapshot;updated_at:string};
export class WorkspaceConnectionError extends Error {}
const sessionKey='ce_private_session_v1';
let retainInTab=false;
let session:Session|null=null;
try{if(typeof sessionStorage!=='undefined'){const saved=JSON.parse(sessionStorage.getItem(sessionKey)||'null');if(saved&&typeof saved.access_token==='string'&&typeof saved.user?.id==='string'){session=saved;retainInTab=true;}}}catch{/* In-memory login remains available. */}
let refresh:Promise<void>|null=null;
function keepSession(value:Session|null){
 session=value;if(value&&!value.expires_at)value.expires_at=Math.floor(Date.now()/1000)+(value.expires_in??3600);
 try{if(typeof sessionStorage!=='undefined'){if(value&&retainInTab)sessionStorage.setItem(sessionKey,JSON.stringify(value));else sessionStorage.removeItem(sessionKey);}}catch{/* Never persist a password; a session can continue in memory. */}
}
export function currentAccount(){return session?.user.email||'';}
async function ensureSession(){
 if(!session||!session.expires_at||session.expires_at>Date.now()/1000+30)return;
 if(!session.refresh_token){keepSession(null);throw new Error('Tu sesión venció. Inicia sesión nuevamente; los cambios locales se conservan.');}
 if(!refresh)refresh=(async()=>{try{const next=await request('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:JSON.stringify({refresh_token:session?.refresh_token})});if(!next?.user?.id)throw new Error();keepSession(next);}catch(error){if(error instanceof WorkspaceConnectionError)throw error;keepSession(null);throw new Error('No se pudo renovar la sesión. Inicia sesión nuevamente; los cambios locales se conservan.');}finally{refresh=null;}})();
 await refresh;
}
async function request(path:string,options:RequestInit={}){
 if(!publicKey)throw new Error('La conexión aún no tiene la clave pública del proyecto.');
 const tokenEndpoint=path.startsWith('/auth/v1/token');if(!tokenEndpoint)await ensureSession();
 let response:Response;
 try{response=await fetch(projectUrl+path,{...options,signal:AbortSignal.timeout(15000),headers:{apikey:publicKey,...(!tokenEndpoint&&session?{Authorization:'Bearer '+session.access_token}:{}),'Content-Type':'application/json',...options.headers}});}catch{throw new WorkspaceConnectionError('No se pudo conectar con Supabase. Tus cambios se conservan en este navegador.');}
 if(!response.ok){
  if(response.status===429||response.status>=500)throw new WorkspaceConnectionError('Supabase no está disponible temporalmente. Tus cambios se conservan en este navegador.');
  if(response.status===401){keepSession(null);throw new Error('Inicia sesión nuevamente en la base de datos.');}
  if(response.status===400&&tokenEndpoint)throw new Error('Verifica tu correo y contraseña. La cuenta debe estar creada y confirmada en Supabase.');
  throw new Error(response.status===409?'Ya existe una copia. Consulta su versión antes de guardar.':`No se completó la operación (${response.status}). Verifica la cuenta y la configuración de la base de datos.`);
 }
 return response.status===204?null:response.json();
}
export async function signIn(email:string,password:string,keepInThisTab=false){
 keepSession(null);retainInTab=keepInThisTab;
 const next=await request('/auth/v1/token?grant_type=password',{method:'POST',body:JSON.stringify({email,password})});
 if(!next?.user?.id)throw new Error('No se pudo validar la cuenta.');keepSession(next);
}
export async function signOut(){try{if(session)await request('/auth/v1/logout',{method:'POST'});}finally{keepSession(null);retainInTab=false;}}
export async function checkDatabase(){
 const response=await fetch(projectUrl+'/rest/v1/ce_workspaces?select=revision&limit=1',{signal:AbortSignal.timeout(15000),headers:{apikey:publicKey}});const body=await response.json();
 if((response.status===401||response.status===403)&&body.code==='42501')return;
 if(response.ok)throw new Error('La tabla permite consultar sin sesión. Revisa sus permisos antes de guardar datos.');
 throw new Error('La tabla privada aún no está disponible. Falta aplicar la configuración de la base de datos.');
}
export async function readWorkspace():Promise<Workspace|null>{await ensureSession();if(!session)throw new Error('Inicia sesión para consultar tus registros.');const rows=await request('/rest/v1/ce_workspaces?owner_id=eq.'+encodeURIComponent(session.user.id)+'&select=*');return rows[0]||null;}
export function workspaceEvidence(row:Workspace){
 const main=row.payload.evidence||{};const legacy=row.payload.local?.nigma_ce_evidence_v1 as Record<string,unknown>|undefined;
 const result:Record<string,unknown>={};
 for(const field of ['centers','indicators','entries','projects','certifications','directory'] as const){
  const primary=main[field];const fallback=legacy?.[field];
  if(Array.isArray(primary)&&primary.length)result[field]=primary;
  else if(Array.isArray(fallback))result[field]=fallback;
  else if(Array.isArray(primary))result[field]=primary;
 }
 return result as ReturnType<typeof readPrivateEvidence>;
}
export function recoverMissingEvidence(row:Workspace){
 const incoming=workspaceEvidence(row),existing=readPrivateEvidence();const merged={...existing};let changed=false;
 for(const field of ['centers','indicators','entries','projects','certifications','directory'] as const){
  if(!existing[field]?.length&&incoming[field]?.length){Object.assign(merged,{[field]:incoming[field]});changed=true;}
 }
 const taskKey='nigma_ce_daily_tasks',previousTasks=localStorage.getItem(taskKey);
 const localTasks=JSON.parse(previousTasks||'[]'),remoteTasks=row.payload.local?.[taskKey];
 if(!Array.isArray(localTasks))throw new Error('Revisa la agenda local antes de recuperar actividades; tus registros se conservan.');
 const additions=Array.isArray(remoteTasks)?remoteTasks.filter(task=>task&&typeof task.id==='string'&&typeof task.title==='string'&&Array.isArray(task.checklist)&&!localTasks.some(existing=>existing.id===task.id)):[];
 try{
  if(additions.length){localStorage.setItem('nigma_ce_before_task_recovery',previousTasks||'[]');localStorage.setItem(taskKey,JSON.stringify([...localTasks,...additions]));}
  if(changed)importPrivateBackup({schemaVersion:1,evidence:merged});
  else if(additions.length&&typeof window!=='undefined')window.dispatchEvent(new Event('ce-private-evidence-updated'));
 }catch(error){if(previousTasks===null)localStorage.removeItem(taskKey);else localStorage.setItem(taskKey,previousTasks);throw error;}
 return changed||additions.length>0;
}
export function collectSnapshot():Snapshot{
 const local:Record<string,unknown>={};for(const key of workspaceKeys){const value=localStorage.getItem(key);if(value!==null)local[key]=JSON.parse(value);}
 return {schemaVersion:1,savedAt:new Date().toISOString(),local,evidence:readPrivateEvidence()};
}
export function workspaceFingerprint({local,evidence}=collectSnapshot()){return JSON.stringify({local,evidence});}
export function workspaceMatchesLocal(row:Workspace,snapshot=collectSnapshot()){
 const contents=(local:Snapshot['local'],evidence:Snapshot['evidence'])=>{
  const entries=workspaceKeys.filter(key=>key!=='nigma_ce_evidence_v1'&&Object.hasOwn(local,key));
  const records=Object.fromEntries(entries.map(key=>[key,local[key]]));
  // The agenda initializes empty on browsers that have never saved a task.
  if(Array.isArray(records.nigma_ce_daily_tasks)&&records.nigma_ce_daily_tasks.length===0)delete records.nigma_ce_daily_tasks;
  // JSONB can reorder object keys when the same data is read back.
  return JSON.stringify({records,evidence},(_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)
   ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]]))
   :value);
 };
 return contents(snapshot.local,snapshot.evidence)===contents(row.payload.local,{...row.payload.evidence,...workspaceEvidence(row)});
}
export function hasLocalWorkspaceData(){
 const {local}=collectSnapshot();const evidence=readPrivateEvidence();
 if(evidence.centers.length||evidence.indicators.length||evidence.entries.length||evidence.projects?.length||evidence.certifications?.length||evidence.directory?.length)return true;
 return Object.entries(local).some(([key,value])=>{
  if(key==='nigma_ce_evidence_v1')return false;
  if(Array.isArray(value))return value.length>0;
  if(!value||typeof value!=='object')return false;
  const record=value as Record<string,unknown>;
  if(key==='nigma_ce_indicators_v1')return Object.values(record).some(v=>Array.isArray(v)?v.length>0:!!v&&typeof v==='object'&&Object.keys(v).length>0);
  return Object.keys(record).length>0;
 });
}
export async function saveWorkspace(revision:number|null,payload=collectSnapshot()):Promise<Workspace>{
 await ensureSession();if(!session)throw new Error('Inicia sesión para guardar tus registros.');
 const row={owner_id:session.user.id,revision:(revision||0)+1,payload,updated_at:new Date().toISOString()};
 const rows=await request('/rest/v1/ce_workspaces'+(revision===null?'':'?owner_id=eq.'+encodeURIComponent(session.user.id)+'&revision=eq.'+revision),{method:revision===null?'POST':'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(row)});
 if(!rows?.length)throw new Error('La versión cambió en otro equipo. Consulta la copia actual antes de guardar.');return rows[0];
}
export function restoreWorkspace(row:Workspace){
 if(row.payload?.schemaVersion!==1||!row.payload.local||typeof row.payload.local!=='object')throw new Error('Formato de copia no compatible.');
 const values=workspaceKeys.filter(k=>Object.hasOwn(row.payload.local,k)&&k!=='nigma_ce_evidence_v1').map(k=>[k,JSON.stringify(row.payload.local[k])] as const);const previous=workspaceKeys.map(k=>[k,localStorage.getItem(k)] as const);
 const restoredEvidence=workspaceEvidence(row);validateProjectEvidence(restoredEvidence);
 if(Array.isArray(restoredEvidence.centers)&&Array.isArray(restoredEvidence.indicators)&&Array.isArray(restoredEvidence.entries))values.push(['nigma_ce_evidence_v1',JSON.stringify(restoredEvidence)]);
 localStorage.setItem('nigma_ce_before_database_restore',JSON.stringify(Object.fromEntries(previous)));
 try{for(const key of workspaceKeys)localStorage.removeItem(key);for(const [k,v] of values)localStorage.setItem(k,v);}catch(error){for(const [k,v] of previous){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v);}throw error;}
 refreshPrivateEvidence();if(typeof window!=='undefined')window.dispatchEvent(new Event('ce-private-evidence-updated'));
}
function validProjectProgress({actual,planned,compliance}:ProjectProgress){
 return [actual,planned,compliance].every(metric=>Number.isFinite(metric)&&metric>=0)&&actual<=100&&planned<=100;
}
export function importPrivateBackup(value:unknown):void{
 const evidenceKey='nigma_ce_evidence_v1',workspaceKey='nigma_ce_audit_workspace_v1';
 if(Array.isArray(value)){
  const evidence=readPrivateEvidence();
  const projects=evidence.projects||[];
  const updates=new Map<string,Record<string,unknown>>();
  for(const entry of value){
   if(!entry||typeof entry.code!=='string'||!['HIC','ICV'].includes(entry.site)||typeof entry.source!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(entry.checkedOn)||!validProjectProgress(entry))throw new Error('Avance de proyecto incompatible.');
   const key=JSON.stringify([entry.site,entry.code,entry.source]);
   if(updates.has(key)||projects.filter(p=>JSON.stringify([p.site,p.code,p.source])===key).length!==1)throw new Error('Proyecto duplicado o no identificado en la copia vigente.');
   updates.set(key,entry);
  }
  if(!updates.size)throw new Error('El archivo no contiene avances.');
  const next=projects.map(p=>{
   const u=updates.get(JSON.stringify([p.site,p.code,p.source]));
   if(!u)return p;
   if(String(u.checkedOn)<p.checkedOn)throw new Error('La copia vigente contiene una consulta más reciente.');
   const updated={...p,checkedOn:u.checkedOn,actual:u.actual,planned:u.planned,compliance:u.compliance};
   if(u.schedules===undefined)return updated;
   if(!Array.isArray(u.schedules))throw new Error('Avance de cronograma incompatible.');
   const scheduleUpdates=new Map<string,ProjectProgress>();
   for(const update of u.schedules){
    if(!update||typeof update.source!=='string'||!update.source||!validProjectProgress(update))throw new Error('Avance de cronograma incompatible.');
    const {source,actual,planned,compliance}=update;
    if(scheduleUpdates.has(source)||p.schedules.filter(s=>s.source===source).length!==1)throw new Error('Cronograma duplicado o no identificado en el proyecto.');
    scheduleUpdates.set(source,{actual,planned,compliance});
   }
   const schedules=p.schedules.map(schedule=>{
    const progress=scheduleUpdates.get(schedule.source);
    return progress?{...schedule,...progress}:schedule;
   });
   return {...updated,schedules};
  });
  const nextEvidence={...evidence,projects:next};
  validateProjectEvidence(nextEvidence);
  localStorage.setItem('nigma_ce_before_private_import',JSON.stringify({evidence:localStorage.getItem(evidenceKey),workspace:localStorage.getItem(workspaceKey)}));
  localStorage.setItem(evidenceKey,JSON.stringify(nextEvidence));
  refreshPrivateEvidence();if(typeof window!=='undefined')window.dispatchEvent(new Event('ce-private-evidence-updated'));
  return;
 }

 const payload=value as Snapshot;
 if(payload?.schemaVersion!==1||!payload.evidence||!Array.isArray(payload.evidence.centers)||!Array.isArray(payload.evidence.indicators)||!Array.isArray(payload.evidence.entries))throw new Error('El archivo no contiene un respaldo privado compatible.');
 validateProjectEvidence(payload.evidence);
 const previousEvidence=localStorage.getItem(evidenceKey),previousWorkspace=localStorage.getItem(workspaceKey);
 const existing=JSON.parse(previousWorkspace||'[]');if(!Array.isArray(existing))throw new Error('El espacio local necesita revisión antes de importar.');
 const matrices=payload.evidence.entries.filter(item=>item&&item.kind==='Matrices de riesgos'&&typeof item.id==='string'&&item.id.startsWith('almera-matriz-verificada-'));
 const merged=existing.map(saved=>{const incoming=matrices.find(item=>item.id===saved.id);return incoming?{...saved,riskVerification:incoming.riskVerification,sourceNotes:incoming.notes}:saved;});
 for(const item of matrices)if(!merged.some(saved=>saved.id===item.id))merged.push(item);
 localStorage.setItem('nigma_ce_before_private_import',JSON.stringify({evidence:previousEvidence,workspace:previousWorkspace}));
 try{localStorage.setItem(workspaceKey,JSON.stringify(merged));localStorage.setItem(evidenceKey,JSON.stringify(payload.evidence));}catch(error){for(const [key,value]of[[workspaceKey,previousWorkspace],[evidenceKey,previousEvidence]]){if(value===null)localStorage.removeItem(key!);else localStorage.setItem(key!,value!);}throw error;}
 refreshPrivateEvidence();if(typeof window!=='undefined')window.dispatchEvent(new Event('ce-private-evidence-updated'));
}



