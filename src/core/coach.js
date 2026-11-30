// Live driving coach engine (shared). Pure logic: feed it sensor values, phone motion and GPS,
// call tick(now) after each OBD update, read the returned state to draw the screen.
// Extracted from the original OBD Coach app so behaviour stays identical.
/* eslint-disable */
import { blend, ethFromEcu, airFromAbsLoad, airSpeedDensity, litresPerHour } from './fuelcalc.js';
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
export const COACH_DEFAULTS={type:'obd-coach-profile',v:1,kmh1000:[],floor:{light:1500,med:1800,heavy:2300},lug:{rpm:1200,loadPct:55},
 cross:{},yourShiftRpm:{},fuel:{afr:12.9,dens:755,label:'Gasolina C (E30)'},idle:[700,950],ect:[88,105],vbat:[12.4,14.8],cc:1000,ve:0.8,hill:{upRpmPerPct:50,downRpmPerPct:30}};
export function validProfile(P){return !!(P&&P.type==='obd-coach-profile'&&Array.isArray(P.kmh1000)&&P.kmh1000.length>=3&&P.kmh1000.every((x,i,a)=>x>0&&(i===0||x>a[i-1]))&&P.floor&&P.floor.light>0)}
export function normalizeProfile(P){const D=COACH_DEFAULTS;return{...D,...P,floor:{...D.floor,...(P.floor||{})},lug:{...D.lug,...(P.lug||{})},fuel:{...D.fuel,...(P.fuel||{})},hill:{...D.hill,...(P.hill||{})}}}
export const memoryStore=()=>{const m={};return{get:(k,d)=>k in m?m[k]:d,set:(k,v)=>{m[k]=v}}};
const RPMMAX=5000;

export function createCoach({profile,store=memoryStore(),clock=()=>Date.now(),onPrompt=()=>{},simulatedMotion=false,robustGrade=true,fastPrompt=true,options={}}={}){
 const OPT={hillHints:false,...options};
 let PROF=normalizeProfile(profile||{});let GEO=null;let SIMMOTION=simulatedMotion;let REPLAY=null;const clockNow=()=>REPLAY?REPLAY.epoch:clock();
const K=()=>PROF.kmh1000,NG=()=>PROF.kmh1000.length;
// rpm at which gear g (1-based) hands over to gear h at floor f
const upRpm=(g,f)=>g<NG()?f*K()[g]/K()[g-1]:Infinity;   // shift g→g+1 when rpm ≥ this
function sheetRows(){const r=[];for(let g=1;g<NG();g++){const out={g};for(const b of ['light','med','heavy']){const rpm=upRpm(g,PROF.floor[b]);out[b]={rpm,spd:rpm*K()[g-1]/1000}}
  const c=PROF.cross&&PROF.cross[g];out.cross=c;out.yours=PROF.yourShiftRpm&&PROF.yourShiftRpm[g];r.push(out)}return r}
const GR={buf:[],ms:null,A:null,n:0,f:null,g:0,src:null,altH:[],dist:0,lastGps:null,gpsG:NaN,cal:0,ok:false,gy:[],lp:null,lpT:0,offT:0,stopT:0,diff:0,raw:NaN,moved:0,why:''};
{const c=store.get('gradecal',null);if(c&&c.A&&c.A.length===3)Object.assign(GR,{A:c.A,b:c.b,n:c.n,f:c.f,u0:c.u})} // phone usually sits in the same holder: start from the last calibration
function onMotion(x,y,z,t){GR.buf.push([t,x,y,z]);if(GR.buf.length>400)GR.buf.splice(0,100)}
const ang=(a,b)=>{const na=Math.hypot(...a),nb=Math.hypot(...b);if(!na||!nb)return 0;return Math.acos(clamp((a[0]*b[0]+a[1]*b[1]+a[2]*b[2])/na/nb,-1,1))*180/Math.PI};
// the phone moved in its holder: forget the calibration until the next stop re-learns it
function movedReset(now,why){GR.f=null;GR.A=null;GR.b=null;GR.n=0;GR.cal=0;GR.moved=now;GR.why=why;GR.diff=0}
// gyroscope (rad/s): rotation that isn't around the vertical (the car turning) and doesn't cancel out (bumps) = the phone was moved
function onGyro(x,y,z,t){if(!robustGrade||!GR.u)return;GR.gy.push([t,x,y,z]);while(GR.gy.length&&t-GR.gy[0][0]>1500)GR.gy.shift();
 const un=Math.hypot(...GR.u),u=GR.u.map(v=>v/un);let sx=0,sy=0,sz=0;for(let i=1;i<GR.gy.length;i++){const [t1,a,b,c]=GR.gy[i],dt=(t1-GR.gy[i-1][0])/1000;if(dt<=0||dt>0.5)continue;const d=a*u[0]+b*u[1]+c*u[2];sx+=(a-d*u[0])*dt;sy+=(b-d*u[1])*dt;sz+=(c-d*u[2])*dt}
 if(Math.hypot(sx,sy,sz)>0.2&&t-(GR.moved||-1e9)>3000){movedReset(t,'gyro');GR.gy=[]}}
function solve(M,b){const n=b.length,A=M.map((r,i)=>[...r,b[i]]);for(let c=0;c<n;c++){let p=c;for(let r=c+1;r<n;r++)if(Math.abs(A[r][c])>Math.abs(A[p][c]))p=r;[A[c],A[p]]=[A[p],A[c]];if(Math.abs(A[c][c])<1e-9)return null;for(let r=0;r<n;r++)if(r!==c){const k=A[r][c]/A[c][c];for(let j=c;j<=n;j++)A[r][j]-=k*A[c][j]}}return A.map((r,i)=>r[n]/r[i])}
function gradeTick(now,spdHist){
 // OBD acceleration (m/s²): least-squares slope of speed over the last ~1.2 s
 const H=spdHist.filter(h=>now-h[0]<=1200&&isFinite(h[1]));if(H.length<3)return;
 const tm=H.reduce((a,h)=>a+h[0],0)/H.length,vm=H.reduce((a,h)=>a+h[1],0)/H.length;let sxy=0,sxx=0;for(const [t,v] of H){sxy+=(t-tm)*(v-vm);sxx+=(t-tm)**2}
 const acc=sxx>0?sxy/sxx*1000/3.6:0;
 // accelerometer averaged over the same window
 const B=GR.buf.filter(b=>now-b[0]<=1200);
 if(B.length>=3){const s=[0,1,2].map(i=>B.reduce((a,b)=>a+b[i+1],0)/B.length);
  // long-term average of the accelerometer = direction of gravity ("up") in the phone's frame
  if(!GR.u)GR.u=GR.u0&&!SIMMOTION?GR.u0.slice():s.slice();else for(let i=0;i<3;i++)GR.u[i]+=(s[i]-GR.u[i])*(V.spd>5?0.0008:0.003);
  GR.lastS=s;
  if(robustGrade){
   // stopped with the engine idling: the phone feels only gravity → re-learn "down" (and spot a phone that moved)
   const steady=B.length>=3&&Math.max(...[1,2,3].map(i=>{const m=s[i-1];return Math.sqrt(B.reduce((a,b)=>a+(b[i]-m)**2,0)/B.length)}))<0.6;
   const stopped=V.spd<1&&V.rpm>300&&V.rpm<(PROF.idle?.[1]||950)+400&&steady;
   if(stopped){if(!GR.stopT)GR.stopT=now}else GR.stopT=0;
   if(stopped&&now-GR.stopT>1500){if(GR.cal&&ang(GR.u,s)>8)movedReset(now,'stop');for(let i=0;i<3;i++)GR.u[i]+=(s[i]-GR.u[i])*0.35;GR.cal=now}
   // while driving: "down" seen through a slow filter drifting far from the learned one for 3 s = phone moved
   const dt=GR.lpT?Math.min(now-GR.lpT,1000):0;GR.lpT=now;if(!GR.lp)GR.lp=s.slice();else{const k=1-Math.exp(-dt/3000);for(let i=0;i<3;i++)GR.lp[i]+=(s[i]-GR.lp[i])*k}
   if(ang(GR.lp,GR.u)>25){if(!GR.offT)GR.offT=now;else if(now-GR.offT>3000){movedReset(now,'drift');GR.u=GR.lp.slice();GR.offT=0}}else GR.offT=0}
  const un=Math.hypot(...GR.u),u=GR.u.map(x=>x/un),su=s[0]*u[0]+s[1]*u[1]+s[2]*u[2],sp=[s[0]-su*u[0],s[1]-su*u[1],s[2]-su*u[2]];
  if(V.spd>5){ // learn the forward axis in the plane perpendicular to gravity: acc ≈ w·s⊥
   if(!GR.A){GR.A=[...Array(3)].map(()=>Array(3).fill(0));GR.b=Array(3).fill(0)}
   const lam=0.998;for(let i=0;i<3;i++){GR.b[i]=GR.b[i]*lam+sp[i]*acc;for(let j=0;j<3;j++)GR.A[i][j]=GR.A[i][j]*lam+sp[i]*sp[j]}GR.n++;
   if(GR.n>120&&GR.n%10===0){const tr=(GR.A[0][0]+GR.A[1][1]+GR.A[2][2])*0.02;const w=solve(GR.A.map((r,i)=>r.map((v,j)=>v+(i===j?tr:0))),GR.b);
    if(w){const wu=w[0]*u[0]+w[1]*u[1]+w[2]*u[2],wp=[w[0]-wu*u[0],w[1]-wu*u[1],w[2]-wu*u[2]],nrm=Math.hypot(...wp);if(nrm>0.2)GR.f=wp.map(x=>x/nrm)}}}
  if(GR.f){const fu=GR.f[0]*u[0]+GR.f[1]*u[1]+GR.f[2]*u[2],fp=GR.f.map((x,i)=>x-fu*u[i]),fn=Math.hypot(...fp),ff=fp.map(x=>x/fn);const sf=s[0]*ff[0]+s[1]*ff[1]+s[2]*ff[2],sin=clamp((sf-acc)/9.81,-0.3,0.3);
   const g=Math.tan(Math.asin(sin))*100;
   if(robustGrade){GR.raw=g;
    // trust it only if calibrated at a stop since the phone last moved, plausible, and not contradicted by GPS altitude
    if(isFinite(GR.gpsG)&&V.spd>15){GR.diff+=((g-GR.gpsG)-GR.diff)*Math.min(1,(V.spd/3.6)*0.25/300)}
    GR.ok=!!(GR.cal&&GR.n>120&&Math.abs(g)<=15&&Math.abs(GR.diff)<3.5);
    if(!GR.ok){GR.src=null;GR.g=0;return}}
   GR.g=GR.src==='acc'?GR.g+(g-GR.g)*0.15:g;GR.src='acc';return}}
 // fallback: GPS altitude vs distance travelled
 if(isFinite(GR.gpsG)){GR.g=GR.gpsG;GR.src='gps'}}
function gpsGradeUpdate(){if(!GEO||GEO.altitude==null||!(GEO.altitudeAccuracy==null||GEO.altitudeAccuracy<20))return;
 GR.altH.push([GR.dist,GEO.altitude]);while(GR.altH.length>2&&GR.dist-GR.altH[0][0]>250)GR.altH.shift();
 const a=GR.altH[0],b=GR.altH[GR.altH.length-1];if(b[0]-a[0]>=120)GR.gpsG=clamp((b[1]-a[1])/(b[0]-a[0])*100,-15,15)}

/* ---------- learned hill map: grade per 25 m cell and heading, from earlier drives ---------- */
const HM=new Map(Object.entries(store.get('hillmap',{})));let HMdirty=false;
const cellOf=(lat,lon,hd)=>{const y=Math.round(lat*110540/25),x=Math.round(lon*Math.cos(lat*Math.PI/180)*111320/25);return x+','+y+','+(((Math.round(hd/45)%8)+8)%8)};
function hillLearn(){if(!GEO||GR.src!=='acc'||(robustGrade&&!GR.ok)||!(V.spd>15)||!isFinite(HEAD))return;const k=cellOf(GEO.latitude,GEO.longitude,HEAD),o=HM.get(k)||[0,0];o[0]=(o[0]*o[1]+GR.g)/(o[1]+1);o[1]=Math.min(o[1]+1,20);HM.set(k,[+o[0].toFixed(2),o[1]]);HMdirty=true}
function hillSave(){if(!HMdirty)return;let o=Object.fromEntries(HM);const ks=Object.keys(o);if(ks.length>30000)ks.slice(0,ks.length-30000).forEach(k=>{delete o[k];HM.delete(k)});store.set('hillmap',o);HMdirty=false}
let HEAD=NaN,lastPos=null;
function headingUpdate(){if(!GEO)return;if(GEO.heading!=null&&isFinite(GEO.heading)&&V.spd>8)HEAD=GEO.heading;
 if(lastPos){const dy=(GEO.latitude-lastPos[0])*110540,dx=(GEO.longitude-lastPos[1])*111320*Math.cos(GEO.latitude*Math.PI/180),d=Math.hypot(dx,dy);if(d>8){if(!(GEO.heading!=null&&isFinite(GEO.heading)))HEAD=(Math.atan2(dx,dy)*180/Math.PI+360)%360;lastPos=[GEO.latitude,GEO.longitude]}}else lastPos=[GEO.latitude,GEO.longitude]}
function hillHere(){if(!GEO||!isFinite(HEAD)||!HM.size)return null;const o=HM.get(cellOf(GEO.latitude,GEO.longitude,HEAD));return o&&o[1]>=2?o[0]:null}
function hillAhead(){if(!GEO||!isFinite(HEAD)||!(V.spd>15)||!HM.size)return null;const r=HEAD*Math.PI/180,gs=[];
 for(let d=50;d<=250;d+=25){const lat=GEO.latitude+d*Math.cos(r)/110540,lon=GEO.longitude+d*Math.sin(r)/(111320*Math.cos(GEO.latitude*Math.PI/180));const o=HM.get(cellOf(lat,lon,HEAD));if(o&&o[1]>=2)gs.push(o[0])}
 if(gs.length<3)return null;const avg=gs.reduce((a,b)=>a+b,0)/gs.length,mx=Math.max(...gs),mn=Math.min(...gs);return{avg,max:mx,min:mn}}

const V={rpm:NaN,spd:NaN,tps:NaN,load:NaN,maf:NaN,map:NaN,ect:NaN,iat:NaN,vbat:NaN};
let tpsMin=Infinity,tpsMax=-Infinity;
const pedal=()=>{if(!isFinite(V.tps))return NaN;if(V.rpm<1100&&V.spd<3)tpsMin=Math.min(tpsMin,V.tps);if(!isFinite(tpsMin))tpsMin=V.tps;tpsMin=Math.min(tpsMin,V.tps);tpsMax=Math.max(tpsMax,V.tps,tpsMin+55);return clamp((V.tps-tpsMin)/(tpsMax-tpsMin)*100,0,100)};
// live fuel flow in L/h, best source first: ECU fuel rate (5E) > MAF > the ECU's air mass from absolute load (43) > speed-density;
// with fuel trims, commanded lambda, the blend the ECU reports (52) and this car's fill-up calibration
const liveFuel=()=>PROF.trustEcuEth&&isFinite(V.eth)?blend(ethFromEcu(V.eth,PROF.gasEth),PROF.gasEth):PROF.fuel;   // many flex ECUs report a stale or fixed ethanol %
function fuelLh(){const cal=PROF.cal>0?PROF.cal:1,cc=PROF.cc||999;if(isFinite(V.fuelRate))return V.fuelRate*cal;let air=V.maf;
 if(!isFinite(air)&&isFinite(V.loadAbs)&&isFinite(V.rpm))air=airFromAbsLoad(V.loadAbs,V.rpm,cc);
 if(!isFinite(air)&&isFinite(V.map)&&isFinite(V.rpm))air=airSpeedDensity(V.map,isFinite(V.iat)?V.iat:30,V.rpm,cc,PROF.ve||0.8);
 return isFinite(air)?litresPerHour(air,{stft:V.stft,ltft:V.ltft,lambda:V.lam,fuel:liveFuel()})*cal:NaN}
const C={rHist:[],cutSince:0,gear:null,gCand:null,gCnt:0,lastGearChange:0,prompt:null,cond:null,condSince:0,clearSince:0,spdHist:[],kmlEma:NaN,neutralSince:0,lugSince:0};
const TRIP={};function resetTrip(){Object.assign(TRIP,{replay:REPLAY?REPLAY.name:null,start:clockNow(),rows:[],km:0,L:0,moveT:0,greenT:0,inGearT:0,idleT:0,idleL:0,cutT:0,neutralT:0,lugT:0,prompts:{up:0,down:0},followed:{up:0,down:0},pend:null,lastT:null,maxEct:-99,gearT:{}})}
function gearFromRatio(){if(!(V.spd>4)||!(V.rpm>600))return null;const r=V.spd/(V.rpm/1000);let best=null,bd=1;K().forEach((k,i)=>{const d=Math.abs(r-k)/k;if(d<bd){bd=d;best=i+1}});return bd<0.07?best:null}
function band(p){const ld=V.load;if(p>=55||ld>=85)return'heavy';if(p>=25||ld>=60)return'med';return'light'}
function coachTick(now){
 // gear with a 2-sample stability filter
 // neutral / clutch down: rpm sits at idle and stays flat while the speed changes → no gear, even if the ratio happens to match one
 C.rHist.push([now,V.spd,V.rpm]);while(C.rHist.length&&now-C.rHist[0][0]>2000)C.rHist.shift();
 const h0=C.rHist[0],idleish=V.rpm<(PROF.idle?.[1]||950)+150,flat=h0&&Math.abs(V.rpm-h0[2])/V.rpm<0.05&&Math.abs(V.spd-h0[1])>=3;
 let g0=gearFromRatio();if(idleish&&flat)g0=null;
 if(g0===C.gCand)C.gCnt++;else{C.gCand=g0;C.gCnt=1}
 if(C.gCnt>=2&&g0!==C.gear){if(g0&&C.gear&&g0!==C.gear)C.lastGearChange=now;C.gear=g0}
 if(C.gear){C.lastG=C.gear;C.lastGAt=now}
 if(!g0&&C.gCnt>=2)C.gear=null;
 // acceleration from speed history (km/h per s)
 C.spdHist.push([now,V.spd]);while(C.spdHist.length&&now-C.spdHist[0][0]>2000)C.spdHist.shift();
 const dv=C.spdHist.length>1?(V.spd-C.spdHist[0][1])/((now-C.spdHist[0][0])/1000||1):0;
 const p=pedal(),b=band(p),g=C.gear,n=NG();
 let rate=0;if(fastPrompt){const H=C.rHist.filter(h=>now-h[0]<=1200);if(H.length>=3){const mt=H.reduce((a,h)=>a+h[0],0)/H.length,mr=H.reduce((a,h)=>a+h[2],0)/H.length;let sxy=0,sxx=0;for(const h of H){sxy+=(h[0]-mt)*(h[2]-mr);sxx+=(h[0]-mt)**2}rate=sxx?sxy/sxx*1000:0}}
 const LEAD=0.5,rpmUp=V.rpm+(fastPrompt&&p>3?Math.max(0,Math.min(rate,1500))*LEAD:0),rpmDn=V.rpm+(fastPrompt?Math.min(0,Math.max(rate,-1500))*LEAD:0);
 if(fastPrompt&&isFinite(HEAD)){C.hH=(C.hH||[]);C.hH.push([now,HEAD]);while(C.hH.length&&now-C.hH[0][0]>2500)C.hH.shift()}
 const turning=fastPrompt&&C.hH&&C.hH.length>1&&(()=>{const a=C.hH[0],z=C.hH[C.hH.length-1];let d=Math.abs(z[1]-a[1]);if(d>180)d=360-d;return d/Math.max(0.5,(z[0]-a[0])/1000)>12})();
 gradeTick(now,C.spdHist);const G=GR.src?GR.g:0,HP=PROF.hill||{};const upK=HP.upRpmPerPct??50,dnK=HP.downRpmPerPct??30;
 const floorEff=bb=>G>1.5?PROF.floor[bb]+upK*Math.min(G,10):G<-3?Math.max(1200,PROF.floor[bb]-dnK*Math.min(-G,10)):PROF.floor[bb];
 const lugEff=PROF.lug.rpm+(G>1.5?25*Math.min(G,10):0);
 let want=null;
 if(g&&V.spd>8){
  const f=floorEff(b);
  // upshift: next gear lands at/above the floor, not braking, and (gentle) past the learned cheapest-gear speed
  if(g<n&&dv>-1.5&&p>3&&!(G<-3&&dv>-0.5)){const c=PROF.cross&&PROF.cross[g];if(rpmUp>=upRpm(g,f)&&!(b==='light'&&c&&V.spd<c)){let to=g+1;if(b==='light'&&G<=1.5&&dv<4&&g+2<=n&&V.rpm>=upRpm(g,f)*K()[g+1]/K()[g])to=g+2;want={dir:'up',to}}}
  // downshift: lugging under load
  if(g>=2&&!(fastPrompt&&(turning||dv<-2))&&((rpmDn<lugEff&&V.rpm<lugEff+150&&(p>40||V.load>PROF.lug.loadPct))||(V.rpm<1000&&p>8))){let to=g-1;for(let h=g-1;h>=1;h--){to=h;if(V.rpm*K()[g-1]/K()[h-1]>=floorEff('med'))break}want={dir:'down',to}}
 }
 // debounce: hold ~1 s before showing, 2 s quiet after a gear change, clear after 0.5 s
 const key=want?want.dir+want.to:null;
 if(key!==C.cond){C.cond=key;C.condSince=now}
 const quiet=now-C.lastGearChange<2000;
 // fast mode adds hysteresis: a prompt stays ≥1.5 s, and after clearing without a gear change the same prompt waits 3 s
 const rearm=!fastPrompt||!want||!(C.offAt&&now-C.offAt<3000&&C.offDir===want.dir&&C.offGear===C.lastG);
 if(want&&!quiet&&rearm&&now-C.condSince>=(fastPrompt?(want.dir==='up'?400:600):(want.dir==='up'?1000:1200))){if(!C.prompt||C.prompt.dir!==want.dir){TRIP.prompts[want.dir]++;TRIP.pend={dir:want.dir,from:g,t:now};C.shownAt=now;onPrompt(want)}C.prompt=want;C.clearSince=0}
 else if(C.prompt&&(!want||want.dir!==C.prompt.dir)){if(!C.clearSince)C.clearSince=now;const shifted=!!(g&&TRIP.pend&&g!==TRIP.pend.from);
  if(shifted||(now-C.clearSince>(fastPrompt?800:500)&&(!fastPrompt||now-(C.shownAt||0)>=1500))){if(!shifted){C.offAt=now;C.offDir=C.prompt.dir;C.offGear=C.lastG}C.prompt=null}}
 if(TRIP.pend&&g&&g!==TRIP.pend.from){if((TRIP.pend.dir==='up'&&g>TRIP.pend.from)||(TRIP.pend.dir==='down'&&g<TRIP.pend.from))TRIP.followed[TRIP.pend.dir]++;TRIP.pend=null}
 if(TRIP.pend&&now-TRIP.pend.t>8000)TRIP.pend=null;
 // badges
 const cut0=!!(g&&V.spd>10&&p<=2&&V.rpm>1150);if(cut0){if(!C.cutSince)C.cutSince=now}else C.cutSince=0;const cut=!!(C.cutSince&&now-C.cutSince>1500);
 const neutral=V.spd>15&&!g&&V.rpm<(PROF.idle?.[1]||950)+200;if(neutral){if(!C.neutralSince)C.neutralSince=now}else C.neutralSince=0;
 const showNeutral=C.neutralSince&&now-C.neutralSince>1500;
 const lug=!!(g&&g>=2&&V.rpm<lugEff&&p>40);
 // downhill: lift off (gravity holds the speed while the fuel is cut) / engine brake on steep descents
 let lift,ebrake;
 if(robustGrade){
  // downhill hints: hill-hints setting on, trusted live grade, the learned map agrees, and it lasts ≥150 m; then 20 s quiet
  const mapG=hillHere(),mapDown=mapG!=null&&mapG<-3,trusted=GR.src==='acc'&&GR.ok,step=(V.spd/3.6)*Math.min(Math.max(now-(C.lastNow||now),0),1000)/1000;C.lastNow=now;
  const lift0=OPT.hillHints&&trusted&&mapDown&&G<-3&&p>8&&dv>-0.5&&V.spd>20&&!!g;C.liftD=lift0?(C.liftD||0)+step:0;
  const eb0=OPT.hillHints&&trusted&&mapG!=null&&mapG<-4.5&&G<-4.5&&p<=2&&dv>1.5&&!!g&&g>=3;C.ebD=eb0?(C.ebD||0)+step:0;
  const quiet=now-(C.hintOff||-1e9)<20000;
  lift=C.liftD>=150&&(C.liftOn||!quiet);ebrake=C.ebD>=150&&(C.ebOn||!quiet);
  if((C.liftOn&&!lift)||(C.ebOn&&!ebrake))C.hintOff=now;C.liftOn=lift;C.ebOn=ebrake;
 }else{
 const lift0=G<-3&&p>8&&dv>-0.5&&V.spd>20&&!!g;if(lift0){if(!C.liftSince)C.liftSince=now}else C.liftSince=0;
 const eb0=G<-4.5&&p<=2&&dv>1.5&&!!g&&g>=3;if(eb0){if(!C.ebSince)C.ebSince=now}else C.ebSince=0;
 lift=!!(C.liftSince&&now-C.liftSince>2000);ebrake=!!(C.ebSince&&now-C.ebSince>3000);}
 // learned hills ahead
 headingUpdate();hillLearn();let ahead=null;const HA=hillAhead();
 if(HA&&g&&(!robustGrade||OPT.hillHints)){if(HA.avg>4&&G<2){let use=g;for(let h=g;h>=1;h--){use=h;const fe=PROF.floor.med+upK*Math.min(HA.avg,10);if(V.rpm*K()[g-1]/K()[h-1]>=fe)break}ahead={up:true,pct:HA.max,use:use<g?use:null}}
  else if(HA.avg<-4&&G>-2)ahead={up:false,pct:HA.min}}
 if(TRIP.lastT)TRIP.gradeKm=TRIP.gradeKm||{};
 // live economy
 const Lh=cut?0:fuelLh();if(isFinite(V.eth)){TRIP.ethSum=(TRIP.ethSum||0)+V.eth;TRIP.ethN=(TRIP.ethN||0)+1}
 const kml=V.spd>3&&Lh>0?V.spd/Lh:V.spd>3&&cut?99:NaN;
 if(isFinite(kml))C.kmlEma=isFinite(C.kmlEma)?C.kmlEma+(Math.min(kml,99)-C.kmlEma)*0.12:Math.min(kml,99);
 // trip integrals
 const t=now/1000,dt=TRIP.lastT?Math.min(2,t-TRIP.lastT):0;TRIP.lastT=t;GR.dist+=(V.spd||0)*dt/3.6;gpsGradeUpdate();
 if(dt>0){TRIP.km+=(V.spd||0)*dt/3600;if(isFinite(Lh))TRIP.L+=Lh*dt/3600;
  if(V.spd>5){TRIP.moveT+=dt;if(g){TRIP.inGearT+=dt;TRIP.gearT[g]=(TRIP.gearT[g]||0)+dt;const lo=PROF.lug.rpm,hi=g<n?upRpm(g,PROF.floor[b]):4000;if(V.rpm>=lo&&V.rpm<=hi+150)TRIP.greenT+=dt}}
  else if(V.rpm>400){TRIP.idleT+=dt;if(isFinite(Lh))TRIP.idleL+=Lh*dt/3600}
  if(cut)TRIP.cutT+=dt;if(showNeutral)TRIP.neutralT+=dt;if(lug)TRIP.lugT+=dt;if(isFinite(V.ect))TRIP.maxEct=Math.max(TRIP.maxEct,V.ect)}
 if(dt>0&&V.spd>5&&GR.src){const k=G>3?'up':G<-3?'down':'flat',o=TRIP.gradeKm[k]||(TRIP.gradeKm[k]={km:0,L:0});o.km+=V.spd*dt/3600;if(isFinite(Lh))o.L+=Lh*dt/3600}
 return{g,b,p,cut,showNeutral,lug,kml:C.kmlEma,Lh,G,lift,ebrake,ahead,lo:lugEff,hi:g&&g<n?upRpm(g,floorEff(b)):RPMMAX}}

function record(now,o){TRIP.rows.push([clockNow(),GEO?GEO.longitude:null,GEO?GEO.latitude:null,GEO?GEO.speed:null,GEO?GEO.altitude:null,V.rpm,V.spd,V.tps,V.load,V.maf,V.map,V.ect,V.iat,V.vbat,o.g||null,C.prompt?C.prompt.dir+C.prompt.to:'',GR.src?o.G:null])}
const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'],DAY=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const p2=n=>String(n).padStart(2,'0');
function tz(d){const m=-d.getTimezoneOffset(),s=m>=0?'+':'-',a=Math.abs(m);return`GMT${s}${p2(a/60|0)}:${p2(a%60)}`}
function csvOf(T){const H=['GPS Time','Device Time','Longitude','Latitude','GPS Speed (Meters/second)','Altitude','Engine RPM(rpm)','Speed (OBD)(km/h)','Throttle Position(Manifold)(%)','Engine Load(%)','Mass Air Flow Rate(g/s)','Intake Manifold Pressure(kPa)','Engine Coolant Temperature(°C)','Intake Air Temperature(°C)','Voltage (Control Module)(V)','Coach gear','Coach prompt','Road grade(%)'];
 const v=(x,d)=>x==null||!isFinite(x)?'-':(+x).toFixed(d);
 const lines=[H.join(',')];for(const r of T.rows){const d=new Date(r[0]);
  const gt=`${DAY[d.getDay()]} ${MON[d.getMonth()]} ${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())} ${tz(d)} ${d.getFullYear()}`;
  const dv=`${p2(d.getDate())}-${MON[d.getMonth()]}-${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3,'0')}`;
  lines.push([gt,dv,v(r[1],7),v(r[2],7),v(r[3],2),v(r[4],1),v(r[5],0),v(r[6],0),v(r[7],1),v(r[8],1),v(r[9],2),v(r[10],0),v(r[11],0),v(r[12],0),v(r[13],2),r[14]==null?'-':r[14],r[15]||'-',v(r[16],1)].join(','))}
 return lines.join('\n')+'\n'}
function fileName(T){const d=new Date(T.start);return`trackLog-${d.getFullYear()}-${MON[d.getMonth()]}-${p2(d.getDate())}_${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}.csv`}
 return{V,C,TRIP,GR,gyro:onGyro,setOptions:o=>Object.assign(OPT,o),options:OPT,get profile(){return PROF},setProfile(p){PROF=normalizeProfile(p)},setGeo(g){GEO=g},get geo(){return GEO},
  setReplay(r){REPLAY=r},motion:onMotion,tick:coachTick,resetTrip,record,csvOf,fileName,hillSave,sheetRows,upRpm,hillAhead,pedal,
  resetTpsLearning(){tpsMin=Infinity;tpsMax=-Infinity},calibration(){return GR.A?{A:GR.A,b:GR.b,n:GR.n,u:GR.u,f:GR.f}:null}};
}
