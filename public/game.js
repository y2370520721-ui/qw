import * as THREE from "three";

const $ = id => document.getElementById(id);
const lobby=$("lobby"), waiting=$("waiting"), hud=$("hud"), end=$("end");
let socket, myId=null, roomCode="", isHost=false, players=new Map(), started=false;
let scene,camera,renderer,clock,localYaw=0, localPitch=0, keys={}, shootHeld=false;
let playerMeshes=new Map(), bullets=[], lastInput=0, pointerLocked=false, drag=null;
const arenaSize=24;

function connect(){
  const proto=location.protocol==="https:"?"wss":"ws";
  socket=new WebSocket(`${proto}://${location.host}`);
  socket.onopen=()=>{$("status").textContent="服务器已连接，可以创建或加入房间。";};
  socket.onclose=()=>{$("status").textContent="服务器连接断开，请刷新页面重试。";};
  socket.onerror=()=>{$("status").textContent="连接失败，请确认服务器已启动且网络正常。";};
  socket.onmessage=e=>handle(JSON.parse(e.data));
}
function send(data){if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify(data));}
function handle(m){
  if(m.type==="error"){$("status").textContent=m.message;$("waitStatus").textContent=m.message;return;}
  if(m.type==="joined"){
    myId=m.id;roomCode=m.code;isHost=m.host;players=new Map(m.players.map(p=>[p.id,p]));
    $("roomNumber").textContent=roomCode;$("hudRoom").textContent=roomCode;
    $("start").style.display=isHost?"block":"none";
    lobby.classList.add("hidden");waiting.classList.remove("hidden");renderRoster();
  }
  if(m.type==="state"){
    started=m.started;players=new Map(m.players.map(p=>[p.id,p]));
    renderRoster();renderScoreboard();syncMeshes();
    if(started){waiting.classList.add("hidden");lobby.classList.add("hidden");hud.classList.remove("hidden");}
  }
  if(m.type==="notice")showNotice(m.text);
  if(m.type==="started"){started=true;waiting.classList.add("hidden");hud.classList.remove("hidden");showNotice("游戏开始！");}
  if(m.type==="shot"){if(m.from!==myId)makeTracer(m.from,m.hit);}
  if(m.type==="hit"){if(m.target===myId){$("hp").textContent=m.hp;$("hpbar").style.width=m.hp+"%";showNotice("你被击中了！");}}
  if(m.type==="gameover"){$("winner").textContent=`🏆 ${m.winner} 获胜！`;end.classList.remove("hidden");}
}
function renderRoster(){
  $("roster").innerHTML="";
  [...players.values()].forEach((p,i)=>{
    const d=document.createElement("div");d.className="playerrow";
    d.innerHTML=`<span>${i===0?"👑 ":""}${escapeHtml(p.name)} ${p.id===myId?"(你)":""}</span><small>已加入</small>`;
    $("roster").appendChild(d);
  });
  $("waitStatus").textContent=`${players.size}/4 名玩家`;
}
function renderScoreboard(){
  $("scoreboard").innerHTML="";
  [...players.values()].sort((a,b)=>b.score-a.score).forEach(p=>{
    const d=document.createElement("div");d.className="scoreline"+(p.id===myId?" me":"");
    d.innerHTML=`<span>${escapeHtml(p.name)}</span><b>${p.score} 分</b>`;
    $("scoreboard").appendChild(d);
  });
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function showNotice(t){const n=$("notice");n.textContent=t;n.classList.remove("hidden");clearTimeout(showNotice.timer);showNotice.timer=setTimeout(()=>n.classList.add("hidden"),1900);}
$("create").onclick=()=>send({type:"create",name:$("name").value.trim()||"玩家"});
$("join").onclick=()=>send({type:"join",code:$("roomCode").value.trim(),name:$("name").value.trim()||"玩家"});
$("start").onclick=()=>send({type:"start"});
$("back").onclick=()=>{send({type:"leave"});location.reload();};
$("again").onclick=()=>{end.classList.add("hidden");hud.classList.add("hidden");waiting.classList.remove("hidden");};

function init3D(){
  scene=new THREE.Scene();scene.background=new THREE.Color(0x91b8c8);scene.fog=new THREE.Fog(0x91b8c8,28,65);
  camera=new THREE.PerspectiveCamera(72,innerWidth/innerHeight,.1,100);camera.position.set(0,1.7,0);
  renderer=new THREE.WebGLRenderer({antialias:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.setSize(innerWidth,innerHeight);renderer.shadowMap.enabled=true;
  renderer.outputColorSpace=THREE.SRGBColorSpace;$("game").appendChild(renderer.domElement);
  scene.add(new THREE.HemisphereLight(0xccecff,0x526174,2));
  const sun=new THREE.DirectionalLight(0xffffff,2.2);sun.position.set(-8,18,7);sun.castShadow=true;scene.add(sun);
  const floor=new THREE.Mesh(new THREE.PlaneGeometry(50,50),new THREE.MeshStandardMaterial({color:0x263b4d,roughness:.85}));floor.rotation.x=-Math.PI/2;floor.receiveShadow=true;scene.add(floor);
  const grid=new THREE.GridHelper(48,48,0x4e7182,0x395263);grid.position.y=.015;scene.add(grid);
  const wallMat=new THREE.MeshStandardMaterial({color:0x243c50,roughness:.8});
  for(const [x,z,sx,sz] of [[0,-24,50,1],[0,24,50,1],[-24,0,1,50],[24,0,1,50]]){
    const w=new THREE.Mesh(new THREE.BoxGeometry(sx,3,sz),wallMat);w.position.set(x,1.5,z);w.castShadow=true;w.receiveShadow=true;scene.add(w);
  }
  const crateMat=new THREE.MeshStandardMaterial({color:0xb16f42});
  for(const [x,z] of [[-12,-5],[11,4],[-4,12],[5,-13],[-15,13],[15,-14]]){
    const c=new THREE.Mesh(new THREE.BoxGeometry(2,2,2),crateMat);c.position.set(x,1,z);c.castShadow=true;c.receiveShadow=true;scene.add(c);
  }
  clock=new THREE.Clock();animate();
}
function makePlayer(p){
  const group=new THREE.Group();
  const color=p.id===myId?0x22c9d9: new THREE.Color().setHSL((playerMeshes.size*.23)%1,.65,.52);
  const body=new THREE.Mesh(new THREE.CapsuleGeometry(.42,.8,4,8),new THREE.MeshStandardMaterial({color,roughness:.55}));
  body.position.y=.9;body.castShadow=true;group.add(body);
  const visor=new THREE.Mesh(new THREE.BoxGeometry(.42,.18,.08),new THREE.MeshStandardMaterial({color:0x101b2b,metalness:.4,roughness:.2}));
  visor.position.set(0,1.35,-.36);group.add(visor);
  const gun=new THREE.Mesh(new THREE.BoxGeometry(.16,.16,.75),new THREE.MeshStandardMaterial({color:0x303a47,metalness:.7,roughness:.3}));
  gun.position.set(.32,1.05,-.52);group.add(gun);
  const ring=new THREE.Mesh(new THREE.TorusGeometry(.55,.035,6,24),new THREE.MeshBasicMaterial({color:p.id===myId?0x4cf3ff:0xffffff}));
  ring.rotation.x=Math.PI/2;ring.position.y=.08;group.add(ring);
  scene.add(group);return group;
}
function syncMeshes(){
  for(const [id,p] of players){
    if(!playerMeshes.has(id))playerMeshes.set(id,makePlayer(p));
    const mesh=playerMeshes.get(id);
    if(id!==myId){mesh.position.set(p.x,0,p.z);mesh.rotation.y=p.yaw;}
    mesh.visible=p.hp>0;
  }
  for(const [id,m] of playerMeshes)if(!players.has(id)){scene.remove(m);playerMeshes.delete(id);}
}
function makeTracer(from,hit){
  const p=players.get(from);if(!p)return;
  const origin=new THREE.Vector3(p.x,1.1,p.z);
  const dir=new THREE.Vector3(-Math.sin(p.yaw),0,-Math.cos(p.yaw));
  const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints([origin,origin.clone().add(dir.multiplyScalar(hit?8:5))]),new THREE.LineBasicMaterial({color:0xffd36b}));
  scene.add(line);setTimeout(()=>{scene.remove(line);line.geometry.dispose();line.material.dispose();},120);
}
function animate(){
  requestAnimationFrame(animate);if(!renderer)return;
  const dt=Math.min(clock.getDelta(),.05);
  const me=players.get(myId);
  if(me&&started){
    const f=(keys.w?1:0)-(keys.s?1:0),r=(keys.d?1:0)-(keys.a?1:0);
    sendInput(f,r);
    camera.position.set(me.x,1.65,me.z);
    camera.rotation.order="YXZ";camera.rotation.y=localYaw;camera.rotation.x=localPitch;
    const mesh=playerMeshes.get(myId);if(mesh){mesh.position.set(me.x,0,me.z);mesh.rotation.y=localYaw;}
  }
  for(const [id,p] of players){if(id===myId)continue;const m=playerMeshes.get(id);if(m){m.position.lerp(new THREE.Vector3(p.x,0,p.z),.35);m.rotation.y=p.yaw;}}
  renderer.render(scene,camera);
}
function sendInput(f,r){
  const now=performance.now();if(now-lastInput<45)return;lastInput=now;
  send({type:"input",forward:f,right:r,yaw:localYaw,shoot:shootHeld});
}
function setKey(k,v){keys[k]=v;}
addEventListener("keydown",e=>{const k=e.key.toLowerCase();if(["w","a","s","d"," "].includes(k)){e.preventDefault();setKey(k,true);}});
addEventListener("keyup",e=>setKey(e.key.toLowerCase(),false));
rendererReady();
function rendererReady(){init3D();}
renderer.domElement.addEventListener("click",()=>{if(started&&innerWidth>700)renderer.domElement.requestPointerLock?.();});
document.addEventListener("pointerlockchange",()=>pointerLocked=document.pointerLockElement===renderer.domElement);
document.addEventListener("mousemove",e=>{if(pointerLocked){localYaw-=e.movementX*.0025;localPitch=Math.max(-1.1,Math.min(1.1,localPitch-e.movementY*.002));}});
renderer.domElement.addEventListener("mousedown",()=>{if(started)shootHeld=true;});
addEventListener("mouseup",()=>shootHeld=false);
let touchX=0;
renderer.domElement.addEventListener("touchstart",e=>{if(e.touches[0])touchX=e.touches[0].clientX;},{passive:true});
renderer.domElement.addEventListener("touchmove",e=>{if(e.touches[0]){const dx=e.touches[0].clientX-touchX;localYaw-=dx*.008;touchX=e.touches[0].clientX;}},{passive:true});
document.querySelectorAll("[data-key]").forEach(b=>{
  const k=b.dataset.key;
  b.addEventListener("touchstart",e=>{e.preventDefault();setKey(k,true);},{passive:false});
  b.addEventListener("touchend",()=>setKey(k,false));
  b.addEventListener("mousedown",()=>setKey(k,true));b.addEventListener("mouseup",()=>setKey(k,false));b.addEventListener("mouseleave",()=>setKey(k,false));
});
$("fire").addEventListener("touchstart",e=>{e.preventDefault();shootHeld=true;},{passive:false});
$("fire").addEventListener("touchend",()=>shootHeld=false);
addEventListener("resize",()=>{if(!camera||!renderer)return;camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight);});
connect();