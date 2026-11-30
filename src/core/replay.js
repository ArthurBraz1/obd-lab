// Replay a recorded log (Torque CSV or OBD Lab's own) through the coach engine, as if driving.
/* eslint-disable */
const MONTHS={jan:0,feb:1,fev:1,mar:2,apr:3,abr:3,may:4,mai:4,jun:5,jul:6,aug:7,ago:7,sep:8,set:8,oct:9,out:9,nov:10,dec:11,dez:11};
export function parseDevTime(x){const m=String(x).match(/(\d{1,2})-([A-Za-zçÇ]+)\.?-(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d+))?/);if(!m)return NaN;const mo=MONTHS[m[2].slice(0,3).toLowerCase()];if(mo==null)return NaN;
 return new Date(+m[3],mo,+m[1],+m[4],+m[5],+m[6],+(m[7]||'0').padEnd(3,'0').slice(0,3)).getTime()}
const COLS=[['rpm',/^engine rpm/i],['spd',/^speed \(obd\)/i],['tps',/^throttle position\(manifold\)|^absolute throttle position(?! b)|^throttle position\(%\)/i],['tpsRel',/^relative throttle/i],['load',/^engine load\(%\)|^engine load$/i],
 ['maf',/^mass air flow rate/i],['map',/^intake manifold pressure/i],['ect',/^engine coolant temp/i],['iat',/^intake air temp/i],['vbat',/^voltage \(control module\)/i],
 ['loadAbs',/^engine load\(absolute\)/i],['fuelRate',/^engine fuel rate|^fuel rate \(direct from ecu\)/i],['lam',/^commanded equivalence ratio/i],['stft',/^fuel trim bank 1 short term/i],['ltft',/^fuel trim bank 1 long term/i],['eth',/^ethanol fuel %|^alcohol fuel percentage/i],
 ['lat',/^latitude$/i],['lon',/^longitude$/i],['alt',/^altitude$/i],['head',/^bearing$/i],['ax',/^acceleration sensor\(x axis\)/i],['ay',/^acceleration sensor\(y axis\)/i],['az',/^acceleration sensor\(z axis\)/i]];
export function parseLog(text){const lines=text.split(/\r?\n/);let H=null,map=null;const S={},t0={v:NaN};
 for(const k of COLS)S[k[0]]=[];
 for(const ln of lines){if(!ln.trim())continue;const c=ln.split(',');
  if(/^GPS Time|Device Time/.test(c[0])||c.some(x=>/^\s*Engine RPM/i.test(x))&&!/\d{2}:\d{2}:\d{2}/.test(c[1]||'')){H=c.map(x=>x.trim());map={};let ti=H.findIndex(h=>/^device time/i.test(h));map._t=ti<0?H.findIndex(h=>/^gps time/i.test(h)):ti;
   for(const [k,re] of COLS){const j=H.findIndex(h=>re.test(h));if(j>=0)map[k]=j}
   map._psi=map.map!=null&&/psi/i.test(H[map.map]);map._mph=map.spd!=null&&/mph/i.test(H[map.spd]);map._frMin=map.fuelRate!=null&&/\(l\/m(in)?\)/i.test(H[map.fuelRate]);continue}
  if(!map)continue;const t=parseDevTime(c[map._t]);if(!isFinite(t))continue;
  for(const [k] of COLS){const j=map[k];if(j==null)continue;let v=parseFloat(c[j]);if(!isFinite(v))continue;
   if(k==='map'&&map._psi)v*=6.894757;if(k==='spd'&&map._mph)v*=1.609344;if(k==='fuelRate'&&map._frMin)v*=60;if(k==='ax'||k==='ay'||k==='az')v*=9.81;
   const a=S[k];if(!a.length||a[a.length-1][1]!==v||k==='ax'||k==='ay'||k==='az'||k==='lat'||k==='lon')a.push([t,v])}}
 // keep only change points (Torque repeats the last value until the next reading)
 const out={};let tmin=Infinity,tmax=-Infinity;for(const k in S){const a=S[k];if(a.length<2)continue;out[k]=a;if(k==='rpm'||k==='spd'){tmin=Math.min(tmin,a[0][0]);tmax=Math.max(tmax,a[a.length-1][0])}}
 if(!out.rpm||!out.spd)throw new Error('the log has no Engine RPM and Speed (OBD) columns');
 return{S:out,t0:tmin,t1:tmax}}
export function interp(a,t,st){if(!a)return NaN;let i=st.i||0;while(i<a.length-1&&a[i+1][0]<=t)i++;while(i>0&&a[i][0]>t)i--;st.i=i;const p=a[i],q=a[i+1];if(t<=p[0])return p[1];if(!q)return p[1];const f=(t-p[0])/(q[0]-p[0]);return p[1]+(q[1]-p[1])*f}

// Feeds the whole log through a fresh coach at 100 ms steps. Calls onStep(o, vt) after each tick.
// Returns {useAcc, medGap, duration}. Mirrors the original app's replay loop exactly.
export function* replaySteps(coach,L,{tick=100}={}){
 const st={},S=L.S,V=coach.V;coach.setReplay({epoch:L.t0});coach.resetTrip();
 const gaps=S.spd.slice(1).map((p,i)=>p[0]-S.spd[i][0]).sort((a,b)=>a-b),medGap=gaps[gaps.length>>1]||0,useAcc=medGap<=1500;
 for(let t=L.t0;t<=L.t1;t+=tick){coach.setReplay({epoch:t});const vt=t-L.t0;
  for(const k of ['rpm','spd','tps','load','maf','map','ect','iat','vbat','loadAbs','fuelRate','lam','stft','ltft','eth']){st[k]=st[k]||{};V[k]=interp(S[k],t,st[k])}
  if(!S.tps&&S.tpsRel){st.tr=st.tr||{};V.tps=interp(S.tpsRel,t,st.tr)}
  if(S.lat&&S.lon){st.la=st.la||{};st.lo=st.lo||{};st.al=st.al||{};st.hd=st.hd||{};const lat=interp(S.lat,t,st.la),lon=interp(S.lon,t,st.lo);
   if(isFinite(lat)&&isFinite(lon)&&Math.abs(lat)>0.01)coach.setGeo({latitude:lat,longitude:lon,altitude:interp(S.alt,t,st.al),altitudeAccuracy:8,heading:interp(S.head,t,st.hd),speed:V.spd/3.6})}
  if(useAcc&&S.ax&&S.ay&&S.az){st.x=st.x||{};st.y=st.y||{};st.z=st.z||{};coach.motion(interp(S.ax,t,st.x),interp(S.ay,t,st.y),interp(S.az,t,st.z),vt)}
  const o=coach.tick(vt);coach.record(vt,o);yield{o,vt,useAcc,medGap,duration:(L.t1-L.t0)/1000}}
}

// A drive's summary from its CSV alone (drives that came from Drive or the computer have none stored):
// the whole log runs through a fresh coach as fast as possible. Yields every `chunk` steps so a UI can stay responsive.
export function* summaryFromLog(coach,text,{chunk=3000}={}){const L=parseLog(text);let n=0;
 for(const _ of replaySteps(coach,L,{tick:200}))if(++n%chunk===0)yield n;
 const T={...coach.TRIP,rows:undefined};return{T,mins:(L.t1-L.t0)/60000}}
