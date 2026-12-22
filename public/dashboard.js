(function(){
'use strict';

/* ================= KONFIGURASI =================
   Kontrak API yang diharapkan dari backend (JSON, cookie sesi):
   GET    /api/me                -> {name,email,picture,tier,tier_until}
   GET    /api/bots              -> {bots:[Bot]}
   POST   /api/bots              -> {bot:Bot, link:{method,code,qr}}   body: {name,prefixes[],owner,method,number?}
   GET    /api/bots/:id          -> Bot (sertakan "link" selama status pending, qr bisa berganti)
   DELETE /api/bots/:id          -> 204
   POST   /api/pro/checkout      -> {id,code,amount,status,wa_url,payment_info?,existing}  body: {bot_id}
   GET    /api/orders            -> {orders:[{id,code,plan,amount,status,bot_name,wa_url?,note?}]}
   POST   /api/logout            -> 204
   Bot = {id,name,number,prefixes[],owner,status:'connected'|'pending'|'disconnected',
          shard,plan:'free'|'pro'|'vip'|'vvip',expires_at,created_at,link?}
   tier: 'free'|'pro'|'vip'|'vvip'|'premium'
   Kalau /api/me gagal dijangkau (belum ada backend), halaman jalan di mode demo. */
var LOGIN_URL='login.html';
/* =============================================== */

var $=function(i){return document.getElementById(i)};
var $$=function(q,r){return Array.prototype.slice.call((r||document).querySelectorAll(q))};
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}

/* ---------- Tema ---------- */
var root=document.documentElement,themeBtns=[$('theme'),$('theme2')];
function themeLabel(){themeBtns.forEach(function(b){b.setAttribute('aria-label',root.dataset.theme==='dark'?'Pakai mode terang':'Pakai mode gelap')})}
themeLabel();
themeBtns.forEach(function(b){b.addEventListener('click',function(){
  var t=root.dataset.theme==='dark'?'light':'dark';
  if(window.UIMotion)UIMotion.applyTheme(t,b);
  else{root.dataset.theme=t;try{localStorage.setItem('theme',t)}catch(e){}}
  themeLabel();
})});

/* ---------- Toast & salin ---------- */
var toastT;
function toast(msg){var t=$('toast');t.textContent=msg;t.classList.add('show');clearTimeout(toastT);toastT=setTimeout(function(){t.classList.remove('show')},2200)}
function copyText(txt){
  if(navigator.clipboard&&window.isSecureContext)return navigator.clipboard.writeText(txt);
  return new Promise(function(res,rej){
    var a=document.createElement('textarea');a.value=txt;a.style.cssText='position:fixed;opacity:0';document.body.appendChild(a);a.select();
    try{document.execCommand('copy')?res():rej()}catch(e){rej(e)}document.body.removeChild(a);
  });
}
document.addEventListener('click',function(e){
  var c=e.target.closest('[data-copy]');
  if(c)copyText(c.getAttribute('data-copy')).then(function(){toast('Tersalin')},function(){toast('Gagal menyalin, salin manual ya')});
});

/* ---------- Helper format ---------- */
var DAY=864e5;
function pad(n){return n<10?'0'+n:''+n}
function fmtDate(iso){if(!iso)return '—';var d=new Date(iso);return isNaN(d)?'—':d.toLocaleDateString('id-ID',{day:'numeric',month:'short',year:'numeric'})}
function daysLeft(iso){return Math.ceil((new Date(iso).getTime()-Date.now())/DAY)}
function fmtPhone(n){n=String(n||'');if(!n)return '\u2014';var m=n.match(/^(62)(\d{3})(\d{4})(\d{2,5})$/);return m?'+'+m[1]+' '+m[2]+' '+m[3]+' '+m[4]:'+'+n}
function normPhone(v){var d=String(v).replace(/\D/g,'');if(d.indexOf('00')===0)d=d.slice(2);if(d[0]==='0')d='62'+d.slice(1);if(d.indexOf('620')===0)d='62'+d.slice(3);return d}
function okPhone(d){return d.length>=8&&d.length<=15&&d[0]!=='0'}
function splitPhoneParts(v){
  var d=String(v||'').replace(/\D/g,'');
  if(d.indexOf('00')===0)d=d.slice(2);
  if(!d)return {cc:'62',loc:''};
  if(d[0]==='0')return {cc:'62',loc:d.replace(/^0+/,'').slice(0,13)};
  var known=['852','853','886','971','966','234','673','855','856','670','62','60','65','63','66','84','81','82','86','91','44','61','49','33','31','39','34','55','52','1','7'];
  for(var i=0;i<known.length;i++){
    var k=known[i];
    if(d.indexOf(k)===0&&d.length>k.length)return {cc:k,loc:d.slice(k.length).replace(/^0+/,'').slice(0,14)};
  }
  return {cc:'62',loc:d.replace(/^0+/,'').slice(0,14)};
}
function phoneCcEl(inp){var w=inp&&inp.closest('.phone-split');return w?w.querySelector('.phone-cc-in'):null}
function readPhoneSplit(inp){
  if(!inp)return '';
  var ccIn=phoneCcEl(inp),cc=String((ccIn&&ccIn.value)||'62').replace(/\D/g,'').replace(/^0+/,'');
  var loc=String(inp.value||'').replace(/\D/g,'').replace(/^0+/,'');
  if(!cc||!loc)return '';
  return (cc+loc).slice(0,15);
}
function fillPhoneSplit(inp,full){
  if(!inp)return;
  var p=splitPhoneParts(full),ccIn=phoneCcEl(inp);
  if(ccIn)ccIn.value=p.cc||'62';
  inp.value=p.loc||'';
}
function shakePhone(inp){var w=inp&&inp.closest('.phone-split');if(!w)return;w.classList.remove('shake');void w.offsetWidth;w.classList.add('shake');clearTimeout(w._st);w._st=setTimeout(function(){w.classList.remove('shake')},240)}
function bindPhoneInput(inp){
  if(!inp||inp._phBound)return;inp._phBound=true;
  var ccIn=phoneCcEl(inp);
  if(ccIn&&!ccIn._ccBound){
    ccIn._ccBound=true;
    ccIn.addEventListener('keydown',function(e){
      if(e.ctrlKey||e.metaKey||e.altKey)return;
      if(e.key==='0'&&(ccIn.selectionStart||0)===0){e.preventDefault();return}
      if(e.key&&e.key.length===1&&!/^\d$/.test(e.key))e.preventDefault();
    });
    ccIn.addEventListener('input',function(){
      var d=ccIn.value.replace(/\D/g,'').replace(/^0+/,'').slice(0,4);
      if(ccIn.value!==d)ccIn.value=d;
      inp.dispatchEvent(new Event('input'));
    });
    ccIn.addEventListener('blur',function(){
      if(!ccIn.value.trim()){ccIn.value='62';inp.dispatchEvent(new Event('input'))}
    });
  }
  inp.addEventListener('keydown',function(e){
    if(e.ctrlKey||e.metaKey||e.altKey)return;
    if(e.key==='0'&&(inp.selectionStart||0)===0){e.preventDefault();shakePhone(inp);return}
    if(e.key&&e.key.length===1&&!/^\d$/.test(e.key))e.preventDefault();
  });
  inp.addEventListener('input',function(){
    var raw=inp.value,hasPlus=raw.trim().indexOf('+')===0,d=raw.replace(/\D/g,'');
    var hadLeadZero=/^0/.test(d);
    if(hasPlus&&d.length>4){
      var p=splitPhoneParts(d);
      if(ccIn)ccIn.value=p.cc;
      d=p.loc;
    }else{
      var curCc=String((ccIn&&ccIn.value)||'').replace(/\D/g,'');
      if(curCc&&d.indexOf(curCc)===0&&d.length>curCc.length+6)d=d.slice(curCc.length);
      d=d.replace(/^0+/,'').slice(0,14);
    }
    if(inp.value!==d)inp.value=d;
    if(hadLeadZero)shakePhone(inp);
  });
}
var PLAN={free:'Gratis',pro:'Jadibot Pro',vip:'VIP',vvip:'VVIP'};
var TIER={free:'Gratis',pro:'Jadibot Pro',vip:'VIP',vvip:'VVIP',premium:'Premium'};
var STATUS={connected:{c:'ok',t:'Terhubung'},pending:{c:'wait',t:'Menunggu tautan'},disconnected:{c:'off',t:'Terputus'}};

/* ---------- Lapisan API (+ demo) ---------- */
var DEMO=false;
function http(method,url,body,retried){
  var o={method:method,credentials:'same-origin',headers:{}};
  if(body){o.headers['Content-Type']='application/json';o.body=JSON.stringify(body)}
  if(method!=='GET'){var m=document.cookie.match(/(?:^|;\s*)neyhra_csrf=([^;]+)/);if(m)o.headers['x-csrf-token']=decodeURIComponent(m[1])}
  return fetch(url,o).catch(function(err){if(err instanceof TypeError)err.message='Tidak bisa terhubung ke server. Cek koneksimu.';throw err}).then(function(res){
    if(res.status===401){location.href=LOGIN_URL;throw new Error('Sesi berakhir')}
    if(res.status===403&&method!=='GET'&&!retried){
      return fetch('/api/me?refresh_csrf=1',{credentials:'same-origin'}).then(function(){return http(method,url,body,true)});
    }
    if(res.status===404)return res.json().catch(function(){return null}).then(function(j){var e=new Error(j&&j.error||'Endpoint tidak ditemukan');e.noBackend=!(j&&j.error);throw e});
    if(!res.ok)return res.json().catch(function(){return{}}).then(function(j){throw new Error(j.error||'Terjadi kesalahan, coba lagi')});
    return res.status===204?null:res.json();
  });
}
var demo={
  user:{account_id:'NH-D3M0X9K2',name:'Pengguna Demo',email:'demo@example.com',picture:null,tier:'premium',tier_until:new Date(Date.now()+20*DAY).toISOString(),wa_number:'6281298765432',wa_verified_at:new Date(Date.now()-5*DAY).toISOString(),is_admin:true},
  bots:[
    {id:'d1',name:'NeyhraBot Utama',number:'6281234567890',prefixes:['!','.'],owner:'6281298765432',status:'connected',shard:1,plan:'pro',expires_at:new Date(Date.now()+18*DAY).toISOString(),created_at:new Date(Date.now()-40*DAY).toISOString(),is_mine:true},
    {id:'d2',name:'Bot Grup Kampus',number:'6285711112222',prefixes:['#'],owner:'6281298765432',status:'disconnected',shard:2,plan:'free',expires_at:null,created_at:new Date(Date.now()-9*DAY).toISOString(),is_mine:true},
    {id:'d3',name:'Bot Toko Budi',number:'6285799990000',prefixes:['.'],owner:'6285799990000',status:'connected',shard:1,plan:'vip',expires_at:new Date(Date.now()+12*DAY).toISOString(),created_at:new Date(Date.now()-4*DAY).toISOString(),is_mine:false,owner_info:{account_id:'NH-B7P2Q4R8',name:'Budi Santoso',email:'budi@example.com',wa_number:'6285799990000'}}
  ]
};
function later(v){return new Promise(function(r){setTimeout(function(){r(JSON.parse(JSON.stringify(v)))},300)})}
function randCode(){var a='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',s='';for(var i=0;i<8;i++)s+=a[Math.floor(Math.random()*a.length)];return s}
var api={
  me:function(){return DEMO?later(demo.user):http('GET','/api/me')},
  requestWaOtp:function(phone){
    if(!DEMO)return http('POST','/api/me/wa/request',{phone:phone});
    demo._otp={phone:normPhone(phone),code:'123456'};
    return later({ok:true,phone:demo._otp.phone,expires_in:300,cooldown:60,demo_code:'123456'});
  },
  verifyWaOtp:function(code){
    if(!DEMO)return http('POST','/api/me/wa/verify',{code:code});
    if(!demo._otp||String(code).replace(/\D/g,'')!==demo._otp.code)return Promise.reject(new Error('Kode OTP salah (demo: 123456)'));
    demo.user.wa_number=demo._otp.phone;demo.user.wa_verified_at=new Date().toISOString();delete demo._otp;
    return later({ok:true,wa_number:demo.user.wa_number,wa_verified_at:demo.user.wa_verified_at});
  },
  unlinkWa:function(){
    if(!DEMO)return http('DELETE','/api/me/wa');
    demo.user.wa_number=null;demo.user.wa_verified_at=null;
    return later({ok:true});
  },
  bots:function(scope,q){
    if(!DEMO){
      var qs=[];
      if(scope==='all')qs.push('scope=all');
      if(q)qs.push('q='+encodeURIComponent(q));
      return http('GET','/api/bots'+(qs.length?'?'+qs.join('&'):''));
    }
    var list=scope==='all'?demo.bots:demo.bots.filter(function(b){return b.is_mine!==false});
    var nd=String(q||'').trim().toLowerCase();
    if(nd)list=list.filter(function(b){return [b.name,b.number,b.id,b.owner,b.owner_info&&b.owner_info.account_id,b.owner_info&&b.owner_info.name,b.owner_info&&b.owner_info.wa_number].filter(Boolean).join(' ').toLowerCase().indexOf(nd)>-1});
    return later({scope:scope||'mine',bots:list});
  },
  bot:function(id){return DEMO?later(demo.bots.filter(function(b){return b.id===id})[0]||{}):http('GET','/api/bots/'+encodeURIComponent(id))},
  create:function(p){
    if(!DEMO)return http('POST','/api/bots',p);
    var bot={id:'d'+Date.now(),name:p.name,mode:p.mode==='store'?'store':'classic',number:p.method==='pairing'?p.number:null,prefixes:p.prefixes,owner:p.owner,owners:p.owners||[p.owner],status:'pending',shard:null,plan:'free',expires_at:null,created_at:new Date().toISOString()};
    bot.link={method:p.method,code:p.method==='pairing'?(p.pairing_code||'NEYHRAXD'):null,qr:null};
    demo.bots.unshift(bot);
    setTimeout(function(){bot.status='connected';bot.shard=1+Math.floor(Math.random()*2);if(!bot.number)bot.number='6281200000000';delete bot.link},9000);
    return later({bot:bot,link:bot.link});
  },
  updateBot:function(id,b){
    if(!DEMO)return http('PUT','/api/bots/'+encodeURIComponent(id),b);
    var cur=demo.bots.filter(function(x){return x.id===id})[0];
    if(cur){
      if(b.name!==undefined)cur.name=b.name;
      if(b.mode==='classic'||b.mode==='store')cur.mode=b.mode;
      if(b.prefixes!==undefined)cur.prefixes=b.prefixes.slice();
      if(b.owners!==undefined){cur.owners=b.owners.slice();cur.owner=b.owners[0]||null}
      if(b.allow_self!==undefined)cur.allow_self=!!b.allow_self;
      if(b.paused!==undefined)cur.paused=!!b.paused;
    }
    return later(cur||{});
  },
  repair:function(id,p){
    if(!DEMO)return http('POST','/api/bots/'+encodeURIComponent(id)+'/repair',p||{});
    var cur=demo.bots.filter(function(x){return x.id===id})[0];
    if(!cur)return Promise.reject(new Error('Bot tidak ditemukan'));
    cur.status='pending';
    var m=(p&&p.method==='qr')?'qr':'pairing';
    cur.link={method:m,code:m==='pairing'?((p&&p.pairing_code)||'NEYHRAXD'):null,qr:null,expiresAt:new Date(Date.now()+180000).toISOString()};
    setTimeout(function(){cur.status='connected';cur.logged_out_at=null;cur.delete_at=null;delete cur.link},7000);
    return later({ok:true,bot:cur,link:cur.link});
  },
  del:function(id){if(!DEMO)return http('DELETE','/api/bots/'+encodeURIComponent(id));demo.bots=demo.bots.filter(function(b){return b.id!==id});return later(null)},
  recreate:function(id){
    if(!DEMO)return http('POST','/api/bots/'+encodeURIComponent(id)+'/recreate',{});
    var cur=demo.bots.filter(function(x){return x.id===id})[0];
    if(!cur)return Promise.reject(new Error('Bot tidak ditemukan'));
    delete cur.panel_missing;cur.status='pending';
    return later({ok:true,inserted:true});
  },
  checkout:function(id){return DEMO?later({id:'o1',code:'NB-DEMO23',amount:10000,status:'pending',wa_url:'https://wa.me/6281234567890',payment_info:null,demo:true}):http('POST','/api/pro/checkout',{bot_id:id})},
  orders:function(){return DEMO?later({orders:[]}):http('GET','/api/orders')},
  logout:function(){return DEMO?later(null):http('POST','/api/logout')},
  groups:function(id,refresh){
    if(DEMO)return later({groups:demoGroups(id),synced_at:new Date().toISOString()});
    var u='/api/bots/'+encodeURIComponent(id)+'/groups';return refresh?http('POST',u+'/refresh'):http('GET',u);
  },
  setGroup:function(id,gid,on){
    if(!DEMO)return http('PUT','/api/bots/'+encodeURIComponent(id)+'/groups/'+encodeURIComponent(gid),{enabled:on});
    demoGroups(id).forEach(function(g){if(g.id===gid)g.enabled=on});return later({ok:true});
  },
  setAllGroups:function(id,on){
    if(!DEMO)return http('PUT','/api/bots/'+encodeURIComponent(id)+'/groups',{enabled:on});
    demoGroups(id).forEach(function(g){g.enabled=on});return later({ok:true});
  },
  setPluginsBulk:function(id,gid,on,keys,kind){
    if(!DEMO)return http('PUT','/api/bots/'+encodeURIComponent(id)+'/groups/'+encodeURIComponent(gid)+'/plugins',{enabled:on,keys:keys,kind:kind});
    var st=demo.plug[gid]=demo.plug[gid]||{};keys.forEach(function(k){st[k]=Object.assign({},st[k],{enabled:on})});return later({ok:true});
  },
  catalog:function(fresh){
    if(DEMO)return fetch('/catalog-demo.json').then(function(r){if(!r.ok)throw new Error('Gagal memuat katalog demo');return r.json()});
    return http('GET','/api/catalog'+(fresh?'?fresh=1':''));
  },
  plugins:function(id,gid){
    if(!DEMO)return http('GET','/api/bots/'+encodeURIComponent(id)+'/groups/'+encodeURIComponent(gid)+'/plugins');
    var isGl=(gid==='__global__'),st=demo.plug[gid]||{},gl=isGl?{}:(demo.plug['__global__']||{});
    return later({
      isGlobal:isGl,
      plugins:ITEMS.map(function(p){
        var g=st[p.key],gb=gl[p.key];
        if(isGl)return{key:p.key,enabled:!!(g&&g.enabled),config:(g&&g.config)||null,inherited:false,hasOverride:!!g};
        var en=g?!!g.enabled:(gb?!!gb.enabled:false);
        var cfg=(g&&g.config!=null)?g.config:((gb&&gb.config)||null);
        return{key:p.key,enabled:en,config:cfg,inherited:!g&&!!gb,hasOverride:!!g,globalEnabled:!!(gb&&gb.enabled)};
      })
    });
  },
  setPlugin:function(id,gid,key,body){
    if(!DEMO)return http('PUT','/api/bots/'+encodeURIComponent(id)+'/groups/'+encodeURIComponent(gid)+'/plugins/'+encodeURIComponent(key),body);
    var st=demo.plug[gid]=demo.plug[gid]||{};
    if(body&&body.reset===true&&gid!=='__global__'){
      delete st[key];
      var gb=(demo.plug['__global__']||{})[key];
      return later({ok:true,reset:true,enabled:!!(gb&&gb.enabled),config:(gb&&gb.config)||null});
    }
    st[key]=Object.assign({},st[key],body);return later({ok:true});
  },
  customCmds:function(id){
    if(!DEMO)return http('GET','/api/bots/'+encodeURIComponent(id)+'/commands');
    demo.custom=demo.custom||{};
    if(!demo.custom[id])demo.custom[id]=[];
    var seen={},pl=[];
    ITEMS.forEach(function(it){
      var pk=it.parent||it.key;
      if(seen[pk]||!Array.isArray(it.commands)||!it.commands.length)return;
      seen[pk]=1;pl.push({key:pk,name:it.name,commands:it.commands.slice()});
    });
    return later({eligible:true,max:20,plugins:pl,custom:demo.custom[id].slice()});
  },
  vipOrder:function(id,gid,tier){return DEMO?later({code:'GV-DEMO23',amount:tier==='vip'?19000:30000,wa_url:'https://wa.me/6281234567890',demo:true}):http('POST','/api/bots/'+encodeURIComponent(id)+'/groups/'+encodeURIComponent(gid)+'/vip-order',{tier:tier})},
  setCustom:function(id,b){
    if(!DEMO)return http('PUT','/api/bots/'+encodeURIComponent(id)+'/commands',b);
    demo.custom=demo.custom||{};var arr=demo.custom[id]=demo.custom[id]||[];
    var i=arr.findIndex(function(x){return x.name===b.name});
    if(i>-1)arr[i]=Object.assign({},b);else arr.unshift(Object.assign({},b));
    return later({ok:true});
  },
  delCustom:function(id,n){
    if(!DEMO)return http('DELETE','/api/bots/'+encodeURIComponent(id)+'/commands?name='+encodeURIComponent(n));
    demo.custom=demo.custom||{};
    demo.custom[id]=(demo.custom[id]||[]).filter(function(x){return x.name!==n});
    return later({ok:true});
  },
  resetLb:function(id,gid){
    if(!DEMO)return http('DELETE','/api/bots/'+encodeURIComponent(id)+'/leaderboard?group='+encodeURIComponent(gid));
    return later({ok:true});
  },
  leaderboard:function(id,gid){
    if(!DEMO)return http('GET','/api/bots/'+encodeURIComponent(id)+'/leaderboard?group='+encodeURIComponent(gid));
    return later({entries:demoLb(id,gid)});
  },
  store:function(id,group){
    var g=(group&&group!=='__global__')?String(group):null;
    if(!DEMO)return http('GET','/api/bots/'+encodeURIComponent(id)+'/store'+(g?'?group='+encodeURIComponent(g):''));
    demo.store=demo.store||{};
    if(!demo.store[id])demo.store[id]={
      products:[{category:'am',section:'Aplikasi',detail:'Halo {user}!\nAlight Motion Premium 1 Bulan: Rp15.000\nKetik *payment* untuk lanjut order.'}],
      groupProducts:{},
      payments:[{name:'dana',value:'081234567890 a.n Toko'}],
      groupPayments:{},
      renderConfig:JSON.parse(JSON.stringify({catalog:STORE_DEF.catalog,payment:STORE_DEF.payment,orderStatus:STORE_DEF.orderStatus,groupNotify:STORE_DEF.groupNotify})),
      antipm:{enabled:false,action:'block',warn:true,notifyOwner:true,warnCooldownSec:60,warnText:''},autoreactsw:{enabled:false,emojis:'🔥, ❤️, 😍, 👍, ✨, 👏, 😂',readOnly:false,delaySec:2,excludeNumbers:''},autoread:{enabled:false,scope:'all',delaySec:1},
      trustedPm:[],
      self:{global:false,groups:{}},
      groupNotifyEnabled:false,
      qrisEnabled:true,
      disabledCmds:[],
      groupDisabledCmds:{},
      qrisUpdatedAt:null
    };
    var st=demo.store[id];
    var buildMerged=function(baseArr,gMap,keyField){
      var gm=(g&&gMap[g])||{};
      var byKey={},hidden=[];
      baseArr.forEach(function(it){
        var k=String(it[keyField]).toLowerCase();
        var ov=gm[k];
        if(ov&&ov.deleted){hidden.push(Object.assign({},it,{source:'global'}));return}
        if(ov){byKey[k]=Object.assign({},ov,{source:'override'})}
        else{byKey[k]=Object.assign({},it,{source:'global'})}
      });
      Object.keys(gm).forEach(function(k){
        var ov=gm[k];
        if(ov&&!ov.deleted&&!byKey[k])byKey[k]=Object.assign({},ov,{source:'group'});
      });
      return{list:Object.keys(byKey).map(function(k){return byKey[k]}),hidden:hidden};
    };
    var prodRes=g?buildMerged(st.products,st.groupProducts,'category'):{list:st.products.map(function(x){return Object.assign({},x,{source:'global'})}),hidden:[]};
    var payRes=g?buildMerged(st.payments,st.groupPayments,'name'):{list:st.payments.map(function(x){return Object.assign({},x,{source:'global'})}),hidden:[]};
    var gOv=(g&&st.groupDisabledCmds[g])||{};
    var effDis=st.disabledCmds.slice();
    Object.keys(gOv).forEach(function(k){
      var idx=effDis.indexOf(k);
      if(gOv[k]&&idx===-1)effDis.push(k);
      else if(!gOv[k]&&idx>-1)effDis.splice(idx,1);
    });
    return later({
      group:g||'__global__',
      products:prodRes.list,
      hiddenProducts:prodRes.hidden,
      payments:payRes.list,
      hiddenPayments:payRes.hidden,
      renderConfig:st.renderConfig,
      antipm:st.antipm,autoreactsw:st.autoreactsw,autoread:st.autoread,
      trustedPm:st.trustedPm,
      self:st.self,
      groupNotifyEnabled:st.groupNotifyEnabled,
      qrisEnabled:st.qrisEnabled,
      disabledCmds:effDis,
      globalDisabledCmds:st.disabledCmds.slice(),
      groupDisabledCmdOverrides:Object.assign({},gOv),
      qrisUpdatedAt:st.qrisUpdatedAt
    });
  },
  setStoreProduct:function(id,b){
    if(!DEMO)return http('PUT','/api/bots/'+encodeURIComponent(id)+'/store/products',b);
    var g=(b&&b.group&&b.group!=='__global__')?String(b.group):null;
    return api.store(id,g).then(function(){
      var st=demo.store[id],k=String(b.category||'').trim().toLowerCase(),sec=String(b.section||'').trim();
      if(!g){
        var i=st.products.findIndex(function(x){return x.category.toLowerCase()===k});
        if(i>-1)st.products[i]={category:b.category,detail:b.detail,section:sec};else st.products.push({category:b.category,detail:b.detail,section:sec});
      }else{
        var gm=st.groupProducts[g]=st.groupProducts[g]||{};
        if(b.restore===true)delete gm[k];
        else gm[k]={category:b.category,detail:b.detail,section:sec,deleted:false};
      }
      return api.store(id,g).then(function(r){return{ok:true,products:r.products,hiddenProducts:r.hiddenProducts}});
    });
  },
  delStoreProduct:function(id,cat,group,alsoGlobal){
    var g=(group&&group!=='__global__')?String(group):null;
    if(!DEMO){
      var q='?category='+encodeURIComponent(cat)+(g?'&group='+encodeURIComponent(g):'')+(alsoGlobal?'&alsoGlobal=1':'');
      return http('DELETE','/api/bots/'+encodeURIComponent(id)+'/store/products'+q);
    }
    return api.store(id,g).then(function(){
      var st=demo.store[id],k=String(cat||'').trim().toLowerCase();
      if(!g||alsoGlobal){
        st.products=st.products.filter(function(x){return x.category.toLowerCase()!==k});
        Object.keys(st.groupProducts).forEach(function(gid){if(st.groupProducts[gid])delete st.groupProducts[gid][k]});
      }else{
        var gm=st.groupProducts[g]=st.groupProducts[g]||{};
        var inGl=st.products.some(function(x){return x.category.toLowerCase()===k});
        if(inGl)gm[k]={category:cat,detail:'',deleted:true};else delete gm[k];
      }
      return api.store(id,g).then(function(r){return{ok:true,products:r.products,hiddenProducts:r.hiddenProducts}});
    });
  },
  setStorePayment:function(id,b){
    if(!DEMO)return http('PUT','/api/bots/'+encodeURIComponent(id)+'/store/payments',b);
    var g=(b&&b.group&&b.group!=='__global__')?String(b.group):null;
    return api.store(id,g).then(function(){
      var st=demo.store[id],k=String(b.name||'').trim().toLowerCase();
      if(!g){
        var i=st.payments.findIndex(function(x){return x.name===k});
        if(i>-1)st.payments[i]={name:k,value:b.value};else st.payments.push({name:k,value:b.value});
      }else{
        var gm=st.groupPayments[g]=st.groupPayments[g]||{};
        if(b.restore===true)delete gm[k];
        else gm[k]={name:k,value:b.value,deleted:false};
      }
      return api.store(id,g).then(function(r){return{ok:true,payments:r.payments,hiddenPayments:r.hiddenPayments}});
    });
  },
  delStorePayment:function(id,name,group,alsoGlobal){
    var g=(group&&group!=='__global__')?String(group):null;
    if(!DEMO){
      var q='?name='+encodeURIComponent(name)+(g?'&group='+encodeURIComponent(g):'')+(alsoGlobal?'&alsoGlobal=1':'');
      return http('DELETE','/api/bots/'+encodeURIComponent(id)+'/store/payments'+q);
    }
    return api.store(id,g).then(function(){
      var st=demo.store[id],k=String(name||'').trim().toLowerCase();
      if(!g||alsoGlobal){
        st.payments=st.payments.filter(function(x){return x.name!==k});
        Object.keys(st.groupPayments).forEach(function(gid){if(st.groupPayments[gid])delete st.groupPayments[gid][k]});
      }else{
        var gm=st.groupPayments[g]=st.groupPayments[g]||{};
        var inGl=st.payments.some(function(x){return x.name===k});
        if(inGl)gm[k]={name:k,value:'',deleted:true};else delete gm[k];
      }
      return api.store(id,g).then(function(r){return{ok:true,payments:r.payments,hiddenPayments:r.hiddenPayments}});
    });
  },
  setStoreSettings:function(id,b){
    if(!DEMO)return http('PUT','/api/bots/'+encodeURIComponent(id)+'/store/settings',b);
    var g=(b&&b.group&&b.group!=='__global__')?String(b.group):null;
    return api.store(id,g).then(function(){
      var st=demo.store[id];
      if(b.antipm)st.antipm=Object.assign({},st.antipm,b.antipm);
      if(b.autoreactsw)st.autoreactsw=Object.assign({},st.autoreactsw,b.autoreactsw);
      if(b.autoread)st.autoread=Object.assign({},st.autoread,b.autoread);
      if(b.self)st.self=Object.assign({},st.self,b.self);
      if(typeof b.groupNotifyEnabled==='boolean')st.groupNotifyEnabled=b.groupNotifyEnabled;
      if(typeof b.qrisEnabled==='boolean')st.qrisEnabled=b.qrisEnabled;
      if(g){
        if(b.resetDisabledCmds===true){delete st.groupDisabledCmds[g]}
        else if(b.cmdOverride&&b.cmdOverride.key){
          var gm=st.groupDisabledCmds[g]=st.groupDisabledCmds[g]||{};
          if(b.cmdOverride.disabled===null||b.cmdOverride.disabled===undefined)delete gm[b.cmdOverride.key];
          else gm[b.cmdOverride.key]=!!b.cmdOverride.disabled;
        }else if(Array.isArray(b.disabledCmds)){
          var gm2={};
          STORE_CMD_DEFS.forEach(function(c){
            var want=b.disabledCmds.indexOf(c.key)>-1,base=st.disabledCmds.indexOf(c.key)>-1;
            if(want!==base)gm2[c.key]=want;
          });
          if(Object.keys(gm2).length)st.groupDisabledCmds[g]=gm2;else delete st.groupDisabledCmds[g];
        }
      }else if(Array.isArray(b.disabledCmds)){st.disabledCmds=b.disabledCmds.slice()}
      if(b.renderConfig){
        Object.keys(b.renderConfig).forEach(function(k){
          st.renderConfig[k]=Object.assign({},st.renderConfig[k],b.renderConfig[k]);
        });
      }
      return {ok:true};
    });
  },
  setStoreQris:function(id,data){
    if(!DEMO)return http('PUT','/api/bots/'+encodeURIComponent(id)+'/store/qris',{data:data});
    return later({ok:true,qrisUpdatedAt:new Date().toISOString()});
  },
  setMenuImage:function(id,data){
    if(!DEMO)return http('PUT','/api/bots/'+encodeURIComponent(id)+'/menu-image',{data:data});
    demo.menuImg=demo.menuImg||{};demo.menuImg[id]=data;
    return later({ok:true,updatedAt:new Date().toISOString()});
  },
  delMenuImage:function(id){
    if(!DEMO)return http('DELETE','/api/bots/'+encodeURIComponent(id)+'/menu-image');
    if(demo.menuImg)delete demo.menuImg[id];
    return later({ok:true});
  },
  menuImageUrl:function(id){
    if(DEMO)return (demo.menuImg&&demo.menuImg[id])||'';
    return '/api/bots/'+encodeURIComponent(id)+'/menu-image?t='+Date.now();
  },
  logs:function(id,after){
    if(!DEMO)return http('GET','/api/bots/'+encodeURIComponent(id)+'/logs?after='+encodeURIComponent(after||0)+'&limit=150');
    demo.logs=demo.logs||{};
    if(!demo.logs[id]){
      var b=demo.bots.filter(function(x){return x.id===id})[0]||{name:id,mode:'classic'};
      var now=Date.now(),pfx=(b.prefixes&&b.prefixes[0])||'';
      demo.logs[id]=[
        {seq:1,ts:new Date(now-90000).toISOString(),level:'sys',text:'memulai bot "'+b.name+'" (mode: '+(b.mode||'classic')+')'},
        {seq:2,ts:new Date(now-70000).toISOString(),level:'sys',text:'bot connected'},
        {seq:3,ts:new Date(now-30000).toISOString(),level:'cmd',text:(b.mode==='store'?pfx+'list':pfx+'menu')+' oleh 6281234567890 (Grup)'}
      ];
    }
    var arr=demo.logs[id],a=Number(after)||0;
    var out=a>0?arr.filter(function(x){return x.seq>a}):arr.slice();
    return later({ok:true,botId:id,logs:out,lastSeq:arr.length?arr[arr.length-1].seq:0});
  },
  clearLogs:function(id){
    if(!DEMO)return http('DELETE','/api/bots/'+encodeURIComponent(id)+'/logs');
    demo.logs=demo.logs||{};demo.logs[id]=[];
    return later({ok:true});
  }
};
demo.groups={};demo.plug={};
var GN=[['Keluarga Besar',48],['Komunitas Mabar',212],['Kelas 12 IPA 2',36],['Alumni SMA 3 Medan',154],['Jual Beli Medan',489]];
var PEOPLE=['Budi','Sari','Andi','Dewi','Rizky','Putri','Fajar','Nadia','Dimas','Wulan','Hendra','Maya','Agus','Citra'];
function demoGroups(id){
  var b=demo.bots.filter(function(x){return x.id===id})[0];
  if(!b||b.status!=='connected')return [];
  if(!demo.groups[id])demo.groups[id]=GN.slice(0,id==='d1'?5:2).map(function(g,i){
    return{id:id+'-g'+(i+1),name:g[0],pfp:null,members:g[1],joined_at:new Date(Date.now()-(10+i*13)*DAY).toISOString(),enabled:i===0||i===1,tier:i===1?'vip':null};
  });
  return demo.groups[id];
}
function strSeed(s){var h=2166136261;for(var i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)}return h>>>0}
function rng(seed){return function(){seed|=0;seed=seed+0x6D2B79F5|0;var t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
function demoLb(id,gid){
  var gs=demoGroups(id),tg=gid==='global'?gs:gs.filter(function(g){return g.id===gid}),tot={};
  tg.forEach(function(g){var r=rng(strSeed(g.id));PEOPLE.forEach(function(n){if(r()<.7)tot[n]=(tot[n]||0)+Math.floor(r()*9000+200)})});
  return Object.keys(tot).map(function(n){return{name:n,xp:tot[n],level:Math.floor(Math.sqrt(tot[n]/40))}}).sort(function(a,b){return b.xp-a.xp});
}

/* ---------- State ---------- */
var ME=null,BOTS=[],BOTS_LOADED=false,BOT_SCOPE='mine',BOT_Q='',admQT=null;

/* ---------- Tab 1: daftar bot ---------- */
function row(k,v){return '<dt>'+k+'</dt><dd>'+v+'</dd>'}
function activeText(b){
  if(!b.expires_at||b.plan==='free')return 'Tanpa masa aktif';
  var d=daysLeft(b.expires_at);
  return (d>0?'Sisa '+d+' hari':'Berakhir')+' · '+fmtDate(b.expires_at);
}
function isStoreBot(b){return b&&b.mode==='store'}
function modeBadge(b){return '<span class="mode-badge'+(isStoreBot(b)?' store':'')+'">'+(isStoreBot(b)?'Store':'Classic')+'</span>'}
function botOwners(b){
  if(Array.isArray(b.owners)&&b.owners.length)return b.owners;
  return String(b.owner||'').split(/[,.\s]+/).map(function(s){return s.replace(/\D/g,'')}).filter(Boolean);
}
function botRows(b){
  // T-05: guard bentuk data di UI — prefixes bisa string JSON/null dari jalur lama;
  // normPrefixes selalu menghasilkan array (bug "b.prefixes.map is not a function").
  var pfx=DashUtils.normPrefixes(b.prefixes);
  var pref=pfx.length?pfx.map(function(p){return '<span class="cmd">'+esc(p)+'</span>'}).join(''):'<span class="hint" style="margin:0">Tanpa prefix</span>';
  var ows=botOwners(b),owTxt=ows.length?(esc(fmtPhone(ows[0]))+(ows.length>1?' <span class="hint" style="margin:0">(+'+(ows.length-1)+')</span>':'')):'—';
  return row('Prefix',pref)+
    row('Owner','<span class="mono">'+owTxt+'</span>')+
    row('Server',b.shard?'Shard '+pad(b.shard):'—')+
    row('Paket',esc(PLAN[b.plan]||'Gratis'))+
    row('Masa aktif',esc(activeText(b)))+
    row('Dibuat',esc(fmtDate(b.created_at)));
}
function botMode(st){return st==='connected'?'playful':st==='pending'?'bounce':'glitch'}
function ownerLabel(b){
  var oi=b&&b.owner_info;
  if(!oi)return 'Akun lain';
  return (oi.name||oi.email||'User')+(oi.account_id?' · '+oi.account_id:'');
}
function confirmDeleteBot(b){
  if(!b||b.is_mine!==false)return true;
  var typed=prompt('MODE MAINTENANCE: Kamu akan menghapus bot milik '+ownerLabel(b)+'.\nKetik nama bot "'+b.name+'" untuk konfirmasi hapus:');
  if(typed===null)return false;
  if(typed.trim()!==String(b.name||'').trim()){toast('Nama bot tidak cocok. Penghapusan dibatalkan.');return false}
  return true;
}
function logoutNoticeHtml(b){
  if(!b||b.status!=='disconnected')return '';
  if(!b.logged_out_at)return '';
  var delMs=b.delete_at?Date.parse(b.delete_at):(Date.parse(b.logged_out_at)+7*86400000);
  var leftDays=Math.max(1,Math.ceil((delMs-Date.now())/86400000));
  return '<div class="note-bar" style="margin-top:12px">⚠️ Perangkat dihapus / logout dari WhatsApp. Bot dimatikan otomatis dan akan <b>dihapus permanen dalam '+leftDays+' hari</b> jika tidak dipasangkan ulang.</div>';
}
function triggerRepair(b,method,btn){
  if(!b)return;
  var useMethod=(method==='qr'||!b.number)?'qr':'pairing';
  if(btn)btn.setAttribute('aria-busy','true');
  api.repair(b.id,{method:useMethod}).then(function(out){
    var nb=Object.assign({},b,(out&&out.bot)||{status:'pending'});
    var link=(out&&out.link)||nb.link||{method:useMethod};
    var idx=BOTS.findIndex(function(x){return x.id===b.id});
    if(idx>-1)BOTS[idx]=Object.assign({},BOTS[idx],nb);
    if(MODE==='bot'&&CUR&&CUR.id===b.id)closeBot();
    showLink(nb,link);
    select(1,true);
    toast(useMethod==='qr'?'QR Pairing ulang siap — silakan scan':'Kode Pairing ulang siap');
  }).catch(function(err){
    if(btn)btn.removeAttribute('aria-busy');
    toast(err.message||'Gagal memulai pairing ulang');
  });
}
function botCard(b){
  var st=STATUS[b.status]||STATUS.disconnected,pend=b.status==='pending',off=b.status==='disconnected',other=b.is_mine===false,miss=b.panel_missing;
  if(miss)st={c:'warn',t:'Hilang di panel'};
  else if(b.status==='connected'&&b.paused)st={c:'pause',t:'Dijeda (Tertaut)'};
  var oi=b.owner_info||{};
  var owTag=other?'<div class="owner-tag" title="'+esc(oi.name||'User')+'"><span class="ot-l">Milik</span><b class="ot-n">'+esc(oi.name||'User')+'</b>'+(oi.account_id?'<code>'+esc(oi.account_id)+'</code>':'')+'</div>':'';
  var missTag=miss?'<div class="owner-tag note">Data bot ini hilang di panel, tapi kepemilikan masih tersimpan di web. Klik Pulihkan untuk membuatnya lagi.</div>':'';
  var main=miss?'<button type="button" class="btn sm main" data-act="recreate">Pulihkan</button>':'<button type="button" class="btn sm main" data-act="open">'+(other?'Maintenance bot':'Kelola bot')+'</button>';
  var acts=main+
    (pend?'<button type="button" class="btn alt sm" data-act="link">Lihat kode / QR</button>':'')+
    ((off||pend)&&!miss?'<button type="button" class="btn alt sm" data-act="repair">Pairing ulang</button>'+(b.number?'<button type="button" class="btn alt sm" data-act="repair_qr">Via QR</button>':''):'');
  return '<article class="card bot" data-id="'+esc(b.id)+'">'+
    '<div class="bot-top"><div class="bot-av"><div data-robot data-mode="'+botMode(b.status)+'" data-size="48" data-float="false" data-label="Maskot '+esc(b.name)+'"></div></div>'+
    '<span class="pill st-'+st.c+'"><i class="dot '+st.c+'"></i>'+st.t+'</span></div>'+
    '<div class="bot-id"><h3 title="'+esc(b.name)+'">'+esc(b.name)+'</h3>'+
      '<div class="bot-meta">'+modeBadge(b)+'<span class="mono num">'+(b.number?esc(fmtPhone(b.number)):'Nomor belum tertaut')+'</span></div>'+
      owTag+missTag+'</div>'+
    '<dl class="kv">'+botRows(b)+'</dl>'+
    logoutNoticeHtml(b)+
    '<div class="bot-foot"><div class="bot-acts">'+acts+'</div>'+
      '<div class="bot-del"><span class="ask"><button type="button" class="ghost danger" data-act="ask">Hapus bot</button></span>'+
      '<span class="confirm">'+(other?'Hapus bot user ini?':'Hapus bot ini?')+'<button type="button" class="btn sm" data-act="del">Ya, hapus</button><button type="button" class="ghost" data-act="cancel">Batal</button></span></div>'+
    '</div></article>';
}
function syncAdminBotBar(){
  var isAdm=!!(ME&&ME.is_admin);
  var bar=$('admBotBar'),qEl=$('admBotQ');
  if(bar)bar.hidden=!isAdm;
  if(qEl)qEl.hidden=!(isAdm&&BOT_SCOPE==='all');
}
function renderBots(){
  syncAdminBotBar();
  var box=$('bots'),n=BOTS.length,on=BOTS.filter(function(b){return b.status==='connected'}).length;
  // T-05: satu kartu data jelek -> kartu error individual, daftar lain tetap tampil
  box.innerHTML=DashUtils.safeMap(BOTS,botCard,function(b){
    return '<article class="card bot" data-id="'+esc(b&&b.id||'?')+'"><h3>Bot ini gagal dirender</h3><p class="hint">Datanya rusak. Coba muat ulang; bila tetap, hubungi admin.</p></article>';
  }).join('');
  var emptyEl=$('empty');
  if(BOT_SCOPE==='all'){
    emptyEl.hidden=true;
    if(!n)box.innerHTML='<div class="card empty"><h3>Tidak ada bot ditemukan</h3><p>'+(BOT_Q?'Tidak ada bot yang cocok dengan pencarian "'+esc(BOT_Q)+'".':'Belum ada bot terdaftar di server.')+'</p></div>';
    $('botSum').textContent='Mode Maintenance · '+n+' bot ('+on+' terhubung)';
  }else{
    emptyEl.hidden=n>0;
    $('botSum').textContent=n?n+' bot · '+on+' terhubung':'Belum ada bot yang dibuat.';
  }
  if(ME)renderProfile();
  renderGuide();
}
var loadSeq=0,BOT_CACHE={mine:null,all:null};
function filterBotsLocal(list,sc){
  if(sc!=='all')return list.slice();
  var q=(BOT_Q||'').trim().toLowerCase();
  if(!q)return list.slice();
  return list.filter(function(b){
    var hay=[b.name,b.id,b.number,b.owner_name,b.owner_email,b.owner_account_id,b.plan,b.mode].join(' ').toLowerCase();
    return hay.indexOf(q)>-1;
  });
}
function loadBots(force){
  var sc=(ME&&ME.is_admin)?BOT_SCOPE:'mine';
  if(!force&&BOT_CACHE[sc]!==null){
    BOTS=filterBotsLocal(BOT_CACHE[sc],sc);
    BOTS_LOADED=true;
    renderBots();
    refreshCur();
    return Promise.resolve();
  }
  var seq=++loadSeq,rbtn=$('botsRefresh');
  if(rbtn)rbtn.setAttribute('aria-busy','true');
  return api.bots(sc,'').then(function(r){
    if(seq!==loadSeq)return;
    var raw=(r&&r.bots)||(Array.isArray(r)?r:[]);
    BOT_CACHE[sc]=raw;
    BOTS=filterBotsLocal(raw,sc);
    BOTS_LOADED=true;
    renderBots();
    refreshCur();
  }).catch(function(e){
    $('botSum').textContent='Gagal memuat bot: '+e.message;
  }).then(function(){
    if(rbtn)rbtn.removeAttribute('aria-busy');
  });
}
if($('botsRefresh'))$('botsRefresh').addEventListener('click',function(){
  loadBots(true).then(function(){toast('Daftar bot diperbarui')});
});
$$('input[name=botScope]').forEach(function(r){
  r.addEventListener('change',function(){
    BOT_SCOPE=r.value==='all'?'all':'mine';
    syncAdminBotBar();
    loadBots(false);
  });
});
if($('admBotQ'))$('admBotQ').addEventListener('input',function(){
  BOT_Q=$('admBotQ').value;
  clearTimeout(admQT);
  admQT=setTimeout(function(){if(BOT_SCOPE==='all')loadBots(false)},90);
});
$('bots').addEventListener('click',function(e){
  var btn=e.target.closest('[data-act]'),card=e.target.closest('.bot');
  if(!card)return;
  var id=card.getAttribute('data-id');
  if(!btn){if(!e.target.closest('button,a')&&!card.classList.contains('asking'))openHash(id,'profil');return}
  if(btn.getAttribute('aria-busy')==='true')return;var act=btn.getAttribute('data-act');
  if(act==='open')openHash(id,'profil');
  else if(act==='ask')card.classList.add('asking');
  else if(act==='cancel')card.classList.remove('asking');
  else if(act==='del'){
    var target=BOTS.filter(function(x){return x.id===id})[0];
    if(!confirmDeleteBot(target))return;
    btn.setAttribute('aria-busy','true');
    api.del(id).then(function(){delete APP_CACHE[id];BOT_CACHE.mine=null;BOT_CACHE.all=null;toast('Bot dihapus');return loadBots(true)}).catch(function(err){btn.removeAttribute('aria-busy');toast(err.message)});
  }else if(act==='link'){
    openLink(id);
  }else if(act==='repair'||act==='repair_qr'){
    var tb=BOTS.filter(function(x){return x.id===id})[0];
    triggerRepair(tb,act==='repair_qr'?'qr':'pairing',btn);
  }else if(act==='recreate'){
    if(!confirm('Pulihkan bot ini ke panel? Data bot dibuat ulang dari web (ID sama), lalu kamu bisa pairing ulang untuk menghubungkan WhatsApp.'))return;
    btn.setAttribute('aria-busy','true');
    api.recreate(id).then(function(){delete APP_CACHE[id];BOT_CACHE.mine=null;BOT_CACHE.all=null;toast('Bot dipulihkan ke panel — lanjut Pairing Ulang');return loadBots(true)}).catch(function(err){btn.removeAttribute('aria-busy');toast(err.message,true)});
  }
});

/* ---------- Tab 2: form buat bot ---------- */
var prefixes=['!'],PMAX=5,SUG=['!','.','#','/','$'];
var chipsEl=$('chips'),pIn=$('prefixIn');
function setErr(fid,eid,msg){
  var f=$(fid),e=$(eid);f.classList.toggle('bad',!!msg);e.textContent=msg||'';
  var inp=f.querySelector('input');if(inp)inp.setAttribute('aria-invalid',msg?'true':'false');
}
function renderChips(){
  $$('.chip',chipsEl).forEach(function(c){c.remove()});
  prefixes.forEach(function(p){
    var b=document.createElement('button');b.type='button';b.className='chip';b.setAttribute('data-p',p);
    b.setAttribute('aria-label','Hapus prefix '+p);b.innerHTML=esc(p)+' <span aria-hidden="true">×</span>';
    chipsEl.insertBefore(b,pIn);
  });
  $$('.sg').forEach(function(s){s.classList.toggle('on',prefixes.indexOf(s.getAttribute('data-p'))>-1)});
}
(function(){
  var h='<span>Cepat:</span>';
  $('sugg').innerHTML=h+SUG.map(function(s){return '<button type="button" class="sg" data-p="'+esc(s)+'" aria-label="Prefix '+esc(s)+'">'+esc(s)+'</button>'}).join('');
})();
function addPrefix(raw){
  var v=raw.trim();if(!v)return true;
  if(v.length>5){setErr('f-prefix','e-prefix','Prefix maksimal 5 karakter.');return false}
  if(prefixes.indexOf(v)>-1)return true;
  if(prefixes.length>=PMAX){setErr('f-prefix','e-prefix','Maksimal '+PMAX+' prefix.');return false}
  prefixes.push(v);setErr('f-prefix','e-prefix','');renderChips();return true;
}
chipsEl.addEventListener('click',function(e){
  var c=e.target.closest('.chip');
  if(c){prefixes=prefixes.filter(function(p){return p!==c.getAttribute('data-p')});renderChips();pIn.focus()}
  else pIn.focus();
});
$('sugg').addEventListener('click',function(e){
  var s=e.target.closest('.sg');if(!s)return;var p=s.getAttribute('data-p'),i=prefixes.indexOf(p);
  if(i>-1)prefixes.splice(i,1);else addPrefix(p);
  renderChips();
});
pIn.addEventListener('input',function(){
  if(/[,\s]$/.test(pIn.value)||/[,\s]/.test(pIn.value)){
    var parts=pIn.value.split(/[,\s]+/).filter(Boolean),ok=true;
    parts.forEach(function(p){if(ok)ok=addPrefix(p)});pIn.value=ok?'':parts.join(' ');
  }
});
pIn.addEventListener('keydown',function(e){
  if(e.key==='Enter'){e.preventDefault();if(addPrefix(pIn.value))pIn.value=''}
  else if(e.key==='Backspace'&&!pIn.value&&prefixes.length){prefixes.pop();renderChips()}
});
pIn.addEventListener('blur',function(){if(addPrefix(pIn.value))pIn.value=''});

function phoneHint(inp,hintId,base){
  bindPhoneInput(inp);
  inp.addEventListener('input',function(){
    var d=readPhoneSplit(inp);$(hintId).textContent=okPhone(d)?'Disimpan sebagai '+fmtPhone(d):base;
  });
}
var HINT_OWNER=$('h-owner').textContent,HINT_NUM=$('h-number').textContent;
phoneHint($('fOwner'),'h-owner',HINT_OWNER);phoneHint($('fNumber'),'h-number',HINT_NUM);
function method(){return $$('input[name=method]').filter(function(r){return r.checked})[0].value}
function syncOwnerSame(){
  var cb=$('fOwnerSame'),pr=method()==='pairing';
  if($('sameOwnWrap'))$('sameOwnWrap').hidden=!pr;
  if(!cb)return;
  if(!pr){cb.checked=false}
  var locked=pr&&cb.checked;
  if(locked){
    $('fOwnerCc').value=$('fNumberCc').value||'62';
    $('fOwner').value=$('fNumber').value||'';
    var d=readPhoneSplit($('fOwner'));
    $('h-owner').textContent=okPhone(d)?'Disamakan dengan nomor bot ('+fmtPhone(d)+')':'Akan otomatis mengikuti nomor WhatsApp bot di atas.';
    setErr('f-owner','e-owner','');
  }
  $('fOwner').readOnly=locked;$('fOwnerCc').readOnly=locked;
  $('f-owner').classList.toggle('is-synced',locked);
}
if($('fOwnerSame'))$('fOwnerSame').addEventListener('change',function(){
  syncOwnerSame();
  if(!$('fOwnerSame').checked){$('h-owner').textContent=HINT_OWNER;$('fOwner').focus()}
});
['fNumber','fNumberCc'].forEach(function(id){
  if($(id))$(id).addEventListener('input',function(){if($('fOwnerSame')&&$('fOwnerSame').checked)syncOwnerSame()});
});
$$('input[name=method]').forEach(function(r){r.addEventListener('change',function(){
  var pr=method()==='pairing';$('f-number').hidden=!pr;$('f-paircode').hidden=!pr;$('qrNote').hidden=pr;
  syncOwnerSame();
})});
function checkPairCode(raw){
  var s=String(raw||'').trim().toUpperCase();
  if(!s)return {ok:true,code:'NEYHRAXD'};
  if(/[IOU0]/.test(s))return {ok:false,err:'Tidak boleh mengandung huruf I, O, U, atau angka 0.'};
  if(/[^A-Z]/.test(s))return {ok:false,err:'Hanya boleh huruf alfabet biasa (A–Z), tanpa angka atau simbol.'};
  if(s.length!==8)return {ok:false,err:'Kode pairing harus tepat 8 huruf (saat ini '+s.length+' huruf).'};
  return {ok:true,code:s};
}
$('fPairCode').addEventListener('input',function(){
  var v=$('fPairCode').value.toUpperCase();if($('fPairCode').value!==v)$('fPairCode').value=v;
  var r=checkPairCode(v);setErr('f-paircode','e-paircode',r.ok?'':r.err);
});
renderChips();

function validate(){
  var ok=true,first=null;
  function bad(fid,eid,msg,focusEl){setErr(fid,eid,msg);ok=false;if(!first)first=focusEl}
  var name=$('fName').value.trim();
  if(name.length<3||name.length>24)bad('f-name','e-name','Nama bot 3 sampai 24 karakter.',$('fName'));
  else if(!/^[\p{L}\p{N} _.\-]+$/u.test(name))bad('f-name','e-name','Nama hanya boleh huruf, angka, spasi, titik, strip, dan garis bawah.',$('fName'));
  else setErr('f-name','e-name','');
  setErr('f-prefix','e-prefix','');
  if(!okPhone(readPhoneSplit($('fOwner'))))bad('f-owner','e-owner','Nomor owner tidak valid. Pastikan kode negara & nomor benar.',$('fOwner'));else setErr('f-owner','e-owner','');
  if(method()==='pairing'){
    if(!okPhone(readPhoneSplit($('fNumber'))))bad('f-number','e-number','Nomor bot tidak valid. Pastikan kode negara & nomor benar.',$('fNumber'));else setErr('f-number','e-number','');
    var pc=checkPairCode($('fPairCode').value);
    if(!pc.ok){if($('advCreate'))$('advCreate').open=true;bad('f-paircode','e-paircode',pc.err,$('fPairCode'))}else setErr('f-paircode','e-paircode','');
  }else{setErr('f-number','e-number','');setErr('f-paircode','e-paircode','')}
  if(first)first.focus();
  return ok;
}
$('form').addEventListener('submit',function(e){
  e.preventDefault();if($('submitBtn').getAttribute('aria-busy')==='true')return;
  if(pIn.value.trim()&&addPrefix(pIn.value))pIn.value='';
  if(!validate())return;
  var bmEl=document.querySelector('input[name=botMode]:checked'),bMode=bmEl&&bmEl.value==='store'?'store':'classic';
  var m=method(),payload={name:$('fName').value.trim(),mode:bMode,prefixes:prefixes.slice(),owner:readPhoneSplit($('fOwner')),method:m};
  if(m==='pairing'){
    payload.number=readPhoneSplit($('fNumber'));
    payload.pairing_code=checkPairCode($('fPairCode').value).code;
  }
  var btn=$('submitBtn'),fe=$('formErr');fe.hidden=true;btn.setAttribute('aria-busy','true');btn.textContent='Membuat bot…';
  api.create(payload).then(function(r){
    var bot=r.bot||r;showLink(bot,r.link||bot.link,payload.pairing_code);loadBots();
  }).catch(function(err){fe.textContent=err.message;fe.hidden=false}).then(function(){
    btn.removeAttribute('aria-busy');btn.textContent='Buat bot';
  });
});
function prefillOwnerFromMe(force){
  var el=$('fOwner');if(!el||!ME||!ME.wa_number)return;
  if(!force&&el.value.trim())return;
  fillPhoneSplit(el,ME.wa_number);
  $('h-owner').textContent='Otomatis terisi dari WhatsApp tertaut ('+fmtPhone(ME.wa_number)+') · tetap bisa diubah.';
}
function resetForm(){
  $('form').reset();prefixes=['!'];renderChips();pIn.value='';
  $('f-number').hidden=false;$('f-paircode').hidden=false;$('qrNote').hidden=true;
  if($('advCreate'))$('advCreate').open=false;
  $('h-owner').textContent=HINT_OWNER;$('h-number').textContent=HINT_NUM;
  ['f-name:e-name','f-prefix:e-prefix','f-owner:e-owner','f-number:e-number','f-paircode:e-paircode'].forEach(function(p){var a=p.split(':');setErr(a[0],a[1],'')});
  $('formErr').hidden=true;
  prefillOwnerFromMe(true);
  syncOwnerSame();
}

/* Panel kode pairing / QR */
var pollT=null,linkBot=null;
function stopPoll(){clearInterval(pollT);pollT=null}
function codeHtml(code){
  code=String(code||'').toUpperCase();var h='<div class="code" role="img" aria-label="Kode pairing '+esc(code.split('').join(' '))+'">';
  for(var i=0;i<8;i++){if(i===4)h+='<b>-</b>';h+='<i>'+esc(code[i]||'')+'</i>'}
  return h+'</div>';
}
function qrHtml(src){
  return '<div class="qr" id="qrBox">'+(src?'<img src="'+esc(src)+'" alt="QR code WhatsApp">':'Menunggu QR dari server…')+'</div>';
}
var linkCountT=null;
function stopLinkTimer(){if(linkCountT){clearInterval(linkCountT);linkCountT=null}}
function linkExpired(){
  stopPoll();stopLinkTimer();
  var s=$('linkState'),tm=$('linkTimer');
  if(s){s.innerHTML='<i class="dot err"></i><span>Waktu verifikasi habis. Silakan buat sesi baru atau hapus bot ini.</span>'}
  if(tm){tm.innerHTML='Perhatian: melewatkan verifikasi <strong>2x</strong> akan mengenakan jeda <strong>30 menit</strong> sebelum bisa pairing lagi.'}
  loadBots();
}
function showLink(bot,link,reqCode){
  linkBot=bot;stopPoll();stopLinkTimer();
  var box=$('link'),m=(link&&link.method)||(bot.number?'pairing':'qr'),h='';
  var code=(link&&link.code)||(link&&link.pendingCode)||reqCode||'';
  var ready=!!(link&&link.code);
  var expMs=link&&link.expiresAt?Date.parse(link.expiresAt):(Date.now()+180000);
  h+='<h2>Tautkan WhatsApp</h2><p class="sub">Bot <strong>'+esc(bot.name)+'</strong> sudah disiapkan. Ikuti panduan singkat di bawah untuk menghubungkan.</p>';
  h+='<div class="state" id="linkState" role="status"><i class="dot wait"></i><span>'+(m==='pairing'?(ready?'Kode siap! Masukkan kode ini di WhatsApp kamu…':'Menyiapkan koneksi ke WhatsApp…'):'Scan QR di bawah dengan WhatsApp kamu…')+'</span></div>';
  h+='<p class="hint center" id="linkTimer" style="margin:6px 0 12px">Batas waktu verifikasi: <strong class="mono">03:00</strong> · Melewatkan 2x verifikasi = jeda 30 menit.</p>';
  if(m==='pairing'){
    h+='<div id="pairCodeBox">'+(code
      ? codeHtml(code)+'<p class="center"><button type="button" class="btn" id="pairCopyBtn" data-copy="'+esc(code)+'">Salin kode ('+esc(code.slice(0,4)+'-'+code.slice(4))+')</button></p>'
      : '<p class="skel">Mengambil kode pairing dari server…</p>')+'</div>';
    h+='<div class="guide-box">'+
      '<strong style="display:block;margin-bottom:8px;font-size:14px">Cara menautkan dengan Kode Pairing:</strong>'+
      '<ol class="steps" style="margin:0">'+
        '<li>Buka aplikasi <strong>WhatsApp</strong> di HP dengan nomor <strong class="mono">'+esc(fmtPhone(bot.number))+'</strong>.</li>'+
        '<li>Ketuk menu <strong>⋮ (Titik Tiga)</strong> di pojok kanan atas (atau <strong>Pengaturan</strong> di iPhone), lalu pilih <strong>Perangkat Tertaut</strong>.</li>'+
        '<li>Ketuk tombol <strong>Tautkan Perangkat</strong>.</li>'+
        '<li>Di bagian bawah layar kamera QR, ketuk <strong>Tautkan dengan nomor telepon saja</strong>.</li>'+
        '<li>Masukkan 8 huruf kode di atas, lalu tunggu 3–5 detik sampai status di halaman ini berubah menjadi <strong>Terhubung</strong>.</li>'+
      '</ol></div>';
  }else{
    h+=qrHtml(link&&link.qr);
    h+='<div class="guide-box">'+
      '<strong style="display:block;margin-bottom:8px;font-size:14px">Cara menautkan dengan Scan QR:</strong>'+
      '<ol class="steps" style="margin:0">'+
        '<li>Buka aplikasi <strong>WhatsApp</strong> di HP yang akan dijadikan bot.</li>'+
        '<li>Ketuk menu <strong>⋮ (Titik Tiga)</strong> → <strong>Perangkat Tertaut</strong> → <strong>Tautkan Perangkat</strong>.</li>'+
        '<li>Arahkan kamera ke gambar QR di atas dan tunggu sampai status berubah menjadi <strong>Terhubung</strong>.</li>'+
      '</ol></div>';
  }
  h+='<div class="row-act" id="linkActs" style="margin-top:16px"><button type="button" class="btn alt block" id="linkDone">Kembali ke daftar bot</button></div>';
  box.innerHTML=h;box.hidden=false;$('form').hidden=true;
  $('linkDone').addEventListener('click',function(){stopPoll();stopLinkTimer();closeLink();select(0)});
  guidePraise('Yeayy bot "'+bot.name+'" udah jadi!! Keren banget sih kamu~ Sekarang tautkan WhatsApp-nya ya, aku tungguin di sini!');
  if(bot.status==='connected'){
    linkConnected();
  }else{
    var tick=function(){
      var tm=$('linkTimer');if(!tm)return;
      var rem=Math.max(0,Math.ceil((expMs-Date.now())/1000));
      var mm=String(Math.floor(rem/60)).padStart(2,'0'),ss=String(rem%60).padStart(2,'0');
      tm.innerHTML='Sisa waktu verifikasi: <strong class="mono">'+mm+':'+ss+'</strong> · Melewatkan 2x verifikasi = jeda 30 menit.';
      if(rem<=0)linkExpired();
    };
    tick();
    linkCountT=setInterval(tick,1000);
    startPoll(bot.id);
  }
}
function openLink(id){
  var b=BOTS.filter(function(x){return x.id===id})[0];if(!b)return;
  api.bot(id).then(function(f){return Object.assign({},b,f||{})}).catch(function(){return b}).then(function(nb){showLink(nb,nb.link);select(1,true)});
}
function closeLink(){stopLinkTimer();$('link').hidden=true;$('form').hidden=false;resetForm();linkBot=null}
function linkConnected(){
  stopPoll();stopLinkTimer();var s=$('linkState'),tm=$('linkTimer');
  if(s){s.innerHTML='<i class="dot ok"></i><span>Terhubung! Bot sudah siap dipakai.</span>'}
  if(tm){tm.hidden=true}
  var acts=$('linkActs');
  if(acts&&linkBot){
    var bid=linkBot.id;
    acts.innerHTML='<button type="button" class="btn block" id="linkOpenBot">Buka dashboard bot &rarr;</button><button type="button" class="btn alt block" id="linkDone">Kembali ke daftar bot</button>';
    $('linkOpenBot').addEventListener('click',function(){closeLink();openHash(bid,'profil')});
    $('linkDone').addEventListener('click',function(){stopPoll();stopLinkTimer();closeLink();select(0)});
  }
  loadBots();
  guidePraise('HOREE!! WhatsApp berhasil nyambung!! Keren banget deh kamu~ Yuk buka dashboard bot-nya!');
}
function startPoll(id){
  stopPoll();
  pollT=setInterval(function(){
    if(document.hidden)return;
    api.bot(id).then(function(b){
      if(!b||!b.status)return;
      if(b.status==='connected'){linkConnected();return}
      if(b.status==='disconnected'){linkExpired();return}
      if(b.link&&b.link.code){
        var pb=$('pairCodeBox'),ls=$('linkState');
        if(pb){pb.innerHTML=codeHtml(b.link.code)+'<p class="center"><button type="button" class="btn" id="pairCopyBtn" data-copy="'+esc(b.link.code)+'">Salin kode ('+esc(b.link.code.slice(0,4)+'-'+b.link.code.slice(4))+')</button></p>'}
        if(ls){ls.innerHTML='<i class="dot wait"></i><span>Kode siap! Masukkan kode ini di WhatsApp kamu…</span>'}
      }
      if(b.link&&b.link.qr){var q=$('qrBox');if(q){var cur=q.querySelector('img');if(!cur||cur.getAttribute('src')!==b.link.qr)q.innerHTML='<img src="'+esc(b.link.qr)+'" alt="QR code WhatsApp">'}}
    }).catch(function(){});
  },3000);
}

/* ---------- Tab 3: paket ---------- */
/* Harga dinamis dari /api/pricing (diatur admin). Gagal/DEMO -> nilai default
   yang sama dengan DEFAULT_PRICING di lib/pricing.js. */
var PRICING={plans:null};
var DEF_PRICE={pro:10000,vip:19000,vvip:30000,premium:15000,premium3:45000,premium12:155000};
var DEF_DAYS={pro:30,vip:30,vvip:30,premium:30};
function priceOf(key){
  var p=PRICING.plans&&PRICING.plans[key];
  return p?{base:p.base,amount:p.amount,promo:p.promo||null,days:p.days}:
    {base:DEF_PRICE[key],amount:DEF_PRICE[key],promo:null,days:DEF_DAYS[key]};
}
function amountHtml(key,per){
  var p=priceOf(key);
  if(!p.promo)return rp(p.amount)+'<small>'+per+'</small>';
  var hemat=p.base>0?Math.round((1-p.amount/p.base)*100):0;
  return '<div class="amt-row"><span class="amt-now">'+rp(p.amount)+'<small>'+per+'</small></span>'+
    (hemat>0?'<span class="amt-save"><b>Hemat</b>'+hemat+'%</span>':'')+'</div>'+
    '<div class="amt-was">Harga normal <s>'+rp(p.base)+'</s></div>'+promoMeta(p.promo);
}
var BLN=['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
function tgl(iso){var m=/^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso||''));return m?(+m[3])+' '+BLN[+m[2]-1]+' '+m[1]:''}
function promoMeta(promo){
  var t=tgl(promo.until);
  return '<div class="amt-meta"><span>'+esc(promo.label||'Promo')+'</span>'+(t?'<time>Berlaku sampai '+t+'</time>':'')+'</div>';
}
function priceLine(key){ // satu baris kalimat utk dialog: "Rp10.000 untuk 30 hari."
  var p=priceOf(key);
  var dur=p.days?p.days+' hari':(key==='premium3'?'3 bulan':key==='premium12'?'1 tahun':'');
  var t=p.promo?rp(p.amount)+' (harga normal '+rp(p.base)+')':rp(p.amount);
  return t+(dur?' untuk '+dur:'')+'.';
}
function apiPricing(){
  if(DEMO)return Promise.resolve({plans:null});
  return http('GET','/api/pricing').then(function(r){PRICING=r||{};return r}).catch(function(){return{plans:null}});
}
var PLANS={
  jadibot:[
    {feat:1,key:'pro',label:'Server Prioritas',tag:'Bayar via WhatsApp',name:'Jadibot Pro',desc:'Pindahkan bot nomor kamu ke server khusus yang stabil, cepat, dan bebas iklan.',
     benefits:['Server lebih stabil, responsif, dan uptime tinggi','Bebas pesan promosi sponsor otomatis','Bayar manual lewat chat WhatsApp admin, aktif setelah dikonfirmasi','Aktif 30 hari dan bisa di-extend kapan saja'],qris:1},
    {key:'vip',label:'Membership Grup',tag:'Khusus 1 Grup',name:'VIP Grup (Jadibot)',desc:'Aktifkan bot nomor kamu di 1 grup terdaftar.',
     benefits:['Memakai nomor WhatsApp kamu sendiri','Berlaku khusus untuk 1 grup terdaftar','Batas limit harian per anggota','Respon bot stabil, cepat, dan teratur'],buy:'vip',how:'Atau ketik langsung di grup:',cmd:'!buyvip',note:'Pilih grup di dashboard, atau ketik di grup setelah nomor kamu jadi bot'},
    {key:'vvip',label:'Power User',tag:'1 Grup · Bebas Limit',name:'VVIP Grup (Jadibot)',desc:'Khusus 1 grup, semua anggota bebas pakai tanpa limit harian.',
     benefits:['Berlaku khusus untuk 1 grup terdaftar','Tanpa limit harian','Bebas pesan promosi sponsor','Prioritas antrian respon bot pada server'],buy:'vvip',how:'Atau ketik langsung di grup:',cmd:'!buyvvip',note:'Pilih grup di dashboard, atau ketik di grup setelah nomor kamu jadi bot'}
  ],
  premium:[
    {key:'premium',label:'Membership Pribadi',tag:'Akun Pribadi',name:'Premium Bulanan',desc:'Khusus akun pribadi kamu (bukan untuk bot grup).',
     benefits:['Akses hampir seluruh fitur bot','Limit penggunaan unlimited','Bebas dipakai di grup maupun chat pribadi bot','Status tetap aktif meski bot ganti nomor'],how:'Cara aktivasi Premium:',cmd:'!buypremium',note:'Bebas ketik di grup maupun chat pribadi bot'},
    {feat:1,key:'premium3',label:'Rekomendasi',tag:'Paling Populer',name:'Premium 3 Bulan',desc:'Praktis tanpa perlu perpanjang setiap bulan.',
     benefits:['Semua keuntungan Premium Bulanan','Durasi 3 bulan tanpa repot renew','Akses AI Assistant dan fitur terlengkap','Penggunaan bebas limit setiap hari'],how:'Cara aktivasi Premium:',cmd:'!buypremium',note:'Bebas ketik di grup maupun chat pribadi bot'},
    {key:'premium12',label:'Paket Tahunan',tag:'Paling Hemat',name:'Premium 1 Tahun',desc:'Paling hemat untuk penggunaan jangka panjang.',
     benefits:['Berlaku 1 tahun penuh selama bot beroperasi','Tidak hilang saat bot berganti nomor','Hemat sekitar 14% dibanding bayar bulanan'],how:'Cara aktivasi Premium:',cmd:'!buypremium',note:'Bebas ketik di grup maupun chat pribadi bot'}
  ]
};
function planCard(p){
  var pr=priceOf(p.key);
  var per=p.key==='premium3'?'/3 bulan':p.key==='premium12'?'/1 tahun':'/bulan';
  var ben=p.benefits.map(function(b){
    if(pr.days&&/Aktif \d+ hari/.test(b))return b.replace(/Aktif \d+ hari/,'Aktif '+pr.days+' hari');
    if(p.key==='premium12'&&/Hemat sekitar \d+%/.test(b)){
      var m=priceOf('premium'),y=Math.round((1-pr.amount/(m.amount*12))*100);
      return b.replace(/Hemat sekitar \d+%/,'Hemat sekitar '+y+'%');
    }
    return b;
  });
  var h='<article class="price'+(p.feat?' featured':'')+'"><div class="price-top"><span class="label">'+p.label+'</span><span class="tag">'+p.tag+'</span></div>'+
    '<h3>'+p.name+'</h3><p class="desc">'+p.desc+'</p><div class="amount">'+amountHtml(p.key,per)+'</div>'+
    '<ul class="benefits">'+ben.map(function(b){return '<li>'+b+'</li>'}).join('')+'</ul>';
  if(p.qris)h+='<button type="button" class="btn" data-buy="pro">Beli Jadibot Pro</button>';
  else if(p.buy)h+='<button type="button" class="btn" data-buy="'+p.buy+'">Beli '+p.buy.toUpperCase()+' Grup</button><div class="buy"><div class="buy-title">'+p.how+'</div><div class="command"><code>'+p.cmd+'</code><button type="button" class="copy" data-copy="'+p.cmd+'">Salin</button></div><div class="note">'+p.note+'</div></div>';
  else h+='<div class="buy"><div class="buy-title">'+p.how+'</div><div class="command"><code>'+p.cmd+'</code><button type="button" class="copy" data-copy="'+p.cmd+'">Salin</button></div><div class="note">'+p.note+'</div></div>';
  return h+'</article>';
}
var PLANS_KEY='jadibot';
function showPlans(k,host,sel){
  PLANS_KEY=k;
  $(host).innerHTML=PLANS[k].map(planCard).join('');
  $$(sel).forEach(function(b){var on=b.getAttribute('data-plans')===k;b.classList.toggle('active',on);b.setAttribute('aria-pressed',on)});
}
$$('.switch-btn').forEach(function(b){b.addEventListener('click',function(){showPlans(b.getAttribute('data-plans'),'plans','.switch-btn')})});
showPlans('jadibot','plans','.switch-btn');
/* harga sampai setelah kartu dirender: gambar ulang kartu yang tampil */
apiPricing().then(function(){showPlans(PLANS_KEY,'plans','.switch-btn')});

/* Dialog beli Pro */
var dlg=$('dlg'),dlgFixed=null,dlgMode='pro',vipGroups=[];
function vipBotId(){var s=$('vpBot');return s?s.value:dlgFixed}
function loadVipGroups(){
  var id=vipBotId(),sel=$('vpGrp');if(!id||!sel)return;
  sel.innerHTML='<option>Memuat grup…</option>';$('dlgGo').hidden=true;
  api.groups(id).then(function(r){
    var gs=(r&&r.groups)||[];if(vipBotId()!==id)return;
    if(!gs.length){sel.innerHTML='<option value="">Belum ada grup</option>';$('dlgGo').hidden=true;return}
    sel.innerHTML=gs.map(function(g){return '<option value="'+esc(g.id)+'">'+esc(g.name||g.id)+(g.tier?' ('+esc(String(g.tier).toUpperCase())+')':'')+'</option>'}).join('');$('dlgGo').hidden=false;
  }).catch(function(e){sel.innerHTML='<option value="">'+esc(e.message)+'</option>'});
}
function dlgVip(){
  var body=$('dlgBody'),T=dlgMode.toUpperCase(),LIST=(dlgFixed?BOTS.filter(function(x){return x.id===dlgFixed}):BOTS).filter(function(b){return b.status==='connected'});
  $('dlgT').textContent='Beli '+T+' Grup';$('dlgSub').hidden=false;$('dlgSub').textContent=priceLine(dlgMode)+' Pilih grup yang mau didaftarkan, lalu bayar lewat chat WhatsApp admin. Tidak bisa dipindah ke grup lain.';$('dlgErr').hidden=true;
  if(!LIST.length){$('dlgGo').hidden=true;body.innerHTML='<p>Belum ada bot yang terhubung. Hubungkan bot dulu, lalu masukkan ke grup.</p>';return}
  body.innerHTML=(LIST.length>1?'<label class="lab" for="vpBot">Bot</label><select class="inp" id="vpBot">'+LIST.map(function(b){return '<option value="'+esc(b.id)+'">'+esc(b.name)+'</option>'}).join('')+'</select>':'')+
    '<label class="lab" for="vpGrp" style="margin-top:12px">Grup</label><select class="inp" id="vpGrp"></select>';
  if(LIST.length===1)dlgFixed=LIST[0].id;
  var s=$('vpBot');if(s)s.addEventListener('change',loadVipGroups);
  loadVipGroups();
}
function dlgList(){
  if(dlgMode!=='pro')return dlgVip();
  $('dlgT').textContent='Beli Jadibot Pro';$('dlgSub').textContent=priceLine('pro')+' Pilih bot yang mau dipindah ke server prioritas, lalu bayar lewat chat WhatsApp admin.';
  var body=$('dlgBody'),go=$('dlgGo'),LIST=dlgFixed?BOTS.filter(function(x){return x.id===dlgFixed}):BOTS;
  $('dlgSub').hidden=false;$('dlgErr').hidden=true;
  if(!LIST.length&&!BOTS_LOADED){go.hidden=true;body.innerHTML='<div class="ui-skel-grid" aria-label="Memuat bot">'+Array(3).join('<div class="ui-skel-card"><div class="ui-skel-line lg"></div><div class="ui-skel-line md"></div><div class="ui-skel-line sm"></div></div>')+'<div class="ui-skel-card"><div class="ui-skel-line lg"></div><div class="ui-skel-line md"></div><div class="ui-skel-line sm"></div></div></div>';return}
  if(!LIST.length){
    go.hidden=true;
    body.innerHTML='<p>Kamu belum punya bot. Buat bot dulu, lalu upgrade ke Pro.</p><p style="margin-top:14px"><button type="button" class="btn sm" data-goto="1">Buat bot</button></p>';
    return;
  }
  go.hidden=false;
  body.innerHTML=LIST.map(function(b,i){
    return '<label class="rad"><input type="radio" name="probot" value="'+esc(b.id)+'"'+(i===0?' checked':'')+'><span>'+esc(b.name)+'<small>'+esc(PLAN[b.plan]||'Gratis')+(b.plan==='pro'?' · perpanjang':'')+'</small></span></label>';
  }).join('');
}
document.addEventListener('click',function(e){
  var bb=e.target.closest('[data-buy]');
  if(bb){dlgMode=bb.getAttribute('data-buy')||'pro';dlgFixed=(MODE==='bot'&&CUR)?CUR.id:null;dlgList();if(!dlg.open)dlg.showModal()}
  var g=e.target.closest('[data-goto]');
  if(g){if(dlg.open)dlg.close();select(parseInt(g.getAttribute('data-goto'),10))}
});
$('dlgClose').addEventListener('click',function(){dlg.close()});
dlg.addEventListener('click',function(e){if(e.target===dlg)dlg.close()});
$('dlgGo').addEventListener('click',function(){
  if(dlgMode!=='pro'){
    var go2=$('dlgGo'),gid=$('vpGrp')&&$('vpGrp').value,bid=vipBotId();if(!gid||!bid||go2.getAttribute('aria-busy')==='true')return;
    $('dlgErr').hidden=true;go2.setAttribute('aria-busy','true');go2.textContent='Membuat pesanan…';
    api.vipOrder(bid,gid,dlgMode).then(function(res){$('dlgSub').hidden=true;$('dlgBody').innerHTML=orderHtml(res);go2.hidden=true})
      .catch(function(err){var de=$('dlgErr');de.textContent=err.message;de.hidden=false}).then(function(){go2.removeAttribute('aria-busy');go2.textContent='Buat pesanan'});
    return;
  }
  var r=$$('input[name=probot]').filter(function(x){return x.checked})[0];if(!r)return;
  var go=$('dlgGo');if(go.getAttribute('aria-busy')==='true')return;$('dlgErr').hidden=true;go.setAttribute('aria-busy','true');go.textContent='Membuat tagihan…';
  api.checkout(r.value).then(function(res){
    $('dlgSub').hidden=true;$('dlgBody').innerHTML=orderHtml(res);go.hidden=true;loadOrders();
  }).catch(function(err){var de=$('dlgErr');de.textContent=err.message;de.hidden=false}).then(function(){go.removeAttribute('aria-busy');go.textContent='Buat pesanan'});
});

/* Tampilan pesanan manual: kode + tombol chat admin (pesan sudah berformat) */
function rp(n){return 'Rp'+Number(n||0).toLocaleString('id-ID')}
function orderHtml(o){
  var promo=o.base_amount&&o.base_amount>o.amount;
  var hm=promo?Math.round((1-o.amount/o.base_amount)*100):0;
  var h='<div class="pay">'+(promo||o.promo_label?'<div class="promo-flag"><span>'+(o.promo_label?esc(o.promo_label):'Harga promo')+'</span>'+(hm>0?'<span>Hemat '+hm+'%</span>':'')+'</div>':'')+
    '<div class="big">'+rp(o.amount)+'</div>'+
    (promo?'<div class="amt-was">Harga normal <s>'+rp(o.base_amount)+'</s></div>':'')+
    '<div class="code">'+esc(o.code)+'</div>';
  if(o.existing)h+='<p class="hint" style="margin:-6px 0 12px">Kamu sudah punya pesanan ini yang menunggu pembayaran.</p>';
  if(o.payment_info)h+='<div class="info">'+esc(o.payment_info)+'</div>';
  h+='<ol class="steps"><li>Klik tombol di bawah, chat WhatsApp admin terbuka dengan pesan berisi kode order.</li><li>Kirim pesannya, lalu kirim bukti pembayaran.</li><li>Admin memeriksa dan mengaktifkan paketmu. Status pesanan bisa dilihat di tab Paket.</li></ol>';
  if(o.wa_url&&/^https:\/\/wa\.me\//.test(o.wa_url))h+='<a class="btn" href="'+esc(o.wa_url)+'" target="_blank" rel="noopener">Chat admin via WhatsApp</a>';
  if(o.demo)h+='<p class="hint">Mode demo: pesanan tidak benar-benar dibuat.</p>';
  return h+'</div>';
}
var ORD_LABEL={pending:'Menunggu pembayaran',approved:'Aktif',rejected:'Ditolak'};
function loadOrders(){
  api.orders().then(function(r){
    var box=$('orders'),list=(r&&r.orders)||[];
    if(!list.length){box.hidden=true;return}
    box.innerHTML='<h3>Pesanan kamu</h3>'+list.map(function(o){
      return '<div class="ord"><div class="o-main">'+esc(o.bot_name)+' · '+rp(o.amount)+'<small><code>'+esc(o.code)+'</code> · '+esc(fmtDate(o.created_at))+(o.note?' · '+esc(o.note):'')+'</small></div>'+
        '<span class="pill '+esc(o.status)+'">'+esc(ORD_LABEL[o.status]||o.status)+'</span>'+
        (o.wa_url&&/^https:\/\/wa\.me\//.test(o.wa_url)?'<a class="btn alt sm" href="'+esc(o.wa_url)+'" target="_blank" rel="noopener">Chat admin</a>':'')+'</div>';
    }).join('');
    box.hidden=false;
  }).catch(function(){});
}
loadOrders();

/* ---------- Tab 4: profil ---------- */
var WA_UI={editing:false,pendingPhone:null,cooldownUntil:0,timer:null};
function stopWaTimer(){if(WA_UI.timer){clearInterval(WA_UI.timer);WA_UI.timer=null}}
function renderProfile(){
  stopWaTimer();
  var u=ME,tier=u.tier||'free',name=u.name||'Pengguna',paid=tier!=='free';
  var initials=name.split(/\s+/).slice(0,2).map(function(w){return w[0]||''}).join('').toUpperCase()||'?';
  var accId=u.account_id||'—';
  var waNum=u.wa_number||null;
  var showForm=!waNum||WA_UI.editing;
  var waBox='<div class="wa-box">'+
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap"><strong>WhatsApp Tertaut</strong>'+
      (waNum?'<span class="pill"><i class="dot ok"></i>Terverifikasi</span>':'<span class="pill"><i class="dot"></i>Belum tertaut</span>')+
    '</div>'+
    (waNum&&!WA_UI.editing
      ? '<p class="hint" style="margin:0">Nomor <strong class="mono">'+esc(fmtPhone(waNum))+'</strong> otomatis mengisi field <strong>Nomor Owner</strong> saat membuat bot baru.</p>'+
        '<div class="wa-row"><button type="button" class="btn alt sm" id="waChange">Ganti nomor</button><button type="button" class="btn danger sm" id="waUnlink">Putuskan tautan</button></div>'
      : '<p class="hint" style="margin:0">Tautkan &amp; verifikasi nomor WhatsApp kamu dengan kode OTP agar otomatis mengisi <strong>Nomor Owner</strong> saat membuat bot baru.</p>'+
        (function(){var wp=splitPhoneParts(WA_UI.pendingPhone||waNum||'');return '<div class="wa-row"><div class="phone-split"><div class="phone-cc-wrap"><span class="phone-plus" aria-hidden="true">+</span><input class="phone-cc-in" id="waPhoneCc" type="tel" inputmode="numeric" maxlength="4" value="'+esc(wp.cc)+'" aria-label="Kode negara"></div><input class="inp" id="waPhoneIn" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="20" placeholder="81234567890" value="'+esc(wp.loc)+'"></div><button type="button" class="btn sm" id="waSendBtn">Kirim kode OTP</button></div>'})()+
        (WA_UI.pendingPhone
          ? '<div class="wa-row"><input class="inp mono" id="waOtpIn" type="text" inputmode="numeric" maxlength="6" placeholder="Masukkan 6 digit OTP"><button type="button" class="btn sm" id="waVerifyBtn">Verifikasi</button></div><p class="hint" style="margin:0">Kode 6 digit dikirim ke <strong class="mono">'+esc(fmtPhone(WA_UI.pendingPhone))+'</strong> (berlaku 5 menit).</p>'
          : '')+
        (waNum?'<div><button type="button" class="ghost" id="waCancelEdit">Batal</button></div>':''))+
  '</div>';

  $('profile').innerHTML='<div class="who"><div class="avatar" id="avatar">'+esc(initials)+'</div><div><h2>'+esc(name)+'</h2><p>'+esc(u.email||'')+'</p><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px"><span class="tier'+(paid?' paid':'')+'">'+esc(TIER[tier]||tier)+'</span>'+(u.is_admin?'<span class="tier paid">Admin Maintenance</span>':'')+'</div></div></div>'+
    '<dl class="kv">'+
      row('ID Akun','<span class="mono" style="margin-right:8px">'+esc(accId)+'</span><button type="button" class="btn alt sm" data-copy="'+esc(accId)+'" style="padding:3px 10px;min-height:28px">Salin</button>')+
      row('Tier',esc(TIER[tier]||tier))+
      row('Berlaku sampai',paid&&u.tier_until?esc(fmtDate(u.tier_until)):'—')+
      row('Jumlah bot',BOTS.filter(function(b){return b.is_mine!==false}).length)+
    '</dl>'+
    waBox+
    '<button type="button" class="btn alt block" id="logout" style="margin-top:16px">Keluar</button>'+
    '<div class="links"><button type="button" class="ghost" id="replayGuideHome" style="padding:0">Ulangi panduan pemula</button><a href="index.html#syarat">Syarat &amp; Ketentuan</a><a href="index.html#privasi">Kebijakan Privasi</a><a href="mailto:support@neyhraplayground.my.id">Bantuan</a></div>';
  if($('waPhoneIn'))bindPhoneInput($('waPhoneIn'));
  if(u.picture&&/^https:\/\//.test(u.picture)){
    var im=new Image();im.referrerPolicy='no-referrer';im.alt='';
    im.onload=function(){var a=$('avatar');if(a){a.textContent='';a.appendChild(im)}};im.src=u.picture;
  }
  function tickWaCooldown(){
    var sb=$('waSendBtn');if(!sb){stopWaTimer();return}
    var left=Math.ceil((WA_UI.cooldownUntil-Date.now())/1000);
    if(left>0){sb.disabled=true;sb.textContent='Kirim ulang ('+left+'d)'}
    else{sb.disabled=false;sb.textContent='Kirim kode OTP';stopWaTimer()}
  }
  if(showForm&&WA_UI.cooldownUntil>Date.now()){tickWaCooldown();WA_UI.timer=setInterval(tickWaCooldown,1000)}
  if($('replayGuideHome'))$('replayGuideHome').addEventListener('click',function(){select(BOTS.length?0:1);replayGuide()});
  if($('waChange'))$('waChange').addEventListener('click',function(){WA_UI.editing=true;WA_UI.pendingPhone=null;renderProfile()});
  if($('waCancelEdit'))$('waCancelEdit').addEventListener('click',function(){WA_UI.editing=false;WA_UI.pendingPhone=null;renderProfile()});
  if($('waUnlink'))$('waUnlink').addEventListener('click',function(){
    if(!confirm('Putuskan tautan nomor WhatsApp dari akun ini?'))return;
    var b=this;b.disabled=true;
    api.unlinkWa().then(function(){
      ME.wa_number=null;ME.wa_verified_at=null;WA_UI.editing=false;WA_UI.pendingPhone=null;
      toast('Tautan WhatsApp diputus');renderProfile();
    }).catch(function(err){b.disabled=false;toast(err.message)});
  });
  if($('waSendBtn'))$('waSendBtn').addEventListener('click',function(){
    var d=readPhoneSplit($('waPhoneIn'));
    if(!okPhone(d)){toast('Nomor WhatsApp tidak valid. Pastikan kode negara & nomor benar.');return}
    var b=this;b.disabled=true;b.textContent='Mengirim…';
    api.requestWaOtp(d).then(function(r){
      WA_UI.pendingPhone=r.phone||d;
      WA_UI.cooldownUntil=Date.now()+((r.cooldown||60)*1000);
      toast(r.demo_code?('Mode demo — kode OTP: '+r.demo_code):'Kode OTP terkirim ke WhatsApp kamu');
      renderProfile();
      if($('waOtpIn'))$('waOtpIn').focus();
    }).catch(function(err){b.disabled=false;b.textContent='Kirim kode OTP';toast(err.message)});
  });
  if($('waVerifyBtn'))$('waVerifyBtn').addEventListener('click',function(){
    var code=String(($('waOtpIn')&&$('waOtpIn').value)||'').replace(/\D/g,'');
    if(code.length!==6){toast('Masukkan 6 digit kode OTP');return}
    var b=this;b.disabled=true;b.textContent='Memverifikasi…';
    api.verifyWaOtp(code).then(function(r){
      ME.wa_number=r.wa_number;ME.wa_verified_at=r.wa_verified_at;
      WA_UI.editing=false;WA_UI.pendingPhone=null;WA_UI.cooldownUntil=0;
      prefillOwnerFromMe(true);
      toast('WhatsApp berhasil diverifikasi & ditautkan');
      renderProfile();
    }).catch(function(err){b.disabled=false;b.textContent='Verifikasi';toast(err.message)});
  });
  $('logout').addEventListener('click',function(){
    var b=this;b.setAttribute('aria-busy','true');b.textContent='Keluar…';
    api.logout().catch(function(){}).then(function(){location.href=LOGIN_URL});
  });
}

/* ===== Halaman kelola bot ===== */
var ICONS={
 user:'<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
 blocks:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M17.5 14v7M14 17.5h7"/>',
 spark:'<path d="M11 3l1.8 5.2L18 10l-5.2 1.8L11 17l-1.8-5.2L4 10l5.2-1.8z"/><path d="M19 15l.7 1.8 1.8.7-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7z"/>',
 trophy:'<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H4v1a3 3 0 0 0 3 3M16 6h4v1a3 3 0 0 1-3 3M12 13v4M8 21h8M10 17h4"/>',
 star:'<path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.5 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z"/>',
 sliders:'<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
 refresh:'<path d="M20 11a8 8 0 0 0-14.5-4M4 13a8 8 0 0 0 14.5 4"/><path d="M5 3v4h4M19 21v-4h-4"/>',
 chev:'<path d="M6 9l6 6 6-6"/>',
 globe:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
 panel:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
 left:'<path d="M11 7l-5 5 5 5M18 7l-5 5 5 5"/>',
 welcome:'<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3.5-6 7-6s7 2 7 6M19 8v6M16 11h6"/>',
 goodbye:'<path d="M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4M16 8l4 4-4 4M20 12H9"/>',
 antilink:'<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1M4 4l16 16"/>',
 shield:'<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
 level:'<path d="M5 20v-8M12 20V5M19 20v-5"/>',
 terminal:'<path d="M4 6l6 6-6 6M12 19h8"/>',
 at:'<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
 list:'<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
 download:'<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
 coin:'<circle cx="12" cy="12" r="9"/><path d="M12 7v10M9.5 9.5h4a1.5 1.5 0 0 1 0 3h-3a1.5 1.5 0 0 0 0 3h4"/>',
 search:'<circle cx="11" cy="11" r="6"/><path d="M20 20l-4-4"/>',
 sticker:'<path d="M20 12v5a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h6l7 7z"/><path d="M14 4v4a3 3 0 0 0 3 3h3"/>',
 bag:'<path d="M6 8h12l-1 12H7L6 8z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
 card:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h4"/>'
};
function ic(k){return '<svg viewBox="0 0 24 24" aria-hidden="true">'+(ICONS[k]||ICONS.blocks)+'</svg>'}
var APAGES=[
 {k:'profil',t:'Profil Bot',ic:'user',sub:'Ringkasan bot, panduan mulai cepat, dan daftar grup.'},
 {k:'plugins',t:'Fitur & Plugin',ic:'blocks',sub:'Nyalakan fitur otomatis (Welcome, AFK, Moderator) di tiap grup.'},
 {k:'commands',t:'Perintah (Cmd)',ic:'terminal',sub:'Pilih perintah yang bisa diketik anggota di grup.'},
 {k:'custom',t:'Alias Perintah',ic:'terminal',sub:'Ubah atau persingkat nama perintah sesuai seleramu (VIP/VVIP).'},
 {k:'ai',t:'AI Char',ic:'spark',sub:'Atur kepribadian asisten AI untuk bot kamu.'},
 {k:'leaderboard',t:'Leaderboard',ic:'trophy',sub:'Peringkat anggota paling aktif di grup.'},
 {k:'premium',t:'Premium',ic:'star',sub:'Upgrade paket server untuk bot ini.',sep:1},
 {k:'console',t:'Log Aktivitas',ic:'terminal',sub:'Pantau pesan dan perintah yang masuk ke bot secara langsung.'},
 {k:'pengaturan',t:'Pengaturan',ic:'sliders',sub:'Ubah nama, mode, prefix, dan nomor pemilik bot.'}
];
var STORE_APAGES=[
 {k:'profil',t:'Profil Bot',ic:'user',sub:'Ringkasan bot Store, panduan mulai cepat, dan daftar grup.'},
 {k:'catalog',t:'Katalog Produk',ic:'bag',sub:'Kelola produk, auto-detail, dan tampilan katalog dengan pratinjau langsung.'},
 {k:'payment',t:'Pembayaran & QRIS',ic:'card',sub:'Atur gambar QRIS, metode bayar, dan tampilan pesan pembayaran.'},
 {k:'storecfg',t:'Order, Notif & Keamanan',ic:'shield',sub:'Atur template status order, notifikasi grup, Anti-PM, dan Self mode.'},
 {k:'storecmds',t:'Perintah Toko',ic:'terminal',sub:'Aktifkan atau nonaktifkan perintah khusus mode Store.'},
 {k:'custom',t:'Alias Perintah',ic:'terminal',sub:'Ubah atau persingkat nama perintah Store.'},
 {k:'premium',t:'Premium',ic:'star',sub:'Upgrade paket server untuk bot ini.',sep:1},
 {k:'console',t:'Log Aktivitas',ic:'terminal',sub:'Pantau pesan dan perintah yang masuk ke bot secara langsung.'},
 {k:'pengaturan',t:'Pengaturan',ic:'sliders',sub:'Ubah nama, mode, prefix, dan nomor pemilik bot.'}
];
var ALL_APAGES=(function(){
  var seen={},out=[];
  APAGES.concat(STORE_APAGES).forEach(function(p){if(!seen[p.k]){seen[p.k]=1;out.push(p)}});
  return out;
})();
function botPages(b){return isStoreBot(b)?STORE_APAGES:APAGES}
/* Katalog plugin & command dimuat otomatis dari manifest server bot (/api/catalog) */
var PLUGINS=[],CATS=[],COMMANDS=[],ITEMS=[],DEFAULTS={};
var CATALOG_LOADED=false,CATALOG_ERR=null,CATALOG_PROM=null;
var VARS={total:'Jumlah command aktif',prefix:'Prefix bot',user:'Nama anggota',groupName:'Nama grup',count:'Jumlah anggota / peringatan',botName:'Nama bot',reason:'Alasan AFK atau pelanggaran',duration:'Durasi AFK',mailCount:'Jumlah pesan AFK Mail',max:'Batas maksimal peringatan',ping:'Kecepatan respons (mis. 42 ms)',ms:'Angka milidetik saja (mis. 42)',owners:'Daftar nomor owner bot',xp:'Jumlah XP anggota',level:'Level anggota',medal:'Medali / nomor urut',rank:'Peringkat angka (1, 2, 3...)',message:'Pesan yang diketik admin',mentions:'Daftar tag semua anggota',job:'Nama pekerjaan',pay:'Gaji yang diterima',currency:'Nama mata uang',balance:'Total saldo coin',wait:'Sisa detik cooldown',query:'Kata kunci pencarian',title:'Judul pin',pinner:'Username pembuat pin',url:'Link pin',playerId:'ID pendaftaran user',summary:'Ringkasan field yang didaftarkan'};
var ALIAS={nama:'user',grup:'groupName',jumlah:'count'};
function applyCatalog(data){
  PLUGINS=Array.isArray(data&&data.plugins)?data.plugins:[];
  COMMANDS=Array.isArray(data&&data.commands)?data.commands:[];
  CATS=Array.isArray(data&&data.categories)?data.categories:[];
  ITEMS=PLUGINS.concat(COMMANDS);
  DEFAULTS={};
  ITEMS.forEach(function(it){
    if(it&&it.configSchema&&it.configSchema.defaults){
      DEFAULTS[it.key]=it.configSchema.defaults;
    }
  });
  CATALOG_LOADED=true;CATALOG_ERR=null;
}
function loadCatalog(force){
  if(CATALOG_LOADED&&!force)return Promise.resolve();
  if(CATALOG_PROM&&!force)return CATALOG_PROM;
  CATALOG_ERR=null;
  CATALOG_PROM=api.catalog(!!force).then(function(data){
    applyCatalog(data);
    CATALOG_PROM=null;
    if(MODE==='bot'&&isPl())renderPlugArea();
  }).catch(function(err){
    CATALOG_PROM=null;
    CATALOG_ERR=err&&err.message||'Gagal memuat katalog plugin';
    if(MODE==='bot'&&isPl())renderPlugArea();
  });
  return CATALOG_PROM;
}
var GLOBAL_GID='__global__';
var MODE='home',CUR=null,APP=newApp(),gsN=0;
var homeEls=[document.querySelector('header.top'),document.querySelector('main'),$('bar')];
var APP_CACHE={};
function newApp(){return{groups:null,synced:null,gerr:null,plug:{},selPlug:GLOBAL_GID,selCat:null,selStoreGroup:GLOBAL_GID,selLb:'global',edit:null,page:null,delAsk:false,store:null,storeScope:null,storeByScope:{},lb:{},custom:null}}
function mobile(){return matchMedia('(max-width:860px)').matches}
function fmtNum(n){return Number(n||0).toLocaleString('id-ID')}
function fmtTime(iso){var d=new Date(iso);return isNaN(d)?'':d.toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit'})}
function groupById(id){
  if(id===GLOBAL_GID)return{id:GLOBAL_GID,name:'Global (semua grup)',global:true,enabled:true};
  return(APP.groups||[]).filter(function(g){return g.id===id})[0];
}
function hashFor(k){return '#b/'+encodeURIComponent(CUR.id)+'/'+k}
function openHash(id,k){location.hash='b/'+encodeURIComponent(id)+'/'+k}
function parseHash(){var m=location.hash.slice(1).match(/^b\/([^\/]+)(?:\/([a-z]+))?$/);if(!m)return null;try{return{id:decodeURIComponent(m[1]),page:m[2]||'profil'}}catch(e){return null}}

$('appContent').innerHTML=ALL_APAGES.map(function(p){
  return '<section class="apage" id="ap-'+p.k+'" aria-labelledby="ah-'+p.k+'" hidden><div class="vh"><h1 id="ah-'+p.k+'" tabindex="-1">'+p.t+'</h1><p>'+p.sub+'</p></div><div id="ab-'+p.k+'"></div></section>';
}).join('');
$('sideToggle').innerHTML=ic('panel');$('sideHide').innerHTML=ic('left');

function setSide(open){
  var isMobOpen=!!(open&&mobile()&&!$('app').hidden);
  if(open)$('app').classList.remove('nh-app-in');
  $('app').classList.toggle('open',open);$('side').inert=!open;$('sideToggle').setAttribute('aria-expanded',open);
  $('crumb').setAttribute('aria-expanded',open);
  document.body.classList.toggle('side-open',isMobOpen);
  document.documentElement.style.overflow=isMobOpen?'hidden':'';
}
$('sideToggle').addEventListener('click',function(){setSide(!$('app').classList.contains('open'))});
$('crumb').addEventListener('click',function(){setSide(!$('app').classList.contains('open'))});
$('sideHide').addEventListener('click',function(){setSide(false);$('sideToggle').focus()});
$('scrim').addEventListener('click',function(){setSide(false)});
$('sheetGrip').addEventListener('click',function(){setSide(false)});
/* Geser ke bawah pada pegangan sheet untuk menutup (mobile) */
(function(){
  var g=$('sheetGrip'),side=$('side'),y0=null,dy=0;
  g.addEventListener('pointerdown',function(e){y0=e.clientY;dy=0;g.setPointerCapture(e.pointerId);side.style.transition='none'});
  g.addEventListener('pointermove',function(e){if(y0===null)return;dy=Math.max(0,e.clientY-y0);side.style.transform='translateY('+dy+'px)'});
  function end(){if(y0===null)return;y0=null;side.style.transition='';side.style.transform='';if(dy>70)setSide(false)}
  g.addEventListener('pointerup',end);g.addEventListener('pointercancel',end);
})();
matchMedia('(max-width:860px)').addEventListener('change',function(e){if(MODE==='bot')setSide(!e.matches)});
/* Sembunyikan navbar bawah saat keyboard terbuka supaya tidak menutupi form */
document.addEventListener('focusin',function(e){if(mobile()&&e.target.matches('input:not([type=checkbox]):not([type=radio]),textarea,select'))document.body.classList.add('typing')});
document.addEventListener('focusout',function(){setTimeout(function(){var a=document.activeElement;if(!a||!a.matches('input:not([type=checkbox]):not([type=radio]),textarea,select'))document.body.classList.remove('typing')},60)});
$('sideNav').addEventListener('click',function(e){if(e.target.closest('a')&&mobile())setSide(false)});
document.addEventListener('keydown',function(e){if(e.key==='Escape'&&MODE==='bot'&&mobile()&&$('app').classList.contains('open')&&!dlg.open)setSide(false)});

function route(){
  var r=parseHash();
  if(r){openBot(r.id,r.page);return}
  if(MODE==='bot'){closeBot();cur=-1;select(Math.max(0,NAMES.indexOf(location.hash.slice(1))),true);loadBots(false);return}
  var j=NAMES.indexOf(location.hash.slice(1));if(j>-1&&j!==cur)select(j);
}
function renderMaintBar(){
  var bar=$('maintBar');if(!bar)return;
  if(!CUR||CUR.is_mine!==false){bar.hidden=true;bar.innerHTML='';return}
  bar.hidden=false;
  bar.innerHTML='<div><b>Mode Maintenance</b> · Sedang mengelola bot milik <b>'+esc(ownerLabel(CUR))+'</b>. Semua perubahan langsung berlaku ke bot user ini.</div>'+
    '<a class="btn alt sm" href="#bot">Kembali ke daftar bot</a>';
}
function openBot(id,page){
  var b=BOTS.filter(function(x){return x.id===id})[0];
  if(!b){
    if(BOTS_LOADED){
      if(ME&&ME.is_admin){
        api.bot(id).then(function(fetched){
          if(!fetched||!fetched.id){toast('Bot tidak ditemukan');location.hash='bot';return}
          BOTS.push(fetched);openBot(id,page);
        }).catch(function(){toast('Bot tidak ditemukan');location.hash='bot'});
        return;
      }
      toast('Bot tidak ditemukan');location.hash='bot';
    }
    return;
  }
  var pages=botPages(b);
  if(!pages.some(function(p){return p.k===page}))page='profil';
  var enter=MODE!=='bot'||!CUR||CUR.id!==id;
  CUR=b;
  if(enter){
    MODE='bot';stopPoll();stopConPoll();
    APP=APP_CACHE[id]||(APP_CACHE[id]=newApp());
    homeEls.forEach(function(e){e.hidden=true});$('app').hidden=false;$('apDemo').hidden=!DEMO;
    if(window.UIMotion){UIMotion.animateIn($('app'),'nh-app-in');UIMotion.pulseRoute()}
    renderSideBot();
    renderMaintBar();
    $('sideNav').innerHTML=pages.map(function(p){return(p.sep?'<div class="sep"></div>':'')+'<a href="'+hashFor(p.k)+'" data-pg="'+p.k+'">'+ic(p.ic)+esc(p.t)+'</a>'}).join('');
    setSide(!mobile());
    if(APP.groups===null)loadGroups(false);
    if(isStoreBot(b)){if(!APP.store)loadStore(false)}
    else if(!CATALOG_LOADED)loadCatalog(false);
  }
  setPage(page);
}
function closeBot(){
  stopConPoll();
  MODE='home';CUR=null;$('app').hidden=true;if($('maintBar'))$('maintBar').hidden=true;if($('quickPauseBtn'))$('quickPauseBtn').hidden=true;document.body.classList.remove('side-open');document.documentElement.style.overflow='';homeEls.forEach(function(e){e.hidden=false});
  if(window.UIMotion){UIMotion.animateIn(document.querySelector('main.container'),'nh-app-in');UIMotion.pulseRoute()}
  renderGuide();
}
function renderTopPause(){
  var btn=$('quickPauseBtn');if(!btn)return;
  if(!CUR||CUR.status!=='connected'){btn.hidden=true;return}
  var paused=!!CUR.paused;
  btn.hidden=false;
  btn.disabled=false;
  btn.removeAttribute('aria-busy');
  btn.classList.toggle('is-paused',paused);
  btn.setAttribute('aria-checked',paused?'false':'true');
  btn.setAttribute('aria-label',paused?'Mode senyap aktif. Klik untuk mengaktifkan kembali respon bot':'Respon bot aktif. Klik untuk menjeda respon bot sementara');
  btn.title=paused?'Mode senyap (bot tetap tertaut tapi tidak membalas). Klik untuk aktifkan kembali.':'Respon bot aktif. Klik untuk matikan sementara tanpa logout WhatsApp.';
  btn.innerHTML='<i class="dot '+(paused?'pause':'ok')+'" aria-hidden="true"></i><span class="resp-lbl"><span class="resp-full">'+(paused?'Mode senyap':'Respon aktif')+'</span><span class="resp-short">'+(paused?'Senyap':'Aktif')+'</span></span><span class="resp-sw" aria-hidden="true"></span>';
}
function toggleQuickPause(nextPaused,triggerEl){
  if(!CUR||CUR.status!=='connected')return;
  var btn=$('quickPauseBtn');
  if(btn){btn.disabled=true;btn.setAttribute('aria-busy','true')}
  if(triggerEl&&triggerEl!==btn){triggerEl.disabled=true;triggerEl.setAttribute('aria-busy','true')}
  api.updateBot(CUR.id,{paused:nextPaused}).then(function(updated){
    CUR=Object.assign({},CUR,updated,{paused:nextPaused});
    BOTS=BOTS.map(function(x){return x.id===CUR.id?CUR:x});
    if(BOT_CACHE.mine)BOT_CACHE.mine=BOT_CACHE.mine.map(function(x){return x.id===CUR.id?CUR:x});
    if(BOT_CACHE.all)BOT_CACHE.all=BOT_CACHE.all.map(function(x){return x.id===CUR.id?CUR:x});
    renderSideBot();
    if(APP.page==='profil')renderProfil();
    else if(APP.page==='pengaturan'&&$('setPaused'))$('setPaused').checked=nextPaused;
    toast(nextPaused?'Mode Senyap aktif — bot berhenti membalas tanpa logout':'Respon bot diaktifkan kembali');
  }).catch(function(err){
    renderTopPause();
    if(triggerEl&&triggerEl!==btn){triggerEl.disabled=false;triggerEl.removeAttribute('aria-busy')}
    toast(err.message);
  });
}
if($('quickPauseBtn'))$('quickPauseBtn').addEventListener('click',function(){
  if(!CUR||CUR.status!=='connected')return;
  toggleQuickPause(!CUR.paused,$('quickPauseBtn'));
});
function renderSideBot(){
  var st=STATUS[CUR.status]||STATUS.disconnected;
  if(CUR.status==='connected'&&CUR.paused)st={c:'pause',t:'Dijeda'};
  $('sideBot').innerHTML='<div class="side-bot-row"><div data-robot data-mode="'+botMode(CUR.status)+'" data-size="38" data-float="false" data-label="Maskot '+esc(CUR.name)+'"></div><div class="side-bot-info"><h2 title="'+esc(CUR.name)+'">'+esc(CUR.name)+'</h2><div class="side-bot-tags"><span class="pill st-'+st.c+'"><i class="dot '+st.c+'"></i>'+st.t+'</span>'+modeBadge(CUR)+'</div></div></div>';
  renderTopPause();
}
function refreshCur(){
  if(MODE!=='bot'||!CUR)return;
  var nb=BOTS.filter(function(x){return x.id===CUR.id})[0];if(!nb)return;
  var was=CUR.status;CUR=nb;renderSideBot();
  if(was!=='connected'&&nb.status==='connected')loadGroups(false);
  else if(['profil','premium','pengaturan'].indexOf(APP.page)>-1)renderPage(APP.page);
}
function setPage(k){
  if(k!=='console')stopConPoll();
  APP.page=k;var pages=botPages(CUR),p=pages.filter(function(x){return x.k===k})[0]||pages[0];
  var prevPg=APP.page;
  $$('.apage').forEach(function(s){var show=s.id==='ap-'+k;s.hidden=!show;if(show&&window.UIMotion){UIMotion.animateIn(s,'nh-sub-in')}});
  $$('#sideNav a').forEach(function(a){if(a.getAttribute('data-pg')===k)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
  $('crumb').innerHTML='<small>'+esc(CUR.name)+'</small><b>'+esc(p.t)+'</b>';
  if(window.UIMotion){UIMotion.animateIn($('crumb'),'nh-crumb-in');if(prevPg&&prevPg!==k)UIMotion.pulseRoute()}
  $('crumb').setAttribute('aria-label','Halaman: '+p.t+'. Buka menu bot '+CUR.name);
  document.title=p.t+' · '+CUR.name+' — NeyhraBot';
  window.scrollTo(0,0);APP.edit=null;APP.q='';APP.selCat=null;
  if(mobile())setSide(false);
  renderPage(k);
  renderGuide();
}
function renderPage(k){({profil:renderProfil,plugins:renderPlugins,commands:renderCommands,ai:renderAi,leaderboard:renderLb,custom:renderCustom,premium:renderPremium,console:renderConsole,pengaturan:renderSettings,catalog:renderStoreCatalog,payment:renderStorePayment,storecfg:renderStoreConfig,storecmds:renderStoreCmds})[k]()}
if($('apRefresh'))$('apRefresh').addEventListener('click',function(){
  if(!CUR||MODE!=='bot')return;
  var btn=$('apRefresh'),pg=APP.page;
  btn.setAttribute('aria-busy','true');
  APP.plug={};APP.lb={};APP.custom=null;APP.store=null;APP.storeByScope={};
  var tasks=[loadGroups(true)];
  if(isStoreBot(CUR))tasks.push(loadStore(true));
  Promise.all(tasks).then(function(){
    if(pg==='leaderboard')renderLb(true);
    else if(pg==='custom')renderCustom(true);
    else if(pg)renderPage(pg);
    toast('Data bot diperbarui');
  }).catch(function(){}).then(function(){btn.removeAttribute('aria-busy')});
});

/* ===== Console Log Khusus 1 Bot (Terisolasi per botId) ===== */
var conPollT=null;
function stopConPoll(){if(conPollT){clearInterval(conPollT);conPollT=null}}
function fmtLogTime(iso){
  var d=new Date(iso);
  if(isNaN(d))return '--:--:--';
  return d.toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
}
function renderConsole(){
  stopConPoll();
  var box=$('ab-console');if(!box||!CUR)return;
  var bid=CUR.id,bname=CUR.name;
  var state={logs:[],lastSeq:0,filter:'all',paused:false,busy:false};
  box.innerHTML=
    '<div class="card">'+
      '<div class="con-bar">'+
        '<div class="con-filters" id="conFilters" role="group" aria-label="Filter level log">'+
          '<button type="button" data-f="all" class="on">Semua</button>'+
          '<button type="button" data-f="cmd">Command</button>'+
          '<button type="button" data-f="sys">Sistem</button>'+
          '<button type="button" data-f="error">Error</button>'+
        '</div>'+
        '<div class="con-acts">'+
          '<button type="button" class="btn alt sm" id="conPause">Jeda</button>'+
          '<button type="button" class="btn alt sm" id="conCopy">Salin</button>'+
          '<button type="button" class="btn danger sm" id="conClear">Bersihkan</button>'+
        '</div>'+
      '</div>'+
      '<div class="con-box" id="conOut" role="log" aria-live="polite"><div class="con-empty">Memuat log untuk '+esc(bname)+'…</div></div>'+
      '<div class="con-meta">'+
        '<span id="conStatus"><i class="dot ok" style="display:inline-block;vertical-align:middle;margin-right:6px"></i>Live · hanya menampilkan log milik <strong>'+esc(bname)+'</strong></span>'+
        '<span class="mono" id="conCount">0 baris</span>'+
      '</div>'+
    '</div>';

  var outEl=$('conOut'),cntEl=$('conCount'),stEl=$('conStatus'),pauseBtn=$('conPause');
  function matches(e){
    if(state.filter==='all')return true;
    if(state.filter==='error')return e.level==='error'||e.level==='warn';
    return e.level===state.filter;
  }
  function draw(stickBottom){
    if(!CUR||CUR.id!==bid||APP.page!=='console')return;
    var vis=state.logs.filter(matches);
    cntEl.textContent=vis.length+' baris';
    if(!vis.length){
      outEl.innerHTML='<div class="con-empty">Belum ada log '+(state.filter==='all'?'':'pada filter ini ')+'untuk bot <strong>'+esc(bname)+'</strong>.</div>';
      return;
    }
    var nearBottom=stickBottom||(outEl.scrollHeight-outEl.scrollTop-outEl.clientHeight<48);
    outEl.innerHTML=vis.map(function(e){
      return '<div class="con-row"><span class="con-ts">'+esc(fmtLogTime(e.ts))+'</span><span class="con-lvl '+esc(e.level)+'">'+esc(e.level)+'</span><span class="con-msg">'+esc(e.text)+'</span></div>';
    }).join('');
    if(nearBottom)outEl.scrollTop=outEl.scrollHeight;
  }
  function pull(initial){
    if(state.busy||state.paused)return;
    if(!CUR||CUR.id!==bid||APP.page!=='console'){stopConPoll();return}
    state.busy=true;
    api.logs(bid,initial?0:state.lastSeq).then(function(r){
      state.busy=false;
      // Guard ketat: tolak respons bila user sudah pindah bot / halaman atau botId tidak cocok
      if(!CUR||CUR.id!==bid||APP.page!=='console')return;
      if(r&&r.botId&&r.botId!==bid)return;
      var incoming=(r&&Array.isArray(r.logs))?r.logs:[];
      if(initial){
        state.logs=incoming.slice(-250);
      }else if(incoming.length){
        state.logs=state.logs.concat(incoming).slice(-250);
      }
      if(r&&typeof r.lastSeq==='number'&&r.lastSeq>=state.lastSeq)state.lastSeq=r.lastSeq;
      if(initial||incoming.length)draw(initial);
    }).catch(function(err){
      state.busy=false;
      if(initial&&CUR&&CUR.id===bid&&APP.page==='console'){
        outEl.innerHTML='<div class="con-empty">Gagal memuat log: '+esc(err.message||'server tidak merespons')+'</div>';
      }
    });
  }
  $('conFilters').addEventListener('click',function(e){
    var b=e.target.closest('button[data-f]');if(!b)return;
    state.filter=b.getAttribute('data-f');
    $$('#conFilters button').forEach(function(x){x.classList.toggle('on',x===b)});
    draw(true);
  });
  pauseBtn.addEventListener('click',function(){
    state.paused=!state.paused;
    pauseBtn.textContent=state.paused?'Lanjut':'Jeda';
    stEl.innerHTML=state.paused
      ? '<i class="dot wait" style="display:inline-block;vertical-align:middle;margin-right:6px"></i>Dijeda · log milik <strong>'+esc(bname)+'</strong>'
      : '<i class="dot ok" style="display:inline-block;vertical-align:middle;margin-right:6px"></i>Live · hanya menampilkan log milik <strong>'+esc(bname)+'</strong>';
    if(!state.paused)pull(false);
  });
  $('conCopy').addEventListener('click',function(){
    var txt=state.logs.filter(matches).map(function(e){return '['+fmtLogTime(e.ts)+'] ['+e.level.toUpperCase()+'] '+e.text}).join('\n');
    if(!txt){toast('Belum ada log untuk disalin');return}
    if(navigator.clipboard)navigator.clipboard.writeText(txt).then(function(){toast('Log disalin')},function(){toast('Gagal menyalin')});
  });
  $('conClear').addEventListener('click',function(){
    if(!confirm('Bersihkan semua log untuk bot "'+bname+'"?'))return;
    api.clearLogs(bid).then(function(){
      if(!CUR||CUR.id!==bid)return;
      state.logs=[];draw(true);toast('Log bot dibersihkan');
    }).catch(function(err){toast(err.message)});
  });
  pull(true);
  conPollT=setInterval(function(){if(!document.hidden)pull(false)},2500);
}
function isPl(){return APP.page==='plugins'||APP.page==='commands'}
function PFX(){return (CUR&&Array.isArray(CUR.prefixes))?(CUR.prefixes[0]||''):'!'}
function rerender(){if(['profil','plugins','commands','leaderboard'].indexOf(APP.page)>-1)renderPage(APP.page)}

/* ===== Mode Store: Default Bersih, Live Preview & Halaman Khusus ===== */
var STORE_DEF={
  catalog:{
    header:'🛍️ *KATALOG PRODUK*\nSelamat datang! Silakan pilih produk dari daftar di bawah.\nKetik nama produk untuk melihat detail & harga.\n────────────────────',
    categoryHeader:'*{category}*',uncategorizedHeader:'',
    item:'• {value}',separator:'\n',empty:'Belum ada produk di katalog.',
    footer:'────────────────────\n📌 Tanyakan stok terlebih dahulu sebelum order.\n🗓️ {date} · {time} WIB'
  },
  payment:{
    header:'💳 *METODE PEMBAYARAN*\nSilakan transfer sesuai nominal pesanan:\n────────────────────\n• QRIS : Scan gambar di atas',
    method:'• {name} : {value}',separator:'\n',empty:'• Belum ada metode pembayaran tambahan.',
    footer:'────────────────────\n✅ Cek nominal & tujuan sebelum transfer.\n📸 Kirim bukti transfer setelah membayar.\nTerima kasih sudah berbelanja!'
  },
  orderStatus:{
    pending:'⏳ *PESANAN DIPROSES*\n\n• Pembeli : {user}\n• Catatan : {item}\n• Waktu   : {date} · {time} WIB\n\nMohon tunggu sebentar, pesananmu sedang kami proses.',
    done:'✅ *PESANAN SELESAI*\n\n• Pembeli : {user}\n• Catatan : {item}\n• Waktu   : {date} · {time} WIB\n\nTerima kasih sudah order!'
  },
  groupNotify:{
    add:'✨ {tag} bergabung ke *{groupName}*. {actorLine}',
    addActor:'(ditambahkan oleh {actor})',
    remove:'👋 {tag} keluar dari *{groupName}*. {actorLine}',
    removeActor:'(dikeluarkan oleh {actor})',
    promote:'👑 {tag} sekarang menjadi admin di *{groupName}*.',
    demote:'⬇️ {tag} bukan lagi admin di *{groupName}*.'
  },
  antipmWarn:'🚫 *Anti-PM aktif.*\nBot ini tidak menerima pesan pribadi.\nKamu akan diblokir otomatis.\n\nKalau ada keperluan penting, hubungi owner.'
};
var STORE_CMD_DEFS=[
  {key:'list',name:'Katalog Produk',ic:'bag',tags:['Toko','Auto-Detail'],desc:'Menampilkan daftar katalog, tambah/edit/hapus produk, dan auto-detail tanpa prefix saat pembeli mengetik nama produk.',cmds:[{n:'list',u:'Lihat daftar katalog'},{n:'addlist <nama>',u:'Tambah produk (reply detail, owner)'},{n:'editlist <nama>',u:'Edit detail produk (reply baru, owner)'},{n:'dellist <nama>',u:'Hapus produk (owner)'}]},
  {key:'payment',name:'Pembayaran & QRIS',ic:'card',tags:['Toko','QRIS'],desc:'Kirim gambar QRIS beserta daftar rekening/e-wallet toko.',cmds:[{n:'payment',u:'Tampilkan info bayar + QRIS'},{n:'addpayment <nama> | <no>',u:'Tambah/update metode (owner)'},{n:'delpayment <nama>',u:'Hapus metode (owner)'},{n:'setqris',u:'Ganti gambar QRIS via WA (owner)'}]},
  {key:'order',name:'Status Pesanan',ic:'list',tags:['Toko'],desc:'Kirim notifikasi status pesanan sedang diproses atau sudah selesai.',cmds:[{n:'proses [catatan]',u:'Tandai pesanan sedang diproses (owner)'},{n:'done [catatan]',u:'Tandai pesanan selesai (owner)'}]},
  {key:'hidetag',name:'Hidetag & @all',ic:'at',tags:['Grup'],desc:'Tag seluruh anggota grup lewat command hidetag atau langsung ketik @all / @semua.',cmds:[{n:'hidetag <teks>',u:'Tag semua anggota grup'},{n:'ht <teks>',u:'Shortcut hidetag'}]},
  {key:'groupctrl',name:'Buka / Tutup Grup',ic:'shield',tags:['Grup','Moderasi'],desc:'Ubah pengaturan chat grup menjadi hanya admin atau terbuka untuk semua anggota.',cmds:[{n:'opengc',u:'Buka grup untuk semua anggota'},{n:'closegc',u:'Tutup grup (hanya admin)'}]},
  {key:'kick',name:'Kick Anggota',ic:'goodbye',tags:['Grup','Moderasi'],desc:'Keluarkan anggota dari grup via mention, reply, atau nomor.',cmds:[{n:'kick <@tag/reply/nomor>',u:'Keluarkan anggota dari grup'}]},
  {key:'antilink',name:'Anti-Link Grup',ic:'antilink',tags:['Grup','Moderasi'],desc:'Hapus link otomatis, beri peringatan hingga 3x, dan keluarkan pelanggar otomatis.',cmds:[{n:'antilink on|off|status|reset',u:'Kelola anti-link di grup'}]},
  {key:'swgc',name:'SWGC (Pengumuman Grup)',ic:'spark',tags:['Grup'],desc:'Kirim pengumuman teks atau gambar/video dengan mention seluruh anggota grup.',cmds:[{n:'swgc <teks/reply media>',u:'Kirim pengumuman grup'}]},
  {key:'storetheme',name:'Tema Store (WA)',ic:'sliders',tags:['Konfigurasi'],desc:'Lihat, ubah, atau reset template katalog/payment/order langsung dari chat WhatsApp.',cmds:[{n:'storetheme',u:'Kelola template dari WhatsApp'}]},
  {key:'antipm',name:'Anti-PM & Trust-PM',ic:'shield',tags:['Keamanan'],desc:'Blokir otomatis pesan pribadi dari nomor yang tidak ada di daftar trusted.',cmds:[{n:'antipm on|off|status|warn|warntext',u:'Atur Anti-PM (owner)'},{n:'trustpm [on|off|del|list|clear]',u:'Kelola whitelist PM (owner)'}]},
  {key:'self',name:'Self Mode',ic:'user',tags:['Keamanan'],desc:'Batasi respon bot hanya untuk owner secara global atau khusus per grup.',cmds:[{n:'self on|off',u:'Self mode global (owner)'},{n:'self -gc on|off',u:'Self mode per grup (owner)'}]},
  {key:'ping',name:'Ping',ic:'terminal',tags:['Info'],desc:'Cek kecepatan respon dan status aktif bot.',cmds:[{n:'ping',u:'Cek latensi bot'}]},
  {key:'menu',name:'Menu Store',ic:'list',tags:['Info'],desc:'Menampilkan daftar seluruh command Store yang sedang aktif.',cmds:[{n:'menu',u:'Tampilkan menu bot Store'}]}
];
function stTpl(t,v){return String(t||'').replace(/\{(\w+)\}/g,function(m,k){return Object.prototype.hasOwnProperty.call(v,k)?String(v[k]==null?'':v[k]):m})}
function stNowVars(){
  var n=new Date();
  return{
    date:n.toLocaleDateString('id-ID',{day:'2-digit',month:'2-digit',year:'numeric'}),
    time:n.toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit',hour12:false}).replace(':','.')
  };
}
function loadStore(force){
  var A=APP;
  if(!CUR||!isStoreBot(CUR))return Promise.resolve();
  var scope=A.selStoreGroup||GLOBAL_GID;
  if(!A.storeByScope)A.storeByScope={};
  if(!force&&A.storeByScope[scope]){
    A.store=A.storeByScope[scope];A.storeScope=scope;
    return Promise.resolve(A.store);
  }
  return api.store(CUR.id,scope).then(function(r){
    if(A!==APP)return;A.store=r;A.storeScope=scope;A.storeByScope[scope]=r;
    if(['catalog','payment','storecfg','storecmds'].indexOf(APP.page)>-1)renderPage(APP.page);
  }).catch(function(e){if(A===APP)toast(e.message)});
}

function stScopeGroup(){
  var g=groupById(APP.selStoreGroup||GLOBAL_GID);
  if(!g){APP.selStoreGroup=GLOBAL_GID;g=groupById(GLOBAL_GID)}
  return g;
}
function stSrcBadge(src,isGlobalScope){
  if(isGlobalScope)return '<span class="tg">Global</span>';
  if(src==='group')return '<span class="tg pr">Khusus grup</span>';
  if(src==='override')return '<span class="tg pr">Diubah di grup</span>';
  return '<span class="tg">Global</span>';
}
function stScopeBarHtml(kindLabel){
  var g=stScopeGroup(),isGl=!!g.global;
  return '<div class="card gp-bar" style="margin-bottom:16px"><span class="lab">Target '+esc(kindLabel)+'</span><div class="gp-row"><div class="st-grpsel"></div>'+
    (isGl?'<span class="pill"><i class="dot ok"></i>Base semua grup</span>'
      :'<label class="sw"><input type="checkbox" role="switch" class="st-grpswitch"'+(g.enabled?' checked':'')+'><span class="sw-t"></span><span>'+(g.enabled?'Bot aktif di grup ini':'Bot nonaktif di grup ini')+'</span></label>')+
    '</div><p class="hint">'+(isGl
      ?'Perubahan di <b>Global</b> menjadi base untuk semua grup. Menghapus di Global akan menghapusnya dari semua grup.'
      :'Menampilkan gabungan <b>Global + khusus grup ini</b>. Kamu bisa tambah/ubah khusus grup, sembunyikan item Global di grup ini, atau hapus dari Global.')+'</p></div>';
}
function bindStScopeBar(box){
  var host=box&&box.querySelector('.st-grpsel');if(!host)return;
  var g=stScopeGroup();
  var opts=[{id:GLOBAL_GID,name:'Global (semua grup)',global:true,meta:'Base semua grup'}].concat(
    (APP.groups||[]).map(function(x){return{id:x.id,name:x.name,pfp:x.pfp,meta:x.enabled?'Aktif':'Nonaktif'}})
  );
  groupSelect(host,{label:'Pilih Global atau grup',value:g.id,options:opts,onChange:function(id){
    APP.selStoreGroup=id;APP.store=null;APP.storeScope=null;
    renderPage(APP.page);
  }});
  var sw=box.querySelector('.st-grpswitch');
  if(sw&&!g.global){
    sw.addEventListener('change',function(){
      var on=sw.checked,A=APP;sw.disabled=true;
      api.setGroup(CUR.id,g.id,on).then(function(){
        g.enabled=on;toast(on?'Bot Store dinyalakan di grup ini':'Bot Store dimatikan di grup ini');
        if(A===APP)renderPage(APP.page);
      }).catch(function(err){sw.checked=!on;sw.disabled=false;toast(err.message)});
    });
  }
}

function stModeBar(descSimple,descAdv){
  var adv=APP.storeAdv===undefined?!mobile():!!APP.storeAdv;
  APP.storeAdv=adv;
  return '<div class="st-modebar"><div><strong>Tampilan '+(adv?'Lanjutan':'Simpel')+'</strong><p>'+(adv?descAdv:descSimple)+'</p></div>'+
    '<div class="seg" role="radiogroup" aria-label="Pilih tampilan">'+
      '<label><input type="radio" name="stView" value="simple"'+(adv?'':' checked')+'><span>Simpel</span></label>'+
      '<label><input type="radio" name="stView" value="adv"'+(adv?' checked':'')+'><span>Lanjutan</span></label>'+
    '</div></div>';
}
function bindStModeBar(box,rerenderFn){
  $$('input[name=stView]',box).forEach(function(r){
    r.addEventListener('change',function(){APP.storeAdv=(r.value==='adv');rerenderFn()});
  });
}

/* 1. Katalog Produk + Kategori Opsional + Template Katalog + Live Preview */
function renderStoreCatalog(){
  var box=$('ab-catalog');if(!box)return;
  if(!APP.store){box.innerHTML='<p class="skel">Memuat katalog…</p>';loadStore(true);return}
  var g=stScopeGroup(),isGl=!!g.global,scopeId=isGl?null:g.id;
  var prods=APP.store.products||[],hiddenProds=APP.store.hiddenProducts||[];
  var rc=Object.assign({},STORE_DEF.catalog,(APP.store.renderConfig&&APP.store.renderConfig.catalog)||{});
  var bar=stScopeBarHtml('Katalog')+stModeBar('Fokus kelola produk, kategori, dan pratinjau cepat.','Kelola produk, kategori, ubah template katalog, dan lihat pratinjau langsung.');
  var adv=!!APP.storeAdv;

  // Kumpulkan daftar kategori unik untuk quick-pick chips & pengelompokan accordion
  var secMap={},secList=[];
  prods.forEach(function(p){
    var s=String(p.section||'').trim();
    if(!s)return;
    var k=s.toLowerCase();
    if(!secMap[k]){secMap[k]=s;secList.push(s)}
  });
  secList.sort(function(a,b){return a.localeCompare(b,'id',{sensitivity:'base'})});

  function renderProdRow(p){
    var src=p.source||'global';
    var delBtns=isGl
      ? '<button type="button" class="btn danger sm" data-st-dp="'+esc(p.category)+'">Hapus Global</button>'
      : (src==='group'
        ? '<button type="button" class="btn danger sm" data-st-dp="'+esc(p.category)+'">Hapus</button>'
        : '<button type="button" class="btn alt sm" data-st-dp="'+esc(p.category)+'">Hapus di grup</button><button type="button" class="btn danger sm" data-st-dp-gl="'+esc(p.category)+'">Hapus Global</button>');
    return '<div class="store-row"><div style="min-width:0;flex:1"><div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><b>'+esc(p.category)+'</b>'+stSrcBadge(src,isGl)+'</div><pre>'+esc(p.detail)+'</pre></div>'+
      '<div style="display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0"><button type="button" class="btn alt sm" data-st-ep="'+esc(p.category)+'">Edit</button>'+delBtns+'</div></div>';
  }

  function renderGroupedList(){
    if(!prods.length){
      return '<p class="hint" style="margin-top:8px">Belum ada produk. Tambahkan dari form di atas atau via WA: <code>'+esc(PFX())+'addlist [kategori |] &lt;nama&gt;</code>.</p>';
    }
    if(!secList.length){
      return '<div class="store-list">'+prods.map(renderProdRow).join('')+'</div>';
    }
    var bySec={},uncat=[];
    prods.forEach(function(p){
      var s=String(p.section||'').trim();
      if(!s){uncat.push(p);return}
      var k=s.toLowerCase();
      if(!bySec[k])bySec[k]={label:secMap[k]||s,items:[]};
      bySec[k].items.push(p);
    });
    var html='<div class="cat-acc-list">';
    secList.forEach(function(s){
      var grp=bySec[s.toLowerCase()];if(!grp)return;
      html+='<details class="cat-acc" open>'+
        '<summary class="cat-sum"><span class="cat-sum-l"><b>'+esc(grp.label)+'</b><span class="cat-sum-cnt">'+grp.items.length+' item</span></span>'+
        '<button type="button" class="btn alt sm cat-add-btn" data-st-add-sec="'+esc(grp.label)+'" aria-label="Tambah produk di kategori '+esc(grp.label)+'">+ Tambah</button></summary>'+
        '<div class="cat-acc-body">'+grp.items.map(renderProdRow).join('')+'</div></details>';
    });
    if(uncat.length){
      html+='<details class="cat-acc" open>'+
        '<summary class="cat-sum"><span class="cat-sum-l"><b>Tanpa Kategori</b><span class="cat-sum-cnt">'+uncat.length+' item</span></span>'+
        '<button type="button" class="btn alt sm cat-add-btn" data-st-add-sec="" aria-label="Tambah produk tanpa kategori">+ Tambah</button></summary>'+
        '<div class="cat-acc-body">'+uncat.map(renderProdRow).join('')+'</div></details>';
    }
    html+='</div>';
    return html;
  }

  var chipsHtml=secList.length
    ? '<div class="cat-chips" role="group" aria-label="Pilih cepat kategori">'+
        '<button type="button" class="cat-chip" data-st-pick-sec="">Tanpa kategori</button>'+
        secList.map(function(s){return '<button type="button" class="cat-chip" data-st-pick-sec="'+esc(s)+'">'+esc(s)+'</button>'}).join('')+
      '</div>'
    : '';

  box.innerHTML=bar+
    '<div class="edit">'+
      '<div class="stack">'+
        '<div class="card"><h3>Tambah / Edit Produk '+(isGl?'(Global)':'('+esc(g.name)+')')+'</h3>'+
          '<p class="hint" style="margin-top:4px">Pembeli cukup mengetik nama produk (tanpa prefix) untuk auto-detail. Kategori bersifat opsional untuk mengelompokkan daftar di <code>'+esc(PFX())+'list</code>.</p>'+
          '<form id="stProdForm" class="stack" style="margin-top:14px">'+
            '<div class="cat-form-row">'+
              '<div><label class="lab" for="stProdSec">Kategori (opsional)</label><input class="inp" id="stProdSec" maxlength="60" placeholder="Kosongkan jika tanpa kategori"></div>'+
              '<div><label class="lab" for="stProdCat">Nama produk / kata kunci</label><input class="inp" id="stProdCat" maxlength="60" placeholder="Contoh: am, netflix, spotify"></div>'+
            '</div>'+
            chipsHtml+
            '<div><label class="lab" for="stProdDet">Detail produk</label><textarea class="inp" id="stProdDet" rows="4" maxlength="4000" placeholder="Halo {user}! Harga & detail produk..."></textarea></div>'+
            '<div><button type="submit" class="btn sm" id="stProdSave">'+(isGl?'Simpan ke Global':'Simpan ke grup ini')+'</button></div>'+
          '</form>'+
          '<div style="margin-top:18px"><span class="lab">Daftar produk ('+prods.length+(secList.length?' · '+secList.length+' kategori':'')+')</span>'+
          renderGroupedList()+
          '</div>'+
          (!isGl&&hiddenProds.length?'<div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)"><span class="lab">Disembunyikan dari Global ('+hiddenProds.length+')</span><div class="store-list" style="margin-top:8px">'+hiddenProds.map(function(hp){
            return '<div class="store-row"><div style="min-width:0;flex:1"><b>'+esc(hp.category)+'</b><p class="hint" style="margin:2px 0 0">Disembunyikan di grup ini (masih ada di Global)</p></div><div style="display:flex;gap:6px;flex-wrap:wrap"><button type="button" class="btn alt sm" data-st-rp="'+esc(hp.category)+'">Pulihkan</button><button type="button" class="btn danger sm" data-st-dp-gl="'+esc(hp.category)+'">Hapus Global</button></div></div>';
          }).join('')+'</div></div>':'')+
        '</div>'+
        '<div class="card"'+(adv?'':' hidden')+'><h3>Template Katalog</h3>'+
          '<p class="hint" style="margin-top:4px">Ubah tampilan pesan saat pembeli mengetik <code>'+esc(PFX())+'list</code>. Perubahan langsung terlihat di pratinjau.</p>'+
          '<form id="stCatTplForm" class="stack" style="margin-top:14px">'+
            '<div><label class="lab" for="stCatH">Header</label><textarea class="inp" id="stCatH" rows="4" maxlength="2000">'+esc(rc.header||'')+'</textarea>'+vbar(['date','time'])+'</div>'+
            '<div><label class="lab" for="stCatCH">Format judul kategori (jika pakai kategori)</label><input class="inp" id="stCatCH" maxlength="200" value="'+esc(rc.categoryHeader||'*{category}*')+'">'+vbar(['category'])+'</div>'+
            '<div><label class="lab" for="stCatUH">Judul produk tanpa kategori (opsional)</label><input class="inp" id="stCatUH" maxlength="200" placeholder="Kosongkan agar tampil tanpa judul" value="'+esc(rc.uncategorizedHeader||'')+'"></div>'+
            '<div><label class="lab" for="stCatI">Format tiap produk</label><input class="inp" id="stCatI" maxlength="200" value="'+esc(rc.item||'• {value}')+'">'+vbar(['value'])+'</div>'+
            '<div><label class="lab" for="stCatE">Teks jika kosong</label><input class="inp" id="stCatE" maxlength="200" value="'+esc(rc.empty||'')+'"></div>'+
            '<div><label class="lab" for="stCatF">Footer</label><textarea class="inp" id="stCatF" rows="3" maxlength="2000">'+esc(rc.footer||'')+'</textarea>'+vbar(['date','time'])+'</div>'+
            '<div class="row-act"><button type="submit" class="btn sm" id="stCatSave">Simpan template</button><button type="button" class="btn alt sm" id="stCatReset">Kembalikan default</button></div>'+
          '</form>'+
        '</div>'+
      '</div>'+
      '<div class="pv-side"><span class="lab">Pratinjau langsung ('+esc(PFX())+'list)</span><div id="stCatPrev"></div><p class="hint">Pratinjau otomatis diperbarui saat kamu mengubah kategori, produk, atau template.</p></div>'+
    '</div>';
  bindStScopeBar(box);
  bindStModeBar(box,renderStoreCatalog);

  function syncChipActive(){
    var cur=($('stProdSec').value||'').trim().toLowerCase();
    $$('[data-st-pick-sec]',box).forEach(function(ch){
      var val=String(ch.getAttribute('data-st-pick-sec')||'').trim().toLowerCase();
      ch.classList.toggle('on',val===cur);
    });
  }
  syncChipActive();
  $('stProdSec').addEventListener('input',syncChipActive);
  $$('[data-st-pick-sec]',box).forEach(function(ch){
    ch.addEventListener('click',function(){
      $('stProdSec').value=ch.getAttribute('data-st-pick-sec')||'';
      syncChipActive();
      $('stProdCat').focus();
    });
  });
  $$('[data-st-add-sec]',box).forEach(function(btn){
    btn.addEventListener('click',function(e){
      e.preventDefault();e.stopPropagation();
      $('stProdSec').value=btn.getAttribute('data-st-add-sec')||'';
      syncChipActive();
      $('stProdCat').value='';$('stProdDet').value='';
      $('stProdCat').scrollIntoView({behavior:'smooth',block:'center'});
      $('stProdCat').focus();
    });
  });

  function drawCatPrev(){
    var nv=stNowVars(),h=$('stCatH').value,ch=$('stCatCH').value||'*{category}*',uh=$('stCatUH').value||'',it=$('stCatI').value||'• {value}',em=$('stCatE').value,f=$('stCatF').value;
    var items=prods.length
      ? prods.map(function(p){return{name:p.category,section:String(p.section||'').trim()}})
      : [{name:'Produk A',section:'Kategori 1'},{name:'Produk B',section:'Kategori 1'},{name:'Produk C',section:'Kategori 2'}];
    var hasSec=items.some(function(x){return !!x.section});
    var body='';
    if(!items.length){
      body=stTpl(em,nv);
    }else if(!hasSec){
      var flat=items.map(function(x){return x.name}).sort(function(a,b){return a.localeCompare(b,'id',{sensitivity:'base'})});
      body=flat.map(function(x){return stTpl(it,Object.assign({value:x,category:''},nv))}).join('\n');
    }else{
      var gm={},gk=[],uc=[];
      items.forEach(function(x){
        if(!x.section){uc.push(x.name);return}
        var k=x.section.toLowerCase();
        if(!gm[k]){gm[k]={label:x.section,list:[]};gk.push(k)}
        gm[k].list.push(x.name);
      });
      gk.sort(function(a,b){return gm[a].label.localeCompare(gm[b].label,'id',{sensitivity:'base'})});
      var blocks=gk.map(function(k){
        var gr=gm[k];
        var sorted=gr.list.slice().sort(function(a,b){return a.localeCompare(b,'id',{sensitivity:'base'})});
        var hdr=stTpl(ch,Object.assign({category:gr.label},nv));
        var rows=sorted.map(function(v){return stTpl(it,Object.assign({value:v,category:gr.label},nv))}).join('\n');
        return [hdr,rows].filter(Boolean).join('\n');
      });
      if(uc.length){
        var su=uc.slice().sort(function(a,b){return a.localeCompare(b,'id',{sensitivity:'base'})});
        var uhdr=uh?stTpl(uh,nv):'';
        var urows=su.map(function(v){return stTpl(it,Object.assign({value:v,category:''},nv))}).join('\n');
        blocks.push([uhdr,urows].filter(Boolean).join('\n'));
      }
      body=blocks.join('\n\n');
    }
    var joiner=hasSec?'\n\n':'\n';
    var txt=[stTpl(h,nv),body,stTpl(f,nv)].filter(function(s){return s!==''}).join(joiner);
    $('stCatPrev').innerHTML='<div class="mnu">'+fmtMd(txt)+'</div>';
  }
  drawCatPrev();
  ['stCatH','stCatCH','stCatUH','stCatI','stCatE','stCatF'].forEach(function(id){$(id).addEventListener('input',drawCatPrev)});
  $('stCatTplForm').addEventListener('click',function(e){
    var v=e.target.closest('[data-v]');if(!v)return;
    var ta=v.closest('div').parentNode.querySelector('textarea,input');if(!ta)return;
    ta.value+=v.getAttribute('data-v');ta.focus();drawCatPrev();
  });
  $('stCatReset').addEventListener('click',function(){
    $('stCatH').value=STORE_DEF.catalog.header;$('stCatCH').value=STORE_DEF.catalog.categoryHeader;
    $('stCatUH').value=STORE_DEF.catalog.uncategorizedHeader;$('stCatI').value=STORE_DEF.catalog.item;
    $('stCatE').value=STORE_DEF.catalog.empty;$('stCatF').value=STORE_DEF.catalog.footer;
    drawCatPrev();toast('Diisi ulang ke default. Klik Simpan template untuk menerapkan.');
  });
  $('stCatTplForm').addEventListener('submit',function(e){
    e.preventDefault();var btn=$('stCatSave');btn.disabled=true;
    var catCfg={
      header:$('stCatH').value,
      categoryHeader:$('stCatCH').value,
      uncategorizedHeader:$('stCatUH').value,
      item:$('stCatI').value,
      empty:$('stCatE').value,
      footer:$('stCatF').value
    };
    api.setStoreSettings(CUR.id,{renderConfig:{catalog:catCfg}}).then(function(){
      APP.store.renderConfig=APP.store.renderConfig||{};
      APP.store.renderConfig.catalog=Object.assign({},APP.store.renderConfig.catalog,catCfg);
      btn.disabled=false;toast('Template katalog disimpan');
    }).catch(function(err){btn.disabled=false;toast(err.message)});
  });
  $('stProdForm').addEventListener('submit',function(e){
    e.preventDefault();
    var sec=$('stProdSec').value.trim(),cat=$('stProdCat').value.trim(),det=$('stProdDet').value.trim();
    if(!cat||!det){toast('Isi nama produk dan detailnya dulu');return}
    var btn=$('stProdSave');btn.disabled=true;
    api.setStoreProduct(CUR.id,{category:cat,detail:det,section:sec,group:scopeId||undefined}).then(function(r){
      APP.store.products=r.products||APP.store.products;
      if(r.hiddenProducts)APP.store.hiddenProducts=r.hiddenProducts;
      toast(isGl?'Produk Global disimpan':'Produk disimpan untuk grup ini');renderStoreCatalog();
    }).catch(function(err){btn.disabled=false;toast(err.message)});
  });
  $$('[data-st-ep]',box).forEach(function(b){b.addEventListener('click',function(){
    var cat=b.getAttribute('data-st-ep'),p=prods.filter(function(x){return x.category===cat})[0];
    if(!p)return;
    $('stProdSec').value=p.section||'';
    $('stProdCat').value=p.category;
    $('stProdDet').value=p.detail;
    syncChipActive();
    $('stProdCat').scrollIntoView({behavior:'smooth',block:'center'});
    $('stProdCat').focus();
  })});
  $$('[data-st-dp]',box).forEach(function(b){b.addEventListener('click',function(){
    var cat=b.getAttribute('data-st-dp');
    var msg=isGl?'Hapus produk "'+cat+'" dari Global (semua grup)?':'Hapus produk "'+cat+'" di grup ini?';
    if(!confirm(msg))return;
    api.delStoreProduct(CUR.id,cat,scopeId,false).then(function(r){
      APP.store.products=r.products||[];APP.store.hiddenProducts=r.hiddenProducts||[];
      toast(isGl?'Produk dihapus dari Global':'Produk dihapus dari grup ini');renderStoreCatalog();
    }).catch(function(err){toast(err.message)});
  })});
  $$('[data-st-dp-gl]',box).forEach(function(b){b.addEventListener('click',function(){
    var cat=b.getAttribute('data-st-dp-gl');
    if(!confirm('Hapus produk "'+cat+'" secara GLOBAL dari semua grup?'))return;
    api.delStoreProduct(CUR.id,cat,scopeId,true).then(function(r){
      APP.store.products=r.products||[];APP.store.hiddenProducts=r.hiddenProducts||[];
      toast('Produk dihapus dari Global (semua grup)');renderStoreCatalog();
    }).catch(function(err){toast(err.message)});
  })});
  $$('[data-st-rp]',box).forEach(function(b){b.addEventListener('click',function(){
    var cat=b.getAttribute('data-st-rp');
    api.setStoreProduct(CUR.id,{category:cat,group:scopeId,restore:true}).then(function(r){
      APP.store.products=r.products||[];APP.store.hiddenProducts=r.hiddenProducts||[];
      toast('Produk dipulihkan dari Global');renderStoreCatalog();
    }).catch(function(err){toast(err.message)});
  })});
}

/* 2. Pembayaran & QRIS + Template Payment + Live Preview */
function renderStorePayment(){
  var box=$('ab-payment');if(!box)return;
  if(!APP.store){box.innerHTML='<p class="skel">Memuat pembayaran…</p>';loadStore(true);return}
  var g=stScopeGroup(),isGl=!!g.global,scopeId=isGl?null:g.id;
  var pays=APP.store.payments||[],hiddenPays=APP.store.hiddenPayments||[],qv=APP.store.qrisUpdatedAt;
  var qrisOn=APP.store.qrisEnabled!==false;
  var rc=(APP.store.renderConfig&&APP.store.renderConfig.payment)||STORE_DEF.payment;
  var qrisSrc=(!DEMO&&qv)?('/api/bots/'+encodeURIComponent(CUR.id)+'/store/qris?v='+encodeURIComponent(qv)):'/default-qris.jpg';
  var bar=stScopeBarHtml('Pembayaran')+stModeBar('Fokus atur QRIS & rekening/e-wallet.','Atur QRIS, rekening, dan kustomisasi template caption payment.');
  var adv=!!APP.storeAdv;
  box.innerHTML=bar+
    '<div class="edit">'+
      '<div class="stack">'+
        '<div class="card"><h3>Gambar QRIS Toko (Opsional)</h3>'+
          '<p class="hint" style="margin-top:4px">Disimpan permanen di server bot dan dikirim bersama command <code>'+esc(PFX())+'payment</code>. Bisa dimatikan bila toko tidak memakai QRIS.</p>'+
          '<div class="stack" style="margin-top:12px">'+
            '<label class="sw"><input type="checkbox" role="switch" id="stQrisOn"'+(qrisOn?' checked':'')+'><span class="sw-t"></span><span>Tampilkan gambar QRIS saat command payment</span></label>'+
            '<div id="stQrisUpload"'+(qrisOn?'':' hidden')+' style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">'+
              '<label class="lab" for="stQrisFile" style="margin:0">Ganti gambar QRIS</label>'+
              '<input type="file" id="stQrisFile" accept="image/png,image/jpeg,image/webp">'+
              '<p class="hint" style="margin:0">Format JPG/PNG/WebP, maks 2 MB. Bisa juga via WA: kirim gambar dengan caption <code>'+esc(PFX())+'setqris</code>.</p>'+
            '</div>'+
          '</div>'+
        '</div>'+
        '<div class="card"><h3>Metode Pembayaran '+(isGl?'(Global)':'('+esc(g.name)+')')+'</h3>'+
          '<p class="hint" style="margin-top:4px">Kamu bisa menambahkan lebih dari satu metode (DANA, GoPay, OVO, BCA, dll).</p>'+
          '<form id="stPayForm" class="pay-form" style="margin-top:12px">'+
            '<div><label class="lab" for="stPayName">Metode</label><input class="inp" id="stPayName" maxlength="40" placeholder="dana / gopay / bca"></div>'+
            '<div><label class="lab" for="stPayVal">Nomor / Rekening</label><input class="inp" id="stPayVal" maxlength="160" placeholder="081234567890 a.n Toko"></div>'+
            '<button type="submit" class="btn sm" id="stPaySave">'+(isGl?'Simpan Global':'Simpan di grup')+'</button>'+
          '</form>'+
          (pays.length?'<div class="store-list">'+pays.map(function(m){
            var src=m.source||'global';
            var delBtns=isGl
              ? '<button type="button" class="btn danger sm" data-st-dm="'+esc(m.name)+'">Hapus Global</button>'
              : (src==='group'
                ? '<button type="button" class="btn danger sm" data-st-dm="'+esc(m.name)+'">Hapus</button>'
                : '<button type="button" class="btn alt sm" data-st-dm="'+esc(m.name)+'">Hapus di grup</button><button type="button" class="btn danger sm" data-st-dm-gl="'+esc(m.name)+'">Hapus Global</button>');
            return '<div class="store-row"><div style="min-width:0;flex:1"><div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><b>'+esc(String(m.name).toUpperCase())+'</b>'+stSrcBadge(src,isGl)+'</div><p class="hint" style="margin:4px 0 0">'+esc(m.value)+'</p></div>'+
              '<div style="display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0">'+delBtns+'</div></div>';
          }).join('')+'</div>':'<p class="hint" style="margin-top:12px">Belum ada metode pembayaran tambahan.</p>')+
          (!isGl&&hiddenPays.length?'<div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)"><span class="lab">Disembunyikan dari Global ('+hiddenPays.length+')</span><div class="store-list" style="margin-top:8px">'+hiddenPays.map(function(hp){
            return '<div class="store-row"><div style="min-width:0;flex:1"><b>'+esc(String(hp.name).toUpperCase())+'</b><p class="hint" style="margin:2px 0 0">Disembunyikan di grup ini</p></div><div style="display:flex;gap:6px;flex-wrap:wrap"><button type="button" class="btn alt sm" data-st-rm="'+esc(hp.name)+'">Pulihkan</button><button type="button" class="btn danger sm" data-st-dm-gl="'+esc(hp.name)+'">Hapus Global</button></div></div>';
          }).join('')+'</div></div>':'')+
        '</div>'+
        '<div class="card"'+(adv?'':' hidden')+'><h3>Template Payment</h3>'+
          '<p class="hint" style="margin-top:4px">Template pesan yang dikirim saat pembeli mengetik <code>'+esc(PFX())+'payment</code>.</p>'+
          '<form id="stPayTplForm" class="stack" style="margin-top:14px">'+
            '<div><label class="lab" for="stPayH">Header</label><textarea class="inp" id="stPayH" rows="4" maxlength="2000">'+esc(rc.header||'')+'</textarea>'+vbar(['date','time'])+'</div>'+
            '<div><label class="lab" for="stPayM">Format tiap metode</label><input class="inp" id="stPayM" maxlength="200" value="'+esc(rc.method||'• {name} : {value}')+'">'+vbar(['name','value'])+'</div>'+
            '<div><label class="lab" for="stPayE">Teks jika metode kosong</label><input class="inp" id="stPayE" maxlength="200" value="'+esc(rc.empty||'')+'"></div>'+
            '<div><label class="lab" for="stPayF">Footer</label><textarea class="inp" id="stPayF" rows="3" maxlength="2000">'+esc(rc.footer||'')+'</textarea>'+vbar(['date','time'])+'</div>'+
            '<div class="row-act"><button type="submit" class="btn sm" id="stPayTplSave">Simpan template</button><button type="button" class="btn alt sm" id="stPayTplReset">Kembalikan default</button></div>'+
          '</form>'+
        '</div>'+
      '</div>'+
      '<div class="pv-side"><span class="lab">Pratinjau langsung ('+esc(PFX())+'payment)</span><div id="stPayPrev"></div><p class="hint">Frame gambar otomatis mengikuti ukuran QRIS. Jika QRIS dimatikan, bot hanya mengirim teks metode bayar.</p></div>'+
    '</div>';
  bindStScopeBar(box);
  bindStModeBar(box,renderStorePayment);

  function drawPayPrev(){
    var nv=stNowVars(),h=$('stPayH').value,mt=$('stPayM').value||'• {name} : {value}',em=$('stPayE').value,f=$('stPayF').value;
    var items=pays.length?pays:[{name:'DANA',value:'081234567890 a.n Contoh'}];
    var body=items.length?items.map(function(m){return stTpl(mt,Object.assign({name:String(m.name).toUpperCase(),value:m.value},nv))}).join('\n'):stTpl(em,nv);
    var cap=[stTpl(h,nv),body,stTpl(f,nv)].filter(function(s){return s!==''}).join('\n');
    var showQ=$('stQrisOn').checked;
    $('stPayPrev').innerHTML=showQ
      ? '<div class="mcard"><img src="'+esc(qrisSrc)+'" alt="QRIS Toko" style="width:100%;height:auto;display:block;max-height:none;object-fit:contain"><div class="mcard-b"><p>'+fmtMd(cap)+'</p></div></div>'
      : '<div class="mnu">'+fmtMd(cap)+'</div>';
  }
  drawPayPrev();
  $('stQrisOn').addEventListener('change',function(){
    var on=$('stQrisOn').checked;
    $('stQrisUpload').hidden=!on;
    drawPayPrev();
    api.setStoreSettings(CUR.id,{qrisEnabled:on}).then(function(){
      APP.store.qrisEnabled=on;toast(on?'QRIS diaktifkan':'QRIS disembunyikan (hanya teks)');
    }).catch(function(err){$('stQrisOn').checked=!on;$('stQrisUpload').hidden=on;drawPayPrev();toast(err.message)});
  });
  ['stPayH','stPayM','stPayE','stPayF'].forEach(function(id){$(id).addEventListener('input',drawPayPrev)});
  $('stPayTplForm').addEventListener('click',function(e){
    var v=e.target.closest('[data-v]');if(!v)return;
    var ta=v.closest('div').parentNode.querySelector('textarea,input');if(!ta)return;
    ta.value+=v.getAttribute('data-v');ta.focus();drawPayPrev();
  });
  $('stPayTplReset').addEventListener('click',function(){
    $('stPayH').value=STORE_DEF.payment.header;$('stPayM').value=STORE_DEF.payment.method;
    $('stPayE').value=STORE_DEF.payment.empty;$('stPayF').value=STORE_DEF.payment.footer;
    drawPayPrev();toast('Diisi ulang ke default — klik Simpan template untuk menerapkan');
  });
  $('stPayTplForm').addEventListener('submit',function(e){
    e.preventDefault();var btn=$('stPayTplSave');btn.disabled=true;
    var payCfg={header:$('stPayH').value,method:$('stPayM').value,empty:$('stPayE').value,footer:$('stPayF').value};
    api.setStoreSettings(CUR.id,{renderConfig:{payment:payCfg}}).then(function(){
      APP.store.renderConfig=APP.store.renderConfig||{};
      APP.store.renderConfig.payment=Object.assign({},APP.store.renderConfig.payment,payCfg);
      btn.disabled=false;toast('Template payment disimpan');
    }).catch(function(err){btn.disabled=false;toast(err.message)});
  });
  var qf=$('stQrisFile');
  if(qf)qf.addEventListener('change',function(){
    var f=qf.files&&qf.files[0];if(!f)return;
    if(f.size>2*1024*1024){toast('Ukuran gambar maksimal 2 MB');qf.value='';return}
    var rd=new FileReader();
    rd.onload=function(){
      api.setStoreQris(CUR.id,String(rd.result||'')).then(function(r){
        APP.store.qrisUpdatedAt=r.qrisUpdatedAt||new Date().toISOString();
        toast('QRIS berhasil disimpan');renderStorePayment();
      }).catch(function(err){toast(err.message)});
    };
    rd.readAsDataURL(f);
  });
  $('stPayForm').addEventListener('submit',function(e){
    e.preventDefault();
    var n=$('stPayName').value.trim(),v=$('stPayVal').value.trim();
    if(!n||!v){toast('Isi nama metode dan nomornya');return}
    api.setStorePayment(CUR.id,{name:n,value:v,group:scopeId||undefined}).then(function(r){
      APP.store.payments=r.payments||APP.store.payments;
      if(r.hiddenPayments)APP.store.hiddenPayments=r.hiddenPayments;
      toast(isGl?'Metode pembayaran Global disimpan':'Metode pembayaran disimpan untuk grup ini');renderStorePayment();
    }).catch(function(err){toast(err.message)});
  });
  $$('[data-st-dm]',box).forEach(function(b){b.addEventListener('click',function(){
    var n=b.getAttribute('data-st-dm');
    var msg=isGl?'Hapus metode "'+n+'" dari Global (semua grup)?':'Hapus metode "'+n+'" di grup ini?';
    if(!confirm(msg))return;
    api.delStorePayment(CUR.id,n,scopeId,false).then(function(r){
      APP.store.payments=r.payments||[];APP.store.hiddenPayments=r.hiddenPayments||[];
      toast(isGl?'Metode dihapus dari Global':'Metode dihapus dari grup ini');renderStorePayment();
    }).catch(function(err){toast(err.message)});
  })});
  $$('[data-st-dm-gl]',box).forEach(function(b){b.addEventListener('click',function(){
    var n=b.getAttribute('data-st-dm-gl');
    if(!confirm('Hapus metode "'+n+'" secara GLOBAL dari semua grup?'))return;
    api.delStorePayment(CUR.id,n,scopeId,true).then(function(r){
      APP.store.payments=r.payments||[];APP.store.hiddenPayments=r.hiddenPayments||[];
      toast('Metode dihapus dari Global (semua grup)');renderStorePayment();
    }).catch(function(err){toast(err.message)});
  })});
  $$('[data-st-rm]',box).forEach(function(b){b.addEventListener('click',function(){
    var n=b.getAttribute('data-st-rm');
    api.setStorePayment(CUR.id,{name:n,group:scopeId,restore:true}).then(function(r){
      APP.store.payments=r.payments||[];APP.store.hiddenPayments=r.hiddenPayments||[];
      toast('Metode dipulihkan dari Global');renderStorePayment();
    }).catch(function(err){toast(err.message)});
  })});
}

/* 3. Order Status, Notif Grup Masuk/Keluar & Keamanan + Live Preview */
function renderStoreConfig(){
  var box=$('ab-storecfg');if(!box)return;
  if(!APP.store){box.innerHTML='<p class="skel">Memuat pengaturan Store…</p>';loadStore(true);return}
  var st=APP.store,rc=st.renderConfig||{},ord=rc.orderStatus||STORE_DEF.orderStatus,gn=rc.groupNotify||STORE_DEF.groupNotify;
  var apm=st.antipm||{},sf=st.self||{},sw=st.autoreactsw||{},ar=st.autoread||{};
  var apmAct=apm.action||'block',arScope=ar.scope||'all';
  var bar=stModeBar('Sakelar cepat untuk Anti-PM, Auto React Status, Auto Read, Self Mode, dan Notifikasi Grup.','Ubah semua template status order, notifikasi grup, aksi Anti-PM, dan opsi detail otomatisasi.');
  var adv=!!APP.storeAdv;
  box.innerHTML=bar+
    '<form id="stCfgForm" class="edit">'+
      '<div class="stack">'+
        '<div class="card"><h3>Keamanan &amp; Operasional</h3>'+
          '<div class="stack" style="margin-top:12px">'+
            '<label class="sw"><input type="checkbox" role="switch" id="stApmOn"'+(apm.enabled?' checked':'')+'><span class="sw-t"></span><span>Anti-PM (cegat chat pribadi non-trusted)</span></label>'+
            '<div><label class="lab" for="stApmAct">Aksi Anti-PM</label><select class="inp" id="stApmAct">'+
              '<option value="block"'+(apmAct==='block'?' selected':'')+'>Peringatkan lalu blokir otomatis</option>'+
              '<option value="warn_only"'+(apmAct==='warn_only'?' selected':'')+'>Peringatkan saja (tanpa blokir)</option>'+
              '<option value="silent_block"'+(apmAct==='silent_block'?' selected':'')+'>Blokir langsung (tanpa kirim pesan)</option>'+
              '<option value="ignore"'+(apmAct==='ignore'?' selected':'')+'>Abaikan diam-diam (tanpa balas/blokir)</option>'+
            '</select></div>'+
            '<label class="sw"><input type="checkbox" role="switch" id="stApmWarn"'+(apm.warn!==false?' checked':'')+'><span class="sw-t"></span><span>Kirim pesan peringatan sebelum blokir PM</span></label>'+
            '<label class="sw"><input type="checkbox" role="switch" id="stApmNotif"'+(apm.notifyOwner!==false?' checked':'')+'><span class="sw-t"></span><span>Kirim notifikasi ke owner saat ada PM dicegat</span></label>'+
            '<label class="sw"><input type="checkbox" role="switch" id="stSelfGlobal"'+(sf.global?' checked':'')+'><span class="sw-t"></span><span>Self Mode Global (hanya owner yang bisa memakai bot)</span></label>'+
            '<label class="sw"><input type="checkbox" role="switch" id="stGrpNotif"'+(st.groupNotifyEnabled?' checked':'')+'><span class="sw-t"></span><span>Aktifkan notifikasi otomatis di grup (masuk/keluar)</span></label>'+
            '<div'+(adv?'':' hidden')+'><label class="lab" for="stApmTxt">Pesan peringatan Anti-PM</label><textarea class="inp" id="stApmTxt" rows="3" maxlength="1000" placeholder="Kosongkan untuk pakai pesan default">'+esc(apm.warnText||'')+'</textarea>'+vbar(['user','botName','owner'])+'</div>'+
          '</div>'+
        '</div>'+
        '<div class="card"><h3>Auto React Status &amp; Auto Read</h3>'+
          '<div class="stack" style="margin-top:12px">'+
            '<label class="sw"><input type="checkbox" role="switch" id="stSwOn"'+(sw.enabled?' checked':'')+'><span class="sw-t"></span><span>Auto React Status (lihat &amp; react status WhatsApp kontak otomatis)</span></label>'+
            '<label class="sw"><input type="checkbox" role="switch" id="stSwReadOnly"'+(sw.readOnly?' checked':'')+'><span class="sw-t"></span><span>Hanya lihat status saja (tanpa kirim emoji)</span></label>'+
            '<div><span class="lab" id="stSwEmojisL">Daftar emoji reaksi status</span><input type="hidden" id="stSwEmojis" value="'+esc(sw.emojis||'🔥, ❤️, 😍, 👍, ✨, 👏, 😂')+'"><div class="chips" data-chip-box="stSwEmojis" data-chip-mode="text"><input aria-labelledby="stSwEmojisL" placeholder="Ketik / tempel emoji lalu Enter" autocapitalize="off" autocorrect="off" spellcheck="false"></div></div>'+
            '<div'+(adv?'':' hidden')+'><label class="lab" for="stSwDelay">Jeda react status (detik, 0–10)</label><input class="inp" id="stSwDelay" type="number" min="0" max="10" value="'+esc(sw.delaySec!=null?sw.delaySec:2)+'"></div>'+
            '<div'+(adv?'':' hidden')+'><span class="lab" id="stSwExcludeL">Kecualikan nomor status (opsional)</span><input type="hidden" id="stSwExclude" value="'+esc(sw.excludeNumbers||'')+'"><div class="chips" data-chip-box="stSwExclude" data-chip-mode="num"><input aria-labelledby="stSwExcludeL" placeholder="Ketik nomor lalu Enter" autocapitalize="off" autocorrect="off" spellcheck="false"></div></div>'+
            '<label class="sw"><input type="checkbox" role="switch" id="stArOn"'+(ar.enabled?' checked':'')+'><span class="sw-t"></span><span>Auto Read (otomatis centang biru pesan masuk)</span></label>'+
            '<div><label class="lab" for="stArScope">Target Auto Read</label><select class="inp" id="stArScope">'+
              '<option value="all"'+(arScope==='all'?' selected':'')+'>Semua chat (Grup &amp; Pribadi)</option>'+
              '<option value="private"'+(arScope==='private'?' selected':'')+'>Chat pribadi (PM) saja</option>'+
              '<option value="group"'+(arScope==='group'?' selected':'')+'>Grup saja</option>'+
            '</select></div>'+
            '<div'+(adv?'':' hidden')+'><label class="lab" for="stArDelay">Jeda Auto Read (detik, 0–10)</label><input class="inp" id="stArDelay" type="number" min="0" max="10" value="'+esc(ar.delaySec!=null?ar.delaySec:1)+'"></div>'+
          '</div>'+
        '</div>'+
        '<div class="card"'+(adv?'':' hidden')+'><h3>Template Status Pesanan</h3>'+
          '<p class="hint" style="margin-top:4px">Dipakai saat owner mengetik <code>'+esc(PFX())+'proses</code> dan <code>'+esc(PFX())+'done</code>.</p>'+
          '<div class="stack" style="margin-top:12px">'+
            '<div><label class="lab" for="stOrdP">Status Diproses ('+esc(PFX())+'proses)</label><textarea class="inp" id="stOrdP" rows="4" maxlength="2000">'+esc(ord.pending||'')+'</textarea>'+vbar(['user','item','date','time'])+'</div>'+
            '<div><label class="lab" for="stOrdD">Status Selesai ('+esc(PFX())+'done)</label><textarea class="inp" id="stOrdD" rows="4" maxlength="2000">'+esc(ord.done||'')+'</textarea>'+vbar(['user','item','date','time'])+'</div>'+
          '</div>'+
        '</div>'+
        '<div class="card"'+(adv?'':' hidden')+'><h3>Template Notifikasi Grup</h3>'+
          '<div class="stack" style="margin-top:12px">'+
            '<div><label class="lab" for="stGnAdd">Pesan anggota masuk</label><textarea class="inp" id="stGnAdd" rows="2" maxlength="1000">'+esc(gn.add||'')+'</textarea>'+vbar(['tag','groupName','actorLine'])+'</div>'+
            '<div><label class="lab" for="stGnRem">Pesan anggota keluar</label><textarea class="inp" id="stGnRem" rows="2" maxlength="1000">'+esc(gn.remove||'')+'</textarea>'+vbar(['tag','groupName','actorLine'])+'</div>'+
            '<div><label class="lab" for="stGnPro">Pesan jadi admin (promote)</label><input class="inp" id="stGnPro" maxlength="500" value="'+esc(gn.promote||'')+'"></div>'+
            '<div><label class="lab" for="stGnDem">Pesan dicopot admin (demote)</label><input class="inp" id="stGnDem" maxlength="500" value="'+esc(gn.demote||'')+'"></div>'+
          '</div>'+
        '</div>'+
        '<div class="row-act"><button type="submit" class="btn" id="stCfgSave">Simpan pengaturan</button>'+(adv?'<button type="button" class="btn alt" id="stCfgReset">Reset template default</button>':'')+'</div>'+
      '</div>'+
      '<div class="pv-side"><span class="lab">Pratinjau langsung</span><div id="stCfgPrev"></div><p class="hint">Pratinjau status pesanan, notifikasi grup, dan peringatan Anti-PM berubah real-time.</p></div>'+
    '</form>';
  bindStModeBar(box,renderStoreConfig);
  bindChipBoxes(box);

  function drawCfgPrev(){
    var nv=stNowVars();
    var pTxt=stTpl($('stOrdP').value,Object.assign({user:'@Budi',item:'Alight Motion 1 Bulan'},nv));
    var dTxt=stTpl($('stOrdD').value,Object.assign({user:'@Budi',item:'Alight Motion 1 Bulan'},nv));
    var gAdd=stTpl($('stGnAdd').value,Object.assign({tag:'@Budi',groupName:'Grup Pembeli',actorLine:''},nv));
    var gRem=stTpl($('stGnRem').value,Object.assign({tag:'@Budi',groupName:'Grup Pembeli',actorLine:''},nv));
    var apmT=$('stApmTxt').value.trim()||STORE_DEF.antipmWarn;
    $('stCfgPrev').innerHTML=
      '<div class="stack" style="gap:10px">'+
        '<div class="mnu"><small style="opacity:.75">[Status Proses]</small>\n'+fmtMd(pTxt)+'</div>'+
        '<div class="mnu"><small style="opacity:.75">[Status Selesai]</small>\n'+fmtMd(dTxt)+'</div>'+
        '<div class="mnu"><small style="opacity:.75">[Notif Grup: '+($('stGrpNotif').checked?'Aktif':'Nonaktif')+']</small>\n'+fmtMd(gAdd+'\n'+gRem)+'</div>'+
        '<div class="mnu"><small style="opacity:.75">[Anti-PM: '+($('stApmOn').checked?'Aktif':'Nonaktif')+']</small>\n'+fmtMd(apmT)+'</div>'+
      '</div>';
  }
  drawCfgPrev();
  ['stOrdP','stOrdD','stGnAdd','stGnRem','stGnPro','stGnDem','stApmTxt','stGrpNotif','stApmOn'].forEach(function(id){
    $(id).addEventListener('input',drawCfgPrev);$(id).addEventListener('change',drawCfgPrev);
  });
  $('stCfgForm').addEventListener('click',function(e){
    var v=e.target.closest('[data-v]');if(!v)return;
    var ta=v.closest('div').parentNode.querySelector('textarea,input');if(!ta)return;
    ta.value+=v.getAttribute('data-v');ta.focus();drawCfgPrev();
  });
  var rst=$('stCfgReset');
  if(rst)rst.addEventListener('click',function(){
    $('stOrdP').value=STORE_DEF.orderStatus.pending;$('stOrdD').value=STORE_DEF.orderStatus.done;
    $('stGnAdd').value=STORE_DEF.groupNotify.add;$('stGnRem').value=STORE_DEF.groupNotify.remove;
    $('stGnPro').value=STORE_DEF.groupNotify.promote;$('stGnDem').value=STORE_DEF.groupNotify.demote;
    drawCfgPrev();toast('Template diisi ulang ke default — klik Simpan untuk menerapkan');
  });
  $('stCfgForm').addEventListener('submit',function(e){
    e.preventDefault();var btn=$('stCfgSave');btn.disabled=true;
    var payload={
      antipm:{enabled:$('stApmOn').checked,action:$('stApmAct').value,warn:$('stApmWarn').checked,notifyOwner:$('stApmNotif').checked,warnText:$('stApmTxt').value},
      autoreactsw:{enabled:$('stSwOn').checked,readOnly:$('stSwReadOnly').checked,emojis:$('stSwEmojis').value,delaySec:+($('stSwDelay').value||0),excludeNumbers:$('stSwExclude').value},
      autoread:{enabled:$('stArOn').checked,scope:$('stArScope').value,delaySec:+($('stArDelay').value||0)},
      self:{global:$('stSelfGlobal').checked},
      groupNotifyEnabled:$('stGrpNotif').checked,
      renderConfig:{
        orderStatus:{pending:$('stOrdP').value,done:$('stOrdD').value},
        groupNotify:{add:$('stGnAdd').value,remove:$('stGnRem').value,promote:$('stGnPro').value,demote:$('stGnDem').value}
      }
    };
    api.setStoreSettings(CUR.id,payload).then(function(){
      APP.store=null;toast('Pengaturan Store disimpan');loadStore(true);
    }).catch(function(err){btn.disabled=false;toast(err.message)});
  });
}

/* 4. Commands Store (Global + per-grup override seperti Classic + link ke Custom Command) */
function renderStoreCmds(){
  var box=$('ab-storecmds');if(!box)return;
  if(!APP.store){box.innerHTML='<p class="skel">Memuat command Store…</p>';loadStore(true);return}
  var g=stScopeGroup(),isGl=!!g.global,scopeId=isGl?null:g.id;
  var p=PFX(),dis=APP.store.disabledCmds||[],gOv=APP.store.groupDisabledCmdOverrides||{};
  var ovKeys=Object.keys(gOv);
  box.innerHTML=stScopeBarHtml('Commands Store')+
    '<div class="card" style="margin-bottom:16px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">'+
      '<div><strong>'+STORE_CMD_DEFS.filter(function(c){return dis.indexOf(c.key)===-1}).length+' dari '+STORE_CMD_DEFS.length+' fitur command aktif'+(isGl?' (Global)':' ('+esc(g.name)+')')+'</strong>'+
      '<p class="hint" style="margin:2px 0 0">'+(isGl
        ?'Matikan/nyalakan command secara Global untuk semua grup, atau buat alias di Custom Command.'
        :'Ubah khusus grup ini tanpa mengubah grup lain. Item tanpa override otomatis mengikuti Global.')+'</p></div>'+
      '<div style="display:flex;gap:8px;flex-wrap:wrap">'+
        (!isGl&&ovKeys.length?'<button type="button" class="btn alt sm" id="stCmdResetAll">Reset semua ke Global</button>':'')+
        '<a class="btn alt sm" href="'+hashFor('custom')+'">Atur Custom Command</a>'+
      '</div>'+
    '</div>'+
    '<div class="plugs">'+STORE_CMD_DEFS.map(function(c){
      var on=dis.indexOf(c.key)===-1;
      var hasOv=!isGl&&Object.prototype.hasOwnProperty.call(gOv,c.key);
      var srcTag=isGl?'':(hasOv?'<span class="tg pr">Khusus grup</span>':'<span class="tg">Dari Global</span>');
      return '<article class="card plug" data-st-cmd="'+esc(c.key)+'"><div class="plug-top"><span class="plug-ic">'+ic(c.ic)+'</span>'+
        '<div style="min-width:0;flex:1"><h3>'+esc(c.name)+'</h3><div class="tags">'+srcTag+c.tags.map(function(t){return '<span class="tg">'+esc(t)+'</span>'}).join('')+'</div></div>'+
        '<span class="pill"><i class="dot'+(on?' ok':'')+'"></i>'+(on?'Aktif':'Nonaktif')+'</span></div>'+
        '<p class="pd">'+esc(c.desc)+'</p>'+
        '<div class="cmds">'+c.cmds.map(function(m){return '<div><span class="cmd" data-copy="'+esc(p+m.n)+'" title="Klik untuk menyalin" style="cursor:pointer">'+esc(p+m.n)+'</span> <small>'+esc(m.u)+'</small></div>'}).join('')+'</div>'+
        '<div class="plug-foot"><button type="button" class="btn sm'+(on?' alt':'')+'" data-st-toggle="'+esc(c.key)+'">'+(on?'Nonaktifkan':'Aktifkan')+'</button>'+
        (hasOv?'<button type="button" class="btn alt sm" data-st-cmd-rst="'+esc(c.key)+'">Reset Global</button>':'')+
        '</div></article>';
    }).join('')+'</div>';
  bindStScopeBar(box);

  var rstAll=$('stCmdResetAll');
  if(rstAll){
    rstAll.addEventListener('click',function(){
      if(!confirm('Kembalikan semua command grup "'+g.name+'" agar mengikuti pengaturan Global?'))return;
      rstAll.disabled=true;
      api.setStoreSettings(CUR.id,{group:scopeId,resetDisabledCmds:true}).then(function(){
        APP.store=null;APP.storeScope=null;toast('Semua command grup dikembalikan ke Global');loadStore(true);
      }).catch(function(err){rstAll.disabled=false;toast(err.message)});
    });
  }
  $$('[data-st-cmd-rst]',box).forEach(function(btn){
    btn.addEventListener('click',function(){
      var key=btn.getAttribute('data-st-cmd-rst');btn.disabled=true;
      api.setStoreSettings(CUR.id,{group:scopeId,cmdOverride:{key:key,disabled:null}}).then(function(){
        APP.store=null;APP.storeScope=null;toast('Dikembalikan ke pengaturan Global');loadStore(true);
      }).catch(function(err){btn.disabled=false;toast(err.message)});
    });
  });
  $$('[data-st-toggle]',box).forEach(function(btn){
    btn.addEventListener('click',function(){
      var key=btn.getAttribute('data-st-toggle');
      var curDis=(APP.store.disabledCmds||[]).slice();
      var idx=curDis.indexOf(key);
      if(idx>-1)curDis.splice(idx,1);else curDis.push(key);
      btn.disabled=true;
      var payload=isGl?{disabledCmds:curDis}:{group:scopeId,disabledCmds:curDis};
      api.setStoreSettings(CUR.id,payload).then(function(){
        APP.store=null;APP.storeScope=null;
        toast((idx>-1?'Command diaktifkan':'Command dinonaktifkan')+(isGl?' (Global)':' di grup ini'));
        loadStore(true);
      }).catch(function(err){btn.disabled=false;toast(err.message)});
    });
  });
}

/* Grup */
function loadGroups(force){
  var A=APP;
  if(CUR.status!=='connected'){A.groups=[];rerender();return Promise.resolve()}
  if(!force&&A.groups!==null)return Promise.resolve();
  return api.groups(CUR.id,force).then(function(r){
    if(A!==APP)return;A.groups=(r&&r.groups)||[];A.synced=(r&&r.synced_at)||new Date().toISOString();A.gerr=null;
  }).catch(function(e){
    if(A!==APP)return;A.gerr=e.message;if(!A.groups)A.groups=[];
  }).then(function(){if(A===APP){rerender();renderGuide()}});
}
function gav(g){
  if(g.global)return '<span class="gav glob">'+ic('globe')+'</span>';
  var h=0,n=String(g.name||'?');for(var i=0;i<n.length;i++)h=(h*31+n.charCodeAt(i))%360;
  return '<span class="gav" style="--h:'+h+'"><b>'+esc((n.trim()[0]||'?').toUpperCase())+'</b>'+((g.pfp&&/^(https:\/\/|\/api\/)/.test(g.pfp))?'<img src="'+esc(g.pfp)+'" alt="" referrerpolicy="no-referrer" loading="lazy">':'')+'</span>';
}
function bindAvatars(r){$$('.gav img',r).forEach(function(im){im.addEventListener('error',function(){im.remove()})})}

/* Dropdown grup: (pfp) nama grup */
function groupSelect(host,o){
  var uid='gs'+(++gsN),cur0=o.options.filter(function(x){return x.id===o.value})[0]||o.options[0],act=0;
  host.innerHTML='<div class="gsel"><button type="button" class="gsel-btn" aria-haspopup="listbox" aria-expanded="false" aria-controls="'+uid+'l">'+gav(cur0)+'<span class="gname">'+esc(cur0.name)+'</span>'+ic('chev').replace('<svg ','<svg class="chev" ')+'</button>'+
    '<ul class="gsel-list" id="'+uid+'l" role="listbox" tabindex="-1" aria-label="'+esc(o.label||'Pilih grup')+'" hidden>'+
    o.options.map(function(g,i){return '<li role="option" id="'+uid+'o'+i+'" data-i="'+i+'" aria-selected="'+(g.id===cur0.id)+'">'+gav(g)+'<span class="gname">'+esc(g.name)+'</span>'+(g.meta?'<small>'+esc(g.meta)+'</small>':'')+'</li>'}).join('')+'</ul></div>';
  var btn=host.querySelector('.gsel-btn'),list=host.querySelector('.gsel-list');
  bindAvatars(host);
  function setAct(i){
    act=Math.max(0,Math.min(o.options.length-1,i));
    $$('li',list).forEach(function(li,k){li.classList.toggle('act',k===act)});
    list.setAttribute('aria-activedescendant',uid+'o'+act);
    if(list.children[act].scrollIntoView)list.children[act].scrollIntoView({block:'nearest'});
  }
  function away(e){if(!host.contains(e.target))close(false)}
  function open(){list.hidden=false;btn.setAttribute('aria-expanded','true');setAct(o.options.indexOf(cur0));list.focus();document.addEventListener('pointerdown',away,true)}
  function close(f){list.hidden=true;btn.setAttribute('aria-expanded','false');document.removeEventListener('pointerdown',away,true);if(f)btn.focus()}
  function pick(i){var g=o.options[i];close(true);if(g.id!==cur0.id)o.onChange(g.id)}
  btn.addEventListener('click',function(){if(list.hidden)open();else close(true)});
  list.addEventListener('click',function(e){var li=e.target.closest('li');if(li)pick(+li.getAttribute('data-i'))});
  list.addEventListener('keydown',function(e){
    var k=e.key;
    if(k==='ArrowDown'){e.preventDefault();setAct(act+1)}
    else if(k==='ArrowUp'){e.preventDefault();setAct(act-1)}
    else if(k==='Home'){e.preventDefault();setAct(0)}
    else if(k==='End'){e.preventDefault();setAct(1e9)}
    else if(k==='Enter'||k===' '){e.preventDefault();pick(act)}
    else if(k==='Escape'){e.preventDefault();e.stopPropagation();close(true)}
    else if(k==='Tab')close(false);
  });
}
function noConn(){return '<div class="card empty"><h3>Bot belum terhubung</h3><p>Halaman ini bisa dipakai setelah bot terhubung ke WhatsApp.</p><a class="btn" href="'+hashFor('profil')+'">Ke Profil Bot</a></div>'}
function noGroups(){return '<div class="card empty"><h3>Belum ada grup</h3><p>Bot belum masuk ke grup mana pun. Tambahkan nomor bot ke grup WhatsApp, lalu tekan Perbarui di Profil Bot.</p><a class="btn" href="'+hashFor('profil')+'">Ke Profil Bot</a></div>'}

/* 1. Profil bot */
function onbKey(k,id){return 'nh_onb_'+k+'_'+(id||'')}
function getOnbFlag(k,id){try{return localStorage.getItem(onbKey(k,id))==='1'}catch(e){return false}}
function setOnbFlag(k,id,v){try{if(v)localStorage.setItem(onbKey(k,id),'1');else localStorage.removeItem(onbKey(k,id))}catch(e){}}
function onboardingHtml(b){
  if(!b||getOnbFlag('hide',b.id))return '';
  var conn=b.status==='connected';
  var groups=Array.isArray(APP.groups)?APP.groups:null;
  var hasGroups=!!(groups&&groups.length);
  var anyOn=!!(groups&&groups.some(function(g){return g.enabled}));
  var tested=getOnbFlag('test',b.id);
  var steps=[
    {done:true,t:'Buat bot',d:'Bot '+b.name+' sudah siap di server.',act:''},
    {done:conn,t:'Tautkan WhatsApp',d:conn?'WhatsApp sudah terhubung.':'Hubungkan nomor bot lewat kode pairing atau scan QR.',
      act:conn?'':(b.status==='pending'?'<button type="button" class="btn sm" data-ap="link">Lihat kode / QR</button>':'<button type="button" class="btn sm" data-ap="repair">Pairing ulang</button>')},
    {done:conn&&anyOn,t:'Aktifkan di minimal 1 grup',
      d:!conn?'Selesaikan langkah tautkan WhatsApp dulu.'
        :(anyOn?'Bot sudah aktif dan siap membalas di grup.'
          :(hasGroups?'Bot sudah masuk ke '+groups.length+' grup, tapi belum diaktifkan.'
            :'Tambahkan nomor bot ke grup WhatsApp, lalu tekan Perbarui di daftar grup bawah.')),
      act:(!conn||anyOn)?'':(hasGroups?'<button type="button" class="btn sm" data-ap="gall_on">Aktifkan semua grup</button>':'<button type="button" class="btn alt sm" data-ap="refresh">Perbarui grup</button>')},
    {done:tested,t:'Tes bot di WhatsApp',
      d:'Kirim perintah <span class="cmd" data-copy="'+esc(PFX()+'menu')+'" title="Klik untuk menyalin" style="cursor:pointer">'+esc(PFX()+'menu')+'</span> di grup yang aktif untuk memastikan bot merespons.',
      act:tested?'':'<button type="button" class="btn alt sm" data-ap="onb_test">Sudah dicoba</button>'}
  ];
  var doneN=steps.filter(function(s){return s.done}).length;
  if(doneN===steps.length)return '';
  var pct=Math.round((doneN/steps.length)*100);
  return '<div class="card onb-card" id="onbCard" style="margin-bottom:16px">'+
    '<div class="onb-head"><div><span class="onb-kicker">Panduan mulai cepat</span><h3>Langkah pertama agar bot langsung jalan</h3></div>'+
    '<div class="onb-meta"><span class="mono">'+doneN+'/'+steps.length+' selesai</span><button type="button" class="ghost" data-ap="onb_hide" style="text-decoration:none;padding:4px 6px">Tutup</button></div></div>'+
    '<div class="onb-bar" aria-hidden="true"><i style="width:'+pct+'%"></i></div>'+
    '<ol class="onb-steps">'+steps.map(function(s,i){
      return '<li class="onb-step'+(s.done?' is-done':'')+'"><span class="onb-num" aria-hidden="true">'+(s.done?'✓':(i+1))+'</span><div class="onb-copy"><b>'+esc(s.t)+'</b><small>'+s.d+'</small></div>'+(s.act?'<div class="onb-act">'+s.act+'</div>':'')+'</li>';
    }).join('')+'</ol></div>';
}
function renderProfil(){
  var b=CUR,st=STATUS[b.status]||STATUS.disconnected;
  if(b.status==='connected'&&b.paused)st={c:'pause',t:'Tertaut · Dijeda'};
  var pauseNotice=(b.status==='connected'&&b.paused)
    ?'<div class="pause-notice"><div><b>Mode Senyap sedang aktif</b><small>Sesi WhatsApp tetap tertaut, tapi bot tidak membalas command atau pesan otomatis.</small></div><button type="button" class="btn sm" data-ap="unpause">Aktifkan respon</button></div>'
    :'';
  $('ab-profil').innerHTML=onboardingHtml(b)+
    '<div class="card"><div class="bot-top profil-head"><div class="profil-id"><div data-robot data-mode="'+botMode(b.status)+'" data-size="44" data-float="false" data-label="Maskot '+esc(b.name)+'"></div><div style="min-width:0"><h2 style="font-size:22px;overflow-wrap:anywhere">'+esc(b.name)+'</h2><p class="mono num">'+(b.number?esc(fmtPhone(b.number)):'Nomor belum tertaut')+'</p></div></div><span class="pill st-'+st.c+'"><i class="dot '+st.c+'"></i>'+st.t+'</span></div>'+
    pauseNotice+
    '<dl class="kv" style="margin-top:16px">'+botRows(b)+'</dl>'+
    logoutNoticeHtml(b)+
    (b.status==='pending'?'<p style="margin-top:16px"><button type="button" class="btn alt sm" data-ap="link">Lihat kode / QR</button></p>':'')+
    ((b.status==='disconnected'||b.status==='pending')?'<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px"><button type="button" class="btn sm" data-ap="repair">Pairing Ulang</button>'+(b.number?'<button type="button" class="btn alt sm" data-ap="repair_qr">Pairing via QR</button>':'')+'</div>':'')+'<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line);display:flex;justify-content:flex-end"><button type="button" class="ghost" data-ap="cg_replay" style="text-decoration:none;padding:4px 2px">Ulangi panduan interaktif &rarr;</button></div></div>'+
    '<div class="card" style="margin-top:16px"><div class="sec-h"><div><h2>Grup yang diikuti</h2><p class="sync" id="sync"></p></div><button type="button" class="btn alt sm" data-ap="refresh">'+ic('refresh')+' Perbarui</button></div><div id="groupList"></div></div>';
  renderGroupList();
}
function renderGroupList(){
  var box=$('groupList');if(!box)return;
  var sy=$('sync');if(sy)sy.textContent=APP.synced?'Terakhir diperbarui '+fmtTime(APP.synced):'';
  if(CUR.status!=='connected'){box.innerHTML='<p class="skel">Bot belum terhubung ke WhatsApp, jadi daftar grup belum tersedia.</p>';return}
  if(APP.groups===null){box.innerHTML='<p class="skel">Memuat grup…</p>';return}
  var h=APP.gerr?'<p class="err" style="display:block;margin-top:12px">Gagal memperbarui: '+esc(APP.gerr)+'</p>':'';
  if(!APP.groups.length){box.innerHTML=h+'<p class="skel">Bot belum masuk ke grup mana pun. Tambahkan nomor bot ke grup WhatsApp, lalu tekan Perbarui.</p>';return}
  var anyOn=APP.groups.some(function(g){return g.enabled});
  if(!anyOn&&!CUR.paused){
    h+='<div class="ready-banner"><div><b>Bot siap, tapi belum aktif di grup mana pun</b><small>Nyalakan sakelar di sebelah kanan nama grup agar bot mulai membalas di sana, atau aktifkan semuanya sekaligus.</small></div><button type="button" class="btn sm" data-ap="gall_on">Aktifkan semua grup</button></div>';
  }
  h+='<div class="gbulk" style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin:14px 0"><span class="hint" style="margin:0">'+APP.groups.filter(function(g){return g.enabled}).length+' dari '+APP.groups.length+' grup aktif</span><div style="display:flex;gap:8px;flex-wrap:wrap">'+(anyOn?'<button type="button" class="btn danger sm" data-ap="gall">Matikan semua grup</button>':'')+'</div></div>';
  box.innerHTML=h+'<div class="glist">'+APP.groups.map(function(g){
    var mTxt=(g.members==null?'—':fmtNum(g.members))+' anggota';
    return '<div class="grow">'+gav(g)+'<div style="min-width:0"><b>'+esc(g.name)+'</b><small>'+mTxt+' · Masuk '+esc(fmtDate(g.joined_at))+'</small></div>'+
      '<label class="sw" style="flex-shrink:0"><input type="checkbox" role="switch" data-gtoggle="'+esc(g.id)+'"'+(g.enabled?' checked':'')+'><span class="sw-t"></span><span>'+(g.enabled?'Aktif':'Nonaktif')+'</span></label></div>';
  }).join('')+'</div>';
  bindAvatars(box);
}

/* 2. Plugins */
function renderPlugins(){renderItems('plugins')}
function renderCommands(){renderItems('commands')}
function renderItems(kind){
  var box=$('ab-'+kind);$('ab-'+(kind==='plugins'?'commands':'plugins')).innerHTML='';
  if(CUR.status!=='connected'){box.innerHTML=noConn();return}
  if(APP.groups===null){box.innerHTML='<p class="skel">Memuat grup…</p>';return}
  if(!APP.selPlug||!groupById(APP.selPlug))APP.selPlug=GLOBAL_GID;
  var g=groupById(APP.selPlug),isGl=!!g.global;
  var opts=[{id:GLOBAL_GID,name:'Global (semua grup)',global:true,meta:'Pengaturan utama'}].concat(
    (APP.groups||[]).map(function(x){return{id:x.id,name:x.name,pfp:x.pfp,meta:(x.enabled?'Aktif':'Nonaktif')+(x.tier?' · '+String(x.tier).toUpperCase():'')}})
  );
  box.innerHTML='<div class="card gp-bar"><span class="lab">Atur '+(kind==='commands'?'Perintah':'Fitur &amp; Plugin')+' untuk</span><div class="gp-row"><div id="gpSel"></div>'+
    (isGl
      ?'<span class="pill"><i class="dot ok"></i>Pengaturan utama</span>'
      :'<label class="sw"><input type="checkbox" role="switch" id="gSwitch"'+(g.enabled?' checked':'')+'><span class="sw-t"></span><span>'+(g.enabled?'Bot aktif di grup ini':'Bot nonaktif di grup ini')+'</span></label>')+
    '</div>'+
    '<p class="hint">'+(isGl
      ?'<b>Pengaturan Utama (Global)</b> otomatis berlaku ke semua grup, kecuali kamu ubah khusus di salah satu grup. Cocok untuk atur sekali saja.'
      :'Nyalakan sakelar di kanan atas agar bot membalas di grup ini. Fitur yang tidak diubah khusus akan otomatis mengikuti <b>Pengaturan Utama (Global)</b>.')+'</p>'+
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">'+(g.enabled?'<button type="button" class="btn sm" data-ap="preset_rec">Pakai rekomendasi pemula</button><button type="button" class="btn alt sm" data-ap="pall" data-on="1">'+(kind==='commands'?'Hidupkan semua':'Hidupkan semua')+'</button><button type="button" class="btn danger sm" data-ap="pall" data-on="0">Matikan semua</button>':'')+'<button type="button" class="btn alt sm" data-ap="catretry">'+ic('refresh')+' Segarkan katalog</button><span class="hint" id="bulkSum" style="margin:0 0 0 auto;align-self:center"></span></div></div>'+(kind==='commands'?'<input class="inp" id="cmdQ" type="search" placeholder="Cari perintah atau fitur (contoh: stiker, menu, ai)…" aria-label="Cari perintah" style="margin-bottom:16px" value="'+esc(APP.q||'')+'">':'')+'<div id="plugArea"></div>';
  groupSelect($('gpSel'),{label:'Pilih Global atau grup',value:g.id,options:opts,
    onChange:function(id){APP.selPlug=id;APP.edit=null;renderPage(APP.page)}});
  renderPlugArea();
}
function plugCard(p,s,locked,st,isGl){
  var mt=!!s.maintenance;if(mt)s={enabled:false};
  var isLinked=!!p.parent;
  var on=isLinked?!!(st&&st[p.parent]&&st[p.parent].enabled):!!s.enabled;
  var usage=Array.isArray(p.usage)&&p.usage.length?p.usage:null;
  var hasCfg=!!(p.hasConfig&&p.configSchema);
  var long=(usage&&usage.length>2)||String(p.desc||'').length>110;
  var typeTag=(p.kind==='command'||isLinked)?'Command':'Otomatis';
  var tierTag=p.tier?String(p.tier).toUpperCase():null;
  var srcTag=(!isGl&&!mt&&!isLinked)?(s.hasOverride?'Khusus grup':(s.inherited?'Dari Global':null)):null;
  var allTags=[typeTag].concat(srcTag?[srcTag]:[],tierTag?[tierTag]:[],Array.isArray(p.tags)?p.tags:[]);
  return '<article class="card plug'+(locked?' locked':'')+(long?' fold':'')+'" data-k="'+esc(p.key)+'"><div class="plug-top"><span class="plug-ic">'+ic(p.icon)+'</span>'+
    '<div style="min-width:0;flex:1"><h3>'+esc(p.name)+'</h3><div class="tags">'+allTags.map(function(t){return '<span class="tg'+((t===tierTag||t==='Khusus grup')?' pr':'')+'">'+esc(t)+'</span>'}).join('')+'</div></div>'+
    '<span class="pill"><i class="dot'+(on?' ok':'')+'"></i>'+(mt?'Maintenance':on?'Aktif':'Nonaktif')+'</span></div>'+
    '<p class="pd">'+esc(p.desc||'')+'</p>'+(usage?'<div class="cmds">'+usage.map(function(c){return '<div><span class="cmd" data-copy="'+esc(PFX()+c.n)+'" title="Klik untuk menyalin" style="cursor:pointer">'+esc(PFX()+c.n)+'</span> <small>'+esc(c.u)+'</small></div>'}).join('')+'</div>':'')+(long?'<button type="button" class="fold-btn" data-ap="fold">Lihat selengkapnya</button>':'')+'<div class="plug-foot">'+
    (isLinked?'':'<button type="button" class="btn sm'+(on?' alt':'')+'" data-ap="ptoggle"'+(locked||mt?' disabled':'')+'>'+(mt?'Lagi maintenance':on?'Nonaktifkan':'Aktifkan')+'</button>')+
    (hasCfg?'<button type="button" class="btn '+(isLinked?'':'alt ')+'sm" data-ap="pcfg"'+(locked||mt?' disabled':'')+'>Pengaturan</button>':'')+
    (!isGl&&!isLinked&&!mt&&s.hasOverride?'<button type="button" class="btn alt sm" data-ap="preset_global"'+(locked?' disabled':'')+'>Reset Global</button>':'')+
    '</div></article>';
}
function qm(x){
  var q=(APP.q||'').trim().toLowerCase();
  if(!q)return true;
  var hay=[x.name||'',(x.tags||[]).join(' '),(x.usage||[]).map(function(c){return c.n}).join(' '),(x.commands||[]).join(' '),x.desc||''].join(' ').toLowerCase();
  return hay.indexOf(q)>-1;
}
function plugGrid(l,st,locked,isGl){return '<div class="plugs">'+l.map(function(p){return plugCard(p,st[p.key]||{enabled:false},locked,st,isGl)}).join('')+'</div>'}
function renderPlugArea(){
  var area=$('plugArea'),g=groupById(APP.selPlug);if(!area||!g)return;
  if(!CATALOG_LOADED){
    if(CATALOG_ERR){
      area.innerHTML='<div class="card empty"><h3>Gagal memuat katalog plugin</h3><p>'+esc(CATALOG_ERR)+'</p><button type="button" class="btn sm" data-ap="catretry">Coba lagi</button></div>';
    }else{
      area.innerHTML='<p class="skel">Memuat katalog plugin…</p>';
      loadCatalog(false);
    }
    return;
  }
  if(APP.edit){renderEditor();return}
  var key=CUR.id+'|'+g.id,st=APP.plug[key],A=APP;
  if(!st){
    area.innerHTML='<p class="skel">Memuat plugin…</p>';
    api.plugins(CUR.id,g.id).then(function(r){
      var m={};((r&&r.plugins)||[]).forEach(function(x){m[x.key]=x});A.plug[key]=m;
      if(A===APP&&isPl()&&APP.selPlug===g.id&&!APP.edit)renderPlugArea();
    }).catch(function(e){if(A===APP&&$('plugArea'))$('plugArea').innerHTML='<p class="skel">Gagal memuat plugin: '+esc(e.message)+'</p>'});
    return;
  }
  var isGl=!!g.global,locked=!g.enabled;
  var bodyHtml='';
  if(APP.page==='commands'){
    var qStr=(APP.q||'').trim();
    var visCats=[];
    CATS.forEach(function(c){
      if(c.req&&!(st[c.req]&&st[c.req].enabled&&!st[c.req].maintenance))return;
      var all=COMMANDS.filter(function(x){
        if(x.cat!==c.k)return false;
        if(x.parent&&!(st[x.parent]&&st[x.parent].enabled&&!st[x.parent].maintenance))return false;
        return true;
      });
      if(!all.length)return;
      var activeCount=all.filter(function(x){var src=x.parent?st[x.parent]:st[x.key];return src&&src.enabled&&!src.maintenance}).length;
      var togglable=all.filter(function(x){return !x.parent&&!(st[x.key]&&st[x.key].maintenance)}).length;
      var tOn=all.filter(function(x){return !x.parent&&st[x.key]&&st[x.key].enabled&&!st[x.key].maintenance}).length;
      visCats.push({c:c,all:all,activeCount:activeCount,togglable:togglable,tOn:tOn});
    });
    if(qStr){
      bodyHtml=visCats.map(function(vc){
        var l=vc.all.filter(qm);
        if(!l.length)return '';
        return '<h2 class="cat-h">'+esc(vc.c.t)+'<small>'+l.length+' cocok</small></h2>'+plugGrid(l,st,locked,isGl);
      }).join('')||'<p class="skel">Tidak ada command yang cocok.</p>';
    }else if(APP.selCat){
      var curVc=visCats.filter(function(vc){return vc.c.k===APP.selCat})[0];
      if(!curVc){
        APP.selCat=null;
      }else{
        var parItem=curVc.c.req?itemOf(curVc.c.req):null;
        var parCfgBtn=(!locked&&parItem&&parItem.hasConfig&&parItem.configSchema)
          ?'<button type="button" class="btn alt sm" data-ap="pcfg_key" data-k="'+esc(parItem.key)+'">Ubah kata-kata default</button>'
          :'';
        bodyHtml='<div class="cat-crumb"><div class="cat-crumb-l"><button type="button" class="btn alt sm" data-ap="catback">← Kembali ke Commands</button><div class="cat-crumb-title"><h2>'+esc(curVc.c.t)+'</h2><small>'+curVc.activeCount+'/'+curVc.all.length+' aktif</small></div></div><div class="cat-crumb-r">'+parCfgBtn+'</div></div>'+plugGrid(curVc.all,st,locked,isGl);
      }
    }
    if(!qStr&&!APP.selCat){
      bodyHtml=visCats.map(function(vc){
        var isImgFolder=(vc.c.req==='imgfilter'||vc.c.k==='image_filter');
        if(isImgFolder){
          var parIt=vc.c.req?itemOf(vc.c.req):null;
          var parCfg=(!locked&&parIt&&parIt.hasConfig&&parIt.configSchema)
            ?'<button type="button" class="btn alt sm" data-ap="pcfg_key" data-k="'+esc(parIt.key)+'">Pengaturan Default</button>'
            :'';
          var samples=vc.all.slice(0,4).map(function(x){
            var u0=x.usage&&x.usage[0];
            return u0?{n:u0.n,u:x.name}:{n:(x.commands&&x.commands[0])||x.name,u:x.name};
          });
          var restN=Math.max(0,vc.all.length-samples.length);
          return '<h2 class="cat-h">'+esc(vc.c.t)+'<small>'+vc.activeCount+'/'+vc.all.length+' aktif</small></h2>'+
            '<div class="plugs"><article class="card plug'+(locked?' locked':'')+'">'+
              '<div class="plug-top"><span class="plug-ic">'+ic('image')+'</span>'+
                '<div style="min-width:0;flex:1"><h3>Folder '+esc(vc.c.t)+'</h3><div class="tags"><span class="tg">Folder</span><span class="tg">'+vc.all.length+' Command</span></div></div>'+
                '<span class="pill"><i class="dot'+(vc.activeCount>0?' ok':'')+'"></i>'+(vc.activeCount>0?'Aktif':'Nonaktif')+'</span></div>'+
              '<p class="pd">Semua '+vc.all.length+' command filter gambar digabung dalam 1 folder agar daftar command tetap rapi. Buka folder untuk melihat kartu tiap filter dan ubah kata-katanya.</p>'+
              '<div class="cmds">'+samples.map(function(s){return '<div><span class="cmd" data-copy="'+esc(PFX()+s.n)+'" title="Klik untuk menyalin" style="cursor:pointer">'+esc(PFX()+s.n)+'</span> <small>'+esc(s.u)+'</small></div>'}).join('')+(restN?'<div><small>dan +'+restN+' filter gambar lainnya…</small></div>':'')+'</div>'+
              '<div class="plug-foot"><button type="button" class="btn sm" data-ap="catopen" data-cat="'+esc(vc.c.k)+'">Buka Folder ('+vc.all.length+')</button>'+parCfg+'</div>'+
            '</article></div>';
        }
        var catBtns=(!locked&&vc.togglable)?'<span class="cat-act"><button type="button" class="btn sm" data-ap="pcat" data-on="1" data-cat="'+esc(vc.c.k)+'" aria-label="Hidupkan semua command kategori '+esc(vc.c.t)+'"'+(vc.tOn===vc.togglable?' disabled':'')+'>Hidupkan kategori</button><button type="button" class="btn alt sm" data-ap="pcat" data-on="0" data-cat="'+esc(vc.c.k)+'" aria-label="Matikan semua command kategori '+esc(vc.c.t)+'"'+(vc.tOn===0?' disabled':'')+'>Matikan kategori</button></span>':'';
        return '<h2 class="cat-h">'+esc(vc.c.t)+'<small>'+vc.activeCount+'/'+vc.all.length+' aktif</small>'+catBtns+'</h2>'+plugGrid(vc.all,st,locked,isGl);
      }).join('')||'<p class="skel">Tidak ada command yang cocok.</p>';
    }
  }else{
    bodyHtml=plugGrid(PLUGINS,st,locked,isGl);
  }
  area.innerHTML=(locked?'<div class="note-bar">Nyalakan bot di grup ini dulu untuk mengatur plugin.</div>':'')+bodyHtml;
  syncBulk(st);
}
function syncBulk(st){
  var isCmd=APP.page==='commands',pool=isCmd?COMMANDS.filter(function(x){return !x.parent}):PLUGINS;
  var ok=pool.filter(function(x){return !(st[x.key]&&st[x.key].maintenance)});
  var on=ok.filter(function(x){return st[x.key]&&st[x.key].enabled}).length;
  var sum=$('bulkSum');if(sum)sum.textContent=on+' dari '+ok.length+' '+(isCmd?'command':'plugin')+' aktif';
  var bs=document.querySelectorAll('[data-ap="pall"]');
  for(var i=0;i<bs.length;i++){var want=bs[i].getAttribute('data-on')==='1';bs[i].disabled=want?on===ok.length:on===0}
}
function cloneCfg(o){return JSON.parse(JSON.stringify(o==null?{}:o))}
function vbar(keys){
  if(!Array.isArray(keys)||!keys.length)return '';
  return '<div class="vbar"><span class="hint" style="margin:0">Variabel, klik untuk menyisipkan:</span>'+keys.map(function(k){return '<button type="button" class="cmd vbtn" data-ap="pvar" data-v="'+esc(k)+'" title="'+esc(VARS[k]||k)+'">{'+esc(k)+'}</button>'}).join('')+'</div>';
}
function itemOf(k){return ITEMS.filter(function(x){return x.key===k})[0]}
var TIER_RANK={free:0,pro:1,vip:2,vvip:3,premium:3};
function hasTier(g,reqTier){
  if(!reqTier)return true;
  var br=TIER_RANK[CUR&&CUR.plan]||0,gr=TIER_RANK[g&&g.tier]||0,rr=TIER_RANK[reqTier]||0;
  return Math.max(br,gr)>=rr;
}
function evalShowWhen(cond,cfg){
  if(!cond||typeof cond!=='object')return true;
  var v=cfg[cond.field];
  if(Object.prototype.hasOwnProperty.call(cond,'eq'))return v===cond.eq;
  if(Object.prototype.hasOwnProperty.call(cond,'neq'))return v!==cond.neq;
  if(Array.isArray(cond.in))return cond.in.indexOf(v)>-1;
  if(cond.truthy)return !!v;
  return true;
}
function allSchemaFields(schema){
  if(!schema)return [];
  return (schema.simple||[]).concat(schema.advanced||[]);
}
function schemaFieldByKey(schema,fk){
  return allSchemaFields(schema).filter(function(f){return f.key===fk})[0]||null;
}
function defaultRepRow(f,idx){
  var row={};
  (f.columns||[]).forEach(function(col){
    if(col.default!==undefined)row[col.key]=col.default;
    else if(col.type==='number')row[col.key]=col.min!=null?col.min:0;
    else if(col.type==='switch')row[col.key]=false;
    else if(col.type==='select')row[col.key]=(col.options&&col.options[0])?col.options[0][0]:'';
    else row[col.key]='';
  });
  if(f.autoKeyFrom)row.key='field_'+(idx+1);
  return row;
}
function renderRepRows(f,rows){
  var cols=f.columns||[],list=Array.isArray(rows)?rows:[],fk=f.key;
  var compact=cols.length===2&&!f.reorderable&&cols.every(function(c){return c.type==='text'||c.type==='number'});
  return list.map(function(row,i){
    if(compact){
      return '<div class="job" data-rep-row="'+i+'">'+cols.map(function(col){
        var v=row&&row[col.key]!=null?row[col.key]:'';
        if(col.type==='number'){
          return '<input class="inp" data-col="'+esc(col.key)+'" type="number" inputmode="numeric"'+(col.min!=null?' min="'+col.min+'"':'')+(col.max!=null?' max="'+col.max+'"':'')+' aria-label="'+esc(col.label||col.key)+'" value="'+esc(v)+'">';
        }
        return '<input class="inp" data-col="'+esc(col.key)+'" type="text"'+(col.maxLength?' maxlength="'+col.maxLength+'"':'')+(col.placeholder?' placeholder="'+esc(col.placeholder)+'"':'')+' aria-label="'+esc(col.label||col.key)+'" value="'+esc(v)+'">';
      }).join('')+'<button type="button" class="icon-btn" data-ap="rep_del" data-fk="'+esc(fk)+'" data-i="'+i+'" aria-label="Hapus baris">&times;</button></div>';
    }
    var inpCols=cols.filter(function(c){return c.type!=='switch'});
    var swCols=cols.filter(function(c){return c.type==='switch'});
    return '<div class="rep-card" data-rep-row="'+i+'"><div class="rep-cols">'+inpCols.map(function(col){
      var v=row&&row[col.key]!=null?row[col.key]:'';
      if(col.type==='select'){
        return '<select class="inp" data-col="'+esc(col.key)+'" aria-label="'+esc(col.label||col.key)+'">'+(col.options||[]).map(function(o){
          return '<option value="'+esc(o[0])+'"'+(String(v)===String(o[0])?' selected':'')+'>'+esc(o[1])+'</option>';
        }).join('')+'</select>';
      }
      if(col.type==='number'){
        return '<input class="inp" data-col="'+esc(col.key)+'" type="number" inputmode="numeric"'+(col.min!=null?' min="'+col.min+'"':'')+(col.max!=null?' max="'+col.max+'"':'')+(col.placeholder?' placeholder="'+esc(col.placeholder)+'"':'')+' aria-label="'+esc(col.label||col.key)+'" value="'+esc(v)+'">';
      }
      return '<input class="inp" data-col="'+esc(col.key)+'" type="text"'+(col.maxLength?' maxlength="'+col.maxLength+'"':'')+(col.placeholder?' placeholder="'+esc(col.placeholder)+'"':'')+' aria-label="'+esc(col.label||col.key)+'" value="'+esc(v)+'">';
    }).join('')+'</div><div class="rep-foot">'+swCols.map(function(col){
      var ck=row&&row[col.key]!==undefined?!!row[col.key]:!!col.default;
      return '<label class="sw" style="margin:0"><input type="checkbox" role="switch" data-col="'+esc(col.key)+'"'+(ck?' checked':'')+'><span class="sw-t"></span><span style="font-size:12px">'+esc(col.label||col.key)+'</span></label>';
    }).join('')+'<div class="rep-acts">'+
      (f.reorderable?'<button type="button" class="btn alt sm" data-ap="rep_up" data-fk="'+esc(fk)+'" data-i="'+i+'" aria-label="Pindah ke atas" style="padding:4px 8px">&uarr;</button><button type="button" class="btn alt sm" data-ap="rep_dn" data-fk="'+esc(fk)+'" data-i="'+i+'" aria-label="Pindah ke bawah" style="padding:4px 8px">&darr;</button>':'')+
      '<button type="button" class="btn danger sm" data-ap="rep_del" data-fk="'+esc(fk)+'" data-i="'+i+'" aria-label="Hapus baris" style="padding:4px 8px">&times;</button></div></div></div>';
  }).join('');
}
function renderFieldHtml(f,c,idx,scope){
  var vis=evalShowWhen(f.showWhen,c);
  var wrapOpen='<div data-sf-wrap="'+esc(scope)+':'+idx+'"'+(vis?'':' hidden')+'>';
  var wrapClose='</div>';
  var hint=f.hint?'<p class="hint">'+esc(f.hint)+'</p>':'';
  if(f.type==='section'){
    return wrapOpen+'<div class="sf-sec'+(idx===0?' first':'')+'"><p class="label" style="margin:0">'+esc(f.label)+'</p>'+hint+'</div>'+wrapClose;
  }
  var k=f.key,id='sf_'+scope+'_'+k,v=c[k];
  if(f.type==='switch'){
    return wrapOpen+'<label class="sw"><input type="checkbox" role="switch" id="'+esc(id)+'" data-sf="'+esc(k)+'" data-sft="switch"'+(v?' checked':'')+'><span class="sw-t"></span><span>'+esc(f.label)+'</span></label>'+hint+wrapClose;
  }
  if(f.type==='segment'){
    return wrapOpen+'<div><span class="lab" id="'+esc(id)+'L">'+esc(f.label)+'</span><div class="seg" role="radiogroup" aria-labelledby="'+esc(id)+'L">'+(f.options||[]).map(function(o){
      return '<label><input type="radio" name="'+esc(id)+'" data-sf="'+esc(k)+'" data-sft="segment" value="'+esc(o[0])+'"'+(String(v)===String(o[0])?' checked':'')+'><span>'+esc(o[1])+'</span></label>';
    }).join('')+'</div>'+hint+'</div>'+wrapClose;
  }
  if(f.type==='text'){
    var isChips=(f.format==='chips'||k==='emojis'||k==='excludeNumbers');
    if(isChips){
      var rawChips=v==null?'':String(v);
      return wrapOpen+'<div><span class="lab" id="'+esc(id)+'L">'+esc(f.label)+'</span>'+
        '<input type="hidden" id="'+esc(id)+'" data-sf="'+esc(k)+'" data-sft="text" value="'+esc(rawChips)+'">'+
        '<div class="chips" data-chip-box="'+esc(id)+'" data-chip-mode="'+(k==='excludeNumbers'?'num':'text')+'">'+
          '<input aria-labelledby="'+esc(id)+'L" placeholder="'+esc(f.placeholder||'Ketik lalu Enter atau koma')+'" autocapitalize="off" autocorrect="off" spellcheck="false">'+
        '</div>'+hint+'</div>'+wrapClose;
    }
    var isUpImg=(k==='imageUrl'&&v==='bot://menu-image');
    var extraUp=(k==='imageUrl')?'<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;align-items:center"><input type="file" id="menuImgFile" accept="image/png,image/jpeg,image/webp" hidden><button type="button" class="btn alt sm" id="menuImgUpBtn">Upload gambar</button><button type="button" class="btn alt sm" id="menuImgDelBtn"'+(isUpImg?'':' hidden')+'>Hapus gambar</button><span class="hint" id="menuImgBadge" style="margin:0;color:var(--ink)"'+(isUpImg?'':' hidden')+'>✓ Gambar terupload di bot</span></div>':'';
    return wrapOpen+'<div><label class="lab" for="'+esc(id)+'">'+esc(f.label)+'</label><input class="inp'+(f.mono?' mono':'')+'" id="'+esc(id)+'" data-sf="'+esc(k)+'" data-sft="text"'+(isUpImg?' data-uploaded-img="1"':'')+((f.validate==='https_url'||f.format==='https_url')?' inputmode="url"':'')+(f.maxLength?' maxlength="'+f.maxLength+'"':'')+' placeholder="'+esc(isUpImg?'Menggunakan gambar yang diupload':(f.placeholder||''))+'" value="'+esc(isUpImg?'':(v==null?'':v))+'">'+extraUp+hint+vbar(f.vars)+'</div>'+wrapClose;
  }
  if(f.type==='textarea'){
    var str=v==null?'':String(v);
    var cnt=(f.showCount&&f.maxLength)?'<p class="cnt" id="sfc_'+esc(k)+'">'+str.length+'/'+f.maxLength+'</p>':'';
    return wrapOpen+'<div><label class="lab" for="'+esc(id)+'">'+esc(f.label)+'</label><textarea class="inp'+(f.mono?' mono':'')+'" id="'+esc(id)+'" data-sf="'+esc(k)+'" data-sft="textarea"'+(f.rows?' rows="'+f.rows+'"':'')+(f.maxLength?' maxlength="'+f.maxLength+'"':'')+(f.placeholder?' placeholder="'+esc(f.placeholder)+'"':'')+'>'+esc(str)+'</textarea>'+cnt+hint+vbar(f.vars)+'</div>'+wrapClose;
  }
  if(f.type==='number'){
    var nv=v==null?(f.default!=null?f.default:0):v;
    return wrapOpen+'<div><label class="lab" for="'+esc(id)+'">'+esc(f.label)+'</label><input class="inp" id="'+esc(id)+'" data-sf="'+esc(k)+'" data-sft="number" type="number" inputmode="numeric"'+(f.min!=null?' min="'+f.min+'"':'')+(f.max!=null?' max="'+f.max+'"':'')+' value="'+esc(nv)+'">'+hint+'</div>'+wrapClose;
  }
  if(f.type==='checkboxGroup'){
    var obj=(v&&typeof v==='object')?v:{};
    return wrapOpen+'<div class="stack"><span class="lab">'+esc(f.label)+'</span>'+(f.options||[]).map(function(opt){
      var ck=obj[opt.key]!==undefined?!!obj[opt.key]:(opt.default!==false);
      return '<label class="sw"><input type="checkbox" role="switch" id="'+esc(id+'_'+opt.key)+'" data-sfg="'+esc(k)+'" data-sfo="'+esc(opt.key)+'"'+(ck?' checked':'')+'><span class="sw-t"></span><span>'+esc(opt.label)+'</span></label>';
    }).join('')+hint+'</div>'+wrapClose;
  }
  if(f.type==='repeater'){
    var arr=Array.isArray(v)?v:(Array.isArray(f.default)?f.default:[]);
    return wrapOpen+'<div><span class="lab">'+esc(f.label)+'</span><div class="rep-list" data-rep="'+esc(k)+'">'+renderRepRows(f,arr)+'</div><button type="button" class="btn alt sm" data-ap="rep_add" data-fk="'+esc(k)+'">'+esc(f.addLabel||'+ Tambah')+'</button>'+hint+'</div>'+wrapClose;
  }
  return '';
}
function renderSchemaFields(fields,c,scope){
  return (fields||[]).map(function(f,i){return renderFieldHtml(f,c,i,scope)}).join('');
}
function renderEditor(){
  var e=APP.edit,p=itemOf(e.key),g=groupById(APP.selPlug),c=e.cfg;
  if(!p||!p.configSchema){APP.edit=null;renderPlugArea();return}
  var schema=p.configSchema;
  var simpleFields=schema.simple||[],advFields=schema.advanced||[];
  var showAdv=advFields.length>0,isAdv=showAdv&&!!e.advMode;
  var tierLabel=schema.advancedTier?String(schema.advancedTier).toUpperCase()+'+':'Lanjutan';
  var advAllowed=hasTier(g,schema.advancedTier);
  var hasPv=!!(schema.preview&&schema.preview.type);
  var pv=schema.preview||{};
  var simpleHtml=simpleFields.length
    ? renderSchemaFields(simpleFields,c,'s')
    : '<p class="hint" style="margin:0">Fitur <strong>'+esc(p.name)+'</strong> berjalan dengan format bawaan di Mode Simpel. Buka tab <strong>Mode Lanjutan ('+esc(tierLabel)+')</strong> di atas untuk mengkustomisasi teks balasannya secara manual.</p>';
  var advHtml='';
  if(showAdv){
    advHtml=advAllowed
      ? renderSchemaFields(advFields,c,'a')
      : '<div style="padding:14px 16px;border-radius:12px;border:1px solid var(--line);background:var(--bg)"><strong style="display:block;margin-bottom:6px">Mode Lanjutan khusus '+esc(tierLabel)+'</strong><p class="hint" style="margin:0 0 12px">Upgrade grup ini ke <strong>VIP / VVIP</strong> (atau bot <strong>Premium</strong>) untuk mengubah teks balasan fitur ini secara manual dengan variabel dinamis.</p><a class="btn sm" href="'+hashFor('premium')+'">Lihat paket VIP / VVIP &rarr;</a></div>';
  }
  var pvNameInput=pv.allowNameEdit?'<input class="inp" id="pvName" maxlength="30" aria-label="Nama contoh untuk pratinjau" placeholder="Nama contoh (hanya untuk pratinjau)" value="'+esc(APP.prevName==null?'Budi Santoso':APP.prevName)+'">':'';
  var pvHint=pv.type==='card'
    ? 'Pratinjau memakai data contoh dan berubah saat kamu mengetik. Foto profil asli diambil dari WhatsApp anggota (jadi hitam putih di gaya Swiss).'
    : 'Pratinjau memakai data contoh. Hasil asli menyesuaikan anggota dan grupnya.';
  $('plugArea').innerHTML='<button type="button" class="ghost" data-ap="pback">&larr; Kembali</button>'+
    '<div class="edit'+(hasPv?'':' no-pv')+'" id="plugEdit"><div class="card"><div><h2>Pengaturan '+esc(p.name)+'</h2><p class="hint">Berlaku untuk grup <strong>'+esc(g.name)+'</strong>.</p></div>'+
    (showAdv?'<div class="seg" id="edModeSeg" role="radiogroup" aria-label="Mode pengaturan" style="margin-bottom:4px">'+
      '<label><input type="radio" name="edmode" value="simple"'+(!isAdv?' checked':'')+'><span>Mode Simpel</span></label>'+
      '<label><input type="radio" name="edmode" value="adv"'+(isAdv?' checked':'')+'><span>Mode Lanjutan ('+esc(tierLabel)+')</span></label>'+
    '</div>':'')+
    '<div id="edSimple"'+(isAdv?' hidden':'')+' class="stack">'+simpleHtml+'</div>'+
    (showAdv?'<div id="edAdv"'+(isAdv?'':' hidden')+' class="stack">'+advHtml+'</div>':'')+
    '<div class="row-act"><button type="button" class="btn" data-ap="psave">Simpan</button><button type="button" class="btn alt" data-ap="preset">Kembalikan ke default</button></div></div>'+
    (hasPv?'<div class="pv-side"><span class="lab">Pratinjau langsung</span>'+pvNameInput+'<div id="prev"></div><p class="hint">'+pvHint+'</p></div>':'')+'</div>';
  bindChipBoxes($('plugEdit'),function(){readEditor()});
  if(hasPv)drawPrev();
}
function bindChipBoxes(root,onChange){
  if(!root)return;
  $$('[data-chip-box]',root).forEach(function(box){
    var hid=$(box.getAttribute('data-chip-box')),inp=box.querySelector('input');
    if(!hid||!inp)return;
    var isNum=box.getAttribute('data-chip-mode')==='num';
    var items=String(hid.value||'').split(/[\s,;|]+/).map(function(x){return isNum?x.replace(/\D/g,''):x.trim()}).filter(Boolean);
    function sync(){
      hid.value=items.join(', ');
      $$('.chip',box).forEach(function(c){c.remove()});
      items.forEach(function(val,idx){
        var b=document.createElement('button');b.type='button';b.className='chip';b.setAttribute('data-ci',String(idx));
        b.setAttribute('aria-label','Hapus '+val);b.innerHTML=esc(val)+' <span aria-hidden="true">×</span>';
        box.insertBefore(b,inp);
      });
      if(onChange)onChange(hid.value);
    }
    function addRaw(raw){
      var parts=String(raw||'').split(/[\s,;|]+/).map(function(x){return isNum?x.replace(/\D/g,''):x.trim()}).filter(Boolean);
      if(!parts.length)return;
      parts.forEach(function(v){
        if(items.indexOf(v)===-1&&items.length<40)items.push(v);
      });
      sync();
    }
    box.addEventListener('click',function(e){
      var c=e.target.closest('.chip');
      if(c){items.splice(+c.getAttribute('data-ci'),1);sync();inp.focus()}
      else inp.focus();
    });
    inp.addEventListener('keydown',function(e){
      if(e.key==='Enter'||e.key===','||e.key===' '){
        if(inp.value.trim()){e.preventDefault();addRaw(inp.value);inp.value=''}
        else if(e.key==='Enter'||e.key===','){e.preventDefault()}
      }else if(e.key==='Backspace'&&!inp.value&&items.length){
        items.pop();sync();
      }
    });
    inp.addEventListener('blur',function(){if(inp.value.trim()){addRaw(inp.value);inp.value=''}});
    sync();
  });
}
function fill(t,v){return String(t==null?'':t).replace(/\{(\w+)\}/g,function(m,k){var a=ALIAS[k]||k;return v[a]!=null?v[a]:m})}
function okImgUrl(u){return /^https:\/\/[^\s\/@]+(\/\S*)?$/.test(u||'')&&u.length<=500}
function menuTotal(){var g=groupById(APP.selPlug),m=(APP.plug&&g&&APP.plug[CUR.id+'|'+g.id])||{};return COMMANDS.filter(function(it){var src=it.parent?m[it.parent]:m[it.key];return src&&src.enabled}).length}
function fmtMd(t){return esc(t).replace(/\*([^*\n]+)\*/g,'<b>$1</b>').replace(/`([^`\n]+)`/g,'<code>$1</code>').replace(/\n/g,'<br>')}
function menuCardV2(c,v){
  var isUp=c.imageUrl==='bot://menu-image';
  var src=isUp?(APP.menuImgPreview||(CUR?api.menuImageUrl(CUR.id):'')):(okImgUrl(c.imageUrl)?c.imageUrl:'');
  return '<div class="mcard">'+(src?'<img src="'+esc(src)+'" alt="" referrerpolicy="no-referrer">':'<div class="mcard-ph">Gambar bawaan bot</div>')+
   '<div class="mcard-b"><p>'+fmtMd(fill(c.body,v))+'</p></div>'+
   '<div class="mcard-f">'+fmtMd(fill(c.cardFooter,v))+'</div><div class="mcard-btn"><span>'+esc(fill(c.menuLabel,v))+' &#9662;</span><span>'+esc(fill(c.ownerLabel,v))+'</span></div></div>';
}
function menuText(c,v){
  var o=[fill(c.header,v),''];
  CATS.forEach(function(k){
    var rows=[];
    COMMANDS.filter(function(x){return x.cat===k.k}).forEach(function(it){
      (it.usage||[]).forEach(function(m){rows.push(v.prefix+m.n+(it.tier?' ★':'')+(c.showDesc?' — '+m.u:''))});
    });
    if(!rows.length)return;var t=k.t.toUpperCase();
    if(c.style==='box'){o.push('┌─ '+t);rows.forEach(function(r){o.push('│ '+r)});o.push('└─────')}
    else{o.push('▸ '+t);rows.forEach(function(r){o.push('  '+r)})}
    o.push('');
  });
  o.push(fill(c.footer,v));return o.join('\n');
}
/*CARDSVG-START (port dari bot/lib/card.js; ubah keduanya bersamaan)*/
var CVT={welcome:{dark:{bg1:'#0b1220',bg2:'#16213e',card:'#ffffff',cardOp:0.06,line:'#ffffff',lineOp:0.14,text:'#f8fafc',muted:'#94a3b8',a1:'#34d399',a2:'#22d3ee',chipText:'#052e2b'},light:{bg1:'#ecfdf5',bg2:'#e0f2fe',card:'#ffffff',cardOp:0.85,line:'#0f172a',lineOp:0.08,text:'#0f172a',muted:'#475569',a1:'#10b981',a2:'#0ea5e9',chipText:'#ffffff'}},
 goodbye:{dark:{bg1:'#190d14',bg2:'#2a1426',card:'#ffffff',cardOp:0.06,line:'#ffffff',lineOp:0.14,text:'#fdf2f8',muted:'#a8a0ad',a1:'#fb7185',a2:'#f59e0b',chipText:'#3b0a14'},light:{bg1:'#fff1f2',bg2:'#fff7ed',card:'#ffffff',cardOp:0.85,line:'#0f172a',lineOp:0.08,text:'#0f172a',muted:'#57534e',a1:'#f43f5e',a2:'#f97316',chipText:'#ffffff'}},
 afk:{dark:{bg1:'#14131a',bg2:'#1f1d2e',card:'#ffffff',cardOp:0.06,line:'#ffffff',lineOp:0.14,text:'#f8fafc',muted:'#a1a1aa',a1:'#f59e0b',a2:'#fbbf24',chipText:'#271702'},light:{bg1:'#fffbeb',bg2:'#f5f5f4',card:'#ffffff',cardOp:0.88,line:'#0f172a',lineOp:0.08,text:'#0f172a',muted:'#57534e',a1:'#d97706',a2:'#f59e0b',chipText:'#ffffff'}}};
var CVS={dark:{bg:'#0a0a0a',ink:'#f5f5f5',mut:'#8c8c8c'},light:{bg:'#f5f5f5',ink:'#0a0a0a',mut:'#6b6b6b'}};
var CVF="Inter,'Plus Jakarta Sans',system-ui,sans-serif";
function cvFit(t,s,w){t=String(t==null?'':t).replace(/\s+/g,' ').trim();var m=Math.max(3,Math.floor(w/(s*.55)));return t.length<=m?t:t.slice(0,m-1).replace(/\s+$/,'')+'\u2026'}
function cvInit(n){var m=String(n||'').trim().match(/[\p{L}\p{N}]/u);return (m?m[0]:'?').toUpperCase()}
function cvNoName(n){return /^[+\d]|^Anggota/.test(String(n||'').trim())||!String(n||'').trim()}
function cardSvg(o){
  var kind=o.kind==='goodbye'?'goodbye':o.kind==='afk'?'afk':'welcome',theme=o.theme==='light'?'light':'dark',cnt=o.showCount!==false,sub=o.subtitle==null?'di '+o.groupName:o.subtitle,W=1000,H=420,F=CVF,out;
  if(o.style==='swiss'){
    var c=CVS[theme],label=kind==='goodbye'?'GOODBYE':kind==='afk'?'AFK':'WELCOME',chip=(o.chipText||(kind==='goodbye'?'Sisa anggota':kind==='afk'?'Status':'Anggota ke')).toUpperCase(),ax=48,ay=132,as=168,av;
    if(o.photo)av='<clipPath id="cvclip"><rect x="'+ax+'" y="'+ay+'" width="'+as+'" height="'+as+'"/></clipPath><rect x="'+ax+'" y="'+ay+'" width="'+as+'" height="'+as+'" fill="#8a8a8a"/><g clip-path="url(#cvclip)" fill="#c4c4c4"><circle cx="'+(ax+as/2)+'" cy="'+(ay+66)+'" r="28"/><ellipse cx="'+(ax+as/2)+'" cy="'+(ay+as+6)+'" rx="58" ry="62"/></g>';
    else av='<rect x="'+ax+'" y="'+ay+'" width="'+as+'" height="'+as+'" fill="'+c.ink+'"/>'+(cvNoName(o.name)
      ?'<clipPath id="cvclip"><rect x="'+ax+'" y="'+ay+'" width="'+as+'" height="'+as+'"/></clipPath><g clip-path="url(#cvclip)" fill="'+c.bg+'"><circle cx="'+(ax+as/2)+'" cy="'+(ay+66)+'" r="28"/><ellipse cx="'+(ax+as/2)+'" cy="'+(ay+as+6)+'" rx="58" ry="62"/></g>'
      :'<text x="'+(ax+as/2)+'" y="'+(ay+as/2+38)+'" text-anchor="middle" font-family="'+F+'" font-weight="700" font-size="112" fill="'+c.bg+'">'+esc(cvInit(o.name))+'</text>');
    var bval=kind==='afk'?(o.count||'AFK'):String(o.count==null?'':o.count);
    out='<svg class="cv" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Pratinjau kartu">'+
      '<rect width="'+W+'" height="'+H+'" fill="'+c.bg+'"/><rect x="48" y="65" width="13" height="13" fill="'+c.ink+'"/>'+
      '<text x="72" y="78" font-family="'+F+'" font-weight="700" font-size="15" letter-spacing="5" fill="'+c.ink+'">'+label+'</text>'+
      '<text x="952" y="78" text-anchor="end" font-family="'+F+'" font-weight="500" font-size="15" letter-spacing="1" fill="'+c.mut+'">'+esc(cvFit(o.botName||'NeyhraBot',15,360))+'</text>'+
      '<rect x="48" y="100" width="904" height="3" fill="'+c.ink+'"/>'+av+
      '<text x="264" y="188" font-family="'+F+'" font-weight="700" font-size="58" letter-spacing="-1.5" fill="'+c.ink+'">'+esc(cvFit(o.title,58,688))+'</text>'+
      '<text x="264" y="240" font-family="'+F+'" font-weight="500" font-size="34" fill="'+c.ink+'">'+esc(cvFit(o.name,34,688))+'</text>'+
      '<text x="264" y="280" font-family="'+F+'" font-weight="500" font-size="22" fill="'+c.mut+'">'+esc(cvFit(sub,22,688))+'</text>'+
      '<rect x="48" y="324" width="904" height="1" fill="'+c.ink+'" fill-opacity="0.28"/>'+
      (cnt?'<text x="48" y="378" font-family="'+F+'" font-weight="700" font-size="16" letter-spacing="3" fill="'+c.mut+'">'+esc(chip)+'</text><text x="952" y="378" text-anchor="end" font-family="'+F+'" font-weight="700" font-size="'+(kind==='afk'?32:52)+'" letter-spacing="-1" fill="'+c.ink+'">'+esc(cvFit(bval,kind==='afk'?32:52,560))+'</text>':'')+'</svg>';
    return out}
  var t=CVT[kind][theme],lab=kind==='goodbye'?'GOODBYE':kind==='afk'?'AFK':'WELCOME',chip2=o.chipText||(kind==='goodbye'?'Sisa '+o.count+' anggota':kind==='afk'?String(o.count||'Sedang AFK'):'Anggota ke-'+o.count),chipW=Math.min(580,Math.round(chip2.length*14.5+44)),ax2=190,ay2=210,ar=92,av2;
  var cl='<clipPath id="cvclip"><circle cx="'+ax2+'" cy="'+ay2+'" r="'+ar+'"/></clipPath>',sil=function(fill,op){return '<g clip-path="url(#cvclip)" fill="'+fill+'" opacity="'+op+'"><circle cx="'+ax2+'" cy="'+(ay2-24)+'" r="32"/><ellipse cx="'+ax2+'" cy="'+(ay2+78)+'" rx="62" ry="52"/></g>'};
  if(o.photo)av2=cl+'<circle cx="'+ax2+'" cy="'+ay2+'" r="'+ar+'" fill="#8a8f98"/>'+sil('#c9ccd1',1);
  else if(cvNoName(o.name))av2=cl+'<circle cx="'+ax2+'" cy="'+ay2+'" r="'+ar+'" fill="url(#cvacc)" opacity="0.9"/>'+sil(t.chipText,0.85);
  else av2='<circle cx="'+ax2+'" cy="'+ay2+'" r="'+ar+'" fill="url(#cvacc)" opacity="0.9"/><text x="'+ax2+'" y="'+(ay2+34)+'" text-anchor="middle" font-family="'+F+'" font-weight="700" font-size="96" fill="'+t.chipText+'">'+esc(cvInit(o.name))+'</text>';
  return '<svg class="cv" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Pratinjau kartu"><defs>'+
    '<linearGradient id="cvbg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="'+t.bg1+'"/><stop offset="1" stop-color="'+t.bg2+'"/></linearGradient>'+
    '<linearGradient id="cvacc" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="'+t.a1+'"/><stop offset="1" stop-color="'+t.a2+'"/></linearGradient>'+
    '<filter id="cvblur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="46"/></filter></defs>'+
    '<rect width="'+W+'" height="'+H+'" fill="url(#cvbg)"/><circle cx="90" cy="40" r="150" fill="'+t.a1+'" opacity="0.30" filter="url(#cvblur)"/><circle cx="930" cy="400" r="170" fill="'+t.a2+'" opacity="0.28" filter="url(#cvblur)"/>'+
    '<rect x="28" y="28" width="'+(W-56)+'" height="'+(H-56)+'" rx="36" fill="'+t.card+'" fill-opacity="'+t.cardOp+'" stroke="'+t.line+'" stroke-opacity="'+t.lineOp+'" stroke-width="2"/>'+
    '<circle cx="'+ax2+'" cy="'+ay2+'" r="'+(ar+14)+'" fill="none" stroke="url(#cvacc)" stroke-width="6"/>'+av2+
    '<rect x="352" y="76" width="152" height="38" rx="19" fill="url(#cvacc)"/><text x="428" y="102" text-anchor="middle" font-family="'+F+'" font-weight="700" font-size="18" letter-spacing="3" fill="'+t.chipText+'">'+lab+'</text>'+
    '<text x="352" y="178" font-family="'+F+'" font-weight="700" font-size="50" fill="'+t.text+'">'+esc(cvFit(o.title,50,590))+'</text>'+
    '<text x="352" y="236" font-family="'+F+'" font-weight="700" font-size="36" fill="url(#cvacc)">'+esc(cvFit(o.name,36,590))+'</text>'+
    '<text x="352" y="282" font-family="'+F+'" font-weight="500" font-size="26" fill="'+t.muted+'">'+esc(cvFit(sub,26,590))+'</text>'+
    (cnt?'<rect x="352" y="312" width="'+chipW+'" height="44" rx="22" fill="'+t.text+'" fill-opacity="0.10"/><text x="'+(352+chipW/2)+'" y="342" text-anchor="middle" font-family="'+F+'" font-weight="700" font-size="21" fill="'+t.text+'">'+esc(chip2)+'</text>':'')+
    '<text x="'+(W-60)+'" y="'+(H-52)+'" text-anchor="end" font-family="'+F+'" font-weight="500" font-size="18" fill="'+t.muted+'">'+esc(cvFit(o.botName||'NeyhraBot',18,260))+'</text></svg>'}
/*CARDSVG-END*/
function renderSummaryLines(items,c){
  var out=[];
  (items||[]).forEach(function(it){
    if(!evalShowWhen(it.showWhen,c))return;
    var v=c[it.field],txt='';
    if(it.type==='switch'){
      txt=v?'Aktif':'Nonaktif';
      if(v&&it.extraField)txt+=' (maks '+(c[it.extraField]||'')+(it.extraSuffix||'')+')';
    }else if(it.type==='csvCount'){
      var parts=String(v||'').split(/[\n,]+/).map(function(s){return s.trim()}).filter(Boolean);
      txt=parts.length?(parts.length+(it.suffix||'')):(it.emptyText||'Kosong');
    }else if(it.type==='segment'){
      var hit=(it.options||[]).filter(function(o){return String(o[0])===String(v)})[0];
      txt=hit?hit[1]:String(v==null?'':v);
    }else if(it.type==='number'){
      txt=String(v==null?0:v)+(it.suffix||'');
    }else{
      txt=String(v==null?'':v);
    }
    out.push((it.label||it.field)+': '+txt);
  });
  return out;
}
function isAdvField(schema,fk){
  return (schema.advanced||[]).some(function(f){return f.key===fk});
}
function drawPrev(){
  if(!$('prev'))return;
  var e=APP.edit,p=itemOf(e.key),g=groupById(APP.selPlug),c=e.cfg;
  if(!p||!p.configSchema)return;
  var schema=p.configSchema,pv=schema.preview||{};
  var advAllowed=hasTier(g,schema.advancedTier);
  var pn=pv.allowNameEdit?((APP.prevName==null?'Budi Santoso':APP.prevName).trim()||'Anggota baru'):'Budi';
  var v=Object.assign({
    user:pn,groupName:g.name,count:String(pv.cardKind==='welcome'?g.members+1:g.members),
    botName:CUR.name,prefix:PFX(),total:String(menuTotal()),
    reason:'lagi tidur siang',duration:'25 menit',mailCount:'3',max:'3'
  },pv.sample||{});
  (schema.simple||[]).forEach(function(f){
    if(f.key&&c[f.key]!=null&&typeof c[f.key]!=='object')v[f.key]=String(c[f.key]);
  });
  var h='';
  if(pv.type==='card'){
    var onCard=!pv.cardToggleField||c[pv.cardToggleField]!==false;
    var chipTxt=pv.chipField?(c[pv.chipField]!==false?pv.chipTrue:pv.chipFalse):undefined;
    var cardHtml=onCard
      ? cardSvg({
          kind:pv.cardKind||'welcome',theme:c[pv.themeField||'theme'],style:c[pv.styleField||'style'],
          title:fill(c[pv.titleField||'title']||'',v),
          subtitle:c[pv.subtitleField||'subtitle']==null?('di '+v.groupName):fill(c[pv.subtitleField||'subtitle'],v),
          name:v.user,groupName:v.groupName,count:chipTxt||v.count,chipText:chipTxt,botName:v.botName,
          showCount:pv.countField?(c[pv.countField]!==false):true,
          photo:pv.pfpField?(c[pv.pfpField]!==false):true
        })
      : '<div class="mnu">'+esc(pv.cardOffText||'Kartu dimatikan — bot hanya mengirim pesan teks.')+'</div>';
    var cap='';
    if(pv.messageField){
      cap='<p class="wcap">'+esc(fill(c[pv.messageField]||'',Object.assign({},v,{user:'@'+v.user})))+'</p>';
    }else if(pv.noteField){
      cap='<p class="wcap">'+esc(c[pv.noteField]!==false?(pv.noteTrue||''):(pv.noteFalse||''))+'</p>';
    }
    h=cardHtml+cap;
  }else if(pv.type==='sticker'){
    h='<div class="stk"><span class="stk-i">S</span><div style="min-width:0"><b>'+esc(fill(c[pv.packField||'pack']||'',v)||'—')+'</b><small>'+esc(fill(c[pv.authorField||'author']||'',v)||'—')+'</small></div></div>';
  }else if(pv.type==='menu'){
    h=c.version==='v2'?menuCardV2(c,v):'<div class="mnu">'+esc(menuText(c,v))+'</div>';
  }else if(pv.type==='list'){
    var hf=pv.headerField,rf=pv.rowField,ff=pv.footerField;
    var hRaw=(!isAdvField(schema,hf)||advAllowed)&&c[hf]&&String(c[hf]).trim()?c[hf]:(pv.headerFallback||'');
    var rRaw=(!isAdvField(schema,rf)||advAllowed)&&c[rf]&&String(c[rf]).trim()?c[rf]:(pv.rowFallback||'');
    var fRaw=ff&&(!isAdvField(schema,ff)||advAllowed)&&c[ff]&&String(c[ff]).trim()?c[ff]:'';
    var lines=[fill(hRaw,v)].concat((pv.rows||[]).map(function(row){return fill(rRaw,Object.assign({},v,row))}),fRaw?[fill(fRaw,v)]:[]);
    h='<div class="mnu">'+esc(lines.join('\n'))+'</div>';
  }else if(pv.type==='profile'){
    var sec=c[pv.sectionsField||'sections']||{};
    var pl=[];
    if(sec.fields!==false){pl.push('Nama : Budi');pl.push('Umur : 19 tahun')}
    if(sec.playerId!==false)pl.push('Player ID : USR-0001');
    if(sec.userId!==false)pl.push('User ID : 6281234567890');
    if(sec.registeredAt!==false)pl.push('Terdaftar : 06 Des 2026');
    if(sec.money!==false)pl.push('Money : 1.500 coin');
    if(sec.level!==false){pl.push('Level : 4 • 180/360 EXP (50%)');pl.push('Progress : ▓▓▓▓░░░░')}
    if(sec.chat!==false)pl.push('Chat : 142 (grup ini: 48)');
    if(sec.command!==false)pl.push('Command : 37x • 🔥 Streak 3 hari');
    if(sec.rank!==false)pl.push('Rank grup : Level #2 • Chat #1 • Coin #3');
    var ttl=c[pv.titleField||'profileTitle']||'PROFILE';
    var stp=c[pv.styleField||'profileStyle']||'box';
    var out=stp==='clean'
      ? '*'+ttl+'*\n\n'+pl.map(function(x){return '• '+x}).join('\n')
      : '┏━━ ⊑ '+ttl+' ⊒\n┃\n'+pl.map(function(x){return '┃ ⤷ '+x}).join('\n')+'\n┃\n╰───────────────';
    h='<div class="mnu">'+esc(pl.length?out:'(Semua bagian disembunyikan)')+'</div>';
  }else if(pv.type==='register'){
    var sep=c[pv.sepField||'separator']||'.';
    var flds=Array.isArray(c[pv.fieldsField||'fields'])?c[pv.fieldsField||'fields']:[];
    var reqOn=!!c[pv.requireField||'requireRegister'];
    var ex=flds.map(function(f){return f.required!==false?'<'+(f.key||'field')+'>':'['+(f.key||'field')+']'}).join(sep);
    var fmtCmd=PFX()+'daftar '+ex;
    var reqTpl=(c[pv.requireMsgField||'requireMsg']&&String(c[pv.requireMsgField||'requireMsg']).trim())
      ? c[pv.requireMsgField||'requireMsg']
      : '⚠️ Kamu belum terdaftar!\nDaftar dulu sebelum memakai command:\n`{format}`';
    var vReg=Object.assign({},v,{format:fmtCmd,playerId:'USR-0001',summary:flds.map(function(f){return '• '+(f.label||f.key)+' : '+(f.type==='number'?'19'+(f.unit?' '+f.unit:''):(f.label||'Budi'))}).join('\n')});
    if(e.advMode&&advAllowed){
      var okTpl=(c[pv.successField]&&String(c[pv.successField]).trim())?c[pv.successField]:'✅ *Registrasi berhasil!*\n\n• Player ID : {playerId}\n{summary}\n\nKetik `{prefix}profile` untuk melihat profil lengkapmu.';
      var dupTpl=(c[pv.alreadyField]&&String(c[pv.alreadyField]).trim())?c[pv.alreadyField]:'✅ Kamu sudah terdaftar sebelumnya (ID: *{playerId}*).\nKetik `{prefix}profile` untuk melihat profilmu.';
      h='<div class="mnu">[Berhasil Daftar]\n'+esc(fill(okTpl,vReg))+'\n\n[Sudah Terdaftar]\n'+esc(fill(dupTpl,vReg))+(reqOn?'\n\n[Peringatan Belum Daftar]\n'+esc(fill(reqTpl,vReg)):'')+'</div>';
    }else{
      var sm=flds.map(function(f){return f.type==='number'?'19':(f.label||'Budi')}).join(sep);
      h='<div class="mnu">Format command:\n'+esc(fmtCmd)+'\n\nContoh input:\n'+esc(PFX()+'daftar '+sm)+'\n\nField ('+flds.length+'):\n'+esc(flds.map(function(f,i){return (i+1)+'. '+(f.label||f.key)+' ('+(f.required!==false?'wajib':'opsional')+', '+(f.type==='number'?'angka':'teks')+')'}).join('\n'))+(reqOn?'\n\n[Wajib Daftar Aktif — Peringatan]\n'+esc(fill(reqTpl,vReg)):'')+'</div>';
    }
  }else if(pv.type==='summary'){
    h='<div class="mnu">'+esc(renderSummaryLines(pv.items,c).join('\n'))+'</div>';
  }else if(pv.type==='text'){
    var hasAdvTpls=(pv.templates||[]).some(function(t){return t.whenMode==='adv'});
    if(!e.advMode&&pv.simpleMode==='jobsSummary'){
      var repF=(schema.simple||[]).filter(function(f){return f.type==='repeater'})[0];
      var rows=repF&&Array.isArray(c[repF.key])?c[repF.key]:[];
      var cur=c.currency||'koin',cd=c.cooldown||0;
      h='<div class="mnu">'+esc(rows.map(function(r){return (r.name||'(tanpa nama)')+' — '+fmtNum(r.pay)+' '+cur}).join('\n')+'\n\nCooldown: '+cd+' menit')+'</div>';
    }else if(!e.advMode&&Array.isArray(pv.simpleSummary)){
      h='<div class="mnu">'+esc(renderSummaryLines(pv.simpleSummary,c).join('\n'))+'</div>';
    }else{
      var repF2=(schema.simple||[]).filter(function(f){return f.type==='repeater'})[0];
      if(repF2&&Array.isArray(c[repF2.key])&&c[repF2.key][0]){
        var firstRow=c[repF2.key][0];
        if(firstRow.name)v.job=String(firstRow.name);
        if(firstRow.pay!=null)v.pay=String(firstRow.pay);
      }
      var tpls=(pv.templates||[]).filter(function(t){
        if(t.showWhen&&!evalShowWhen(t.showWhen,c))return false;
        if(!t.whenMode)return true;
        return e.advMode?(t.whenMode==='adv'):(t.whenMode==='simple');
      });
      if(!tpls.length&&hasAdvTpls&&!e.advMode)tpls=(pv.templates||[]).filter(function(t){return !t.showWhen||evalShowWhen(t.showWhen,c)});
      var blocks=tpls.map(function(t){
        var raw=(t.field&&(!isAdvField(schema,t.field)||advAllowed)&&c[t.field]&&String(c[t.field]).trim())?c[t.field]:(t.fallback||'');
        var body=fill(raw,v);
        return t.label?('['+t.label+']\n'+body):body;
      });
      h='<div class="mnu">'+esc(blocks.join('\n\n'))+'</div>';
    }
  }else{
    var autoLines=(schema.simple||[]).filter(function(f){return f.type!=='section'&&evalShowWhen(f.showWhen,c)}).map(function(f){
      var val=c[f.key];
      if(f.type==='switch')return f.label+': '+(val?'Aktif':'Nonaktif');
      if(f.type==='segment'){var hit=(f.options||[]).filter(function(o){return String(o[0])===String(val)})[0];return f.label+': '+(hit?hit[1]:val)}
      if(f.type==='repeater')return f.label+': '+(Array.isArray(val)?val.length:0)+' item';
      if(f.type==='checkboxGroup')return f.label+': '+Object.keys(val||{}).filter(function(k){return val[k]}).length+' aktif';
      return f.label+': '+(val==null?'—':val);
    });
    h='<div class="mnu">'+esc(autoLines.join('\n')||p.name)+'</div>';
  }
  $('prev').innerHTML=h;
}
function readSchemaScope(fields,c,scope){
  var root=$('plugEdit');if(!root)return;
  (fields||[]).forEach(function(f){
    if(f.type==='section')return;
    var k=f.key,id='sf_'+scope+'_'+k;
    if(f.type==='switch'){
      var el=$(id);if(el)c[k]=el.checked;
    }else if(f.type==='segment'){
      var r=$$('input[name="'+id+'"]',root).filter(function(x){return x.checked})[0];
      if(r)c[k]=r.value;
    }else if(f.type==='text'||f.type==='textarea'){
      var el2=$(id);
      if(el2){
        if(el2.getAttribute('data-uploaded-img')==='1'&&!el2.value.trim())c[k]='bot://menu-image';
        else c[k]=f.trim?el2.value.trim():el2.value;
        var cnt=$('sfc_'+k);if(cnt&&f.maxLength)cnt.textContent=el2.value.length+'/'+f.maxLength;
      }
    }else if(f.type==='number'){
      var el3=$(id);
      if(el3){
        var n=Math.floor(Number(el3.value));
        if(!Number.isFinite(n))n=f.default!=null?f.default:0;
        if(f.min!=null)n=Math.max(f.min,n);
        if(f.max!=null)n=Math.min(f.max,n);
        c[k]=n;
      }
    }else if(f.type==='checkboxGroup'){
      var obj={};
      (f.options||[]).forEach(function(opt){
        var cb=$(id+'_'+opt.key);
        obj[opt.key]=cb?cb.checked:(opt.default!==false);
      });
      c[k]=obj;
    }else if(f.type==='repeater'){
      var box=root.querySelector('[data-rep="'+k+'"]');
      if(box){
        c[k]=$$('[data-rep-row]',box).map(function(rowEl,idx){
          var item={};
          (f.columns||[]).forEach(function(col){
            var inp=rowEl.querySelector('[data-col="'+col.key+'"]');
            if(!inp)return;
            if(col.type==='switch')item[col.key]=inp.checked;
            else if(col.type==='number'){
              var num=Math.floor(Number(inp.value));
              if(!Number.isFinite(num))num=col.default!=null?col.default:0;
              if(col.min!=null)num=Math.max(col.min,num);
              if(col.max!=null)num=Math.min(col.max,num);
              item[col.key]=num;
            }else if(col.type==='select'){
              item[col.key]=inp.value;
            }else{
              item[col.key]=inp.value;
            }
          });
          if(f.autoKeyFrom){
            var src=String(item[f.autoKeyFrom]||'').trim();
            item.key=src.toLowerCase().replace(/[^a-z0-9_]+/g,'_').replace(/^_|_$/g,'')||('field_'+(idx+1));
          }
          return item;
        });
      }
    }
  });
}
function syncShowWhen(schema,c){
  var root=$('plugEdit');if(!root||!schema)return;
  [['s',schema.simple||[]],['a',schema.advanced||[]]].forEach(function(pair){
    var sc=pair[0],list=pair[1];
    list.forEach(function(f,i){
      var wrap=root.querySelector('[data-sf-wrap="'+sc+':'+i+'"]');
      if(wrap)wrap.hidden=!evalShowWhen(f.showWhen,c);
    });
  });
}
function validateEditor(){
  var e=APP.edit,p=itemOf(e.key),g=groupById(APP.selPlug),c=e.cfg;
  if(!p||!p.configSchema)return '';
  var schema=p.configSchema;
  var fields=(schema.simple||[]).concat(hasTier(g,schema.advancedTier)?(schema.advanced||[]):[]);
  for(var i=0;i<fields.length;i++){
    var f=fields[i];
    if(f.type==='section'||!evalShowWhen(f.showWhen,c))continue;
    var v=c[f.key];
    if(f.type==='text'||f.type==='textarea'){
      var s=String(v==null?'':v).trim();
      if(f.required&&!s)return f.label+' tidak boleh kosong';
      if((f.validate==='https_url'||f.format==='https_url')&&s&&s!=='bot://menu-image'&&!okImgUrl(s))return f.label+' harus diawali https:// dan valid';
    }else if(f.type==='repeater'){
      var arr=Array.isArray(v)?v:[];
      if(f.minItems&&arr.length<f.minItems)return f.label+' minimal '+f.minItems+' item';
      for(var r=0;r<arr.length;r++){
        var cols=f.columns||[];
        for(var j=0;j<cols.length;j++){
          var col=cols[j];
          if(col.required&&!String(arr[r][col.key]==null?'':arr[r][col.key]).trim()){
            return 'Isi '+String(col.label||col.key).toLowerCase()+' pada semua baris '+f.label;
          }
        }
      }
    }
  }
  return '';
}
function readEditor(){
  $$('[data-chip-box] input',$('plugEdit')).forEach(function(inp){if(inp.value&&inp.value.trim())inp.dispatchEvent(new Event('blur'))});
  var e=APP.edit,p=itemOf(e.key),g=groupById(APP.selPlug),c=e.cfg;
  if(!p||!p.configSchema)return;
  var schema=p.configSchema;
  var em=$$('input[name=edmode]').filter(function(x){return x.checked})[0];
  if(em){
    e.advMode=em.value==='adv';
    if($('edSimple'))$('edSimple').hidden=e.advMode;
    if($('edAdv'))$('edAdv').hidden=!e.advMode;
  }
  var pvEl=$('pvName');if(pvEl)APP.prevName=pvEl.value;
  readSchemaScope(schema.simple,c,'s');
  if(hasTier(g,schema.advancedTier))readSchemaScope(schema.advanced,c,'a');
  syncShowWhen(schema,c);
  drawPrev();
}

/* 3. AI Char (sementara kosong) */
function renderAi(){
  $('ab-ai').innerHTML=
    '<div class="card" style="margin-bottom:16px"><div class="rb-lab">'+
      '<div id="aiRobot" data-robot data-mode="playful" data-size="96" data-status="#aiBotStatus" data-label="Maskot AI Char"></div>'+
      '<div class="rb-lab-ctl">'+
        '<div class="rb-status"><i></i><span id="aiBotStatus">Arahkan kursor atau klik aku!</span></div>'+
        '<div class="rb-modes" id="aiModes">'+
          '<button type="button" class="rb-mbtn on" data-rmode="playful">Playful</button>'+
          '<button type="button" class="rb-mbtn" data-rmode="sleepy">Sleepy → Wake</button>'+
          '<button type="button" class="rb-mbtn" data-rmode="glitch">Cyber Glitch</button>'+
          '<button type="button" class="rb-mbtn" data-rmode="bounce">Happy Bounce</button>'+
        '</div>'+
      '</div>'+
    '</div></div>'+
    '<div class="card empty"><h3>Segera hadir</h3><p>Pengaturan karakter AI untuk bot ini sedang disiapkan dan akan segera tersedia.</p></div>';
  $$('#aiModes .rb-mbtn').forEach(function(b){
    b.addEventListener('click',function(){
      $$('#aiModes .rb-mbtn').forEach(function(x){x.classList.toggle('on',x===b)});
      window.RobotMascot&&RobotMascot.setMode('#aiRobot',b.getAttribute('data-rmode'));
    });
  });
}

/* 4. Leaderboard */
function renderLb(force){
  var box=$('ab-leaderboard');
  if(CUR.status!=='connected'){box.innerHTML=noConn();return}
  if(APP.groups===null){box.innerHTML='<p class="skel">Memuat grup…</p>';return}
  if(!APP.groups.length){box.innerHTML=noGroups();return}
  var opts=[{id:'global',name:'Global (semua grup)',global:true,meta:APP.groups.length+' grup'}].concat(APP.groups.map(function(g){return{id:g.id,name:g.name,pfp:g.pfp,meta:(g.members==null?'—':fmtNum(g.members))+' anggota'}}));
  if(!opts.some(function(o){return o.id===APP.selLb}))APP.selLb='global';
  box.innerHTML='<div class="card gp-bar" style="margin-bottom:0"><span class="lab">Grup</span><div id="lbSel"></div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px"><button type="button" class="btn danger sm" id="lbReset">Reset XP &amp; level</button><button type="button" class="btn alt sm" id="lbRefresh">'+ic('refresh')+' Perbarui</button></div></div><div id="lbList"></div>';
  groupSelect($('lbSel'),{label:'Pilih grup atau global',options:opts,value:APP.selLb,onChange:function(id){APP.selLb=id;renderLb(false)}});
  var rb=$('lbRefresh');if(rb)rb.addEventListener('click',function(){renderLb(true)});
  var A=APP,id=APP.selLb,list=$('lbList');
  if(!A.lb)A.lb={};
  function draw(r){
    var es=(r&&r.entries)||[],l=$('lbList');
    if(!l)return;
    if(!es.length){l.innerHTML='<p class="skel">Belum ada data aktivitas untuk pilihan ini.</p>';return}
    var max=es[0].xp||1,nm=opts.filter(function(o){return o.id===id})[0].name;
    l.innerHTML='<p class="sync" style="margin-top:18px">Top '+Math.min(10,es.length)+' · '+esc(nm)+'</p><div class="lb">'+es.slice(0,10).map(function(x,i){
      return '<div class="lb-row'+(i<3?' top':'')+'"><span class="lb-rank">'+(i+1)+'</span>'+gav({name:x.name,pfp:x.pfp})+'<div style="min-width:0"><div class="lb-name">'+esc(x.name)+'</div><div class="lb-bar"><i style="width:'+Math.max(3,Math.round(x.xp/max*100))+'%"></i></div></div><div class="lb-xp">'+fmtNum(x.xp)+' XP<small>Level '+esc(x.level)+'</small></div></div>';
    }).join('')+'</div>';
    bindAvatars(l);
  }
  if(!force&&A.lb[id]){draw(A.lb[id]);return}
  list.innerHTML='<p class="skel">Memuat leaderboard…</p>';
  api.leaderboard(CUR.id,id).then(function(r){
    A.lb[id]=r;
    if(A!==APP||APP.selLb!==id||APP.page!=='leaderboard')return;
    draw(r);
  }).catch(function(e){if(A===APP&&$('lbList'))$('lbList').innerHTML='<p class="skel">Gagal memuat leaderboard: '+esc(e.message)+'</p>'});
}

$('app').addEventListener('click',function(e){
  var f=e.target.closest('[data-ap="fold"]');if(!f)return;
  var c=f.closest('.plug');c.classList.toggle('fold');f.textContent=c.classList.contains('fold')?'Lihat selengkapnya':'Ringkas';
});
$('app').addEventListener('click',function(e){
  if(!e.target.closest('#lbReset'))return;
  var A=APP,id=APP.selLb,btn=e.target.closest('#lbReset');
  var nm=id==='global'?'SEMUA grup':'grup ini';
  if(!confirm('Reset XP dan level di '+nm+'? Semua XP anggota jadi 0 dan tidak bisa dikembalikan.'))return;
  btn.setAttribute('aria-busy','true');
  api.resetLb(CUR.id,id).then(function(){if(A.lb)delete A.lb[id];toast('XP dan level direset');if(A===APP&&APP.page==='leaderboard')renderLb(true)})
    .catch(function(err){btn.removeAttribute('aria-busy');toast(err.message)});
});

/* Custom command (VIP/VVIP) */
var CC={data:null,target:'',plugin:'',replace:false,editing:null,open:false,q:'',listQ:''};
function ccFindPlugin(cmd){
  var pl=(CC.data&&CC.data.plugins)||[];
  for(var i=0;i<pl.length;i++){if(pl[i].commands.indexOf(cmd)>-1)return pl[i].name}
  return '';
}
function ccSanitize(raw){
  var pfx=PFX(),s=String(raw||'').trim().toLowerCase();
  if(pfx&&s.indexOf(pfx.toLowerCase())===0)s=s.slice(pfx.length);
  s=s.replace(/^[!.#/$]+/,'').replace(/\s+/g,'_');
  return s;
}
function ccValidate(name){
  if(!CC.target)return 'Pilih command asli dulu.';
  if(!name)return '';
  if(name.length>20)return 'Maksimal 20 karakter.';
  if(!/^[a-z0-9_]+$/.test(name))return 'Gunakan huruf kecil, angka, atau garis bawah (_).';
  if(name===CC.target)return 'Nama baru harus berbeda dari command asli.';
  var list=(CC.data&&CC.data.custom)||[];
  var dup=list.some(function(x){return x.name===name&&x.name!==CC.editing});
  if(dup)return 'Nama '+PFX()+name+' sudah dipakai.';
  if(!CC.editing&&list.length>=(CC.data.max||20))return 'Kuota custom command sudah penuh ('+CC.data.max+'). Hapus salah satu dulu.';
  return '';
}
function ccRenderPicker(){
  var el=$('ccDropList');if(!el||!CC.data)return;
  var q=CC.q.trim().toLowerCase(),pfx=PFX(),html='';
  CC.data.plugins.forEach(function(p){
    var matchPlg=p.name.toLowerCase().indexOf(q)>-1;
    var cmds=p.commands.filter(function(c){return !q||matchPlg||c.toLowerCase().indexOf(q)>-1||(pfx+c).toLowerCase().indexOf(q)>-1});
    if(!cmds.length)return;
    html+='<div><div class="cc-grp-t">'+esc(p.name)+'</div><div class="cc-opts">'+
      cmds.map(function(c){return '<button type="button" class="cc-opt'+(c===CC.target?' sel':'')+'" data-cc="pick" data-cmd="'+esc(c)+'" data-plg="'+esc(p.name)+'">'+esc(pfx+c)+'</button>'}).join('')+
    '</div></div>';
  });
  el.innerHTML=html||'<p class="hint" style="padding:8px 4px;margin:0">Tidak ada command yang cocok dengan "'+esc(CC.q)+'".</p>';
}
function ccRenderList(){
  var el=$('ccList');if(!el||!CC.data)return;
  var pfx=PFX(),all=CC.data.custom||[],q=CC.listQ.trim().toLowerCase();
  if(!all.length){
    el.innerHTML='<div class="cc-empty"><b>Belum ada custom command</b>Pilih command di formulir untuk membuat alias atau mengganti nama command utama.</div>';
    return;
  }
  var items=q?all.filter(function(c){return c.name.indexOf(q)>-1||c.target.indexOf(q)>-1}):all;
  if(!items.length){
    el.innerHTML='<div class="cc-empty"><b>Tidak ditemukan</b>Tidak ada custom command yang cocok dengan "'+esc(CC.listQ)+'".</div>';
    return;
  }
  el.innerHTML='<div class="cc-items">'+items.map(function(c){
    return '<div class="cc-item" data-cc-name="'+esc(c.name)+'">'+
      '<div class="cc-item-top">'+
        '<div class="cc-map"><span class="cmd">'+esc(pfx+c.name)+'</span><span>→</span><span class="cmd">'+esc(pfx+c.target)+'</span></div>'+
        '<span class="pill">'+(c.replace?'Ganti nama':'Alias')+'</span>'+
      '</div>'+
      '<div class="cc-item-act">'+
        '<span class="cc-item-def" style="display:inline-flex;gap:8px;flex-wrap:wrap">'+
          '<button type="button" class="btn alt sm" data-cc="edit" data-n="'+esc(c.name)+'">Ubah</button>'+
          '<button type="button" class="ghost danger" data-cc="ask">Hapus</button>'+
        '</span>'+
        '<span class="cc-item-conf">Hapus '+esc(pfx+c.name)+'? '+
          '<button type="button" class="btn danger sm" data-cc="del" data-n="'+esc(c.name)+'">Ya, hapus</button>'+
          '<button type="button" class="ghost" data-cc="no">Batal</button>'+
        '</span>'+
      '</div></div>';
  }).join('')+'</div>';
}
function ccSyncUI(){
  var inp=$('ccN'),wrap=$('ccWrap'),errEl=$('ccErr'),cntEl=$('ccCnt'),prev=$('ccPrev'),save=$('ccSave');
  if(!inp||!CC.data)return;
  var pfx=PFX(),name=ccSanitize(inp.value),err=ccValidate(name);
  if(wrap)wrap.classList.toggle('bad',!!err);
  if(errEl){errEl.textContent=err||'Huruf kecil, angka, atau _ (tanpa spasi)';errEl.classList.toggle('cc-err',!!err)}
  if(cntEl)cntEl.textContent=name.length+'/20';
  if($('ccPickCmd'))$('ccPickCmd').textContent=CC.target?pfx+CC.target:'Pilih command…';
  if($('ccPickPlg'))$('ccPickPlg').textContent=CC.plugin||'';
  $$('[data-cc="mode"]').forEach(function(b){
    var on=(b.dataset.m==='replace')===CC.replace;
    b.classList.toggle('on',on);b.setAttribute('aria-pressed',on);
  });
  if(prev){
    var showName=name||'nama_baru';
    if(CC.replace){
      prev.innerHTML='<span class="cc-prev-l">Hasil di chat WhatsApp</span>'+
        '<div class="cc-prev-row"><span class="cmd">'+esc(pfx+showName)+'</span><span>aktif</span><span>·</span><s>'+esc(pfx+CC.target)+'</s><span>nonaktif</span></div>';
    }else{
      prev.innerHTML='<span class="cc-prev-l">Hasil di chat WhatsApp</span>'+
        '<div class="cc-prev-row"><span class="cmd">'+esc(pfx+showName)+'</span><span>dan</span><span class="cmd">'+esc(pfx+CC.target)+'</span><span>keduanya aktif</span></div>';
    }
  }
  if(save){
    save.disabled=!name||!!err;
    save.textContent=CC.editing?'Perbarui custom command':'Simpan custom command';
  }
  if($('ccTitle'))$('ccTitle').textContent=CC.editing?'Ubah '+pfx+CC.editing:'Buat custom command';
  if($('ccCancel'))$('ccCancel').hidden=!CC.editing;
}
function renderCustom(force){
  var box=$('ab-custom'),A=APP;
  if(CUR.status!=='connected'){box.innerHTML=noConn();return}
  function paint(r){
    if(A!==APP||APP.page!=='custom')return;
    if(!r.eligible){box.innerHTML='<div class="card empty"><h3>Khusus VIP &amp; VVIP</h3><p>Upgrade paket bot ini untuk menambah alias command atau mengganti nama command utama.</p><a class="btn" href="'+hashFor('premium')+'">Lihat paket</a></div>';return}
    CC.data=r;CC.editing=null;CC.open=false;CC.q='';CC.listQ='';CC.replace=false;
    var firstP=r.plugins[0],firstC=firstP&&firstP.commands[0]||'';
    if(!CC.target||!ccFindPlugin(CC.target)){CC.target=firstC;CC.plugin=firstP?firstP.name:''}
    var pfx=PFX(),used=r.custom.length,max=r.max||20,pct=Math.min(100,Math.round(used/max*100));
    box.innerHTML=
      '<div class="cc-grid">'+
        '<div class="card"><div class="stack">'+
          '<div class="cc-head"><h2 id="ccTitle">Buat custom command</h2></div>'+
          '<div class="cc-step">'+
            '<span class="cc-step-h"><i class="cc-num">1</i>Pilih command asli</span>'+
            '<div class="cc-pick">'+
              '<button type="button" class="cc-pick-btn" id="ccPickBtn" data-cc="toggle" aria-expanded="false" aria-controls="ccDrop">'+
                '<span class="cc-pick-main"><span class="cc-pick-cmd" id="ccPickCmd">'+esc(pfx+CC.target)+'</span><span class="cc-pick-plg" id="ccPickPlg">'+esc(CC.plugin)+'</span></span>'+
                '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>'+
              '</button>'+
              '<div class="cc-drop" id="ccDrop" hidden>'+
                '<input class="inp" id="ccSearch" type="search" placeholder="Cari nama command atau plugin…" autocomplete="off">'+
                '<div class="cc-drop-list" id="ccDropList"></div>'+
              '</div>'+
            '</div>'+
          '</div>'+
          '<div class="cc-step">'+
            '<label class="cc-step-h" for="ccN"><i class="cc-num">2</i>Tulis nama baru</label>'+
            '<div class="cc-inp-wrap" id="ccWrap"><span class="cc-pfx" aria-hidden="true">'+esc(pfx)+'</span><input id="ccN" maxlength="20" placeholder="misal: stiker" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></div>'+
            '<div class="cc-meta"><span id="ccErr">Huruf kecil, angka, atau _ (tanpa spasi)</span><span class="mono" id="ccCnt">0/20</span></div>'+
          '</div>'+
          '<div class="cc-step">'+
            '<span class="cc-step-h"><i class="cc-num">3</i>Pilih cara kerja</span>'+
            '<div class="cc-modes" role="group" aria-label="Cara kerja custom command">'+
              '<button type="button" class="cc-mode on" data-cc="mode" data-m="alias" aria-pressed="true"><b>Tambah Alias</b><small>Command asli tetap bisa dipakai</small></button>'+
              '<button type="button" class="cc-mode" data-cc="mode" data-m="replace" aria-pressed="false"><b>Ganti Nama</b><small>Command asli dinonaktifkan</small></button>'+
            '</div>'+
          '</div>'+
          '<div class="cc-prev" id="ccPrev" aria-live="polite"></div>'+
          '<div class="cc-act">'+
            '<button type="button" class="btn" id="ccSave" data-cc="save" disabled>Simpan custom command</button>'+
            '<button type="button" class="btn alt" id="ccCancel" data-cc="cancel" hidden>Batal</button>'+
          '</div>'+
        '</div></div>'+
        '<div class="card">'+
          '<div class="cc-head"><h2>Aktif di bot ini</h2><div class="cc-quota"><span class="mono" style="font-size:12.5px;color:var(--ink)">'+used+'/'+max+'</span><span class="cc-qbar" aria-hidden="true"><i style="width:'+pct+'%"></i></span></div></div>'+
          (used>4?'<input class="inp" id="ccListQ" type="search" placeholder="Cari custom command…" style="margin-top:10px" autocomplete="off">':'')+
          '<div id="ccList"></div>'+
        '</div>'+
      '</div>';
    ccRenderPicker();ccRenderList();ccSyncUI();
  }
  if(!force&&A.custom){paint(A.custom);return}
  box.innerHTML='<p class="skel">Memuat daftar command…</p>';
  api.customCmds(CUR.id).then(function(r){
    A.custom=r;paint(r);
  }).catch(function(e){if(A===APP)box.innerHTML='<div class="card empty"><h3>Gagal memuat command</h3><p>'+esc(e.message)+'</p><button type="button" class="btn sm" data-cc="retry">Coba lagi</button></div>'});
}
$('app').addEventListener('input',function(e){
  if(e.target.id==='ccN'){
    var clean=ccSanitize(e.target.value);
    if(e.target.value!==clean&&/^[!.#/$]/.test(e.target.value))e.target.value=clean;
    ccSyncUI();
  }else if(e.target.id==='ccSearch'){CC.q=e.target.value;ccRenderPicker()}
  else if(e.target.id==='ccListQ'){CC.listQ=e.target.value;ccRenderList()}
});
$('app').addEventListener('keydown',function(e){
  if(e.target.id==='ccN'&&e.key==='Enter'){e.preventDefault();var s=$('ccSave');if(s&&!s.disabled)s.click()}
  else if(e.key==='Escape'&&CC.open){CC.open=false;var d=$('ccDrop'),btn=$('ccPickBtn');if(d)d.hidden=true;if(btn){btn.setAttribute('aria-expanded','false');btn.focus()}}
});
$('app').addEventListener('click',function(e){
  var b=e.target.closest('[data-cc]');if(!b)return;
  var act=b.dataset.cc,A=APP;
  if(act==='retry'){renderCustom();return}
  if(act==='toggle'){
    CC.open=!CC.open;
    var d=$('ccDrop');if(d)d.hidden=!CC.open;
    b.setAttribute('aria-expanded',CC.open);
    if(CC.open&&$('ccSearch')){$('ccSearch').focus()}
    return;
  }
  if(act==='pick'){
    CC.target=b.dataset.cmd;CC.plugin=b.dataset.plg;CC.open=false;
    if($('ccDrop'))$('ccDrop').hidden=true;
    if($('ccPickBtn'))$('ccPickBtn').setAttribute('aria-expanded','false');
    ccRenderPicker();ccSyncUI();
    if($('ccN'))$('ccN').focus();
    return;
  }
  if(act==='mode'){CC.replace=b.dataset.m==='replace';ccSyncUI();return}
  if(act==='cancel'){
    CC.editing=null;CC.replace=false;if($('ccN'))$('ccN').value='';
    ccSyncUI();return;
  }
  if(act==='edit'){
    var item=(CC.data&&CC.data.custom||[]).filter(function(x){return x.name===b.dataset.n})[0];
    if(!item)return;
    CC.editing=item.name;CC.target=item.target;CC.plugin=ccFindPlugin(item.target);CC.replace=!!item.replace;
    if($('ccN'))$('ccN').value=item.name;
    ccRenderPicker();ccSyncUI();
    var card=$('ccTitle');if(card)card.scrollIntoView({behavior:'smooth',block:'nearest'});
    if($('ccN'))$('ccN').focus();
    return;
  }
  if(act==='ask'){var row=b.closest('.cc-item');if(row)row.classList.add('asking');return}
  if(act==='no'){var row2=b.closest('.cc-item');if(row2)row2.classList.remove('asking');return}
  if(act==='save'){
    var name=ccSanitize($('ccN').value),err=ccValidate(name);
    if(!name||err){toast(err||'Isi nama command dulu');return}
    b.setAttribute('aria-busy','true');
    var old=CC.editing;
    var p=api.setCustom(CUR.id,{name:name,target:CC.target,replace:CC.replace});
    if(old&&old!==name)p=p.then(function(){return api.delCustom(CUR.id,old)});
    p.then(function(){A.custom=null;toast(old?'Custom command diperbarui':'Custom command ditambahkan');if(A===APP)renderCustom(true)})
      .catch(function(err2){b.removeAttribute('aria-busy');toast(err2.message)});
    return;
  }
  if(act==='del'){
    b.setAttribute('aria-busy','true');
    api.delCustom(CUR.id,b.dataset.n).then(function(){A.custom=null;toast('Custom command dihapus');if(A===APP)renderCustom(true)})
      .catch(function(err3){b.removeAttribute('aria-busy');toast(err3.message)});
  }
});

/* 5. Premium */
function renderPremium(){
  var b=CUR;
  $('ab-premium').innerHTML='<div class="card"><p class="label">Paket bot ini</p><h2 style="font-size:26px;margin:4px 0 14px">'+esc(PLAN[b.plan]||'Gratis')+'</h2><dl class="kv">'+row('Masa aktif',esc(activeText(b)))+row('Server',b.shard?'Shard '+pad(b.shard):'—')+'</dl></div>'+
    '<div class="switch" style="margin-top:26px"><button type="button" class="apsw active" data-plans="jadibot" aria-pressed="true">Jadibot (Pro, VIP, VVIP)</button><button type="button" class="apsw" data-plans="premium" aria-pressed="false">Premium (Pribadi)</button></div>'+
    '<div class="plans" id="aplans"></div><p class="foot-note">Jadibot Pro dibeli langsung dari sini untuk bot ini. VIP/VVIP dan Premium diproses lewat command bot WhatsApp.</p>';
  showPlans('jadibot','aplans','.apsw');
}

/* 6. Pengaturan */
/* ===== Template Bot Siap Pakai ===== */
var BOT_TEMPLATES={
  classic:[
    {id:'classic_starter',name:'Pemula & Santai',badge:'Rekomendasi',
     desc:'Cocok buat grup tongkrongan — stiker, menu, AI, sapaan otomatis, dan AFK langsung aktif.',
     tags:['Menu','Stiker','Brat','Welcome','AFK','AI'],
     keys:['menu','ping','info','sticker','brat','welcome','goodbye','afk','ai']},
    {id:'classic_guard',name:'Grup Aman & Rapi',badge:'Moderasi',
     desc:'Fokus jaga grup tetap tertib dengan anti-link, anti-spam, moderator, dan tagall.',
     tags:['Anti-Link','Anti-Spam','Moderator','Welcome','Tagall'],
     keys:['menu','ping','info','welcome','goodbye','antilink','antispam','moderator','tagall','afk']},
    {id:'classic_fun',name:'Hiburan & Downloader',badge:'Lengkap',
     desc:'Biar grup makin seru: download TikTok/YT/Pinterest, game, quotes, dan leaderboard.',
     tags:['TikTok / YT','Pinterest','Stiker','AI','Fun','Leaderboard'],
     keys:['menu','ping','info','sticker','brat','ai','pinterest','tiktok','ytdl','fun','quotes','leaderboard','level','rank']}
  ],
  store:[
    {id:'store_ready',name:'Toko Siap Jualan',badge:'Rekomendasi',
     desc:'Semua perintah toko aktif, QRIS menyala, dan notifikasi grup aktif supaya pelanggan cepat dilayani.',
     tags:['Semua Cmd Toko','QRIS Aktif','Notif Grup'],
     store:{disabledCmds:[],qrisEnabled:true,groupNotifyEnabled:true}},
    {id:'store_simple',name:'Toko Simpel & Tenang',badge:'Minimalis',
     desc:'Fokus katalog & pembayaran QRIS saja tanpa notifikasi keluar-masuk grup.',
     tags:['Semua Cmd Toko','QRIS Aktif','Tanpa Notif Grup'],
     store:{disabledCmds:[],qrisEnabled:true,groupNotifyEnabled:false}}
  ]
};
function getAppliedTpl(id){try{return localStorage.getItem('nh_tpl_'+(id||''))||''}catch(e){return ''}}
function setAppliedTpl(id,tid){try{if(tid)localStorage.setItem('nh_tpl_'+(id||''),tid);else localStorage.removeItem('nh_tpl_'+(id||''))}catch(e){}}
function templatesCardHtml(b){
  var store=isStoreBot(b),list=store?BOT_TEMPLATES.store:BOT_TEMPLATES.classic;
  var applied=getAppliedTpl(b.id),conn=b.status==='connected';
  return '<div class="card" id="tplCard" style="margin-bottom:16px">'+
    '<div class="sec-h"><div><h2>Template Bot Siap Pakai</h2><p class="hint" style="margin-top:4px">Bingung mulai atur fitur dari mana? Pilih satu template di bawah — langsung diatur otomatis sekali klik.</p></div></div>'+
    (!conn?'<p class="hint" style="margin-top:10px">Tautkan WhatsApp terlebih dahulu agar template bisa langsung diterapkan ke bot.</p>':'')+
    '<div class="tpl-grid">'+list.map(function(t){
      var isOn=applied===t.id;
      return '<div class="tpl-item'+(isOn?' is-on':'')+'">'+
        '<div class="tpl-top"><b>'+esc(t.name)+'</b><span class="tg'+(isOn||t.badge==='Rekomendasi'?' pr':'')+'">'+(isOn?'Terpasang ✓':esc(t.badge))+'</span></div>'+
        '<p class="tpl-desc">'+esc(t.desc)+'</p>'+
        '<div class="tags">'+t.tags.map(function(x){return '<span class="tg">'+esc(x)+'</span>'}).join('')+'</div>'+
        '<div class="tpl-foot"><button type="button" class="btn '+(isOn?'alt ':'')+'sm" data-tpl="'+esc(t.id)+'"'+(conn?'':' disabled')+'>'+(isOn?'Terapkan ulang':'Pakai template ini')+'</button></div>'+
      '</div>';
    }).join('')+'</div></div>';
}
function applyBotTemplate(tplId,btn){
  if(!CUR||CUR.status!=='connected')return;
  var store=isStoreBot(CUR),list=store?BOT_TEMPLATES.store:BOT_TEMPLATES.classic;
  var tpl=list.filter(function(x){return x.id===tplId})[0];
  if(!tpl)return;
  btn.disabled=true;btn.setAttribute('aria-busy','true');
  var done=function(){
    setAppliedTpl(CUR.id,tpl.id);
    toast('Template "'+tpl.name+'" berhasil diterapkan!');
    renderSettings();
    guidePraise('Wihhh mantap banget!! Template "'+tpl.name+'" udah terpasang rapi, kamu jago deh~');
  };
  if(store){
    api.setStoreSettings(CUR.id,tpl.store).then(function(){
      APP.store=null;APP.storeScope=null;done();
    }).catch(function(err){btn.disabled=false;btn.removeAttribute('aria-busy');toast(err.message)});
    return;
  }
  var runClassic=function(){
    var allPool=PLUGINS.concat(COMMANDS.filter(function(x){return !x.parent}));
    var avail={};allPool.forEach(function(x){avail[x.key]=true});
    var keys=tpl.keys.filter(function(k){return avail[k]});
    if(!keys.length)keys=tpl.keys.slice();
    api.setPluginsBulk(CUR.id,GLOBAL_GID,true,keys).then(function(){
      APP.plug={};done();
    }).catch(function(err){btn.disabled=false;btn.removeAttribute('aria-busy');toast(err.message)});
  };
  if(!CATALOG_LOADED){loadCatalog(false).then(runClassic).catch(runClassic)}
  else runClassic();
}

/* ===== Panduan Interaktif Neyra (Animated Walking Mascot + Draggable Compact Bubble) ===== */
var CG={
  choice:'',min:false,praise:null,praiseT:null,mood:'playful',
  lastTarget:null,curTargetEl:null,raf:0,formStep:0,pos:null,
  userPinned:false,dragReopenT:null,walkDelayT:null,walkT:null,arriveT:null,
  mounted:false,robotHost:null,bubbleEl:null,emoteEl:null,mountRetryT:null
};
try{
  CG.choice=localStorage.getItem('nh_cg_choice')||'';
  CG.min=localStorage.getItem('nh_cg_min')==='1';
  var sp=localStorage.getItem('nh_cg_pos');
  if(sp){
    var parsed=JSON.parse(sp);
    if(parsed&&Number.isFinite(parsed.x)&&Number.isFinite(parsed.y))CG.pos={x:parsed.x,y:parsed.y};
  }
}catch(e){}
function cgSave(){
  try{
    if(CG.choice)localStorage.setItem('nh_cg_choice',CG.choice);
    else localStorage.removeItem('nh_cg_choice');
    localStorage.setItem('nh_cg_min',CG.min?'1':'0');
    if(CG.pos&&Number.isFinite(CG.pos.x)&&Number.isFinite(CG.pos.y)){
      localStorage.setItem('nh_cg_pos',JSON.stringify({x:Math.round(CG.pos.x),y:Math.round(CG.pos.y)}));
    }
  }catch(e){}
}
function cgVp(){
  var vv=window.visualViewport;
  var vw=(vv&&Number.isFinite(vv.width)&&vv.width>0)?vv.width:(window.innerWidth||document.documentElement.clientWidth||360);
  var vh=(vv&&Number.isFinite(vv.height)&&vv.height>0)?vv.height:(window.innerHeight||document.documentElement.clientHeight||640);
  var ox=(vv&&Number.isFinite(vv.offsetLeft))?vv.offsetLeft:0;
  var oy=(vv&&Number.isFinite(vv.offsetTop))?vv.offsetTop:0;
  return {w:vw,h:vh,ox:ox,oy:oy};
}
function cgStopWalk(){
  clearTimeout(CG.walkDelayT);clearTimeout(CG.walkT);clearTimeout(CG.arriveT);
  var el=$('cuteGuide');
  if(el)el.classList.remove('is-walking','walk-l','is-arrived');
}
function cgClearSpot(){
  CG.curTargetEl=null;
  var ring=$('cgRing');if(ring)ring.hidden=true;
}
function cgEnsureDom(){
  var el=$('cuteGuide');if(!el)return null;
  if(CG.mounted&&CG.robotHost&&CG.robotHost.isConnected&&CG.bubbleEl&&CG.bubbleEl.isConnected){
    return el;
  }
  el.innerHTML=
    '<div class="cg-handle" id="cgHandle" role="button" tabindex="0" title="Geser untuk memindahkan · Klik untuk buka/tutup chat" aria-label="Maskot panduan Neyra">'+
      '<span class="cg-emote" id="cgEmote" aria-hidden="true"></span>'+
      '<div class="cg-bot" id="cgBotHost" data-robot data-mode="playful" data-size="42" data-active="true" data-float="false" data-label="Maskot Neyra"></div>'+
      '<span class="cg-steps" aria-hidden="true"><i></i><i></i><i></i></span>'+
    '</div>'+
    '<div class="cg-bubble" id="cgBubble"></div>';
  CG.robotHost=$('cgBotHost');
  CG.bubbleEl=$('cgBubble');
  CG.emoteEl=$('cgEmote');
  CG.mounted=true;
  cgMountRobot();
  return el;
}
function cgMountRobot(){
  var host=CG.robotHost;if(!host||!host.isConnected)return;
  if(window.RobotMascot&&window.RobotMascot.mount){
    if(!host._rb)window.RobotMascot.mount(host);
    clearTimeout(CG.mountRetryT);
  }else{
    clearTimeout(CG.mountRetryT);
    CG.mountRetryT=setTimeout(cgMountRobot,120);
  }
}
function cgSetMood(mode){
  var m=mode==='cheer'?'bounce':'playful';
  var host=CG.robotHost;if(!host||!host.isConnected)return;
  host.setAttribute('data-mode',m);
  if(host._rb&&host._rb.setMode){
    if(host._rb.mode!==m)host._rb.setMode(m,true);
  }else{
    cgMountRobot();
  }
}
function cgDefaultPos(){
  var vp=cgVp();
  if(vp.w<=640)return {x:vp.ox+vp.w-60,y:vp.oy+70};
  return {x:vp.ox+vp.w-70,y:vp.oy+vp.h-(MODE==='bot'?86:168)};
}
function cgClampPos(x,y){
  var vp=cgVp(),def=cgDefaultPos();
  if(!Number.isFinite(x))x=def.x;
  if(!Number.isFinite(y))y=def.y;
  var typing=document.body.classList.contains('typing');
  var minX=vp.ox+8,maxX=Math.max(minX,vp.ox+vp.w-58);
  var minY=vp.oy+(MODE==='bot'?66:64);
  var botReserve=(MODE==='bot'||typing)?60:(vp.w<=640?136:154);
  var maxY=Math.max(minY,vp.oy+vp.h-botReserve);
  return {
    x:Math.round(Math.max(minX,Math.min(maxX,x))),
    y:Math.round(Math.max(minY,Math.min(maxY,y)))
  };
}
function cgSpotAnchor(targetEl){
  if(!targetEl||!targetEl.isConnected)return null;
  var r=targetEl.getBoundingClientRect();
  if(!r.width&&!r.height)return null;
  var vp=cgVp();
  // If target is scrolled completely outside viewport, keep current safe position
  if(r.bottom<vp.oy+48||r.top>vp.oy+vp.h-40)return null;
  var x,y;
  if(vp.w<=640){
    x=vp.ox+vp.w-60;
    y=r.top-58;
    if(y<vp.oy+66)y=r.bottom+12;
    if(y>vp.oy+vp.h-(MODE==='bot'?72:146))y=vp.oy+70;
  }else{
    if(r.right+70<vp.ox+vp.w)x=r.right+16;
    else if(r.left-70>vp.ox+8)x=r.left-66;
    else x=r.right-48;
    y=r.top-8;
  }
  return cgClampPos(x,y);
}
function cgApplyPos(posObj){
  var el=$('cuteGuide');if(!el||el.hidden)return null;
  var vp=cgVp(),base=posObj||CG.pos||cgDefaultPos();
  var p=cgClampPos(base.x,base.y);
  el.style.left=p.x+'px';
  el.style.top=p.y+'px';
  var relX=p.x-vp.ox,relY=p.y-vp.oy;
  var flipL=relX>(vp.w-50)*0.48;
  var flipU=relY>vp.h*0.64;
  el.classList.toggle('flip-l',flipL);
  el.classList.toggle('flip-u',flipU);
  // Compute exact available horizontal space so bubble NEVER clips off mobile viewport
  var avail=flipL?(relX-18):(vp.w-(relX+50)-18);
  var maxW=Math.round(Math.max(144,Math.min(vp.w<=640?214:236,avail)));
  el.style.setProperty('--cg-bw',maxW+'px');
  return p;
}
function cgWalkTo(targetEl){
  var el=$('cuteGuide');
  if(!el||el.hidden||!targetEl||!targetEl.isConnected||CG.userPinned||CG.min)return;
  if(el.classList.contains('is-dragging')||document.body.classList.contains('side-open')||document.body.classList.contains('typing'))return;
  var dest=cgSpotAnchor(targetEl);if(!dest)return;
  var curR=el.getBoundingClientRect();
  var dist=Math.hypot(dest.x-curR.left,dest.y-curR.top);
  var reduce=matchMedia('(prefers-reduced-motion:reduce)').matches;
  if(dist<18||reduce){CG.pos=cgApplyPos(dest);return}
  cgStopWalk();
  el.classList.toggle('walk-l',dest.x<curR.left);
  el.classList.add('is-walking');
  requestAnimationFrame(function(){
    if(el.hidden)return;
    CG.pos=cgApplyPos(dest);
  });
  CG.walkT=setTimeout(function(){
    el.classList.remove('is-walking','walk-l');
    if(!el.hidden){
      el.classList.add('is-arrived');
      CG.arriveT=setTimeout(function(){el.classList.remove('is-arrived')},850);
    }
  },680);
}
function cgUpdateRing(targetEl){
  var ring=$('cgRing');if(!ring)return;
  var dlgEl=$('dlg');
  if(!targetEl||!targetEl.isConnected||CG.min||CG.choice!=='yes'||document.body.classList.contains('side-open')||(dlgEl&&dlgEl.open)){
    ring.hidden=true;return;
  }
  var r=targetEl.getBoundingClientRect();
  if(!r.width&&!r.height){ring.hidden=true;return}
  var vp=cgVp();
  // Hide spotlight cleanly if target is scrolled outside visible viewport
  if(r.bottom<vp.oy+44||r.top>vp.oy+vp.h-24){ring.hidden=true;return}
  var padX=10,padY=8;
  var left=Math.max(4,r.left-padX);
  var top=Math.max(4,r.top-padY);
  var width=Math.min(vp.w-left-4,r.width+padX*2);
  var height=r.height+padY*2;
  if(width<16||height<16){ring.hidden=true;return}
  ring.hidden=false;
  ring.style.left=Math.round(left)+'px';
  ring.style.top=Math.round(top)+'px';
  ring.style.width=Math.round(width)+'px';
  ring.style.height=Math.round(height)+'px';
}
function cgScrollIfNeeded(targetEl){
  if(!targetEl||!targetEl.isConnected||document.body.classList.contains('typing'))return;
  var r=targetEl.getBoundingClientRect(),vp=cgVp();
  var topSafe=vp.oy+88,botSafe=vp.oy+vp.h-116;
  if(r.top<topSafe||r.bottom>botSafe){
    try{targetEl.scrollIntoView({behavior:'smooth',block:'center',inline:'nearest'})}catch(e){}
  }
}
function guidePraise(msg,mood){
  if(CG.choice!=='yes')return;
  CG.praise=msg;CG.mood=mood||'cheer';CG.min=false;cgSave();
  clearTimeout(CG.praiseT);
  renderGuide();
  CG.praiseT=setTimeout(function(){CG.praise=null;CG.mood='playful';renderGuide()},5200);
}
function replayGuide(){
  CG.choice='yes';CG.min=false;CG.lastTarget=null;CG.formStep=0;CG.userPinned=false;cgSave();
  if(CUR){setOnbFlag('hide',CUR.id,false);if(APP.page==='profil')renderProfil()}
  guidePraise('Haii~ Neyra balik lagi! Yuk kita mulai pelan-pelan ya~','cheer');
}
function guideContext(){
  if(!CG.choice){
    return {show:true,ask:true,mood:'cheer',
      msg:'Haii~ Aku Neyra! Mau aku pandu cara pakai bot-nya?',
      acts:[
        {lbl:'Mau!',cls:'btn sm',act:'cg_accept'},
        {lbl:'Lewati',cls:'btn alt sm',act:'cg_decline'}
      ]};
  }
  if(CG.choice!=='yes')return {show:false};
  if(CG.praise){
    return {show:true,mood:CG.mood,cheer:true,msg:CG.praise,acts:[]};
  }
  if(MODE==='bot'&&CUR){
    var b=CUR,conn=b.status==='connected';
    var groups=Array.isArray(APP.groups)?APP.groups:null;
    var hasG=!!(groups&&groups.length);
    var anyOn=!!(groups&&groups.some(function(g){return g.enabled}));
    var hasTpl=!!getAppliedTpl(b.id);
    var tested=getOnbFlag('test',b.id);
    var pg=APP.page||'profil';
    if(!conn){
      return {show:true,mood:'playful',
        target:pg==='profil'?(b.status==='pending'?'[data-ap="link"]':'[data-ap="repair"]'):null,
        msg:'Tautkan WhatsApp dulu ya biar bot-nya aktif~',
        acts:[{lbl:b.status==='pending'?'Lihat kode/QR':'Pairing ulang',cls:'btn sm',act:b.status==='pending'?'cg_link':'cg_repair'}]};
    }
    if(groups===null){
      return {show:true,mood:'playful',
        msg:'Lagi cek daftar grup kamu sebentar ya~',
        acts:[]};
    }
    if(!hasG){
      return {show:true,mood:'playful',
        target:pg==='profil'?'[data-ap="refresh"]':null,
        msg:'Masukin bot ke grup WA, lalu klik Perbarui ya~',
        acts:[{lbl:'Perbarui',cls:'btn sm',act:'cg_refresh'}]};
    }
    if(!anyOn){
      return {show:true,mood:'cheer',
        target:pg==='profil'?'#groupList':null,
        msg:'Yeay udah masuk grup! Nyalain sakelarnya biar bot balas~',
        acts:[{lbl:'Nyalain semua',cls:'btn sm',act:'cg_gall_on'}]};
    }
    if(!hasTpl){
      if(pg==='pengaturan'){
        return {show:true,mood:'cheer',
          target:'#tplCard',
          msg:'Pilih 1 template di sini, langsung beres sekali klik~',
          acts:[{lbl:'Nanti',cls:'btn alt sm',act:'cg_min'}]};
      }
      return {show:true,mood:'cheer',
        target:'#quickPauseBtn',
        msg:'Keren!! Ini tombol jeda respon. Lanjut pilih Template yuk~',
        acts:[{lbl:'Template',cls:'btn sm',act:'cg_tpl'},{lbl:'Nanti',cls:'btn alt sm',act:'cg_min'}]};
    }
    if(!tested){
      var ex=PFX()+'menu';
      return {show:true,mood:'playful',
        target:pg==='profil'?'#onbCard':null,
        msg:'Coba ketik <code>'+esc(ex)+'</code> di grup WA kamu ya~',
        acts:[{lbl:'Salin',cls:'btn alt sm',copy:ex},{lbl:'Udah!',cls:'btn sm',act:'cg_tested'}]};
    }
    // Contextual tip on other bot pages or after all steps done so mascot never vanishes unexpectedly
    var pageTips={
      plugins:'Atur fitur otomatis (Welcome, AFK, Moderator) di sini ya~',
      commands:'Pilih perintah yang boleh dipakai anggota grup di sini~',
      custom:'Bikin nama perintah singkat / alias sendiri di sini~',
      ai:'Atur karakter & gaya ngobrol AI bot kamu di sini~',
      leaderboard:'Lihat peringkat anggota paling aktif di grup kamu~',
      catalog:'Tambah atau edit produk toko kamu di sini ya~',
      payment:'Atur QRIS dan metode pembayaran toko di sini~',
      storecfg:'Atur notif order, Anti-PM, dan keamanan toko di sini~',
      storecmds:'Nyalakan atau matikan perintah khusus toko di sini~',
      console:'Pantau aktivitas & pesan masuk bot secara langsung di sini~',
      premium:'Upgrade paket server biar bot makin ngebut di sini~',
      pengaturan:'Ubah template, nama, prefix, atau owner bot di sini~'
    };
    return {show:true,mood:'playful',softMin:true,
      msg:pageTips[pg]||'Semua langkah awal beres! Tap aku kalau butuh bantuan~',
      acts:[{lbl:'Sembunyikan',cls:'btn alt sm',act:'cg_min'}]};
  }
  if(cur===1){
    if(!$('link').hidden){
      if(linkBot&&linkBot.status==='connected'){
        return {show:true,mood:'cheer',cheer:true,
          target:'#linkOpenBot',
          msg:'HOREE nyambung!! Keren banget~ Yuk buka dashboard!',
          acts:[]};
      }
      return {show:true,mood:'playful',
        target:$('pairCodeBox')?'#pairCodeBox':'#qrBox',
        msg:'Yeay bot jadi! Masukin kode / scan QR di WhatsApp ya~',
        acts:[]};
    }
    if(CG.formStep<=0){
      return {show:true,mood:'playful',
        target:'#f-name',
        msg:'Pilih mode di atas, lalu isi nama bot yang lucu ya~',
        acts:[{lbl:'Lanjut →',cls:'btn sm',act:'cg_fnext'}]};
    }
    if(CG.formStep===1){
      var isQr=method()==='qr';
      return {show:true,mood:'cheer',
        target:isQr?'#f-owner':'#f-number',
        msg:isQr?'Namanya keren! Isi nomor owner di sini ya~':'Namanya keren! Isi nomor WA bot di sini (tanpa 0)~',
        acts:[{lbl:'←',cls:'btn alt sm',act:'cg_fprev'},{lbl:'Lanjut →',cls:'btn sm',act:'cg_fnext'}]};
    }
    return {show:true,mood:'cheer',
      target:'#submitBtn',
      msg:'Sip udah rapi semua! Klik Buat bot sekarang ya~',
      acts:[{lbl:'←',cls:'btn alt sm',act:'cg_fprev'}]};
  }
  if(cur===0){
    if(!BOTS_LOADED){
      return {show:true,mood:'playful',
        msg:'Lagi muat daftar bot kamu sebentar ya~',
        acts:[]};
    }
    if(!BOTS.length){
      return {show:true,mood:'playful',
        target:'[data-goto="1"]',
        msg:'Yuk bikin bot pertamamu, gampang banget kok~',
        acts:[{lbl:'Buat bot',cls:'btn sm',act:'cg_goto_create'}]};
    }
    return {show:true,mood:'playful',
      target:'#bots .bot [data-act="open"]',
      msg:'Klik Kelola bot ini buat atur grup & template-nya~',
      acts:[{lbl:'Tutup',cls:'btn alt sm',act:'cg_min'}]};
  }
  if(cur===2){
    return {show:true,mood:'playful',softMin:true,
      msg:'Di sini kamu bisa lihat paket Jadibot Pro atau Premium~',
      acts:[{lbl:'Tutup',cls:'btn alt sm',act:'cg_min'}]};
  }
  if(cur===3){
    return {show:true,mood:'playful',softMin:true,
      msg:'Atur profil akunmu atau ulangi panduan kapan saja di sini~',
      acts:[{lbl:'Tutup',cls:'btn alt sm',act:'cg_min'}]};
  }
  return {show:false};
}
function renderGuide(){
  var el=cgEnsureDom();if(!el)return;
  var ctx=guideContext();
  if(!ctx||!ctx.show){
    cgStopWalk();
    el.hidden=true;
    cgClearSpot();
    CG.lastTarget=null;
    return;
  }
  var wasHidden=el.hidden;
  el.hidden=false;
  var isMin=CG.min&&!ctx.ask;
  el.classList.toggle('is-min',isMin);
  el.classList.toggle('is-cheer',!!ctx.cheer);
  cgSetMood(ctx.mood);
  if(CG.emoteEl)CG.emoteEl.textContent=ctx.cheer?'✦':'';

  var targetEl=null,targetChanged=false;
  if(ctx.target&&!isMin&&!ctx.ask){
    try{targetEl=document.querySelector(ctx.target)}catch(e){}
    if(targetEl&&targetEl.isConnected&&targetEl.offsetParent!==null){
      CG.curTargetEl=targetEl;
      if(CG.lastTarget!==ctx.target){
        CG.lastTarget=ctx.target;
        targetChanged=true;
        CG.userPinned=false;
        cgScrollIfNeeded(targetEl);
      }
    }else{targetEl=null;CG.curTargetEl=null;CG.lastTarget=null}
  }else{
    CG.curTargetEl=null;
    if(!ctx.target)CG.lastTarget=null;
  }
  cgUpdateRing(targetEl);

  var actsHtml=(ctx.acts&&ctx.acts.length)?'<div class="cg-acts">'+ctx.acts.map(function(a){
    if(a.copy)return '<button type="button" class="'+a.cls+'" data-copy="'+esc(a.copy)+'">'+esc(a.lbl)+'</button>';
    return '<button type="button" class="'+a.cls+'" data-cg="'+esc(a.act)+'">'+esc(a.lbl)+'</button>';
  }).join('')+'</div>':'';
  var closeBtn=ctx.ask?'':'<button type="button" class="cg-x" data-cg="decline" title="Tutup panduan" aria-label="Tutup panduan">&times;</button>';
  if(CG.bubbleEl){
    CG.bubbleEl.innerHTML=closeBtn+'<p class="cg-msg">'+ctx.msg+'</p>'+actsHtml;
  }
  if(wasHidden||!CG.pos)CG.pos=cgApplyPos();
  if(targetEl&&targetChanged){
    clearTimeout(CG.walkDelayT);
    CG.walkDelayT=setTimeout(function(){
      cgUpdateRing(targetEl);
      cgWalkTo(targetEl);
    },260);
  }else{
    CG.pos=cgApplyPos()||CG.pos;
    requestAnimationFrame(function(){cgUpdateRing(CG.curTargetEl)});
  }
}
function cgReposition(){
  if(CG.raf)return;
  CG.raf=requestAnimationFrame(function(){
    CG.raf=0;
    var el=$('cuteGuide');if(!el||el.hidden)return;
    if(CG.curTargetEl&&!CG.curTargetEl.isConnected&&CG.lastTarget){
      try{CG.curTargetEl=document.querySelector(CG.lastTarget)}catch(e){CG.curTargetEl=null}
    }
    if(CG.curTargetEl&&CG.curTargetEl.isConnected){
      cgUpdateRing(CG.curTargetEl);
      if(!CG.userPinned&&!el.classList.contains('is-dragging')&&!el.classList.contains('is-walking')&&!document.body.classList.contains('typing')){
        var dest=cgSpotAnchor(CG.curTargetEl);
        if(dest){CG.pos=cgApplyPos(dest);return}
      }
    }else{
      cgUpdateRing(null);
    }
    CG.pos=cgApplyPos()||CG.pos;
  });
}
window.addEventListener('scroll',cgReposition,{passive:true});
window.addEventListener('resize',cgReposition,{passive:true});
window.addEventListener('orientationchange',function(){setTimeout(cgReposition,180)},{passive:true});
if(window.visualViewport){
  window.visualViewport.addEventListener('resize',cgReposition,{passive:true});
  window.visualViewport.addEventListener('scroll',cgReposition,{passive:true});
}
document.addEventListener('visibilitychange',function(){
  if(!document.hidden){
    var el=$('cuteGuide');
    if(el)el.classList.remove('is-walking','walk-l','is-dragging','is-arrived');
    cgReposition();
  }
});

// Pointer drag & tap handler for #cuteGuide mascot
(function(){
  var el=$('cuteGuide');if(!el)return;
  var dragging=false,moved=false,sx=0,sy=0,ox=0,oy=0,pid=null;
  el.addEventListener('pointerdown',function(e){
    var h=e.target.closest('#cgHandle');if(!h)return;
    cgStopWalk();
    dragging=true;moved=false;pid=e.pointerId;
    sx=e.clientX;sy=e.clientY;
    var r=el.getBoundingClientRect();ox=r.left;oy=r.top;
    try{h.setPointerCapture(pid)}catch(err){}
  });
  el.addEventListener('pointermove',function(e){
    if(!dragging||e.pointerId!==pid)return;
    var dx=e.clientX-sx,dy=e.clientY-sy;
    if(!moved&&Math.hypot(dx,dy)>5){
      moved=true;
      CG.userPinned=true;
      clearTimeout(CG.dragReopenT);
      el.classList.add('is-dragging');
    }
    if(!moved)return;
    var p=cgClampPos(ox+dx,oy+dy);
    el.style.left=p.x+'px';
    el.style.top=p.y+'px';
    CG.pos=p;
  });
  function endDrag(e,cancelled){
    if(!dragging||(e&&e.pointerId!==pid))return;
    dragging=false;pid=null;
    if(cancelled){
      clearTimeout(CG.dragReopenT);
      el.classList.remove('is-dragging');
      CG.pos=cgApplyPos()||CG.pos;
      return;
    }
    if(moved){
      // On narrow mobile, snap gently to left or right edge if dropped in middle so bubble never clips
      var vp=cgVp();
      if(vp.w<=640&&CG.pos){
        var mid=vp.ox+(vp.w-50)/2;
        if(CG.pos.x>vp.ox+70&&CG.pos.x<vp.ox+vp.w-120){
          CG.pos.x=(CG.pos.x<mid)?(vp.ox+10):(vp.ox+vp.w-60);
        }
      }
      CG.pos=cgApplyPos(CG.pos)||CG.pos;
      cgSave();
      CG.dragReopenT=setTimeout(function(){el.classList.remove('is-dragging')},200);
    }else{
      if(CG.choice==='yes'){CG.min=!CG.min;cgSave();renderGuide()}
    }
  }
  el.addEventListener('pointerup',function(e){endDrag(e,false)});
  el.addEventListener('pointercancel',function(e){endDrag(e,true)});
  el.addEventListener('keydown',function(e){
    if((e.key==='Enter'||e.key===' ')&&e.target.closest('#cgHandle')){
      e.preventDefault();
      if(CG.choice==='yes'){CG.min=!CG.min;cgSave();renderGuide()}
    }
  });
  el.addEventListener('click',function(e){
    var b=e.target.closest('[data-cg]');if(!b)return;
    var a=b.getAttribute('data-cg');
    if(a==='cg_accept'){CG.choice='yes';CG.min=false;CG.lastTarget=null;CG.formStep=0;CG.userPinned=false;cgSave();guidePraise('Yeay makasih!! Ikutin aku ya~','cheer')}
    else if(a==='cg_decline'||a==='decline'){CG.choice='no';CG.min=false;CG.praise=null;cgClearSpot();cgSave();renderGuide();toast('Tutorial dilewati — bisa diulang dari Profil atau Pengaturan')}
    else if(a==='min'||a==='cg_min'){CG.min=true;cgClearSpot();cgSave();renderGuide()}
    else if(a==='cg_goto_create'){CG.formStep=0;select(1)}
    else if(a==='cg_fnext'){
      if(CG.formStep<=0){
        var nm=$('fName')?$('fName').value.trim():'';
        if(nm.length<3){toast('Isi nama bot minimal 3 karakter dulu ya~');if($('fName'))$('fName').focus();return}
        CG.formStep=1;CG.lastTarget=null;renderGuide();
      }else if(CG.formStep===1){
        var isQr=method()==='qr';
        var ph=readPhoneSplit($(isQr?'fOwner':'fNumber'));
        if(!okPhone(ph)){toast('Pastikan nomor WhatsApp sudah lengkap dulu ya~');if($(isQr?'fOwner':'fNumber'))$(isQr?'fOwner':'fNumber').focus();return}
        CG.formStep=2;CG.lastTarget=null;renderGuide();
      }
    }else if(a==='cg_fprev'){
      CG.formStep=Math.max(0,CG.formStep-1);CG.lastTarget=null;renderGuide();
    }else if(a==='cg_link'&&CUR){var bb=CUR;closeBot();openLink(bb.id)}
    else if(a==='cg_repair'&&CUR){triggerRepair(CUR,'pairing',b)}
    else if(a==='cg_refresh'&&CUR){
      b.disabled=true;
      loadGroups(true).then(function(){
        toast(APP.gerr?'Gagal memperbarui daftar grup':'Daftar grup diperbarui');
        renderGuide();
      });
    }else if(a==='cg_gall_on'&&CUR){
      b.disabled=true;
      api.setAllGroups(CUR.id,true).then(function(){
        (APP.groups||[]).forEach(function(x){x.enabled=true});APP.edit=null;
        if(APP.page==='profil')renderProfil();
        guidePraise('Yeay semua grup aktif!! Keren banget kamu~');
      }).catch(function(err){b.disabled=false;toast(err.message)});
    }else if(a==='cg_tpl'&&CUR){
      openHash(CUR.id,'pengaturan');
      setTimeout(function(){renderGuide()},180);
    }else if(a==='cg_tested'&&CUR){
      setOnbFlag('test',CUR.id,true);
      if(APP.page==='profil')renderProfil();
      guidePraise('HOREE selesai!! Kamu cepet banget pahamnya~');
    }
  });
})();
if($('fName'))$('fName').addEventListener('blur',function(){
  if(cur===1&&CG.choice==='yes'&&CG.formStep===0&&$('fName').value.trim().length>=3){
    CG.formStep=1;CG.lastTarget=null;renderGuide();
  }
});
if($('fNumber'))$('fNumber').addEventListener('blur',function(){
  if(cur===1&&CG.choice==='yes'&&CG.formStep===1&&method()==='pairing'&&okPhone(readPhoneSplit($('fNumber')))){
    CG.formStep=2;CG.lastTarget=null;renderGuide();
  }
});
if($('fOwner'))$('fOwner').addEventListener('blur',function(){
  if(cur===1&&CG.choice==='yes'&&CG.formStep===1&&method()==='qr'&&okPhone(readPhoneSplit($('fOwner')))){
    CG.formStep=2;CG.lastTarget=null;renderGuide();
  }
});

function renderSettings(){
  var b=CUR;
  var curPrefixes=(Array.isArray(b.prefixes)?b.prefixes:[]).slice();
  var curOwners=botOwners(b).slice();
  var curMode=isStoreBot(b)?'store':'classic';
  $('ab-pengaturan').innerHTML=
    templatesCardHtml(b)+
    '<div class="card"><div class="sec-h"><div><h2>Pengaturan Bot</h2><p class="hint" style="margin-top:4px">Ubah nama bot, mode bot (Classic / Store), prefix, dan daftar nomor owner.</p></div>'+'<button type="button" class="btn alt sm" data-ap="cg_replay">Ulangi panduan</button>'+'</div>'+
    '<form id="botSetForm" class="stack" style="margin-top:16px" novalidate>'+
      '<div><label class="lab" for="setName">Nama bot</label><input class="inp" id="setName" maxlength="24" value="'+esc(b.name)+'"></div>'+
      '<div><span class="lab" id="setModeLab">Mode bot</span>'+
        '<div class="mode-grid" role="radiogroup" aria-labelledby="setModeLab">'+
          '<label class="mode-opt"><input type="radio" name="setMode" value="classic"'+(curMode==='classic'?' checked':'')+'>'+
            '<span class="mode-box"><span class="mode-top"><span>Classic</span><span class="mode-tag">Serbaguna</span></span>'+
            '<span class="mode-desc">Sticker, AFK, Moderator, Welcome Card, Registrasi, Leaderboard, dan Custom Command.</span></span></label>'+
          '<label class="mode-opt"><input type="radio" name="setMode" value="store"'+(curMode==='store'?' checked':'')+'>'+
            '<span class="mode-box"><span class="mode-top"><span>Store</span><span class="mode-tag">Toko / Jualan</span></span>'+
            '<span class="mode-desc">Katalog produk, auto-detail, Payment + QRIS, status order, Anti-PM, dan Self mode.</span></span></label>'+
        '</div>'+
        '<p class="hint">Mengubah mode <strong>tidak menghapus data apa pun</strong>. Semua produk, QRIS, metode bayar Store maupun pengaturan plugin &amp; grup Classic tetap tersimpan aman dan bisa diganti balik kapan saja.</p>'+
      '</div>'+
      '<div><span class="lab" id="setPrefLab">Prefix (opsional)</span>'+
        '<div class="chips" id="setChips"><input id="setPrefIn" aria-labelledby="setPrefLab" placeholder="Ketik lalu Enter, atau kosongkan" maxlength="5" autocapitalize="off" autocorrect="off" spellcheck="false"></div>'+
        '<p class="hint">Simbol di depan perintah (mis. <code>!menu</code> atau <code>.stiker</code>). Kosongkan jika ingin tanpa simbol awalan. Maksimal 5.</p>'+
      '</div>'+
      '<div><label class="lab" for="setOwnIn">Nomor owner (bisa lebih dari 1)</label>'+
        '<div class="owner-list" id="setOwnList"></div>'+
        '<div class="owner-add"><div class="phone-split"><div class="phone-cc-wrap"><span class="phone-plus" aria-hidden="true">+</span><input class="phone-cc-in" id="setOwnCc" type="tel" inputmode="numeric" maxlength="4" value="62" aria-label="Kode negara owner"></div><input class="inp" id="setOwnIn" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="20" placeholder="81234567890"></div><button type="button" class="btn alt sm" id="setOwnAdd">+ Tambah</button></div>'+
        '<p class="hint">Kode negara bisa diubah (default +62). Langsung ketik nomor tanpa angka 0 di awal.</p>'+
      '</div>'+
      '<div>'+
        '<label class="sw"><input type="checkbox" id="setPaused"'+(b.paused?' checked':'')+'><span class="sw-t"></span><span>Matikan respon bot sementara (Mode Senyap)</span></label>'+
        '<p class="hint" style="margin-top:6px">Bot tetap tertaut ke WhatsApp (tidak logout), tetapi tidak akan memicu command atau balasan otomatis apa pun sampai diaktifkan kembali.</p>'+
      '</div>'+
      '<div>'+
        '<label class="sw"><input type="checkbox" id="setAllowSelf"'+(b.allow_self?' checked':'')+'><span class="sw-t"></span><span>Izinkan nomor bot memakai command</span></label>'+
        '<p class="hint" style="margin-top:6px">Jika aktif, command yang dikirim langsung dari WhatsApp nomor bot sendiri tetap diproses (berlaku untuk mode Classic &amp; Store). Balasan otomatis bot tetap diabaikan agar tidak terjadi loop.</p>'+
      '</div>'+
      '<div class="row-act"><button type="submit" class="btn" id="setSaveBtn">Simpan pengaturan</button></div>'+
    '</form></div>'+
    '<div class="card dz" style="margin-top:16px"><h2>Hapus bot</h2><p>Bot dihapus dari akunmu dan sesi WhatsApp-nya diputus. Paket yang masih aktif tidak dapat di-refund.</p>'+
    (APP.delAsk?'<div class="row-act"><span style="align-self:center;font-weight:600;color:var(--ink)">Yakin hapus '+esc(b.name)+'?</span><button type="button" class="btn danger sm" data-ap="dyes">Ya, hapus</button><button type="button" class="btn alt sm" data-ap="dno">Batal</button></div>'
      :'<button type="button" class="btn danger sm" data-ap="dask">Hapus bot ini</button>')+'</div>';

  var sc=$('setChips'),spi=$('setPrefIn'),ol=$('setOwnList'),oi=$('setOwnIn');
  bindPhoneInput(oi);
  function drawSetPrefixes(){
    $$('.chip',sc).forEach(function(c){c.remove()});
    curPrefixes.forEach(function(p){
      var btn=document.createElement('button');btn.type='button';btn.className='chip';btn.setAttribute('data-sp',p);
      btn.setAttribute('aria-label','Hapus prefix '+p);btn.innerHTML=esc(p)+' <span aria-hidden="true">×</span>';
      sc.insertBefore(btn,spi);
    });
  }
  function addSetPref(raw){
    var v=String(raw||'').trim();if(!v)return true;
    if(v.length>5){toast('Prefix maksimal 5 karakter');return false}
    if(curPrefixes.indexOf(v)>-1)return true;
    if(curPrefixes.length>=5){toast('Maksimal 5 prefix');return false}
    curPrefixes.push(v);drawSetPrefixes();return true;
  }
  sc.addEventListener('click',function(e){
    var c=e.target.closest('.chip');
    if(c){curPrefixes=curPrefixes.filter(function(p){return p!==c.getAttribute('data-sp')});drawSetPrefixes();spi.focus()}
    else spi.focus();
  });
  spi.addEventListener('keydown',function(e){
    if(e.key==='Enter'||e.key===','){e.preventDefault();if(addSetPref(spi.value))spi.value=''}
    else if(e.key==='Backspace'&&!spi.value&&curPrefixes.length){curPrefixes.pop();drawSetPrefixes()}
  });
  spi.addEventListener('blur',function(){if(addSetPref(spi.value))spi.value=''});

  function drawSetOwners(){
    ol.innerHTML=curOwners.length?curOwners.map(function(num){
      return '<span class="owner-chip">'+esc(fmtPhone(num))+'<button type="button" data-ro="'+esc(num)+'" aria-label="Hapus owner '+esc(fmtPhone(num))+'">×</button></span>';
    }).join(''):'<p class="hint" style="margin:0">Belum ada nomor owner. Tambahkan minimal 1 nomor.</p>';
  }
  function addSetOwner(){
    var d=readPhoneSplit(oi);
    if(!okPhone(d)){toast('Nomor owner tidak valid. Pastikan kode negara & nomor benar.');oi.focus();return}
    if(curOwners.indexOf(d)>-1){toast('Nomor sudah ada di daftar owner');oi.value='';return}
    if(curOwners.length>=10){toast('Maksimal 10 nomor owner');return}
    curOwners.push(d);oi.value='';drawSetOwners();
  }
  $('setOwnAdd').addEventListener('click',addSetOwner);
  oi.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();addSetOwner()}});
  ol.addEventListener('click',function(e){
    var r=e.target.closest('[data-ro]');if(!r)return;
    var num=r.getAttribute('data-ro');
    if(curOwners.length<=1){toast('Minimal harus ada 1 nomor owner');return}
    curOwners=curOwners.filter(function(x){return x!==num});drawSetOwners();
  });

  drawSetPrefixes();drawSetOwners();

  $('botSetForm').addEventListener('submit',function(e){
    e.preventDefault();
    if(spi.value.trim()&&addSetPref(spi.value))spi.value='';
    if(oi.value.trim())addSetOwner();
    var nm=$('setName').value.trim();
    if(nm.length<3||nm.length>24){toast('Nama bot harus 3 sampai 24 karakter');$('setName').focus();return}
    if(!curOwners.length){toast('Tambahkan minimal 1 nomor owner');oi.focus();return}
    var mEl=document.querySelector('input[name=setMode]:checked');
    var nextMode=mEl&&mEl.value==='store'?'store':'classic';
    var nextAllowSelf=!!($('setAllowSelf')&&$('setAllowSelf').checked);
    var nextPaused=!!($('setPaused')&&$('setPaused').checked);
    var modeChanged=nextMode!==curMode;
    var btn=$('setSaveBtn');btn.disabled=true;btn.textContent='Menyimpan…';
    api.updateBot(CUR.id,{name:nm,mode:nextMode,prefixes:curPrefixes.slice(),owners:curOwners.slice(),allow_self:nextAllowSelf,paused:nextPaused}).then(function(updated){
      CUR=Object.assign({},CUR,updated,{name:nm,mode:nextMode,prefixes:curPrefixes.slice(),owners:curOwners.slice(),owner:curOwners[0],allow_self:nextAllowSelf,paused:nextPaused});
      BOTS=BOTS.map(function(x){return x.id===CUR.id?CUR:x});
      if(BOT_CACHE.mine)BOT_CACHE.mine=BOT_CACHE.mine.map(function(x){return x.id===CUR.id?CUR:x});
      if(BOT_CACHE.all)BOT_CACHE.all=BOT_CACHE.all.map(function(x){return x.id===CUR.id?CUR:x});
      renderSideBot();
      if(modeChanged){
        var pages=botPages(CUR);
        $('sideNav').innerHTML=pages.map(function(p){return(p.sep?'<div class="sep"></div>':'')+'<a href="'+hashFor(p.k)+'" data-pg="'+p.k+'">'+ic(p.ic)+esc(p.t)+'</a>'}).join('');
        $$('#sideNav a').forEach(function(a){if(a.getAttribute('data-pg')==='pengaturan')a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
        if(isStoreBot(CUR))loadStore(false);
        else loadCatalog(false);
      }
      $('crumb').innerHTML='<small>'+esc(CUR.name)+'</small><b>Pengaturan</b>';
      toast(modeChanged?('Mode bot diubah ke '+(nextMode==='store'?'Store':'Classic')+' — semua data lama tetap tersimpan'):'Pengaturan bot disimpan');
      renderSettings();
    }).catch(function(err){btn.disabled=false;btn.textContent='Simpan pengaturan';toast(err.message)});
  });
}

/* Aksi di halaman bot */
$('app').addEventListener('click',function(e){
  var sw=e.target.closest('.apsw');if(sw){showPlans(sw.getAttribute('data-plans'),'aplans','.apsw');return}
  var tplBtn=e.target.closest('[data-tpl]');if(tplBtn&&CUR){applyBotTemplate(tplBtn.getAttribute('data-tpl'),tplBtn);return}
  var btn=e.target.closest('[data-ap]');if(!btn||!CUR||btn.getAttribute('aria-busy')==='true')return;
  var a=btn.getAttribute('data-ap'),card=btn.closest('.plug'),k=card&&card.getAttribute('data-k'),A=APP,g=groupById(APP.selPlug);
  if(a==='unpause'){toggleQuickPause(false,btn);return}
  if(a==='cg_replay'){replayGuide();return}
  if(a==='onb_hide'){setOnbFlag('hide',CUR.id,true);renderProfil();return}
  if(a==='onb_test'){setOnbFlag('test',CUR.id,true);toast('Mantap! Panduan langkah pertama selesai.');renderProfil();guidePraise('HOREE!! Semua langkah selesai, kamu cepet banget belajarnya~ Bangga deh!');return}
  if(a==='gall_on'){
    btn.setAttribute('aria-busy','true');
    api.setAllGroups(CUR.id,true).then(function(){
      (A.groups||[]).forEach(function(x){x.enabled=true});A.edit=null;toast('Bot diaktifkan di semua grup');
      if(A===APP)renderProfil();
      guidePraise('Yeay!! Semua grup udah dinyalain, pinter banget deh kamu~');
    }).catch(function(err){btn.removeAttribute('aria-busy');toast(err.message)});
    return;
  }
  if(a==='preset_rec'){
    var isCmdP=APP.page==='commands',poolP=isCmdP?COMMANDS.filter(function(x){return !x.parent}):PLUGINS;
    var gkP=CUR.id+'|'+g.id,curP=A.plug[gkP]||{};
    var REC={menu:1,ping:1,info:1,sticker:1,brat:1,welcome:1,goodbye:1,afk:1,ai:1,antilink:1,antispam:1,pinterest:1,tiktok:1,ytdl:1};
    var recKeys=poolP.filter(function(x){return REC[x.key]&&!(curP[x.key]&&curP[x.key].maintenance)}).map(function(x){return x.key});
    if(!recKeys.length)recKeys=poolP.filter(function(x){return !x.tier&&!(curP[x.key]&&curP[x.key].maintenance)}).slice(0,8).map(function(x){return x.key});
    if(!recKeys.length){toast('Tidak ada fitur rekomendasi yang tersedia');return}
    var tgtL=g.global?'Pengaturan Utama (Global)':'grup “'+g.name+'”';
    if(!confirm('Aktifkan '+recKeys.length+' fitur rekomendasi pemula di '+tgtL+'?'))return;
    btn.setAttribute('aria-busy','true');
    api.setPluginsBulk(CUR.id,g.id,true,recKeys).then(function(){
      var m=A.plug[gkP]=A.plug[gkP]||{};
      recKeys.forEach(function(x){m[x]=Object.assign({},m[x],{enabled:true,hasOverride:true,inherited:false})});
      if(g.global){var keep=A.plug[gkP];A.plug={};A.plug[gkP]=keep}
      A.edit=null;
      toast(recKeys.length+' fitur rekomendasi pemula diaktifkan');
      if(A===APP&&isPl())renderPage(APP.page);
    }).catch(function(err){btn.removeAttribute('aria-busy');toast(err.message)});
    return;
  }
  if(a==='refresh'){
    btn.setAttribute('aria-busy','true');
    loadGroups(true).then(function(){btn.removeAttribute('aria-busy');toast(A.gerr?'Gagal memperbarui daftar grup':'Daftar grup diperbarui')});
  }else if(a==='gall'){
    if(!confirm('Matikan bot di SEMUA grup sekaligus? Pengaturan plugin tiap grup tidak dihapus.'))return;
    btn.setAttribute('aria-busy','true');
    api.setAllGroups(CUR.id,false).then(function(){
      (A.groups||[]).forEach(function(x){x.enabled=false});A.edit=null;toast('Bot dimatikan di semua grup');
      if(A===APP)renderGroupList();
    }).catch(function(err){btn.removeAttribute('aria-busy');toast(err.message)});
  }else if(a==='catretry'){
    btn.setAttribute('aria-busy','true');
    APP.plug={};
    loadCatalog(true).then(function(){
      btn.removeAttribute('aria-busy');
      toast(CATALOG_ERR?'Gagal menyegarkan katalog: '+CATALOG_ERR:'Katalog plugin diperbarui');
    });
  }else if(a==='pall'||a==='pcat'){
    var on=btn.getAttribute('data-on')==='1',isCmd=APP.page==='commands',lbl=isCmd?'command':'plugin',catKey=a==='pcat'?btn.getAttribute('data-cat'):null;
    var pool=isCmd?COMMANDS.filter(function(x){return !x.parent}):PLUGINS;
    if(catKey)pool=pool.filter(function(x){return x.cat===catKey});
    var gk=CUR.id+'|'+g.id,cur=A.plug[gk]||{};
    var keys=pool.filter(function(x){return !(on&&cur[x.key]&&cur[x.key].maintenance)}).map(function(x){return x.key});
    if(!keys.length){toast('Tidak ada '+lbl+' yang bisa diubah');return}
    var catObj=catKey?CATS.filter(function(c){return c.k===catKey})[0]:null,catName=catObj?catObj.t:'';
    var targetLabel=g.global?'Global (semua grup)':'grup \u201C'+g.name+'\u201D';
    var scope=catKey?('kategori '+catName+' ('+keys.length+' '+lbl+')'):('semua '+lbl);
    if(!catKey&&!confirm((on?'Hidupkan ':'Matikan ')+scope+' di '+targetLabel+'? Pengaturan tiap '+lbl+' tidak dihapus.'))return;
    btn.setAttribute('aria-busy','true');
    /* kind hanya dikirim untuk aksi "semua"; per kategori cukup daftar key-nya supaya kategori lain tidak ikut berubah */
    api.setPluginsBulk(CUR.id,g.id,on,keys,catKey?undefined:(isCmd?'commands':'plugins')).then(function(){
      var m=A.plug[gk]=A.plug[gk]||{};
      keys.forEach(function(x){m[x]=Object.assign({},m[x],{enabled:on,hasOverride:true,inherited:false})});
      if(g.global){var keep=A.plug[gk];A.plug={};A.plug[gk]=keep}
      A.edit=null;
      toast((on?'Dihidupkan: ':'Dimatikan: ')+scope+' di '+(g.global?'Global':'grup ini'));if(A===APP&&isPl())renderPage(APP.page);
    }).catch(function(err){btn.removeAttribute('aria-busy');toast(err.message)});
  }else if(a==='link'){
    var bb=CUR;closeBot();openLink(bb.id);
  }else if(a==='repair'||a==='repair_qr'){
    triggerRepair(CUR,a==='repair_qr'?'qr':'pairing',btn);
  }else if(a==='ptoggle'){
    var key=CUR.id+'|'+g.id,s=A.plug[key][k]||{enabled:false},on=!s.enabled;
    btn.setAttribute('aria-busy','true');
    api.setPlugin(CUR.id,g.id,k,{enabled:on}).then(function(){
      A.plug[key][k]=Object.assign({},s,{enabled:on,hasOverride:true,inherited:false});
      if(g.global){var keep=A.plug[key];A.plug={};A.plug[key]=keep}
      if(A===APP&&isPl())renderPlugArea();
      var itm=itemOf(k);toast((itm?itm.name:k)+(on?' diaktifkan':' dinonaktifkan')+(g.global?' (Global)':''));
    }).catch(function(err){btn.removeAttribute('aria-busy');toast(err.message)});
  }else if(a==='preset_global'){
    if(!g||g.global)return;
    var keyR=CUR.id+'|'+g.id;
    btn.setAttribute('aria-busy','true');
    api.setPlugin(CUR.id,g.id,k,{reset:true}).then(function(r){
      delete A.plug[keyR];
      if(A===APP&&isPl())renderPlugArea();
      var itm=itemOf(k);toast((itm?itm.name:k)+' dikembalikan ke pengaturan Global');
    }).catch(function(err){btn.removeAttribute('aria-busy');toast(err.message)});
  }else if(a==='catopen'){
    A.selCat=btn.getAttribute('data-cat');A.edit=null;
    renderPlugArea();
    if(window.UIMotion)UIMotion.animateIn($('plugArea'),'nh-sub-in');
  }else if(a==='catback'){
    A.selCat=null;A.edit=null;
    renderPlugArea();
    if(window.UIMotion)UIMotion.animateIn($('plugArea'),'nh-sub-in');
  }else if(a==='pcfg'||a==='pcfg_key'){
    var ck=a==='pcfg_key'?btn.getAttribute('data-k'):k;
    var st=(A.plug[CUR.id+'|'+g.id]&&A.plug[CUR.id+'|'+g.id][ck])||{};
    var merged=Object.assign(cloneCfg(DEFAULTS[ck]||{}),st.config||{});
    var itCfg=itemOf(ck);
    if(itCfg&&itCfg.configSchema){
      allSchemaFields(itCfg.configSchema).forEach(function(f){
        if(f.type==='checkboxGroup'&&f.key){
          var base=(DEFAULTS[ck]&&DEFAULTS[ck][f.key])||{};
          merged[f.key]=Object.assign({},base,(st.config&&st.config[f.key])||{});
        }
      });
    }
    A.edit={key:ck,cfg:merged};renderPlugArea();
    if(window.UIMotion)UIMotion.animateIn($('plugArea'),'nh-sub-in');
  }else if(a==='pback'){
    A.edit=null;renderPlugArea();
    if(window.UIMotion)UIMotion.animateIn($('plugArea'),'nh-sub-in');
  }
  else if(a==='rep_add'||a==='rep_del'||a==='rep_up'||a==='rep_dn'){
    readEditor();
    var pRep=itemOf(A.edit.key),fk=btn.getAttribute('data-fk');
    var fRep=schemaFieldByKey(pRep&&pRep.configSchema,fk);
    if(!fRep)return;
    var arr=Array.isArray(A.edit.cfg[fk])?A.edit.cfg[fk]:(A.edit.cfg[fk]=[]);
    var idx=+btn.getAttribute('data-i');
    if(a==='rep_add'){
      var maxI=fRep.maxItems||20;
      if(arr.length>=maxI){toast('Maksimal '+maxI+' item');return}
      arr.push(defaultRepRow(fRep,arr.length));
      renderEditor();
      var rowsEl=$$('[data-rep="'+fk+'"] [data-rep-row] input[type="text"], [data-rep="'+fk+'"] [data-rep-row] input[type="number"]');
      if(rowsEl.length)rowsEl[rowsEl.length-1].focus();
    }else if(a==='rep_del'){
      var minI=fRep.minItems||0;
      if(arr.length<=minI){toast('Minimal '+minI+' item');return}
      arr.splice(idx,1);renderEditor();
    }else if(a==='rep_up'&&idx>0){
      var tmp=arr[idx-1];arr[idx-1]=arr[idx];arr[idx]=tmp;renderEditor();
    }else if(a==='rep_dn'&&idx<arr.length-1){
      var tmp2=arr[idx+1];arr[idx+1]=arr[idx];arr[idx]=tmp2;renderEditor();
    }
  }
  else if(a==='pvar'){
    var vWrap=btn.closest('.vbar'),sib=vWrap&&vWrap.parentNode?vWrap.parentNode.querySelector('textarea,input[type="text"]'):null;
    var f=sib||$(A.lastF)||document.querySelector('#plugEdit textarea, #plugEdit input[type="text"]');
    if(!f)return;
    var t='{'+btn.getAttribute('data-v')+'}',s0=f.selectionStart==null?f.value.length:f.selectionStart,s1=f.selectionEnd==null?s0:f.selectionEnd;
    f.value=f.value.slice(0,s0)+t+f.value.slice(s1);f.focus();f.setSelectionRange(s0+t.length,s0+t.length);readEditor();
  }
  else if(a==='preset'){A.edit.cfg=cloneCfg(DEFAULTS[A.edit.key]||{});renderEditor();toast('Dikembalikan ke default. Tekan Simpan untuk menerapkan.')}
  else if(a==='psave'){
    readEditor();
    var c=A.edit.cfg,ek=A.edit.key,gk=CUR.id+'|'+g.id;
    var bad=validateEditor();
    if(bad){toast(bad);return}
    btn.setAttribute('aria-busy','true');
    api.setPlugin(CUR.id,g.id,ek,{config:c}).then(function(){
      var m=A.plug[gk],cur1=m[ek]||{enabled:false};m[ek]=Object.assign({},cur1,{config:cloneCfg(c),hasOverride:true,inherited:false});
      if(g.global){var keep=A.plug[gk];A.plug={};A.plug[gk]=keep}
      toast(g.global?'Pengaturan Global disimpan':'Pengaturan disimpan');
    }).catch(function(err){toast(err.message)}).then(function(){btn.removeAttribute('aria-busy')});
  }else if(a==='dask'){APP.delAsk=true;renderSettings()}
  else if(a==='dno'){APP.delAsk=false;renderSettings()}
  else if(a==='dyes'){
    if(!confirmDeleteBot(CUR))return;
    btn.setAttribute('aria-busy','true');
    api.del(CUR.id).then(function(){toast('Bot dihapus');location.hash='bot'}).catch(function(err){btn.removeAttribute('aria-busy');toast(err.message)});
  }
});
$('app').addEventListener('input',function(e){if(e.target.id==='cmdQ'){APP.q=e.target.value;if(!APP.edit)renderPlugArea()}});
document.addEventListener('keydown',function(e){if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'&&MODE==='bot'&&APP.edit){e.preventDefault();var b=document.querySelector('[data-ap="psave"]');if(b)b.click()}});
$('app').addEventListener('focusin',function(e){if(e.target.id&&e.target.closest('#plugEdit')&&/^(INPUT|TEXTAREA)$/.test(e.target.tagName))APP.lastF=e.target.id});
$('app').addEventListener('input',function(e){
  if(APP.edit&&e.target.closest('#plugEdit')&&(e.target.tagName==='TEXTAREA'||e.target.type==='text'||e.target.type==='number'))readEditor();
});
$('app').addEventListener('change',function(e){
  var t=e.target;
  if(t.id==='gSwitch'){
    var g=groupById(APP.selPlug),on=t.checked,A=APP;t.disabled=true;
    api.setGroup(CUR.id,g.id,on).then(function(){
      g.enabled=on;if(!on)A.edit=null;toast(on?'Bot dinyalakan di grup ini':'Bot dimatikan di grup ini');if(A===APP&&isPl())renderPage(APP.page);
    }).catch(function(err){t.checked=!on;t.disabled=false;toast(err.message)});
  }else if(t.hasAttribute('data-gtoggle')){
    var gid=t.getAttribute('data-gtoggle'),gg=groupById(gid),onG=t.checked,A2=APP;
    if(!gg)return;
    t.disabled=true;
    api.setGroup(CUR.id,gg.id,onG).then(function(){
      gg.enabled=onG;toast(onG?'Bot dinyalakan di '+gg.name:'Bot dimatikan di '+gg.name);
      if(A2===APP)renderProfil();
      if(onG)guidePraise('Yey! Bot udah aktif di grup "'+gg.name+'", keren banget kamu~');
    }).catch(function(err){t.checked=!onG;t.disabled=false;toast(err.message)});
  }else if(t.id==='menuImgFile'){
    var f=t.files&&t.files[0];t.value='';if(!f)return;
    if(f.size>2.5*1024*1024){toast('Ukuran gambar maksimal 2 MB');return}
    var ub=$('menuImgUpBtn');if(ub){ub.disabled=true;ub.textContent='Mengunggah…'}
    var fr=new FileReader();
    fr.onload=function(){
      var dataUrl=fr.result;
      api.setMenuImage(CUR.id,dataUrl).then(function(){
        APP.menuImgPreview=dataUrl;
        var inp=document.querySelector('#plugEdit [data-sf="imageUrl"]');
        if(inp){inp.value='';inp.setAttribute('data-uploaded-img','1');inp.placeholder='Menggunakan gambar yang diupload'}
        if($('menuImgDelBtn'))$('menuImgDelBtn').hidden=false;
        if($('menuImgBadge'))$('menuImgBadge').hidden=false;
        readEditor();
        toast('Gambar menu tersimpan di bot. Klik Simpan untuk menerapkan.');
      }).catch(function(err){toast(err.message)}).then(function(){if(ub){ub.disabled=false;ub.textContent='Upload gambar'}});
    };
    fr.readAsDataURL(f);
  }else if(APP.edit&&t.closest('#plugEdit')){
    if(t.getAttribute('data-sf')==='imageUrl'&&t.value.trim()){
      t.removeAttribute('data-uploaded-img');
      if($('menuImgBadge'))$('menuImgBadge').hidden=true;
    }
    readEditor();
  }
});
$('app').addEventListener('click',function(e){
  var t=e.target;
  if(t.id==='menuImgUpBtn'){var fi=$('menuImgFile');if(fi)fi.click()}
  else if(t.id==='menuImgDelBtn'){
    t.disabled=true;
    api.delMenuImage(CUR.id).then(function(){
      APP.menuImgPreview=null;
      var inp=document.querySelector('#plugEdit [data-sf="imageUrl"]');
      if(inp){inp.removeAttribute('data-uploaded-img');inp.placeholder='https://contoh.com/menu.png'}
      if($('menuImgBadge'))$('menuImgBadge').hidden=true;
      t.hidden=true;readEditor();toast('Gambar menu dihapus dari bot');
    }).catch(function(err){toast(err.message)}).then(function(){t.disabled=false});
  }
});

/* ===== Navbar kaca cair ===== */
var NS='http://www.w3.org/2000/svg',ua=navigator.userAgent;
if(!(/Chrome|Chromium|Edg/.test(ua)&&!/OPR|Firefox/.test(ua)))document.body.classList.add('fallback');

function genMap(w,h,r,bw){
  var c=document.createElement('canvas');c.width=w;c.height=h;
  var x=c.getContext('2d'),im=x.createImageData(w,h),d=im.data,hw=w/2,hh=h/2;
  for(var j=0;j<h;j++)for(var i=0;i<w;i++){
    var px=i+.5-hw,py=j+.5-hh,sx=px<0?-1:1,sy=py<0?-1:1;
    var qx=Math.abs(px)-(hw-r),qy=Math.abs(py)-(hh-r),ox=Math.max(qx,0),oy=Math.max(qy,0);
    var sd=Math.hypot(ox,oy)+Math.min(Math.max(qx,qy),0)-r,nx,ny;
    if(ox>0||oy>0){var l=Math.hypot(ox,oy);nx=ox/l*sx;ny=oy/l*sy}
    else if(qx>qy){nx=sx;ny=0}else{nx=0;ny=sy}
    var t=Math.min(1,Math.max(0,-sd/bw)),m=Math.pow(1-t,2.2),o=(j*w+i)*4;
    d[o]=Math.round(127.5-127.5*nx*m);d[o+1]=Math.round(127.5-127.5*ny*m);d[o+2]=128;d[o+3]=255;
  }
  x.putImageData(im,0,0);return c.toDataURL();
}
var items=[],REFR=38,press=0,pressT=0,disp=0,speed=0,raf=0;
function build(el,n){
  var f=document.createElementNS(NS,'filter'),id='lg'+n;
  f.setAttribute('id',id);f.setAttribute('filterUnits','userSpaceOnUse');f.setAttribute('color-interpolation-filters','sRGB');
  var ch=function(k,m){return '<feDisplacementMap class="d'+k+'" in="SourceGraphic" in2="map" xChannelSelector="R" yChannelSelector="G" result="x'+k+'"/>'+
    '<feColorMatrix in="x'+k+'" type="matrix" values="'+m+'" result="c'+k+'"/>'};
  f.innerHTML='<feImage class="map" result="map" preserveAspectRatio="none"/>'+
    ch('R','1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0')+
    ch('G','0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0')+
    ch('B','0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0')+
    '<feBlend in="cR" in2="cG" mode="screen" result="rg"/><feBlend in="rg" in2="cB" mode="screen"/>';
  $('defs').appendChild(f);
  var it={el:el,f:f,role:el.getAttribute('data-glass'),bw:40};items.push(it);
  el.style.backdropFilter='url(#'+id+') blur(.6px) saturate(1.2) brightness(1.04)';
  el.style.webkitBackdropFilter=el.style.backdropFilter;
  var lw=0,lh=0,rt=0;
  function sizeNow(){
    var w=Math.round(el.offsetWidth),h=Math.round(el.offsetHeight);if(!w||!h||(w===lw&&h===lh))return;
    lw=w;lh=h;
    var half=Math.min(w,h)/2,r=Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius)||0,half);
    it.bw=Math.min(half*.95,58);
    f.setAttribute('x',0);f.setAttribute('y',0);f.setAttribute('width',w);f.setAttribute('height',h);
    var im=f.querySelector('.map');im.setAttribute('x',0);im.setAttribute('y',0);im.setAttribute('width',w);im.setAttribute('height',h);
    im.setAttribute('href',genMap(w,h,r,it.bw));apply();
  }
  function size(){clearTimeout(rt);rt=setTimeout(sizeNow,80)}
  new ResizeObserver(size).observe(el);sizeNow();
}
function apply(){
  items.forEach(function(it){
    var isInd=it.role==='ind',rf=isInd?.5+.5*press:.8,dp=isInd?disp:0;
    var m=Math.min(REFR*rf,it.bw*.8),s=2*m,k=.2*dp;
    it.f.querySelector('.dR').setAttribute('scale',s*(1+k));
    it.f.querySelector('.dG').setAttribute('scale',s);
    it.f.querySelector('.dB').setAttribute('scale',s*(1-k));
  });
}
function tick(){
  raf=0;speed*=.9;
  var dT=pressT?.5+.5*Math.min(1,speed):0;
  press+=(pressT-press)*.2;disp+=(dT-disp)*.16;apply();
  if(Math.abs(pressT-press)>.003||Math.abs(dT-disp)>.003||speed>.01)raf=requestAnimationFrame(tick);
}
function kick(){if(!raf)raf=requestAnimationFrame(tick)}
if(!document.body.classList.contains('fallback'))$$('[data-glass]').forEach(build);

/* Navbar + pergantian halaman */
var bar=$('bar'),ind=$('ind'),tabs=$$('.tab',bar),PAD=6;
var NAMES=['bot','buat','paket','profil'],TITLES=['Bot kamu','Buat bot','Paket','Profil'];
var cur=-1,cx=0,dragging=false,moved=false,startX=0,lastX=0,lastT=0;
function slot(){return(bar.offsetWidth-2*PAD)/tabs.length}
function center(i){return PAD+slot()*(i+.5)}
function clampC(x){return Math.max(center(0),Math.min(center(tabs.length-1),x))}
function nearest(x){return Math.max(0,Math.min(tabs.length-1,Math.round((x-PAD)/slot()-.5)))}
function layout(){
  var H=bar.offsetHeight,w=pressT?slot()+46:slot()-4,h=pressT?H+30:H-12;
  ind.style.width=w+'px';ind.style.height=h+'px';ind.style.left=(cx-w/2)+'px';ind.style.top=((H-h)/2)+'px';
}
function mark(i){tabs.forEach(function(t,k){t.classList.toggle('on',k===i)})}
function select(i,init){
  var prev=cur,changed=i!==cur;cur=i;cx=center(i);mark(i);layout();
  tabs.forEach(function(t,k){if(k===i)t.setAttribute('aria-current','page');else t.removeAttribute('aria-current')});
  var dir=(!init&&prev>-1&&changed)?(i<prev?'nh-slide-l':'nh-slide-r'):'nh-sub-in';
  $$('.view').forEach(function(v,k){var show=k===i;v.hidden=!show;if(show&&changed&&!init&&window.UIMotion){UIMotion.animateIn(v,dir);UIMotion.pulseRoute()}});
  document.title=TITLES[i]+' — NeyhraBot';
  try{history.replaceState(null,'','#'+NAMES[i])}catch(e){}
  if(changed){window.scrollTo(0,0);if(!init&&i===0)loadBots(false)}
  renderGuide();
}
function px(e){return e.clientX-bar.getBoundingClientRect().left}
bar.addEventListener('pointerdown',function(e){
  if(e.button>0)return;
  bar.setPointerCapture(e.pointerId);dragging=true;moved=false;startX=lastX=px(e);lastT=e.timeStamp;
  pressT=1;ind.classList.add('press');bar.classList.add('grabbing');cx=clampC(startX);mark(nearest(cx));layout();kick();
});
bar.addEventListener('pointermove',function(e){
  if(!dragging)return;
  var x=px(e);
  if(!moved&&Math.abs(x-startX)>3){moved=true;ind.classList.add('follow')}
  var dt=Math.max(1,e.timeStamp-lastT);speed=Math.max(speed,Math.min(1,Math.abs(x-lastX)/dt/1.1));
  lastX=x;lastT=e.timeStamp;cx=clampC(x);mark(nearest(cx));layout();kick();
});
function up(){
  if(!dragging)return;dragging=false;pressT=0;
  ind.classList.remove('press','follow');bar.classList.remove('grabbing');select(nearest(cx));kick();
}
bar.addEventListener('pointerup',up);bar.addEventListener('pointercancel',up);
tabs.forEach(function(t,i){t.addEventListener('click',function(e){if(e.detail===0)select(i)})});
bar.addEventListener('keydown',function(e){
  if(e.key==='ArrowRight'&&cur<tabs.length-1){select(cur+1);tabs[cur].focus()}
  if(e.key==='ArrowLeft'&&cur>0){select(cur-1);tabs[cur].focus()}
});
new ResizeObserver(function(){if(!dragging&&cur>-1&&bar.offsetWidth)cx=center(cur);layout()}).observe(bar);
addEventListener('hashchange',route);

/* ---------- Boot ---------- */
if(/[?&]demo=1(?:&|$)/.test(location.search)){DEMO=true;$('demoBar').hidden=false}
var initial=parseHash(),start=Math.max(0,NAMES.indexOf(location.hash.slice(1)));
select(start,true);
api.me().catch(function(e){
  if(e.noBackend||e instanceof TypeError){DEMO=true;$('demoBar').hidden=false;return api.me()}
  throw e;
}).then(function(u){
  ME=u;syncAdminBotBar();prefillOwnerFromMe(false);/* S-11: katalog dimuat LAZY saat panel pengaturan bot dibuka (loadCatalog dipanggil di renderPlugArea/dll), bukan di init — hemat muat awal */
  return loadBots().then(function(){if(initial){history.replaceState(null,'','#b/'+encodeURIComponent(initial.id)+'/'+initial.page);route()}});
}).catch(function(e){
  $('botSum').textContent='Gagal memuat dashboard: '+e.message;
});
// hook uji render (jsdom) — hanya mengekspos fungsi; tidak mengubah perilaku.
if (typeof window !== 'undefined') {
  window.__dashTest = {
    setBots: function (a) { BOTS = Array.isArray(a) ? a : []; },
    renderBots: renderBots,
    botCard: botCard
  };
}
})();
