// Simulated ELM327 + car for demo mode and tests (from the original OBD Coach), as a link {write, onText}.
/* eslint-disable */
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const EXTRA={'0902':'014\r0: 49 02 01 39 58 59\r1: 5A 44 45 4D 30 31 32\r2: 33 34 35 36 37 38 39','0904':'NO DATA','090A':'NO DATA','ATDPN':'A6','03':'43 00','07':'47 00','0A':'4A 00','0101':'41 01 00 07 65 00','04':'44'};
// mapMax: emulate an ECU that sends manifold pressure in scaled units and publishes max MAP (kPa) in PID 4F
// ect: optional function (previous °C → next °C) to script the coolant, e.g. an overheating car
// noMaf: a speed-density car (no PID 10; air mass only through absolute load, PID 43) · fuelRate: the ECU also reports PID 5E
export function createSimLink({kmh1000:K0=[7,12.8,20.3,27.6,33.2],onMotion=()=>{},onGps=()=>{},mapMax=0,noMaf=false,fuelRate=false,ect=null}={}){
 const kmh1000=()=>typeof K0==='function'?K0():K0;
 // scripted loop: [duration s, speed from, speed to, gear (0 = neutral/clutch), pedal 0..1, road grade %]
 const PLAN=[[4,0,0,0,0,0],[6,0,22,1,.45,0],[1,22,22,0,0,0],[9,22,45,2,.35,0],[1,45,45,0,0,0],[14,45,55,3,.2,0],[1,55,55,0,0,0],[14,55,55,5,.15,0],[1,55,55,0,0,0],[9,55,55,6,.15,0],
  [12,55,46,6,.8,7],[1,46,46,0,0,7],[10,46,48,4,.55,7],[12,48,56,4,.3,-7],[7,56,70,4,0,-8],[1,70,70,0,0,0],[6,70,55,6,0,0],
  [15,55,35,6,0,0],[10,35,20,0,0,0],[7,20,0,0,0,0],[6,0,0,0,0,0],[6,0,20,1,.4,0],[1,20,20,0,0,0],[5,20,30,2,.3,0],[1,30,30,0,0,0],[14,30,32,5,.7,0],[1,32,32,0,0,0],[10,32,20,3,0,0],[5,20,0,0,0,0]];
 const TOT=PLAN.reduce((a,p)=>a+p[0],0),st={ect:62,dist:0,alt:72,lap:-1};const t0=performance.now();let last=t0;
 // phone in the holder: screen facing the driver, tilted back 20°, turned 8°
 const rot=(v,ax,an)=>{const c=Math.cos(an),s=Math.sin(an),[x,y,z]=v;return ax==='x'?[x,y*c-z*s,y*s+z*c]:[x*c+z*s,y,-x*s+z*c]};
 const tr=v=>rot(rot(v,'x',20*Math.PI/180),'y',8*Math.PI/180),FWD=tr([0,0,-1]),UP=tr([0,1,0]);
 const step=()=>{const now=performance.now(),dts=(now-last)/1000;last=now;const el=(now-t0)/1000,lap=Math.floor(el/TOT);let T=el%TOT,i=0;
  if(lap!==st.lap){st.lap=lap;st.dist=0;st.alt=72}
  while(T>=PLAN[i][0]){T-=PLAN[i][0];i++}const [d,v0,v1,g,thr,gr]=PLAN[i],f=T/d;
  st.v=v0+(v1-v0)*f;st.g=g;st.thr=thr;const acc=(v1-v0)/d/3.6,th=Math.atan(gr/100);
  st.rpm=g?Math.max(780,st.v/kmh1000()[g-1]*1000):(PLAN[i-1]&&PLAN[i-1][3]&&d<=1?Math.max(820,st.v/kmh1000()[PLAN[i-1][3]-1]*1000*(1-f*.5)):800+Math.random()*40);
  st.load=clamp(18+thr*80+(gr>0?gr*4:0),10,100);st.map=clamp(28+thr*70,20,99);st.maf=g&&thr===0&&st.v>5?st.rpm/1000*0.6:st.rpm/1000*(1.1+thr*5.5);st.ect=typeof ect==='function'?ect(st.ect):Math.min(89,st.ect+0.02);
  // accelerometer (specific force, Android convention: +g up at rest) and GPS
  const sf=acc+9.81*Math.sin(th),su=9.81*Math.cos(th),nz=()=>(Math.random()-.5)*0.6;
  onMotion(sf*FWD[0]+su*UP[0]+nz(),sf*FWD[1]+su*UP[1]+nz(),sf*FWD[2]+su*UP[2]+nz(),now);
  const ds=st.v/3.6*Math.min(dts,0.5);st.dist+=ds;st.alt+=ds*gr/100;
  onGps({latitude:-5.07,longitude:-42.757+st.dist/(111320*Math.cos(5.07*Math.PI/180)),altitude:st.alt+(Math.random()-.5)*2,altitudeAccuracy:6,heading:st.v>3?90:NaN,speed:st.v/3.6})};
 const h=n=>Math.round(n).toString(16).toUpperCase().padStart(2,'0');
 const enc={'04':()=>h(st.load*2.55),'05':()=>h(st.ect+40),'0B':()=>h(mapMax?st.map*255/mapMax:st.map),'0C':()=>{const r=Math.round(st.rpm*4);return h(r>>8)+h(r&255)},'0D':()=>h(st.v),'0F':()=>h(32+40),'10':()=>{const m=Math.round(st.maf*100);return h(m>>8)+h(m&255)},'11':()=>h(12+st.thr*80*2.55/2.55),'42':()=>{const m=13900+Math.round(Math.random()*200);return h(m>>8)+h(m&255)},'45':()=>h(st.thr*100*2.55)};if(mapMax)enc['4F']=()=>'000000'+h(mapMax/10);
 const u16=v=>{v=Math.max(0,Math.min(65535,Math.round(v)));return h(v>>8)+h(v&255)};
 enc['43']=()=>u16(st.maf/(1.184*st.rpm/120)*255);          // absolute load of a 1.0 L engine (scaling: % × 255/100)
 if(fuelRate)enc['5E']=()=>u16(st.maf/12.9*3600/755*20);      // L/h × 20
 if(noMaf)delete enc['10'];
 const L={kind:'demo',onText:null,onClose:null,close:async()=>{},write:async s=>{const c=s.trim().toUpperCase().replace(/\s/g,'');
  if(st.mon){clearInterval(st.mon);st.mon=null;await new Promise(r=>setTimeout(r,10));L.onText?.('\r>');if(c==='')return}
  if(c==='ATH1'||c==='ATH0')st.hdr=c==='ATH1';if(c.startsWith('ATCRA'))st.cra=c.slice(5);if(c==='ATAR')st.cra=null;
  if(c==='ATMA'){let k=0;st.mon=setInterval(()=>{step();k++;const fr=[];const r4=Math.round(st.rpm*4);
    fr.push(['0C9',[0x80,r4>>8,r4&255,0,0,0x10,0,0]]);if(k%3===0)fr.push(['3E9',[0,Math.round(st.v*64)>>8&255,Math.round(st.v*64)&255,0,0,0,0,0]]);if(k%2===0)fr.push(['1F5',[Math.random()*255|0,3,0,0,0,0,0,0]]);if(k%5===0)fr.push(['4C1',[0x22,0x10,0,0,0,0,0,0]]);
    const hx=n=>n.toString(16).toUpperCase().padStart(2,'0');L.onText?.(fr.filter(f=>!st.cra||f[0]===st.cra).map(([id,b])=>(st.hdr||!st.cra?id+' ':'')+b.map(hx).join(' ')).join('\r')+'\r')},20);return}
  await new Promise(r=>setTimeout(r,35));step();
  let resp;if(c.startsWith('AT'))resp=c==='ATI'?'ELM327 v1.5':c==='ATDPN'?'A6':c==='ATRV'?'14.1V':'OK';
  else if(EXTRA[c])resp=EXTRA[c];else if(c==='0100')resp=noMaf?'41 00 BE 3E B8 13':'41 00 BE 3F B8 13';else if(c==='0120')resp='41 20 80 05 A0 11';else if(c==='0140')resp=fuelRate?'41 40 FE D0 00 04':'41 40 FE D0 00 00';
  else if(/^01[0-9A-F]+$/.test(c)){let p=c.slice(2);if(p.length%2)p=p.slice(0,-1);const pids=p.match(/../g).filter(x=>enc[x]);if(!pids.length)resp='NO DATA';else{const body='41'+pids.map(x=>x+enc[x]()).join('');
    if(body.length<=14)resp=body.match(/../g).join(' ');else{const bytes=body.match(/../g),len=bytes.length;const fr=[];fr.push('0: '+bytes.slice(0,6).join(' '));for(let i=6,n=1;i<len;i+=7,n++)fr.push((n%16).toString(16).toUpperCase()+': '+bytes.slice(i,i+7).join(' '));resp=len.toString(16).toUpperCase().padStart(3,'0')+'\r'+fr.join('\r')}}}
  else resp='?';L.onText?.(resp+'\r\r>')}};return L}
