/* كاميرا مستر سعد — camera app
   Live GPU look (skin/detail/grade) + face landmarks + auto audio cleanup + recorder. */

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const vibrate = (ms) => { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) {} };

/* ------------------------------------------------------------------ state */
const LOOKS = [
  { style: 0, sm: 0.0, de: 0.0 },   // أصلي  — مفيش أي معالجة
  { style: 1, sm: 0.75, de: 1.0 },  // طبيعي — لمسة خفيفة، ألوان حقيقية
  { style: 2, sm: 1.0, de: 1.0 },   // سينمائي — تباين فيلمي، ظلال باردة وهايلايت دافي
  { style: 3, sm: 0.85, de: 1.5 },  // ناصع — تباين وتشبع عالي ووضوح قوي
];
const DEFAULTS = {
  facing: 'user', mode: 'video', look: 2, quality: '1080',
  smooth: 0.55, detail: 0.45,
  frontFix: true, mirror: true, audioEnhance: true, grid: false, faceAI: true,
};
const state = { ...DEFAULTS };
try {
  const saved = JSON.parse(localStorage.getItem('saadcam.v4') || '{}');
  Object.assign(state, saved);
} catch (e) {}
const persist = () => { try { localStorage.setItem('saadcam.v4', JSON.stringify(state)); } catch (e) {} };

/* ------------------------------------------------------------------ dom */
const video = $('src'), canvas = $('view');
const badge = $('badge'), gridEl = $('grid'), hintEl = $('hint'), toastEl = $('toast');
const recHud = $('recHud'), recTime = $('recTime'), micLevel = $('miclevel');
const btnRec = $('btnRec'), btnFlip = $('btnFlip'), btnTorch = $('btnTorch'), btnGrid = $('btnGrid');
const btnSettings = $('btnSettings'), sheet = $('sheet');
const resultEl = $('result'), resMedia = $('resMedia'), resInfo = $('resInfo');
const thumbImg = $('thumbImg'), zoomRow = $('zoomRow'), focusRing = $('focusRing');

/* ------------------------------------------------------------------ ui helpers */
let toastT = 0;
function toast(msg, ms = 2400) {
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

/* ------------------------------------------------------------------ shaders */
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
uniform float uStyle;
uniform float uDistort;
uniform float uCrop;
uniform float uMirror;
uniform float uLow;
uniform float uPhoto;
uniform float uLift;
uniform float uHiCut;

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
    vec3 sc = texture(uTex, uv + dir * uTexel * rad).rgb;
    float w = exp(-abs(dot(sc, LW) - l0) * k);
    acc += sc * w; wsum += w;
    if (uLow < 0.5) {
      vec3 s2 = texture(uTex, uv + dir * uTexel * rad * 2.0).rgb;
      float w2 = exp(-abs(dot(s2, LW) - l0) * k) * 0.7;
      acc += s2 * w2; wsum += w2;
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
  vec3 col;
  vec3 hp;
  if (uLow > 0.5) {
    col = mix(c, wide, sm);
    hp = c - wide;
  } else {
    vec3 fine = epf(uv, c, 0.85, 16.0);
    col = mix(c, wide, sm);
    hp = c - fine;
  }
  col += hp * uDetail * 0.85 * (1.0 - 0.55 * sm);

  if (uHasFace > 0.5 && uLow < 0.5) {
    float e = 1.0 - smoothstep(0.0, 0.05, length(uv - uEyeL));
    e += 1.0 - smoothstep(0.0, 0.05, length(uv - uEyeR));
    e += 0.7 * (1.0 - smoothstep(0.0, 0.04, length(uv - uMouth)));
    col += hp * e * 0.5;
  }

  col = clamp(col, 0.0, 1.0);

  if (uPhoto > 0.5) {
    vec3 wideC = epf(uv, c, 3.2, 45.0);
    float y0 = dot(col, LW);
    float yw = dot(wideC, LW);
    vec3 den = clamp(vec3(y0) + (wideC - vec3(yw)), 0.0, 1.0);
    float lumaEdge = abs(dot(c, LW) - dot(texture(uTex, uv + vec2(uTexel.x, 0.0)).rgb, LW));
    float flatArea = 1.0 - smoothstep(0.015, 0.09, lumaEdge);
    col = mix(col, den, mix(0.55, 0.92, flatArea));
    vec3 big = epf(uv, c, 5.5, 22.0);
    col += (col - big) * 0.26;
    vec3 tiny = epf(uv, c, 0.7, 20.0);
    col += (c - tiny) * 0.24;
    float lh = dot(col, LW);
    col = col / (1.0 + max(0.0, lh - 0.78) * 1.9);
    col = clamp(col, 0.0, 1.0);
  }

  if (uLift > 0.001 || uHiCut > 0.001) {
    float lb = dot(col, LW);
    col += uLift * (1.0 - col) * (1.0 - smoothstep(0.0, 0.62, lb));
    float lc = dot(col, LW);
    col = col / (1.0 + max(0.0, lc - 0.80) * uHiCut);
    col = clamp(col, 0.0, 1.0);
  }

  float l0 = dot(col, LW);

  if (uStyle > 0.5 && uStyle < 1.5) {
    col = mix(col, smoothstep(0.015, 0.985, col), 0.12);
    col = mix(vec3(l0), col, 1.05);
    col = mix(col, col * 0.985 + 0.012, 0.14 * (1.0 - l0));
  } else if (uStyle > 1.5 && uStyle < 2.5) {
    col = mix(col, smoothstep(0.0, 1.0, col), 0.30);
    float l = dot(col, LW);
    col += vec3(-0.014, 0.003, 0.020) * (1.0 - smoothstep(0.0, 0.55, l));
    col += vec3( 0.024, 0.009, -0.016) * smoothstep(0.30, 1.0, l);
    float l2 = dot(col, LW);
    col = mix(vec3(l2), col, 0.95);
    col = mix(col, col * 0.94 + 0.018, 0.30 * (1.0 - l2));
    vec2 dv = (vUV - 0.5) * 1.15;
    col *= 1.0 - 0.26 * smoothstep(0.32, 0.95, length(dv));
  } else if (uStyle > 2.5) {
    col = mix(col, smoothstep(-0.04, 1.04, col), 0.40);
    float l = dot(col, LW);
    col = mix(vec3(l), col, 1.16);
    col = mix(col, col * col * (3.0 - 2.0 * col), 0.08);
    float sk = skinMask(col);
    col = mix(col, mix(col, vec3(dot(col, LW)), 0.26), sk * 0.7);
    col = col * 1.02;
  }
  col = clamp(col, 0.0, 1.0);

  fragColor = vec4(col, 1.0);
}`;

class Renderer {
  constructor(canvasEl) {
    this.canvas = canvasEl;
    const gl = canvasEl.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: false, powerPreference: 'high-performance',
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
                     'uSmooth','uDetail','uStyle','uDistort','uCrop','uMirror','uLow','uPhoto','uLift','uHiCut','uTex']) {
      this.u[n] = gl.getUniformLocation(this.prog, n);
    }
    gl.uniform1i(this.u.uTex, 0);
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
  render(source, srcW, srcH, P, outW, outH) {
    const gl = this.gl;
    const w = outW || srcW, h = outH || srcH;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.useProgram(this.prog);
    gl.uniform2f(this.u.uTexel, 1 / srcW, 1 / srcH);
    gl.uniform2f(this.u.uFaceC, P.face.cx, P.face.cy);
    gl.uniform2f(this.u.uFaceR, Math.max(P.face.rx, 1e-4), Math.max(P.face.ry, 1e-4));
    gl.uniform1f(this.u.uHasFace, P.face.on ? 1 : 0);
    gl.uniform2f(this.u.uEyeL, P.face.eyeL[0], P.face.eyeL[1]);
    gl.uniform2f(this.u.uEyeR, P.face.eyeR[0], P.face.eyeR[1]);
    gl.uniform2f(this.u.uMouth, P.face.mouth[0], P.face.mouth[1]);
    gl.uniform1f(this.u.uSmooth, P.smooth);
    gl.uniform1f(this.u.uDetail, P.detail);
    gl.uniform1f(this.u.uStyle, P.style);
    gl.uniform1f(this.u.uDistort, P.distort);
    gl.uniform1f(this.u.uCrop, P.crop);
    gl.uniform1f(this.u.uMirror, P.mirror ? 1 : 0);
    gl.uniform1f(this.u.uLow, P.low ? 1 : 0);
    gl.uniform1f(this.u.uPhoto, P.photo ? 1 : 0);
    gl.uniform1f(this.u.uLift, P.lift);
    gl.uniform1f(this.u.uHiCut, P.hiCut);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

/* ------------------------------------------------------------------ auto scene analysis */
const auto = { luma: 0.5, contrast: 0.2, noise: 0.03, skin: 0, ready: false, last: 0 };
const autoCanvas = document.createElement('canvas');
autoCanvas.width = 40; autoCanvas.height = 22;
const autoCtx = autoCanvas.getContext('2d', { willReadFrequently: true });

function analyzeScene(now) {
  if (now - auto.last < 1500 || rec || perf.tier > 0 || !video.videoWidth) return;
  auto.last = now;
  try {
    autoCtx.drawImage(video, 0, 0, autoCanvas.width, autoCanvas.height);
    const d = autoCtx.getImageData(0, 0, autoCanvas.width, autoCanvas.height).data;
    const W = autoCanvas.width, H = autoCanvas.height;
    let sum = 0, sum2 = 0, hf = 0, n = 0, skin = 0;
    const lum = new Float32Array(W * H);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      lum[j] = y; sum += y; sum2 += y * y; n++;
      const cb = -0.168736 * r - 0.331264 * g + 0.5 * b + 128;
      const cr = 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
      if (cb > 77 && cb < 127 && cr > 133 && cr < 173 && r > 60) skin++;
    }
    const mean = sum / n;
    const varr = Math.max(0, sum2 / n - mean * mean);
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        hf += Math.abs(4 * lum[i] - lum[i - 1] - lum[i + 1] - lum[i - W] - lum[i + W]);
      }
    }
    auto.luma = mean / 255;
    auto.contrast = Math.sqrt(varr) / 255;
    auto.noise = Math.min(1, (hf / ((W - 2) * (H - 2))) / 90);
    auto.skin = skin / n;
    auto.ready = true;
  } catch (e) {}
}

/* ------------------------------------------------------------------ face tracker */
const face = { ready: false, failed: false, landmarker: null, box: null, lastRun: 0, busy: false };
const faceCanvas = document.createElement('canvas');
faceCanvas.width = 180; faceCanvas.height = 320;
const faceCtx = faceCanvas.getContext('2d');
function fitFaceCanvas(vw, vh) {
  const s = Math.min(320 / vw, 320 / vh);
  const w = Math.max(64, Math.round(vw * s)), h = Math.max(64, Math.round(vh * s));
  if (faceCanvas.width !== w || faceCanvas.height !== h) { faceCanvas.width = w; faceCanvas.height = h; }
}
let faceDeferred = false;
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
    face.landmarker = lm; face.ready = true;
  } catch (e) { face.failed = true; console.warn('face AI unavailable:', e && e.message); }
}
function maybeInitFaceAI() {
  if (!state.faceAI || face.ready || face.failed) return;
  const c = navigator.connection || {};
  if (c.saveData) return;
  if (c.type === 'cellular') { faceDeferred = true; return; }
  setTimeout(() => initFaceAI(), 6000);
}
function trackFace(now) {
  if (!face.ready || face.busy) return;
  const gap = perf.tier > 0 ? 320 : 200;
  if (now - face.lastRun < gap) return;
  if (!video.videoWidth) return;
  face.lastRun = now; face.busy = true;
  try {
    const vw = video.videoWidth, vh = video.videoHeight;
    fitFaceCanvas(vw, vh);
    faceCtx.drawImage(video, 0, 0, faceCanvas.width, faceCanvas.height);
    const res = face.landmarker.detectForVideo(faceCanvas, now);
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
  } catch (e) { face.failed = true; }
  finally { face.busy = false; }
}

/* ------------------------------------------------------------------ audio */
let audioCtx = null, audioDest = null, gateNode = null, analyser = null, micRaf = 0;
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
    analyser = audioCtx.createAnalyser(); analyser.fftSize = 1024;
    audioDest = audioCtx.createMediaStreamDestination();
    srcNode.connect(analyser);
    if (state.audioEnhance) {
      srcNode.connect(hp); hp.connect(shelf); shelf.connect(pres); pres.connect(air);
      air.connect(comp); comp.connect(gateNode);
    } else { srcNode.connect(gateNode); }
    gateNode.connect(lim); lim.connect(audioDest);
    const buf = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (!analyser) return;
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      const db = 20 * Math.log10(rms + 1e-8);
      const target = db < -55 ? 0.12 : (db < -45 ? 0.45 : 1);
      if (gateNode) gateNode.gain.setTargetAtTime(target, audioCtx.currentTime, 0.06);
      micLevel.style.width = clamp(Math.pow(rms, 0.35) * 140, 0, 100) + '%';
      micRaf = requestAnimationFrame(tick);
    };
    micRaf = requestAnimationFrame(tick);
  } catch (e) { console.warn('audio chain failed', e); audioDest = null; }
}
function teardownAudio() {
  if (micRaf) cancelAnimationFrame(micRaf), micRaf = 0;
  if (audioCtx) { try { audioCtx.close(); } catch (e) {} }
  audioCtx = null; audioDest = null; gateNode = null; analyser = null;
  micLevel.style.width = '0%';
}

/* ------------------------------------------------------------------ camera */
let stream = null, track = null, renderer = null, rafId = 0;
const info = { w: 0, h: 0, fps: 30, maxW: 0, maxH: 0, maxFps: 0, label: '', zoom: null, torch: false, caps: null, outW: 0, outH: 0 };
const perf = { tier: 0, samples: [], last: 0, startedAt: 0 };
let lastFrameT = 0;

const PRESETS = {
  '720':  { w: 1280, h: 720,  fps: 30, cap: 720 },
  '1080': { w: 1920, h: 1080, fps: 30, cap: 1080 },
  'max':  { w: 3840, h: 2160, fps: 30, cap: 1440 },
};

function showBlocker(title, msg) {
  $('blockTitle').textContent = title; $('blockMsg').textContent = msg;
  $('blocker').classList.remove('hidden');
}
const hideBlocker = () => $('blocker').classList.add('hidden');

function targetSize(vw, vh) {
  const p = PRESETS[state.quality] || PRESETS['1080'];
  let cap = p.cap;
  if (perf.tier >= 2) cap = Math.min(cap, 1080);
  if (perf.tier >= 3) cap = Math.min(cap, 720);
  const long = Math.max(vw, vh), short = Math.min(vw, vh);
  if (long <= cap) return [vw, vh];
  const s = cap / long;
  return [Math.round((vw * s) / 2) * 2, Math.round((vh * s) / 2) * 2];
}

async function openCamera() {
  hideBlocker();
  stopRecIfAny();
  teardownStream();
  const preset = PRESETS[state.quality] || PRESETS['1080'];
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
    } else {
      showBlocker('الكاميرا مش مفتوحة', 'ممكن تكون مقفولة لتطبيق تاني شغال، أو الإذن مرفوض. اضغط على القفل اللي جنب العنوان في كروم ← أذونات الموقع ← اسمح بالكاميرا، واقفل أي تطبيق تاني شغال بالكاميرا، وبعدين «جرّب تاني».');
    }
    return false;
  }
  stream = s; track = s.getVideoTracks()[0];
  track.addEventListener('ended', () => recoverCamera('track ended'));
  const caps = (track.getCapabilities && track.getCapabilities()) || {};
  info.caps = caps;
  info.maxW = caps.width ? caps.width.max : 0;
  info.maxH = caps.height ? caps.height.max : 0;
  info.maxFps = caps.frameRate ? Math.round(caps.frameRate.max) : 0;
  info.zoom = caps.zoom || null;
  info.torch = !!caps.torch;
  info.torchOn = false;

  try { await track.applyConstraints({ width: { ideal: preset.w }, height: { ideal: preset.h } }); } catch (e) {}
  try { await track.applyConstraints({ frameRate: { ideal: preset.fps } }); } catch (e) {}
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
  info.label = rawLabel.length > 32 ? rawLabel.slice(0, 30) + '…' : rawLabel;

  imageCapture = null;
  if (!renderer) renderer = new Renderer(canvas);
  applyOutputSize();
  updateBadge(); updateCapsText(); updateTorchBtn(); updateZoomRow();
  await buildAudio(s);
  startLoop();
  maybeInitFaceAI();
  return true;
}

function applyOutputSize() {
  const [w, h] = targetSize(info.w, info.h);
  info.outW = w; info.outH = h;
  canvas.width = w; canvas.height = h;
  fitView();
  updateBadge();
}

function teardownStream() {
  stopLoop();
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; track = null; }
  teardownAudio(); face.box = null;
}
function startLoop() { stopLoop(); perf.last = 0; perf.samples = []; perf.startedAt = performance.now(); rafId = requestAnimationFrame(loop); }
function stopLoop() { if (rafId) cancelAnimationFrame(rafId), rafId = 0; }

function loop(t) {
  rafId = requestAnimationFrame(loop);
  if (!video.videoWidth || !renderer) return;
  const now = t || performance.now();
  if (video.videoWidth !== info.w || video.videoHeight !== info.h) {
    info.w = video.videoWidth; info.h = video.videoHeight;
    applyOutputSize();
  }
  if (state.faceAI && face.ready) trackFace(now);
  renderer.render(video, info.w, info.h, params(), info.outW, info.outH);
  lastFrameT = now;
  if (face.box) checkFaceDistance();
  watchPerf(now);
}

function watchPerf(now) {
  if (now - perf.startedAt < 2500) { perf.last = now; return; }
  if (perf.last) {
    const dt = now - perf.last;
    if (dt > 0 && dt < 400) perf.samples.push(dt);
  }
  perf.last = now;
  if (perf.samples.length < 24) return;
  const avg = perf.samples.reduce((a, b) => a + b, 0) / perf.samples.length;
  perf.samples = [];
  if (avg > 44 && perf.tier === 0) {
    perf.tier = 1;
    updateCapsText();
    toast('خفضت المعالجة شوية عشان الصورة تفضل سلسة', 2000);
  } else if (avg > 44 && perf.tier === 1) {
    perf.tier = 2;
    if (!rec) applyOutputSize();
    updateCapsText();
    toast('قللت الدقة تلقائيًا عشان مفيش تهنيج — تقدر تظبطها من الإعدادات', 2600);
  }
}

function checkFaceDistance() {
  if (!face.box || state.facing !== 'user') return;
  if (face.box.w > 0.66) hint('ابعد شوية عن الكاميرا عشان الوش يطلع مظبوط');
}

function params() {
  const f = face.box;
  const L = LOOKS[state.look] || LOOKS[2];
  const mirror = state.mirror && state.facing === 'user';
  const m = (v) => (mirror ? 1 - v : v);
  const noiseF = auto.ready ? clamp((auto.noise - 0.18) / 0.5, 0, 1) : 0;
  const darkF = auto.ready ? clamp((0.34 - auto.luma) / 0.3, 0, 1) : 0;
  const brightF = auto.ready ? clamp((auto.luma - 0.62) / 0.3, 0, 1) : 0;
  const flatF = auto.ready ? clamp((0.16 - auto.contrast) / 0.14, 0, 1) : 0;
  const smMul = (1 + 0.9 * noiseF + 0.5 * darkF) * (1 - 0.35 * flatF);
  const deMul = (1 - 0.45 * noiseF + 0.5 * flatF) * (1 + 0.15 * brightF);
  const p = {
    smooth: clamp(state.smooth * L.sm * smMul, 0, 1),
    detail: clamp(state.detail * L.de * deMul, 0, 1.6),
    lift: (0.055 * darkF) + (0.02 * noiseF),
    hiCut: 0.55 * brightF,
    style: L.style,
    distort: state.frontFix ? (state.facing === 'user' ? 0.042 : 0.02) : 0,
    crop: state.frontFix ? 1.05 : 1.0,
    mirror,
    low: perf.tier >= 1,
    photo: false,
    face: { on: false, cx: 0.5, cy: 0.5, rx: 0.2, ry: 0.25, eyeL: [0.4, 0.45], eyeR: [0.6, 0.45], mouth: [0.5, 0.62] },
  };
  if (f && state.faceAI) {
    p.face = {
      on: true, cx: m(f.cx), cy: f.cy, rx: f.rx, ry: f.ry,
      eyeL: [m(f.eyeL[0]), f.eyeL[1]], eyeR: [m(f.eyeR[0]), f.eyeR[1]], mouth: [m(f.mouth[0]), f.mouth[1]],
    };
  }
  return p;
}

function bitrate() {
  const fps = Math.min(info.fps || 30, 60);
  const px = Math.max(1, (info.outW || 1920) * (info.outH || 1080));
  return Math.round(Math.min(110e6, px * fps * 0.34));
}

function fitView() {
  const cw = canvas.width, ch = canvas.height;
  if (!cw || !ch) return;
  const s = Math.max(window.innerWidth / cw, window.innerHeight / ch);
  canvas.style.width = Math.round(cw * s) + 'px';
  canvas.style.height = Math.round(ch * s) + 'px';
}
window.addEventListener('resize', fitView);
window.addEventListener('orientationchange', () => setTimeout(fitView, 300));

function updateBadge() {
  const h = info.outH || 0;
  const label = h >= 2000 ? '4K' : h >= 1400 ? '1440p' : h >= 1000 ? '1080p' : h >= 700 ? '720p' : (h + 'p');
  badge.textContent = `${label} · ${info.fps}إ · ${Math.round(bitrate() / 1e6)}م.ب/ث`;
}
function updateCapsText() {
  const lines = [];
  lines.push('الكاميرا: ' + (state.facing === 'user' ? 'الأمامية' : 'الخلفية') + (info.label ? ' — ' + info.label : ''));
  lines.push('الكاميرا بتدي: ' + info.w + '×' + info.h + ' @ ' + info.fps + ' إطار/ث');
  lines.push('التسجيل: ' + info.outW + '×' + info.outH + ' بجودة ' + Math.round(bitrate() / 1e6) + ' ميجا/ث');
  if (info.maxW) lines.push('أقصى حاجة الكاميرا بتقول عليها: ' + info.maxW + '×' + info.maxH + (info.maxFps ? ' @ ' + info.maxFps + ' إطار' : ''));
  if (info.zoom) lines.push('زووم: ' + info.zoom.min.toFixed(1) + '× → ' + info.zoom.max.toFixed(1) + '×');
  lines.push('تتبع الوجه: ' + (face.ready ? 'شغال' : face.failed ? 'مش متاح (التنعيم شغال برضه)' : 'بيجهز…'));
  lines.push('إصدار التطبيق: 7');
  lines.push('وضع الأداء: ' + (perf.tier === 0 ? 'كامل' : perf.tier === 1 ? 'مخفف' : 'مخفف + دقة أقل'));
  lines.push('المتصفح بيدي أقصى حاجة الكاميرا بتوفرها له — 8K وHDR والتحكم اليدوي مش متاحين من المتصفح.');
  $('caps').textContent = lines.join('\n');
}
function updateTorchBtn() { btnTorch.classList.toggle('hidden', !(state.facing === 'environment' && info.torch)); }
function updateZoomRow() {
  const show = state.facing === 'environment' && !!info.zoom;
  zoomRow.classList.toggle('hidden', !show);
  if (show) zoomRow.querySelectorAll('button').forEach((b) => {
    const z = Number(b.dataset.zoom);
    b.classList.toggle('hidden', z > info.zoom.max + 0.01 || z < info.zoom.min - 0.01);
  });
}

/* ------------------------------------------------------------------ stall watchdog */
let lastRecovery = 0;
let recoverCount = 0;
function recoverCamera(reason) {
  const now = Date.now();
  if (now - lastRecovery < 8000) return;
  lastRecovery = now;
  recoverCount++;
  console.warn('camera recovery:', reason, recoverCount);
  if (recoverCount >= 2 && state.faceAI) {
    state.faceAI = false; persist(); syncUI();
    face.box = null;
    toast('قفلت تتبع الوجه عشان الكاميرا تفضل مستقرة — تقدر ترجعه من الإعدادات', 3200);
  } else {
    toast('لحظة… بصلّح الكاميرا', 2000);
  }
  openCamera().catch(() => {});
}
setInterval(() => {
  if (!stream || rec || document.visibilityState !== 'visible') return;
  if (performance.now() - lastFrameT > 3000) recoverCamera('stalled preview');
}, 1200);

/* ------------------------------------------------------------------ recording */
let rec = null, chunks = [], capStream = null, recStart = 0, recTimer = 0, wakeLock = null, lastResult = null;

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
  for (const m of list) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (e) {} }
  return '';
}

async function startRec() {
  if (rec || !stream) return false;
  if (faceDeferred && !face.ready && !face.failed) { faceDeferred = false; initFaceAI(); }
  if (audioCtx && audioCtx.state === 'suspended') { try { await audioCtx.resume(); } catch (e) {} }
  vibrate(18);
  const fps = clamp(info.fps || 30, 24, 60);
  capStream = canvas.captureStream(fps);
  if (audioDest && audioDest.stream.getAudioTracks().length) capStream.addTrack(audioDest.stream.getAudioTracks()[0]);
  const mime = pickMime();
  const opts = { videoBitsPerSecond: bitrate(), audioBitsPerSecond: 192000 };
  if (mime) opts.mimeType = mime;
  try { rec = new MediaRecorder(capStream, opts); }
  catch (e) { try { rec = new MediaRecorder(capStream); } catch (e2) { toast('التسجيل مش متاح على المتصفح ده'); return false; } }
  chunks = [];
  rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
  rec.onstop = finishRec;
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
function stopRecIfAny() { if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch (e) {} } }
function stopRec() { if (!rec) return; vibrate(12); try { rec.stop(); } catch (e) {} }

function finishRec() {
  clearInterval(recTimer);
  btnRec.classList.remove('recording');
  recHud.classList.add('hidden');
  recTime.textContent = '0:00';
  if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; }
  const type = (rec && rec.mimeType) || 'video/mp4';
  const blob = new Blob(chunks, { type: type.split(';')[0] });
  chunks = []; rec = null;
  if (capStream) { capStream.getTracks().forEach((t) => t.stop()); capStream = null; }
  if (!blob.size) { toast('التسجيل طلع فاضي، جرّب تاني'); return; }
  showResult(blob, 'video');
}

/* ------------------------------------------------------------------ photo */
let imageCapture = null;

async function prepImageCapture() {
  if (!window.ImageCapture || !track) return;
  try {
    if (!imageCapture) imageCapture = new ImageCapture(track);
    const caps = await imageCapture.getPhotoCapabilities().catch(() => null);
    if (caps && caps.imageWidth && caps.imageWidth.max) {
      await imageCapture.setOptions({ imageWidth: caps.imageWidth.max, imageHeight: caps.imageHeight.max, redEyeReduction: 'never' });
      info.stillMax = caps.imageWidth.max + '×' + caps.imageHeight.max;
    }
  } catch (e) {}
}

function smallGray(bmp, w) {
  const h = Math.max(1, Math.round(bmp.height * w / bmp.width));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(bmp, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) g[j] = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
  return { g, w, h };
}
function estimateShift(a, b) {
  const W = 160;
  const A = smallGray(a, W), B = smallGray(b, W);
  const R = 5;
  let best = { x: 0, y: 0, err: Infinity };
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      let err = 0, n = 0;
      for (let y = R; y < A.h - R; y += 2) {
        for (let x = R; x < A.w - R; x += 2) {
          const d = A.g[y * A.w + x] - B.g[(y + dy) * B.w + (x + dx)];
          err += d * d; n++;
        }
      }
      err /= n;
      if (err < best.err) best = { x: dx, y: dy, err };
    }
  }
  const s = a.width / A.w;
  return { x: Math.round(best.x * s), y: Math.round(best.y * s) };
}
let photoRenderer = null, photoCanvas = null;
async function capturePhoto() {
  vibrate(15);
  const P = { ...params(), photo: true, low: false };
  let bmp = null;
  if (window.ImageCapture && track) {
    try {
      if (!imageCapture) imageCapture = new ImageCapture(track);
      const blob = await Promise.race([
        imageCapture.takePhoto(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000)),
      ]);
      bmp = await createImageBitmap(blob);
    } catch (e) { bmp = null; }
  }
  if (!bmp) {
    const w = info.w, h = info.h;
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(video, 0, 0, w, h);
    bmp = await createImageBitmap(c);
  }
  const srcW = bmp.width, srcH = bmp.height;
  const targetAspect = (info.outW && info.outH) ? info.outW / info.outH : srcW / srcH;
  let cw = srcW, ch = srcH;
  if (srcW / srcH > targetAspect) cw = Math.round(srcH * targetAspect);
  else ch = Math.round(srcW / targetAspect);
  const cx0 = Math.round((srcW - cw) / 2), cy0 = Math.round((srcH - ch) / 2);
  const cropC = document.createElement('canvas'); cropC.width = cw; cropC.height = ch;
  cropC.getContext('2d').drawImage(bmp, cx0, cy0, cw, ch, 0, 0, cw, ch);
  const cropped = await createImageBitmap(cropC);
  const maxSide = 2560;
  let ow = cw, oh = ch;
  if (Math.max(cw, ch) > maxSide) { const s = maxSide / Math.max(cw, ch); ow = Math.round(cw * s); oh = Math.round(ch * s); }
  if (!photoRenderer) { photoCanvas = document.createElement('canvas'); photoRenderer = new Renderer(photoCanvas); }
  photoRenderer.render(cropped, cw, ch, P, ow, oh);
  const blob = await new Promise((res) => photoCanvas.toBlob(res, 'image/jpeg', 0.96));
  info.lastStill = ow + 'x' + oh;
  showResult(blob, 'photo');
}

/* ------------------------------------------------------------------ result */
function stamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function showResult(blob, kind) {
  if (lastResult) { try { URL.revokeObjectURL(lastResult.url); } catch (e) {} }
  lastResult = { blob, kind, url: URL.createObjectURL(blob) };
  resMedia.innerHTML = '';
  let el;
  if (kind === 'video') {
    el = document.createElement('video');
    el.src = lastResult.url; el.controls = true; el.playsInline = true;
    $('resTitle').textContent = 'الفيديو جاهز';
    const mb = (blob.size / 1048576).toFixed(1);
    const dur = Math.max(1, Math.round((Date.now() - recStart) / 1000));
    const fmt = blob.type.includes('mp4') ? 'MP4' : 'WebM';
    resInfo.textContent = `${mb} ميجا · ${info.outW}×${info.outH} · ${dur} ثانية · ${fmt}`;
  } else {
    el = document.createElement('img');
    el.src = lastResult.url;
    $('resTitle').textContent = 'الصورة جاهزة';
    resInfo.textContent = (blob.size / 1048576).toFixed(1) + ' ميجا · ' + (el.width || '');
  }
  resMedia.appendChild(el);
  thumbImg.src = lastResult.url; thumbImg.classList.add('on');
  resultEl.classList.remove('hidden');
}
function closeResult() { resultEl.classList.add('hidden'); resMedia.innerHTML = ''; }
function fileName() {
  const ext = lastResult && lastResult.kind === 'photo' ? 'jpg' : (lastResult.blob.type.includes('mp4') ? 'mp4' : 'webm');
  return `SaadCam-${stamp()}.${ext}`;
}
function saveResult() {
  if (!lastResult) return;
  const a = document.createElement('a');
  a.href = lastResult.url; a.download = fileName();
  document.body.appendChild(a); a.click(); a.remove();
  toast('اتحفظ في التنزيلات');
}
async function shareResult() {
  if (!lastResult) return;
  const file = new File([lastResult.blob], fileName(), { type: lastResult.blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); } catch (e) {}
  } else { toast('المشاركة مش متاحة — استخدم «حفظ»'); }
}

/* ------------------------------------------------------------------ ui wiring */
function syncUI() {
  document.querySelectorAll('#looks button').forEach((b) => b.classList.toggle('on', Number(b.dataset.look) === state.look));
  document.querySelectorAll('#segQuality button').forEach((b) => b.classList.toggle('on', b.dataset.q === state.quality));
  document.querySelectorAll('#modes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
  btnRec.classList.toggle('photo', state.mode === 'photo');
  gridEl.classList.toggle('hidden', !state.grid);
  btnGrid.classList.toggle('on', state.grid);
  $('swFrontFix').checked = state.frontFix;
  $('swMirror').checked = state.mirror;
  $('swAudio').checked = state.audioEnhance;
  $('swGrid').checked = state.grid;
  $('swFace').checked = state.faceAI;
  $('rngSmooth').value = Math.round(state.smooth * 100);
  $('rngDetail').value = Math.round(state.detail * 100);
  $('valSmooth').textContent = Math.round(state.smooth * 100) + '%';
  $('valDetail').textContent = Math.round(state.detail * 100) + '%';
  $('qNote').textContent = state.quality === 'max'
    ? '«الأعلى» بياخد دقة الكاميرا الكاملة. لو حسّيت بتهنيج، رجّع 1080p.'
    : '1080p هو الأنسب للفيديو على الموبايل: نضيف وسريع. «الأعلى» بياخد دقة الكاميرا الكاملة وممكن يهنج على بعض الأجهزة.';
}

btnRec.addEventListener('click', async () => {
  if (state.mode === 'photo') { await capturePhoto(); return; }
  if (rec) { stopRec(); return; }
  await startRec();
});

document.querySelectorAll('#modes button').forEach((b) => b.addEventListener('click', () => {
  if (rec) { toast('اقفل التسجيل الأول'); return; }
  state.mode = b.dataset.mode; persist(); syncUI();
}));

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

btnGrid.addEventListener('click', () => { state.grid = !state.grid; persist(); syncUI(); });

document.querySelectorAll('#looks button').forEach((b) => b.addEventListener('click', () => {
  state.look = Number(b.dataset.look); persist(); syncUI();
  vibrate(8);
}));

document.querySelectorAll('#segQuality button').forEach((b) => b.addEventListener('click', async () => {
  if (rec) { toast('اقفل التسجيل الأول'); return; }
  state.quality = b.dataset.q; perf.tier = 0; persist(); syncUI();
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

$('rngSmooth').addEventListener('input', (e) => { state.smooth = Number(e.target.value) / 100; persist(); syncUI(); });
$('rngDetail').addEventListener('input', (e) => { state.detail = Number(e.target.value) / 100; persist(); syncUI(); });
$('swFrontFix').addEventListener('change', (e) => { state.frontFix = e.target.checked; persist(); });
$('swMirror').addEventListener('change', (e) => { state.mirror = e.target.checked; persist(); });
$('swGrid').addEventListener('change', (e) => { state.grid = e.target.checked; persist(); syncUI(); });
$('swFace').addEventListener('change', (e) => { state.faceAI = e.target.checked; persist(); if (state.faceAI) initFaceAI(); });
$('swAudio').addEventListener('change', async (e) => {
  state.audioEnhance = e.target.checked; persist();
  if (rec) { toast('هيتطبق بعد التسجيل ده'); return; }
  await openCamera();
});
$('btnUpdate').addEventListener('click', hardUpdate);
$('btnReset').addEventListener('click', async () => {
  Object.assign(state, DEFAULTS); perf.tier = 0; persist(); syncUI();
  sheet.classList.add('hidden');
  await openCamera();
  toast('رجعت كل الإعدادات زي الأول');
});

$('btnBackToCam').addEventListener('click', closeResult);
$('btnCloseRes').addEventListener('click', closeResult);
$('btnSave').addEventListener('click', saveResult);
$('btnShare').addEventListener('click', shareResult);
$('btnDiscard').addEventListener('click', () => {
  if (lastResult) { try { URL.revokeObjectURL(lastResult.url); } catch (e) {} }
  lastResult = null; thumbImg.classList.remove('on');
  closeResult();
});
$('btnRetry').addEventListener('click', () => openCamera());

/* tap to focus + double tap to flip */
let tapTimer = 0, lastTap = 0;
canvas.addEventListener('pointerdown', async (ev) => {
  const now = Date.now();
  if (now - lastTap < 300) { clearTimeout(tapTimer); lastTap = 0; if (!rec) { state.facing = state.facing === 'user' ? 'environment' : 'user'; persist(); await openCamera(); } return; }
  lastTap = now;
  const r = canvas.getBoundingClientRect();
  const x = clamp((ev.clientX - r.left) / r.width, 0, 1);
  const y = clamp((ev.clientY - r.top) / r.height, 0, 1);
  focusRing.style.left = (ev.clientX - $('app').getBoundingClientRect().left) + 'px';
  focusRing.style.top = (ev.clientY - $('app').getBoundingClientRect().top) + 'px';
  focusRing.classList.remove('hidden');
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => focusRing.classList.add('hidden'), 900);
  if (!track) return;
  const mx = state.mirror && state.facing === 'user' ? 1 - x : x;
  try {
    await track.applyConstraints({ advanced: [{ pointsOfInterest: [{ x: mx, y }], focusMode: 'single-shot' }] });
    setTimeout(() => { track && track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {}); }, 2200);
  } catch (e) {}
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && stream && !rec) startLoop();
});

/* install prompt */
let installEvent = null;
const isStandalone = () => {
  try {
    return window.matchMedia('(display-mode: standalone)').matches ||
           window.matchMedia('(display-mode: fullscreen)').matches ||
           navigator.standalone === true;
  } catch (e) { return false; }
};
function showInstallBar(show) {
  const bar = $('installBar');
  if (!bar) return;
  bar.classList.toggle('hidden', !show);
  document.body.classList.toggle('hasinstall', !!show);
}
function refreshInstallBar() {
  const dismissed = localStorage.getItem('saadcam.installDismissed') === '1';
  showInstallBar(!isStandalone() && !dismissed);
}
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e;
  refreshInstallBar();
});
window.addEventListener('appinstalled', () => {
  installEvent = null;
  showInstallBar(false);
  try { localStorage.setItem('saadcam.installed', '1'); } catch (e) {}
});
async function doInstall() {
  const ev = installEvent;
  installEvent = null;
  if (ev) {
    try {
      ev.prompt();
      const res = await Promise.race([
        ev.userChoice,
        new Promise((r) => setTimeout(() => r(null), 1500)),
      ]);
      if (res && res.outcome === 'accepted') { showInstallBar(false); return; }
      if (res && res.outcome === 'dismissed') return;
    } catch (e) {}
  }
  toast('دوس على ⋮ فوق في كروم ← «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية»', 6000);
}
const topInstall = $('btnInstallTop');
if (topInstall) topInstall.addEventListener('click', doInstall);
const topInstallX = $('btnInstallX');
if (topInstallX) topInstallX.addEventListener('click', () => {
  try { localStorage.setItem('saadcam.installDismissed', '1'); } catch (e) {}
  showInstallBar(false);
});
const settingsInstall = $('btnInstall');
if (settingsInstall) settingsInstall.addEventListener('click', doInstall);
refreshInstallBar();

/* service worker */
let reloadedOnce = false;
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadedOnce) return;
    reloadedOnce = true;
    location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then((reg) => { try { reg.update(); } catch (e) {} }).catch(() => {});
  });
}

async function hardUpdate() {
  toast('بحدّث التطبيق…', 1500);
  try { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map((r) => r.unregister())); } catch (e) {}
  try { const keys = await caches.keys(); await Promise.all(keys.map((k) => caches.delete(k))); } catch (e) {}
  location.reload();
}

/* boot */
async function boot() {
  syncUI();
  refreshInstallBar();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showBlocker('المتصفح مش بيدعم الكاميرا', 'افتح الرابط من كروم على الموبايل.');
    return;
  }
  await openCamera();
}

window.__saadcam = {
  state, info, face, perf,
  get ready() { return !!(stream && renderer && info.w); },
  get recording() { return !!rec; },
  get lastResult() { return lastResult; },
  startRec, stopRec, capturePhoto, openCamera, saveResult, closeResult,
  set(o) { Object.assign(state, o); persist(); syncUI(); },
  bitrate,
};

boot();
