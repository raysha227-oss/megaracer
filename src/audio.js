/**
 * FIA 2026-2027 Formula 1 Hybrid Power Unit & Environment Audio Synthesizer
 * Pure Web Audio API, zero external assets, zero dependencies.
 * Safe to import and invoke in headless Node.js ESM environments.
 */

const MASTER_GAIN = 0.72;
const SHIFT_CUT_SEC = 0.055;
const MIN_EXP_GAIN = 0.0001;

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function safeNum(v, fallback = 0) {
  return Number.isFinite(v) ? v : fallback;
}

function smoothstep(edge0, edge1, x) {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / denom, 0, 1);
  return t * t * (3 - 2 * t);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createSaturationCurve(drive = 2.4, samples = 1024) {
  const curve = new Float32Array(samples);
  const norm = Math.tanh(drive);
  const invNorm = norm > 1e-5 ? 1 / norm : 1;
  for (let i = 0; i < samples; i++) {
    const x = (i / (samples - 1)) * 2 - 1;
    // Slight asymmetric even-harmonic warmth for Inconel V6 exhaust headers
    const shaped = Math.tanh(drive * (x + 0.065 * x * x)) * invNorm;
    curve[i] = clamp(shaped, -1, 1);
  }
  return curve;
}

function createNoiseBuffers(ctx) {
  const sr = Math.max(8000, ctx.sampleRate || 48000);
  const rand = mulberry32(20260315);

  // 1) Pink noise (3.0s) via Paul Kellet's filter for aero wind, spray & rustle
  const pinkLen = Math.floor(sr * 3.0);
  const pinkBuf = ctx.createBuffer(1, pinkLen, sr);
  const pink = pinkBuf.getChannelData(0);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  let maxPink = 1e-5;
  for (let i = 0; i < pinkLen; i++) {
    const w = rand() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    const val = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    pink[i] = val;
    const absV = Math.abs(val);
    if (absV > maxPink) maxPink = absV;
  }
  const pinkScale = 0.82 / maxPink;
  for (let i = 0; i < pinkLen; i++) pink[i] *= pinkScale;
  // Crossfade tail into head for seamless looping
  const fadeSamples = Math.min(2048, Math.floor(pinkLen * 0.05));
  for (let i = 0; i < fadeSamples; i++) {
    const t = i / fadeSamples;
    const endIdx = pinkLen - fadeSamples + i;
    pink[endIdx] = pink[endIdx] * (1 - t) + pink[i] * t;
  }

  // 2) White noise (1.5s) for tyre screech, shift crack, pneumatic air, click
  const whiteLen = Math.floor(sr * 1.5);
  const whiteBuf = ctx.createBuffer(1, whiteLen, sr);
  const white = whiteBuf.getChannelData(0);
  for (let i = 0; i < whiteLen; i++) {
    white[i] = (rand() * 2 - 1) * 0.85;
  }

  // 3) Granular gravel crunch noise (2.0s) with sparse pebble impulse clusters
  const gravelLen = Math.floor(sr * 2.0);
  const gravelBuf = ctx.createBuffer(1, gravelLen, sr);
  const gravel = gravelBuf.getChannelData(0);
  let imp = 0;
  let lastP = 0;
  for (let i = 0; i < gravelLen; i++) {
    const r = rand();
    if (r > 0.9965) {
      imp = (0.55 + 0.45 * rand()) * (rand() > 0.5 ? 1 : -1);
    } else if (r > 0.985) {
      imp += (rand() * 2 - 1) * 0.35;
    }
    imp *= 0.91;
    const bed = (rand() * 2 - 1) * 0.22;
    const filtered = bed * 0.65 + lastP * 0.35;
    lastP = filtered;
    gravel[i] = clamp(filtered + imp * 0.85, -0.95, 0.95);
  }

  return { pinkBuf, whiteBuf, gravelBuf };
}

function getAudioContextCtor() {
  if (typeof window === 'undefined') return null;
  return window.AudioContext || window.webkitAudioContext || null;
}

function disconnectSafely(node) {
  if (!node) return;
  try {
    node.disconnect();
  } catch {
    // Node may already be disconnected
  }
}

export function createAudioEngine() {
  let ctx = null;
  let initialized = false;
  let muted = false;
  let nodes = null;
  let buffers = null;

  // Coherent state trackers (avoid GC and prevent double triggers)
  let simClock = 0;
  let lastShiftTime = -10;
  let lastManualBeepTime = -10;
  let lastImpactTime = -10;
  let lastChimeTime = -10;
  let lastWheelGunTime = -10;
  let lastAeroServoTime = -10;
  let lastFlutterTime = -10;
  let pitSecondBurstPending = false;
  let pitSecondBurstAt = 0;

  let prevGear = 1;
  let prevThrottle = 0;
  let prevAeroOpen = 0;
  let prevOvertakeEligible = false;
  let prevPitState = 'NONE';
  let prevHitWall = false;
  let prevLightsCount = 0;
  let prevPhase = 'MENU';
  let limiterPhase = 0;
  let overrunPhase = 0;
  let superClipPhase = 0;
  let statePrimed = false;

  function setParam(param, value, tc = 0.025) {
    if (!ctx || !param) return;
    const safeVal = safeNum(value, param.value);
    try {
      param.setTargetAtTime(safeVal, ctx.currentTime, Math.max(0.002, tc));
    } catch {
      // Guard against non-standard implementations
    }
  }

  function isReadyForOneShot() {
    return Boolean(ctx && initialized && !muted && ctx.state === 'running');
  }

  function buildGraph(audioCtx) {
    buffers = createNoiseBuffers(audioCtx);

    // Master output: masterGain -> compressor limiter -> destination
    const masterGain = audioCtx.createGain();
    masterGain.gain.value = muted ? 0 : MASTER_GAIN;

    const compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.value = -10;
    compressor.knee.value = 10;
    compressor.ratio.value = 12;
    compressor.attack.value = 0.002;
    compressor.release.value = 0.10;

    masterGain.connect(compressor);
    compressor.connect(audioCtx.destination);

    // Sub-buses
    const engineBus = audioCtx.createGain();
    engineBus.gain.value = 0;
    const turboBus = audioCtx.createGain();
    turboBus.gain.value = 0;
    const mgukBus = audioCtx.createGain();
    mgukBus.gain.value = 0;
    const windBus = audioCtx.createGain();
    windBus.gain.value = 0;
    const tyreBus = audioCtx.createGain();
    tyreBus.gain.value = 0;
    const kerbBus = audioCtx.createGain();
    kerbBus.gain.value = 0;
    const surfaceBus = audioCtx.createGain();
    surfaceBus.gain.value = 0;
    const wetBus = audioCtx.createGain();
    wetBus.gain.value = 0;
    const sfxBus = audioCtx.createGain();
    sfxBus.gain.value = 0.95;

    engineBus.connect(masterGain);
    turboBus.connect(masterGain);
    mgukBus.connect(masterGain);
    windBus.connect(masterGain);
    tyreBus.connect(masterGain);
    kerbBus.connect(masterGain);
    surfaceBus.connect(masterGain);
    wetBus.connect(masterGain);
    sfxBus.connect(masterGain);

    // -----------------------------------------------------------------------
    // 1. 1.6L V6 Turbo ICE Oscillator Bank
    // Firing frequency f0 = (rpm / 60) * 3
    // -----------------------------------------------------------------------
    const iceMix = audioCtx.createGain();
    iceMix.gain.value = 0.52;

    const oscSub = audioCtx.createOscillator();
    oscSub.type = 'triangle';
    const gSub = audioCtx.createGain();
    gSub.gain.value = 0.28;

    const oscFund = audioCtx.createOscillator();
    oscFund.type = 'sawtooth';
    const gFund = audioCtx.createGain();
    gFund.gain.value = 0.46;

    const oscH15 = audioCtx.createOscillator();
    oscH15.type = 'triangle';
    const gH15 = audioCtx.createGain();
    gH15.gain.value = 0.24;

    const oscH2 = audioCtx.createOscillator();
    oscH2.type = 'sawtooth';
    const gH2 = audioCtx.createGain();
    gH2.gain.value = 0.28;

    const oscH3 = audioCtx.createOscillator();
    oscH3.type = 'sawtooth';
    const gH3 = audioCtx.createGain();
    gH3.gain.value = 0.14;

    const oscRasp = audioCtx.createOscillator();
    oscRasp.type = 'square';
    const gRasp = audioCtx.createGain();
    gRasp.gain.value = 0.06;

    oscSub.connect(gSub).connect(iceMix);
    oscFund.connect(gFund).connect(iceMix);
    oscH15.connect(gH15).connect(iceMix);
    oscH2.connect(gH2).connect(iceMix);
    oscH3.connect(gH3).connect(iceMix);
    oscRasp.connect(gRasp).connect(iceMix);

    // Gentle asymmetric exhaust saturation wave-shaper
    const exhaustShaper = audioCtx.createWaveShaper();
    exhaustShaper.curve = createSaturationCurve(2.35, 1024);
    exhaustShaper.oversample = '2x';
    iceMix.connect(exhaustShaper);

    // Main lowpass + low-shelf body
    const exhaustLP = audioCtx.createBiquadFilter();
    exhaustLP.type = 'lowpass';
    exhaustLP.frequency.value = 1400;
    exhaustLP.Q.value = 1.6;

    const exhaustBody = audioCtx.createBiquadFilter();
    exhaustBody.type = 'lowshelf';
    exhaustBody.frequency.value = 190;
    exhaustBody.gain.value = 4.5;

    // Parallel dynamic bandpass for hollow titanium/Inconel header resonance
    const exhaustBP = audioCtx.createBiquadFilter();
    exhaustBP.type = 'bandpass';
    exhaustBP.frequency.value = 820;
    exhaustBP.Q.value = 2.6;

    const exhaustBPGain = audioCtx.createGain();
    exhaustBPGain.gain.value = 0.42;

    const exhaustCutGain = audioCtx.createGain();
    exhaustCutGain.gain.value = 1.0;

    exhaustShaper.connect(exhaustLP);
    exhaustLP.connect(exhaustBody);
    exhaustBody.connect(exhaustCutGain);

    exhaustShaper.connect(exhaustBP);
    exhaustBP.connect(exhaustBPGain);
    exhaustBPGain.connect(exhaustCutGain);

    exhaustCutGain.connect(engineBus);

    // Exhaust mechanical air hiss layered under high-load ICE
    const exhaustNoiseSrc = audioCtx.createBufferSource();
    exhaustNoiseSrc.buffer = buffers.pinkBuf;
    exhaustNoiseSrc.loop = true;
    const exhaustNoiseBP = audioCtx.createBiquadFilter();
    exhaustNoiseBP.type = 'bandpass';
    exhaustNoiseBP.frequency.value = 1350;
    exhaustNoiseBP.Q.value = 1.4;
    const exhaustNoiseGain = audioCtx.createGain();
    exhaustNoiseGain.gain.value = 0;
    exhaustNoiseSrc.connect(exhaustNoiseBP).connect(exhaustNoiseGain).connect(exhaustCutGain);

    // -----------------------------------------------------------------------
    // 2. Single Turbo Spool Whistle (no MGU-H in 2026!)
    // -----------------------------------------------------------------------
    const turboOsc = audioCtx.createOscillator();
    turboOsc.type = 'sine';
    const turboOscGain = audioCtx.createGain();
    turboOscGain.gain.value = 0;

    const turboBodyOsc = audioCtx.createOscillator();
    turboBodyOsc.type = 'triangle';
    const turboBodyGain = audioCtx.createGain();
    turboBodyGain.gain.value = 0;

    const turboNoiseSrc = audioCtx.createBufferSource();
    turboNoiseSrc.buffer = buffers.pinkBuf;
    turboNoiseSrc.loop = true;
    const turboNoiseBP = audioCtx.createBiquadFilter();
    turboNoiseBP.type = 'bandpass';
    turboNoiseBP.frequency.value = 2800;
    turboNoiseBP.Q.value = 5.2;
    const turboNoiseGain = audioCtx.createGain();
    turboNoiseGain.gain.value = 0;

    turboOsc.connect(turboOscGain).connect(turboBus);
    turboBodyOsc.connect(turboBodyGain).connect(turboBus);
    turboNoiseSrc.connect(turboNoiseBP).connect(turboNoiseGain).connect(turboBus);

    // -----------------------------------------------------------------------
    // 3. Signature 2026 MGU-K Hybrid Electric Whine (FM carrier + gear mesh)
    // -----------------------------------------------------------------------
    const mgukCarrier = audioCtx.createOscillator();
    mgukCarrier.type = 'sine';
    const mgukMod = audioCtx.createOscillator();
    mgukMod.type = 'sine';
    const mgukModGain = audioCtx.createGain();
    mgukModGain.gain.value = 20;
    mgukMod.connect(mgukModGain).connect(mgukCarrier.frequency);

    const mgukMesh = audioCtx.createOscillator();
    mgukMesh.type = 'triangle';
    const mgukMeshGain = audioCtx.createGain();
    mgukMeshGain.gain.value = 0.24;

    const mgukCarrierGain = audioCtx.createGain();
    mgukCarrierGain.gain.value = 0.72;

    const mgukBP = audioCtx.createBiquadFilter();
    mgukBP.type = 'bandpass';
    mgukBP.frequency.value = 1400;
    mgukBP.Q.value = 1.1;

    mgukCarrier.connect(mgukCarrierGain).connect(mgukBP);
    mgukMesh.connect(mgukMeshGain).connect(mgukBP);
    mgukBP.connect(mgukBus);

    // -----------------------------------------------------------------------
    // 4. Aero Wind Rush (Pink noise scaled by speed^2)
    // -----------------------------------------------------------------------
    const windSrc = audioCtx.createBufferSource();
    windSrc.buffer = buffers.pinkBuf;
    windSrc.loop = true;

    const windBP = audioCtx.createBiquadFilter();
    windBP.type = 'bandpass';
    windBP.frequency.value = 460;
    windBP.Q.value = 0.65;

    const windLP = audioCtx.createBiquadFilter();
    windLP.type = 'lowpass';
    windLP.frequency.value = 1600;
    windLP.Q.value = 0.7;

    windSrc.connect(windBP).connect(windLP).connect(windBus);

    // -----------------------------------------------------------------------
    // 5. Tyre Scrub & Lockup Squeal (Dual-band noise)
    // -----------------------------------------------------------------------
    const tyreSrc = audioCtx.createBufferSource();
    tyreSrc.buffer = buffers.whiteBuf;
    tyreSrc.loop = true;

    const tyreScrubBP = audioCtx.createBiquadFilter();
    tyreScrubBP.type = 'bandpass';
    tyreScrubBP.frequency.value = 540;
    tyreScrubBP.Q.value = 2.0;
    const tyreScrubGain = audioCtx.createGain();
    tyreScrubGain.gain.value = 0;

    const tyreSquealBP = audioCtx.createBiquadFilter();
    tyreSquealBP.type = 'bandpass';
    tyreSquealBP.frequency.value = 1280;
    tyreSquealBP.Q.value = 5.0;
    const tyreSquealGain = audioCtx.createGain();
    tyreSquealGain.gain.value = 0;

    tyreSrc.connect(tyreScrubBP).connect(tyreScrubGain).connect(tyreBus);
    tyreSrc.connect(tyreSquealBP).connect(tyreSquealGain).connect(tyreBus);

    // -----------------------------------------------------------------------
    // 6. Kerb Rumble (Low-freq pulsed thump modulated by speed)
    // -----------------------------------------------------------------------
    const kerbOsc = audioCtx.createOscillator();
    kerbOsc.type = 'triangle';
    kerbOsc.frequency.value = 58;

    const kerbNoiseSrc = audioCtx.createBufferSource();
    kerbNoiseSrc.buffer = buffers.pinkBuf;
    kerbNoiseSrc.loop = true;
    const kerbNoiseBP = audioCtx.createBiquadFilter();
    kerbNoiseBP.type = 'bandpass';
    kerbNoiseBP.frequency.value = 95;
    kerbNoiseBP.Q.value = 1.9;
    const kerbNoiseGain = audioCtx.createGain();
    kerbNoiseGain.gain.value = 0.55;

    const kerbSum = audioCtx.createGain();
    kerbSum.gain.value = 0.8;

    const kerbPulseGate = audioCtx.createGain();
    kerbPulseGate.gain.value = 0.55;

    const kerbLFO = audioCtx.createOscillator();
    kerbLFO.type = 'square';
    kerbLFO.frequency.value = 20;
    const kerbLFODepth = audioCtx.createGain();
    kerbLFODepth.gain.value = 0.45;
    kerbLFO.connect(kerbLFODepth).connect(kerbPulseGate.gain);

    kerbOsc.connect(kerbSum);
    kerbNoiseSrc.connect(kerbNoiseBP).connect(kerbNoiseGain).connect(kerbSum);
    kerbSum.connect(kerbPulseGate).connect(kerbBus);

    // -----------------------------------------------------------------------
    // 7. Gravel / Grass Off-Track Crunch
    // -----------------------------------------------------------------------
    const gravelSrc = audioCtx.createBufferSource();
    gravelSrc.buffer = buffers.gravelBuf;
    gravelSrc.loop = true;
    const gravelBP = audioCtx.createBiquadFilter();
    gravelBP.type = 'bandpass';
    gravelBP.frequency.value = 1150;
    gravelBP.Q.value = 1.25;
    const gravelGain = audioCtx.createGain();
    gravelGain.gain.value = 0;

    const grassSrc = audioCtx.createBufferSource();
    grassSrc.buffer = buffers.pinkBuf;
    grassSrc.loop = true;
    const grassBP = audioCtx.createBiquadFilter();
    grassBP.type = 'bandpass';
    grassBP.frequency.value = 560;
    grassBP.Q.value = 0.85;
    const grassGain = audioCtx.createGain();
    grassGain.gain.value = 0;

    gravelSrc.connect(gravelBP).connect(gravelGain).connect(surfaceBus);
    grassSrc.connect(grassBP).connect(grassGain).connect(surfaceBus);

    // -----------------------------------------------------------------------
    // 8. Wet Spray / Rain Hiss
    // -----------------------------------------------------------------------
    const wetSrc = audioCtx.createBufferSource();
    wetSrc.buffer = buffers.pinkBuf;
    wetSrc.loop = true;
    const wetHP = audioCtx.createBiquadFilter();
    wetHP.type = 'highpass';
    wetHP.frequency.value = 1400;
    wetHP.Q.value = 0.6;
    const wetLP = audioCtx.createBiquadFilter();
    wetLP.type = 'lowpass';
    wetLP.frequency.value = 5800;
    wetSrc.connect(wetHP).connect(wetLP).connect(wetBus);

    // Start all continuous oscillators and looped noise sources
    const t0 = audioCtx.currentTime;
    const startNodes = [
      oscSub, oscFund, oscH15, oscH2, oscH3, oscRasp,
      exhaustNoiseSrc,
      turboOsc, turboBodyOsc, turboNoiseSrc,
      mgukCarrier, mgukMod, mgukMesh,
      windSrc, tyreSrc,
      kerbOsc, kerbNoiseSrc, kerbLFO,
      gravelSrc, grassSrc, wetSrc,
    ];
    for (let i = 0; i < startNodes.length; i++) {
      startNodes[i].start(t0);
    }

    return {
      masterGain, compressor,
      engineBus, turboBus, mgukBus, windBus, tyreBus, kerbBus, surfaceBus, wetBus, sfxBus,
      oscSub, oscFund, oscH15, oscH2, oscH3, oscRasp,
      gSub, gFund, gH15, gH2, gH3, gRasp,
      exhaustLP, exhaustBP, exhaustBPGain, exhaustBody, exhaustCutGain,
      exhaustNoiseBP, exhaustNoiseGain,
      turboOsc, turboOscGain, turboBodyOsc, turboBodyGain, turboNoiseBP, turboNoiseGain,
      mgukCarrier, mgukMod, mgukModGain, mgukMesh, mgukCarrierGain, mgukMeshGain, mgukBP,
      windBP, windLP,
      tyreScrubBP, tyreScrubGain, tyreSquealBP, tyreSquealGain,
      kerbOsc, kerbLFO,
      gravelBP, gravelGain, grassBP, grassGain,
    };
  }

  function unlock() {
    const AudioCtxCtor = getAudioContextCtor();
    if (!AudioCtxCtor) return false;

    try {
      if (!ctx) {
        ctx = new AudioCtxCtor({ latencyHint: 'interactive' });
      }
      if (!initialized && ctx) {
        nodes = buildGraph(ctx);
        initialized = true;
      }
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        const res = ctx.resume();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      }
      if (nodes) {
        setParam(nodes.masterGain.gain, muted ? 0 : MASTER_GAIN, 0.04);
      }
      return true;
    } catch {
      return false;
    }
  }

  function setMuted(m) {
    muted = Boolean(m);
    if (ctx && nodes) {
      setParam(nodes.masterGain.gain, muted ? 0 : MASTER_GAIN, 0.035);
    }
  }

  function isMuted() {
    return muted;
  }

  function getClock() {
    return ctx && Number.isFinite(ctx.currentTime) ? Math.max(simClock, ctx.currentTime) : simClock;
  }

  function triggerBeep(freq = 523.25, dur = 0.16, gain = 0.24, isAuto = false) {
    if (!isAuto) lastManualBeepTime = getClock();
    if (!isReadyForOneShot()) return;

    const f = clamp(safeNum(freq, 523.25), 80, 4000);
    const d = clamp(safeNum(dur, 0.16), 0.02, 2.0);
    const g = clamp(safeNum(gain, 0.24), 0.001, 0.8);
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, now);

    const harm = ctx.createOscillator();
    harm.type = 'triangle';
    harm.frequency.setValueAtTime(f * 2, now);

    const harmGain = ctx.createGain();
    harmGain.gain.setValueAtTime(0.12, now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(MIN_EXP_GAIN, now);
    env.gain.linearRampToValueAtTime(g, now + 0.004);
    env.gain.setValueAtTime(g * 0.92, now + Math.max(0.01, d * 0.72));
    env.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + d);

    osc.connect(env);
    harm.connect(harmGain).connect(env);
    env.connect(nodes.sfxBus);

    osc.onended = () => {
      disconnectSafely(osc);
      disconnectSafely(harm);
      disconnectSafely(harmGain);
      disconnectSafely(env);
    };
    osc.start(now);
    harm.start(now);
    osc.stop(now + d + 0.02);
    harm.stop(now + d + 0.02);
  }

  function playBeep(freq = 523.25, dur = 0.16, gain = 0.24) {
    triggerBeep(freq, dur, gain, false);
  }

  function playClick() {
    if (!isReadyForOneShot()) return;
    const now = ctx.currentTime;

    // Crisp mechanical detent burst (microswitch snap)
    const noise = ctx.createBufferSource();
    noise.buffer = buffers.whiteBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(3200, now);
    bp.Q.setValueAtTime(3.8, now);
    const nEnv = ctx.createGain();
    nEnv.gain.setValueAtTime(0.28, now);
    nEnv.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.012);

    // Subtle tactile low knock for carbon button body
    const knock = ctx.createOscillator();
    knock.type = 'triangle';
    knock.frequency.setValueAtTime(240, now);
    knock.frequency.exponentialRampToValueAtTime(95, now + 0.018);
    const kEnv = ctx.createGain();
    kEnv.gain.setValueAtTime(0.18, now);
    kEnv.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.020);

    noise.connect(bp).connect(nEnv).connect(nodes.sfxBus);
    knock.connect(kEnv).connect(nodes.sfxBus);

    knock.onended = () => {
      disconnectSafely(noise);
      disconnectSafely(bp);
      disconnectSafely(nEnv);
      disconnectSafely(knock);
      disconnectSafely(kEnv);
    };
    noise.start(now, Math.min(0.4, (now * 7.3) % 0.8), 0.018);
    knock.start(now);
    knock.stop(now + 0.026);
  }

  function playShift(isDownshift = false) {
    const clk = getClock();
    if (clk - lastShiftTime < 0.045) return;
    lastShiftTime = clk;
    if (!isReadyForOneShot()) return;

    const now = ctx.currentTime;

    // Crisp 55ms exhaust ignition cut
    const cutParam = nodes.exhaustCutGain.gain;
    try {
      cutParam.cancelScheduledValues(now);
      cutParam.setValueAtTime(1.0, now);
      cutParam.linearRampToValueAtTime(0.06, now + 0.004);
      cutParam.setValueAtTime(0.07, now + SHIFT_CUT_SEC);
      cutParam.linearRampToValueAtTime(1.0, now + SHIFT_CUT_SEC + 0.042);
    } catch {
      // ignore scheduling fallback
    }

    // Low punch exhaust pop / bark
    const popOsc = ctx.createOscillator();
    popOsc.type = 'triangle';
    const startFreq = isDownshift ? 195 : 155;
    const endFreq = isDownshift ? 62 : 44;
    popOsc.frequency.setValueAtTime(startFreq, now + 0.005);
    popOsc.frequency.exponentialRampToValueAtTime(endFreq, now + 0.072);

    const popGain = ctx.createGain();
    popGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
    popGain.gain.linearRampToValueAtTime(isDownshift ? 0.30 : 0.36, now + 0.008);
    popGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.088);

    // Exhaust crack noise burst
    const crack = ctx.createBufferSource();
    crack.buffer = buffers.whiteBuf;
    const crackBP = ctx.createBiquadFilter();
    crackBP.type = 'bandpass';
    crackBP.frequency.setValueAtTime(isDownshift ? 860 : 620, now + 0.006);
    crackBP.Q.setValueAtTime(1.7, now + 0.006);

    const crackGain = ctx.createGain();
    crackGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
    crackGain.gain.linearRampToValueAtTime(isDownshift ? 0.24 : 0.30, now + 0.010);
    crackGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.058);

    popOsc.connect(popGain).connect(nodes.sfxBus);
    crack.connect(crackBP).connect(crackGain).connect(nodes.sfxBus);

    popOsc.onended = () => {
      disconnectSafely(popOsc);
      disconnectSafely(popGain);
      disconnectSafely(crack);
      disconnectSafely(crackBP);
      disconnectSafely(crackGain);
    };
    popOsc.start(now);
    popOsc.stop(now + 0.10);
    crack.start(now + 0.004, (now * 3.1) % 0.9, 0.068);
  }

  function playWheelGun() {
    const clk = getClock();
    if (clk - lastWheelGunTime < 0.08) return;
    lastWheelGunTime = clk;
    if (!isReadyForOneShot()) return;

    const now = ctx.currentTime;
    const dur = 0.44;

    // Spinning pneumatic rotor whine ("bzzzzrrrt")
    const rotor = ctx.createOscillator();
    rotor.type = 'sawtooth';
    rotor.frequency.setValueAtTime(920, now);
    rotor.frequency.exponentialRampToValueAtTime(2150, now + 0.09);
    rotor.frequency.setValueAtTime(1850, now + 0.28);
    rotor.frequency.exponentialRampToValueAtTime(1320, now + dur);

    // Impact hammer chopper (rapid ~38 Hz pneumatic rattle)
    const hammerLFO = ctx.createOscillator();
    hammerLFO.type = 'square';
    hammerLFO.frequency.setValueAtTime(34, now);
    hammerLFO.frequency.linearRampToValueAtTime(46, now + 0.26);
    hammerLFO.frequency.linearRampToValueAtTime(28, now + dur);

    const hammerDepth = ctx.createGain();
    hammerDepth.gain.value = 0.45;

    const hammerGate = ctx.createGain();
    hammerGate.gain.value = 0.55;

    const gunBP = ctx.createBiquadFilter();
    gunBP.type = 'bandpass';
    gunBP.frequency.setValueAtTime(1750, now);
    gunBP.Q.setValueAtTime(2.2, now);

    const gunEnv = ctx.createGain();
    gunEnv.gain.setValueAtTime(MIN_EXP_GAIN, now);
    gunEnv.gain.linearRampToValueAtTime(0.30, now + 0.015);
    gunEnv.gain.setValueAtTime(0.28, now + dur - 0.06);
    gunEnv.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + dur);

    // Compressed air exhaust hiss
    const air = ctx.createBufferSource();
    air.buffer = buffers.whiteBuf;
    const airBP = ctx.createBiquadFilter();
    airBP.type = 'bandpass';
    airBP.frequency.setValueAtTime(2700, now);
    airBP.Q.setValueAtTime(1.5, now);
    const airEnv = ctx.createGain();
    airEnv.gain.setValueAtTime(MIN_EXP_GAIN, now);
    airEnv.gain.linearRampToValueAtTime(0.18, now + 0.02);
    airEnv.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + dur + 0.03);

    hammerLFO.connect(hammerDepth).connect(hammerGate.gain);
    rotor.connect(gunBP).connect(hammerGate).connect(gunEnv).connect(nodes.sfxBus);
    air.connect(airBP).connect(airEnv).connect(nodes.sfxBus);

    rotor.onended = () => {
      disconnectSafely(rotor);
      disconnectSafely(hammerLFO);
      disconnectSafely(hammerDepth);
      disconnectSafely(hammerGate);
      disconnectSafely(gunBP);
      disconnectSafely(gunEnv);
      disconnectSafely(air);
      disconnectSafely(airBP);
      disconnectSafely(airEnv);
    };
    rotor.start(now);
    hammerLFO.start(now);
    air.start(now, (now * 5.7) % 0.7, dur + 0.04);
    rotor.stop(now + dur + 0.03);
    hammerLFO.stop(now + dur + 0.03);
  }

  function playOvertakeChime() {
    const clk = getClock();
    if (clk - lastChimeTime < 0.8) return;
    lastChimeTime = clk;
    if (!isReadyForOneShot()) return;

    const now = ctx.currentTime;
    const notes = [784.0, 1046.5]; // G5 -> C6 clean double chime
    for (let i = 0; i < notes.length; i++) {
      const t = now + i * 0.072;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], t);

      const env = ctx.createGain();
      env.gain.setValueAtTime(MIN_EXP_GAIN, t);
      env.gain.linearRampToValueAtTime(i === 0 ? 0.16 : 0.20, t + 0.008);
      env.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, t + 0.18);

      osc.connect(env).connect(nodes.sfxBus);
      osc.onended = () => {
        disconnectSafely(osc);
        disconnectSafely(env);
      };
      osc.start(t);
      osc.stop(t + 0.20);
    }
  }

  function playImpactThud(intensity = 0.7) {
    const clk = getClock();
    if (clk - lastImpactTime < 0.14) return;
    lastImpactTime = clk;
    if (!isReadyForOneShot()) return;

    const k = clamp(safeNum(intensity, 0.7), 0.15, 1.0);
    const now = ctx.currentTime;

    const thud = ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(115 * (0.85 + 0.25 * k), now);
    thud.frequency.exponentialRampToValueAtTime(34, now + 0.16);

    const tEnv = ctx.createGain();
    tEnv.gain.setValueAtTime(0.42 * k, now);
    tEnv.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.20);

    const crunch = ctx.createBufferSource();
    crunch.buffer = buffers.gravelBuf;
    const cLP = ctx.createBiquadFilter();
    cLP.type = 'lowpass';
    cLP.frequency.setValueAtTime(1600, now);
    const cEnv = ctx.createGain();
    cEnv.gain.setValueAtTime(0.26 * k, now);
    cEnv.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.18);

    thud.connect(tEnv).connect(nodes.sfxBus);
    crunch.connect(cLP).connect(cEnv).connect(nodes.sfxBus);

    thud.onended = () => {
      disconnectSafely(thud);
      disconnectSafely(tEnv);
      disconnectSafely(crunch);
      disconnectSafely(cLP);
      disconnectSafely(cEnv);
    };
    thud.start(now);
    thud.stop(now + 0.22);
    crunch.start(now, (now * 4.3) % 0.9, 0.20);
  }

  function playTurboFlutter(spool = 0.7) {
    const clk = getClock();
    if (clk - lastFlutterTime < 0.25) return;
    lastFlutterTime = clk;
    if (!isReadyForOneShot()) return;

    const s = clamp(safeNum(spool, 0.7), 0.3, 1.0);
    const now = ctx.currentTime;
    const pulses = 3;
    for (let i = 0; i < pulses; i++) {
      const t = now + i * 0.052;
      const amp = 0.055 * s * (1 - i * 0.28);
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(2150 + i * 110, t);
      osc.frequency.exponentialRampToValueAtTime(1450, t + 0.042);

      const env = ctx.createGain();
      env.gain.setValueAtTime(MIN_EXP_GAIN, t);
      env.gain.linearRampToValueAtTime(amp, t + 0.008);
      env.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, t + 0.046);

      osc.connect(env).connect(nodes.sfxBus);
      osc.onended = () => {
        disconnectSafely(osc);
        disconnectSafely(env);
      };
      osc.start(t);
      osc.stop(t + 0.052);
    }
  }

  function playAeroServo(opening = true) {
    const clk = getClock();
    if (clk - lastAeroServoTime < 0.18) return;
    lastAeroServoTime = clk;
    if (!isReadyForOneShot()) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    if (opening) {
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(980, now + 0.09);
    } else {
      osc.frequency.setValueAtTime(860, now);
      osc.frequency.exponentialRampToValueAtTime(420, now + 0.075);
    }
    const env = ctx.createGain();
    env.gain.setValueAtTime(MIN_EXP_GAIN, now);
    env.gain.linearRampToValueAtTime(0.055, now + 0.01);
    env.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.10);

    osc.connect(env).connect(nodes.sfxBus);
    osc.onended = () => {
      disconnectSafely(osc);
      disconnectSafely(env);
    };
    osc.start(now);
    osc.stop(now + 0.12);
  }

  function silenceContinuous(tc = 0.08) {
    if (!nodes) return;
    setParam(nodes.engineBus.gain, 0, tc);
    setParam(nodes.turboBus.gain, 0, tc);
    setParam(nodes.mgukBus.gain, 0, tc);
    setParam(nodes.windBus.gain, 0, tc);
    setParam(nodes.tyreBus.gain, 0, tc);
    setParam(nodes.kerbBus.gain, 0, tc);
    setParam(nodes.surfaceBus.gain, 0, tc);
    setParam(nodes.wetBus.gain, 0, tc);
  }

  function update(car, raceState, dt, events) {
    const safeDt = clamp(safeNum(dt, 1 / 60), 0.001, 0.1);
    simClock += safeDt;

    const phase = raceState && raceState.phase ? raceState.phase : 'RACING';
    const lightsCount = raceState ? safeNum(raceState.lightsCount, 0) : 0;

    // Process explicit one-shot events regardless of car state
    let explicitShiftHandled = false;
    let explicitOvertakeHandled = false;
    let explicitImpactHandled = false;
    let explicitWheelGunHandled = false;
    let explicitLightsHandled = false;

    if (events) {
      if (events.click) playClick();

      if (events.shift || events.upshifted || events.downshifted || events.shiftPop) {
        playShift(Boolean(events.downshifted));
        explicitShiftHandled = true;
      }

      if (events.wheelGun || events.pitWheelGun) {
        playWheelGun();
        explicitWheelGunHandled = true;
      }

      if (events.overtakeArmed || events.overtakeChime) {
        playOvertakeChime();
        explicitOvertakeHandled = true;
      }

      if (events.lightsOut) {
        triggerBeep(880, 0.34, 0.28, true);
        explicitLightsHandled = true;
      } else if (events.lightBeep || events.lightsBeep) {
        triggerBeep(440, 0.18, 0.22, true);
        explicitLightsHandled = true;
      } else if (events.beep) {
        if (typeof events.beep === 'object') {
          triggerBeep(events.beep.freq, events.beep.dur, events.beep.gain, true);
        } else {
          triggerBeep(440, 0.16, 0.22, true);
        }
        explicitLightsHandled = true;
      }

      if (events.hitWall || events.collision || events.impact) {
        const k = typeof events.impact === 'number' ? events.impact : 0.72;
        playImpactThud(k);
        explicitImpactHandled = true;
      }

      if (events.aeroOpen) playAeroServo(true);
      if (events.aeroClose) playAeroServo(false);
    }

    const nowClk = getClock();

    // Auto-detect FIA start-lights sequence transitions if not explicitly sent
    if (statePrimed && !explicitLightsHandled) {
      const recentlyManuallyBeeped = (nowClk - lastManualBeepTime) < 0.22;
      if (!recentlyManuallyBeeped) {
        if (phase === 'LIGHTS' && lightsCount > prevLightsCount && lightsCount >= 1 && lightsCount <= 5) {
          triggerBeep(440, 0.18, 0.23, true);
        } else if (prevPhase === 'LIGHTS' && phase === 'RACING') {
          triggerBeep(880, 0.36, 0.29, true);
        }
      }
    }

    if (pitSecondBurstPending && nowClk >= pitSecondBurstAt) {
      pitSecondBurstPending = false;
      if (car && car.pitState === 'STOPPING') {
        playWheelGun();
      }
    }

    // Update phase trackers even if paused/menu/no car
    if (!car || phase === 'MENU') {
      silenceContinuous(0.12);
      prevPhase = phase;
      prevLightsCount = lightsCount;
      statePrimed = true;
      return;
    }

    // Extract safe car telemetry (zero allocations)
    const speed = Math.max(0, safeNum(car.speed, 0));
    const rpm = clamp(safeNum(car.rpm, 4200), 1200, 15500);
    const rpmNorm = clamp((rpm - 3800) / 11200, 0, 1.05);
    const throttle = clamp(safeNum(car.throttle, 0), 0, 1);
    const gear = Math.round(clamp(safeNum(car.gear, 1), 0, 8));
    const mgukKW = safeNum(car.mgukKW, 0);
    const turboSpool = clamp(safeNum(car.turboSpool, 0), 0, 1);
    const aeroOpen = clamp(safeNum(car.aeroOpen, 0), 0, 1);
    const slipstream = clamp(safeNum(car.slipstreamFactor, 0), 0, 1);
    const kerbRumble = clamp(safeNum(car.kerbRumble, 0), 0, 1);
    const surface = car.surface || 'ASPHALT';
    const offTrackWheels = clamp(safeNum(car.offTrackWheels, 0), 0, 4);
    const wetness = raceState ? clamp(safeNum(raceState.wetness, 0), 0, 1) : 0;
    const superClipping = Boolean(car.superClipping);
    const brakingRegen = Boolean(car.brakingRegen);
    const boostActive = Boolean(car.boostActive);
    const overtakeActive = Boolean(car.overtakeActive);
    const overtakeEligible = Boolean(car.overtakeEligible);
    const pitState = car.pitState || 'NONE';
    const pitLimiter = Boolean(car.pitLimiter);
    const hitWall = Boolean(car.hitWall);

    // Re-baseline edge detectors when entering a fresh race start sequence
    const enteringLights = prevPhase !== phase && phase === 'LIGHTS';
    if (enteringLights) {
      pitSecondBurstPending = false;
      prevGear = gear;
      prevThrottle = throttle;
      prevAeroOpen = aeroOpen;
      prevOvertakeEligible = overtakeEligible;
      prevPitState = pitState;
      prevHitWall = hitWall;
    }

    // State-edge one-shot detectors
    if (statePrimed && !enteringLights) {
      if (!explicitShiftHandled && gear !== prevGear && gear >= 1 && prevGear >= 1) {
        playShift(gear < prevGear);
      }
      if (!explicitOvertakeHandled && overtakeEligible && !prevOvertakeEligible && phase === 'RACING') {
        playOvertakeChime();
      }
      if (!explicitImpactHandled && hitWall && !prevHitWall && speed > 4) {
        playImpactThud(clamp(speed / 45, 0.3, 1.0));
      }
      if (!explicitWheelGunHandled && pitState === 'STOPPING' && prevPitState !== 'STOPPING') {
        playWheelGun();
        pitSecondBurstPending = true;
        pitSecondBurstAt = nowClk + 0.68;
      }
      if (prevThrottle > 0.68 && throttle < 0.22 && turboSpool > 0.45 && speed > 18) {
        playTurboFlutter(turboSpool);
      }
      if (prevAeroOpen < 0.15 && aeroOpen >= 0.15) {
        playAeroServo(true);
      } else if (prevAeroOpen > 0.85 && aeroOpen <= 0.85 && car.aeroForceCloseReason) {
        playAeroServo(false);
      }
    }

    prevGear = gear;
    prevThrottle = throttle;
    prevAeroOpen = aeroOpen;
    prevOvertakeEligible = overtakeEligible;
    prevPitState = pitState;
    prevHitWall = hitWall;
    prevLightsCount = lightsCount;
    prevPhase = phase;
    statePrimed = true;

    if (!ctx || !initialized || !nodes) return;

    // Quiet pause / finished cooldown if dt is nearly frozen
    const inRaceOrLights = phase === 'LIGHTS' || phase === 'RACING';
    if (!inRaceOrLights && phase === 'FINISHED' && speed < 3) {
      silenceContinuous(0.18);
      return;
    }

    // -----------------------------------------------------------------------
    // 1. 1.6L V6 Turbo ICE Synthesis
    // Authentic V6 4-stroke firing frequency: f0 = (rpm / 60) * 3
    // -----------------------------------------------------------------------
    const f0 = clamp((rpm / 60) * 3, 55, 820);
    setParam(nodes.oscSub.frequency, f0 * 0.5, 0.014);
    setParam(nodes.oscFund.frequency, f0, 0.014);
    setParam(nodes.oscH15.frequency, f0 * 1.5, 0.014);
    setParam(nodes.oscH2.frequency, f0 * 2.0, 0.014);
    setParam(nodes.oscH3.frequency, f0 * 3.0, 0.014);
    setParam(nodes.oscRasp.frequency, f0 * 1.004, 0.016);

    // Load-dependent harmonic mix (screaming top-end under load, hollow off-throttle)
    const load = 0.25 + 0.75 * throttle;
    setParam(nodes.gSub.gain, 0.28 - 0.08 * rpmNorm, 0.03);
    setParam(nodes.gFund.gain, 0.42 + 0.12 * throttle, 0.025);
    setParam(nodes.gH15.gain, 0.17 + 0.14 * rpmNorm, 0.025);
    setParam(nodes.gH2.gain, 0.18 + 0.18 * load * rpmNorm, 0.025);
    setParam(nodes.gH3.gain, 0.06 + 0.17 * throttle * rpmNorm, 0.025);
    setParam(nodes.gRasp.gain, 0.04 + 0.05 * load, 0.03);

    // Dynamic exhaust filters
    const lpFreq = clamp(820 + throttle * 1650 + rpmNorm * 2700, 500, 6200);
    const bpFreq = clamp(f0 * (2.0 + 0.45 * throttle), 300, 3600);
    setParam(nodes.exhaustLP.frequency, lpFreq, 0.022);
    setParam(nodes.exhaustBP.frequency, bpFreq, 0.020);
    setParam(nodes.exhaustBPGain.gain, 0.30 + 0.28 * throttle + 0.12 * rpmNorm, 0.025);
    setParam(nodes.exhaustBody.gain, 5.2 - 2.4 * rpmNorm, 0.04);

    // Exhaust mechanical rush under high throttle & RPM
    setParam(nodes.exhaustNoiseBP.frequency, clamp(900 + rpmNorm * 1900, 600, 3600), 0.03);
    setParam(nodes.exhaustNoiseGain.gain, 0.02 + 0.12 * throttle * (0.35 + 0.65 * rpmNorm), 0.03);

    // Overrun burble & pit-limiter stutter modulation
    let modGain = 1.0;
    if (pitLimiter && speed > 10 && gear > 0) {
      limiterPhase += safeDt * 21.5;
      modGain = Math.sin(limiterPhase * Math.PI * 2) > 0.25 ? 0.56 : 1.0;
    } else if (throttle < 0.07 && rpm > 6800 && speed > 20) {
      overrunPhase += safeDt * (28 + rpmNorm * 16);
      const pulse = Math.sin(overrunPhase) * Math.sin(overrunPhase * 0.37);
      modGain = 0.86 + 0.14 * pulse;
    }

    const pitStopIdleTrim = pitState === 'STOPPING' ? 0.55 : 1.0;
    const baseEngineGain = (0.19 + 0.19 * throttle + 0.08 * rpmNorm) * pitStopIdleTrim * modGain;
    setParam(nodes.engineBus.gain, clamp(baseEngineGain, 0, 0.50), 0.022);

    // -----------------------------------------------------------------------
    // 2. Turbo Spool Whistle (tracking car.turboSpool & RPM)
    // -----------------------------------------------------------------------
    const turboPitch = clamp(1350 + turboSpool * 3400 + rpmNorm * 1550, 1200, 6600);
    setParam(nodes.turboOsc.frequency, turboPitch, 0.035);
    setParam(nodes.turboBodyOsc.frequency, turboPitch * 0.5, 0.035);
    setParam(nodes.turboNoiseBP.frequency, clamp(1700 + turboSpool * 3000, 1500, 5600), 0.04);

    const spoolCurve = turboSpool * turboSpool;
    setParam(nodes.turboOscGain.gain, 0.044 * spoolCurve, 0.035);
    setParam(nodes.turboBodyGain.gain, 0.022 * spoolCurve, 0.035);
    setParam(nodes.turboNoiseGain.gain, 0.052 * turboSpool * (0.28 + 0.72 * throttle), 0.04);
    setParam(nodes.turboBus.gain, turboSpool > 0.02 ? 1.0 : 0.0, 0.04);

    // -----------------------------------------------------------------------
    // 3. Signature 2026 MGU-K Hybrid Electric Whine
    // Deploy (>0): rising sharp pitch, higher edge on Boost/Overtake
    // Regen (<0): descending sci-fi generator hum, pulsed shimmer on super-clip
    // -----------------------------------------------------------------------
    const speedNorm = clamp(speed / 100, 0, 1.15); // 100 m/s = 360 km/h
    const absKW = Math.abs(mgukKW);
    const powerNorm = clamp(absKW / 350, 0, 1.25);
    const speedGate = smoothstep(3, 18, speed);
    const powerGate = smoothstep(3, 32, absKW);

    let mgukGain = 0;
    let carrierFreq = 600;
    let modRatio = 1.5;
    let modDepth = 25;
    let meshMix = 0.24;
    let bpCenter = 1400;

    if (mgukKW >= 0) {
      // Deploy: sleek rising electric pitch proportional to speed & deploy kW
      const boostLift = (boostActive || overtakeActive) ? 240 : 0;
      carrierFreq = 620 + speedNorm * 1480 + powerNorm * 660 + boostLift;
      modRatio = 1.5;
      modDepth = carrierFreq * (0.035 + 0.055 * powerNorm);
      meshMix = 0.22 + 0.14 * powerNorm;
      bpCenter = carrierFreq * 1.15;
      mgukGain = speedGate * powerGate * (0.045 + 0.088 * powerNorm + (boostActive ? 0.022 : 0));
    } else {
      // Regen / Super-clip: descending sci-fi generator hum
      const regenBend = brakingRegen ? 0.80 : 0.88;
      carrierFreq = (520 + speedNorm * 1320 + powerNorm * 340) * regenBend;
      if (superClipping) {
        carrierFreq *= 1.14;
        superClipPhase += safeDt * 13.5;
      }
      modRatio = 2.0;
      modDepth = carrierFreq * (0.065 + 0.08 * powerNorm);
      meshMix = 0.30 + 0.12 * powerNorm;
      bpCenter = carrierFreq * 1.0;
      const clipShimmer = superClipping ? (0.86 + 0.14 * Math.sin(superClipPhase * Math.PI * 2)) : 1.0;
      mgukGain = speedGate * powerGate * (0.055 + 0.095 * powerNorm) * clipShimmer;
    }

    carrierFreq = clamp(carrierFreq, 240, 4200);
    setParam(nodes.mgukCarrier.frequency, carrierFreq, 0.028);
    setParam(nodes.mgukMod.frequency, clamp(carrierFreq * modRatio, 360, 8400), 0.028);
    setParam(nodes.mgukModGain.gain, clamp(modDepth, 0, 900), 0.03);
    setParam(nodes.mgukMesh.frequency, clamp(carrierFreq * 2.0, 480, 7600), 0.028);
    setParam(nodes.mgukMeshGain.gain, meshMix, 0.03);
    setParam(nodes.mgukBP.frequency, clamp(bpCenter, 360, 5200), 0.035);
    setParam(nodes.mgukBus.gain, clamp(mgukGain, 0, 0.18), 0.032);

    // -----------------------------------------------------------------------
    // 4. Aero Wind Rush (scaled by speed^2, tighter in Straight Mode, quieter in tow)
    // -----------------------------------------------------------------------
    const speedRatio = clamp(speed / 96, 0, 1.2);
    const windPow2 = speedRatio * speedRatio;
    const straightTrim = 1 - 0.14 * aeroOpen;
    const towTrim = 1 - 0.36 * slipstream;
    const windFreq = clamp((360 + speedNorm * 680 + aeroOpen * 260) * (1 - 0.22 * slipstream), 240, 1800);
    const windLPFreq = clamp((1150 + speedNorm * 2400 + aeroOpen * 450) * (1 - 0.24 * slipstream), 600, 4800);

    setParam(nodes.windBP.frequency, windFreq, 0.045);
    setParam(nodes.windBP.Q, 0.62 + 0.42 * aeroOpen, 0.06);
    setParam(nodes.windLP.frequency, windLPFreq, 0.05);
    setParam(nodes.windBus.gain, clamp(0.155 * windPow2 * straightTrim * towTrim, 0, 0.20), 0.045);

    // -----------------------------------------------------------------------
    // 5. Tyre Scrub & Lockup Squeal (max across all 4 tyres)
    // -----------------------------------------------------------------------
    let maxSlip = 0;
    let maxLockup = 0;
    const tyres = car.tyres;
    if (tyres) {
      const fl = tyres.fl;
      const fr = tyres.fr;
      const rl = tyres.rl;
      const rr = tyres.rr;
      if (fl) {
        const s = safeNum(fl.slip, 0);
        const l = safeNum(fl.lockup, 0);
        if (s > maxSlip) maxSlip = s;
        if (l > maxLockup) maxLockup = l;
      }
      if (fr) {
        const s = safeNum(fr.slip, 0);
        const l = safeNum(fr.lockup, 0);
        if (s > maxSlip) maxSlip = s;
        if (l > maxLockup) maxLockup = l;
      }
      if (rl) {
        const s = safeNum(rl.slip, 0);
        const l = safeNum(rl.lockup, 0);
        if (s > maxSlip) maxSlip = s;
        if (l > maxLockup) maxLockup = l;
      }
      if (rr) {
        const s = safeNum(rr.slip, 0);
        const l = safeNum(rr.lockup, 0);
        if (s > maxSlip) maxSlip = s;
        if (l > maxLockup) maxLockup = l;
      }
    }

    const tyreSpeedGate = smoothstep(4, 22, speed);
    const slipIntensity = clamp((maxSlip - 0.14) / 0.65, 0, 1);
    const lockIntensity = clamp(maxLockup, 0, 1);
    const wetRubberDamp = 1 - 0.42 * wetness;

    const scrubAmp = tyreSpeedGate * clamp(slipIntensity * 0.72 + lockIntensity * 0.65, 0, 1) * 0.11 * wetRubberDamp;
    const squealAmp = tyreSpeedGate * clamp(slipIntensity * 0.48 + lockIntensity * 0.95, 0, 1) * 0.11 * wetRubberDamp;

    setParam(nodes.tyreScrubBP.frequency, clamp(460 + slipIntensity * 260 + lockIntensity * 120, 380, 950), 0.03);
    setParam(nodes.tyreScrubGain.gain, scrubAmp, 0.03);
    setParam(nodes.tyreSquealBP.frequency, clamp(1020 + lockIntensity * 580 + speedNorm * 220 - wetness * 180, 820, 2200), 0.025);
    setParam(nodes.tyreSquealGain.gain, squealAmp, 0.025);
    setParam(nodes.tyreBus.gain, (scrubAmp + squealAmp) > 0.002 ? 1.0 : 0.0, 0.03);

    // -----------------------------------------------------------------------
    // 6. Kerb Rumble (low-freq pulsed thump modulated by kerbRumble & speed)
    // -----------------------------------------------------------------------
    const kerbActive = Math.max(kerbRumble, surface === 'KERB' ? 0.85 : 0);
    const kerbGate = smoothstep(2, 14, speed);
    const kerbPulseHz = clamp(speed * 0.48, 8, 36);
    const kerbPitch = clamp(44 + speedNorm * 30, 42, 82);

    setParam(nodes.kerbLFO.frequency, kerbPulseHz, 0.03);
    setParam(nodes.kerbOsc.frequency, kerbPitch, 0.03);
    setParam(nodes.kerbBus.gain, clamp(kerbActive * kerbGate * 0.24, 0, 0.28), 0.025);

    // -----------------------------------------------------------------------
    // 7. Gravel / Grass Off-Track Crunch
    // -----------------------------------------------------------------------
    const offSpeedGate = smoothstep(1.5, 12, speed);
    let gravelAmp = 0;
    let grassAmp = 0;
    if (surface === 'GRAVEL') {
      gravelAmp = offSpeedGate * clamp(0.14 + 0.12 * speedNorm, 0, 0.26);
    } else if (surface === 'GRASS') {
      grassAmp = offSpeedGate * clamp(0.10 + 0.10 * speedNorm, 0, 0.20);
      if (offTrackWheels >= 2) gravelAmp = offSpeedGate * 0.035;
    } else if (offTrackWheels > 0 && surface !== 'KERB' && surface !== 'PIT') {
      const wheelFrac = offTrackWheels * 0.25;
      grassAmp = offSpeedGate * 0.08 * wheelFrac;
    }

    setParam(nodes.gravelBP.frequency, clamp(900 + speedNorm * 700, 700, 2100), 0.04);
    setParam(nodes.gravelGain.gain, gravelAmp, 0.035);
    setParam(nodes.grassBP.frequency, clamp(460 + speedNorm * 380, 380, 1200), 0.04);
    setParam(nodes.grassGain.gain, grassAmp, 0.035);
    setParam(nodes.surfaceBus.gain, (gravelAmp + grassAmp) > 0.002 ? 1.0 : 0.0, 0.035);

    // -----------------------------------------------------------------------
    // 8. Wet Spray Hiss
    // -----------------------------------------------------------------------
    const wetAmp = wetness > 0.04 ? clamp(wetness * Math.pow(speedRatio, 1.45) * 0.11, 0, 0.12) : 0;
    setParam(nodes.wetBus.gain, wetAmp, 0.06);
  }

  return {
    unlock,
    update,
    playBeep,
    playClick,
    playShift,
    playWheelGun,
    setMuted,
    isMuted,
  };
}
