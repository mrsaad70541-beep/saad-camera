/* كاميرا مستر سعد — camera app
   Live GPU look (skin/detail/grade) + face landmarks + auto audio cleanup + recorder. */

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ------------------------------------------------------------------ state */
const DEFAULTS = {
  facing: 'user',
  mode: 'video',
  look: 1,
  quality: 'auto',
  smooth: 0.55,
  detail: 0.45,
  frontFix: true,
  mirror: true,
  audioEnhance: true,
  grid: false,
  faceAI: true,
};
const state = { ...DEFAULTS };
try {
  const saved = JSON.parse(localStorage.getItem('saadcam.v1') || '{}');
  Object.assign(state, saved);
} catch (e) {}
const persist = () => { try { localStorage.setItem('saadcam.v1', JSON.stringify(state)); } catch (e) {} };

/* ------------------------------------------------------------------ dom */
const video = $('src');
const canvas = $('view');
const badge = $('badge');
const gridEl = $('grid');
const hintEl = $('hint');
const toastEl = $('toast');
const recHud = $('recHud');
const recTime = $('recTime');
const micLevel = $('miclevel');
const btnRec = $('btnRec');
const btnMode = $('btnMode');
const btnFlip = $('btnFlip');
const btnTorch = $('btnTorch');
const btnSettings = $('btnSettings');
const sheet = $('sheet');
const resultEl = $('result');
const resMedia = $('resMedia');
const resInfo = $('resInfo');
const thumbImg = $('thumbImg');
const zoomRow = $('zoomRow');

/* ------------------------------------------------------------------ tiny ui helpers */
let toastT = 0;
function toast(msg, ms = 2200) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastT);
  toastT = setTimeout(() => toastEl.classList.add('hidden'), ms);
}
let hintT = 0, lastHint = 0;
function hint(msg, ms = 2400) {
  const now = Date.now();
  if (now - lastHint < 7000) return;
  lastHint = now;
  hintEl.textContent = msg;
  hintEl.classList.remove('hidden');
  clearTimeout(hintT);
  hintT = setTimeout(() => hintEl.classList.add('hidden'), ms);
}

/* ------------------------------------------------------------------ renderer */
const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUV;
void main(){ vUV = vec2(aPos.x*0.5+0.5, 0.5 - aPos.y*0.5); gl_Position = vec4(aPos,0.0,1.0); }`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 fragColor;

uniform sampler2D uTex;
uniform vec2  uTexel;
uniform vec2  uFaceC;
uniform vec2  uFaceR;
uniform float uHasFace;
uniform vec2  uEyeL;
uniform vec2  uEyeR;
uniform vec2  uMouth;
uniform float uSmooth;
uniform float uDetail;
uniform float uGrade;
uniform float uDistort;
uniform float uCrop;
uniform float uMirror;

const vec3 LW = vec3(0.299,0.587,0.114);

float skinMask(vec3 c){
  float y  = dot(c, LW);
  float cb = -0.168736*c.r - 0.331264*c.g + 0.5*c.b + 0.5;
  float cr =  0.5*c.r - 0.418688*c.g - 0.081312*c.b + 0.5;
  float m = smoothstep(0.26,0.33,cb) * (1.0 - smoothstep(0.50,0.57,cb));
  m *= smoothstep(0.49,0.55,cr) * (1.0 - smoothstep(0.67,0.74,cr));
  m *= smoothstep(0.10,0.22,y);
  return clamp(m, 0.0, 1.0);
}

vec3 epf(vec2 uv, vec3 c0, float rad, float k){
  float l0 = dot(c0, LW);
  vec3 acc = c0;
  float wsum = 1.0;
  for (int i=0;i<8;i++){
    float a = float(i) * 0.7853982;
    vec2 dir = vec2(cos(a), sin(a));
    for (int s=1;s<=2;s++){
      vec3 sc = texture(uTex, uv + dir * uTexel * rad * float(s)).rgb;
      float dl = abs(dot(sc, LW) - l0);
      float w = exp(-dl * k) * (s == 1 ? 1.0 : 0.7);
      acc += sc * w;
      wsum += w;
    }
  }
  return acc / wsum;
}

void main(){
  vec2 uv = vUV;
  if (uMirror > 0.5) uv.x = 1.0 - uv.x;

  vec2 p = uv - 0.5;
  p /= uCrop;
  float r2 = dot(p, p);
  p *= (1.0 + uDistort * r2);
  if (uHasFace > 0.5) {
    vec2 d = p - (uFaceC - 0.5);
    float rr = length(d / max(uFaceR, vec2(1e-4)));
    float w = 1.0 - smoothstep(0.55, 1.25, rr);
    p = (uFaceC - 0.5) + d * (1.0 + uDistort * 0.9 * w);
  }
  uv = p + 0.5;
  uv = clamp(uv, vec2(0.0015), vec2(0.9985));

  vec3 c = texture(uTex, uv).rgb;

  float fm = 1.0;
  if (uHasFace > 0.5) {
    vec2 q = (uv - uFaceC) / max(uFaceR, vec2(1e-4));
    fm = 1.0 - smoothstep(0.72, 1.12, length(q));
  }

  float sm = skinMask(c) * fm * uSmooth;
  vec3 wide = epf(uv, c, 1.7, 55.0);
  vec3 fine = epf(uv, c, 0.85, 16.0);

  vec3 col = mix(c, wide, sm);
  vec3 hp = c - fine;
  col += hp * uDetail * 0.85 * (1.0 - 0.55 * sm);

  if (uHasFace > 0.5) {
    float e = 1.0 - smoothstep(0.0, 0.05, length(uv - uEyeL));
    e += 1.0 - smoothstep(0.0, 0.05, length(uv - uEyeR));
    e += 0.7 * (1.0 - smoothstep(0.0, 0.04, length(uv - uMouth)));
    col += hp * e * 0.5;
  }

  col = clamp(col, 0.0, 1.0);
  float g = uGrade;
  if (g > 0.001) {
    float skin2 = skinMask(col);
    col = mix(col, smoothstep(0.0, 1.0, col), 0.26 * g);
    float l = dot(col, LW);
    col = mix(vec3(l), col, 1.0 + 0.11 * g);
    col += vec3(0.006, 0.002, -0.003) * g * (0.45 + 0.55 * l);
    col = mix(col, col * 0.97 + 0.022, 0.24 * g * (1.0 - l));
    col = mix(col, mix(col, vec3(dot(col, LW)), 0.22), skin2 * 0.6 * g);
    col = clamp(col, 0.0, 1.0);
  }

  fragColor = vec4(col, 1.0);
}`;

class Renderer {
  constructor(canvasEl) {
    this.canvas = canvasEl;
    const gl = canvasEl.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: true, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('no-webgl2');
    this.gl = gl;
    this.prog = this._program(VERT, FRAG);
    gl.useProgram(this.prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(this.prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.u = {};
    for (const n of ['uTexel','uFaceC','uFaceR','uHasFace','uEyeL','uEyeR','uMouth',
                     'uSmooth','uDetail','uGrade','uDistort','uCrop','uMirror','uTex']) {
      this.u[n] = gl.getUniformLocation(this.prog, n);
    }
    gl.uniform1i(this.u.uTex, 0);
    gl.viewport(0, 0, canvasEl.width, canvasEl.height);
  }
  _shader(type, src) {
    const gl = this.gl, s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
    return s;
  }
  _program(v, f) {
    const gl = this.gl, p = gl.createProgram();
    gl.attachShader(p, this._shader(gl.VERTEX_SHADER, v));
    gl.attachShader(p, this._shader(gl.FRAGMENT_SHADER, f));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
    return p;
  }
  resize(w, h) {
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w; this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }
  render(source, w, h, P) {
    const gl = this.gl;
    this.resize(w, h);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.useProgram(this.prog);
    gl.uniform2f(this.u.uTexel, 1 / w, 1 / h);
    gl.uniform2f(this.u.uFaceC, P.face.cx, P.face.cy);
    gl.uniform2f(this.u.uFaceR, Math.max(P.face.rx, 1e-4), Math.max(P.face.ry, 1e-4));
    gl.uniform1f(this.u.uHasFace, P.face.on ? 1 : 0);
    gl.uniform2f(this.u.uEyeL, P.face.eyeL[0], P.face.eyeL[1]);
    gl.uniform2f(this.u.uEyeR, P.face.eyeR[0], P.face.eyeR[1]);
    gl.uniform2f(this.u.uMouth, P.face.mouth[0], P.face.mouth[1]);
    gl.uniform1f(this.u.uSmooth, P.smooth);
    gl.uniform1f(this.u.uDetail, P.detail);
    gl.uniform1f(this.u.uGrade, P.grade);
    gl.uniform1f(this.u.uDistort, P.distort);
    gl.uniform1f(this.u.uCrop, P.crop);
    gl.uniform1f(this.u.uMirror, P.mirror ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

/* ------------------------------------------------------------------ face tracker */
const face = {
  ready: false, failed: false, landmarker: null,
  box: null,          // {cx,cy,rx,ry,eyeL,eyeR,mouth,w,h}
  lastRun: 0, busy: false, lastDetectMs: 0,
};
const faceCanvas = document.createElement('canvas');
faceCanvas.width = 180; faceCanvas.height = 320;
const faceCtx = faceCanvas.getContext('2d', { willReadFrequently: false });

function fitFaceCanvas(vw, vh) {
  const s = Math.min(320 / vw, 320 / vh);
  const w = Math.max(64, Math.round(vw * s));
  const h = Math.max(64, Math.round(vh * s));
  if (faceCanvas.width !== w || faceCanvas.height !== h) { faceCanvas.width = w; faceCanvas.height = h; }
}

async function initFaceAI() {
  if (face.ready || face.failed || !state.faceAI) return;
  try {
    const mod = await import('./vision_bundle.mjs');
    const fileset = await mod.FilesetResolver.forVisionTasks('./');
    let lm = null;
    for (const delegate of ['GPU', 'CPU']) {
      try {
        lm = await mod.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: './face_landmarker.task', delegate },
          runningMode: 'VIDEO', numFaces: 1,
          outputFaceBlendshapes: false, outputFacialTransformationMatrixes: false,
        });
        break;
      } catch (e) { /* next */ }
    }
    if (!lm) throw new Error('landmarker failed');
    face.landmarker = lm;
    face.ready = true;
  } catch (e) {
    face.failed = true;
    console.warn('face AI unavailable:', e && e.message);
  }
}

let faceDeferred = false;
function maybeInitFaceAI() {
  if (!state.faceAI || face.ready || face.failed) return;
  const c = navigator.connection || {};
  if (c.saveData) return;
  if (c.type === 'cellular') { faceDeferred = true; return; }   // don't pull 18MB on mobile data
  setTimeout(() => initFaceAI(), 1200);
}

function trackFace(now) {
  if (!face.ready || face.busy) return;
  if (now - face.lastRun < 90) return;             // ~11 fps
  if (!video.videoWidth) return;
  face.lastRun = now;
  face.busy = true;
  try {
    const vw = video.videoWidth, vh = video.videoHeight;
    fitFaceCanvas(vw, vh);
    faceCtx.drawImage(video, 0, 0, faceCanvas.width, faceCanvas.height);
    const t0 = performance.now();
    const res = face.landmarker.detectForVideo(faceCanvas, now);
    face.lastDetectMs = performance.now() - t0;
    const pts = res && res.faceLandmarks && res.faceLandmarks[0];
    if (!pts || !pts.length) { face.box = null; }
    else {
      let minx = 1, miny = 1, maxx = 0, maxy = 0;
      for (const p of pts) {
        if (p.x < minx) minx = p.x; if (p.x > maxx) maxx = p.x;
        if (p.y < miny) miny = p.y; if (p.y > maxy) maxy = p.y;
      }
      const cx = (minx + maxx) / 2, cy = (miny + maxy) / 2;
      const rx = (maxx - minx) * 0.62, ry = (maxy - miny) * 0.62;
      const at = (i) => (pts[i] ? [pts[i].x, pts[i].y] : null);
      const iris = [at(468), at(473)].filter(Boolean);
      const eyeL = iris[0] || (at(33) && at(133) ? [(at(33)[0] + at(133)[0]) / 2, (at(33)[1] + at(133)[1]) / 2] : [cx - rx * 0.35, cy - ry * 0.15]);
      const eyeR = iris[1] || (at(362) && at(263) ? [(at(362)[0] + at(263)[0]) / 2, (at(362)[1] + at(263)[1]) / 2] : [cx + rx * 0.35, cy - ry * 0.15]);
      const mouth = at(13) && at(14) ? [(at(13)[0] + at(14)[0]) / 2, (at(13)[1] + at(14)[1]) / 2] : [cx, cy + ry * 0.5];
      face.box = { cx, cy, rx, ry, eyeL, eyeR, mouth, w: maxx - minx, h: maxy - miny };
    }
  } catch (e) {
    face.failed = true;
  } finally {
    face.busy = false;
  }
}

/* ------------------------------------------------------------------ audio */
let audioCtx = null, audioDest = null, gateNode = null, analyser = null, micRaf = 0;
const audioState = { level: 0 };

async function buildAudio(stream) {
  teardownAudio();
  if (!stream.getAudioTracks().length) { audioDest = null; return; }
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
    if (audioCtx.state === 'suspended') { try { await audioCtx.resume(); } catch (e) {} }
    const srcNode = audioCtx.createMediaStreamSource(new MediaStream([stream.getAudioTracks()[0]]));

    const hp = audioCtx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 88; hp.Q.value = 0.7;
    const shelf = audioCtx.createBiquadFilter(); shelf.type = 'lowshelf'; shelf.frequency.value = 190; shelf.gain.value = -1.5;
    const pres = audioCtx.createBiquadFilter(); pres.type = 'peaking'; pres.frequency.value = 3100; pres.Q.value = 1.0; pres.gain.value = 3.0;
    const air = audioCtx.createBiquadFilter(); air.type = 'highshelf'; air.frequency.value = 8200; air.gain.value = 1.5;
    const comp = audioCtx.createDynamicsCompressor();
    comp.threshold.value = -24; comp.knee.value = 12; comp.ratio.value = 3; comp.attack.value = 0.004; comp.release.value = 0.16;
    gateNode = audioCtx.createGain(); gateNode.gain.value = 1;
    const lim = audioCtx.createDynamicsCompressor();
    lim.threshold.value = -2; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.05;

    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    audioDest = audioCtx.createMediaStreamDestination();

    srcNode.connect(analyser);
    if (state.audioEnhance) {
      srcNode.connect(hp); hp.connect(shelf); shelf.connect(pres); pres.connect(air);
      air.connect(comp); comp.connect(gateNode);
    } else {
      srcNode.connect(gateNode);
    }
    gateNode.connect(lim);
    lim.connect(audioDest);

    const buf = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (!analyser) return;
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      audioState.level = rms;
      const db = 20 * Math.log10(rms + 1e-8);
      const target = db < -55 ? 0.12 : (db < -45 ? 0.45 : 1);
      if (gateNode) gateNode.gain.setTargetAtTime(target, audioCtx.currentTime, 0.06);
      micLevel.style.width = clamp(Math.pow(rms, 0.35) * 140, 0, 100) + '%';
      micRaf = requestAnimationFrame(tick);
    };
    micRaf = requestAnimationFrame(tick);
  } catch (e) {
    console.warn('audio chain failed', e);
    audioDest = null;
  }
}
function teardownAudio() {
  if (micRaf) cancelAnimationFrame(micRaf), micRaf = 0;
  if (audioCtx) { try { audioCtx.close(); } catch (e) {} }
  audioCtx = null; audioDest = null; gateNode = null; analyser = null;
  micLevel.style.width = '0%';
}

/* ------------------------------------------------------------------ camera */
let stream = null, track = null, renderer = null, rafId = 0;
const info = { w: 0, h: 0, fps: 30, maxW: 0, maxH: 0, maxFps: 0, label: '', zoom: null, torch: false, caps: null };

const PRESETS = { auto: { w: 3840, h: 2160, fps: 30 }, 1080: { w: 1920, h: 1080, fps: 60 }, 720: { w: 1280, h: 720, fps: 30 } };

function showBlocker(title, msg) {
  $('blockTitle').textContent = title;
  $('blockMsg').textContent = msg;
  $('blocker').classList.remove('hidden');
}
function hideBlocker() { $('blocker').classList.add('hidden'); }

async function openCamera() {
  hideBlocker();
  stopRecIfAny();
  teardownStream();
  const preset = PRESETS[state.quality] || PRESETS.auto;
  const videoC = {
    facingMode: state.facing === 'user' ? { ideal: 'user' } : { ideal: 'environment' },
    width: { ideal: preset.w }, height: { ideal: preset.h }, frameRate: { ideal: preset.fps },
  };
  const audioOn = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
  const audioOff = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

  let s = null, lastErr = null;
  for (const audio of [state.audioEnhance ? audioOn : audioOff, false]) {
    try { s = await navigator.mediaDevices.getUserMedia({ video: videoC, audio }); break; }
    catch (e) { lastErr = e; if (e.name === 'NotAllowedError' || e.name === 'SecurityError') break; }
  }
  if (!s) {
    const n = lastErr && lastErr.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') {
      showBlocker('محتاج إذن الكاميرا', 'اضغط على أيقونة القفل اللي جنب العنوان في كروم ← أذونات الموقع ← اسمح بالكاميرا والمايك، وبعدين اضغط «جرّب تاني».');
    } else if (n === 'NotFoundError') {
      showBlocker('الكاميرا مش مفتوحة', 'ممكن تكون مقفولة لتطبيق تاني شغال، أو الإذن مرفوض. اضغط على القفل اللي جنب العنوان في كروم ← أذونات الموقع ← اسمح بالكاميرا، واقفل أي تطبيق تاني شغال بالكاميرا، وبعدين «جرّب تاني».');
    } else {
      showBlocker('الكاميرا مش راضية تفتح', 'اقفل أي تطبيق تاني شغال بالكاميرا، وبعدين اضغط «جرّب تاني». (' + (n || 'خطأ') + ')');
    }
    return false;
  }

  stream = s;
  track = s.getVideoTracks()[0];
  const caps = (track.getCapabilities && track.getCapabilities()) || {};
  info.caps = caps;
  info.maxW = caps.width ? caps.width.max : 0;
  info.maxH = caps.height ? caps.height.max : 0;
  info.maxFps = caps.frameRate ? Math.round(caps.frameRate.max) : 0;
  info.zoom = caps.zoom || null;
  info.torch = !!(caps.torch);

  // ask for the biggest thing this device will give us
  try {
    if (caps.width && caps.height) {
      const tw = Math.min(caps.width.max, preset.w);
      const th = Math.min(caps.height.max, preset.h);
      await track.applyConstraints({ width: { ideal: tw }, height: { ideal: th } });
    }
  } catch (e) {}
  try {
    if (caps.frameRate) await track.applyConstraints({ frameRate: { ideal: Math.min(caps.frameRate.max, preset.fps) } });
  } catch (e) {}
  for (const adv of [{ focusMode: 'continuous' }, { exposureMode: 'continuous' }, { whiteBalanceMode: 'continuous' }]) {
    try { await track.applyConstraints({ advanced: [adv] }); } catch (e) {}
  }

  video.srcObject = s;
  try { await video.play(); } catch (e) {}
  await new Promise((res) => {
    if (video.videoWidth) return res();
    video.onloadedmetadata = () => res();
    setTimeout(res, 1500);
  });

  const st = track.getSettings ? track.getSettings() : {};
  info.w = video.videoWidth || st.width || 0;
  info.h = video.videoHeight || st.height || 0;
  info.fps = Math.round(st.frameRate || 30);
  const rawLabel = track.label || '';
  info.label = rawLabel.length > 34 ? rawLabel.slice(0, 32) + '…' : rawLabel;

  if (!renderer) renderer = new Renderer(canvas);
  renderer.resize(info.w, info.h);
  fitView();
  updateBadge();
  updateCapsText();
  updateTorchBtn();
  updateZoomRow();

  await buildAudio(s);
  startLoop();
  maybeInitFaceAI();
  return true;
}

function teardownStream() {
  stopLoop();
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; track = null; }
  teardownAudio();
  face.box = null;
}

function startLoop() { stopLoop(); rafId = requestAnimationFrame(loop); }
function stopLoop() { if (rafId) cancelAnimationFrame(rafId), rafId = 0; }

let lastFrameT = 0;
function loop(t) {
  rafId = requestAnimationFrame(loop);
  if (!video.videoWidth || !renderer) return;
  if (video.videoWidth !== info.w || video.videoHeight !== info.h) {
    info.w = video.videoWidth; info.h = video.videoHeight;
    renderer.resize(info.w, info.h);
    fitView();
    updateBadge();
  }
  const now = t || performance.now();
  if (state.faceAI && face.ready) trackFace(now);
  const P = params();
  renderer.render(video, info.w, info.h, P);
  if (face.box) checkFaceDistance();
  lastFrameT = now;
}

function checkFaceDistance() {
  if (!face.box || state.facing !== 'user') return;
  if (face.box.w > 0.66) hint('ابعد شوية عن الكاميرا عشان الوش يطلع مظبوط');
}

function params() {
  const f = face.box;
  const mirror = state.mirror && state.facing === 'user';
  const m = (v) => (mirror ? 1 - v : v);
  const p = {
    smooth: state.smooth,
    detail: state.detail,
    grade: state.look === 0 ? 0 : state.look === 1 ? 0.6 : 1.0,
    distort: state.frontFix ? (state.facing === 'user' ? 0.055 : 0.025) : 0,
    crop: state.frontFix ? 1.10 : 1.0,
    mirror,
    face: { on: false, cx: 0.5, cy: 0.5, rx: 0.2, ry: 0.25, eyeL: [0.4, 0.45], eyeR: [0.6, 0.45], mouth: [0.5, 0.62] },
  };
  if (f && state.faceAI) {
    p.face = {
      on: true,
      cx: m(f.cx), cy: f.cy,
      rx: f.rx, ry: f.ry,
      eyeL: [m(f.eyeL[0]), f.eyeL[1]],
      eyeR: [m(f.eyeR[0]), f.eyeR[1]],
      mouth: [m(f.mouth[0]), f.mouth[1]],
    };
  }
  return p;
}

function fitView() {
  const cw = canvas.width, ch = canvas.height;
  if (!cw || !ch) return;
  const vw = window.innerWidth, vh = window.innerHeight;
  const s = Math.max(vw / cw, vh / ch);
  canvas.style.width = Math.round(cw * s) + 'px';
  canvas.style.height = Math.round(ch * s) + 'px';
}
window.addEventListener('resize', () => { fitView(); });
window.addEventListener('orientationchange', () => setTimeout(fitView, 300));

function updateBadge() {
  const mbps = Math.round(bitrate() / 1e6);
  badge.textContent = `${info.w}×${info.h} · ${info.fps}إ · ${mbps}م.ب/ث`;
}
function updateCapsText() {
  const c = info.caps || {};
  const lines = [];
  lines.push('الكاميرا: ' + (state.facing === 'user' ? 'الأمامية' : 'الخلفية') + (info.label ? ' — ' + info.label : ''));
  lines.push('اللي شغال دلوقتي: ' + info.w + '×' + info.h + ' @ ' + info.fps + ' إطار/ث');
  if (info.maxW) lines.push('أقصى حاجة الكاميرا بتقول عليها: ' + info.maxW + '×' + info.maxH + (info.maxFps ? ' @ ' + info.maxFps + ' إطار' : ''));
  if (info.zoom) lines.push('زووم: ' + info.zoom.min.toFixed(1) + '× → ' + info.zoom.max.toFixed(1) + '×');
  lines.push('تتبع الوجه: ' + (face.ready ? 'شغال' : face.failed ? 'مش متاح (التنعيم شغال برضه)' : 'بيجهز…'));
  lines.push('الملف بيتسجل بجودة ' + Math.round(bitrate() / 1e6) + ' ميجا/ثانية (كاميرا الموبايل العادية بتسجل أقل من كده).');
  lines.push('المتصفح بيدي أقصى حاجة الكاميرا بتوفرها له — 8K وHDR والتحكم اليدوي مش متاحين من المتصفح.');
  $('caps').textContent = lines.join('\n');
}
function updateTorchBtn() { btnTorch.classList.toggle('hidden', !(state.facing === 'environment' && info.torch)); }
function updateZoomRow() {
  const show = state.facing === 'environment' && info.zoom;
  zoomRow.classList.toggle('hidden', !show);
  if (show) {
    zoomRow.querySelectorAll('button').forEach((b) => {
      const z = Number(b.dataset.zoom);
      b.classList.toggle('hidden', z > info.zoom.max + 0.01 || z < info.zoom.min - 0.01);
    });
  }
}

function bitrate() {
  const fps = info.fps || 30;
  const px = Math.max(1, (info.w || 1920) * (info.h || 1080));
  return Math.round(Math.min(110e6, px * fps * 0.34));
}

/* ------------------------------------------------------------------ recording */
let rec = null, chunks = [], capStream = null, recStart = 0, recTimer = 0, wakeLock = null;
let lastResult = null;

function pickMime() {
  const list = [
    'video/mp4;codecs="avc1.640034,mp4a.40.2"',
    'video/mp4;codecs="avc1.42E01E,mp4a.40.2"',
    'video/mp4',
    'video/webm;codecs="h264,opus"',
    'video/webm;codecs="vp9,opus"',
    'video/webm;codecs="vp8,opus"',
    'video/webm',
  ];
  for (const m of list) {
    try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (e) {}
  }
  return '';
}

async function startRec() {
  if (rec || !stream) return false;
  if (faceDeferred && !face.ready && !face.failed) { faceDeferred = false; initFaceAI(); }
  if (audioCtx && audioCtx.state === 'suspended') { try { await audioCtx.resume(); } catch (e) {} }
  const fps = clamp(info.fps || 30, 24, 60);
  capStream = canvas.captureStream(fps);
  if (audioDest && audioDest.stream.getAudioTracks().length) {
    capStream.addTrack(audioDest.stream.getAudioTracks()[0]);
  }
  const mime = pickMime();
  const opts = { videoBitsPerSecond: bitrate(), audioBitsPerSecond: 192000 };
  if (mime) opts.mimeType = mime;
  try { rec = new MediaRecorder(capStream, opts); }
  catch (e) { try { rec = new MediaRecorder(capStream); } catch (e2) { toast('التسجيل مش متاح على المتصفح ده'); return false; } }

  chunks = [];
  rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
  rec.onstop = () => finishRec();
  rec.start(1000);
  recStart = Date.now();
  btnRec.classList.add('recording');
  recHud.classList.remove('hidden');
  recTimer = setInterval(() => {
    const s = Math.floor((Date.now() - recStart) / 1000);
    recTime.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }, 250);
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
  return true;
}

function stopRecIfAny() {
  if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch (e) {} }
}

function stopRec() {
  if (!rec) return;
  try { rec.stop(); } catch (e) {}
}

function finishRec() {
  clearInterval(recTimer);
  btnRec.classList.remove('recording');
  recHud.classList.add('hidden');
  recTime.textContent = '0:00';
  if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; }
  const type = (rec && rec.mimeType) || 'video/mp4';
  const blob = new Blob(chunks, { type: type.split(';')[0] });
  chunks = [];
  rec = null;
  if (capStream) { capStream.getTracks().forEach((t) => t.stop()); capStream = null; }
  if (!blob.size) { toast('التسجيل طلع فاضي، جرّب تاني'); return; }
  showResult(blob, 'video');
}

/* ------------------------------------------------------------------ photo */
let imageCapture = null;
async function capturePhoto() {
  let bmp = null, w = 0, h = 0;
  try {
    if (!imageCapture && window.ImageCapture && track) imageCapture = new ImageCapture(track);
    if (imageCapture && imageCapture.takePhoto) {
      const blob = await imageCapture.takePhoto();
      bmp = await createImageBitmap(blob);
      w = bmp.width; h = bmp.height;
    }
  } catch (e) { bmp = null; }
  if (!bmp) {
    w = info.w; h = info.h;
    bmp = await createImageBitmap(canvas);
  }
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const r = new Renderer(out);
  r.render(bmp, w, h, params());
  const blob = await new Promise((res) => out.toBlob(res, 'image/jpeg', 0.95));
  showResult(blob, 'photo');
}

/* ------------------------------------------------------------------ result */
function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function showResult(blob, kind) {
  lastResult = { blob, kind, url: URL.createObjectURL(blob) };
  resMedia.innerHTML = '';
  let el;
  if (kind === 'video') {
    el = document.createElement('video');
    el.src = lastResult.url; el.controls = true; el.playsInline = true; el.muted = false;
    $('resTitle').textContent = 'تم التصوير 🎬';
    const mb = (blob.size / 1048576).toFixed(1);
    const dur = Math.round((Date.now() - recStart) / 1000);
    const fmt = blob.type.includes('mp4') ? 'MP4' : 'WebM';
    resInfo.textContent = `${mb} ميجا · ${info.w}×${info.h} · ${dur} ثانية · ${fmt}`;
  } else {
    el = document.createElement('img');
    el.src = lastResult.url;
    $('resTitle').textContent = 'تم التصوير 📸';
    resInfo.textContent = (blob.size / 1048576).toFixed(1) + ' ميجا';
  }
  resMedia.appendChild(el);
  resultEl.classList.remove('hidden');
  thumbImg.src = lastResult.url;
}

function fileName() {
  const ext = lastResult && lastResult.kind === 'photo' ? 'jpg' : (lastResult.blob.type.includes('mp4') ? 'mp4' : 'webm');
  return `SaadCam-${stamp()}.${ext}`;
}

function saveResult() {
  if (!lastResult) return;
  const a = document.createElement('a');
  a.href = lastResult.url;
  a.download = fileName();
  document.body.appendChild(a);
  a.click();
  a.remove();
  toast('اتحفظ في التنزيلات');
}

async function shareResult() {
  if (!lastResult) return;
  const file = new File([lastResult.blob], fileName(), { type: lastResult.blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); } catch (e) {}
  } else {
    toast('المشاركة مش متاحة — استخدم «حفظ»');
  }
}

/* ------------------------------------------------------------------ ui wiring */
function syncUI() {
  document.querySelectorAll('#looks button').forEach((b) => b.classList.toggle('on', Number(b.dataset.look) === state.look));
  document.querySelectorAll('#segQuality button').forEach((b) => b.classList.toggle('on', b.dataset.q === state.quality));
  btnMode.textContent = state.mode === 'video' ? 'صورة' : 'فيديو';
  gridEl.classList.toggle('hidden', !state.grid);
  $('swFrontFix').checked = state.frontFix;
  $('swMirror').checked = state.mirror;
  $('swAudio').checked = state.audioEnhance;
  $('swGrid').checked = state.grid;
  $('swFace').checked = state.faceAI;
  $('rngSmooth').value = Math.round(state.smooth * 100);
  $('rngDetail').value = Math.round(state.detail * 100);
  $('valSmooth').textContent = Math.round(state.smooth * 100) + '%';
  $('valDetail').textContent = Math.round(state.detail * 100) + '%';
}

btnRec.addEventListener('click', async () => {
  if (state.mode === 'photo') { await capturePhoto(); return; }
  if (rec) { stopRec(); return; }
  await startRec();
});

btnMode.addEventListener('click', () => {
  if (rec) { toast('اقفل التسجيل الأول'); return; }
  state.mode = state.mode === 'video' ? 'photo' : 'video';
  persist(); syncUI();
  btnRec.classList.toggle('photo', state.mode === 'photo');
});

btnFlip.addEventListener('click', async () => {
  if (rec) { toast('اقفل التسجيل الأول'); return; }
  state.facing = state.facing === 'user' ? 'environment' : 'user';
  persist();
  await openCamera();
});

btnTorch.addEventListener('click', async () => {
  if (!track) return;
  try {
    const on = !btnTorch.classList.contains('on');
    await track.applyConstraints({ advanced: [{ torch: on }] });
    btnTorch.classList.toggle('on', on);
  } catch (e) { toast('الفلاش مش متاح'); }
});

document.querySelectorAll('#looks button').forEach((b) => b.addEventListener('click', () => {
  state.look = Number(b.dataset.look); persist(); syncUI();
}));

document.querySelectorAll('#segQuality button').forEach((b) => b.addEventListener('click', async () => {
  if (rec) { toast('اقفل التسجيل الأول'); return; }
  state.quality = b.dataset.q; persist(); syncUI();
  await openCamera();
}));

zoomRow.addEventListener('click', async (ev) => {
  const b = ev.target.closest('button'); if (!b || !track || !info.zoom) return;
  const z = Number(b.dataset.zoom);
  try {
    await track.applyConstraints({ zoom: clamp(z, info.zoom.min, info.zoom.max) });
    zoomRow.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  } catch (e) { toast('الزووم ده مش متاح'); }
});

btnSettings.addEventListener('click', () => { updateCapsText(); sheet.classList.remove('hidden'); });
$('btnCloseSheet').addEventListener('click', () => sheet.classList.add('hidden'));
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.classList.add('hidden'); });

$('rngSmooth').addEventListener('input', (e) => {
  state.smooth = Number(e.target.value) / 100; persist(); syncUI();
});
$('rngDetail').addEventListener('input', (e) => {
  state.detail = Number(e.target.value) / 100; persist(); syncUI();
});
$('swFrontFix').addEventListener('change', (e) => { state.frontFix = e.target.checked; persist(); });
$('swMirror').addEventListener('change', (e) => { state.mirror = e.target.checked; persist(); });
$('swGrid').addEventListener('change', (e) => { state.grid = e.target.checked; persist(); syncUI(); });
$('swFace').addEventListener('change', async (e) => {
  state.faceAI = e.target.checked; persist();
  if (state.faceAI) initFaceAI();
});
$('swAudio').addEventListener('change', async (e) => {
  state.audioEnhance = e.target.checked; persist();
  if (rec) { toast('هيتطبق بعد التسجيل ده'); return; }
  await openCamera();
});

$('btnSave').addEventListener('click', saveResult);
$('btnShare').addEventListener('click', shareResult);
$('btnDiscard').addEventListener('click', () => {
  if (lastResult) { try { URL.revokeObjectURL(lastResult.url); } catch (e) {} }
  lastResult = null;
  resultEl.classList.add('hidden');
  resMedia.innerHTML = '';
});
$('btnRetry').addEventListener('click', () => openCamera());

/* keep preview fresh when app comes back */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && stream && !rec) startLoop();
});

/* ------------------------------------------------------------------ boot */
async function boot() {
  syncUI();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showBlocker('المتصفح مش بيدعم الكاميرا', 'افتح الرابط من كروم على الموبايل. لو فاتحه من متصفح تاني، انسخ الرابط وافتحه في كروم.');
    return;
  }
  await openCamera();
}

/* install prompt */
let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e;
  const b = $('btnInstall');
  if (b) { b.classList.remove('hidden'); b.textContent = 'تثبيت'; }
});
const installBtn = $('btnInstall');
if (installBtn) installBtn.addEventListener('click', async () => {
  if (!installEvent) { toast('من قائمة كروم ⋮ اختار «إضافة إلى الشاشة الرئيسية»'); return; }
  installEvent.prompt();
  try { await installEvent.userChoice; } catch (e) {}
  installEvent = null;
  installBtn.classList.add('hidden');
});

/* first-run hint */
if (!localStorage.getItem('saadcam.seen')) {
  setTimeout(() => { toast('دوس الزرار الأحمر وخلاص — كل حاجة بتتظبط لوحدها', 4200); localStorage.setItem('saadcam.seen', '1'); }, 1800);
}

/* service worker */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}

/* test hooks */
window.__saadcam = {
  state, info, face,
  get ready() { return !!(stream && renderer && info.w); },
  get recording() { return !!rec; },
  get lastResult() { return lastResult; },
  startRec, stopRec, capturePhoto, openCamera, saveResult,
  set(o) { Object.assign(state, o); persist(); syncUI(); },
  bitrate,
};

boot();
