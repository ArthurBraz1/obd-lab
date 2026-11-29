// Browser transports to an ELM327 (from the original OBD Coach): Web Serial over classic Bluetooth, and Web Bluetooth (BLE).
/* eslint-disable */
const LS={get:(k,d)=>{try{const v=localStorage.getItem('coach.'+k);return v==null?d:JSON.parse(v)}catch{return d}},set:(k,v)=>{try{localStorage.setItem('coach.'+k,JSON.stringify(v))}catch{}}};
const BLE=[['0000fff0-0000-1000-8000-00805f9b34fb','0000fff1-0000-1000-8000-00805f9b34fb','0000fff2-0000-1000-8000-00805f9b34fb'],
 ['0000ffe0-0000-1000-8000-00805f9b34fb','0000ffe1-0000-1000-8000-00805f9b34fb','0000ffe1-0000-1000-8000-00805f9b34fb'],
 ['000018f0-0000-1000-8000-00805f9b34fb','00002af0-0000-1000-8000-00805f9b34fb','00002af1-0000-1000-8000-00805f9b34fb'],
 ['e7810a71-73ae-499d-8c15-faa9aef0c3f2','bef8d6c9-9c21-4c9e-b632-bd58c1009f9f','bef8d6c9-9c21-4c9e-b632-bd58c1009f9f']];
let PORT=null,BLEDEV=null;
async function pickSerial(){PORT=await navigator.serial.requestPort({allowedBluetoothServiceClassIds:[SPP],filters:[{bluetoothServiceClassId:SPP}]}).catch(async e=>{if(e.name==='NotFoundError')throw e;return navigator.serial.requestPort({allowedBluetoothServiceClassIds:[SPP]})});LS.set('kind','serial');return PORT}
async function openSerial(port){
 await port.open({baudRate:38400});const enc=new TextEncoder(),dec=new TextDecoder();const w=port.writable.getWriter(),r=port.readable.getReader();
 const L={kind:'classic BT',onText:null,onClose:null,write:s=>w.write(enc.encode(s)),close:async()=>{try{await r.cancel()}catch{}try{r.releaseLock();w.releaseLock();await port.close()}catch{}}};
 (async()=>{try{for(;;){const {value,done}=await r.read();if(done)break;L.onText?.(dec.decode(value))}}catch(e){}L.onClose?.()})();return L}
async function pickBle(){BLEDEV=await navigator.bluetooth.requestDevice({acceptAllDevices:true,optionalServices:BLE.map(b=>b[0])});LS.set('kind','ble');return BLEDEV}
async function openBle(dev){const g=await dev.gatt.connect();let rx,tx;
 for(const [s,n,w] of BLE){try{const sv=await g.getPrimaryService(s);rx=await sv.getCharacteristic(n);tx=await sv.getCharacteristic(w);break}catch{}}
 if(!rx)for(const sv of await g.getPrimaryServices())for(const c of await sv.getCharacteristics()){if(!rx&&(c.properties.notify||c.properties.indicate))rx=c;if(!tx&&(c.properties.write||c.properties.writeWithoutResponse))tx=c}
 if(!rx||!tx)throw new Error('no serial service on this BLE device');
 const dec=new TextDecoder(),enc=new TextEncoder();const L={kind:'BLE',onText:null,onClose:null,
  write:async s=>{const b=enc.encode(s);for(let i=0;i<b.length;i+=20){const c=b.slice(i,i+20);tx.properties.writeWithoutResponse?await tx.writeValueWithoutResponse(c):await tx.writeValueWithResponse(c)}},
  close:async()=>{try{g.disconnect()}catch{}}};
 rx.addEventListener('characteristicvaluechanged',e=>L.onText?.(dec.decode(e.target.value)));dev.addEventListener('gattserverdisconnected',()=>L.onClose?.());await rx.startNotifications();return L}

export async function webConnect(kind){
 if(kind==='serial'){if(!PORT){const ps=await navigator.serial.getPorts();PORT=ps[0];if(!PORT)throw new Error('choose the adapter first')}return openSerial(PORT)}
 if(kind==='ble'){if(!BLEDEV){const ds=navigator.bluetooth.getDevices?await navigator.bluetooth.getDevices():[];BLEDEV=ds[0];if(!BLEDEV)throw new Error('choose the adapter first')}return openBle(BLEDEV)}
 throw new Error('unknown adapter type')}
export {pickSerial,pickBle};
export const webKind=()=>LS.get('kind',null);
