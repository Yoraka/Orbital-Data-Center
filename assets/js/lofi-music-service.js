(function (global) {
  "use strict";

  function clamp(value, min, max) {
    var n = Number(value);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  function clamp01(value) {
    return clamp(value, 0, 1);
  }

  function pick(list) {
    if (!Array.isArray(list) || list.length === 0) return null;
    return list[Math.floor(Math.random() * list.length)];
  }

  function weightedPick(list) {
    if (!Array.isArray(list) || list.length === 0) return null;
    var total = 0;
    for (var i = 0; i < list.length; i++) {
      total += Math.max(0, Number(list[i].w) || 0);
    }
    if (total <= 0) return list[0].v;
    var r = Math.random() * total;
    for (var j = 0; j < list.length; j++) {
      r -= Math.max(0, Number(list[j].w) || 0);
      if (r <= 0) return list[j].v;
    }
    return list[list.length - 1].v;
  }

  function midiToHz(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function now(ctx) {
    return ctx ? ctx.currentTime : 0;
  }

  class ODCLofiMusicService {
    constructor(options) {
      var opts = options || {};
      this.storageKey = opts.storageKey || "odc_lofi_music_state_v1";
      this.bpm = clamp(opts.bpm == null ? 72 : opts.bpm, 54, 120);
      this.lookaheadMs = 80;
      this.scheduleAheadSec = 0.28;
      this.stepsPerBar = 16;
      this.stepDurationSec = (60 / this.bpm) / 4;
      this.maxLateTickSec = Math.max(this.scheduleAheadSec * 3, this.stepDurationSec * this.stepsPerBar);
      this.maxScheduleStepsPerTick = this.stepsPerBar * 4;

      this.context = null;
      this.masterGain = null;
      this.mixBus = null;
      this.musicBus = null;
      this.drumBus = null;
      this.musicDucker = null;
      this.musicTone = null;
      this.drumTone = null;
      this.textureBus = null;
      this.textureTone = null;
      this.noiseBuffer = null;
      this.vinylSource = null;
      this.wobbleLfo = null;

      this.isPlaying = false;
      this.wantsPlay = false;
      this.volume = clamp01(opts.initialVolume == null ? 0.35 : opts.initialVolume);
      this.vinylNoiseLevel = clamp(opts.vinylNoiseLevel == null ? 0.0045 : opts.vinylNoiseLevel, 0, 0.03);

      this.currentStep = 0;
      this.absoluteStep = 0;
      this.nextStepTime = 0;
      this.schedulerId = null;
      this.resumeHandler = null;
      this.listeners = new Set();
      this.transientSources = new Set();
      this.isDestroyed = false;

      this.sceneDefs = {
        intro: { bars: [4, 6], energy: 0.28, swing: 0.034, hat: 0.34, kick: 0.4, bass: 0.45, lead: 0.18, fill: 0.05, chordMode: "whole" },
        calm: { bars: [6, 10], energy: 0.45, swing: 0.04, hat: 0.48, kick: 0.54, bass: 0.58, lead: 0.3, fill: 0.1, chordMode: "half" },
        groove: { bars: [8, 12], energy: 0.62, swing: 0.046, hat: 0.63, kick: 0.68, bass: 0.74, lead: 0.45, fill: 0.18, chordMode: "half" },
        lift: { bars: [6, 10], energy: 0.77, swing: 0.052, hat: 0.8, kick: 0.84, bass: 0.86, lead: 0.58, fill: 0.27, chordMode: "quarter" },
        break: { bars: [2, 4], energy: 0.33, swing: 0.03, hat: 0.2, kick: 0.28, bass: 0.24, lead: 0.1, fill: 0.01, chordMode: "sparse" }
      };
      this.sceneTransitions = {
        intro: [{ v: "calm", w: 0.7 }, { v: "groove", w: 0.3 }],
        calm: [{ v: "calm", w: 0.16 }, { v: "groove", w: 0.48 }, { v: "lift", w: 0.23 }, { v: "break", w: 0.13 }],
        groove: [{ v: "calm", w: 0.13 }, { v: "groove", w: 0.24 }, { v: "lift", w: 0.47 }, { v: "break", w: 0.16 }],
        lift: [{ v: "groove", w: 0.5 }, { v: "break", w: 0.28 }, { v: "calm", w: 0.22 }],
        break: [{ v: "calm", w: 0.52 }, { v: "groove", w: 0.36 }, { v: "lift", w: 0.12 }]
      };
      this.sectionSequence = ["A", "B", "A2", "BRK"];
      this.sectionDefs = {
        A: {
          bars: [8, 10],
          energyBias: -0.09,
          swingBias: -0.002,
          kickMul: 0.78,
          snareMul: 0.82,
          hatMul: 0.72,
          bassMul: 0.78,
          leadMul: 0.38,
          chordMul: 0.95,
          fillMul: 0.45,
          openHatMul: 0.2,
          allowLead: true,
          allowRiser: false,
          sceneWeights: [{ v: "intro", w: 0.38 }, { v: "calm", w: 0.54 }, { v: "groove", w: 0.08 }]
        },
        B: {
          bars: [8, 10],
          energyBias: 0.1,
          swingBias: 0.004,
          kickMul: 1.22,
          snareMul: 1.1,
          hatMul: 1.32,
          bassMul: 1.2,
          leadMul: 1.42,
          chordMul: 1.02,
          fillMul: 1.62,
          openHatMul: 1.48,
          allowLead: true,
          allowRiser: true,
          sceneWeights: [{ v: "calm", w: 0.08 }, { v: "groove", w: 0.42 }, { v: "lift", w: 0.5 }]
        },
        A2: {
          bars: [8, 10],
          energyBias: -0.02,
          swingBias: 0.001,
          kickMul: 0.9,
          snareMul: 0.96,
          hatMul: 0.82,
          bassMul: 0.84,
          leadMul: 0.58,
          chordMul: 1.18,
          fillMul: 0.62,
          openHatMul: 0.42,
          allowLead: true,
          allowRiser: false,
          sceneWeights: [{ v: "intro", w: 0.16 }, { v: "calm", w: 0.64 }, { v: "groove", w: 0.2 }]
        },
        BRK: {
          bars: [4, 5],
          energyBias: -0.18,
          swingBias: -0.005,
          kickMul: 0.38,
          snareMul: 0.5,
          hatMul: 0.22,
          bassMul: 0.45,
          leadMul: 0.0,
          chordMul: 0.58,
          fillMul: 0.12,
          openHatMul: 0.04,
          allowLead: false,
          allowRiser: false,
          sceneWeights: [{ v: "break", w: 0.9 }, { v: "calm", w: 0.1 }]
        }
      };

      this.kickTemplates = [
        [1, 0, 0, 0, 0.2, 0, 0.6, 0, 1, 0, 0.15, 0, 0.2, 0, 0.5, 0],
        [1, 0, 0.1, 0, 0, 0.15, 0.5, 0, 1, 0, 0.2, 0, 0, 0.15, 0.55, 0],
        [1, 0, 0.2, 0, 0.45, 0, 0, 0.1, 0.9, 0, 0.22, 0, 0.55, 0, 0.15, 0]
      ];
      this.snareTemplates = [
        [0, 0, 0, 0, 1, 0, 0.1, 0, 0, 0, 0, 0.14, 1, 0, 0.08, 0.1],
        [0, 0, 0.08, 0, 1, 0, 0, 0.12, 0, 0, 0.1, 0, 1, 0.08, 0, 0.1]
      ];
      this.hatMasks = [
        [0, 1, 0.35, 1, 0, 0.85, 0.3, 0.95, 0, 1, 0.25, 0.85, 0, 0.95, 0.45, 1],
        [0, 0.9, 0.2, 0.85, 0, 1, 0.35, 0.75, 0, 0.9, 0.2, 0.8, 0, 1, 0.35, 0.8]
      ];

      this.chordsMidi = [
        [60, 64, 67],
        [57, 60, 64],
        [55, 59, 62],
        [53, 57, 60]
      ];
      this.leadMotifStepTemplates = [
        [[1, 3, 6, 10, 14], [2, 5, 9, 11, 15]],
        [[2, 4, 7, 11, 14], [1, 6, 8, 12, 15]],
        [[1, 2, 6, 9, 12, 15], [3, 5, 7, 10, 14]],
        [[2, 3, 7, 9, 11, 15], [1, 4, 6, 10, 13]]
      ];

      this.sceneName = "intro";
      this.sceneBarsLeft = 0;
      this.sectionName = "A";
      this.sectionBarsLeft = 0;
      this.sectionBarIndex = 0;
      this.sectionSequenceIndex = 0;
      this.sectionJustChanged = false;
      this.leadMotif = null;
      this.leadMotifAgeBars = 0;
      this.leadLastFreq = null;
      this.lastChordVoicing = null;
      this.textureDriftPhase = Math.random() * Math.PI * 2;
      this.barIndex = 0;
      this.chordIndex = 0;
      this.currentChord = this._toChordHz(this.chordsMidi[0], 0);
      this.nextChord = this._toChordHz(this.chordsMidi[1], 0);
      this.currentPattern = this._blankPattern();
      this.moodOffset = Math.random() * 0.4 - 0.2;

      this._loadState();
      this._armResumeListener();
    }

    _loadState() {
      try {
        var raw = localStorage.getItem(this.storageKey);
        if (!raw) return;
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          if (parsed.volume != null) this.volume = clamp01(parsed.volume);
          if (typeof parsed.wantsPlay === "boolean") this.wantsPlay = parsed.wantsPlay;
        }
      } catch (_) {}
    }

    _saveState() {
      try {
        localStorage.setItem(this.storageKey, JSON.stringify({
          volume: this.volume,
          wantsPlay: this.wantsPlay
        }));
      } catch (_) {}
    }

    _emitState() {
      var snapshot = { isPlaying: this.isPlaying, wantsPlay: this.wantsPlay, volume: this.volume };
      this.listeners.forEach(function (fn) {
        try { fn(snapshot); } catch (_) {}
      });
    }

    onStateChange(listener) {
      if (typeof listener !== "function") return function () {};
      this.listeners.add(listener);
      try { listener({ isPlaying: this.isPlaying, wantsPlay: this.wantsPlay, volume: this.volume }); } catch (_) {}
      var self = this;
      return function () { self.listeners.delete(listener); };
    }

    getVolume() {
      return this.volume;
    }

    setVolume(nextVolume) {
      this.volume = clamp01(nextVolume);
      if (this.masterGain && this.context) {
        this.masterGain.gain.setTargetAtTime(this._volumeCurve(this.volume), now(this.context), 0.02);
      }
      this._saveState();
      this._emitState();
    }

    _volumeCurve(v) {
      return Math.pow(clamp01(v), 1.8) * 0.92;
    }

    async toggle() {
      if (this.isPlaying) {
        this.stop();
        return false;
      }
      await this.play();
      return true;
    }

    async _ensureContext() {
      if (this.context) return;
      var AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) throw new Error("Web Audio API is not supported in this browser.");
      var ctx = new AudioCtx();
      this.context = ctx;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this._volumeCurve(this.volume);

      this.mixBus = ctx.createGain();
      this.mixBus.gain.value = 0.8;
      this.musicBus = ctx.createGain();
      this.musicBus.gain.value = 0.95;
      this.musicDucker = ctx.createGain();
      this.musicDucker.gain.value = 1.0;
      this.drumBus = ctx.createGain();
      this.drumBus.gain.value = 0.9;
      this.textureBus = ctx.createGain();
      this.textureBus.gain.value = 0.45;

      this.musicTone = ctx.createBiquadFilter();
      this.musicTone.type = "lowpass";
      this.musicTone.frequency.value = 2100;
      this.musicTone.Q.value = 0.42;

      this.drumTone = ctx.createBiquadFilter();
      this.drumTone.type = "highshelf";
      this.drumTone.frequency.value = 6200;
      this.drumTone.gain.value = -4;

      this.textureTone = ctx.createBiquadFilter();
      this.textureTone.type = "lowpass";
      this.textureTone.frequency.value = 1180;
      this.textureTone.Q.value = 0.25;

      var comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -24;
      comp.knee.value = 24;
      comp.ratio.value = 2.8;
      comp.attack.value = 0.007;
      comp.release.value = 0.19;

      var sat = ctx.createWaveShaper();
      sat.curve = this._makeSaturationCurve(512, 1.8);
      sat.oversample = "2x";

      this.musicBus.connect(this.musicDucker);
      this.musicDucker.connect(this.musicTone);
      this.musicTone.connect(this.mixBus);
      this.drumBus.connect(this.drumTone);
      this.drumTone.connect(this.mixBus);
      this.textureBus.connect(this.textureTone);
      this.textureTone.connect(this.mixBus);
      this.mixBus.connect(comp);
      comp.connect(sat);
      sat.connect(this.masterGain);
      this.masterGain.connect(ctx.destination);

      this._setupFx(ctx);
      this.noiseBuffer = this._createNoiseBuffer(2.4);
      this._startWobbleLfo();
    }

    _setupFx(ctx) {
      var delayIn = ctx.createGain();
      delayIn.gain.value = 0.12;
      var delay = ctx.createDelay(1.2);
      delay.delayTime.value = 0.36;
      var delayFb = ctx.createGain();
      delayFb.gain.value = 0.28;
      var delayLp = ctx.createBiquadFilter();
      delayLp.type = "lowpass";
      delayLp.frequency.value = 2300;
      var delayWet = ctx.createGain();
      delayWet.gain.value = 0.16;
      this.musicBus.connect(delayIn);
      delayIn.connect(delay);
      delay.connect(delayLp);
      delayLp.connect(delayWet);
      delayWet.connect(this.mixBus);
      delayLp.connect(delayFb);
      delayFb.connect(delay);

      var revIn = ctx.createGain();
      revIn.gain.value = 0.1;
      var conv = ctx.createConvolver();
      conv.buffer = this._createImpulseBuffer(2.1, 1.9);
      var revLp = ctx.createBiquadFilter();
      revLp.type = "lowpass";
      revLp.frequency.value = 3600;
      var revWet = ctx.createGain();
      revWet.gain.value = 0.13;
      this.musicBus.connect(revIn);
      this.drumBus.connect(revIn);
      revIn.connect(conv);
      conv.connect(revLp);
      revLp.connect(revWet);
      revWet.connect(this.mixBus);
    }

    _makeSaturationCurve(points, amount) {
      var curve = new Float32Array(points || 512);
      var k = amount || 1.7;
      for (var i = 0; i < curve.length; i++) {
        var x = (i / (curve.length - 1)) * 2 - 1;
        curve[i] = Math.tanh(x * k);
      }
      return curve;
    }

    _createNoiseBuffer(durationSec) {
      var count = Math.max(1, Math.floor(this.context.sampleRate * durationSec));
      var buffer = this.context.createBuffer(1, count, this.context.sampleRate);
      var data = buffer.getChannelData(0);
      var hp = 0;
      for (var i = 0; i < count; i++) {
        var white = Math.random() * 2 - 1;
        hp = hp * 0.985 + white * 0.2;
        data[i] = clamp(hp + white * 0.35, -1, 1) * 0.9;
      }
      return buffer;
    }

    _createImpulseBuffer(durationSec, decay) {
      var length = Math.max(1, Math.floor(this.context.sampleRate * durationSec));
      var impulse = this.context.createBuffer(2, length, this.context.sampleRate);
      for (var ch = 0; ch < impulse.numberOfChannels; ch++) {
        var data = impulse.getChannelData(ch);
        for (var i = 0; i < length; i++) {
          var t = i / length;
          data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay + Math.random() * 0.35);
        }
      }
      return impulse;
    }

    _startWobbleLfo() {
      if (!this.context || !this.musicTone || this.wobbleLfo) return;
      var lfo = this.context.createOscillator();
      var depth = this.context.createGain();
      lfo.type = "sine";
      lfo.frequency.value = 0.14 + Math.random() * 0.08;
      depth.gain.value = 68;
      lfo.connect(depth);
      depth.connect(this.musicTone.frequency);
      lfo.start();
      this.wobbleLfo = lfo;
    }

    _stopWobbleLfo() {
      if (!this.wobbleLfo) return;
      try { this.wobbleLfo.stop(); } catch (_) {}
      try { this.wobbleLfo.disconnect(); } catch (_) {}
      this.wobbleLfo = null;
    }

    _trackTransientSource(source) {
      if (!source) return source;
      this.transientSources.add(source);
      var self = this;
      source.onended = function () {
        self.transientSources.delete(source);
        try { source.disconnect(); } catch (_) {}
      };
      return source;
    }

    _stopTransientSources() {
      if (this.transientSources.size === 0) return;
      var when = this.context ? this.context.currentTime : 0;
      this.transientSources.forEach(function (source) {
        try { source.stop(when); } catch (_) {}
        try { source.disconnect(); } catch (_) {}
      });
      this.transientSources.clear();
    }

    _clearAudioRefs() {
      this.context = null;
      this.masterGain = null;
      this.mixBus = null;
      this.musicBus = null;
      this.drumBus = null;
      this.textureBus = null;
      this.musicDucker = null;
      this.musicTone = null;
      this.drumTone = null;
      this.textureTone = null;
      this.noiseBuffer = null;
      this.vinylSource = null;
      this.wobbleLfo = null;
    }

    _armResumeListener() {
      if (this.isDestroyed || !this.wantsPlay || this.isPlaying || this.resumeHandler) return;
      var self = this;
      this.resumeHandler = function () {
        self.play().catch(function () { self._armResumeListener(); });
      };
      global.addEventListener("pointerdown", this.resumeHandler, { once: true });
      global.addEventListener("keydown", this.resumeHandler, { once: true });
      global.addEventListener("touchstart", this.resumeHandler, { once: true });
    }

    _disarmResumeListener() {
      if (!this.resumeHandler) return;
      global.removeEventListener("pointerdown", this.resumeHandler);
      global.removeEventListener("keydown", this.resumeHandler);
      global.removeEventListener("touchstart", this.resumeHandler);
      this.resumeHandler = null;
    }

    async play() {
      if (this.isDestroyed) throw new Error("ODCLofiMusicService has been destroyed.");
      this.wantsPlay = true;
      this._saveState();
      this._disarmResumeListener();
      try {
        await this._ensureContext();
        await this.context.resume();
      } catch (err) {
        this._armResumeListener();
        throw err;
      }
      if (this.isPlaying) {
        this._emitState();
        return true;
      }
      this.isPlaying = true;
      this._resetRunState();
      this.nextStepTime = this.context.currentTime + 0.08;
      this._startVinylNoise();
      this._startScheduler();
      this._emitState();
      return true;
    }

    stop() {
      this.wantsPlay = false;
      this._saveState();
      this._disarmResumeListener();
      this.isPlaying = false;
      this._stopScheduler();
      this._stopTransientSources();
      this._stopVinylNoise();
      if (this.context && this.context.state === "running" && typeof this.context.suspend === "function") {
        this.context.suspend().catch(function () {});
      }
      this._emitState();
    }

    async destroy() {
      if (this.isDestroyed) return;
      this.stop();
      this.isDestroyed = true;
      this._disarmResumeListener();
      this.listeners.clear();
      this._stopWobbleLfo();
      this._stopTransientSources();
      if (this.context && typeof this.context.close === "function") {
        try {
          await this.context.close();
        } catch (_) {}
      }
      this._clearAudioRefs();
    }

    _resetRunState() {
      this.currentStep = 0;
      this.absoluteStep = 0;
      this.sceneName = "intro";
      this.sceneBarsLeft = 0;
      this.sectionName = "A";
      this.sectionBarsLeft = 0;
      this.sectionBarIndex = 0;
      this.sectionSequenceIndex = 0;
      this.sectionJustChanged = false;
      this.leadMotif = null;
      this.leadMotifAgeBars = 0;
      this.leadLastFreq = null;
      this.lastChordVoicing = null;
      this.textureDriftPhase = Math.random() * Math.PI * 2;
      this.barIndex = 0;
      this.chordIndex = 0;
      this.currentChord = this._toChordHz(this.chordsMidi[0], 0);
      this.nextChord = this._toChordHz(this.chordsMidi[1], 0);
      this.currentPattern = this._blankPattern();
      this.moodOffset = Math.random() * 0.4 - 0.2;
    }

    _startVinylNoise() {
      if (!this.context || !this.noiseBuffer || this.vinylSource || !this.musicBus) return;
      var src = this.context.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      var hp = this.context.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 240;
      var lp = this.context.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 1750;
      var gain = this.context.createGain();
      gain.gain.value = this.vinylNoiseLevel;
      src.connect(hp);
      hp.connect(lp);
      lp.connect(gain);
      gain.connect(this.musicBus);
      src.start();
      this.vinylSource = src;
    }

    _stopVinylNoise() {
      if (!this.vinylSource) return;
      try { this.vinylSource.stop(); } catch (_) {}
      try { this.vinylSource.disconnect(); } catch (_) {}
      this.vinylSource = null;
    }

    _startScheduler() {
      if (this.schedulerId != null) return;
      var self = this;
      this.schedulerId = global.setInterval(function () { self._schedulerTick(); }, this.lookaheadMs);
      this._schedulerTick();
    }

    _stopScheduler() {
      if (this.schedulerId == null) return;
      global.clearInterval(this.schedulerId);
      this.schedulerId = null;
    }

    _schedulerTick() {
      if (!this.isPlaying || !this.context) return;
      var lateBy = this.context.currentTime - this.nextStepTime;
      if (lateBy > this.maxLateTickSec) {
        this.absoluteStep += Math.max(0, Math.floor(lateBy / this.stepDurationSec));
        this.currentStep = 0;
        this.nextStepTime = this.context.currentTime + 0.02;
      }
      var limit = this.context.currentTime + this.scheduleAheadSec;
      var stepCount = 0;
      while (this.nextStepTime < limit && stepCount < this.maxScheduleStepsPerTick) {
        this._scheduleStep(this.currentStep, this.nextStepTime, this.absoluteStep);
        this.currentStep = (this.currentStep + 1) % this.stepsPerBar;
        this.absoluteStep += 1;
        this.nextStepTime += this.stepDurationSec;
        stepCount += 1;
      }
      if (stepCount >= this.maxScheduleStepsPerTick) {
        this.currentStep = 0;
        this.nextStepTime = this.context.currentTime + 0.02;
      }
    }

    _blankPattern() {
      return {
        swing: 0.04,
        kick: new Array(this.stepsPerBar).fill(0),
        snare: new Array(this.stepsPerBar).fill(0),
        hat: new Array(this.stepsPerBar).fill(0),
        hatOpen: new Array(this.stepsPerBar).fill(0),
        byStep: Array.from({ length: this.stepsPerBar }, function () { return []; })
      };
    }

    _toChordHz(midiTriad, shift, sceneName, sectionName) {
      var triad = Array.isArray(midiTriad) && midiTriad.length >= 3 ? midiTriad : [60, 64, 67];
      var root = Number(triad[0]) || 60;
      var thirdSemis = Math.round((Number(triad[1]) || (root + 4)) - root);
      if (thirdSemis !== 3 && thirdSemis !== 4) thirdSemis = thirdSemis < 4 ? 3 : 4;
      var fifthSemis = Math.round((Number(triad[2]) || (root + 7)) - root);
      if (fifthSemis < 6 || fifthSemis > 8) fifthSemis = 7;

      var scene = sceneName || this.sceneName;
      var section = sectionName || this.sectionName;
      var sceneDef = this.sceneDefs[scene] || this.sceneDefs.groove;
      var energy = sceneDef ? sceneDef.energy : 0.5;

      var intervals = [0, thirdSemis, fifthSemis];
      var borrowChance = section === "A2" ? 0.2 : section === "BRK" ? 0.3 : 0.08;
      if (Math.random() < borrowChance) {
        if (thirdSemis === 4) intervals[1] = 3;
        else if (thirdSemis === 3 && (section === "B" || scene === "lift")) intervals[1] = 4;
      }

      var seventhChance = clamp(0.34 + energy * 0.34 + (section === "B" ? 0.18 : 0), 0.2, 0.92);
      if (Math.random() < seventhChance) {
        var sev = intervals[1] === 3 ? 10 : (scene === "lift" || section === "B" ? (Math.random() < 0.44 ? 10 : 11) : 11);
        intervals.push(sev);
      }

      var ninthChance = clamp(0.12 + energy * 0.22 + (section === "A2" ? 0.16 : 0) + (section === "BRK" ? 0.08 : 0), 0.06, 0.78);
      if (Math.random() < ninthChance) intervals.push(14);

      var eleventhChance = clamp(0.04 + (section === "BRK" ? 0.12 : 0) + (scene === "calm" ? 0.08 : 0), 0, 0.36);
      if (Math.random() < eleventhChance) intervals.push(17);

      var unique = [];
      for (var i = 0; i < intervals.length; i++) {
        var iv = intervals[i] | 0;
        if (unique.indexOf(iv) === -1) unique.push(iv);
      }
      unique.sort(function (a, b) { return a - b; });
      if (unique.length > 5) unique = unique.slice(0, 5);

      var semitoneShift = shift || 0;
      var out = [];
      for (var j = 0; j < unique.length; j++) out.push(midiToHz(root + semitoneShift + unique[j]));
      return out;
    }

    _getSectionProfile() {
      return this.sectionDefs[this.sectionName] || this.sectionDefs.A;
    }

    _getLayerProfile(sectionName) {
      var name = sectionName || this.sectionName;
      if (name === "B") {
        return {
          percDensity: 1.14,
          textureChance: 0.5,
          textureBus: 0.34,
          textureBrightBias: 220,
          textureDurMul: 0.84
        };
      }
      if (name === "A2") {
        return {
          percDensity: 0.62,
          textureChance: 0.86,
          textureBus: 0.58,
          textureBrightBias: 40,
          textureDurMul: 1.08
        };
      }
      if (name === "BRK") {
        return {
          percDensity: 0.28,
          textureChance: 0.95,
          textureBus: 0.52,
          textureBrightBias: -220,
          textureDurMul: 1.28
        };
      }
      return {
        percDensity: 0.46,
        textureChance: 0.78,
        textureBus: 0.48,
        textureBrightBias: -70,
        textureDurMul: 1.0
      };
    }

    _updateTextureAutomation(scene, time, absoluteStep) {
      if (!this.textureTone || !this.textureBus) return;
      var layer = this._getLayerProfile(this.sectionName);
      var secProfile = this._getSectionProfile();
      var sceneEnergy = scene && Number.isFinite(scene.energy) ? scene.energy : 0.5;
      var energy = clamp(sceneEnergy + (secProfile.energyBias || 0) * 0.6, 0.1, 1);
      var driftA = Math.sin(absoluteStep * 0.010 + this.textureDriftPhase) * 220;
      var driftB = Math.sin(absoluteStep * 0.0034 + this.moodOffset * 3.1) * 160;
      var targetFreq = clamp(950 + energy * 520 + layer.textureBrightBias + driftA + driftB, 360, 3000);
      this.textureTone.frequency.setTargetAtTime(targetFreq, time, 0.85);

      var tailDamp = this.sectionBarsLeft <= 1 ? 0.82 : 1;
      var targetBus = clamp(layer.textureBus * tailDamp, 0.14, 0.78);
      this.textureBus.gain.setTargetAtTime(targetBus, time, 1.4);
    }

    _blendSceneWeights(primary, secondary, primaryFactor, secondaryFactor) {
      var map = {};
      var i;
      for (i = 0; i < (primary || []).length; i++) {
        var p = primary[i];
        if (!p || !p.v) continue;
        map[p.v] = (map[p.v] || 0) + Math.max(0, Number(p.w) || 0) * (primaryFactor == null ? 1 : primaryFactor);
      }
      for (i = 0; i < (secondary || []).length; i++) {
        var s = secondary[i];
        if (!s || !s.v) continue;
        map[s.v] = (map[s.v] || 0) + Math.max(0, Number(s.w) || 0) * (secondaryFactor == null ? 1 : secondaryFactor);
      }
      var out = [];
      for (var key in map) {
        if (Object.prototype.hasOwnProperty.call(map, key) && map[key] > 0) out.push({ v: key, w: map[key] });
      }
      return out;
    }

    _advanceSection() {
      if (this.barIndex > 0) {
        this.sectionSequenceIndex = (this.sectionSequenceIndex + 1) % this.sectionSequence.length;
      } else {
        this.sectionSequenceIndex = 0;
      }
      this.sectionName = this.sectionSequence[this.sectionSequenceIndex] || "A";
      var section = this._getSectionProfile();
      this.sectionBarsLeft = section.bars[0] + Math.floor(Math.random() * (section.bars[1] - section.bars[0] + 1));
      this.sectionBarIndex = 0;
      this.sceneBarsLeft = 0;
      this.sectionJustChanged = true;
      this.leadMotif = null;
      this.leadMotifAgeBars = 0;
      this.leadLastFreq = null;
      this.lastChordVoicing = null;
    }

    _scheduleStep(step, time, absoluteStep) {
      if (step === 0) this._prepareBar();
      var pattern = this.currentPattern;
      var scene = this.sceneDefs[this.sceneName] || this.sceneDefs.groove;
      var swingOffset = (step % 2 === 1) ? pattern.swing * this.stepDurationSec : 0;
      var t = time + swingOffset + (Math.random() - 0.5) * 0.007 * (0.45 + scene.energy);
      this._updateTextureAutomation(scene, t, absoluteStep);

      if (pattern.kick[step] > 0) this._scheduleKick(t, pattern.kick[step], scene.energy);
      if (pattern.snare[step] > 0) this._scheduleSnare(t, pattern.snare[step], scene.energy);
      if (pattern.hat[step] > 0) this._scheduleHat(t, pattern.hat[step], false);
      if (pattern.hatOpen[step] > 0) this._scheduleHat(t, pattern.hatOpen[step], true);

      var events = pattern.byStep[step];
      for (var i = 0; i < events.length; i++) {
        var e = events[i];
        if (e.type === "bass") this._scheduleBass(t + (e.off || 0), e.freq, e.dur, e.amp, e.slide);
        else if (e.type === "chord") this._scheduleChord(t + (e.off || 0), e.notes, e.dur, e.bri, e.amp);
        else if (e.type === "lead") this._scheduleLead(t + (e.off || 0), e.freq, e.dur, e.bri, e.amp);
        else if (e.type === "rise") this._scheduleNoiseSweep(t + (e.off || 0), e.dur, e.amp);
        else if (e.type === "perc") this._schedulePerc(t + (e.off || 0), e.amp, e.mode);
        else if (e.type === "texture") this._scheduleTexturePad(t + (e.off || 0), e.notes, e.dur, e.bri, e.amp);
      }

      if (this.musicTone) {
        var drift = 1800 + Math.sin(absoluteStep * 0.015 + this.moodOffset * 2.3) * 260;
        this.musicTone.frequency.setTargetAtTime(drift, t, 0.09);
      }
    }

    _prepareBar() {
      if (this.sectionBarsLeft <= 0) this._advanceSection();
      var section = this._getSectionProfile();
      if (this.sceneBarsLeft <= 0) this._advanceScene(section);
      this.sceneBarsLeft = Math.max(0, this.sceneBarsLeft - 1);
      this.sectionBarsLeft = Math.max(0, this.sectionBarsLeft - 1);
      this.currentChord = this.nextChord;
      this._advanceChord();
      this.nextChord = this._toChordHz(this.chordsMidi[this.chordIndex], this._chordShift(), this.sceneName, this.sectionName);
      this.currentPattern = this._composeBarPattern(
        this.sceneDefs[this.sceneName] || this.sceneDefs.groove,
        section,
        this.currentChord,
        this.nextChord,
        this.barIndex,
        this.sectionBarIndex
      );
      this.sectionBarIndex += 1;
      this.barIndex += 1;
    }

    _advanceScene(sectionProfile) {
      var section = sectionProfile || this._getSectionProfile();
      var sectionSceneWeights = (section && section.sceneWeights) || [];
      var transitionWeights = this.sceneTransitions[this.sceneName] || [];
      if (this.sectionJustChanged) {
        this.sceneName = weightedPick(sectionSceneWeights) || this.sceneName || "groove";
        this.sectionJustChanged = false;
      } else if (this.barIndex > 0) {
        var merged = this._blendSceneWeights(sectionSceneWeights, transitionWeights, 0.82, 0.18);
        this.sceneName = weightedPick(merged) || weightedPick(sectionSceneWeights) || weightedPick(transitionWeights) || "groove";
      } else {
        this.sceneName = weightedPick(sectionSceneWeights) || "intro";
      }
      var s = this.sceneDefs[this.sceneName] || this.sceneDefs.groove;
      var sceneBars = s.bars[0] + Math.floor(Math.random() * (s.bars[1] - s.bars[0] + 1));
      if (this.sectionBarsLeft > 0) sceneBars = Math.min(sceneBars, this.sectionBarsLeft);
      this.sceneBarsLeft = Math.max(1, sceneBars);
      if (this.musicTone) this.musicTone.frequency.setTargetAtTime(1500 + s.energy * 1100, now(this.context), 0.2);
      if (this.drumTone) this.drumTone.gain.setTargetAtTime(-5 + s.energy * 4, now(this.context), 0.2);
    }

    _advanceChord() {
      var hold = this.sceneName === "break" ? 0.45 : this.sceneName === "intro" ? 0.26 : this.sceneName === "lift" ? 0.05 : 0.1;
      if (Math.random() < hold) return;
      var jump = Math.random() < 0.14 ? 2 : 1;
      this.chordIndex = (this.chordIndex + jump) % this.chordsMidi.length;
    }

    _chordShift() {
      var r = Math.random();
      if (r < 0.2) return -12;
      if (r > 0.86) return 12;
      return 0;
    }

    _composeBarPattern(scene, section, chord, nextChord, barIndex, sectionBarIndex) {
      var pattern = this._blankPattern();
      var sec = section || this._getSectionProfile();
      var phrasePos = (sectionBarIndex || 0) % 4;
      var phraseLift = phrasePos === 3 ? 0.07 : phrasePos === 0 ? -0.03 : 0;
      var kickMul = sec.kickMul == null ? 1 : sec.kickMul;
      var snareMul = sec.snareMul == null ? 1 : sec.snareMul;
      var hatMul = sec.hatMul == null ? 1 : sec.hatMul;
      var bassMul = sec.bassMul == null ? 1 : sec.bassMul;
      var leadMul = sec.leadMul == null ? 1 : sec.leadMul;
      var chordMul = sec.chordMul == null ? 1 : sec.chordMul;
      var fillMul = sec.fillMul == null ? 1 : sec.fillMul;
      var openHatMul = sec.openHatMul == null ? 1 : sec.openHatMul;
      var layer = this._getLayerProfile(this.sectionName);

      pattern.swing = clamp(scene.swing + (sec.swingBias || 0) + (Math.random() - 0.5) * 0.01, 0.015, 0.07);
      var energy = clamp(scene.energy + (sec.energyBias || 0) + phraseLift + this.moodOffset * 0.24 + (Math.random() - 0.5) * 0.08, 0.16, 0.94);
      var kt = pick(this.kickTemplates) || this.kickTemplates[0];
      var st = pick(this.snareTemplates) || this.snareTemplates[0];
      var hm = pick(this.hatMasks) || this.hatMasks[0];

      for (var step = 0; step < this.stepsPerBar; step++) {
        if (Math.random() < kt[step] * scene.kick * kickMul * (0.72 + energy * 0.5)) {
          pattern.kick[step] = clamp(0.55 + Math.random() * 0.5 + energy * 0.2, 0.2, 1.2);
        }
        if (Math.random() < st[step] * snareMul * (0.7 + energy * 0.4)) {
          pattern.snare[step] = clamp(0.35 + Math.random() * 0.4 + st[step] * 0.45, 0.1, 1.1);
        }
        if (Math.random() < hm[step] * scene.hat * hatMul * (0.6 + energy * 0.55)) {
          pattern.hat[step] = clamp(0.06 + Math.random() * 0.12 + energy * 0.08, 0.04, 0.28);
        }
      }

      pattern.kick[0] = Math.max(pattern.kick[0], 0.82);
      if (this.sceneName !== "break") {
        pattern.snare[4] = Math.max(pattern.snare[4], 0.82);
        pattern.snare[12] = Math.max(pattern.snare[12], 0.82);
      }
      if (this.sceneName === "lift" && Math.random() < 0.66) {
        pattern.kick[8] = Math.max(pattern.kick[8], 0.72);
      }
      var fillChance = clamp(scene.fill * fillMul + (phrasePos === 3 ? 0.08 : 0), 0, 0.95);
      if (Math.random() < fillChance) this._injectFill(pattern, energy, fillMul);
      var openHatChance = clamp((0.32 + energy * 0.48) * openHatMul * (phrasePos === 3 ? 1.14 : 1), 0, 0.98);
      if (openHatMul > 0.02 && Math.random() < openHatChance) {
        pattern.hatOpen[pick([7, 11, 15])] = 0.12 + energy * 0.16 + Math.random() * 0.1;
      }

      this._composeBass(pattern, scene, chord, nextChord, energy, bassMul);
      this._composeChords(pattern, scene, chord, energy, chordMul);
      if (sec.allowLead !== false) {
        this._composeLead(pattern, scene, chord, nextChord, energy, barIndex, leadMul, sectionBarIndex);
      }
      this._applyRhythmicGrammar(pattern, scene, sec, chord, nextChord, energy, sectionBarIndex);
      this._composePercussion(pattern, scene, sec, energy, sectionBarIndex, layer);
      this._composeTexture(pattern, scene, sec, chord, nextChord, energy, sectionBarIndex, layer);
      this._applySectionSignature(pattern, sec, energy, sectionBarIndex);

      if (sec.allowRiser !== false && this.sectionBarsLeft <= 1 && this.sceneName !== "break" && Math.random() < 0.26 + energy * 0.42) {
        this._push(pattern, 15, { type: "rise", dur: 0.2 + Math.random() * 0.14, amp: 0.1 + energy * 0.08 });
      }
      return pattern;
    }

    _applyRhythmicGrammar(pattern, scene, section, chord, nextChord, energy, sectionBarIndex) {
      var role = (sectionBarIndex | 0) % 4; // 0: start, 1: answer, 2: build, 3: cadence
      var isBreak = this.sectionName === "BRK" || this.sceneName === "break";
      var accent = [1.12, 0.9, 0.96, 0.88, 1.06, 0.9, 0.98, 0.9, 1.1, 0.9, 0.98, 0.88, 1.08, 0.9, 1.0, 0.94];
      var density = clamp(0.62 + energy * 0.6, 0.35, 1.35);

      for (var s = 0; s < this.stepsPerBar; s++) {
        if (pattern.kick[s] > 0) pattern.kick[s] = clamp(pattern.kick[s] * accent[s], 0.08, 1.4);
        if (pattern.snare[s] > 0) pattern.snare[s] = clamp(pattern.snare[s] * (0.94 + accent[s] * 0.08), 0.08, 1.2);
        if (pattern.hat[s] > 0) pattern.hat[s] = clamp(pattern.hat[s] * (0.88 + accent[s] * 0.12), 0.03, 0.32);
      }

      pattern.kick[0] = Math.max(pattern.kick[0], 0.84);
      if (!isBreak) {
        pattern.snare[4] = Math.max(pattern.snare[4], 0.84);
        pattern.snare[12] = Math.max(pattern.snare[12], 0.84);
      }

      if (role === 0) {
        // 起句：保留空间，给后两小节腾挪
        pattern.kick[11] *= 0.55;
        pattern.kick[14] *= 0.6;
        pattern.snare[15] *= 0.4;
        pattern.hat[14] *= 0.6;
        pattern.hat[15] *= 0.55;
        pattern.kick[8] = Math.max(pattern.kick[8], 0.52 * density);
      } else if (role === 1) {
        // 应句：加一点切分回应
        if (!isBreak) pattern.kick[10] = Math.max(pattern.kick[10], 0.44 + energy * 0.18);
        if (!isBreak) pattern.kick[14] = Math.max(pattern.kick[14], 0.48 + energy * 0.14);
        pattern.snare[15] = Math.max(pattern.snare[15], 0.18 + energy * 0.12);
        pattern.hat[11] = Math.max(pattern.hat[11], 0.09 + energy * 0.05);
      } else if (role === 2) {
        // 推进：抬高 offbeat 密度
        var offbeats = [3, 7, 11, 15];
        for (var i = 0; i < offbeats.length; i++) {
          var os = offbeats[i];
          pattern.hat[os] = Math.max(pattern.hat[os], 0.1 + energy * 0.08);
        }
        pattern.kick[6] = Math.max(pattern.kick[6], 0.38 + energy * 0.16);
        if (!isBreak) pattern.kick[14] = Math.max(pattern.kick[14], 0.56 + energy * 0.16);
      } else {
        // 收束：句尾更明确，形成“落地感”
        if (!isBreak) {
          pattern.snare[13] = Math.max(pattern.snare[13], 0.24 + energy * 0.08);
          pattern.snare[14] = Math.max(pattern.snare[14], 0.28 + energy * 0.1);
          pattern.snare[15] = Math.max(pattern.snare[15], 0.3 + energy * 0.12);
          pattern.hatOpen[15] = Math.max(pattern.hatOpen[15], 0.16 + energy * 0.14);
          pattern.kick[14] = Math.max(pattern.kick[14], 0.62 + energy * 0.14);
        }
        var hasBassTail = false;
        for (var j = 0; j < pattern.byStep[15].length; j++) {
          if (pattern.byStep[15][j].type === "bass") {
            hasBassTail = true;
            break;
          }
        }
        if (!hasBassTail && Math.random() < 0.78) {
          this._push(pattern, 15, {
            type: "bass",
            freq: (chord[0] || 220) / 5,
            dur: 0.12,
            amp: 0.42,
            slide: (nextChord[0] || chord[0] || 220) / 4
          });
        }
      }

      // 控制过密，确保“能呼吸”
      var hatCount = 0;
      for (var k = 0; k < this.stepsPerBar; k++) if (pattern.hat[k] > 0) hatCount += 1;
      var maxHats = role === 2 ? 11 : role === 3 ? 10 : 9;
      if (hatCount > maxHats) {
        for (var h = 0; h < this.stepsPerBar && hatCount > maxHats; h++) {
          if (h % 4 === 0) continue;
          if (pattern.hat[h] > 0 && Math.random() < 0.55) {
            pattern.hat[h] *= 0.4;
            if (pattern.hat[h] < 0.045) pattern.hat[h] = 0;
            hatCount -= 1;
          }
        }
      }
    }

    _composePercussion(pattern, scene, section, energy, sectionBarIndex, layer) {
      var cfg = layer || this._getLayerProfile(this.sectionName);
      var density = clamp(cfg.percDensity * (0.42 + scene.energy * 0.74), 0.04, 1.35);
      var phrasePos = (sectionBarIndex || 0) % 4;
      if (phrasePos === 0) density *= 0.88;
      if (phrasePos === 3) density *= 1.2;

      var pool = this.sectionName === "BRK" ? [10, 12, 14] : [3, 6, 7, 10, 11, 14, 15];
      for (var i = 0; i < pool.length; i++) {
        var step = pool[i];
        var edgeBoost = (step === 14 || step === 15) ? 1.24 : 1;
        var chance = clamp((0.08 + density * 0.12) * edgeBoost, 0.02, 0.6);
        if (Math.random() > chance) continue;
        var mode = (this.sectionName === "B" && (step === 11 || step === 14 || step === 15) && Math.random() < 0.48)
          ? "clap"
          : (Math.random() < 0.22 ? "clap" : "rim");
        var amp = clamp(0.07 + energy * 0.14 + Math.random() * 0.1, 0.04, 0.34);
        if (this.sectionName === "BRK") amp *= 0.78;
        this._push(pattern, step, {
          type: "perc",
          mode: mode,
          amp: amp,
          off: (Math.random() - 0.5) * 0.004
        });
      }

      if (this.sectionName === "B" && phrasePos === 3 && Math.random() < 0.68) {
        this._push(pattern, 15, {
          type: "perc",
          mode: "clap",
          amp: clamp(0.16 + energy * 0.14, 0.12, 0.36)
        });
      }
    }

    _composeTexture(pattern, scene, section, chord, nextChord, energy, sectionBarIndex, layer) {
      var cfg = layer || this._getLayerProfile(this.sectionName);
      var phrasePos = (sectionBarIndex || 0) % 4;
      var chance = clamp(cfg.textureChance + (phrasePos === 0 ? 0.1 : 0) + (phrasePos === 3 ? 0.08 : 0), 0.12, 0.98);
      if (Math.random() > chance) return;

      var root = chord[0] || midiToHz(48);
      var third = chord[1] || root * Math.pow(2, 4 / 12);
      var fifth = chord[2] || root * Math.pow(2, 7 / 12);
      var seventh = chord[3] || root * Math.pow(2, 10 / 12);
      var ninth = chord[4] || root * Math.pow(2, 14 / 12);
      var notes = [root / 2, fifth / 2];
      if (this.sectionName === "A2" || this.sectionName === "BRK") notes.push(third / 2);
      if (Math.random() < 0.46 + energy * 0.22) notes.push((Math.random() < 0.5 ? seventh : ninth) / 2);

      var baseDur = this.sectionName === "BRK" ? 2.5 : this.sectionName === "A2" ? 2.2 : 1.9;
      var dur = clamp(baseDur * cfg.textureDurMul * (0.92 + Math.random() * 0.34), 0.7, 4.6);
      this._push(pattern, 0, {
        type: "texture",
        notes: notes,
        dur: dur,
        bri: clamp(0.38 + energy * 0.24 + (this.sectionName === "B" ? 0.1 : -0.02), 0.2, 0.95),
        amp: clamp(0.08 + energy * 0.08 + (this.sectionName === "BRK" ? 0.03 : 0), 0.05, 0.22)
      });

      if (this.sectionName === "B" && Math.random() < 0.34) {
        this._push(pattern, 8, {
          type: "texture",
          notes: [nextChord[0] / 2, nextChord[2] ? nextChord[2] / 2 : nextChord[0] / 2],
          dur: clamp(1.2 * cfg.textureDurMul, 0.6, 2.8),
          bri: clamp(0.5 + energy * 0.18, 0.2, 1),
          amp: clamp(0.07 + energy * 0.06, 0.04, 0.16)
        });
      }
    }

    _applySectionSignature(pattern, section, energy, sectionBarIndex) {
      if ((sectionBarIndex | 0) !== 0) return;
      var sectionName = this.sectionName;

      if (sectionName === "B") {
        pattern.kick[0] = Math.max(pattern.kick[0], 0.95);
        pattern.kick[8] = Math.max(pattern.kick[8], 0.82);
        pattern.snare[12] = Math.max(pattern.snare[12], 0.9);
        pattern.hat[15] = Math.max(pattern.hat[15], 0.22);
        pattern.hatOpen[15] = Math.max(pattern.hatOpen[15], 0.2 + energy * 0.12);
        if (section.allowRiser !== false) {
          this._push(pattern, 15, { type: "rise", dur: 0.26, amp: 0.14 + energy * 0.08 });
        }
        return;
      }

      if (sectionName === "BRK") {
        for (var s = 0; s < this.stepsPerBar; s++) {
          if (s !== 0 && s !== 8) pattern.kick[s] *= 0.12;
          if (s !== 4 && s !== 12) pattern.snare[s] *= 0.22;
          pattern.hat[s] *= 0.18;
          pattern.hatOpen[s] *= 0.04;
          var filtered = [];
          for (var i = 0; i < pattern.byStep[s].length; i++) {
            var event = pattern.byStep[s][i];
            if (event.type === "lead" || event.type === "rise") continue;
            if (event.type === "bass" && s !== 0 && s !== 8) continue;
            if (event.type === "chord" && s !== 0 && s !== 8) continue;
            if (event.type === "bass") {
              event.amp = clamp((event.amp || 0.8) * 0.72, 0.22, 0.85);
              event.dur = clamp((event.dur || 0.2) * 0.82, 0.08, 0.5);
            } else if (event.type === "chord") {
              event.amp = clamp((event.amp || 0.75) * 0.82, 0.2, 1);
            }
            filtered.push(event);
          }
          pattern.byStep[s] = filtered;
        }
        pattern.kick[0] = Math.max(pattern.kick[0], 0.62);
        pattern.snare[4] = Math.max(pattern.snare[4], 0.55);
        pattern.snare[12] = Math.max(pattern.snare[12], 0.48);
        return;
      }

      if (sectionName === "A") {
        pattern.hatOpen[15] *= 0.35;
        for (var a = 0; a < this.stepsPerBar; a++) {
          if (a % 4 !== 3) {
            pattern.byStep[a] = pattern.byStep[a].filter(function (ev) { return ev.type !== "lead"; });
          }
        }
        return;
      }

      if (sectionName === "A2") {
        pattern.kick[8] *= 0.72;
        pattern.hatOpen[15] *= 0.55;
        for (var b = 0; b < this.stepsPerBar; b++) {
          for (var j = 0; j < pattern.byStep[b].length; j++) {
            var e = pattern.byStep[b][j];
            if (e.type === "lead") e.amp = clamp((e.amp || 0.4) * 0.76, 0.06, 0.75);
            if (e.type === "chord") e.amp = clamp((e.amp || 0.7) * 1.08, 0.2, 1.1);
          }
        }
      }
    }

    _injectFill(pattern, energy, densityMul) {
      var mul = densityMul == null ? 1 : densityMul;
      for (var step = 12; step < this.stepsPerBar; step++) {
        var amp = (step - 11) / 5;
        pattern.snare[step] = Math.max(pattern.snare[step], (0.2 + Math.random() * 0.24) * amp * clamp(mul, 0.4, 1.5));
        if (step % 2 === 1) {
          pattern.hat[step] = Math.max(pattern.hat[step], (0.12 + Math.random() * 0.08 + energy * 0.08) * clamp(mul, 0.5, 1.45));
        }
      }
      if (Math.random() < 0.62 * clamp(mul, 0.55, 1.35)) pattern.kick[14] = Math.max(pattern.kick[14], 0.64);
    }

    _composeBass(pattern, scene, chord, nextChord, energy, densityMul) {
      var density = clamp(densityMul == null ? 1 : densityMul, 0.2, 1.6);
      var anchors = [0, 4, 8, 12];
      for (var i = 0; i < anchors.length; i++) {
        var s = anchors[i];
        if (Math.random() > scene.bass * density + 0.06) continue;
        var note = weightedPick([
          { v: chord[0] / 4, w: 0.52 },
          { v: chord[2] / 4, w: 0.23 },
          { v: chord[1] / 4, w: 0.15 },
          { v: nextChord[0] / 4, w: 0.1 }
        ]);
        this._push(pattern, s, {
          type: "bass",
          freq: note,
          dur: 0.24 + Math.random() * 0.12 + energy * 0.08,
          amp: (s === 0 || s === 8) ? 1 : 0.8 + Math.random() * 0.16
        });
      }

      if (scene.bass * density > 0.62 && Math.random() < 0.6 * clamp(density, 0.4, 1.3)) {
        this._push(pattern, pick([2, 6, 10, 14]), {
          type: "bass",
          freq: (Math.random() < 0.5 ? chord[0] : chord[2]) / 4,
          dur: 0.16 + Math.random() * 0.08,
          amp: 0.5 + Math.random() * 0.18
        });
      }

      if (scene.energy > 0.68 && Math.random() < 0.38 * clamp(density, 0.4, 1.3)) {
        this._push(pattern, 15, {
          type: "bass",
          freq: chord[0] / 5,
          dur: 0.13,
          amp: 0.44,
          slide: nextChord[0] / 4
        });
      }
    }

    _composeChords(pattern, scene, chord, energy, densityMul) {
      var density = clamp(densityMul == null ? 1 : densityMul, 0.2, 1.5);
      if (Math.random() > clamp(0.45 + density * 0.45, 0.2, 1)) return;
      var voicing = this._chooseVoicing(chord, scene, energy);
      this._push(pattern, 0, {
        type: "chord",
        notes: voicing,
        dur: scene.chordMode === "quarter" ? 0.72 : scene.chordMode === "sparse" ? 1.8 : 1.45,
        bri: 0.5 + energy * 0.18,
        amp: 0.8 + density * 0.06
      });
      this.lastChordVoicing = voicing.slice();

      if ((scene.chordMode === "half" || scene.chordMode === "quarter") && Math.random() < clamp(0.15 + density * 0.85, 0.08, 1)) {
        var midVoicing = this._chooseVoicing(chord, scene, energy * 0.92);
        this._push(pattern, 8, {
          type: "chord",
          notes: midVoicing,
          dur: scene.chordMode === "quarter" ? 0.66 : 1.2,
          bri: 0.5 + energy * 0.2,
          amp: 0.68 + density * 0.08
        });
        this.lastChordVoicing = midVoicing.slice();
      }

      if (scene.chordMode === "quarter") {
        if (Math.random() < 0.7 * clamp(density, 0.35, 1.3)) {
          var q1Voicing = this._chooseVoicing(chord, scene, energy * 0.8);
          this._push(pattern, 4, {
            type: "chord",
            notes: q1Voicing,
            dur: 0.52,
            bri: 0.62,
            amp: 0.65
          });
          this.lastChordVoicing = q1Voicing.slice();
        }
        if (Math.random() < 0.72 * clamp(density, 0.35, 1.3)) {
          var q2Voicing = this._chooseVoicing(chord, scene, energy);
          this._push(pattern, 12, {
            type: "chord",
            notes: q2Voicing,
            dur: 0.5,
            bri: 0.63,
            amp: 0.66
          });
          this.lastChordVoicing = q2Voicing.slice();
        }
      }
    }

    _chooseVoicing(chord, scene, energy) {
      var tones = Array.isArray(chord) ? chord.slice() : [];
      if (tones.length < 3) tones = [midiToHz(48), midiToHz(52), midiToHz(55)];
      tones.sort(function (a, b) { return a - b; });

      var base = [tones[0] / 2, tones[1] / 2, tones[2] / 2];
      if (tones.length > 3 && Math.random() < 0.72 + energy * 0.18) base.push(tones[3] / 2);
      if (tones.length > 4 && Math.random() < 0.34 + energy * 0.2) base.push(tones[4] / 2);

      var inversion = weightedPick([{ v: 0, w: 0.42 }, { v: 1, w: 0.34 }, { v: 2, w: 0.24 }]) || 0;
      for (var i = 0; i < inversion && base.length > 0; i++) base.push(base.shift() * 2);

      var targetCenter = 340;
      if (Array.isArray(this.lastChordVoicing) && this.lastChordVoicing.length > 0) {
        var sum = 0;
        for (var j = 0; j < this.lastChordVoicing.length; j++) sum += this.lastChordVoicing[j];
        targetCenter = sum / this.lastChordVoicing.length;
      }
      for (var k = 0; k < base.length; k++) {
        while (base[k] < targetCenter - 180) base[k] *= 2;
        while (base[k] > targetCenter + 220) base[k] /= 2;
      }

      if (Math.random() < 0.22 + energy * 0.22) {
        var color = weightedPick([
          { v: tones[Math.min(tones.length - 1, 3)] / 2, w: 0.46 },
          { v: (tones[0] * Math.pow(2, 14 / 12)) / 2, w: 0.3 },
          { v: (tones[0] * Math.pow(2, 17 / 12)) / 2, w: 0.24 }
        ]);
        if (Number.isFinite(color)) {
          while (color < 180) color *= 2;
          while (color > 820) color /= 2;
          base.push(color);
        }
      }

      base.sort(function (a, b) { return a - b; });
      if (scene.energy < 0.4 && base.length > 4 && Math.random() < 0.5) base.splice(2, 1);
      return base;
    }

    _shouldRefreshLeadMotif(density, energy, sectionBarIndex) {
      if (!this.leadMotif) return true;
      if (this.leadMotif.sectionName !== this.sectionName) return true;
      if (this.leadMotifAgeBars >= this.leadMotif.maxBars) return true;
      if ((sectionBarIndex | 0) % 2 !== 0) return false;
      var refreshChance = clamp(0.08 + energy * 0.1 + (this.sectionName === "B" ? 0.12 : 0), 0.05, 0.34);
      return Math.random() < refreshChance;
    }

    _createLeadMotif(density, energy) {
      var stepTemplate = pick(this.leadMotifStepTemplates) || this.leadMotifStepTemplates[0];
      var bars = [[], []];
      for (var bar = 0; bar < 2; bar++) {
        var steps = stepTemplate[bar] || [];
        for (var i = 0; i < steps.length; i++) {
          var step = steps[i];
          bars[bar].push({
            step: step,
            role: this._pickLeadRole(step, bar, energy),
            chance: clamp(0.5 + density * 0.42 + (step >= 12 ? 0.1 : 0) + (Math.random() - 0.5) * 0.12, 0.2, 0.98),
            octave: weightedPick([
              { v: 0.5, w: 0.14 + (1 - energy) * 0.1 },
              { v: 1, w: 0.58 },
              { v: 2, w: 0.28 + energy * 0.18 }
            ]) || 1,
            durMul: clamp(0.82 + Math.random() * 0.54, 0.58, 1.5),
            ampMul: clamp(0.78 + Math.random() * 0.48, 0.55, 1.55),
            briMul: clamp(0.82 + Math.random() * 0.48, 0.68, 1.45)
          });
        }
      }

      return {
        sectionName: this.sectionName,
        bars: bars,
        maxBars: weightedPick([{ v: 4, w: 0.34 }, { v: 6, w: 0.42 }, { v: 8, w: 0.24 }]) || 6,
        transposeSemis: weightedPick([
          { v: 0, w: 0.78 },
          { v: 12, w: this.sectionName === "B" ? 0.12 : 0.08 },
          { v: -12, w: 0.05 },
          { v: 7, w: 0.09 }
        ]) || 0
      };
    }

    _pickLeadRole(step, barInMotif, energy) {
      var tail = step >= 11;
      var towardsNext = barInMotif === 1 && tail;
      return weightedPick([
        { v: "root", w: tail ? 0.16 : 0.28 },
        { v: "third", w: 0.24 },
        { v: "fifth", w: 0.18 },
        { v: "seventh", w: 0.1 + energy * 0.1 },
        { v: "ninth", w: 0.08 + (1 - energy) * 0.06 },
        { v: "nextRoot", w: towardsNext ? 0.2 : 0.05 },
        { v: "nextThird", w: towardsNext ? 0.12 : 0.05 },
        { v: "passing", w: 0.08 }
      ]) || "root";
    }

    _resolveLeadRoleFreq(role, chord, nextChord) {
      var root = (Array.isArray(chord) && chord[0]) || 220;
      var third = (Array.isArray(chord) && chord[1]) || root * Math.pow(2, 4 / 12);
      var fifth = (Array.isArray(chord) && chord[2]) || root * Math.pow(2, 7 / 12);
      var isMinor = third / root < Math.pow(2, 3.5 / 12);
      var seventh = (Array.isArray(chord) && chord[3]) || root * Math.pow(2, (isMinor ? 10 : 11) / 12);
      var ninth = (Array.isArray(chord) && chord[4]) || root * Math.pow(2, 14 / 12);
      var nextRoot = (Array.isArray(nextChord) && nextChord[0]) || root;
      var nextThird = (Array.isArray(nextChord) && nextChord[1]) || nextRoot * Math.pow(2, 4 / 12);

      if (role === "root") return root;
      if (role === "third") return third;
      if (role === "fifth") return fifth;
      if (role === "seventh") return seventh;
      if (role === "ninth") return ninth;
      if (role === "nextRoot") return nextRoot;
      if (role === "nextThird") return nextThird;

      var pass = weightedPick([
        { v: third, w: 0.42 },
        { v: fifth, w: 0.3 },
        { v: nextThird, w: 0.28 }
      ]) || third;
      if (Math.random() < 0.42) pass *= Math.pow(2, (Math.random() < 0.5 ? -1 : 1) / 12);
      return pass;
    }

    _fitLeadRegister(freq) {
      var out = Number(freq);
      if (!Number.isFinite(out) || out <= 0) out = 440;
      while (out < 220) out *= 2;
      while (out > 1700) out /= 2;
      if (Number.isFinite(this.leadLastFreq)) {
        while (out < this.leadLastFreq - 380) out *= 2;
        while (out > this.leadLastFreq + 380) out /= 2;
      }
      while (out < 220) out *= 2;
      while (out > 1700) out /= 2;
      return out;
    }

    _composeLead(pattern, scene, chord, nextChord, energy, barIndex, densityMul, sectionBarIndex) {
      var density = scene.lead * clamp(densityMul == null ? 1 : densityMul, 0.05, 1.6);
      if (scene.chordMode === "sparse") density *= 0.5;
      if (this.sceneName === "intro" && barIndex < 3) density *= 0.42;
      var phrasePos = (sectionBarIndex || 0) % 4;
      if (phrasePos === 0) density *= 0.86;
      else if (phrasePos === 3) density *= 1.16;

      if (density < 0.06) return;
      if (this._shouldRefreshLeadMotif(density, energy, sectionBarIndex)) {
        this.leadMotif = this._createLeadMotif(density, energy);
        this.leadMotifAgeBars = 0;
        this.leadLastFreq = null;
      }
      if (!this.leadMotif) return;

      var motifBar = this.leadMotifAgeBars % 2;
      var motifEvents = this.leadMotif.bars[motifBar] || [];
      var transposeRatio = Math.pow(2, (this.leadMotif.transposeSemis || 0) / 12);
      var emitted = 0;

      for (var i = 0; i < motifEvents.length; i++) {
        var m = motifEvents[i];
        var stepRoleMul = motifBar === 0
          ? (m.step <= 7 ? 1.08 : 0.72)
          : (m.step >= 8 ? 1.14 : 0.8);
        if (phrasePos === 0 && m.step < 4) stepRoleMul *= 0.68;
        if (phrasePos === 3 && m.step >= 12) stepRoleMul *= 1.22;
        var gate = clamp(density * (m.chance || 0.7) * stepRoleMul, 0.03, 0.99);
        if (Math.random() > gate) continue;
        var freq = this._resolveLeadRoleFreq(m.role, chord, nextChord) * (m.octave || 1) * transposeRatio;
        freq = this._fitLeadRegister(freq);
        this.leadLastFreq = freq;
        var step = m.step;
        if (phrasePos === 3 && Math.random() < 0.18) step += 1;
        this._push(pattern, step, {
          type: "lead",
          freq: freq,
          dur: clamp((0.09 + Math.random() * 0.14 + energy * 0.06) * (m.durMul || 1), 0.05, 0.72),
          bri: clamp((0.54 + energy * 0.34) * (m.briMul || 1), 0.25, 1.35),
          amp: clamp((0.35 + Math.random() * 0.22) * (m.ampMul || 1), 0.08, 1.0)
        });
        emitted += 1;
      }

      if (emitted === 0 || motifBar === 1 || (phrasePos === 3 && Math.random() < 0.45)) {
        var pickup = this._fitLeadRegister(this._resolveLeadRoleFreq("nextRoot", chord, nextChord) * (Math.random() < 0.35 ? 2 : 1));
        this.leadLastFreq = pickup;
        this._push(pattern, 15, {
          type: "lead",
          freq: pickup,
          dur: 0.1 + Math.random() * 0.1,
          bri: clamp(0.58 + energy * 0.24, 0.3, 1.2),
          amp: clamp(0.24 + energy * 0.16, 0.12, 0.66)
        });
      }

      this.leadMotifAgeBars += 1;
    }

    _push(pattern, step, event) {
      var idx = Math.max(0, Math.min(this.stepsPerBar - 1, step | 0));
      pattern.byStep[idx].push(event);
    }

    _schedulePerc(time, amount, mode) {
      var amp = clamp(amount || 0.12, 0.03, 0.38);
      var style = mode === "clap" ? "clap" : "rim";

      if (style === "clap") {
        var clapNoise = this._trackTransientSource(this.context.createBufferSource());
        clapNoise.buffer = this.noiseBuffer;
        var clapHp = this.context.createBiquadFilter();
        clapHp.type = "highpass";
        clapHp.frequency.value = 1450 + Math.random() * 500;
        var clapBp = this.context.createBiquadFilter();
        clapBp.type = "bandpass";
        clapBp.frequency.value = 2100 + Math.random() * 900;
        clapBp.Q.value = 0.7 + Math.random() * 0.5;
        var clapGain = this.context.createGain();
        clapGain.gain.setValueAtTime(0.0001, time);
        clapGain.gain.linearRampToValueAtTime(0.16 * amp, time + 0.002);
        clapGain.gain.linearRampToValueAtTime(0.0001, time + 0.014);
        clapGain.gain.linearRampToValueAtTime(0.13 * amp, time + 0.02);
        clapGain.gain.linearRampToValueAtTime(0.0001, time + 0.033);
        clapGain.gain.linearRampToValueAtTime(0.1 * amp, time + 0.04);
        clapGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.085);
        clapNoise.connect(clapHp);
        clapHp.connect(clapBp);
        clapBp.connect(clapGain);
        clapGain.connect(this.drumBus);
        clapNoise.start(time);
        clapNoise.stop(time + 0.11);
        return;
      }

      var rimTone = this._trackTransientSource(this.context.createOscillator());
      rimTone.type = "triangle";
      rimTone.frequency.setValueAtTime(1850 + Math.random() * 300, time);
      rimTone.frequency.exponentialRampToValueAtTime(760 + Math.random() * 120, time + 0.05);
      var rimToneGain = this.context.createGain();
      rimToneGain.gain.setValueAtTime(0.0001, time);
      rimToneGain.gain.exponentialRampToValueAtTime(0.11 * amp, time + 0.0018);
      rimToneGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.055);
      rimTone.connect(rimToneGain);
      rimToneGain.connect(this.drumBus);

      var rimNoise = this._trackTransientSource(this.context.createBufferSource());
      rimNoise.buffer = this.noiseBuffer;
      var rimHp = this.context.createBiquadFilter();
      rimHp.type = "highpass";
      rimHp.frequency.value = 2300 + Math.random() * 800;
      var rimNoiseGain = this.context.createGain();
      rimNoiseGain.gain.setValueAtTime(0.0001, time);
      rimNoiseGain.gain.exponentialRampToValueAtTime(0.08 * amp, time + 0.001);
      rimNoiseGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.04);
      rimNoise.connect(rimHp);
      rimHp.connect(rimNoiseGain);
      rimNoiseGain.connect(this.drumBus);

      rimTone.start(time);
      rimTone.stop(time + 0.07);
      rimNoise.start(time);
      rimNoise.stop(time + 0.06);
    }

    _scheduleTexturePad(time, notes, duration, brightness, level) {
      if (!Array.isArray(notes) || notes.length === 0) return;
      var dur = clamp(duration || 1.8, 0.5, 4.8);
      var bri = clamp(brightness || 0.45, 0.15, 1.1);
      var amp = clamp(level || 0.1, 0.03, 0.3);
      var targetBus = this.textureBus || this.musicBus;

      var filter = this.context.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(420 + bri * 1500, time);
      filter.frequency.linearRampToValueAtTime(360 + bri * 900, time + dur * 0.8);
      filter.Q.value = 0.2 + bri * 0.15;

      var gain = this.context.createGain();
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(0.09 * amp, time + Math.min(0.28, dur * 0.24));
      gain.gain.linearRampToValueAtTime(0.06 * amp, time + dur * 0.6);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
      filter.connect(gain);
      gain.connect(targetBus);

      var maxVoices = Math.min(4, notes.length);
      for (var i = 0; i < maxVoices; i++) {
        var freq = clamp(notes[i], 70, 1400);
        var osc = this._trackTransientSource(this.context.createOscillator());
        osc.type = weightedPick([{ v: "sine", w: 0.56 }, { v: "triangle", w: 0.34 }, { v: "sawtooth", w: 0.1 }]);
        osc.frequency.setValueAtTime(freq, time);
        osc.frequency.linearRampToValueAtTime(freq * (1 + (Math.random() - 0.5) * 0.012), time + dur * 0.9);
        osc.detune.setValueAtTime((i - 1.5) * 5 + (Math.random() * 2 - 1) * 3, time);
        var voiceGain = this.context.createGain();
        voiceGain.gain.value = 0.038 + Math.random() * 0.02;
        osc.connect(voiceGain);
        voiceGain.connect(filter);
        osc.start(time);
        osc.stop(time + dur + 0.08);
      }

      if (this.noiseBuffer && Math.random() < 0.82) {
        var grain = this._trackTransientSource(this.context.createBufferSource());
        grain.buffer = this.noiseBuffer;
        var grainHp = this.context.createBiquadFilter();
        grainHp.type = "highpass";
        grainHp.frequency.value = 820 + bri * 520;
        var grainLp = this.context.createBiquadFilter();
        grainLp.type = "lowpass";
        grainLp.frequency.value = 1900 + bri * 1400;
        var grainGain = this.context.createGain();
        grainGain.gain.setValueAtTime(0.0001, time);
        grainGain.gain.linearRampToValueAtTime(0.016 * amp, time + 0.14);
        grainGain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
        grain.connect(grainHp);
        grainHp.connect(grainLp);
        grainLp.connect(grainGain);
        grainGain.connect(targetBus);
        grain.start(time);
        grain.stop(time + dur + 0.05);
      }
    }

    _scheduleKick(time, amount, energy) {
      var amp = clamp(amount, 0.08, 1.5);
      var bodyHz = 126 - energy * 22 + Math.random() * 6;
      var osc = this._trackTransientSource(this.context.createOscillator());
      osc.type = Math.random() < 0.55 ? "sine" : "triangle";
      osc.frequency.setValueAtTime(bodyHz * 1.28, time);
      osc.frequency.exponentialRampToValueAtTime(44 + Math.random() * 9, time + 0.18);
      var gain = this.context.createGain();
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(0.75 * amp, time + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.23);
      var click = this._trackTransientSource(this.context.createOscillator());
      click.type = "square";
      click.frequency.setValueAtTime(1450 + Math.random() * 300, time);
      var clickGain = this.context.createGain();
      clickGain.gain.setValueAtTime(0.0001, time);
      clickGain.gain.exponentialRampToValueAtTime(0.035 + amp * 0.03, time + 0.002);
      clickGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.018);
      osc.connect(gain);
      click.connect(clickGain);
      gain.connect(this.drumBus);
      clickGain.connect(this.drumBus);
      osc.start(time);
      click.start(time);
      osc.stop(time + 0.26);
      click.stop(time + 0.024);
      this._duckMusic(time, 0.24 + amp * 0.16);
    }

    _duckMusic(time, depth) {
      if (!this.musicDucker) return;
      var g = this.musicDucker.gain;
      g.cancelScheduledValues(time);
      g.setValueAtTime(Math.max(0.58, 1 - clamp(depth, 0.08, 0.7)), time);
      g.exponentialRampToValueAtTime(1.0, time + 0.24);
    }

    _scheduleSnare(time, amount, energy) {
      var amp = clamp(amount, 0.08, 1.2);
      var noise = this._trackTransientSource(this.context.createBufferSource());
      noise.buffer = this.noiseBuffer;
      var hp = this.context.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 1600 + energy * 700;
      var bp = this.context.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 2400 + Math.random() * 800;
      bp.Q.value = 0.7 + Math.random() * 0.35;
      var noiseGain = this.context.createGain();
      noiseGain.gain.setValueAtTime(0.0001, time);
      noiseGain.gain.exponentialRampToValueAtTime(0.26 * amp, time + 0.004);
      noiseGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.16);
      noise.connect(hp);
      hp.connect(bp);
      bp.connect(noiseGain);
      noiseGain.connect(this.drumBus);
      var body = this._trackTransientSource(this.context.createOscillator());
      body.type = "triangle";
      body.frequency.setValueAtTime(165 + Math.random() * 25, time);
      var bodyGain = this.context.createGain();
      bodyGain.gain.setValueAtTime(0.0001, time);
      bodyGain.gain.exponentialRampToValueAtTime(0.14 * amp, time + 0.005);
      bodyGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.09);
      body.connect(bodyGain);
      bodyGain.connect(this.drumBus);
      noise.start(time);
      noise.stop(time + 0.18);
      body.start(time);
      body.stop(time + 0.1);
    }

    _scheduleHat(time, amount, open) {
      var amp = clamp(amount, 0.03, 0.45);
      var noise = this._trackTransientSource(this.context.createBufferSource());
      noise.buffer = this.noiseBuffer;
      var hp = this.context.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = open ? 5200 : 6600;
      var gain = this.context.createGain();
      var decay = open ? 0.18 : 0.06;
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(amp, time + 0.0016);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + decay);
      noise.connect(hp);
      hp.connect(gain);
      gain.connect(this.drumBus);
      noise.start(time);
      noise.stop(time + decay + 0.03);
    }

    _scheduleBass(time, frequency, duration, accent, slideTo) {
      var freq = clamp(frequency, 30, 320);
      var dur = clamp(duration, 0.08, 0.8);
      var amp = clamp(accent || 0.8, 0.25, 1.2);
      var oscA = this._trackTransientSource(this.context.createOscillator());
      oscA.type = "triangle";
      oscA.frequency.setValueAtTime(freq, time);
      var oscB = this._trackTransientSource(this.context.createOscillator());
      oscB.type = "sine";
      oscB.frequency.setValueAtTime(freq * 0.5, time);
      if (slideTo && Number.isFinite(slideTo)) {
        oscA.frequency.exponentialRampToValueAtTime(clamp(slideTo, 30, 360), time + dur * 0.9);
        oscB.frequency.exponentialRampToValueAtTime(clamp(slideTo * 0.5, 20, 180), time + dur * 0.9);
      }
      var lp = this.context.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(240, time);
      lp.frequency.linearRampToValueAtTime(140, time + dur);
      var gain = this.context.createGain();
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(0.27 * amp, time + 0.016);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
      oscA.connect(lp);
      oscB.connect(lp);
      lp.connect(gain);
      gain.connect(this.musicBus);
      oscA.start(time);
      oscB.start(time);
      oscA.stop(time + dur + 0.04);
      oscB.stop(time + dur + 0.04);
    }

    _scheduleChord(time, notes, duration, brightness, level) {
      var dur = clamp(duration || 1.2, 0.12, 3.2);
      var bri = clamp(brightness || 0.6, 0.2, 1.2);
      var amp = clamp(level || 0.8, 0.2, 1.2);
      var filter = this.context.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(950 + bri * 1600, time);
      filter.frequency.linearRampToValueAtTime(700 + bri * 450, time + dur * 0.9);
      filter.Q.value = 0.45;
      var mix = this.context.createGain();
      mix.gain.setValueAtTime(0.0001, time);
      mix.gain.linearRampToValueAtTime(0.11 * amp, time + 0.08);
      mix.gain.linearRampToValueAtTime(0.075 * amp, time + dur * 0.5);
      mix.gain.exponentialRampToValueAtTime(0.0001, time + dur);
      filter.connect(mix);
      mix.connect(this.musicBus);
      for (var i = 0; i < notes.length; i++) {
        var osc = this._trackTransientSource(this.context.createOscillator());
        osc.type = weightedPick([{ v: "triangle", w: 0.62 }, { v: "sine", w: 0.23 }, { v: "sawtooth", w: 0.15 }]);
        osc.frequency.setValueAtTime(clamp(notes[i], 80, 1800), time);
        osc.detune.setValueAtTime((i - 1.5) * 4 + (Math.random() * 2 - 1) * 2.2, time);
        var oscGain = this.context.createGain();
        oscGain.gain.value = 0.074;
        osc.connect(oscGain);
        oscGain.connect(filter);
        osc.start(time);
        osc.stop(time + dur + 0.05);
      }
    }

    _scheduleLead(time, frequency, duration, brightness, level) {
      var freq = clamp(frequency, 160, 2600);
      var dur = clamp(duration || 0.16, 0.05, 0.7);
      var bri = clamp(brightness || 0.6, 0.25, 1.3);
      var amp = clamp(level || 0.4, 0.08, 1.0);
      var osc = this._trackTransientSource(this.context.createOscillator());
      osc.type = weightedPick([{ v: "triangle", w: 0.54 }, { v: "sine", w: 0.2 }, { v: "sawtooth", w: 0.26 }]);
      osc.frequency.setValueAtTime(freq, time);
      osc.frequency.exponentialRampToValueAtTime(freq * (1 + Math.random() * 0.03), time + dur * 0.7);
      var filter = this.context.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(1000 + bri * 2600, time);
      filter.Q.value = 0.55 + bri * 0.22;
      var gain = this.context.createGain();
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(0.09 * amp, time + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.musicBus);
      osc.start(time);
      osc.stop(time + dur + 0.03);
    }

    _scheduleNoiseSweep(time, duration, amount) {
      var dur = clamp(duration || 0.24, 0.05, 1.2);
      var amp = clamp(amount || 0.1, 0.02, 0.35);
      var noise = this._trackTransientSource(this.context.createBufferSource());
      noise.buffer = this.noiseBuffer;
      var hp = this.context.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(600, time);
      hp.frequency.linearRampToValueAtTime(4200, time + dur);
      var gain = this.context.createGain();
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(amp, time + dur * 0.7);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
      noise.connect(hp);
      hp.connect(gain);
      gain.connect(this.musicBus);
      noise.start(time);
      noise.stop(time + dur + 0.03);
    }
  }

  global.ODCLofiMusicService = ODCLofiMusicService;
})(window);
