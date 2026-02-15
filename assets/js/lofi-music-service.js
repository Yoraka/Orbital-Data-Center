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

      this.context = null;
      this.masterGain = null;
      this.mixBus = null;
      this.musicBus = null;
      this.drumBus = null;
      this.musicDucker = null;
      this.musicTone = null;
      this.drumTone = null;
      this.noiseBuffer = null;
      this.vinylSource = null;
      this.wobbleLfo = null;

      this.isPlaying = false;
      this.wantsPlay = false;
      this.volume = clamp01(opts.initialVolume == null ? 0.35 : opts.initialVolume);

      this.currentStep = 0;
      this.absoluteStep = 0;
      this.nextStepTime = 0;
      this.schedulerId = null;
      this.resumeHandler = null;
      this.listeners = new Set();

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

      this.sceneName = "intro";
      this.sceneBarsLeft = 0;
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

      this.musicTone = ctx.createBiquadFilter();
      this.musicTone.type = "lowpass";
      this.musicTone.frequency.value = 2100;
      this.musicTone.Q.value = 0.42;

      this.drumTone = ctx.createBiquadFilter();
      this.drumTone.type = "highshelf";
      this.drumTone.frequency.value = 6200;
      this.drumTone.gain.value = -4;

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

    _armResumeListener() {
      if (!this.wantsPlay || this.isPlaying || this.resumeHandler) return;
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
      if (!this.isPlaying) {
        this._emitState();
        return;
      }
      this.isPlaying = false;
      this._stopScheduler();
      this._stopVinylNoise();
      this._emitState();
    }

    _resetRunState() {
      this.currentStep = 0;
      this.absoluteStep = 0;
      this.sceneName = "intro";
      this.sceneBarsLeft = 0;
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
      hp.frequency.value = 190;
      var lp = this.context.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 2500;
      var gain = this.context.createGain();
      gain.gain.value = 0.013;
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
      var limit = this.context.currentTime + this.scheduleAheadSec;
      while (this.nextStepTime < limit) {
        this._scheduleStep(this.currentStep, this.nextStepTime, this.absoluteStep);
        this.currentStep = (this.currentStep + 1) % this.stepsPerBar;
        this.absoluteStep += 1;
        this.nextStepTime += this.stepDurationSec;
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

    _toChordHz(midiTriad, shift) {
      var out = [];
      for (var i = 0; i < midiTriad.length; i++) out.push(midiToHz(midiTriad[i] + (shift || 0)));
      return out;
    }

    _scheduleStep(step, time, absoluteStep) {
      if (step === 0) this._prepareBar();
      var pattern = this.currentPattern;
      var scene = this.sceneDefs[this.sceneName] || this.sceneDefs.groove;
      var swingOffset = (step % 2 === 1) ? pattern.swing * this.stepDurationSec : 0;
      var t = time + swingOffset + (Math.random() - 0.5) * 0.007 * (0.45 + scene.energy);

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
      }

      if (this.musicTone) {
        var drift = 1800 + Math.sin(absoluteStep * 0.015 + this.moodOffset * 2.3) * 260;
        this.musicTone.frequency.setTargetAtTime(drift, t, 0.09);
      }
    }

    _prepareBar() {
      if (this.sceneBarsLeft <= 0) this._advanceScene();
      this.sceneBarsLeft = Math.max(0, this.sceneBarsLeft - 1);
      this.currentChord = this.nextChord;
      this._advanceChord();
      this.nextChord = this._toChordHz(this.chordsMidi[this.chordIndex], this._chordShift());
      this.currentPattern = this._composeBarPattern(this.sceneDefs[this.sceneName] || this.sceneDefs.groove, this.currentChord, this.nextChord, this.barIndex);
      this.barIndex += 1;
    }

    _advanceScene() {
      if (this.barIndex > 0) this.sceneName = weightedPick(this.sceneTransitions[this.sceneName]) || "groove";
      var s = this.sceneDefs[this.sceneName] || this.sceneDefs.groove;
      this.sceneBarsLeft = s.bars[0] + Math.floor(Math.random() * (s.bars[1] - s.bars[0] + 1));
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

    _composeBarPattern(scene, chord, nextChord, barIndex) {
      var pattern = this._blankPattern();
      pattern.swing = clamp(scene.swing + (Math.random() - 0.5) * 0.01, 0.015, 0.07);
      var energy = clamp(scene.energy + this.moodOffset * 0.24 + (Math.random() - 0.5) * 0.08, 0.18, 0.92);
      var kt = pick(this.kickTemplates) || this.kickTemplates[0];
      var st = pick(this.snareTemplates) || this.snareTemplates[0];
      var hm = pick(this.hatMasks) || this.hatMasks[0];

      for (var step = 0; step < this.stepsPerBar; step++) {
        if (Math.random() < kt[step] * scene.kick * (0.72 + energy * 0.5)) {
          pattern.kick[step] = clamp(0.55 + Math.random() * 0.5 + energy * 0.2, 0.2, 1.2);
        }
        if (Math.random() < st[step] * (0.7 + energy * 0.4)) {
          pattern.snare[step] = clamp(0.35 + Math.random() * 0.4 + st[step] * 0.45, 0.1, 1.1);
        }
        if (Math.random() < hm[step] * scene.hat * (0.6 + energy * 0.55)) {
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
      if (Math.random() < scene.fill) this._injectFill(pattern, energy);
      if (Math.random() < 0.32 + energy * 0.48) {
        pattern.hatOpen[pick([7, 11, 15])] = 0.12 + energy * 0.16 + Math.random() * 0.1;
      }

      this._composeBass(pattern, scene, chord, nextChord, energy);
      this._composeChords(pattern, scene, chord, energy);
      this._composeLead(pattern, scene, chord, nextChord, energy, barIndex);

      if (this.sceneBarsLeft <= 1 && this.sceneName !== "break" && Math.random() < 0.3 + energy * 0.4) {
        this._push(pattern, 15, { type: "rise", dur: 0.2 + Math.random() * 0.14, amp: 0.1 + energy * 0.08 });
      }
      return pattern;
    }

    _injectFill(pattern, energy) {
      for (var step = 12; step < this.stepsPerBar; step++) {
        var amp = (step - 11) / 5;
        pattern.snare[step] = Math.max(pattern.snare[step], (0.2 + Math.random() * 0.24) * amp);
        if (step % 2 === 1) {
          pattern.hat[step] = Math.max(pattern.hat[step], 0.12 + Math.random() * 0.08 + energy * 0.08);
        }
      }
      if (Math.random() < 0.62) pattern.kick[14] = Math.max(pattern.kick[14], 0.64);
    }

    _composeBass(pattern, scene, chord, nextChord, energy) {
      var anchors = [0, 4, 8, 12];
      for (var i = 0; i < anchors.length; i++) {
        var s = anchors[i];
        if (Math.random() > scene.bass + 0.06) continue;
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

      if (scene.bass > 0.62 && Math.random() < 0.6) {
        this._push(pattern, pick([2, 6, 10, 14]), {
          type: "bass",
          freq: (Math.random() < 0.5 ? chord[0] : chord[2]) / 4,
          dur: 0.16 + Math.random() * 0.08,
          amp: 0.5 + Math.random() * 0.18
        });
      }

      if (scene.energy > 0.68 && Math.random() < 0.38) {
        this._push(pattern, 15, {
          type: "bass",
          freq: chord[0] / 5,
          dur: 0.13,
          amp: 0.44,
          slide: nextChord[0] / 4
        });
      }
    }

    _composeChords(pattern, scene, chord, energy) {
      var voicing = this._chooseVoicing(chord, scene, energy);
      this._push(pattern, 0, {
        type: "chord",
        notes: voicing,
        dur: scene.chordMode === "quarter" ? 0.72 : scene.chordMode === "sparse" ? 1.8 : 1.45,
        bri: 0.5 + energy * 0.18,
        amp: 0.86
      });

      if (scene.chordMode === "half" || scene.chordMode === "quarter") {
        this._push(pattern, 8, {
          type: "chord",
          notes: this._chooseVoicing(chord, scene, energy * 0.92),
          dur: scene.chordMode === "quarter" ? 0.66 : 1.2,
          bri: 0.5 + energy * 0.2,
          amp: 0.74
        });
      }

      if (scene.chordMode === "quarter") {
        if (Math.random() < 0.7) {
          this._push(pattern, 4, {
            type: "chord",
            notes: this._chooseVoicing(chord, scene, energy * 0.8),
            dur: 0.52,
            bri: 0.62,
            amp: 0.65
          });
        }
        if (Math.random() < 0.72) {
          this._push(pattern, 12, {
            type: "chord",
            notes: this._chooseVoicing(chord, scene, energy),
            dur: 0.5,
            bri: 0.63,
            amp: 0.66
          });
        }
      }
    }

    _chooseVoicing(chord, scene, energy) {
      var base = [chord[0] / 2, chord[1] / 2, chord[2] / 2];
      var inversion = weightedPick([{ v: 0, w: 0.42 }, { v: 1, w: 0.34 }, { v: 2, w: 0.24 }]);
      for (var i = 0; i < inversion; i++) base.push(base.shift() * 2);
      if (Math.random() < 0.42 + energy * 0.35) {
        var color = Math.random() < 0.58 ? base[0] * (9 / 8) : base[1] * (5 / 4);
        while (color < 190) color *= 2;
        while (color > 760) color /= 2;
        base.push(color);
      }
      if (scene.energy < 0.4 && Math.random() < 0.5) base[2] *= 0.5;
      return base;
    }

    _composeLead(pattern, scene, chord, nextChord, energy, barIndex) {
      var density = scene.lead;
      if (scene.chordMode === "sparse") density *= 0.5;
      if (this.sceneName === "intro" && barIndex < 3) density *= 0.42;

      var pool = [
        chord[0], chord[1], chord[2],
        chord[0] * 2, chord[1] * 2, chord[2] * 2,
        nextChord[0], nextChord[1]
      ];
      var leadSteps = [1, 2, 3, 6, 7, 9, 10, 11, 14, 15];
      for (var i = 0; i < leadSteps.length; i++) {
        var step = leadSteps[i];
        if (Math.random() > density * ((step === 7 || step === 15) ? 1.2 : 1.0)) continue;
        var freq = pool[Math.floor(Math.random() * pool.length)] * weightedPick([
          { v: 0.5, w: 0.12 + (1 - energy) * 0.2 },
          { v: 1, w: 0.62 },
          { v: 2, w: 0.26 + energy * 0.22 }
        ]);
        while (freq < 220) freq *= 2;
        while (freq > 1700) freq /= 2;
        this._push(pattern, step, {
          type: "lead",
          freq: freq,
          dur: 0.09 + Math.random() * 0.14 + energy * 0.06,
          bri: 0.54 + energy * 0.34,
          amp: 0.35 + Math.random() * 0.22
        });
      }
    }

    _push(pattern, step, event) {
      var idx = Math.max(0, Math.min(this.stepsPerBar - 1, step | 0));
      pattern.byStep[idx].push(event);
    }

    _scheduleKick(time, amount, energy) {
      var amp = clamp(amount, 0.08, 1.5);
      var bodyHz = 126 - energy * 22 + Math.random() * 6;
      var osc = this.context.createOscillator();
      osc.type = Math.random() < 0.55 ? "sine" : "triangle";
      osc.frequency.setValueAtTime(bodyHz * 1.28, time);
      osc.frequency.exponentialRampToValueAtTime(44 + Math.random() * 9, time + 0.18);
      var gain = this.context.createGain();
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(0.75 * amp, time + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.23);
      var click = this.context.createOscillator();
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
      var noise = this.context.createBufferSource();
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
      var body = this.context.createOscillator();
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
      var noise = this.context.createBufferSource();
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
      var oscA = this.context.createOscillator();
      oscA.type = "triangle";
      oscA.frequency.setValueAtTime(freq, time);
      var oscB = this.context.createOscillator();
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
        var osc = this.context.createOscillator();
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
      var osc = this.context.createOscillator();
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
      var noise = this.context.createBufferSource();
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
