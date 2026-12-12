(function(){
  'use strict';
  var seq=0,bots=[],reduce=matchMedia('(prefers-reduced-motion:reduce)').matches;
  var rafId=0,pmRaf=0,lastPx=0,lastPy=0,hasPtr=false,rectDirty=true;
  var MSGS={
    playful:{idle:'Arahkan kursor atau klik aku!',hover:'Halo! Aku mengikuti kursormu 👀'},
    sleepy:{idle:'Zzz... mode hemat daya...',hover:'Eh?! Bangun! Sistem langsung aktif! ⚡'},
    glitch:{idle:'Sistem siap. Hover untuk uji sinyal.',hover:'M3mpr0s3s d4t4... [GLITCH_MODE]'},
    bounce:{idle:'Siap melompat ceria!',hover:'Yey! Mode ceria aktif! ✨'}
  };
  var CLICKS=['Halo! 👋','Sistem siap!','Hehe, geli! 😄','Mode aktif! ⚡','Bip bop! ✨','Ada yang bisa dibantu?'];

  var visIO=typeof IntersectionObserver!=='undefined'?new IntersectionObserver(function(es){
    for(var i=0;i<es.length;i++){
      var st=es[i].target._rb;
      if(st){
        st.visible=es[i].isIntersecting;
        if(st.visible)st.rect=null;
      }
    }
  },{rootMargin:'80px'}):null;

  function wake(){
    if(reduce||rafId||document.hidden)return;
    rafId=requestAnimationFrame(loop);
  }

  function svgMarkup(clipId){
    return '<svg class="rb-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" aria-hidden="true">'+
      '<defs><clipPath id="'+clipId+'"><rect x="18" y="23" width="28" height="14" rx="3.5"/></clipPath></defs>'+
      '<rect width="64" height="64" rx="14" fill="#0A0A0A"/>'+
      '<g class="rb-inner">'+
        '<g fill="none" stroke="#FAFAFA" stroke-width="1.2" stroke-linecap="round">'+
          '<path class="rb-rad-1" d="M27.5 9.2 A6.5 6.5 0 0 1 36.5 9.2" opacity="0"/>'+
          '<path class="rb-rad-2" d="M25 6.8 A10 10 0 0 1 39 6.8" opacity="0"/>'+
        '</g>'+
        '<g class="rb-ant"><rect x="25" y="12" width="14" height="3.5" rx="1.75" fill="#FAFAFA"/><rect x="30.25" y="15" width="3.5" height="4.5" fill="#FAFAFA"/></g>'+
        '<rect class="rb-ear-l" x="10.5" y="30" width="4" height="10" rx="2" fill="#FAFAFA"/>'+
        '<rect class="rb-ear-r" x="49.5" y="30" width="4" height="10" rx="2" fill="#FAFAFA"/>'+
        '<rect x="14" y="19" width="36" height="32" rx="7" fill="#FAFAFA"/>'+
        '<rect x="18" y="23" width="28" height="14" rx="3.5" fill="#0A0A0A"/>'+
        '<g clip-path="url(#'+clipId+')">'+
          '<rect class="rb-scan" x="18" y="21" width="28" height="2.2" fill="#FAFAFA" opacity="0"/>'+
          '<g class="rb-eyes-track">'+
            '<g class="rb-gc" opacity="0" fill="#22D3EE"><rect x="23.2" y="27" width="4" height="6" rx="1.2"/><rect x="35.2" y="27" width="4" height="6" rx="1.2"/></g>'+
            '<g class="rb-gm" opacity="0" fill="#F43F5E"><rect x="24.8" y="27" width="4" height="6" rx="1.2"/><rect x="36.8" y="27" width="4" height="6" rx="1.2"/></g>'+
            '<rect class="rb-eye rb-eye-l" x="24" y="27" width="4" height="6" rx="1.2" fill="#FAFAFA"/>'+
            '<rect class="rb-eye rb-eye-r" x="36" y="27" width="4" height="6" rx="1.2" fill="#FAFAFA"/>'+
            '<g class="rb-happy" opacity="0" fill="none" stroke="#FAFAFA" stroke-width="2.2" stroke-linecap="round"><path d="M23.5 31 Q26 27.2 28.5 31"/><path d="M35.5 31 Q38 27.2 40.5 31"/></g>'+
          '</g>'+
        '</g>'+
        '<circle class="rb-d1" cx="20.5" cy="44" r="1.4" fill="#0A0A0A"/>'+
        '<circle class="rb-d2" cx="25" cy="44" r="1.4" fill="#0A0A0A"/>'+
        '<circle class="rb-d3" cx="29.5" cy="44" r="1.4" fill="#0A0A0A"/>'+
        '<rect class="rb-pill" x="35" y="42.5" width="11" height="3" rx="1.5" fill="#0A0A0A"/>'+
        '<g class="rb-zzz" opacity="0" fill="#FAFAFA" font-family="Inter,system-ui,sans-serif" font-weight="700">'+
          '<text class="rb-z1" x="48" y="16" font-size="5.5">z</text>'+
          '<text class="rb-z2" x="52.5" y="12" font-size="7.5">Z</text>'+
        '</g>'+
      '</g></svg>';
  }

  function sparkles(box,size){
    var dark=document.documentElement.dataset.theme==='dark';
    var col=dark?'#FAFAFA':'#0A0A0A',n=8,base=Math.max(36,size*0.58);
    var frag=document.createDocumentFragment();
    var nodes=[];
    for(var i=0;i<n;i++){
      var a=(Math.PI*2/n)*i+(Math.random()*.4-.2),dist=base+Math.random()*(base*.45);
      var el=document.createElement('div');
      el.className='rb-spark';
      el.style.setProperty('--tx',(Math.cos(a)*dist).toFixed(1)+'px');
      el.style.setProperty('--ty',(Math.sin(a)*dist).toFixed(1)+'px');
      var sz=5+Math.random()*5;
      el.innerHTML=i%2===0
        ?'<svg width="'+sz+'" height="'+sz+'" viewBox="0 0 12 12" fill="'+col+'"><path d="M6 0L7.5 4.5L12 6L7.5 7.5L6 12L4.5 7.5L0 6L4.5 4.5Z"/></svg>'
        :'<div style="width:'+(sz*.65)+'px;height:'+(sz*.65)+'px;border-radius:999px;background:'+col+'"></div>';
      frag.appendChild(el);
      nodes.push(el);
    }
    box.appendChild(frag);
    setTimeout(function(){for(var j=0;j<nodes.length;j++)nodes[j].remove()},700);
  }

  function mount(host){
    if(!host||host._rb)return host&&host._rb;
    var mode=host.getAttribute('data-mode')||'playful';
    var size=parseInt(host.getAttribute('data-size')||'72',10);
    var active=host.getAttribute('data-active')==='true';
    var floatOn=host.getAttribute('data-float')!=='false';
    var clipId='rb-clip-'+(++seq);

    host.classList.add('rb-stage');
    host.style.setProperty('--rb-size',size+'px');
    host.innerHTML='<div class="rb-particles"></div>'+
      '<div class="'+(floatOn?'rb-float':'')+'">'+
      '<div class="rb-card mode-'+mode+(active?' is-hovered':'')+'" role="button" tabindex="0" aria-label="'+(host.getAttribute('data-label')||'Robot Interaktif')+'">'+
      svgMarkup(clipId)+'</div></div>';

    var card=host.querySelector('.rb-card');
    var parts=host.querySelector('.rb-particles');
    var track=host.querySelector('.rb-eyes-track');
    var eyeL=host.querySelector('.rb-eye-l');
    var eyeR=host.querySelector('.rb-eye-r');

    var st={
      host:host,card:card,track:track,eyeL:eyeL,eyeR:eyeR,
      mode:mode,size:size,hovered:active,alwaysActive:active,clicked:false,
      visible:true,rect:null,
      tEyeX:0,tEyeY:0,tTiltX:0,tTiltY:0,
      cEyeX:0,cEyeY:0,cTiltX:0,cTiltY:0,
      clickT:0,statusT:0,statusEl:null
    };

    var statusSel=host.getAttribute('data-status');
    if(statusSel)st.statusEl=document.querySelector(statusSel);

    function setMsg(txt,temp){
      if(!st.statusEl)return;
      clearTimeout(st.statusT);
      st.statusEl.textContent=txt;
      if(temp){
        st.statusT=setTimeout(function(){
          var m=MSGS[st.mode]||MSGS.playful;
          st.statusEl.textContent=st.hovered?m.hover:m.idle;
        },1600);
      }
    }

    function getRect(){
      if(!st.rect||rectDirty)st.rect=card.getBoundingClientRect();
      return st.rect;
    }

    function onMove(cx,cy){
      if(!st.visible||!card.isConnected)return;
      var r=getRect();
      if(!r.width)return;
      var mx=r.left+r.width/2,my=r.top+r.height/2;
      var nx=Math.max(-1,Math.min(1,(cx-mx)/(r.width*.65)));
      var ny=Math.max(-1,Math.min(1,(cy-my)/(r.height*.65)));
      if(st.mode==='sleepy'&&!st.hovered){st.tEyeX=0;st.tEyeY=0}
      else{st.tEyeX=nx*3.2;st.tEyeY=ny*2.0}
      if(st.hovered&&!st.alwaysActive){
        var tx=Math.max(-1,Math.min(1,(cx-mx)/(r.width/2)));
        var ty=Math.max(-1,Math.min(1,(cy-my)/(r.height/2)));
        st.tTiltX=-ty*13;st.tTiltY=tx*13;
      }else if(st.hovered&&st.alwaysActive){
        var tx2=Math.max(-1,Math.min(1,(cx-mx)/(r.width/2)));
        var ty2=Math.max(-1,Math.min(1,(cy-my)/(r.height/2)));
        st.tTiltX=-ty2*9;st.tTiltY=tx2*9;
      }else{st.tTiltX=0;st.tTiltY=0}
      wake();
    }
    st.onMove=onMove;

    card.addEventListener('pointerenter',function(){
      st.rect=card.getBoundingClientRect();
      st.hovered=true;card.classList.add('is-hovered');
      if(!st.clicked)setMsg((MSGS[st.mode]||MSGS.playful).hover);
      wake();
    });
    card.addEventListener('pointerleave',function(){
      st.hovered=st.alwaysActive;
      card.classList.toggle('is-hovered',st.alwaysActive);
      st.tTiltX=0;st.tTiltY=0;
      if(st.mode==='sleepy'&&!st.alwaysActive){st.tEyeX=0;st.tEyeY=0}
      if(!st.clicked)setMsg((MSGS[st.mode]||MSGS.playful).idle);
      wake();
    });
    card.addEventListener('touchstart',function(e){
      st.rect=card.getBoundingClientRect();
      st.hovered=true;card.classList.add('is-hovered');
      if(e.touches[0])onMove(e.touches[0].clientX,e.touches[0].clientY);
    },{passive:true});
    card.addEventListener('touchmove',function(e){
      if(e.touches[0])onMove(e.touches[0].clientX,e.touches[0].clientY);
    },{passive:true});
    card.addEventListener('touchend',function(){
      setTimeout(function(){
        st.hovered=st.alwaysActive;
        card.classList.toggle('is-hovered',st.alwaysActive);
        st.tTiltX=0;st.tTiltY=0;
        wake();
      },420);
    });

    function triggerClick(e){
      if(e)e.stopPropagation();
      st.clicked=true;
      card.classList.remove('is-clicked');
      void card.offsetWidth;
      card.classList.add('is-clicked');
      if(!reduce)sparkles(parts,st.size);
      setMsg(CLICKS[Math.floor(Math.random()*CLICKS.length)],true);
      host.dispatchEvent(new CustomEvent('robot:click',{detail:{mode:st.mode}}));
      clearTimeout(st.clickT);
      st.clickT=setTimeout(function(){st.clicked=false;card.classList.remove('is-clicked')},750);
    }
    card.addEventListener('click',triggerClick);
    card.addEventListener('keydown',function(e){
      if(e.key==='Enter'||e.key===' '){e.preventDefault();triggerClick(e)}
    });

    function blink(){
      setTimeout(function(){
        if(!host.isConnected)return;
        var skip=document.hidden||!st.visible||st.clicked||(st.mode==='sleepy'&&!st.hovered)||(st.mode==='bounce'&&st.hovered);
        if(!skip){
          eyeL.classList.add('rb-blink');eyeR.classList.add('rb-blink');
          setTimeout(function(){eyeL.classList.remove('rb-blink');eyeR.classList.remove('rb-blink')},130);
        }
        blink();
      },2400+Math.random()*3200);
    }
    if(!reduce)blink();

    st.setMode=function(m,forceActive){
      card.classList.remove('mode-'+st.mode);
      st.mode=m;
      card.classList.add('mode-'+m);
      if(typeof forceActive==='boolean'){
        st.alwaysActive=forceActive;
        st.hovered=forceActive;
        card.classList.toggle('is-hovered',forceActive);
      }
      setMsg((MSGS[m]||MSGS.playful).idle);
      wake();
    };

    host._rb=st;
    bots.push(st);
    if(visIO)visIO.observe(host);
    return st;
  }

  function enhanceLogos(root){
    (root||document).querySelectorAll('.logo .mark').forEach(function(svg){
      if(svg._rbLogo)return;svg._rbLogo=true;
      var rects=svg.querySelectorAll('rect.m-fg');
      var circles=svg.querySelectorAll('circle.m-bg');
      if(rects.length>=7){
        var gAnt=document.createElementNS('http://www.w3.org/2000/svg','g');
        gAnt.setAttribute('class','m-ant');
        var p=rects[0].parentNode;
        p.insertBefore(gAnt,rects[0]);
        gAnt.appendChild(rects[0]);gAnt.appendChild(rects[1]);
        var gEye=document.createElementNS('http://www.w3.org/2000/svg','g');
        gEye.setAttribute('class','m-eyes');
        p.insertBefore(gEye,rects[5]);
        gEye.appendChild(rects[5]);gEye.appendChild(rects[6]);
      }
      if(circles.length>=3){
        circles[0].classList.add('m-d1');
        circles[1].classList.add('m-d2');
        circles[2].classList.add('m-d3');
      }
    });
  }

  function invalidateRects(){
    rectDirty=true;
    for(var i=0;i<bots.length;i++)bots[i].rect=null;
  }
  window.addEventListener('scroll',invalidateRects,{passive:true});
  window.addEventListener('resize',invalidateRects,{passive:true});

  function flushPointer(){
    pmRaf=0;
    if(!hasPtr||document.hidden)return;
    for(var i=0;i<bots.length;i++){
      if(bots[i].visible&&bots[i].host.isConnected)bots[i].onMove(lastPx,lastPy);
    }
    rectDirty=false;
  }
  window.addEventListener('pointermove',function(e){
    if(!bots.length)return;
    lastPx=e.clientX;lastPy=e.clientY;hasPtr=true;
    if(!pmRaf)pmRaf=requestAnimationFrame(flushPointer);
  },{passive:true});

  function loop(){
    rafId=0;
    if(document.hidden)return;
    var ease=.16,keepGoing=false;
    for(var i=bots.length-1;i>=0;i--){
      var b=bots[i];
      if(!b.host.isConnected){bots.splice(i,1);continue}
      if(!b.visible)continue;
      var dEx=b.tEyeX-b.cEyeX,dEy=b.tEyeY-b.cEyeY;
      var dTx=b.tTiltX-b.cTiltX,dTy=b.tTiltY-b.cTiltY;
      if(Math.abs(dEx)>.015||Math.abs(dEy)>.015||Math.abs(dTx)>.02||Math.abs(dTy)>.02){
        b.cEyeX+=dEx*ease;b.cEyeY+=dEy*ease;
        b.cTiltX+=dTx*ease;b.cTiltY+=dTy*ease;
        b.track.setAttribute('transform','translate('+b.cEyeX.toFixed(2)+','+b.cEyeY.toFixed(2)+')');
        b.card.style.transform='rotateX('+b.cTiltX.toFixed(2)+'deg) rotateY('+b.cTiltY.toFixed(2)+'deg)';
        keepGoing=true;
      }else if(b.cEyeX!==b.tEyeX||b.cEyeY!==b.tEyeY||b.cTiltX!==b.tTiltX||b.cTiltY!==b.tTiltY){
        b.cEyeX=b.tEyeX;b.cEyeY=b.tEyeY;b.cTiltX=b.tTiltX;b.cTiltY=b.tTiltY;
        b.track.setAttribute('transform','translate('+b.cEyeX.toFixed(2)+','+b.cEyeY.toFixed(2)+')');
        b.card.style.transform=(b.cTiltX||b.cTiltY)?'rotateX('+b.cTiltX.toFixed(2)+'deg) rotateY('+b.cTiltY.toFixed(2)+'deg)':'';
      }
    }
    if(keepGoing)rafId=requestAnimationFrame(loop);
  }

  function scan(root){
    var scope=root&&root.querySelectorAll?root:document;
    if(root&&root.matches&&root.matches('[data-robot]'))mount(root);
    scope.querySelectorAll('[data-robot]').forEach(mount);
    enhanceLogos(scope);
  }

  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',function(){scan()});
  else scan();

  var mutPending=false,mutQueue=[];
  function flushMut(){
    mutPending=false;
    var list=mutQueue;mutQueue=[];
    for(var i=0;i<list.length;i++){
      var n=list[i];
      if(n.isConnected)scan(n);
    }
  }
  new MutationObserver(function(records){
    for(var i=0;i<records.length;i++){
      var added=records[i].addedNodes;
      for(var j=0;j<added.length;j++){
        var n=added[j];
        if(n.nodeType!==1)continue;
        if((n.hasAttribute&&n.hasAttribute('data-robot'))||(n.querySelector&&(n.querySelector('[data-robot]')||n.querySelector('.logo .mark')))){
          mutQueue.push(n);
        }
      }
    }
    if(mutQueue.length&&!mutPending){
      mutPending=true;
      requestAnimationFrame(flushMut);
    }
  }).observe(document.documentElement,{childList:true,subtree:true});

  window.RobotMascot={
    mount:mount,
    scan:scan,
    setMode:function(el,mode,forceActive){
      var st=typeof el==='string'?document.querySelector(el):el;
      if(st&&st._rb)st._rb.setMode(mode,forceActive);
    }
  };
})();
