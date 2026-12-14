import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
const source=fs.readFileSync(new URL('../app.js',import.meta.url),'utf8');const start=source.indexOf('async function showInstalledPermissions');const code='('+source.slice(start,source.indexOf("window.addEventListener('load'",start))+')';
function setup({geo='granted',push='granted',cached=false,unsupported=false,sdk=null,geoError=null,queryPending=false,locationPending=false}={}){
 const storage=new Map(cached?[['sy-location-permission-granted','1']]:[]),nodes=new Map(),events={},docEvents={},permissionEvents={};let mounted=false,shown=0,closed=0,geoCalls=0,pushCalls=0;
 function status(state,name){return{state,addEventListener:(event,fn)=>permissionEvents[name]=fn,removeEventListener(){}};}
 const locationStatus=status(geo,'geo'),notificationStatus=status(push,'push');
 const dialog={setAttribute(){},querySelector:selector=>{if(!nodes.has(selector))nodes.set(selector,{});return nodes.get(selector);},addEventListener:(event,fn)=>events['dialog-'+event]=fn,showModal(){shown++;},close(){closed++;events['dialog-close']();},remove(){mounted=false;}};
 const Notification={permission:push,requestPermission:async()=>{pushCalls++;Notification.permission='granted';notificationStatus.state='granted';return'granted';}};
 const navigator={standalone:true,permissions:{query:async({name})=>{if(unsupported)throw Error('unsupported');if(queryPending&&name==='geolocation')return new Promise(()=>{});return name==='geolocation'?locationStatus:notificationStatus;}},geolocation:{getCurrentPosition:(ok,fail)=>{geoCalls++;if(locationPending)return;if(geoError){locationStatus.state=geoError===1?'denied':'granted';fail({code:geoError});return;}locationStatus.state='granted';ok();}}};
 const window={navigator,Notification,localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},serveYourself:{_pushSDK:sdk},addEventListener:(event,fn)=>events[event]=fn,removeEventListener:event=>delete events[event]};
 const document={visibilityState:'visible',getElementById:()=>mounted?dialog:null,createElement:()=>dialog,body:{appendChild(){mounted=true;}},addEventListener:(event,fn)=>docEvents[event]=fn,removeEventListener:event=>delete docEvents[event]};
 const show=vm.runInNewContext(code,{window,document,navigator,Notification,setTimeout,clearTimeout});return{show,nodes,events,docEvents,permissionEvents,locationStatus,notificationStatus,Notification,storage,stats:()=>({shown,closed,geoCalls,pushCalls})};
}
test('already granted notifications and location skip the prompt without asking for GPS or permission',async()=>{const s=setup();await s.show();assert.deepEqual(s.stats(),{shown:0,closed:0,geoCalls:0,pushCalls:0});assert.equal(s.storage.get('sy-location-permission-granted'),'1');});
test('a previously confirmed location suppresses repeated prompts when Permissions API is unsupported',async()=>{const s=setup({unsupported:true,cached:true});await s.show();assert.equal(s.stats().shown,0);assert.equal(s.stats().geoCalls,0);});
test('an explicit revoked location permission overrides the stored hint',async()=>{const s=setup({geo:'denied',cached:true});await s.show();assert.equal(s.stats().shown,1);assert.equal(s.storage.has('sy-location-permission-granted'),false);assert.equal(s.nodes.get('[data-permission="push"]').hidden,true);assert.equal(s.nodes.get('[data-permission="location"]').hidden,false);});
test('returning from settings rechecks permission state and closes the prompt automatically',async()=>{const s=setup({geo:'prompt'});await s.show();s.locationStatus.state='granted';await s.events.focus();assert.equal(s.stats().closed,1);assert.equal(s.stats().geoCalls,0);});
test('a visibility return and external notification permission change are rechecked',async()=>{const s=setup({geo:'granted',push:'default'});await s.show();assert.equal(s.nodes.get('[data-permission="location"]').hidden,true);s.Notification.permission='granted';s.notificationStatus.state='granted';s.docEvents.visibilitychange();await new Promise(resolve=>setImmediate(resolve));assert.equal(s.stats().closed,1);});
test('the app continues after browser permission is granted even while the notification SDK is pending',async()=>{let resolve;const wait=new Promise(r=>resolve=r);const s=setup({push:'default',sdk:{User:{PushSubscription:{optIn:()=>wait}}}});await s.show();const click=s.nodes.get('[data-permission="push"]').onclick();await new Promise(r=>setImmediate(r));assert.equal(s.stats().closed,1);resolve();await click;});

test('a transient prompt state retains a previously confirmed location without asking again',async()=>{const s=setup({geo:'prompt',cached:true});await s.show();assert.equal(s.stats().shown,0);assert.equal(s.stats().geoCalls,0);assert.equal(s.storage.get('sy-location-permission-granted'),'1');});
test('a location timeout after consent does not keep the permission dialog open',async()=>{const s=setup({geo:'prompt',geoError:3});await s.show();await s.nodes.get('[data-permission="location"]').onclick();await new Promise(r=>setImmediate(r));assert.equal(s.stats().closed,1);assert.equal(s.storage.get('sy-location-permission-granted'),'1');});
test('clicking an already granted location rechecks without requesting coordinates again',async()=>{const s=setup({geo:'prompt'});await s.show();s.locationStatus.state='granted';await s.nodes.get('[data-permission="location"]').onclick();assert.equal(s.stats().closed,1);assert.equal(s.stats().geoCalls,0);});

test('first launch stays usable with a pending permission query and requests GPS during the tap', async () => {
    const s = setup({geo: 'prompt', queryPending: true});
    await s.show();
    assert.equal(s.stats().shown, 1);
    assert.equal(s.stats().geoCalls, 0);
    s.nodes.get('[data-permission="location"]').onclick();
    assert.equal(s.stats().geoCalls, 1);
    assert.equal(s.stats().closed, 1);
});

test('denied location can be skipped without recording a grant or blocking the next launch', async () => {
    const s = setup({geo: 'prompt', geoError: 1});
    await s.show();
    const location = s.nodes.get('[data-permission="location"]');
    location.onclick();
    assert.equal(location.disabled, false);
    assert.match(s.nodes.get('[role="status"]').textContent, /ajustes/);
    s.nodes.get('[data-finish]').onclick();
    assert.equal(s.stats().closed, 1);
    assert.equal(s.storage.has('sy-location-permission-granted'), false);
    await s.show();
    assert.equal(s.stats().shown, 1);
});

test('the user can dismiss onboarding while a location request remains pending', async () => {
    const s = setup({geo: 'prompt', locationPending: true});
    await s.show();
    const location = s.nodes.get('[data-permission="location"]');
    location.onclick();
    await s.events.focus();
    assert.equal(location.disabled, true);
    s.events['dialog-cancel']({preventDefault() {}});
    assert.equal(s.stats().closed, 1);
    assert.equal(s.storage.has('sy-location-permission-granted'), false);
});
