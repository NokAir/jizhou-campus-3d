import { bindFloatingStick } from './input.js';
import { createLighting } from './lighting.js';
import {
  Scene, PerspectiveCamera, WebGLRenderer, Vector3, Color, FogExp2, HemisphereLight, DirectionalLight,
  Mesh, PlaneGeometry, MeshStandardMaterial, EquirectangularReflectionMapping,
  SRGBColorSpace, ACESFilmicToneMapping, PCFShadowMap, RepeatWrapping, TextureLoader,
  OrbitControls, GLTFLoader, Box3
} from './vendor/campus-three.js';

const stage = document.querySelector('#stage');
const statusBox = document.querySelector('#status');
const statusText = document.querySelector('#status-text');
const progress = document.querySelector('#progress');
const buttons = [...document.querySelectorAll('#views button')];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const coarse = matchMedia('(pointer:coarse)').matches;
const lightingPanel = document.querySelector('.lighting');
const modelPath = './assets/campus-fast.glb';
let renderingStarted = false;
const plan = (x,y,z) => new Vector3((x-705)*.715,z,(y-810)*.715);
const points = {
  north: {eye:plan(687.1,820.9,2.15), focus:plan(688,843.0,5.8), fov:65},
  track: {eye:plan(807,532,4.6), focus:plan(736,562,4.6), fov:61},
};
const materialIDs = {asphalt:'clean_asphalt',athletics:'rubberized_track',hex_pavers:'hexagonal_concrete_paving',understory:'leafy_grass'};
// Measured scan widths (m); replace any of them via the texture manifest without editing geometry.
const scanWidths = {clean_asphalt:2.1,rubberized_track:2,hexagonal_concrete_paving:1.6,leafy_grass:2};
let activeView='overview', tween=null, campusBounds, ready=false, needsDraw=true;
let renderer, scene, camera, controls, lighting;
const dirty=()=>{needsDraw=true;};
function fail(message){
  statusBox.hidden=false;statusText.textContent=message;progress.hidden=true;
  document.querySelector('#retry').hidden=false;
  stage.dataset.state='error';
}
function updateDownload(received, total) {
  if (!total || received >= total) {
    progress.removeAttribute('value');
    return;
  }
  progress.max = total;
  progress.value = received;
}
async function loadModel(loader) {
  const controller = new AbortController();
  let timeout;
  const resetTimeout = () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => controller.abort(), 18000);
  };
  try {
    resetTimeout();
    const response = await fetch(modelPath, {signal:controller.signal});
    if (!response.ok) throw Error('下载校园模型失败');
    const reader = response.body?.getReader();
    let modelBytes;
    if (reader) {
      const expected = Number(response.headers.get('content-encoding') ? 0 : response.headers.get('content-length'));
      const chunks = [];
      let count = 0;
      while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        resetTimeout();
        chunks.push(value);
        count += value.byteLength;
        updateDownload(count, expected);
      }
      const joined = new Uint8Array(count);
      let offset = 0;
      for (const chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      modelBytes = joined.buffer;
    } else {
      modelBytes = await response.arrayBuffer();
    }
    statusText.textContent = '正在绘制 3D 校园…';
    progress.removeAttribute('value');
    await new Promise(resolve => setTimeout(resolve, 0));
    return await loader.parseAsync(modelBytes, './assets/');
  } finally {
    clearTimeout(timeout);
  }
}
document.querySelector('#retry').onclick=()=>location.reload();
async function summerSky(){
  // The panorama is aligned to the real sun in our Blender scene. Its stored
  // radiance is scaled to one quarter so the mobile texture stays under 200 KB.
  const texture=await new TextureLoader().loadAsync('./assets/summer-sky.jpg');
  texture.colorSpace=SRGBColorSpace;
  texture.mapping=EquirectangularReflectionMapping;
  return texture;
}
function overview(){
  const c=campusBounds.getCenter(new Vector3()), size=campusBounds.getSize(new Vector3());
  // View mostly from the west so the long campus / playing field axis runs across landscape screens.
  const narrow=camera.aspect<.9, direction=narrow?new Vector3(.04,1.83,.46):new Vector3(1,.87,.30);
  const target=c.clone();target.y=1;
  const h=narrow?44:38;
  const verticalFov=h*Math.PI/180;
  const dir=direction.clone().normalize(), right=new Vector3().crossVectors(new Vector3(0,1,0),dir).normalize(), up=new Vector3().crossVectors(dir,right).normalize();
  let distance=0;
  for(const x of [campusBounds.min.x,campusBounds.max.x])
    for(const z of [campusBounds.min.z,campusBounds.max.z])
      for(const y of [0,Math.min(size.y,23)]) {
        const off=new Vector3(x,y,z).sub(target);
        const v=Math.abs(off.dot(up))/Math.tan(verticalFov/2);
        const u=Math.abs(off.dot(right))/(Math.tan(verticalFov/2)*camera.aspect);
        distance=Math.max(distance,off.dot(dir)+Math.max(u,v));
      }
  return {eye:target.clone().addScaledVector(dir,distance*(narrow?1.06:1.035)),focus:target,fov:h};
}
function setView(name, immediate=false){
  if(!ready)return;
  const p=name==='overview'?overview():points[name];
  if(!p)return;
  let fov=p.fov;
  if(name!=='overview' && camera.aspect<.9) fov=Math.min(87,fov+14);
  activeView=name;
  buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===name)));
  controls.update();
  if(immediate||reducedMotion.matches){
    camera.position.copy(p.eye);controls.target.copy(p.focus);camera.fov=fov;camera.updateProjectionMatrix();tween=null;controls.update();
  }else{
    tween={start:performance.now(),from:camera.position.clone(),to:p.eye,old:controls.target.clone(),target:p.focus,f0:camera.fov,fov};
  }
  dirty();
}
function draw(now){
  if(document.hidden||!ready)return;
  if(lighting?.tick(now))dirty();
  if(tween){
    const t=Math.min(1,(now-tween.start)/770), k=t*t*(3-2*t);
    camera.position.lerpVectors(tween.from,tween.to,k); controls.target.lerpVectors(tween.old,tween.target,k);
    camera.fov=tween.f0+(tween.fov-tween.f0)*k;
    camera.updateProjectionMatrix();dirty();
    if(t===1)tween=null;
  }
  controls.update();
  const depth= Math.max(.13,Math.min(22,camera.position.distanceTo(controls.target)*.038));
  if(Math.abs(depth-camera.near)>.025){camera.near=depth;camera.updateProjectionMatrix();dirty();}
  if(needsDraw){renderer.render(scene,camera);needsDraw=false;}
}
async function run(){
  renderer=new WebGLRenderer({antialias:true,alpha:false,powerPreference:'high-performance'});
  stage.append(renderer.domElement);
  renderer.domElement.setAttribute('aria-label','可旋转的校园模型');
  renderer.domElement.tabIndex=0;
  renderer.outputColorSpace=SRGBColorSpace;renderer.toneMapping=ACESFilmicToneMapping;renderer.toneMappingExposure=1.04;
  renderer.setPixelRatio(Math.min(devicePixelRatio,coarse?1.20:1.75));
  renderer.shadowMap.enabled=false;
  renderer.shadowMap.type=PCFShadowMap;
  renderer.shadowMap.autoUpdate=false;
  scene=new Scene();
  scene.background=new Color(0xbfd3dd);
  const skyRequest=summerSky().catch(error=>{
    console.warn('白天天空未载入',error);
    return null;
  });
  scene.fog=new FogExp2(0xd8e2db,.00038);
  camera=new PerspectiveCamera(40,1,.12,2500);
  controls=new OrbitControls(camera,renderer.domElement);
  controls.enableDamping=true;controls.dampingFactor=.13;
  controls.minDistance=1.8;controls.maxDistance=1550;
  controls.maxPolarAngle=Math.PI*.492;
  bindFloatingStick({camera,controls,canvas:renderer.domElement,onInput:()=>{tween=null;dirty();}});
  controls.addEventListener('change',dirty);
  controls.addEventListener('start',()=>{tween=null;});
  controls.listenToKeyEvents(renderer.domElement);
  const hemi=new HemisphereLight(0xe2ecff,0xa4a081,.73);scene.add(hemi);
  const sun=new DirectionalLight(0xffead2,2.45);
  sun.position.set(-198,296,-184);sun.castShadow=true;
  sun.shadow.mapSize.setScalar(coarse?2048:4096);
  Object.assign(sun.shadow.camera,{left:-248,right:248,top:279,bottom:-279,near:1,far:880});
  sun.shadow.camera.updateProjectionMatrix();sun.shadow.bias=-.00015;sun.shadow.normalBias=.087;
  scene.add(sun,sun.target);
  const soil=new Mesh(new PlaneGeometry(4600,4600),new MeshStandardMaterial({color:0xc5c8b8,roughness:1}));
  soil.rotation.x=-Math.PI/2;soil.position.y=-3.9;soil.receiveShadow=true;scene.add(soil);
  new ResizeObserver(()=>{
    const w=stage.clientWidth,h=stage.clientHeight;
    renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();
    if(ready&&activeView==='overview')setView('overview',true);
    dirty();
  }).observe(stage);
  renderer.domElement.addEventListener('webglcontextlost',event=>{event.preventDefault();fail('当前图形会话已中断');});
  renderer.setAnimationLoop(draw);
  const loader=new GLTFLoader();
  const { MeshoptDecoder }=await import('./vendor/meshopt_decoder.module.js');
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf=await loadModel(loader);
  const model=gltf.scene, bounds=new Box3().setFromObject(model);
  if(bounds.isEmpty())throw Error('空模型');
  campusBounds=bounds;
  const materials=new Set();
  model.traverse(o=>{
    if(!o.isMesh)return;
    const mats=Array.isArray(o.material)?o.material:[o.material];
    mats.forEach(m=>materials.add(m));
    o.castShadow=true;o.receiveShadow=true;
  });
  scene.add(model);
  camera.aspect=stage.clientWidth/stage.clientHeight;
  renderer.setSize(stage.clientWidth,stage.clientHeight,false);
  ready=true;setView('overview',true);
  for(const b of buttons)b.onclick=()=>setView(b.dataset.view);
  document.querySelector('#reset').onclick=()=>setView('overview');
  document.addEventListener('visibilitychange',dirty);
  // Present an interactive daylight frame before decoding textures or compiling the night shaders.
  renderer.render(scene,camera);
  renderingStarted=true;
  clearTimeout(window.campusLoadTimer);
  stage.dataset.state='ready';
  statusBox.hidden=true;
  await new Promise(resolve => setTimeout(resolve, 70));

  const textureLoader=new TextureLoader(), textureSets=new Map();
  const optionalMissing=[];
  async function textureSet(id){
    if(textureSets.has(id))return textureSets.get(id);
    const promise=Promise.all(['color','normal','arm'].map(async (channel)=>{
      const tex=await textureLoader.loadAsync('./materials/'+id+'/'+channel+'.webp');
      tex.colorSpace=channel==='color'?SRGBColorSpace:'';
      tex.wrapS=tex.wrapT=RepeatWrapping;
      tex.repeat.setScalar(1/(scanWidths[id]||2));
      tex.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());
      tex.flipY=false;return tex;
    }));
    textureSets.set(id,promise);return promise;
  }
  const loadMaterials = Promise.all([...materials].map(async m=>{
    const id=m.userData.polyHaven||materialIDs[m.name];
    if(m.name==='glass'){m.metalness=.32;m.roughness=.22;m.envMapIntensity=1.08;}
    if(m.name==='water'){m.roughness=.23;m.metalness=.20;}
    if(!id)return;
    try{
      const [color,normal,arm]=await textureSet(id);
      m.map=color;
      // Vertex colours already carry measured surface tints. Lift the scans into a neutral modulation range.
      m.color.setScalar(id==='rubberized_track'?3.4:id==='clean_asphalt'?4.0:id==='leafy_grass'?1.93:1.40);
      m.normalMap=normal;m.normalScale.setScalar(id==='rubberized_track'?.22:.36);
      m.roughnessMap=arm;m.roughness=1;m.metalness=0;
      // ARM is shared by reference. AO uses the same zero-indexed UV channel.
      m.aoMap=arm;m.aoMapIntensity=.46;
      m.needsUpdate=true;dirty();
    }catch(error){console.warn('材质载入失败',id,error);optionalMissing.push(id);}
  }));
  loadMaterials.then(()=>{
    stage.dataset.materials=String(textureSets.size-optionalMissing.length);
  });
  const daySky=await skyRequest;
  if(daySky){
    scene.background=daySky;
    scene.backgroundIntensity=3.25;
    renderer.shadowMap.enabled=true;renderer.shadowMap.needsUpdate=true;
    dirty();
    try {
      lighting=await createLighting({scene,renderer,sun,hemi,model,soil,daySky,dirty});
      lightingPanel.disabled=false;
      document.querySelector('#lighting-status').hidden=true;
    } catch(error) {
      console.warn('昼夜资源未载入',error);
      document.querySelector('#lighting-status').textContent='昼夜资源暂未载入';
    }
  } else {
    document.querySelector('#lighting-status').textContent='昼夜资源暂未载入';
  }
  dirty();
}
run().catch(error=>{
  console.error(error);
  if(!renderingStarted)fail(error.name==='AbortError'?'模型下载中断，请重新载入。':'3D 模型未能载入，请重新载入。');
});
