import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// ------------------------------------------------------------
// Scene / camera / renderer
// ------------------------------------------------------------
const container = document.getElementById('earth-container');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x101827);

const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 100);
camera.position.set(0, 0, 3.35);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
container.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 1.8;
controls.maxDistance = 6;
controls.enablePan = false;

scene.add(new THREE.AmbientLight(0xffffff, 1.25));
const sunlight = new THREE.DirectionalLight(0xffffff, 1.35);
sunlight.position.set(4, 2, 5);
scene.add(sunlight);

// ------------------------------------------------------------
// Earth texture and climate overlay
// ------------------------------------------------------------
const sphereGeometry = new THREE.SphereGeometry(1, 96, 64);
const earthMaterial = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  roughness: 1,
  metalness: 0
});
const earth = new THREE.Mesh(sphereGeometry, earthMaterial);
scene.add(earth);

const climateCanvas = document.createElement('canvas');
climateCanvas.width = 2048;
climateCanvas.height = 1024;
const climateCtx = climateCanvas.getContext('2d', { willReadFrequently: true });
const climateTexture = new THREE.CanvasTexture(climateCanvas);
climateTexture.colorSpace = THREE.SRGBColorSpace;
climateTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();

const climateMaterial = new THREE.MeshBasicMaterial({
  map: climateTexture,
  transparent: true,
  depthWrite: false,
  side: THREE.FrontSide,
  polygonOffset: true,
  polygonOffsetFactor: -1
});
const climateLayer = new THREE.Mesh(new THREE.SphereGeometry(1.006, 96, 64), climateMaterial);
climateLayer.renderOrder = 2;
scene.add(climateLayer);

let landMask = null;
let sourcePixels = null;
let imageReady = false;

const textureLoader = new THREE.TextureLoader();
textureLoader.load(
  './earth.jpg',
  (texture) => {
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    earthMaterial.map = texture;
    earthMaterial.needsUpdate = true;

    // Use the supplied equirectangular image to build an approximate land mask.
    // Deep blue pixels are treated as ocean; non-blue pixels as land.
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = climateCanvas.width;
    sourceCanvas.height = climateCanvas.height;
    const sourceCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    sourceCtx.drawImage(texture.image, 0, 0, sourceCanvas.width, sourceCanvas.height);
    sourcePixels = sourceCtx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height).data;
    landMask = new Uint8Array(sourceCanvas.width * sourceCanvas.height);

    for (let p = 0; p < landMask.length; p++) {
      const i = p * 4;
      const r = sourcePixels[i];
      const g = sourcePixels[i + 1];
      const b = sourcePixels[i + 2];
      const isDeepBlueOcean = b > r * 1.22 && b > g * 1.10 && b > 55;
      landMask[p] = isDeepBlueOcean ? 0 : 1;
    }

    imageReady = true;
    updateClimate();
    console.log('地球画像と陸地マスクを読み込みました');
  },
  undefined,
  (error) => {
    console.error('earth.jpg を読み込めませんでした。ファイル名と配置を確認してください。', error);
  }
);

// Smooth transition helper.
function smoothstep(edge0, edge1, x) {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

// ------------------------------------------------------------
// Climate model (educational simplified model, not a forecast)
// ------------------------------------------------------------
function updateClimateOverlay(temp, rain, hours) {
  if (!imageReady || !landMask || !sourcePixels) return;

  const w = climateCanvas.width;
  const h = climateCanvas.height;
  const frame = climateCtx.createImageData(w, h);
  const out = frame.data;

  for (let y = 0; y < h; y++) {
    const latitude = 90 - (y / (h - 1)) * 180;
    const absLat = Math.abs(latitude);
    const lat01 = absLat / 90;
    const tropical = 1 - smoothstep(12, 38, absLat);
    const midLat = smoothstep(18, 38, absLat) * (1 - smoothstep(55, 72, absLat));

    // A latitude-based background temperature, adjusted by the global slider.
    const localTemp = temp - lat01 * 34 + 7 * tropical;
    // Regional rainfall variation: wet tropics, drier subtropics, variable mid-latitudes.
    const regionalRain = rain * (0.48 + 0.78 * tropical + 0.22 * midLat);
    // More sunlight increases drying pressure, especially in warm areas.
    const drying = (hours / 3500) * (0.45 + Math.max(0, localTemp) / 35);

    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const i = p * 4;
      if (!landMask[p]) continue; // leave ocean completely untouched

      // Small broad regional variation prevents perfectly straight latitude stripes.
      const lonWave = Math.sin((x / w) * Math.PI * 8 + y * 0.012) * 0.12;
      const localRain = regionalRain * (1 + lonWave);
      const dryness = (1 - Math.min(localRain / 1800, 1)) * 0.62 + drying * 0.38;

      // Color and opacity of the environmental layer.
      let cr = 0, cg = 0, cb = 0, alpha = 0;

      // Snow / ice expands in colder places and retreats as temperature rises.
      const ice = Math.max(
        smoothstep(1, -9, localTemp) * 0.72,
        smoothstep(72, 88, absLat) * smoothstep(22, 5, temp) * 0.88
      );
      if (ice > 0.08) {
        cr = 225; cg = 243; cb = 255;
        alpha = Math.max(alpha, ice * 0.78);
      }

      // Warm, wet regions: forest. Very low rainfall / strong sun: dry land.
      const warm = smoothstep(4, 22, localTemp);
      const wet = smoothstep(450, 1500, localRain);
      const dry = smoothstep(0.48, 0.86, dryness);
      const forest = warm * wet * (1 - ice);
      const desert = warm * dry * (1 - ice);
      const grass = warm * (1 - Math.max(forest, desert)) * (1 - ice);

      // Blend environmental categories, with stronger alpha where the condition is clear.
      const total = forest + desert + grass;
      if (total > 0.03) {
        const fr = 24, fg = 126, fb = 70;       // forest green
        const dr = 211, dg = 157, db = 75;      // dryland ochre
        const gr = 151, gg = 164, gb = 76;      // grassland olive
        const nonIce = Math.max(0, 1 - ice * 0.95);
        const weights = forest + desert + grass;
        const r = (fr * forest + dr * desert + gr * grass) / weights;
        const g = (fg * forest + dg * desert + gg * grass) / weights;
        const b = (fb * forest + db * desert + gb * grass) / weights;
        const envAlpha = Math.min(0.48, (0.16 + total * 0.22) * nonIce);

        // Combine the vegetation tint with the snow layer if both are present.
        const combinedAlpha = envAlpha + alpha * (1 - envAlpha);
        cr = (r * envAlpha + cr * alpha * (1 - envAlpha)) / combinedAlpha;
        cg = (g * envAlpha + cg * alpha * (1 - envAlpha)) / combinedAlpha;
        cb = (b * envAlpha + cb * alpha * (1 - envAlpha)) / combinedAlpha;
        alpha = combinedAlpha;
      }

      out[i] = cr;
      out[i + 1] = cg;
      out[i + 2] = cb;
      out[i + 3] = Math.round(Math.min(alpha, 0.82) * 255);
    }
  }

  climateCtx.putImageData(frame, 0, 0);
  climateTexture.needsUpdate = true;
}

// ------------------------------------------------------------
// UI
// ------------------------------------------------------------
const tempSlider = document.getElementById('temperature');
const rainSlider = document.getElementById('rainfall');
const sunSlider = document.getElementById('sunlight');
const tempValue = document.getElementById('temp-value');
const rainValue = document.getElementById('rain-value');
const sunValue = document.getElementById('sun-value');
const result = document.getElementById('result');

function updateClimate() {
  const temp = Number(tempSlider.value);
  const rain = Number(rainSlider.value);
  const hours = Number(sunSlider.value);

  tempValue.textContent = temp;
  rainValue.textContent = rain;
  sunValue.textContent = hours;

  updateClimateOverlay(temp, rain, hours);

  let summary;
  if (temp <= 2) summary = '低温化により雪・氷の範囲が広がりやすい状態';
  else if (temp >= 25 && rain < 700) summary = '高温・少雨により乾燥地が広がりやすい状態';
  else if (temp >= 20 && rain >= 1600) summary = '高温・多雨により森林が広がりやすい状態';
  else if (rain < 500) summary = '少雨により乾燥地が広がりやすい状態';
  else summary = '気温・水分条件に応じて植生帯が分布する状態';

  result.innerHTML = `<strong>環境シミュレーション</strong><br>${summary}<br>気温：${temp} ℃<br>年間降水量：${rain} mm<br>年間日照時間：${hours} 時間`;
}

tempSlider.addEventListener('input', updateClimate);
rainSlider.addEventListener('input', updateClimate);
sunSlider.addEventListener('input', updateClimate);
updateClimate();

// ------------------------------------------------------------
// Render loop / responsive resize
// ------------------------------------------------------------
function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}
animate();

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});
