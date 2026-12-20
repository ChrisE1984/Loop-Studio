const $ = (selector, parent = document) => parent.querySelector(selector);
const $$ = (selector, parent = document) => [...parent.querySelectorAll(selector)];

const state = {
  tracks: [],
  nextId: 1,
  context: null,
  midiAccess: null,
  midiInputs: new Set(),
  audioInputs: [],
  audioInputId: "",
  transportOrigin: null,
  scheduler: null,
  metronomeOn: false,
  metroScheduler: null,
  nextBeat: 0,
  toastTimer: null,
  lockedTempo: null,
  lockedBars: null,
};

const trackList = $("#track-list");
const trackDialog = $("#add-track-dialog");
const helpDialog = $("#help-dialog");
const audioInputDialog = $("#audio-input-dialog");
const loopBars = $("#loop-bars");
const tempoInput = $("#tempo");
const loopSeconds = () => Number(loopBars.value) * 4 * 60 / Number(tempoInput.value);
const barSeconds = () => 4 * 60 / Number(tempoInput.value);

function lockLoopSettings() {
  if (state.lockedTempo === null) {
    state.lockedTempo = Number(tempoInput.value);
    state.lockedBars = Number(loopBars.value);
  }
}

function unlockLoopSettingsIfEmpty() {
  const hasContent = state.tracks.some((track) =>
    track.recording || track.buffer || track.events.some((event) => event.type === "on"));
  if (!hasContent) {
    state.lockedTempo = null;
    state.lockedBars = null;
  }
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove("show"), 3200);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

async function getAudioContext() {
  if (!window.AudioContext && !window.webkitAudioContext) {
    throw new Error("This browser does not support Web Audio.");
  }
  if (!state.context) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    state.context = new AudioContextClass();
  }
  if (state.context.state === "suspended") await state.context.resume();
  return state.context;
}

function updateAudioInputLabel() {
  const selected = state.audioInputs.find((device) => device.deviceId === state.audioInputId);
  $("#audio-input-label").textContent = selected
    ? selected.label
    : state.audioInputId
      ? "Selected input"
      : "Audio input";
}

async function refreshAudioInputs({ requestPermission = false, notify = false } = {}) {
  const status = $("#audio-input-status");
  if (!navigator.mediaDevices?.enumerateDevices) {
    status.textContent = "Audio device selection isn't available in this browser.";
    if (notify) showToast("This browser doesn't support selecting audio input devices.");
    return;
  }

  let permissionError = null;
  if (requestPermission) {
    if (!navigator.mediaDevices.getUserMedia) {
      status.textContent = "This browser can't request microphone access.";
      showToast("Audio input selection needs microphone permission support.");
      return;
    }
    try {
      const permissionStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      permissionStream.getTracks().forEach((track) => track.stop());
    } catch (error) {
      permissionError = error;
    }
  }

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    state.audioInputs = devices.filter((device) => device.kind === "audioinput");
    const hasSelectedDevice = state.audioInputs.some((device) => device.deviceId === state.audioInputId);
    if (state.audioInputId && !hasSelectedDevice) {
      state.audioInputId = "";
      status.textContent = "The previous input isn't connected. Using the system default.";
    } else if (permissionError) {
      status.textContent = permissionError.name === "NotAllowedError"
        ? "Permission was denied. Allow microphone access to see named devices."
        : `Couldn't request access: ${permissionError.message}`;
    } else {
      status.textContent = state.audioInputs.length
        ? `${state.audioInputs.length} input${state.audioInputs.length === 1 ? "" : "s"} available.`
        : "No audio inputs found. Connect a USB audio device and try again.";
    }

    const select = $("#audio-input-select");
    select.innerHTML = '<option value="">System default input</option>';
    state.audioInputs.forEach((device, index) => {
      const option = document.createElement("option");
      option.value = device.deviceId;
      option.textContent = device.label || `Audio input ${index + 1}`;
      select.append(option);
    });
    select.value = state.audioInputId;
    updateAudioInputLabel();

    if (notify && permissionError) {
      showToast(permissionError.name === "NotAllowedError"
        ? "Microphone permission was denied. Allow it in browser site settings to choose an input."
        : `Couldn't access audio devices: ${permissionError.message}`);
    }
  } catch (error) {
    status.textContent = `Couldn't list audio inputs: ${error.message}`;
    if (notify) showToast(`Couldn't list audio input devices: ${error.message}`);
  }
}

function addTrack(kind) {
  const count = state.tracks.filter((track) => track.kind === kind).length + 1;
  const track = {
    id: state.nextId++,
    kind,
    name: kind === "audio" ? `Audio ${count}` : `MIDI ${count}`,
    instrument: kind === "audio" ? "audio" : "keys",
    volume: 0.8,
    muted: false,
    effects: {
      chorus: { on: false, mix: 35, rate: 0.8, depth: 35 },
      distortion: { on: false, amount: 35 },
      flanger: { on: false, mix: 35, rate: 0.25, depth: 35 },
      echo: { on: false, mix: 30, time: 0.32, feedback: 35 },
    },
    recording: false,
    playing: false,
    buffer: null,
    events: [],
    source: null,
    gain: null,
    recordTimeout: null,
    finishTimeout: null,
    playStartTime: 0,
    firedCycles: new Map(),
  };
  state.tracks.push(track);
  renderTracks();
  showToast(`${track.name} added. Give it a name and make some noise.`);
  return track;
}

function getTrack(id) {
  return state.tracks.find((track) => track.id === Number(id));
}

function renderRuler() {
  const bars = Number(loopBars.value);
  $("#ruler-bars").style.gridTemplateColumns = `repeat(${bars}, 1fr)`;
  $("#ruler-bars").innerHTML = Array.from({ length: bars }, (_, index) => `<span>${index + 1}</span>`).join("");
  $$(".clip-grid").forEach((grid) => {
    grid.style.gridTemplateColumns = `repeat(${bars}, 1fr)`;
    grid.innerHTML = Array.from({ length: bars }, () => "<span></span>").join("");
  });
}

function audioWaveform(buffer) {
  const data = buffer.getChannelData(0);
  const bars = 100;
  const stride = Math.max(1, Math.floor(data.length / bars));
  let result = "";
  for (let index = 0; index < bars; index += 1) {
    let peak = 0;
    for (let sample = index * stride; sample < Math.min(data.length, (index + 1) * stride); sample += 1) {
      peak = Math.max(peak, Math.abs(data[sample]));
    }
    const height = Math.max(3, Math.round(peak * 35));
    result += `<i class="wave-bar" style="height:${height}px"></i>`;
  }
  return result;
}

function midiNotesMarkup(track) {
  const duration = loopSeconds();
  const notes = track.events.filter((event) => event.type === "on");
  if (!notes.length) return "";
  return notes.map((event) => {
    const left = Math.max(0, Math.min(99.4, event.time / duration * 100));
    const noteHeight = 8 + (event.note % 5) * 6;
    const top = 43 - noteHeight;
    return `<i class="midi-note" title="${noteName(event.note)}" style="left:${left}%;top:${top}px"></i>`;
  }).join("");
}

function effectsMarkup(track) {
  const effectMarkup = (key, label, controls) => `
    <div class="effect-row">
      <label class="effect-toggle">
        <input type="checkbox" data-effect="${key}" data-effect-control="on" ${track.effects[key].on ? "checked" : ""}>
        <span>${label}</span>
      </label>
      ${controls.map((control) => `
        <label class="effect-control">
          <span>${control.label}</span>
          <input type="range" min="${control.min}" max="${control.max}" step="${control.step}" value="${track.effects[key][control.key]}" data-effect="${key}" data-effect-control="${control.key}">
          <b>${track.effects[key][control.key]}${control.unit}</b>
        </label>`).join("")}
    </div>`;
  return [
    effectMarkup("chorus", "Chorus", [
      { key: "mix", label: "Mix", min: 0, max: 100, step: 1, unit: "%" },
      { key: "rate", label: "Rate", min: 0.1, max: 3, step: 0.1, unit: "Hz" },
      { key: "depth", label: "Depth", min: 0, max: 100, step: 1, unit: "%" },
    ]),
    effectMarkup("distortion", "Distortion", [
      { key: "amount", label: "Drive", min: 0, max: 100, step: 1, unit: "%" },
    ]),
    effectMarkup("flanger", "Flanger", [
      { key: "mix", label: "Mix", min: 0, max: 100, step: 1, unit: "%" },
      { key: "rate", label: "Rate", min: 0.05, max: 2, step: 0.05, unit: "Hz" },
      { key: "depth", label: "Depth", min: 0, max: 100, step: 1, unit: "%" },
    ]),
    effectMarkup("echo", "Echo", [
      { key: "mix", label: "Mix", min: 0, max: 100, step: 1, unit: "%" },
      { key: "time", label: "Time", min: 0.08, max: 1, step: 0.01, unit: "s" },
      { key: "feedback", label: "Feedback", min: 0, max: 80, step: 1, unit: "%" },
    ]),
  ].join("");
}

function renderTracks() {
  $("#track-count").textContent = state.tracks.length;
  trackList.innerHTML = state.tracks.map((track, index) => {
    const hasClip = track.kind === "audio" ? Boolean(track.buffer) : track.events.some((event) => event.type === "on");
    const instrumentOptions = track.kind === "audio"
      ? '<option value="audio">Audio input</option>'
      : ["keys", "bass", "drums", "pad"].map((instrument) =>
        `<option value="${instrument}" ${track.instrument === instrument ? "selected" : ""}>${instrument[0].toUpperCase()}${instrument.slice(1)}</option>`).join("");
    const clip = hasClip
      ? track.kind === "audio"
        ? `<div class="audio-clip">${audioWaveform(track.buffer)}</div>`
        : `<div class="midi-clip">${midiNotesMarkup(track)}</div>`
      : `<span class="clip-placeholder">${track.recording ? "listening for your loop…" : "empty loop · press record to begin"}</span>`;
    const stateText = track.recording ? "RECORDING" : track.playing ? "PLAYING" : hasClip ? "STOPPED" : "EMPTY";
    const statusClass = track.recording ? "is-recording" : track.playing ? "is-playing" : "";
    return `<article class="track-card ${statusClass} ${track.muted ? "is-muted" : ""}" data-id="${track.id}">
      <div class="track-controls">
        <div class="track-meta">
          <span class="track-kind ${track.kind}" title="${track.kind === "audio" ? "Audio track" : "MIDI track"}">${track.kind === "audio" ? "◉" : "⌘"}</span>
          <input class="track-name" aria-label="Track name" value="${escapeHtml(track.name)}" maxlength="30">
          <select class="instrument-select" aria-label="Track instrument" ${track.kind === "audio" ? "disabled" : ""}>${instrumentOptions}</select>
        </div>
        <div class="track-buttons">
          <button class="small-control record-control ${track.recording ? "recording" : ""}" data-action="record" aria-label="${track.recording ? "Cancel recording" : "Record track"}" title="${track.recording ? "Cancel recording" : "Record"}">${track.recording ? "■" : "●"}</button>
          <button class="small-control play-control" data-action="play" aria-label="Play track" title="Play track" ${!hasClip || track.recording || track.playing ? "disabled" : ""}>▶</button>
          <button class="small-control" data-action="stop" aria-label="Stop track" title="Stop track" ${!track.playing ? "disabled" : ""}>■</button>
          <button class="small-control restart-control" data-action="restart" aria-label="Restart track at next bar" title="Restart at next bar" ${!hasClip || track.recording ? "disabled" : ""}>↻</button>
          <button class="delete-track" data-action="delete" aria-label="Delete ${escapeHtml(track.name)}" title="Delete track">×</button>
        </div>
        <div class="track-bottom">
          <button class="mute-button ${track.muted ? "muted" : ""}" data-action="mute" aria-label="${track.muted ? "Unmute track" : "Mute track"}" title="${track.muted ? "Unmute track" : "Mute track"}">◖</button>
          <input class="volume-slider" type="range" min="0" max="1" step="0.01" value="${track.volume}" aria-label="Track volume">
          <button class="fx-button ${Object.values(track.effects).some((effect) => effect.on) ? "has-effects" : ""}" data-action="effects" aria-expanded="false" aria-label="Open effects for ${escapeHtml(track.name)}" title="Track effects">FX</button>
          <span class="track-state">${stateText}</span>
        </div>
      </div>
      <div class="clip-area" aria-label="${hasClip ? "Recorded loop" : "Empty loop"}">
        <div class="clip-grid" style="grid-template-columns:repeat(${Number(loopBars.value)},1fr)">${Array.from({ length: Number(loopBars.value) }, () => "<span></span>").join("")}</div>${clip}
      </div>
      <div class="effects-panel" hidden>
        <div class="effects-heading"><span>Track effects</span><button type="button" data-action="effects-close" aria-label="Close effects">×</button></div>
        ${effectsMarkup(track)}
      </div>
    </article>`;
  }).join("");
  renderRuler();
  updateTransport();
}

function updateTransport() {
  const anyRecording = state.tracks.some((track) => track.recording);
  const anyPlaying = state.tracks.some((track) => track.playing);
  const light = $("#transport-light");
  light.className = `status-light ${anyRecording ? "recording" : anyPlaying ? "active" : ""}`;
  $("#transport-label").textContent = anyRecording ? "CAPTURING A LOOP" : anyPlaying ? "IN THE GROOVE" : "READY WHEN YOU ARE";
  $(".master-meter").classList.toggle("is-active", anyPlaying);
  $("#play-all").setAttribute("aria-label", anyPlaying ? "Play all tracks" : "Play all tracks");
}

function updateTrack(track) {
  renderTracks();
  if (!state.tracks.some((item) => item.recording || item.playing)) updateTransport();
}

function audioLoopDuration(track) {
  return loopSeconds();
}

function nextBarTime(context) {
  const now = context.currentTime;
  if (state.transportOrigin === null || now < state.transportOrigin) {
    state.transportOrigin = now + 0.07;
    return state.transportOrigin;
  }
  const bar = barSeconds();
  const barsElapsed = Math.floor((now - state.transportOrigin) / bar) + 1;
  return state.transportOrigin + barsElapsed * bar;
}

function stopTrack(track) {
  clearTimeout(track.recordTimeout);
  clearTimeout(track.finishTimeout);
  if (track.source) {
    try { track.source.stop(); } catch (error) { if (error.name !== "InvalidStateError") throw error; }
    track.source.disconnect();
    track.source = null;
  }
  track.playing = false;
  track.firedCycles.clear();
  if (track.recording && track.recorder) {
    if (track.recorder.state !== "inactive") {
      track.discardRecording = true;
      track.recorder.stop();
    } else {
      track.recorder = null;
      track.discardRecording = false;
      track.stream?.getTracks().forEach((mediaTrack) => mediaTrack.stop());
      track.stream = null;
    }
  } else if (track.recording) {
    track.events = [];
  }
  track.recording = false;
  unlockLoopSettingsIfEmpty();
  renderTracks();
}

function startAudioTrack(track, when, context) {
  if (!track.buffer) return;
  const source = context.createBufferSource();
  source.buffer = track.buffer;
  source.loop = true;
  source.loopStart = 0;
  source.loopEnd = Math.min(track.buffer.duration, audioLoopDuration(track));
  const input = buildTrackEffectChain(context, track, context.destination);
  source.connect(input);
  source.start(when);
  track.source = source;
  track.playStartTime = when;
  track.playing = true;
}

function startTrack(track, when, context) {
  if (track.kind === "audio") startAudioTrack(track, when, context);
  else {
    buildTrackEffectChain(context, track, context.destination);
    track.gain.gain.setValueAtTime(track.muted ? 0 : track.volume, when);
    track.playing = true;
    track.playStartTime = when;
    track.firedCycles.clear();
  }
  renderTracks();
}

async function playAll() {
  const playable = state.tracks.filter((track) => !track.recording && (track.buffer || track.events.some((event) => event.type === "on")));
  if (!playable.length) {
    showToast("Record an audio or MIDI loop first, then press play.");
    return;
  }
  const context = await getAudioContext();
  const start = context.currentTime + 0.08;
  state.transportOrigin = start;
  playable.forEach((track) => {
    if (track.source) {
      try { track.source.stop(); } catch (error) { if (error.name !== "InvalidStateError") throw error; }
      track.source.disconnect();
      track.source = null;
    }
    startTrack(track, start, context);
  });
  startSchedulers();
}

function startSchedulers() {
  if (state.scheduler) clearInterval(state.scheduler);
  state.scheduler = setInterval(scheduleMidi, 20);
  updateTransport();
}

function stopAll() {
  state.tracks.forEach((track) => stopTrack(track));
  state.transportOrigin = null;
  if (state.scheduler) clearInterval(state.scheduler);
  state.scheduler = null;
  if (state.metroScheduler) clearInterval(state.metroScheduler);
  state.metroScheduler = null;
  updateTransport();
  if (state.metronomeOn) startMetronome();
}

function instrumentFor(track) {
  return track.instrument === "audio" ? "keys" : track.instrument;
}

function noteName(note) {
  const names = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
  return `${names[note % 12]}${Math.floor(note / 12) - 1}`;
}

function playInstrument(context, instrument, note, velocity, when, duration = 0.28, output = context.destination) {
  const amplitude = Math.max(0.015, Math.min(0.36, velocity * 0.32));
  if (instrument === "drums") {
    const gain = context.createGain();
    gain.gain.setValueAtTime(amplitude, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + (note === 36 ? 0.32 : 0.12));
    gain.connect(output);
    if (note === 36 || note === 35) {
      const oscillator = context.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(150, when);
      oscillator.frequency.exponentialRampToValueAtTime(42, when + 0.2);
      oscillator.connect(gain);
      oscillator.start(when);
      oscillator.stop(when + 0.33);
    } else {
      const length = Math.ceil(context.sampleRate * 0.16);
      const noise = context.createBuffer(1, length, context.sampleRate);
      const data = noise.getChannelData(0);
      for (let index = 0; index < length; index += 1) data[index] = Math.random() * 2 - 1;
      const source = context.createBufferSource();
      const filter = context.createBiquadFilter();
      filter.type = note === 42 || note === 46 ? "highpass" : "lowpass";
      filter.frequency.value = note === 42 || note === 46 ? 7000 : 1800;
      source.buffer = noise;
      source.connect(filter);
      filter.connect(gain);
      source.start(when);
      source.stop(when + 0.16);
    }
    return;
  }
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const filter = context.createBiquadFilter();
  oscillator.type = instrument === "bass" ? "triangle" : instrument === "pad" ? "sawtooth" : "sine";
  oscillator.frequency.value = 440 * Math.pow(2, (note - 69) / 12);
  filter.type = "lowpass";
  filter.frequency.value = instrument === "bass" ? 780 : instrument === "pad" ? 1500 : 4200;
  const attack = instrument === "pad" ? 0.12 : 0.012;
  gain.gain.setValueAtTime(0.001, when);
  gain.gain.linearRampToValueAtTime(amplitude, when + attack);
  gain.gain.setValueAtTime(amplitude, when + Math.max(attack, duration - 0.07));
  gain.gain.exponentialRampToValueAtTime(0.001, when + Math.max(duration, attack + 0.08));
  oscillator.connect(filter);
  filter.connect(gain);
  gain.connect(output);
  oscillator.start(when);
  oscillator.stop(when + Math.max(duration, attack + 0.09));
}

function makeDistortionCurve(amount) {
  const samples = 2048;
  const curve = new Float32Array(samples);
  const drive = Math.max(1, amount * 30 + 1);
  for (let index = 0; index < samples; index += 1) {
    const x = index * 2 / (samples - 1) - 1;
    curve[index] = ((3 + drive) * x * 20 * Math.PI / 180) / (Math.PI + drive * Math.abs(x));
  }
  return curve;
}

function appendParallelEffect(context, input, wetFactory, mix) {
  const dryGain = context.createGain();
  const wetGain = context.createGain();
  const output = context.createGain();
  const wetNode = wetFactory(output);
  const wetAmount = Math.max(0, Math.min(1, mix));
  dryGain.gain.value = 1 - wetAmount;
  wetGain.gain.value = wetAmount;
  input.connect(dryGain);
  dryGain.connect(output);
  input.connect(wetNode);
  wetNode.connect(wetGain);
  wetGain.connect(output);
  return { output, dryGain, wetGain, wetNode };
}

function appendTrackEffect(context, track, input, key) {
  const settings = track.effects[key];
  if (!settings.on) return input;
  if (key === "distortion") {
    const shaper = context.createWaveShaper();
    shaper.curve = makeDistortionCurve(settings.amount);
    shaper.oversample = "4x";
    input.connect(shaper);
    return shaper;
  }
  if (key === "chorus" || key === "flanger") {
    const delay = context.createDelay(0.1);
    const lfo = context.createOscillator();
    const depth = context.createGain();
    const base = key === "chorus" ? 0.018 : 0.004;
    const depthAmount = (key === "chorus" ? 0.004 : 0.002) * settings.depth / 100;
    delay.delayTime.value = base;
    depth.gain.value = depthAmount;
    lfo.frequency.value = settings.rate;
    lfo.connect(depth);
    depth.connect(delay.delayTime);
    lfo.start();
    const stage = appendParallelEffect(context, input, (effectOutput) => delay, settings.mix / 100);
    stage.baseDelay = base;
    stage.depth = depth;
    stage.lfo = lfo;
    stage.type = key;
    return stage.output;
  }
  if (key === "echo") {
    const delay = context.createDelay(2);
    const feedback = context.createGain();
    const stage = appendParallelEffect(context, input, () => delay, settings.mix / 100);
    delay.delayTime.value = settings.time;
    feedback.gain.value = settings.feedback / 100;
    delay.connect(feedback);
    feedback.connect(delay);
    stage.feedback = feedback;
    stage.echoDelay = delay;
    stage.type = key;
    return stage.output;
  }
  return input;
}

function buildTrackEffectChain(context, track, destination) {
  if (!track.gain || track.gain.context !== context) {
    track.gain = context.createGain();
  } else {
    track.gain.disconnect();
  }
  track.gain.gain.value = track.muted ? 0 : track.volume;
  let current = track.gain;
  track.effectNodes = [];
  ["chorus", "distortion", "flanger", "echo"].forEach((key) => {
    if (!track.effects[key].on) return;
    const settings = track.effects[key];
    if (key === "distortion") {
      const node = context.createWaveShaper();
      node.curve = makeDistortionCurve(settings.amount);
      node.oversample = "4x";
      current.connect(node);
      track.effectNodes.push({ type: key, node });
      current = node;
      return;
    }
    if (key === "chorus" || key === "flanger") {
      const delay = context.createDelay(0.1);
      const lfo = context.createOscillator();
      const depth = context.createGain();
      const base = key === "chorus" ? 0.018 : 0.004;
      const depthAmount = (key === "chorus" ? 0.004 : 0.002) * settings.depth / 100;
      delay.delayTime.value = base;
      depth.gain.value = depthAmount;
      lfo.frequency.value = settings.rate;
      lfo.connect(depth);
      depth.connect(delay.delayTime);
      lfo.start();
      const stage = appendParallelEffect(context, current, () => delay, settings.mix / 100);
      track.effectNodes.push({ type: key, node: stage.output, dryGain: stage.dryGain, wetGain: stage.wetGain, delay, depth, lfo });
      current = stage.output;
      return;
    }
    if (key === "echo") {
      const delay = context.createDelay(2);
      const feedback = context.createGain();
      delay.delayTime.value = settings.time;
      feedback.gain.value = settings.feedback / 100;
      const stage = appendParallelEffect(context, current, () => delay, settings.mix / 100);
      delay.connect(feedback);
      feedback.connect(delay);
      track.effectNodes.push({ type: key, node: stage.output, dryGain: stage.dryGain, wetGain: stage.wetGain, delay, feedback });
      current = stage.output;
    }
  });
  current.connect(destination);
  return track.gain;
}

function noteDuration(track, eventIndex) {
  const event = track.events[eventIndex];
  const off = track.events.find((candidate) => candidate.type === "off" && candidate.note === event.note && candidate.time >= event.time);
  return off ? Math.max(0.06, Math.min(2, off.time - event.time)) : 0.24;
}

function scheduleMidi() {
  if (!state.context) return;
  const context = state.context;
  const now = context.currentTime;
  state.tracks.forEach((track) => {
    if (!track.playing || track.kind !== "midi" || !track.events.length || now < track.playStartTime) return;
    const duration = loopSeconds();
    const elapsed = now - track.playStartTime;
    const cycle = Math.floor(elapsed / duration);
    const phase = elapsed - cycle * duration;
    track.events.forEach((event, index) => {
      if (event.type !== "on" || track.firedCycles.get(index) === cycle) return;
      const remaining = event.time - phase;
      if (remaining >= -0.025 && remaining < 0.085) {
        const when = now + Math.max(0, remaining);
        const noteLength = noteDuration(track, index);
        playInstrument(context, instrumentFor(track), event.note, event.velocity, when, noteLength, track.gain || context.destination);
        track.firedCycles.set(index, cycle);
      }
    });
  });
}

async function recordAudio(track) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    showToast("Audio recording needs a modern browser on localhost or HTTPS.");
    return;
  }
  let stream;
  try {
    const context = await getAudioContext();
    const audioConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    if (state.audioInputId) audioConstraints.deviceId = { exact: state.audioInputId };
    stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
    track.stream = stream;
    const mimeType = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm"].find((type) => MediaRecorder.isTypeSupported(type));
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    const chunks = [];
    track.recorder = recorder;
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size) chunks.push(event.data);
    });
    recorder.addEventListener("stop", async () => {
      stream.getTracks().forEach((mediaTrack) => mediaTrack.stop());
      track.stream = null;
      track.recording = false;
      if (track.discardRecording) {
        track.discardRecording = false;
        track.recorder = null;
        unlockLoopSettingsIfEmpty();
        renderTracks();
        showToast("Recording canceled.");
        return;
      }
      if (!chunks.length) {
        unlockLoopSettingsIfEmpty();
        renderTracks();
        showToast("No audio was captured. Check the input and try again.");
        return;
      }
      try {
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        const decoded = await context.decodeAudioData(await blob.arrayBuffer());
        track.buffer = decoded;
        track.events = [];
        track.recorder = null;
        renderTracks();
        showToast(`${track.name} loop captured.`);
      } catch (error) {
        track.recorder = null;
        unlockLoopSettingsIfEmpty();
        renderTracks();
        showToast(`Couldn't decode that recording: ${error.message}`);
      }
    }, { once: true });

    const duration = loopSeconds();
    const startAt = nextBarTime(context);
    track.recording = true;
    lockLoopSettings();
    renderTracks();
    const delay = Math.max(0, (startAt - context.currentTime) * 1000);
    if (delay > 0) showToast(`Get ready — recording starts at the next bar.`);
    track.recordTimeout = setTimeout(() => {
      if (!track.recording) return;
      try {
        recorder.start(100);
        track.finishTimeout = setTimeout(() => {
          if (recorder.state !== "inactive") recorder.stop();
        }, duration * 1000);
      } catch (error) {
        stream.getTracks().forEach((mediaTrack) => mediaTrack.stop());
        track.stream = null;
        track.recording = false;
        track.recorder = null;
        unlockLoopSettingsIfEmpty();
        renderTracks();
        showToast(`Couldn't begin recording: ${error.message}`);
      }
    }, delay);
    if (state.transportOrigin === null) state.transportOrigin = startAt;
    startSchedulers();
  } catch (error) {
    if (stream) stream.getTracks().forEach((mediaTrack) => mediaTrack.stop());
    track.stream = null;
    track.recording = false;
    unlockLoopSettingsIfEmpty();
    renderTracks();
    const message = error.name === "NotAllowedError"
      ? "Microphone access was denied. Allow it in your browser settings to record."
      : error.name === "NotFoundError" || error.name === "OverconstrainedError"
        ? "The selected audio input isn't available. Choose another input and try again."
        : error.name === "NotReadableError"
          ? "The selected audio input couldn't be opened. Close other apps using it and try again."
          : `Couldn't start audio recording: ${error.message}`;
    showToast(message);
  }
}

async function connectMidi() {
  if (!navigator.requestMIDIAccess) {
    showToast("MIDI input needs a browser with Web MIDI support, such as Chrome or Edge.");
    return;
  }
  try {
    state.midiAccess = await navigator.requestMIDIAccess();
    state.midiAccess.onstatechange = bindMidiInputs;
    bindMidiInputs();
    const inputs = [...state.midiAccess.inputs.values()];
    if (!inputs.length) {
      $("#midi-label").textContent = "MIDI ready";
      showToast("MIDI is ready. Connect a controller and it will appear here.");
    } else {
      showToast(`Connected to ${inputs.map((input) => input.name).join(", ")}.`);
    }
  } catch (error) {
    showToast(error.name === "NotAllowedError" ? "MIDI access was denied. Allow it in your browser settings." : `Couldn't connect MIDI: ${error.message}`);
  }
}

function bindMidiInputs() {
  if (!state.midiAccess) return;
  state.midiInputs.forEach((input) => { input.onmidimessage = null; });
  state.midiInputs.clear();
  state.midiAccess.inputs.forEach((input) => {
    input.onmidimessage = onMidiMessage;
    state.midiInputs.add(input);
  });
  $("#midi-label").textContent = state.midiInputs.size ? `MIDI connected · ${state.midiInputs.size}` : "Connect MIDI";
}

function onMidiMessage(message) {
  const [status, note, rawVelocity] = message.data;
  const command = status & 0xf0;
  const velocity = rawVelocity / 127;
  const isOn = command === 0x90 && rawVelocity > 0;
  const isOff = command === 0x80 || (command === 0x90 && rawVelocity === 0);
  if (!isOn && !isOff) return;
  const track = state.tracks.find((item) => item.kind === "midi" && item.recording);
  if (track) {
    const eventTime = (message.receivedTime - track.recordingStartClock) / 1000;
    if (eventTime >= 0 && eventTime < track.recordingDuration) {
      track.events.push({ type: isOn ? "on" : "off", time: eventTime, note, velocity });
      track.events.sort((a, b) => a.time - b.time);
      renderTracks();
    }
  }
  if (isOn && track) {
    buildTrackEffectChain(state.context, track, state.context.destination);
    track.gain.gain.setTargetAtTime(track.muted ? 0 : track.volume, state.context.currentTime, 0.015);
    playInstrument(state.context, instrumentFor(track), note, velocity, state.context.currentTime, 0.18, track.gain);
  }
}

async function recordMidi(track) {
  if (!state.midiAccess) {
    await connectMidi();
    if (!state.midiAccess) return;
  }
  if (!state.midiInputs.size) {
    showToast("Connect a MIDI controller, then press record on this track.");
    return;
  }
  try {
    const context = await getAudioContext();
    const duration = loopSeconds();
    const startAt = nextBarTime(context);
    track.events = [];
    track.recording = true;
    lockLoopSettings();
    track.recordingDuration = duration;
    track.recordingStartClock = performance.now() + Math.max(0, startAt - context.currentTime) * 1000;
    renderTracks();
    track.recordTimeout = setTimeout(() => {
      if (!track.recording) return;
      track.recording = false;
      renderTracks();
      if (track.events.some((event) => event.type === "on")) showToast(`${track.name} MIDI loop captured.`);
      else {
        unlockLoopSettingsIfEmpty();
        showToast("No MIDI notes came in. Check that your controller is connected.");
      }
    }, Math.max(0, (startAt - context.currentTime) * 1000) + duration * 1000);
    if (state.transportOrigin === null) state.transportOrigin = startAt;
    startSchedulers();
    showToast("MIDI recording is armed for the next bar.");
  } catch (error) {
    track.recording = false;
    renderTracks();
    showToast(`Couldn't start MIDI recording: ${error.message}`);
  }
}

function startMetronome() {
  if (state.metroScheduler) clearInterval(state.metroScheduler);
  state.metroScheduler = null;
  if (!state.metronomeOn) return;
  getAudioContext().then((context) => {
    const origin = state.transportOrigin ?? context.currentTime;
    const beatDuration = 60 / Number(tempoInput.value);
    state.nextBeat = Math.max(0, Math.ceil((context.currentTime - origin) / beatDuration));
    state.metroScheduler = setInterval(() => {
      const beatLength = 60 / Number(tempoInput.value);
      const transportStart = state.transportOrigin ?? context.currentTime;
      while (transportStart + state.nextBeat * beatLength < context.currentTime + 0.09) {
        const beatTime = transportStart + state.nextBeat * beatLength;
        if (beatTime >= context.currentTime) {
          const oscillator = context.createOscillator();
          const gain = context.createGain();
          oscillator.frequency.value = state.nextBeat % 4 === 0 ? 1150 : 780;
          gain.gain.setValueAtTime(0.08, beatTime);
          gain.gain.exponentialRampToValueAtTime(0.001, beatTime + 0.04);
          oscillator.connect(gain);
          gain.connect(context.destination);
          oscillator.start(beatTime);
          oscillator.stop(beatTime + 0.05);
        }
        state.nextBeat += 1;
      }
    }, 25);
  }).catch((error) => showToast(`Couldn't start metronome: ${error.message}`));
}

function restartTrack(track) {
  if (track.source) {
    try { track.source.stop(); } catch (error) { if (error.name !== "InvalidStateError") throw error; }
    track.source.disconnect();
    track.source = null;
  }
  track.playing = false;
  getAudioContext().then((context) => {
    const start = nextBarTime(context);
    startTrack(track, start, context);
    startSchedulers();
  }).catch((error) => showToast(`Couldn't restart track: ${error.message}`));
}

function setTrackPlaying(track) {
  if (track.playing) {
    stopTrack(track);
    return;
  }
  getAudioContext().then((context) => {
    const start = nextBarTime(context);
    startTrack(track, start, context);
    startSchedulers();
  }).catch((error) => showToast(`Couldn't play track: ${error.message}`));
}

function toggleMute(track) {
  track.muted = !track.muted;
  if (track.gain) track.gain.gain.setTargetAtTime(track.muted ? 0 : track.volume, state.context.currentTime, 0.015);
  renderTracks();
}

function durationForMidiEvent(track, index) {
  return noteDuration(track, index);
}

async function exportMix() {
  const tracks = state.tracks.filter((track) => track.buffer || track.events.some((event) => event.type === "on"));
  if (!tracks.length) {
    showToast("Add a recorded loop before exporting your mix.");
    return;
  }
  const seconds = loopSeconds();
  const sampleRate = 44100;
  const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineContext) {
    showToast("Mix export isn't supported in this browser.");
    return;
  }
  const context = new OfflineContext(2, Math.ceil(seconds * sampleRate), sampleRate);
  tracks.forEach((track) => {
    if (track.muted) return;
    const input = context.createGain();
    input.gain.value = track.volume;
    let current = input;
    ["chorus", "distortion", "flanger", "echo"].forEach((key) => {
      if (!track.effects[key].on) return;
      const settings = track.effects[key];
      if (key === "distortion") {
        const shaper = context.createWaveShaper();
        shaper.curve = makeDistortionCurve(settings.amount);
        shaper.oversample = "4x";
        current.connect(shaper);
        current = shaper;
      } else if (key === "chorus" || key === "flanger") {
        const delay = context.createDelay(0.1);
        const lfo = context.createOscillator();
        const depth = context.createGain();
        const base = key === "chorus" ? 0.018 : 0.004;
        delay.delayTime.value = base;
        depth.gain.value = (key === "chorus" ? 0.004 : 0.002) * settings.depth / 100;
        lfo.frequency.value = settings.rate;
        lfo.connect(depth);
        depth.connect(delay.delayTime);
        lfo.start();
        const stage = appendParallelEffect(context, current, () => delay, settings.mix / 100);
        current = stage.output;
      } else if (key === "echo") {
        const delay = context.createDelay(2);
        const feedback = context.createGain();
        delay.delayTime.value = settings.time;
        feedback.gain.value = settings.feedback / 100;
        const stage = appendParallelEffect(context, current, () => delay, settings.mix / 100);
        delay.connect(feedback);
        feedback.connect(delay);
        current = stage.output;
      }
    });
    current.connect(context.destination);
    if (track.buffer) {
      const source = context.createBufferSource();
      source.buffer = track.buffer;
      source.loop = true;
      source.loopEnd = Math.min(track.buffer.duration, seconds);
      source.connect(input);
      source.start(0);
    } else {
      track.events.forEach((event, index) => {
        if (event.type !== "on") return;
        const duration = durationForMidiEvent(track, index);
        playInstrument(context, instrumentFor(track), event.note, event.velocity, event.time, duration, input);
      });
    }
  });
  try {
    showToast("Rendering your mix…");
    const rendered = await context.startRendering();
    const wav = audioBufferToWav(rendered);
    const url = URL.createObjectURL(wav);
    const link = document.createElement("a");
    link.href = url;
    link.download = "looproom-mix.wav";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast("Mix exported as a WAV file.");
  } catch (error) {
    showToast(`Couldn't export the mix: ${error.message}`);
  }
}

function audioBufferToWav(buffer) {
  const channels = buffer.numberOfChannels;
  const sampleCount = buffer.length * channels;
  const bytes = new ArrayBuffer(44 + sampleCount * 2);
  const view = new DataView(bytes);
  const writeString = (offset, string) => [...string].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  writeString(0, "RIFF");
  view.setUint32(4, 36 + sampleCount * 2, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, sampleCount * 2, true);
  let offset = 44;
  for (let frame = 0; frame < buffer.length; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const sample = Math.max(-1, Math.min(1, buffer.getChannelData(channel)[frame]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([bytes], { type: "audio/wav" });
}

$("#add-track").addEventListener("click", () => trackDialog.showModal());
$$(".track-choice").forEach((button) => button.addEventListener("click", () => {
  addTrack(button.dataset.kind);
  trackDialog.close();
}));
$("#help-button").addEventListener("click", () => helpDialog.showModal());
$("#audio-input-open").addEventListener("click", () => {
  audioInputDialog.showModal();
  refreshAudioInputs();
});
$("#scan-audio-inputs").addEventListener("click", () => refreshAudioInputs({ requestPermission: true, notify: true }));
$("#audio-input-select").addEventListener("change", (event) => {
  state.audioInputId = event.currentTarget.value;
  updateAudioInputLabel();
  const selected = state.audioInputs.find((device) => device.deviceId === state.audioInputId);
  $("#audio-input-status").textContent = selected
    ? `New audio tracks will record from ${selected.label || "the selected USB input"}.`
    : "New audio tracks will use the system default input.";
});
if (navigator.mediaDevices?.addEventListener) {
  navigator.mediaDevices.addEventListener("devicechange", () => {
    if (audioInputDialog.open) refreshAudioInputs();
  });
}
$("#midi-connect").addEventListener("click", connectMidi);
$("#play-all").addEventListener("click", () => playAll().catch((error) => showToast(`Couldn't start playback: ${error.message}`)));
$("#stop-all").addEventListener("click", stopAll);
$("#save-session").addEventListener("click", () => exportMix().catch((error) => showToast(`Couldn't export the mix: ${error.message}`)));
function setTempo(value) {
  if (state.lockedTempo !== null) {
    showToast("Tempo is locked to keep recorded loops in sync. Clear all tracks to change it.");
    tempoInput.value = state.lockedTempo;
    return;
  }
  tempoInput.value = Math.max(40, Math.min(220, Number(value) || 92));
  renderTracks();
}
$("#tempo-down").addEventListener("click", () => setTempo(Number(tempoInput.value) - 1));
$("#tempo-up").addEventListener("click", () => setTempo(Number(tempoInput.value) + 1));
tempoInput.addEventListener("change", () => {
  setTempo(tempoInput.value);
});
loopBars.addEventListener("change", () => {
  if (state.lockedBars !== null) {
    showToast("Loop length is locked to keep recorded tracks together. Clear all tracks to change it.");
    loopBars.value = state.lockedBars;
    return;
  }
  renderTracks();
});
$("#metronome-toggle").addEventListener("click", (event) => {
  state.metronomeOn = !state.metronomeOn;
  event.currentTarget.setAttribute("aria-pressed", String(state.metronomeOn));
  startMetronome();
});
$(".project-edit").addEventListener("click", () => {
  const name = prompt("Name this session", $(".project-name span:nth-child(2)").textContent);
  if (name?.trim()) $(".project-name span:nth-child(2)").textContent = name.trim();
});

trackList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const track = getTrack(button.closest(".track-card").dataset.id);
  if (!track) return;
  const action = button.dataset.action;
  if (action === "effects") {
    const panel = button.closest(".track-card").querySelector(".effects-panel");
    panel.hidden = !panel.hidden;
    button.setAttribute("aria-expanded", String(!panel.hidden));
  } else if (action === "effects-close") {
    const card = button.closest(".track-card");
    card.querySelector(".effects-panel").hidden = true;
    card.querySelector("[data-action='effects']").setAttribute("aria-expanded", "false");
  } else if (action === "record") {
    if (track.recording) {
      stopTrack(track);
      return;
    }
    if (track.kind === "audio") recordAudio(track);
    else recordMidi(track);
  } else if (action === "play") {
    setTrackPlaying(track);
  } else if (action === "stop") {
    stopTrack(track);
  } else if (action === "restart") {
    restartTrack(track);
  } else if (action === "mute") {
    toggleMute(track);
  } else if (action === "delete") {
    stopTrack(track);
    state.tracks = state.tracks.filter((item) => item.id !== track.id);
    unlockLoopSettingsIfEmpty();
    renderTracks();
  }
});

trackList.addEventListener("input", (event) => {
  const card = event.target.closest(".track-card");
  if (!card) return;
  const track = getTrack(card.dataset.id);
  if (!track) return;
  if (event.target.dataset.effect) {
    const key = event.target.dataset.effect;
    const control = event.target.dataset.effectControl;
    if (control !== "on") {
      track.effects[key][control] = Number(event.target.value);
      const valueLabel = event.target.nextElementSibling;
      if (valueLabel) {
        const unit = key === "echo" && control === "time" ? "s"
          : key === "chorus" && control === "rate" ? "Hz"
          : key === "flanger" && control === "rate" ? "Hz"
          : "%";
        valueLabel.textContent = `${event.target.value}${unit}`;
      }
      if (state.context && track.gain) buildTrackEffectChain(state.context, track, state.context.destination);
    }
  } else if (event.target.matches(".track-name")) {
    track.name = event.target.value;
    event.target.closest(".track-card").querySelector(".delete-track").setAttribute("aria-label", `Delete ${track.name || "track"}`);
  } else if (event.target.matches(".volume-slider")) {
    track.volume = Number(event.target.value);
    if (track.gain) track.gain.gain.setTargetAtTime(track.muted ? 0 : track.volume, state.context.currentTime, 0.015);
  }
});

trackList.addEventListener("change", (event) => {
  const card = event.target.closest(".track-card");
  if (!card) return;
  const track = getTrack(card.dataset.id);
  if (!track) return;
  if (event.target.dataset.effect) {
    const key = event.target.dataset.effect;
    const control = event.target.dataset.effectControl;
    if (control === "on") {
      track.effects[key].on = event.target.checked;
      if (state.context) buildTrackEffectChain(state.context, track, state.context.destination);
      card.querySelector("[data-action='effects']").classList.toggle("has-effects", Object.values(track.effects).some((effect) => effect.on));
    }
  } else if (event.target.matches(".instrument-select")) track.instrument = event.target.value;
  if (event.target.matches(".track-name")) {
    track.name = track.name.trim() || `Track ${track.id}`;
    renderTracks();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.target.matches("input, select, textarea") || trackDialog.open || helpDialog.open) return;
  if (event.code === "Space") {
    event.preventDefault();
    if (state.tracks.some((track) => track.playing)) stopAll();
    else playAll().catch((error) => showToast(`Couldn't start playback: ${error.message}`));
  } else if (event.key.toLowerCase() === "a") {
    trackDialog.showModal();
  }
});

renderTracks();
