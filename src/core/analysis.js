// OBD Lab analysis engine (shared by the website and the Android app's screens).
// Extracted from the original single-file OBD Lab so results stay identical; DOM-free.
// Vehicle profiles are NOT shipped here: they come from the owner's private Drive (setGarage).
/* eslint-disable */
import { blend, ethFromEcu as ecuToEth, ecuForEth, trimFactor, lambdaOr1, airFromAbsLoad, airSpeedDensity, blendPrice, tankBlend, GAS_C_ETH } from './fuelcalc.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(x,d=1)=>x==null||!isFinite(x)?'—':(+x).toFixed(d);
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const _mem={};const ls={get(k,d){return k in _mem?_mem[k]:d},set(k,v){_mem[k]=v}};
let RANGE=null;export function setRange(r){RANGE=r}
// fuel prices shared by both cars ({gasolina:{price,at,src}, etanol:{…}}), set by the app from Drive + fill-ups
let PRICES=null,GASETH=GAS_C_ETH;
// p.gasEth: % ethanol in the owner's gasolina C (changes the blend's AFR, so logs are rebuilt)
export function setPrices(p){PRICES=p||null;const g=p?.gasEth>0?+p.gasEth:GAS_C_ETH;if(g!==GASETH){GASETH=g;for(const S of SESS)rebuild(S)}else for(const S of SESS)reprice(S)}export function getPrices(){return PRICES}
export const gasEth=()=>GASETH;
// fill-ups of every car ({vid:[items]}): what was in the tank on the day of each log
let FILLS={};export function setFillups(m){FILLS=m||{};for(const S of SESS)reblend(S)}
// cost only depends on litres and the price, so a price change doesn't need a full rebuild
function reprice(S){const F=S?.fuel;if(!F?.ok)return;F.price=blendPrice(PRICES,S.profile?.eth);F.cost=isFinite(F.price)?F.L*F.price:NaN}

const CTX={all:'whole log',running:'engine running',warmed:'after warm-up',warmidle:'warm idle',closed:'warm, closed loop',cruise:'warm cruise'};
const CAT={
 rpm:{l:'Engine RPM',pt:'Rotação do motor',u:'rpm',g:'Engine',ok:[700,950],warn:[600,1100],ctx:'warmidle',what:'How fast the crankshaft turns.',fuel:'A warm idle above ~950 rpm burns extra fuel: idle control, vacuum leak, A/C or electrical load.'},
 speed:{l:'Vehicle speed',pt:'Velocidade',u:'km/h',g:'Vehicle',what:'Speed from the gearbox/wheel sensor.',fuel:'Gives distance, hence km/L.'},
 ect:{l:'Coolant temp',pt:'Temp. do líquido de arrefecimento',u:'°C',g:'Temperatures',ok:[85,105],warn:[78,110],ctx:'warmed',what:'Engine temperature from the ECT sensor, an NTC thermistor.',fuel:'Below ~80 °C the ECU keeps enriching the mixture. A thermostat stuck open gives high consumption with no fault code.'},
 iat:{l:'Intake air temp',pt:'Temp. do ar de admissão',u:'°C',g:'Temperatures',ok:[10,55],warn:[0,70],ctx:'running',what:'Air temperature entering the engine (NTC thermistor).',fuel:'Hot air is less dense: less power for the same throttle. Used with MAP to compute air mass.'},
 amb:{l:'Ambient air temp',pt:'Temp. ambiente',u:'°C',g:'Temperatures',what:'Outside air temperature.'},
 map:{l:'Manifold pressure (MAP)',pt:'Pressão absoluta do coletor',u:'kPa',g:'Air',ok:[25,40],warn:[20,48],ctx:'warmidle',what:'Absolute pressure in the intake manifold: low = strong vacuum (light load), near barometric = full load.',fuel:'Speed-density engines compute air mass from MAP. High idle MAP points to a vacuum leak, retarded timing or low compression; a biased sensor skews fuelling.'},
 maf:{l:'Mass air flow (MAF)',pt:'Fluxo de massa de ar',u:'g/s',g:'Air',ok:[1.2,3.5],warn:[0.8,5],ctx:'warmidle',what:'Mass of air per second entering the engine.',fuel:'Fuel needed is proportional to air: fuel = MAF ÷ AFR.'},
 maf_ecu:{l:'Air mass (ECU, from absolute load)',pt:'Massa de ar (ECU, pela carga absoluta)',u:'g/s',g:'Air',derived:1,ok:[1.2,3.5],warn:[0.8,5],ctx:'warmidle',what:'The ECU’s own air-mass figure, recovered from absolute load (PID 43): load × 1.184 g/L × displacement × rpm ÷ 120. Uses the ECU’s real volumetric-efficiency table, so it beats the speed-density estimate.'},
 maf_est:{l:'Air mass (estimated)',pt:'Massa de ar (estimada)',u:'g/s',g:'Air',derived:1,ok:[1.2,3.5],warn:[0.8,5],ctx:'warmidle',what:'Speed-density estimate: rpm, displacement, volumetric efficiency, MAP and IAT through the ideal gas law.'},
 baro:{l:'Barometric pressure',pt:'Pressão barométrica',u:'kPa',g:'Air',ok:[90,104],warn:[80,106],ctx:'all',what:'Atmospheric pressure, about 100 kPa near sea level (Teresina ≈ 72 m).'},
 tps:{l:'Throttle position',pt:'Posição da borboleta',u:'%',g:'Engine',ok:[0,20],warn:[0,25],ctx:'warmidle',what:'Throttle plate opening. Absolute TPS often reads 10–20 % fully closed.',fuel:'More throttle, more air, more fuel. Closed throttle at speed should trigger fuel cut-off.'},
 tps_b:{l:'Throttle position B',pt:'Posição da borboleta B',u:'%',g:'Engine',what:'Second throttle sensor (redundant track of an electronic throttle).'},
 tps_rel:{l:'Relative throttle',pt:'Borboleta relativa',u:'%',g:'Engine'},
 tps_cmd:{l:'Commanded throttle',pt:'Borboleta comandada',u:'%',g:'Engine'},
 pedal:{l:'Accelerator pedal',pt:'Pedal do acelerador',u:'%',g:'Engine'},
 load:{l:'Calculated load',pt:'Carga calculada',u:'%',g:'Engine',ok:[15,35],warn:[10,45],ctx:'warmidle',what:'Air drawn compared with the maximum possible at that rpm.',fuel:'High idle load means something is loading the engine: A/C, alternator, friction, a dragging accessory.'},
 load_abs:{l:'Absolute load',pt:'Carga absoluta',u:'%',g:'Engine'},
 timing:{l:'Ignition advance',pt:'Avanço de ignição',u:'°',g:'Engine',ok:[15,40],warn:[8,45],ctx:'cruise',what:'Spark timing before top dead centre.',fuel:'Low advance at cruise can mean knock retard (poor fuel, carbon): less efficiency, more fuel.'},
 stft1:{l:'Short-term fuel trim',pt:'Correção de curto prazo (STFT)',u:'%',g:'Mixture',ok:[-10,10],warn:[-20,20],ctx:'closed',what:'Fast correction from the O2 sensor to hold λ = 1. Positive = adding fuel (was lean), negative = removing fuel (was rich).',fuel:'Should flicker around 0.'},
 ltft1:{l:'Long-term fuel trim',pt:'Correção de longo prazo (LTFT)',u:'%',g:'Mixture',ok:[-7,7],warn:[-12,12],ctx:'closed',what:'Correction the ECU has learned and stored: a persistent mixture error.',fuel:'Strongly negative = something adds fuel the ECU did not ask for (leaking injector, high fuel pressure, purge stuck open, biased MAP/ECT). A classic no-code cause of high consumption.'},
 trim_total:{l:'Total fuel trim',pt:'Correção total',u:'%',g:'Mixture',derived:1,ok:[-10,10],warn:[-15,15],ctx:'closed',what:'STFT + LTFT, the total correction the ECU is applying.'},
 o2s1:{l:'O2 sensor B1S1 (upstream)',pt:'Sonda lambda pré-catalisador',u:'V',g:'Mixture',ok:[0.1,0.9],warn:[0.05,1],ctx:'closed',what:'Zirconia narrow-band sensor, a galvanic cell: ~0.1 V lean, ~0.9 V rich, ~0.45 V at stoichiometric. Should switch quickly.',fuel:'Stuck high = running rich; lazy switching makes mixture control sloppy.'},
 o2s2:{l:'O2 sensor B1S2 (downstream)',pt:'Sonda lambda pós-catalisador',u:'V',g:'Mixture',ok:[0.5,0.85],warn:[0.3,0.95],ctx:'closed',what:'After the catalyst. A healthy cat stores oxygen, so this sits steady around 0.6–0.8 V.',fuel:'If it switches like the upstream sensor, the catalyst is losing efficiency.'},
 lambda_cmd:{l:'Commanded lambda',pt:'Lambda comandado',u:'λ',g:'Mixture',ok:[0.97,1.03],warn:[0.9,1.08],ctx:'closed',what:'Air-fuel ratio the ECU targets, relative to stoichiometric.'},
 fuel_status:{l:'Fuel system status',pt:'Status do sistema de combustível',u:'code',g:'Mixture',what:'1 open loop (cold) · 2 closed loop (using O2 sensor) · 4 open loop (load/decel) · 8/16 fault.'},
 vbat:{l:'Module voltage',pt:'Tensão do módulo',u:'V',g:'Electrical',ok:[13.2,14.8],warn:[12.4,15.2],ctx:'running',what:'System voltage at the ECU; with the engine running the alternator is charging.',fuel:'Constant heavy charging loads the engine a little.'},
 fuel_rate:{l:'Fuel rate (ECU)',pt:'Vazão de combustível',u:'L/h',g:'Fuel',ok:[0.4,1],warn:[0.2,1.4],ctx:'warmidle',what:'Fuel flow reported by the ECU.'},
 fuel_rate_app:{l:'Fuel rate (Torque estimate)',pt:'Vazão de combustível (estimativa do Torque)',u:'L/h',g:'Fuel',what:'Computed by the Torque app from MAF/MAP and its own settings, not reported by the ECU.'},
 lambda_wb:{l:'Measured lambda (wideband)',pt:'Lambda medido (sonda banda larga)',u:'λ',g:'Mixture',ok:[0.97,1.03],warn:[0.92,1.08],ctx:'closed',what:'Actual air-fuel ratio relative to stoichiometric, from a wideband sensor: <1 rich, >1 lean.'},
 fuel_rate_est:{l:'Fuel rate (estimated)',pt:'Vazão de combustível (estimada)',u:'L/h',g:'Fuel',derived:1,ok:[0.4,1],warn:[0.2,1.4],ctx:'warmidle',what:'Air mass ÷ stoichiometric AFR of your fuel blend ÷ density.'},
 fuel_cum:{l:'Fuel used (cumulative)',pt:'Combustível consumido',u:'L',g:'Fuel',derived:1},
 kml_inst:{l:'Instant economy',pt:'Consumo instantâneo',u:'km/L',g:'Fuel',derived:1,what:'Speed ÷ fuel rate, capped at 40.'},
 l100:{l:'Economy (app, L/100km)',pt:'Consumo',u:'L/100km',g:'Fuel'},
 kml:{l:'Economy (app, km/L)',pt:'Consumo',u:'km/L',g:'Fuel'},
 ethanol:{l:'Ethanol content',pt:'Percentual de etanol',u:'%',g:'Fuel',what:'Ethanol content learned or measured by the ECU.'},
 fuel_level:{l:'Fuel level',pt:'Nível de combustível',u:'%',g:'Fuel'},
 purge:{l:'EVAP purge',pt:'Purga do cânister',u:'%',g:'Fuel'},
 cat_temp:{l:'Catalyst temp',pt:'Temp. do catalisador',u:'°C',g:'Temperatures',ok:[350,850],warn:[250,900],ctx:'warmed'},
 runtime:{l:'Run time',pt:'Tempo de funcionamento',u:'s',g:'Vehicle'},
 accel:{l:'Acceleration',pt:'Aceleração',u:'m/s²',g:'Vehicle',derived:1},
 grade:{l:'Road grade',pt:'Inclinação da via',u:'%',g:'Vehicle',what:'Slope of the road: positive uphill, negative downhill. Recorded by OBD Coach from the phone’s accelerometer, or computed from GPS altitude over ~150 m.'},
 ratio:{l:'Speed per 1000 rpm',pt:'km/h por 1000 rpm',u:'km/h',g:'Vehicle',derived:1,what:'Constant within each gear, used to detect the gear.'},
 lat:{l:'Latitude',pt:'Latitude',u:'°',g:'GPS',nostat:1},
 lon:{l:'Longitude',pt:'Longitude',u:'°',g:'GPS',nostat:1},
 alt:{l:'GPS altitude',pt:'Altitude (GPS)',u:'m',g:'GPS',what:'Height from the phone GPS. Often off by 10–20 m: read it as a trend.'},
 gps_speed:{l:'GPS speed',pt:'Velocidade (GPS)',u:'km/h',g:'GPS'},
 hdop:{l:'GPS precision (HDOP)',pt:'Precisão do GPS (HDOP)',u:'',g:'GPS',nostat:1},
 bearing:{l:'Heading',pt:'Rumo',u:'°',g:'GPS',nostat:1},
 gear:{l:'Gear (estimated)',pt:'Marcha (estimada)',u:'',g:'Vehicle',derived:1}
};
const GROUPS=['Engine','Mixture','Air','Temperatures','Fuel','Vehicle','Electrical','GPS','Other'];
const RULES=[
 ['lat',/^lat(itude)?$|latitude/i],
 ['lon',/^lon(g|gitude)?$|longitude/i],
 ['alt',/altitude|altitud/i],
 ['gps_speed',/gps speed|speed \(gps\)|velocidade gps/i],
 ['hdop',/dilution|hdop/i],
 ['bearing',/^bearing$|heading|rumo/i],
 ['grade',/road grade|inclina[cç][aã]o|^grade\b/i],
 ['fuel_status',/fuel\s*sys|status.*(combust|fuel)|sistema de combust|\bloop\b/i],
 ['kml',/kilomet(er|re)s? per lit|\bkpl\b/i],
 ['l100',/lit(er|re)s? per 100/i],
 ['stft1',/short.?term.*trim|trim.*short.?term|\bstft|curto prazo/i],
 ['ltft1',/long.?term.*trim|trim.*long.?term|\bltft|longo prazo/i],
 ['lambda_wb',/wide ?range equival|wide.?band.*(lambda|equival)/i],
 ['lambda_cmd',/equival|commanded.*(air|ratio|lambda)|lambda.*comand|raz[aã]o.*comand/i],
 ['o2s2',/(o2|oxyg|oxig|sonda|lambda).*(s(ensor)?\s*2|sensor\s*2|p[oó]s|post|down|b1s2)/i,(u,n)=>!/wide|current|corrente/i.test(n)],
 ['o2s1',/(\bo2|oxyg|oxig|sonda|lambda)/i,(u,n)=>!/ma\b|%|current|corrente|wide/i.test(u+' '+n)],
 ['cat_temp',/catal/i],
 ['ect',/coolant|arrefec|\bect\b|engine (coolant )?temp|temperatura do motor|[aá]gua/i],
 ['amb',/ambient|ambiente|outside|externa/i],
 ['iat',/intake air temp|\biat\b|temp.*admiss|temp.*\bar\b|air temp/i],
 ['baro',/barom|atmosf/i],
 ['pedal',/pedal|acelerador/i],
 ['tps_b',/throttle position b\b|absolute throttle.*\bb\b/i],
 ['tps_cmd',/commanded throttle|throttle actuator|borboleta comandada|atuador/i],
 ['tps_rel',/relative throttle|borboleta relativa/i],
 ['tps',/throttle|borboleta|\btps\b/i],
 ['map',/manifold|manfold|\bmap\b|coletor|boost/i],
 ['maf',/\bmaf\b|mass air|fluxo.*ar|vaz[aã]o.*ar|air ?flow/i],
 ['fuel_rate_app',/fuel flow rate/i,u=>/l\/h|lph|l\/hr/i.test(u)],
 ['fuel_rate',/fuel.*(rate|flow)|consumo|vaz[aã]o.*combust/i,u=>/l\/h|lph|l\/hr|^l\/m(in)?$/i.test(u)],
 ['l100',/consum|economy|fuel|econom/i,u=>/l\/100/i.test(u)],
 ['kml',/consum|economy|fuel|econom|km\/l/i,u=>/km\/l|mpg/i.test(u)],
 ['ethanol',/ethanol|etanol|alcohol|[aá]lcool/i],
 ['fuel_level',/fuel level|n[ií]vel.*combust|tank level/i],
 ['load_abs',/absolute load|carga absoluta|load.*absolute/i],
 ['load',/load|carga/i],
 ['timing',/timing|avan[cç]o|ignition|igni[cç][aã]o/i],
 ['vbat',/module voltage|control module|battery|bateria|tens[aã]o|voltage|volt/i],
 ['purge',/purge|purga/i],
 ['runtime',/run ?time|since (engine )?start|tempo.*(partida|funcionamento|motor)/i],
 ['speed',/speed|velocidade|\bvss\b/i,(u,n)=>!/engine|fan|gps|motor|ventoinha|rpm|average|m[eé]dia/i.test(n)],
 ['rpm',/rpm|rota[cç][aã]o|engine speed/i,(u,n)=>!/fan|ventoinha/i.test(n)]
];
const classify=(name,unit)=>{for(const [k,re,f] of RULES)if(re.test(name)&&(!f||f(unit||'',name)))return k;return null};
const BASE_NOTES='High fuel consumption, no fault codes (no MIL).';
const GENERIC={name:'New vehicle',make:'',model:'',year:'',engine:'',specs:'',cc:1000,cyl:4,ve:0.8,gears:[],final:null,tyre:'',tank:null,ref:{},eth:0,price:6.29,cal:1,realKml:null,odo:null,notes:BASE_NOTES,match:'',ranges:{rpm:[700,950]}};
const BUILTIN={};
const clone=o=>JSON.parse(JSON.stringify(o));
let GAR={};export function setGarage(g){GAR=g||{}}export function getGarage(){return GAR}
const vlist=()=>Object.values(GAR).sort((a,b)=>(b.builtin?1:0)-(a.builtin?1:0)||String(a.name).localeCompare(String(b.name)));
const vehOf=S=>GAR[S?.vid]||vlist()[0];
function pickVehicle(fname){const f=String(fname).toLowerCase();for(const v of vlist()){const keys=String(v.match||'').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean);if(keys.some(k=>f.includes(k)))return v.id}const last=ls.get('obdlab.lastVid',null);return GAR[last]?last:vlist()[0].id}
const tyreD=t=>{const m=String(t||'').match(/(\d{3})\s*\/\s*(\d{2})\s*Z?R?\s*(\d{2})/i);return m?(+m[3]*25.4+2*m[1]*m[2]/100)/1000:NaN};
const gearSpeeds=P=>{const D=tyreD(P.tyre);if(!(Array.isArray(P.gears)&&P.gears.length&&P.final>0&&D>0))return null;return P.gears.map(r=>1000/(r*P.final)*Math.PI*D*60/1000)};
const fuelProps=p=>blend(p.eth||0,GASETH);
const ethLabel=e=>e==0?`Gasolina C (E${GASETH} pump gasoline)`:e==100?'Etanol hidratado (E100)':`${100-e}% gasolina C + ${e}% etanol`;

/* ---------- parsing ---------- */
const UNIT_RE=/^(rpm|km\/h|kmh|mph|%|°c|°f|ºc|ºf|c|f|deg ?c|deg ?f|kpa|psi|bar|inhg|v|mv|ma|a|g\/s|kg\/h|lb\/min|m\/s|meters\/second|l\/h|l\/hr|l\/m|l\/min|cc\/min|pa|g\/km|:1|l\/100 ?km|km\/l|kpl|mpg|s|ms|sec|min|°|º|deg|λ|lambda|ratio|nm|kw|hp|cv|m|km|ft|l|gal|count|code|hz)$/i;
function splitName(h){h=String(h).trim();let m=h.match(/^(.*?)\s*[\(\[]([^()\[\]]*)[\)\]]\s*$/);if(m&&UNIT_RE.test(m[2].trim()))return{n:m[1].trim()||h,u:m[2].trim()};return{n:h,u:''}}
function num(s){if(typeof s==='number')return s;s=String(s??'').trim().replace(/^"|"$/g,'');if(!s)return NaN;
 if(/^[-+]?\d{1,3}(\.\d{3})+,\d+$/.test(s))s=s.replace(/\./g,'').replace(',','.');else if(/^[-+]?\d*,\d+$/.test(s))s=s.replace(',','.');
 return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)?parseFloat(s):NaN}
function statusCode(s){s=String(s).toLowerCase();if(/closed|fechad|\bcl\b/.test(s))return /fault|falha|problem/.test(s)?16:2;if(/open|abert|\bol\b/.test(s))return /load|decel|carga|desacel/.test(s)?4:/fault|falha|problem/.test(s)?8:1;return NaN}
function timeParser(){let last=null,day=0;return s=>{const v=num(s);if(isFinite(v))return v>1e11?v/1000:v;
 const m=String(s).match(/(\d{1,2}):(\d{2}):(\d{2}(?:[.,]\d+)?)/);if(!m)return NaN;let t=(+m[1])*3600+(+m[2])*60+parseFloat(m[3].replace(',','.'));
 if(last!=null&&t+day<last-43200)day+=86400;t+=day;last=t;return t}}
function csvRows(text){text=text.replace(/^\uFEFF/,'');const head=text.slice(0,20000).split(/\r?\n/).slice(0,8).join('\n');
 const cnt=d=>{let n=0,q=false;for(const c of head){if(c==='"')q=!q;else if(c===d&&!q)n++}return n};const d=[';','\t',',','|'].map(x=>[x,cnt(x)]).sort((a,b)=>b[1]-a[1])[0][0];
 const rows=[];let row=[],f='',q=false;for(let i=0;i<text.length;i++){const c=text[i];
  if(q){if(c==='"'){if(text[i+1]==='"'){f+='"';i++}else q=false}else f+=c}
  else if(c==='"')q=true;else if(c===d){row.push(f);f=''}else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(f);f='';if(row.some(x=>x.trim()!==''))rows.push(row);row=[]}else f+=c}
 row.push(f);if(row.some(x=>x.trim()!==''))rows.push(row);return rows}
const isHeadRow=r=>{const cs=r.map(c=>String(c).trim()).filter(Boolean);if(cs.length<3)return false;let n=0;for(const c of cs)if(c==='-'||c==='\\-'||isFinite(num(c)))n++;return n/cs.length<0.2&&cs.filter(c=>/[a-z]/i.test(c)).length>=cs.length*0.6};
function parseText(text){
 const rows=csvRows(text);if(!rows.length)throw new Error('The file is empty.');
 let H=[];rows.forEach((r,i)=>{if(isHeadRow(r))H.push(i)});if(!H.length)H=[0];const Hs=new Set(H);
 const head=rows[H[0]].map(s=>String(s).trim()),lc=head.map(s=>s.toLowerCase().replace(/["']/g,'').trim());
 const iP=lc.findIndex(s=>/^(pid|name|sensor|parameter|par[aâ]metro|nome|sensor name|pid name)$/.test(s)),iV=lc.findIndex(s=>/^(value|valor)$/.test(s));
 if(iP>=0&&iV>=0){const body=rows.filter((_,i)=>i>H[0]&&!Hs.has(i));
  const iT=lc.findIndex(s=>/^(seconds|secs?|time|tempo|segundos|timestamp|t|time ?\(s\)|elapsed)$/.test(s)),iU=lc.findIndex(s=>/^(units?|unidades?)$/.test(s));
  const tp=timeParser(),M=new Map();let idx=0;
  for(const r of body){if(r.length<=Math.max(iP,iV))continue;const name=String(r[iP]).trim();if(!name)continue;
   const t=iT>=0?tp(r[iT]):idx++;if(!isFinite(t))continue;let v=num(r[iV]);if(!isFinite(v))v=statusCode(r[iV]);if(!isFinite(v))continue;
   let e=M.get(name);if(!e){e={raw:name,unit:iU>=0?String(r[iU]??'').trim():'',t:[],v:[]};M.set(name,e)}e.t.push(t);e.v.push(v)}
  return{format:'Long format (one row per reading — Car Scanner style)',sigs:[...M.values()]}}
 // wide format: Torque may write the header again (or only) mid-file whenever the PID list or the adapter connection changes
 const spec={};for(const hi of H){const hd=rows[hi].map(x=>String(x).trim()),l=hd.map(x=>x.toLowerCase());
  const cand=l.map((x,i)=>[x,i]).filter(([x])=>/(^|\b)(seconds|secs|time|tempo|timestamp|elapsed|device time|gps time|hora|segundos)\b/.test(x)).sort((a,b)=>(/gps/.test(a[0])?1:0)-(/gps/.test(b[0])?1:0));
  let iT=-1;for(const [,c] of cand){const tq=timeParser(),smp=rows.slice(hi+1,hi+40).filter(r=>!isHeadRow(r)).map(r=>tq(r[c]));if(smp.length&&smp.filter(isFinite).length>=smp.length*0.8){iT=c;break}}
  if(iT<0&&cand.length)iT=cand[0][1];spec[hi]={hd,iT,cols:hd.map(x=>x&&!/^(gps time|device time|time|timestamp|date|data)$/i.test(x)?splitName(x):null)}}
 const tp=timeParser(),M=new Map();let k=0,cur=null,pre=0;
 rows.forEach((r,ri)=>{if(Hs.has(ri)){cur=ri;return}const S=spec[cur??H[0]];if(cur==null)pre++;if(ri===H[0]&&H[0]===0&&!isHeadRow(r))return;
  const t=S.iT>=0?tp(r[S.iT]):k++;if(!isFinite(t))return;const n=Math.min(r.length,S.hd.length);
  for(let c=0;c<n;c++){const col=S.cols[c];if(!col||c===S.iT)continue;const raw=r[c];let x=num(raw);if(!isFinite(x)){const q=String(raw??'').trim();if(q&&q!=='-'&&q!=='\\-')x=statusCode(q)}if(!isFinite(x))continue;
   const key=col.n+'\u0000'+col.u;let e=M.get(key);if(!e){e={raw:col.n,unit:col.u,t:[],v:[]};M.set(key,e)}e.t.push(t);e.v.push(x)}});
 const sigs=[...M.values()].filter(e=>e.v.length>=3);
 const noTime=Object.values(spec).every(x=>x.iT<0);let format=noTime?'Wide format, no time column found (assumed 1 row per second)':'Wide format (one column per PID — Torque style)';
 if(H.length>1)format+=` · header found ${H.length}× in the file (adapter reconnects), merged`;if(pre>0&&H[0]>0)format+=` · ${pre} rows before the first header read with it`;
 return{format,sigs}}
function normUnit(u,v,k){const L=(u||'').toLowerCase().replace('º','°').trim();const map=f=>{for(let i=0;i<v.length;i++)v[i]=f(v[i])};
 if(/^(°f|f|deg ?f|fahrenheit)$/.test(L)){map(x=>(x-32)*5/9);return'°C'}
 if(/^(°c|c|deg ?c)$/.test(L))return'°C';
 if(L==='mph'){map(x=>x*1.609344);return'km/h'}if(L==='m/s'||L==='meters/second'){map(x=>x*3.6);return'km/h'}if(L==='psi'){map(x=>x*6.894757);return'kPa'}if(L==='inhg'){map(x=>x*3.38639);return'kPa'}
 if(L==='bar'&&/map|baro/.test(k||'')){map(x=>x*100);return'kPa'}if(L==='mv'&&/o2/.test(k||'')){map(x=>x/1000);return'V'}
 if(L==='lb/min'){map(x=>x*7.5599);return'g/s'}if((L==='l/m'||L==='l/min')&&k==='fuel_rate'){map(x=>x*60);return'L/h'}if(L==='kg/h'&&k==='maf'){map(x=>x/3.6);return'g/s'}if(L==='mpg'){map(x=>x*0.425144);return'km/L'}if(L==='kpl')return'km/L';
 return u||(CAT[k]?.u||'')}

/* ---------- session model ---------- */
const R2=Math.PI/180;
let SESS=[];export function setSessions(s){SESS=s||[]}export function getSessions(){return SESS}
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,6);
const safeKey=s=>String(s).toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'').slice(0,40)||'sig';
function makeSession(name,format,raw,opt={}){
 const vid=opt.vid&&GAR[opt.vid]?opt.vid:pickVehicle(name);
 const S={id:uid(),created:Date.now(),name,format,raw,map:{},vid,eth:opt.eth??GAR[vid].eth??0,ethSrc:opt.ethSrc||'car',synthetic:!!opt.synthetic,chat:[]};
 const used=new Set();raw.forEach(r=>{let k=opt.map?.[r.raw]||classify(r.raw,r.unit)||'x_'+safeKey(r.raw);let kk=k,i=2;while(used.has(kk))kk=k+'_'+(i++);used.add(kk);S.map[r.raw]=kk});
 if(opt.start)S.created=opt.start;
 ethFromEcu(S,false);chooseBlend(S);
 rebuild(S);return S}
// Fuel in the tank for a log, unless the owner set it for this log: the ECU's ethanol reading only for a car marked as
// reporting it reliably (many flex ECUs send a stale or fixed PID 52), else the fill-up log, else the car's usual fuel.
function chooseBlend(S){if(S.ethSrc==='user')return;const V=GAR[S.vid]||{};
 if(V.trustEcuEth&&S.ethEcu!=null){S.eth=ecuToEth(S.ethEcu,GASETH);S.ethSrc='ecu';return}
 const tb=tankBlend(FILLS[S.vid],S.created,V.tank);if(tb!=null){S.eth=tb;S.ethSrc='fillups';return}
 S.eth=V.eth??0;S.ethSrc='car'}
// after the start time, car or fill-ups changed: pick the blend again and rebuild only if it moved
function reblend(S){if(!S||S.synthetic)return false;const e=S.eth;chooseBlend(S);if(S.eth!==e){rebuild(S);return true}return false}
function ethFromEcu(S,apply){const er=S.raw.find(r=>(S.map[r.raw]||'').replace(/_\d+$/,'')==='ethanol');S.ethEcu=null;if(!er)return;const v=er.v.filter(x=>isFinite(x)&&x>=0&&x<=100).sort((a,b)=>a-b);if(v.length<3)return;const m=v[v.length>>1];S.ethEcu=m;S.ethEcuConst=v[0]===v[v.length-1];S.ethEcuN=v.length;if(apply){S.eth=ecuToEth(m,GASETH);S.ethSrc='ecu'}}
const ethText=S=>ethLabel(S.eth??0)+({fillups:' · from your fill-ups',car:' · the car’s usual fuel',ecu:' · from the ECU reading',user:' · set for this log'}[S.ethSrc]||'')+(S.ethEcu!=null?` · the ECU reports ${fmt(S.ethEcu,0)} % ethanol${GAR[S.vid]?.trustEcuEth?'':' (not used)'}`:'');
const ecuEthSlider=m=>ecuToEth(m,GASETH);
function rebuild(S){
 const V=vehOf(S);S.vid=V.id;S.profile={...clone(GENERIC),...V,eth:S.eth??V.eth??0,idle:(V.ranges&&V.ranges.rpm)||[700,950],ref:V.ref||{}};
 const sig={};let t0=Infinity,t1=-Infinity;
 S.raw.forEach(r=>{const k=S.map[r.raw];if(!k||k==='ignore')return;let idx=r.t.map((_,i)=>i);if(r.t.some((x,i)=>i&&x<r.t[i-1]))idx.sort((a,b)=>r.t[a]-r.t[b]);
  const t=Float64Array.from(idx.map(i=>r.t[i])),v=Float64Array.from(idx.map(i=>r.v[i]));const base=k.replace(/_\d+$/,'');const unit=normUnit(r.unit,v,base);
  sig[k]={k,base,raw:r.raw,u:unit,t,v};t0=Math.min(t0,t[0]);t1=Math.max(t1,t[t.length-1])});
 for(const k in sig)for(let i=0;i<sig[k].t.length;i++)sig[k].t[i]-=t0;
 S.signals=sig;S.duration=isFinite(t1-t0)?t1-t0:0;
 const ref=sig.rpm||sig.speed||Object.values(sig)[0];const dts=[];if(ref)for(let i=1;i<ref.t.length;i++)dts.push(ref.t[i]-ref.t[i-1]);dts.sort((a,b)=>a-b);S.rate=dts.length?dts[dts.length>>1]:NaN;
 S.dt=S.duration>7200?2:S.duration>2400?1:0.5;fixBaro(S);buildGrid(S);fixMapScale(S);derive(S);computeMasks(S);S.nSig=Object.keys(sig).length;fuel(S);gears(S);S.checks=runChecks(S)}
// barometric 0 kPa means "not really supported" on some ECUs: drop it instead of plotting a dead line
function fixBaro(S){const b=S.signals.baro;if(!b)return;let ok=0;for(let i=0;i<b.v.length;i++){if(b.v[i]<=1)b.v[i]=NaN;else ok++}if(!ok)delete S.signals.baro}
// Some ECUs send manifold pressure in scaled units (the factor lives in PID 4F, which many apps never read).
// A warm idle is ~25–40 kPa on any running engine, so a median under 15 kPa means the log needs rescaling.
function fixMapScale(S){const G=S.grid;S.mapFix=null;if(!G.map||!G.rpm||!G.speed)return;const v=[];
 for(let i=0;i<G.t.length;i++)if(G.speed[i]<1&&G.rpm[i]>500&&G.rpm[i]<1100&&(!G.ect||G.ect[i]>60)&&isFinite(G.map[i]))v.push(G.map[i]);
 if(v.length<10)return;v.sort((a,b)=>a-b);const m=v[v.length>>1];if(!(m>0&&m<15))return;const k=+(S.profile?.mapScale>1?S.profile.mapScale:28/m).toFixed(2);
 for(let i=0;i<G.map.length;i++)G.map[i]*=k;const sg=S.signals.map;if(sg)for(let i=0;i<sg.v.length;i++)sg.v[i]*=k;S.mapFix={k,m}}
function resample(sig,grid,maxGap,step){const out=new Float64Array(grid.length).fill(NaN),t=sig.t,v=sig.v,n=t.length;if(!n)return out;let j=0;
 for(let i=0;i<grid.length;i++){const g=grid[i];if(g<t[0]){if(t[0]-g<=maxGap/2)out[i]=v[0];continue}if(g>t[n-1]){if(g-t[n-1]<=maxGap/2)out[i]=v[n-1];continue}
  while(j<n-1&&t[j+1]<=g)j++;if(j>=n-1){out[i]=v[n-1];continue}const a=t[j],b=t[j+1];
  if(b-a>maxGap){if(g-a<=maxGap/2)out[i]=v[j];else if(b-g<=maxGap/2)out[i]=v[j+1];continue}out[i]=step?v[j]:v[j]+(v[j+1]-v[j])*(g-a)/(b-a)}return out}
function buildGrid(S){const n=Math.max(2,Math.floor(S.duration/S.dt)+1),t=new Float64Array(n);for(let i=0;i<n;i++)t[i]=i*S.dt;const G={t};
 for(const k in S.signals){const s=S.signals[k];G[k]=resample(s,t,8,s.base==='fuel_status'||s.base==='gear')}S.grid=G}
function addDerived(S,k,arr){S.grid[k]=arr;S.signals[k]={k,base:k,raw:'(computed)',u:CAT[k]?.u||'',t:S.grid.t,v:arr,derived:1}}
function derive(S){const G=S.grid,n=G.t.length,P=S.profile;
 if(G.stft1&&G.ltft1){const a=new Float64Array(n);for(let i=0;i<n;i++)a[i]=G.stft1[i]+G.ltft1[i];addDerived(S,'trim_total',a)}
 if(!G.maf&&G.load_abs&&G.rpm){const a=new Float64Array(n);for(let i=0;i<n;i++)a[i]=airFromAbsLoad(G.load_abs[i],G.rpm[i],P.cc);addDerived(S,'maf_ecu',a)}
 if(!G.maf&&G.map&&G.rpm){const a=new Float64Array(n);for(let i=0;i<n;i++)a[i]=airSpeedDensity(G.map[i],G.iat?.[i],G.rpm[i],P.cc,P.ve);addDerived(S,'maf_est',a)}
 if(G.speed){const a=new Float64Array(n).fill(NaN),w=Math.max(1,Math.round(1.5/S.dt));for(let i=w;i<n-w;i++)a[i]=(G.speed[i+w]-G.speed[i-w])/3.6/(2*w*S.dt);addDerived(S,'accel',a)}
 if(G.speed&&G.rpm){const a=new Float64Array(n).fill(NaN);for(let i=0;i<n;i++)if(G.speed[i]>8&&G.rpm[i]>900)a[i]=G.speed[i]/G.rpm[i]*1000;addDerived(S,'ratio',a)}
 if(!G.grade&&G.alt&&G.speed){const d=new Float64Array(n);for(let i=1;i<n;i++)d[i]=d[i-1]+(isFinite(G.speed[i])?G.speed[i]:0)/3.6*S.dt;
  const w=Math.max(1,Math.round(2.5/S.dt)),al=new Float64Array(n).fill(NaN);for(let i=0;i<n;i++){let s2=0,c=0;for(let j=Math.max(0,i-w);j<=Math.min(n-1,i+w);j++)if(isFinite(G.alt[j])){s2+=G.alt[j];c++}if(c)al[i]=s2/c}
  const a=new Float64Array(n).fill(NaN);let j=0,k=0;for(let i=0;i<n;i++){if(!(G.speed[i]>5))continue;while(j<i&&d[i]-d[j+1]>=75)j++;while(k<n-1&&d[k]-d[i]<75)k++;const L=d[k]-d[j];if(L>=100&&isFinite(al[k])&&isFinite(al[j]))a[i]=clamp((al[k]-al[j])/L*100,-20,20)}
  if(a.some(isFinite))addDerived(S,'grade',a)}}
function computeMasks(S){const G=S.grid,n=G.t.length,M={};const mk=()=>new Uint8Array(n);['all','running','warm','warmed','warmidle','idle','cruise','decel','closed','cold'].forEach(k=>M[k]=mk());
 const rpm=G.rpm,spd=G.speed,ect=G.ect,tp=G.tps||G.tps_rel||G.pedal,fs=G.fuel_status,acc=G.accel,load=G.load;
 let tIdle=NaN;if(tp){const v=[];for(let i=0;i<n;i++)if(isFinite(tp[i])&&(!rpm||rpm[i]>400))v.push(tp[i]);v.sort((a,b)=>a-b);tIdle=v.length?v[Math.floor(v.length*0.03)]:NaN}S.tpsIdle=tIdle;
 for(let i=0;i<n;i++){M.all[i]=1;const run=rpm?rpm[i]>400:true;M.running[i]=run?1:0;
  const warm=ect?(ect[i]>=75):G.t[i]>600;M.warm[i]=warm&&run?1:0;M.cold[i]=run&&!warm?1:0;M.warmed[i]=M.warm[i];
  const stop=spd?spd[i]<2:(rpm?rpm[i]<1100:false);M.idle[i]=run&&stop?1:0;M.warmidle[i]=M.idle[i]&&warm?1:0;
  let dec=false;if(run&&rpm&&rpm[i]>1300&&(!spd||spd[i]>15)){if(tp&&isFinite(tIdle))dec=tp[i]<=tIdle+1.5;else if(acc)dec=acc[i]<-0.4&&(!load||load[i]<25)}M.decel[i]=dec?1:0;
  M.cruise[i]=warm&&run&&spd&&spd[i]>40&&acc&&Math.abs(acc[i])<0.35?1:0;
  M.closed[i]=fs?(fs[i]===2&&run?1:0):(warm&&run&&!dec&&(!rpm||rpm[i]<4200)?1:0)}
 S.masks=M}
function fuel(S){const G=S.grid,M=S.masks,P=S.profile,n=G.t.length,dt=S.dt,fp=fuelProps(P),F={},cal=P.cal>0?P.cal:1;
 // air source, best first: MAF sensor > the ECU's own air mass (absolute load) > speed-density with an assumed VE
 const airK=G.maf?'maf':G.maf_ecu?'maf_ecu':G.maf_est?'maf_est':null,air=airK?G[airK]:null,hasTrim=!!(G.stft1||G.ltft1),hasLam=!!G.lambda_cmd;
 let rate=null;F.cal=cal;
 if(G.fuel_rate){rate=Float64Array.from(G.fuel_rate,x=>x*cal);F.method='ecu';F.src='fuel rate reported by the ECU (PID 5E)';F.conf='high'}
 else if(air){rate=new Float64Array(n);let cut=0,dec=0;for(let i=0;i<n;i++){if(!M.running[i]||!isFinite(air[i])){rate[i]=0;continue}
   if(M.decel[i]){dec++;const o=G.o2s1?.[i];if(G.fuel_status?.[i]===4||(isFinite(o)?o<0.3:G.rpm[i]>1400)){rate[i]=0;cut++;continue}}   // fuel cut: status 4, a lean front O2, or (no O2 logged) above ~1400 rpm
   rate[i]=air[i]*trimFactor(G.stft1?.[i],G.ltft1?.[i])/(fp.afr*lambdaOr1(G.lambda_cmd?.[i]))*3600/fp.dens*cal}
  F.method=airK;F.trims=hasTrim;F.lambda=hasLam;
  F.src={maf:'MAF sensor',maf_ecu:'the ECU\u2019s air mass from absolute load (PID 43)',maf_est:'speed-density (MAP, IAT, rpm, assumed VE '+P.ve+')'}[airK]+(hasTrim?' \u00d7 (1 + fuel trims)':'')+' \u00f7 (stoichiometric AFR'+(hasLam?' \u00d7 commanded \u03bb':'')+')';
  F.conf=cal!==1?'high (calibrated with your fill-ups)':airK==='maf_est'?'low until calibrated with fill-ups':'medium until calibrated with fill-ups';F.cutShare=dec?cut/dec:null}
 if(G.fuel_rate_app){let a=0;for(let i=0;i<n;i++)if(isFinite(G.fuel_rate_app[i]))a+=G.fuel_rate_app[i]*dt/3600;F.appL=a}
 F.ok=!!rate&&!!G.speed;if(!rate){S.fuel=F;return}
 if(!G.fuel_rate)addDerived(S,'fuel_rate_est',rate);
 const cum=new Float64Array(n),kml=new Float64Array(n).fill(NaN);let L=0,km=0,idleL=0,idleT=0,runT=0;const bands=[['Idle (stopped)',-1,2],['0–30 km/h',2,30],['30–60 km/h',30,60],['60–90 km/h',60,90],['90+ km/h',90,999]].map(([l,a,b])=>({l,a,b,L:0,km:0,t:0}));
 for(let i=0;i<n;i++){const r=isFinite(rate[i])?rate[i]:0,v=G.speed&&isFinite(G.speed[i])?G.speed[i]:0;L+=r*dt/3600;km+=v*dt/3600;cum[i]=L;if(M.running[i]){runT+=dt;if(M.idle[i]){idleL+=r*dt/3600;idleT+=dt}
  const b=bands.find(b=>v>=b.a&&v<b.b)||bands[0];b.L+=r*dt/3600;b.km+=v*dt/3600;b.t+=dt}}
 const w=Math.max(1,Math.round(10/dt));let sr=0,sv=0;for(let i=0;i<n;i++){sr+=isFinite(rate[i])?rate[i]:0;sv+=G.speed&&isFinite(G.speed[i])?G.speed[i]:0;if(i>=w){sr-=isFinite(rate[i-w])?rate[i-w]:0;sv-=G.speed&&isFinite(G.speed[i-w])?G.speed[i-w]:0}if(i>=w&&sv/w>3)kml[i]=Math.min(40,(sv/w)/Math.max(sr/w,0.05))}
 addDerived(S,'fuel_cum',cum);if(G.speed)addDerived(S,'kml_inst',kml);
 const price=blendPrice(PRICES,P.eth);
 Object.assign(F,{L,Lraw:L/cal,km,kml:L>0.02?km/L:NaN,l100:km>0.2?L/km*100:NaN,idleL,idleT,runT,bands,price,cost:isFinite(price)?L*price:NaN});
 let hw=0;if(G.speed)for(let i=0;i<n;i++)if(G.speed[i]>70)hw+=G.speed[i]*dt/3600;F.hwShare=km>0?hw/km:0;
 const R=P.ref||{},x=fp.x,mix=(g,e)=>g&&e?1/((1-x)/g+x/e):(x===0?g:x===1?e:null);const rc=mix(R.cg,R.ce),rh=mix(R.hg,R.he);
 F.refKml=rc&&rh?1/((1-F.hwShare)/rc+F.hwShare/rh):(rc||rh||null);S.fuel=F}
function gears(S){const G=S.grid,M=S.masks,n=G.t.length;S.gearInfo=null;S.gearKnown=false;if(!G.ratio)return;const known=gearSpeeds(S.profile)||(S.profile.kmh1000?.length>=3?S.profile.kmh1000:null);let peaks;
 if(known)peaks=known.map(r=>({r}));else{const bw=0.4,H=new Array(200).fill(0);let tot=0;
  for(let i=0;i<n;i++){const r=G.ratio[i];if(isFinite(r)&&!M.decel[i]&&(!G.accel||Math.abs(G.accel[i])<1.2)){const b=Math.floor(r/bw);if(b>=0&&b<200){H[b]++;tot++}}}
  if(tot<60)return;const sm=H.map((_,i)=>(H[i-1]||0)+2*H[i]+(H[i+1]||0));const pk=[];for(let i=1;i<199;i++)if(sm[i]>=sm[i-1]&&sm[i]>sm[i+1]&&sm[i]>tot*0.025)pk.push({r:(i+0.5)*bw,c:sm[i]});
  peaks=pk.sort((a,b)=>b.c-a.c).slice(0,6).sort((a,b)=>a.r-b.r).filter((p,i,a)=>!i||p.r/a[i-1].r>1.15)}
 if(!peaks.length)return;const tol=known?0.07:0.09,fr=G.fuel_rate||G.fuel_rate_est;
 const g=new Float64Array(n).fill(NaN),st=peaks.map((p,j)=>({gear:j+1,r:p.r,meas:0,t:0,rpm:0,load:0,L:0,km:0}));
 for(let i=0;i<n;i++){const r=G.ratio[i];if(!isFinite(r))continue;let best=-1,bd=1;peaks.forEach((p,j)=>{const d=Math.abs(r/p.r-1);if(d<bd){bd=d;best=j}});if(bd<tol){g[i]=best+1;const s=st[best];s.t+=S.dt;s.meas+=r*S.dt;s.rpm+=G.rpm[i]*S.dt;if(G.load)s.load+=(G.load[i]||0)*S.dt;if(fr)s.L+=(fr[i]||0)*S.dt/3600;s.km+=G.speed[i]*S.dt/3600}}
 addDerived(S,'gear',g);S.gearKnown=!!known;S.gearInfo=st.map(s=>({...s,meas:s.t?s.meas/s.t:NaN,rpm:s.t?s.rpm/s.t:NaN,load:s.t&&G.load?s.load/s.t:NaN,kml:s.L>0.005?s.km/s.L:NaN}))}

/* ---------- statistics ---------- */
function stat(a,m,i0=0,i1){if(!a)return null;i1=i1??a.length;const v=[];for(let i=i0;i<i1;i++)if((!m||m[i])&&isFinite(a[i]))v.push(a[i]);const n=v.length;if(!n)return{n:0};
 let s=0;for(const x of v)s+=x;const mean=s/n;let q=0;for(const x of v)q+=(x-mean)**2;v.sort((a,b)=>a-b);const p=f=>v[Math.min(n-1,Math.floor(f*n))];
 return{n,mean,std:Math.sqrt(q/n),min:v[0],max:v[n-1],p5:p(0.05),p50:p(0.5),p95:p(0.95)}}
const refFor=(k,S)=>{const b=k.replace(/_\d+$/,''),c=CAT[b];if(!c||!c.ok)return null;const o=S?.profile?.ranges?.[b];if(Array.isArray(o)&&isFinite(o[0])&&isFinite(o[1])&&o[1]>o[0]){const w=(o[1]-o[0])*0.35;return{...c,ok:o,warn:[+(o[0]-w).toFixed(3),+(o[1]+w).toFixed(3)],custom:1}}return c};
const judge=(k,s,S)=>{const c=refFor(k,S);if(!c||!s||!s.n)return'na';const m=s.mean;return m>=c.ok[0]&&m<=c.ok[1]?'ok':m>=c.warn[0]&&m<=c.warn[1]?'warn':'bad'};
let cur=null;const setCurrent=S=>{cur=S};
const lab=k=>{const c=CAT[k]||CAT[k.replace(/_\d+$/,'')];if(!c)return cur?.signals[k]?.raw||k;return CAT[k]?c.l:c.l+' ('+(cur?.signals[k]?.raw||k)+')'};
const unitOf=(k,S=cur)=>S?.signals[k]?.u??CAT[k]?.u??'';
function inRange(a,m,ok){let n=0,c=0;for(let i=0;i<a.length;i++)if(m[i]&&isFinite(a[i])){n++;if(a[i]>=ok[0]&&a[i]<=ok[1])c++}return n?c/n:NaN}

/* ---------- automatic checks ---------- */
function crossings(S,key,mask){const s=S.signals[key];if(!s)return null;const dt=S.dt;let cr=0,time=0,lo=9,hi=-9;
 for(let i=1;i<s.t.length;i++){const gi=Math.round(s.t[i]/dt);if(!mask[gi]||!mask[Math.round(s.t[i-1]/dt)])continue;const d=s.t[i]-s.t[i-1];if(d>2)continue;time+=d;lo=Math.min(lo,s.v[i]);hi=Math.max(hi,s.v[i]);if((s.v[i]-0.45)*(s.v[i-1]-0.45)<0)cr++}
 const dts=[];for(let i=1;i<Math.min(s.t.length,400);i++)dts.push(s.t[i]-s.t[i-1]);dts.sort((a,b)=>a-b);
 return{cr,time,per10:time>20?cr/time*10:NaN,lo,hi,dt:dts[dts.length>>1]}}
function runChecks(S){const G=S.grid,M=S.masks,F=S.fuel||{},P=S.profile,C=[],n=G.t.length,dur=S.duration/60,dt=S.dt;
 const add=o=>C.push(o),has=k=>!!G[k];
 const obd=['rpm','speed','ect','iat','map','maf','tps','load','stft1','ltft1','o2s1','timing','vbat','fuel_rate'].some(has);
 if(!obd){add({g:'Data',s:'bad',t:'No engine data in this log: only phone GPS / motion sensors were recorded',v:`${fmt(dur,1)} min`,d:'The OBD adapter was not connected (or not responding) while Torque recorded this file, so there is nothing from the engine to analyse. In Torque, wait until the adapter and ECU icons stop flashing before you start driving, or start a new log after it connects.'});return C}
 if(S.ethEcu!=null){const exp=ecuForEth(S.eth??0,GASETH);if(Math.abs(S.ethEcu-exp)>20)add({g:'Fuel',s:'warn',t:`ECU ethanol reading (${fmt(S.ethEcu,0)} %) doesn't match the fuel you set (${ethLabel(S.eth??0)})`,v:S.ethEcuConst?`constant in all ${S.ethEcuN} samples`:`median ${fmt(S.ethEcu,0)} %`,d:`On most Brazilian flex cars there is no physical ethanol sensor: this PID reports what the ECU believes is in the tank. ${S.ethEcuConst?`It reads exactly ${fmt(S.ethEcu,0)} % in every sample, which is worth questioning. `:''}Compare it with the fuel trims: they show whether the fuel the ECU actually injects matches what is in the tank. The fuel estimates here use the fuel you set in Logs, not this reading.`})}
 const want=['rpm','speed','ect','iat','map','tps','load','stft1','ltft1','o2s1','o2s2','timing','fuel_status'];
 const miss=want.filter(k=>!has(k)&&!(k==='map'&&has('maf')));
 add({g:'Data',s:miss.length>5?'warn':'ok',t:miss.length?`${miss.length} useful PIDs missing from this log`:'All the key PIDs were recorded',v:`${S.nSig||Object.keys(S.signals).length} signals · ${fmt(dur,1)} min`,d:(miss.length?`Missing: <b>${miss.map(k=>esc(CAT[k].l)).join(', ')}</b>. Add them in your OBD app for a sharper diagnosis. `:'')+`Typical spacing between readings: ${fmt(S.rate,2)} s. Fewer PIDs per log means faster sampling.`});
 // warm-up
 if(has('ect')){const e=G.ect;let f=-1,tw=null;for(let i=0;i<n;i++)if(isFinite(e[i])){if(f<0)f=i;if(e[i]>=80){tw=G.t[i];break}}
  const half=Math.floor(n/2),L=stat(e,M.running,half),mx=stat(e,M.running).max,e0=f>=0?e[f]:NaN;
  if(mx>110)add({g:'Cooling',s:'bad',t:`Engine overheating: coolant peaked at ${fmt(mx,0)} °C`,v:`peak ${fmt(mx,0)} °C`,d:'Check coolant level, radiator fan operation and the radiator cap. Stop driving if it happens again.'});
  else if(dur<8&&!(mx>=80))add({g:'Cooling',s:'na',t:'Log too short to judge warm-up',v:`max ${fmt(mx,0)} °C`,d:'Record at least 15–20 minutes from a cold start.'});
  else if(L&&L.n&&L.p50<80)add({g:'Cooling',s:'bad',t:`Engine runs cold: median ${fmt(L.p50,0)} °C in the second half of the drive`,v:`median ${fmt(L.p50,0)} °C`,d:`A warm engine should sit at about 85–105 °C. Staying below 80 °C keeps the ECU in warm-up enrichment, which <b>raises consumption without setting a code</b>. Most likely: <b>thermostat stuck open</b> (válvula termostática). Less likely: ECT sensor reading low (then the gauge on the dash would look normal while this PID reads low). <b>Next test:</b> after 15 min of driving, feel the upper radiator hose: hot and pressurised means the thermostat opened; also compare this PID with an IR thermometer on the thermostat housing.`});
  else if(L&&L.n&&L.p50<85)add({g:'Cooling',s:'warn',t:`Coolant a little low after warm-up: median ${fmt(L.p50,0)} °C`,v:`median ${fmt(L.p50,0)} °C`,d:'Borderline. Watch it on the highway: if it drops further at steady 80–100 km/h, the thermostat is probably opening early or stuck partly open.'});
  else if(tw!=null&&e0<50&&tw/60>12)add({g:'Cooling',s:'warn',t:`Slow warm-up: ${fmt(tw/60,1)} min to reach 80 °C`,v:`${fmt(tw/60,1)} min`,d:'A small engine usually reaches 80 °C in 5–10 min of driving. Longer warm-up = more time in enrichment.'});
  else add({g:'Cooling',s:'ok',t:`Warm-up normal: median ${fmt(L?.p50,0)} °C once warm`,v:tw!=null&&e0<50?`80 °C after ${fmt(tw/60,1)} min`:`median ${fmt(L?.p50,0)} °C`,d:'The thermostat is regulating and the ECU leaves warm-up enrichment.'})}
 // trims
 const T=G.trim_total||G.ltft1||G.stft1,tk=G.trim_total?'Total trim':G.ltft1?'LTFT':'STFT';
 if(has('ltft1')){const s=stat(G.ltft1,M.closed);if(s.n<10)add({g:'Mixture',s:'na',t:'Not enough closed-loop data for LTFT',v:'—',d:'Needs warm, closed-loop driving.'});else{const m=s.mean,st=Math.abs(m)<=7?'ok':Math.abs(m)<=12?'warn':'bad';
  add({g:'Mixture',s:st,t:m<-7?`ECU is removing ${fmt(-m,1)} % fuel long-term (rich condition)`:m>7?`ECU is adding ${fmt(m,1)} % fuel long-term (lean condition)`:`Long-term fuel trim normal (${fmt(m,1)} %)`,v:`LTFT ${fmt(m,1)} %`,
   d:m<-7?'Something adds fuel the ECU did not command, and it is pulling it back out. Usual suspects: <b>leaking or dripping injector</b>, <b>fuel pressure too high</b> (regulator), <b>canister purge valve stuck open</b>, or a <b>MAP/ECT sensor reading wrong</b> so the ECU computes too much fuel. If trims hit their limit, the excess fuel gets through and consumption rises.':m>7?'Unmetered air or not enough fuel: <b>vacuum leak</b> (hoses, intake gasket, brake booster), <b>weak fuel pump or clogged filter</b>, or restricted injectors. A lean engine is usually not a high-consumption engine; the ECU compensates.':'The ECU has not had to learn a big correction: base fuelling matches reality.'})}}
 if(has('stft1')){const s=stat(G.stft1,M.closed);if(s.n>=10){const st=s.std<0.3?'warn':Math.abs(s.mean)>10?'warn':'ok';add({g:'Mixture',s:st,t:s.std<0.3?'Short-term trim is not moving':`Short-term trim ${Math.abs(s.mean)>10?'biased':'active and centred'} (mean ${fmt(s.mean,1)} %, ±${fmt(s.std,1)})`,v:`STFT ${fmt(s.mean,1)} %`,d:s.std<0.3?'In closed loop STFT should constantly flicker as the ECU reacts to the O2 sensor. Flat means the ECU may not be in closed loop, the app reads the wrong PID, or the O2 sensor is dead.':'STFT oscillates around its centre as the O2 sensor switches: closed-loop control is working.'})}}
 if(T){const si=stat(T,M.warmidle),sc=stat(T,M.cruise);if(si?.n>20&&sc?.n>20){const d=si.mean-sc.mean;if(d>6)add({g:'Mixture',s:'warn',t:`${tk} much leaner at idle than at cruise (+${fmt(d,1)} pts)`,v:`idle ${fmt(si.mean,1)} · cruise ${fmt(sc.mean,1)}`,d:'A leak of unmetered air matters most at idle, when total airflow is small, and fades at cruise. Classic <b>vacuum leak</b> pattern. Spray carb cleaner around the intake joints while idling and watch STFT drop.'});
  else if(d<-6)add({g:'Mixture',s:'warn',t:`${tk} leaner under load than at idle (${fmt(-d,1)} pts)`,v:`idle ${fmt(si.mean,1)} · cruise ${fmt(sc.mean,1)}`,d:'Fuel delivery cannot keep up as demand rises: <b>fuel pump / filter / pressure</b>. Measure fuel pressure at idle and with the regulator vacuum removed.'});
  else if(si.mean<-8&&sc.mean<-8)add({g:'Mixture',s:'warn',t:`Rich everywhere: ${tk} ${fmt(si.mean,1)} % idle, ${fmt(sc.mean,1)} % cruise`,v:'rich at all loads',d:'A constant rich offset at every load points to <b>fuel pressure</b> or a <b>sensor bias</b> (MAP, ECT, IAT) rather than one injector.'})}}
 // O2
 if(has('o2s1')){const c=crossings(S,'o2s1',M.closed.map((x,i)=>x&&(!G.rpm||G.rpm[i]>1100&&G.rpm[i]<3500)?1:0)),s=stat(G.o2s1,M.closed);
  if(!c||!(c.time>20))add({g:'Mixture',s:'na',t:'Upstream O2: not enough closed-loop data',v:'—',d:''});else{const slow=c.dt>0.6,lazy=c.per10<2,biasR=s.mean>0.6,biasL=s.mean<0.3,range=c.lo<0.25&&c.hi>0.7;
   const st=biasR||(!slow&&lazy)||!range?'warn':'ok';
   add({g:'Mixture',s:st,t:biasR?`Upstream O2 sits rich (mean ${fmt(s.mean,2)} V)`:biasL?`Upstream O2 sits lean (mean ${fmt(s.mean,2)} V)`:!range?`Upstream O2 does not swing fully (${fmt(c.lo,2)}–${fmt(c.hi,2)} V)`:(!slow&&lazy)?`Upstream O2 switching slowly (${fmt(c.per10,1)} crossings / 10 s)`:`Upstream O2 switching normally (${fmt(c.per10,1)} crossings / 10 s)`,v:`${fmt(c.lo,2)}–${fmt(c.hi,2)} V`,
    d:`A healthy narrow-band sensor swings below 0.2 V and above 0.75 V and crosses 0.45 V several times per second at steady cruise. ${slow?`<b>Caution:</b> readings here are ${fmt(c.dt,2)} s apart, too slow to count switching reliably (aliasing); log only this PID with RPM to measure it properly.`:''}${biasR?' A rich bias with negative trims confirms excess fuel; with positive trims suspect a contaminated sensor.':''}`})}}
 if(has('o2s2')){const s=stat(G.o2s2,M.closed),c1=crossings(S,'o2s1',M.closed),c2=crossings(S,'o2s2',M.closed);if(s.n>20){const ratio=c1?.cr>5?c2.cr/c1.cr:NaN,st=ratio>0.6?'warn':(s.mean<0.45?'warn':'ok');
  add({g:'Mixture',s:st,t:ratio>0.6?'Downstream O2 mirrors the upstream sensor: catalyst efficiency low':s.mean<0.45?`Downstream O2 reads low (mean ${fmt(s.mean,2)} V)`:`Catalyst storing oxygen: downstream O2 steady at ${fmt(s.mean,2)} V`,v:isFinite(ratio)?`switch ratio ${fmt(ratio,2)}`:`mean ${fmt(s.mean,2)} V`,d:'Behind a working catalyst the sensor is steady (0.6–0.8 V). Switching like the front sensor means the catalyst no longer stores oxygen. A low steady value can mean an exhaust leak before the sensor or a lean condition.'})}}
 // idle
 if(has('rpm')){const s=stat(G.rpm,M.warmidle);if(s.n*dt>20){const idl=P.idle,st=s.mean<idl[0]-100||s.mean>idl[1]+150||s.std>80?'bad':s.mean<idl[0]||s.mean>idl[1]||s.std>45?'warn':'ok';
  const m=has('map')?stat(G.map,M.warmidle):null,ld=has('load')?stat(G.load,M.warmidle):null;
  add({g:'Idle',s:st,t:`Warm idle ${fmt(s.mean,0)} rpm, ±${fmt(s.std,0)}${m?.n?` · MAP ${fmt(m.mean,0)} kPa`:''}`,v:`target ${idl[0]}–${idl[1]}`,d:`Steady idle varies by less than ~40 rpm. ${s.std>45?'<b>Rough idle</b>: misfire, dirty throttle body, vacuum leak or a weak coil/plug. ':''}${m?.n?(m.mean>45?`<b>Idle MAP is high (${fmt(m.mean,0)} kPa)</b>: weak vacuum from a leak, retarded timing, low compression or A/C running. `:`Idle MAP ${fmt(m.mean,0)} kPa is a healthy vacuum. `):''}${ld?.n?`Idle load ${fmt(ld.mean,0)} %${ld.mean>40?' is high: something loads the engine (A/C, alternator, friction).':'.'}`:''}`})}}
 if(F.ok&&F.runT>60){const sh=F.idleT/F.runT,fs=F.L>0?F.idleL/F.L:0;add({g:'Driving',s:sh>0.35?'warn':'ok',t:`Engine idled ${fmt(sh*100,0)} % of the running time`,v:`${fmt(F.idleL,2)} L at idle (${fmt(fs*100,0)} % of fuel)`,d:`Stopped with the engine on, the car makes 0 km/L. ${sh>0.35?'A lot of idling in this log: traffic, warm-ups or waiting with the engine on will drag the average down even with a healthy engine.':'Normal share of idling.'}`})}
 // decel fuel cut
 {let dn=0,cut=0;for(let i=0;i<n;i++)if(M.decel[i]&&M.warm[i]){dn++;const o=G.o2s1?.[i],fr=G.fuel_rate?.[i],fsv=G.fuel_status?.[i];if((isFinite(o)&&o<0.3)||(isFinite(fr)&&fr<0.3)||fsv===4)cut++}
  if(dn*dt>8&&(has('o2s1')||has('fuel_rate')||has('fuel_status'))){const r=cut/dn;add({g:'Fuel',s:r<0.4?'warn':'ok',t:r<0.4?'Fuel cut-off on deceleration not seen':`Fuel cut-off on deceleration working (${fmt(r*100,0)} % of decel time)`,v:`${fmt(dn*dt,0)} s of decel`,d:'With the throttle closed above ~1300 rpm the ECU should stop injecting (O2 drops near 0 V). '+(r<0.4?'Here it did not. If you were pressing the clutch or the pedal slightly, repeat with a clean coast in gear. Otherwise check the throttle position sensor closed value and idle-switch learning.':'Good: coasting in gear costs no fuel.')})}}
 if(has('fuel_status')){let w=0,ol=0;for(let i=0;i<n;i++)if(M.warm[i]&&!M.decel[i]){w++;if(G.fuel_status[i]!==2)ol++}if(w*dt>60){const r=ol/w;add({g:'Mixture',s:r>0.25?'warn':'ok',t:`Open loop ${fmt(r*100,0)} % of warm driving`,v:`closed loop ${fmt((1-r)*100,0)} %`,d:'A warm engine should be in closed loop (status 2) except at full throttle and decel. Long open-loop periods mean the ECU is not using the O2 sensor, often richer than needed.'})}}
 // driving style
 if(has('rpm')&&has('speed')){let hi=0,run=0,hard=0,prev=false;for(let i=0;i<n;i++){if(!M.running[i])continue;run++;if(G.rpm[i]>3500)hi++;const h=G.accel&&G.accel[i]>2.2;if(h&&!prev)hard++;prev=h}const km=F.km||0,hk=km>0.5?hard/km*10:NaN;
  add({g:'Driving',s:hi/run>0.1||hk>4?'warn':'ok',t:`Above 3500 rpm ${fmt(hi/run*100,0)} % of the time${isFinite(hk)?` · ${fmt(hk,1)} hard accelerations / 10 km`:''}`,v:'driving style',d:'High rpm and hard acceleration are the biggest consumption factors you control. Shifting at 2000–2500 rpm and anticipating stops typically saves 10–20 %.'})}
 if(has('timing')){const s=stat(G.timing,M.cruise);if(s.n>20)add({g:'Ignition',s:s.mean<15?'warn':'ok',t:`Ignition advance at cruise ${fmt(s.mean,0)}°`,v:`p5–p95 ${fmt(s.p5,0)}–${fmt(s.p95,0)}°`,d:s.mean<15?'Low advance at light-load cruise can be <b>knock retard</b>: poor-quality fuel, carbon deposits or a faulty knock sensor. Retarded spark wastes energy as heat.':'Healthy light-load advance.'})}
 if(has('vbat')){const s=stat(G.vbat,M.running);if(s.n>10){const st=s.mean<13.2||s.mean>14.8?'warn':'ok';add({g:'Electrical',s:st,t:`Charging voltage ${fmt(s.mean,2)} V`,v:`${fmt(s.min,1)}–${fmt(s.max,1)} V`,d:st==='ok'?'Alternator charging normally (13.2–14.8 V).':'Out of the usual 13.2–14.8 V range: check the battery, alternator and belt. Low voltage also slows the injectors\' opening (the ECU compensates, imperfectly).'})}}
 if(has('iat')){const s=stat(G.iat,M.running),a=has('amb')?stat(G.amb,M.running):null;if(s.n>10){const hot=s.mean>60||(a?.n&&s.mean-a.mean>30);add({g:'Air',s:hot?'warn':'ok',t:`Intake air ${fmt(s.mean,0)} °C on average${a?.n?` (ambient ${fmt(a.mean,0)} °C)`:''}`,v:`max ${fmt(s.max,0)} °C`,d:hot?'Hot intake air reduces air density and power. Check that the air intake draws from outside the engine bay.':'Normal for a hot climate; values climb when stopped (heat soak).'})}}
 if(S.mapFix)add({g:'Air',s:'warn',t:`Manifold pressure was logged in scaled units (×${S.mapFix.k} applied)`,v:`idle read ${fmt(S.mapFix.m,0)} kPa`,d:'This ECU publishes the pressure scale in PID 4F. The raw values were rescaled from a typical warm idle, so MAP and the fuel estimate are approximate for this drive. Drives recorded with the updated app read the exact factor from the car.'});
 const tp=G.tps||G.tps_rel;if(tp&&has('map')){const wot=new Uint8Array(n);let c=0;for(let i=0;i<n;i++)if(tp[i]>70&&G.rpm?.[i]>2000){wot[i]=1;c++}if(c*dt>2){const m=stat(G.map,wot),b=has('baro')?stat(G.baro,M.all).mean:100,r=m.mean/b;add({g:'Air',s:r<0.85?'warn':'ok',t:`At full throttle MAP reaches ${fmt(r*100,0)} % of barometric`,v:`${fmt(m.mean,0)} / ${fmt(b,0)} kPa`,d:r<0.85?'The engine cannot breathe freely at wide-open throttle: <b>clogged air filter</b>, collapsed intake duct or throttle not opening fully.':'Intake is not restricted.'})}}
 if(F.ok&&F.km>1){const k=F.kml,r=F.refKml,ratio=r?k/r:NaN;add({g:'Fuel',s:!r?'na':ratio<0.65?'bad':ratio<0.85?'warn':'ok',t:r?`Estimated ${fmt(k,1)} km/L is ${fmt(ratio*100,0)} % of the Inmetro reference`:`Estimated ${fmt(k,1)} km/L (no reference set)`,v:r?`ref ${fmt(r,1)} km/L`:'—',d:`Source: ${esc(F.src)}; confidence ${esc(F.conf)}. Reference blends city/highway by this log's distance above 70 km/h (${fmt(F.hwShare*100,0)} %) and your fuel blend. Inmetro numbers come from a standard cycle in a lab; real driving is commonly 10–20 % worse.`})}
 const sev={bad:0,warn:1,ok:2,na:3};C.forEach((c,i)=>c.i=i);return C.sort((a,b)=>sev[a.s]-sev[b.s]||a.i-b.i)}

/* ---------- demo log (synthetic) ---------- */
function smoothArr(a,w){if(w<=1)return a;const o=new Float64Array(a.length).fill(NaN);let s=0,c=0;const h=Math.floor(w/2);for(let i=0;i<a.length+h;i++){if(i<a.length&&isFinite(a[i])){s+=a[i];c++}const j=i-w;if(j>=0&&isFinite(a[j])){s-=a[j];c--}const k=i-h;if(k>=0&&k<a.length&&c>0)o[k]=s/c}return o}
function runs(m,max=250){const r=[];let s=-1;for(let i=0;i<=m.length;i++){if(i<m.length&&m[i]){if(s<0)s=i}else if(s>=0){r.push([s,i-1]);s=-1}}if(r.length>max){r.sort((a,b)=>(b[1]-b[0])-(a[1]-a[0]));r.length=max}return r}
const FILTERS={all:'Whole log',running:'Engine running',warm:'Warm engine',warmidle:'Warm idle',cruise:'Warm cruise',closed:'Closed loop',decel:'Deceleration',cold:'Engine cold',range:'Zoomed range (Charts)'};
function filterMask(S,f){if(f!=='range')return S.masks[f]||S.masks.all;const m=new Uint8Array(S.grid.t.length);if(!RANGE)return S.masks.all;S.grid.t.forEach((t,i)=>{m[i]=t/60>=RANGE[0]&&t/60<=RANGE[1]?1:0});return m}
const keysOf=S=>{const ks=Object.keys(S.signals);const gi=k=>{const g=CAT[k.replace(/_\d+$/,'')]?.g||'Other';return GROUPS.indexOf(g)};return ks.sort((a,b)=>gi(a)-gi(b)||lab(a).localeCompare(lab(b)))};
function geo(S){if(S._geoG===S.grid)return S._geo;const G=S.grid,n=G.t.length,lat=G.lat,lon=G.lon;let g=null;
 if(lat&&lon){const ok=new Uint8Array(n);let c=0,la0=0,lo0=0;
  for(let i=0;i<n;i++){const a=lat[i],b=lon[i];if(isFinite(a)&&isFinite(b)&&(Math.abs(a)>1e-6||Math.abs(b)>1e-6)&&Math.abs(a)<=90&&Math.abs(b)<=180&&!(G.hdop&&G.hdop[i]>25)){ok[i]=1;c++;la0+=a;lo0+=b}}
  if(G.speed){let i=0;while(i<n){if(!ok[i]){i++;continue}let j=i,mv=0;while(j+1<n&&ok[j+1]&&lat[j+1]===lat[i]&&lon[j+1]===lon[i]){j++;mv+=(G.speed[j]||0)/3.6*S.dt}if(j>i&&mv>40){for(let k=i;k<=j;k++){ok[k]=0;c--;la0-=lat[k];lo0-=lon[k]}}i=j+1}}
  if(c>=20){la0/=c;lo0/=c;const kx=111320*Math.cos(la0*R2),ky=110540,x=new Float64Array(n).fill(NaN),y=new Float64Array(n).fill(NaN);let last=-1;
   for(let i=0;i<n;i++){if(!ok[i])continue;const xi=(lon[i]-lo0)*kx,yi=(lat[i]-la0)*ky;if(last>=0&&Math.hypot(xi-x[last],yi-y[last])/((i-last)*S.dt)>70){ok[i]=0;continue}x[i]=xi;y[i]=yi;last=i}
   const d=new Float64Array(n);let acc=0,pv=-1;for(let i=0;i<n;i++){if(G.speed&&isFinite(G.speed[i]))acc+=G.speed[i]/3.6*S.dt;else if(ok[i]&&pv>=0)acc+=Math.hypot(x[i]-x[pv],y[i]-y[pv]);if(ok[i])pv=i;d[i]=acc}
   let span=0;{let mx=-1e9,Mx=1e9,my=-1e9,My=1e9;for(let i=0;i<n;i++)if(ok[i]){mx=Math.max(mx,x[i]);Mx=Math.min(Mx,x[i]);my=Math.max(my,y[i]);My=Math.min(My,y[i])}span=Math.hypot(mx-Mx,my-My)}
   let fz=0;for(let i=0;i<n;i++)if(isFinite(lat[i])&&isFinite(lon[i])&&!ok[i])fz++;g={ok,x,y,d,la0,lo0,kx,ky,n:c,span,frozen:fz}}}
 S._geo=g;S._geoG=G;return g}
const fuelArr=S=>S.grid.fuel_rate||S.grid.fuel_rate_est;
function segments(S,g,len=100){const G=S.grid,n=G.t.length,FR=fuelArr(S),dt=S.dt,ns=Math.floor(g.d[n-1]/len)+1,L=new Float64Array(ns),km=new Float64Array(ns),t=new Float64Array(ns),idx=new Int32Array(n);
 for(let i=0;i<n;i++){const k=Math.min(ns-1,Math.floor(g.d[i]/len));idx[i]=k;const sp=G.speed?G.speed[i]:NaN;if(!(sp>2))continue;km[k]+=sp*dt/3600;t[k]+=dt;if(FR&&isFinite(FR[i]))L[k]+=FR[i]*dt/3600}
 return{idx,L,km,t,ns,len,l100:Array.from(L,(l,k)=>FR&&km[k]>0.04?l/km[k]*100:NaN)}}
function stopList(S,g){const G=S.grid,FR=fuelArr(S),out=[];runs(S.masks.idle,1e9).sort((a,b)=>a[0]-b[0]).forEach(([a,b])=>{const dur=(b-a+1)*S.dt;if(dur<5)return;let sx=0,sy=0,c=0,L=0;
  for(let i=a;i<=b;i++){if(g.ok[i]){sx+=g.x[i];sy+=g.y[i];c++}if(FR&&isFinite(FR[i]))L+=FR[i]*S.dt/3600}if(!c)return;const x=sx/c,y=sy/c,cl=out.find(o=>Math.hypot(o.x-x,o.y-y)<30);
  if(cl){const w=cl.dur+dur;cl.x=(cl.x*cl.dur+x*dur)/w;cl.y=(cl.y*cl.dur+y*dur)/w;cl.dur=w;cl.L+=L;cl.n++}else out.push({x,y,dur,L,n:1,t0:G.t[a]})});
 out.sort((a,b)=>b.L-a.L||b.dur-a.dur);out.forEach((o,i)=>o.rank=i+1);return out}
function compareRoute(A,ga,sa,B){const gb=geo(B);if(!gb)return{err:'The compared log has no GPS position.'};const G=B.grid,FR=fuelArr(B),n=G.t.length,cell=40,H=new Map(),key=(i,j)=>i+','+j;
 for(let i=0;i<A.grid.t.length;i++)if(ga.ok[i]){const k=key(Math.floor(ga.x[i]/cell),Math.floor(ga.y[i]/cell));let a=H.get(k);if(!a)H.set(k,a=[]);a.push(i)}
 const bL=new Float64Array(sa.ns),bkm=new Float64Array(sa.ns),bx=new Float64Array(n).fill(NaN),by=new Float64Array(n).fill(NaN);let lastI=-1;
 const dir=(gg,i,N)=>{let a=i,b=i;for(let k=1;k<=4;k++){if(i-k>=0&&gg.ok[i-k])a=i-k;if(i+k<N&&gg.ok[i+k])b=i+k}return[gg.x[b]-gg.x[a],gg.y[b]-gg.y[a]]};const nA=A.grid.t.length;
 for(let j=0;j<n;j++){if(!gb.ok[j])continue;const lat=gb.la0+gb.y[j]/gb.ky,lon=gb.lo0+gb.x[j]/gb.kx,x=(lon-ga.lo0)*ga.kx,y=(lat-ga.la0)*ga.ky;bx[j]=x;by[j]=y;const sp=G.speed?G.speed[j]:NaN;if(!(sp>2))continue;
  const cx=Math.floor(x/cell),cy=Math.floor(y/cell),db=dir(gb,j,n);let best=-1,bs=1e9;for(let u=-1;u<=1;u++)for(let v=-1;v<=1;v++){const arr=H.get(key(cx+u,cy+v));if(arr)for(const i of arr){const dd=Math.hypot(ga.x[i]-x,ga.y[i]-y);if(dd>35)continue;const da=dir(ga,i,nA);if(da[0]*db[0]+da[1]*db[1]<0&&Math.hypot(...da)>3&&Math.hypot(...db)>3)continue;const sc=dd+(lastI>=0?0.05*Math.min(Math.abs(i-(lastI+1)),2000):0);if(sc<bs){bs=sc;best=i}}}
  if(best<0)continue;lastI=best;const k=sa.idx[best];bkm[k]+=sp*B.dt/3600;if(FR&&isFinite(FR[j]))bL[k]+=FR[j]*B.dt/3600}
 const diff=new Float64Array(sa.ns).fill(NaN);let LA=0,LB=0,kA=0,kB=0,c=0;
 for(let k=0;k<sa.ns;k++)if(sa.km[k]>0.05&&bkm[k]>0.05&&isFinite(sa.l100[k])&&FR){diff[k]=bL[k]/bkm[k]*100-sa.l100[k];LA+=sa.L[k];LB+=bL[k];kA+=sa.km[k];kB+=bkm[k];c++}
 return{bx,by,diff,c,km:kA,lA:kA?LA/kA*100:NaN,lB:kB?LB/kB*100:NaN}}
const SC={fuel:[[0,'#2f9e60'],[0.5,'#f2c14e'],[1,'#d1495b']],diff:[[0,'#2166ac'],[0.5,'#d9d9d9'],[1,'#b2182b']],seq:[[0,'#440154'],[0.25,'#3b528b'],[0.5,'#21918c'],[0.75,'#5ec962'],[1,'#fde725']]};
function colorAt(sc,t){t=clamp(isFinite(t)?t:0,0,1);let i=0;while(i<sc.length-2&&t>sc[i+1][0])i++;const [a,ca]=sc[i],[b,cb]=sc[i+1],f=(t-a)/((b-a)||1),h=c=>[1,3,5].map(k=>parseInt(c.slice(k,k+2),16)),A=h(ca),B=h(cb);return'#'+A.map((v,k)=>Math.round(v+(B[k]-v)*f).toString(16).padStart(2,'0')).join('')}
function pctl(v,f){const a=v.filter(isFinite).sort((x,y)=>x-y);return a.length?a[Math.min(a.length-1,Math.floor(f*a.length))]:NaN}
const gearTable=S=>{const k=gearSpeeds(S.profile);if(k)return{v:k,known:true};const gi=S.gearInfo;return gi&&gi.length>1?{v:gi.map(g=>g.r),known:false}:null};
const coachMin=S=>{const v=vehOf(S);return clamp(+v.coachMinRpm||1500,1100,2500)};
function shiftSheet(S){const gt=gearTable(S);if(!gt)return null;const v=gt.v,m=coachMin(S),rows=[];for(let g=0;g<v.length-1;g++){const sp=v[g+1]*m/1000;rows.push({from:g+1,to:g+2,speed:sp,rpm:sp/v[g]*1000})}return{rows,down:v.map((x,g)=>({gear:g+1,speed:x*1.2})),known:gt.known,v,min:m}}
function gearEconomy(vid){const B={};let logs=0;for(const S of SESS){if(S.vid!==vid||S.synthetic)continue;const G=S.grid,FR=fuelArr(S);if(!G.gear||!G.speed||!FR)continue;logs++;
  for(let i=0;i<G.t.length;i++){const g=G.gear[i],v=G.speed[i];if(!isFinite(g)||!(v>8))continue;if(G.accel&&Math.abs(G.accel[i])>0.35)continue;if(G.ect&&G.ect[i]<60)continue;if(G.grade&&Math.abs(G.grade[i])>2)continue;const bin=Math.floor(v/5)*5,k=bin+'|'+g,o=B[k]||(B[k]={bin,g,km:0,L:0,t:0});o.km+=v*S.dt/3600;o.L+=(FR[i]||0)*S.dt/3600;o.t+=S.dt}}
 return{B,logs}}
function detectShifts(S){const G=S.grid,n=G.t.length,dt=S.dt,ups=[];if(!G.gear||!G.rpm)return ups;let lg=NaN,li=-1;
 for(let i=0;i<n;i++){const g=G.gear[i];if(!isFinite(g))continue;if(isFinite(lg)&&g>lg&&(i-li)*dt<=4){let r=0;for(let j=Math.max(0,li-Math.round(1.5/dt));j<=li;j++)r=Math.max(r,G.rpm[j]||0);ups.push({from:lg,to:g,rpm:r,speed:G.speed?G.speed[li]:NaN,t:G.t[li]})}lg=g;li=i}return ups}
function habits(S){const G=S.grid,M=S.masks,F=S.fuel||{},n=G.t.length,dt=S.dt,FR=fuelArr(S),sh=shiftSheet(S),H=[],km=F.ok?F.km:0,per10=x=>km>0.5?x/km*10:NaN;
 const st=(v,a,b)=>!isFinite(v)?'na':v<a?'ok':v<b?'warn':'bad';const L=(a,b)=>{let s=0;if(FR)for(let i=a;i<=b;i++)s+=(FR[i]||0)*dt/3600;return s};
 let mov=0;if(G.speed)for(let i=0;i<n;i++)if(G.speed[i]>5)mov++;mov*=dt;
 const ups=detectShifts(S);if(sh&&ups.length){let late=0;ups.forEach(u=>{const r=sh.rows[u.from-1];if(r&&u.rpm>r.rpm+500)late++});const sh2=late/ups.length,med=pctl(ups.map(u=>u.rpm),0.5);
  H.push({k:'shift',name:'Shifting up',s:st(sh2,0.2,0.5),v:`median ${fmt(med,0)} rpm · ${fmt(sh2*100,0)} % of ${ups.length} upshifts late`,tip:'Change up as soon as the next gear will sit at the cheat-sheet rpm or above. Small engines waste fuel spinning fast; they are most efficient at low rpm with moderate-to-firm throttle.'})}
 if(F.ok&&F.runT>60){const sh2=F.idleT/F.runT;let long=0,longL=0;runs(M.idle,1e9).forEach(([a,b])=>{if((b-a+1)*dt>=60){long++;longL+=L(a,b)}});
  H.push({k:'idle',name:'Idling',s:st(sh2,0.2,0.35),v:`${fmt(sh2*100,0)} % of running time · ${fmt(F.idleL*1000,0)} mL burned stopped${long?` · ${long} stop${long>1?'s':''} over 1 min (${fmt(longL*1000,0)} mL)`:''}`,tip:'Idling makes 0 km/L. Don’t warm up the engine standing still: drive off gently after ~30 s. Where it is safe, switch off for waits longer than about a minute.'})}
 if(G.speed&&G.rpm&&G.accel){let neu=0,ing=0,neuL=0;for(let i=0;i<n;i++){if(!(G.speed[i]>15)||!(G.accel[i]<-0.15))continue;if(M.decel[i]){ing+=dt;continue}if(G.gear&&!isFinite(G.gear[i])&&G.rpm[i]<1150){neu+=dt;if(FR)neuL+=(FR[i]||0)*dt/3600}}const sh2=neu+ing>20?neu/(neu+ing):NaN;
  H.push({k:'coast',name:'Coasting',s:st(sh2,0.2,0.5),v:isFinite(sh2)?`${fmt(sh2*100,0)} % of slowing-down time in neutral or with the clutch down (${fmt(neuL*1000,0)} mL)`:'not enough deceleration in this log',tip:'When you see a stop ahead, lift off early and stay in gear: above ~1,300 rpm the ECU cuts fuel completely. In neutral or with the clutch pressed, the engine burns idle fuel instead.'})}
 if(G.rpm&&mov>30){let hi=0;for(let i=0;i<n;i++)if(G.speed&&G.speed[i]>5&&G.rpm[i]>3000)hi+=dt;const sh2=hi/mov;H.push({k:'revs',name:'High revs',s:st(sh2,0.03,0.1),v:`${fmt(sh2*100,1)} % of moving time above 3,000 rpm`,tip:'Above 3,000 rpm friction and pumping losses climb fast. Change up earlier and use more throttle in a higher gear instead.'})}
 if(G.rpm&&G.gear&&mov>30){let lug=0;const ld=G.load||G.map;for(let i=0;i<n;i++)if(G.speed[i]>10&&isFinite(G.gear[i])&&G.rpm[i]<1200&&ld&&ld[i]>(G.load?55:75))lug+=dt;const sh2=lug/mov;H.push({k:'lug',name:'Lugging',s:st(sh2,0.02,0.06),v:`${fmt(sh2*100,1)} % of moving time below 1,200 rpm under heavy load`,tip:'Below ~1,200 rpm with the pedal deep the engine shudders and works inefficiently: change down one gear.'})}
 if(G.accel&&km>0.5){let ha=0,hb=0,pa=false,pb=false;for(let i=0;i<n;i++){const a=G.accel[i]>2.0,b=G.accel[i]<-2.5;if(a&&!pa)ha++;if(b&&!pb)hb++;pa=a;pb=b}
  H.push({k:'accel',name:'Hard accelerations',s:st(per10(ha),2,5),v:`${fmt(per10(ha),1)} per 10 km`,tip:'Accelerate firmly but progressively and change up early: sprinting to the next red light wastes the energy you then brake away.'});
  H.push({k:'brake',name:'Hard braking',s:st(per10(hb),2,5),v:`${fmt(per10(hb),1)} per 10 km`,tip:'Hard braking means energy bought with fuel is thrown away as heat. Look further ahead and lift off earlier.'})}
 if(sh&&G.gear&&G.speed&&G.accel){let cr=0,could=0;for(let i=0;i<n;i++){const g=G.gear[i],v=G.speed[i];if(!isFinite(g)||!(v>20)||Math.abs(G.accel[i])>0.3)continue;cr+=dt;if(g<sh.v.length&&v/sh.v[g]*1000>=sh.min+100)could+=dt}
  const sh2=cr>30?could/cr:NaN;H.push({k:'gear',name:'Gear choice when cruising',s:st(sh2,0.15,0.35),v:isFinite(sh2)?`${fmt(sh2*100,0)} % of steady driving could have been one gear higher`:'not enough steady driving',tip:'At a steady speed, use the highest gear that keeps the engine above the cheat-sheet rpm. See the “Best gear for each speed” table below for what your own logs show.'})}
 const pen={ok:0,warn:7,bad:14,na:0},score=H.length?clamp(100-H.reduce((a,h)=>a+pen[h.s],0),0,100):NaN;return{H,score,ups,sh}}
function hillStats(vid){const B={},R={},bins=[[-99,-6,'steep down (< −6 %)'],[-6,-3,'down (−6 to −3 %)'],[-3,3,'flat (±3 %)'],[3,6,'up (3–6 %)'],[6,99,'steep up (> 6 %)']];let logs=0,src='';
 for(const S of SESS){if(S.vid!==vid||S.synthetic)continue;const G=S.grid,M=S.masks,FR=fuelArr(S);if(!G.grade||!G.speed||!FR)continue;logs++;src=S.signals.grade?.derived?'GPS altitude':'phone accelerometer';
  const ld=G.load||G.map,lt=G.load?55:75;
  for(let i=0;i<G.t.length;i++){const gr=G.grade[i],v=G.speed[i];if(!isFinite(gr)||!(v>8))continue;if(G.ect&&G.ect[i]<60)continue;const bi=bins.findIndex(b=>gr>=b[0]&&gr<b[1]),o=B[bi]||(B[bi]={km:0,L:0,t:0,cut:0,lug:0,gears:{}});
   o.km+=v*S.dt/3600;o.L+=(FR[i]||0)*S.dt/3600;o.t+=S.dt;if(M.decel[i])o.cut+=S.dt;if(G.rpm&&G.rpm[i]<1200&&ld&&ld[i]>lt)o.lug+=S.dt;if(G.gear&&isFinite(G.gear[i]))o.gears[G.gear[i]]=(o.gears[G.gear[i]]||0)+S.dt;
   if(gr>=3&&gr<10&&G.rpm&&!M.decel[i]){const rb=G.rpm[i]<1800?0:G.rpm[i]<2400?1:G.rpm[i]<3000?2:3,q=R[rb]||(R[rb]={km:0,L:0,t:0,rpm:0,gr:0});q.km+=v*S.dt/3600;q.L+=(FR[i]||0)*S.dt/3600;q.t+=S.dt;q.rpm+=G.rpm[i]*S.dt;q.gr+=gr*S.dt}}}
 return{B,R,bins,logs,src}}
// Learned hill factor (pure version of the old renderHills computation)
function hillParams(S){const H=hillStats(S.vid),sh=shiftSheet(S);if(!H.logs)return{upRpmPerPct:50,downRpmPerPct:30,learned:false,logs:0};
 let best=-1,bv=1e9;for(const k in H.R){const q=H.R[k];if(q.t>=40&&q.km>0.1){const v=q.L/q.km;if(v<bv){bv=v;best=+k}}}if(Object.values(H.R).filter(q=>q.t>=40&&q.km>0.1).length<2)best=-1;
 let upK=50,learned=false;if(best>=0&&sh){const q=H.R[best],rpm=q.rpm/q.t,gr=q.gr/q.t;const k=(rpm-(sh.min+300))/gr;if(isFinite(k)){upK=Math.round(clamp(k,20,120)/5)*5;learned=true}}
 const up=[H.B[3],H.B[4]].filter(Boolean),lugUp=up.reduce((a,o)=>a+o.lug,0)/Math.max(1,up.reduce((a,o)=>a+o.t,0));
 return{upRpmPerPct:upK,downRpmPerPct:30,learned,best,lugUp,logs:H.logs,src:H.src}}
function coachProfile(S){const V=vehOf(S),sh=shiftSheet(S);if(!sh)return null;const ge=gearEconomy(S.vid),B=ge.B,cross={};
 for(const r of sh.rows){for(let bin=10;bin<=120;bin+=5){const a=B[bin+'|'+r.from],b=B[bin+'|'+r.to];if(a&&b&&a.km>=0.15&&b.km>=0.15&&b.L/b.km<a.L/a.km){cross[r.from]=bin;break}}}
 const ups={};for(const x of SESS){if(x.vid!==S.vid||x.synthetic)continue;for(const u of detectShifts(x))(ups[u.from]=ups[u.from]||[]).push(u.rpm)}
 const med={};for(const g in ups)if(ups[g].length>=3)med[g]=Math.round(pctl(ups[g],0.5));
 const fp=fuelProps({eth:S.eth||0}),rr=(V.ranges||{});
 return{type:'obd-coach-profile',v:1,made:new Date().toISOString(),vid:V.id,vehicle:V.name,kmh1000:sh.v.map(x=>+x.toFixed(2)),gearsKnown:sh.known,
  floor:{light:sh.min,med:sh.min+300,heavy:Math.min(sh.min+800,3200)},lug:{rpm:1200,loadPct:55},cross,yourShiftRpm:med,
  fuel:{afr:+fp.afr.toFixed(2),dens:Math.round(fp.dens),label:ethLabel(S.eth||0),eth:S.eth||0},idle:rr.rpm||[700,950],ect:rr.ect||[85,105],vbat:rr.vbat||[12.4,14.8],cc:V.cc||999,ve:V.ve||0.8,hill:hillParams(S),logs:ge.logs}}

export{reblend,chooseBlend,setCurrent,uid,safeKey,R2,BUILTIN,esc,fmt,clamp,CTX,CAT,GROUPS,RULES,classify,BASE_NOTES,GENERIC,clone,vlist,vehOf,pickVehicle,tyreD,gearSpeeds,fuelProps,ethLabel,
 parseText,normUnit,csvRows,makeSession,ethFromEcu,ethText,ecuEthSlider,rebuild,resample,buildGrid,addDerived,derive,computeMasks,fuel,gears,stat,refFor,judge,lab,unitOf,
 inRange,crossings,runChecks,smoothArr,runs,FILTERS,filterMask,keysOf,geo,fuelArr,segments,stopList,compareRoute,SC,colorAt,pctl,
 gearTable,coachMin,shiftSheet,gearEconomy,detectShifts,habits,hillStats,hillParams,coachProfile};
