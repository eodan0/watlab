import { createWavFromPcmChunks, createWavSegment } from "./audio-utils.js";

const audioEditor = document.getElementById("audio-editor");
const uploadForm = document.getElementById("upload-form");
const audioFileInput = document.getElementById("audio-file");
const trackTitleInput = document.getElementById("track-title");
const trackContextInput = document.getElementById("track-context");
const uploadButton = uploadForm.querySelector('button[type="submit"]');
const uploadHelp = document.getElementById("upload-help");
const trackList = document.getElementById("track-list");
const emptyState = document.getElementById("empty-state");
const searchInput = document.getElementById("search-input");
const audioPlayer = document.getElementById("audio-player");
const nowPlayingTitle = document.getElementById("now-playing-title");
const nowPlayingArtist = document.getElementById("now-playing-artist");
const playerStatus = document.getElementById("player-status");
const editorTrack = document.getElementById("editor-track");
const editorFileInput = document.getElementById("editor-file");
const editorPreview = document.getElementById("editor-preview");
const editorStatus = document.getElementById("editor-status");
const editorTitle = document.getElementById("editor-title");
const trimStart = document.getElementById("trim-start");
const trimEnd = document.getElementById("trim-end");
const splitPoint = document.getElementById("split-point");
const editorVolume = document.getElementById("editor-volume");
const volumeValue = document.getElementById("volume-value");
const fadeInInput = document.getElementById("fade-in");
const fadeOutInput = document.getElementById("fade-out");
const recordStartButton = document.getElementById("record-start");
const recordStopButton = document.getElementById("record-stop");
const recordStatus = document.getElementById("record-status");
const saveCutButton = document.getElementById("save-cut");
const saveSplitButton = document.getElementById("save-split");
const downloadCutButton = document.getElementById("download-cut");

const databaseName = "minhas-musicas";
const trackStoreName = "tracks";
const maxTrackSize = 50 * 1024 * 1024;
const maxLibrarySize = 500 * 1024 * 1024;
const tracks = new Map();
let databasePromise;
let currentTrack = null;
let suggestedTitle = "";
let editorBuffer = null;
let editorFile = null;
let editorObjectUrl = null;
let editorLoadSequence = 0;
let activeRecording = null;
let recordingTimer = null;

function openLibraryDatabase() {
  if (!("indexedDB" in window)) {
    return Promise.reject(new Error("Este navegador não oferece armazenamento local de áudio."));
  }
  if (databasePromise) {
    return databasePromise;
  }

  databasePromise = new Promise((resolve, reject) => {
    const request = window.indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(trackStoreName)) {
        request.result.createObjectStore(trackStoreName, { keyPath: "id", autoIncrement: true });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Feche outras abas do site e tente novamente."));
  }).catch((error) => {
    databasePromise = null;
    throw error;
  });

  return databasePromise;
}

async function readStoredTracks() {
  const database = await openLibraryDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(trackStoreName, "readonly");
    const request = transaction.objectStore(trackStoreName).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    transaction.onabort = () => reject(transaction.error || new Error("Não foi possível ler a biblioteca."));
  });
}

async function addStoredTrack(track) {
  const database = await openLibraryDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(trackStoreName, "readwrite");
    const store = transaction.objectStore(trackStoreName);
    const existingRequest = store.getAll();
    let trackId;
    let failure;

    existingRequest.onsuccess = () => {
      const currentSize = existingRequest.result.reduce(
        (total, existingTrack) => total + (existingTrack.sizeBytes || existingTrack.file?.size || 0),
        0,
      );
      if (currentSize + track.sizeBytes > maxLibrarySize) {
        failure = new Error("A biblioteca local atingiu o limite de 500 MB.");
        transaction.abort();
        return;
      }

      const addRequest = store.add(track);
      addRequest.onsuccess = () => {
        trackId = addRequest.result;
      };
      addRequest.onerror = () => {
        failure = addRequest.error;
      };
    };
    existingRequest.onerror = () => {
      failure = existingRequest.error;
    };
    transaction.oncomplete = () => resolve(trackId);
    transaction.onabort = () => reject(failure || transaction.error || new Error("Não foi possível salvar a faixa."));
    transaction.onerror = () => {
      failure ||= transaction.error;
    };
  });
}

async function removeStoredTrack(id) {
  const database = await openLibraryDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(trackStoreName, "readwrite");
    transaction.objectStore(trackStoreName).delete(id);
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error || new Error("Não foi possível excluir a faixa."));
    transaction.onerror = () => {
      if (transaction.error) {
        reject(transaction.error);
      }
    };
  });
}

function audioMimeType(filename, declaredType = "") {
  if (declaredType.startsWith("audio/")) {
    return declaredType.split(";")[0].toLowerCase();
  }
  const extension = filename.split(".").pop()?.toLowerCase();
  const types = {
    aac: "audio/aac",
    flac: "audio/flac",
    m4a: "audio/mp4",
    mp3: "audio/mpeg",
    oga: "audio/ogg",
    ogg: "audio/ogg",
    wav: "audio/wav",
    webm: "audio/webm",
  };
  return types[extension] || "";
}

function displayError(error) {
  return error.name === "QuotaExceededError"
    ? "O navegador ficou sem espaço. Apague algumas faixas ou libere espaço no dispositivo."
    : error.message || "Não foi possível concluir a operação.";
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) {
    return "—";
  }
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.floor(seconds % 60);
  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}

function updatePlayButtons() {
  for (const track of tracks.values()) {
    const isPlaying = String(track.id) === String(currentTrack?.id) && !audioPlayer.paused;
    track.playButton.textContent = isPlaying ? "Ⅱ" : "▶";
    track.playButton.setAttribute(
      "aria-label",
      `${isPlaying ? "Pausar" : "Reproduzir"} ${track.title}`,
    );
    track.row.classList.toggle("is-playing", String(track.id) === String(currentTrack?.id));
  }
}

function playTrack(track) {
  if (String(track.id) === String(currentTrack?.id) && !audioPlayer.paused) {
    audioPlayer.pause();
    return;
  }

  currentTrack = track;
  audioPlayer.src = track.url;
  audioPlayer.load();
  nowPlayingTitle.textContent = track.title;
  nowPlayingArtist.textContent = track.context || track.filename;
  playerStatus.textContent = "";
  updatePlayButtons();
  audioPlayer.play().catch(() => {
    playerStatus.textContent = "Não foi possível reproduzir este arquivo de áudio.";
    updatePlayButtons();
  });
}

function createTrackRow(track, index) {
  const row = document.createElement("li");
  row.className = "track-row";

  const number = document.createElement("span");
  number.className = "track-number";
  number.textContent = String(index + 1);

  const main = document.createElement("div");
  main.className = "track-main";
  const playButton = document.createElement("button");
  playButton.className = "track-play";
  playButton.type = "button";
  playButton.textContent = "▶";
  playButton.setAttribute("aria-label", `Reproduzir ${track.title}`);
  playButton.addEventListener("click", () => playTrack(track));

  const info = document.createElement("div");
  info.className = "track-info";
  const title = document.createElement("p");
  title.className = "track-title";
  title.textContent = track.title;
  const filename = document.createElement("p");
  filename.className = "track-filename";
  filename.textContent = track.filename;
  info.append(title, filename);
  main.append(playButton, info);

  const context = document.createElement("p");
  context.className = "track-context";
  context.textContent = track.context || "Sem contexto adicionado.";
  const duration = document.createElement("span");
  duration.className = "track-duration";
  duration.textContent = "—";

  const actions = document.createElement("div");
  actions.className = "track-actions";
  const editButton = document.createElement("button");
  editButton.type = "button";
  editButton.textContent = "Editar";
  editButton.setAttribute("aria-label", `Editar ${track.title}`);
  editButton.addEventListener("click", () => {
    editorTrack.value = String(track.id);
    void loadSavedTrackIntoEditor(track);
    audioEditor.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.textContent = "Excluir";
  deleteButton.setAttribute("aria-label", `Excluir ${track.title}`);
  deleteButton.addEventListener("click", () => {
    void deleteTrack(track);
  });
  actions.append(editButton, deleteButton);

  track.row = row;
  track.playButton = playButton;
  track.durationElement = duration;
  row.append(number, main, context, duration, actions);
  trackList.append(row);
}

function filterTracks() {
  const query = searchInput.value.trim().toLocaleLowerCase("pt-BR");
  let visibleTracks = 0;
  for (const track of tracks.values()) {
    const searchableText = `${track.title} ${track.filename} ${track.context}`
      .toLocaleLowerCase("pt-BR");
    track.row.hidden = !searchableText.includes(query);
    if (!track.row.hidden) {
      visibleTracks += 1;
    }
  }

  emptyState.hidden = tracks.size > 0 && visibleTracks > 0;
  if (tracks.size > 0 && visibleTracks === 0) {
    emptyState.querySelector("h2").textContent = "Nenhuma faixa encontrada";
    emptyState.querySelector("p").textContent = "Tente buscar por outro nome ou contexto.";
  } else {
    emptyState.querySelector("h2").textContent = "Nenhuma música por aqui ainda";
    emptyState.querySelector("p").textContent = "Adicione uma faixa e conte a história por trás dela.";
  }
}

function populateEditorTrackOptions() {
  const selectedId = editorTrack.value;
  editorTrack.replaceChildren(new Option("Selecione uma faixa salva", ""));
  for (const track of tracks.values()) {
    editorTrack.add(new Option(track.title, String(track.id)));
  }
  if (tracks.has(selectedId)) {
    editorTrack.value = selectedId;
  }
}

async function refreshTracks() {
  const storedTracks = await readStoredTracks();
  storedTracks.sort((left, right) => (
    (right.createdAt || 0) - (left.createdAt || 0)
    || Number(right.id) - Number(left.id)
  ));

  const previousTracks = new Map(tracks);
  const refreshedTracks = new Map();
  trackList.replaceChildren();
  for (const [index, storedTrack] of storedTracks.entries()) {
    if (!(storedTrack.file instanceof Blob)) {
      throw new Error("Uma faixa salva está corrompida e não pode ser carregada.");
    }
    const filename = storedTrack.filename || "audio";
    const mimeType = audioMimeType(filename, storedTrack.mimeType || storedTrack.file.type);
    if (!mimeType) {
      throw new Error(`O formato da faixa "${filename}" não é reconhecido.`);
    }
    const file = new File([storedTrack.file], filename, { type: mimeType });
    const key = String(storedTrack.id);
    const track = previousTracks.get(key) || {};
    Object.assign(track, storedTrack, {
      file,
      filename,
      mimeType,
      url: track.url || URL.createObjectURL(file),
    });
    refreshedTracks.set(key, track);
    createTrackRow(track, index);
  }

  for (const [key, track] of previousTracks) {
    if (!refreshedTracks.has(key)) {
      if (String(currentTrack?.id) === key) {
        audioPlayer.pause();
        audioPlayer.removeAttribute("src");
        audioPlayer.load();
        currentTrack = null;
      }
      URL.revokeObjectURL(track.url);
    }
  }

  tracks.clear();
  for (const [key, track] of refreshedTracks) {
    tracks.set(key, track);
  }
  populateEditorTrackOptions();
  filterTracks();
  updatePlayButtons();
}

async function saveToLibrary(file, title, context = "") {
  if (!file || file.size === 0) {
    throw new Error("O arquivo de áudio está vazio.");
  }
  if (file.size > maxTrackSize) {
    throw new Error("Cada faixa pode ter no máximo 50 MB.");
  }
  const mimeType = audioMimeType(file.name || "audio.wav", file.type);
  if (!mimeType) {
    throw new Error("Escolha um arquivo de áudio compatível.");
  }

  const filename = file.name || `${title}.wav`;
  return addStoredTrack({
    file,
    title: title.trim(),
    filename,
    context: context.trim(),
    mimeType,
    sizeBytes: file.size,
    createdAt: Date.now(),
  });
}

async function deleteTrack(track) {
  if (!window.confirm(`Excluir "${track.title}" deste navegador?`)) {
    return;
  }
  try {
    await removeStoredTrack(track.id);
    await refreshTracks();
    playerStatus.textContent = `${track.title} foi excluída deste navegador.`;
  } catch (error) {
    playerStatus.textContent = displayError(error);
  }
}

audioFileInput.addEventListener("change", () => {
  const file = audioFileInput.files[0];
  if (file && (!trackTitleInput.value.trim() || trackTitleInput.value === suggestedTitle)) {
    suggestedTitle = file.name.replace(/\.[^/.]+$/, "");
    trackTitleInput.value = suggestedTitle;
  }
});

trackTitleInput.addEventListener("input", () => trackTitleInput.setCustomValidity(""));
searchInput.addEventListener("input", filterTracks);

uploadForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = audioFileInput.files[0];
  const title = trackTitleInput.value.trim();
  if (!file || !title) {
    return;
  }

  uploadButton.disabled = true;
  uploadHelp.textContent = "Salvando a faixa neste navegador...";
  try {
    await saveToLibrary(file, title, trackContextInput.value);
    await refreshTracks();
    uploadForm.reset();
    suggestedTitle = "";
    searchInput.value = "";
    filterTracks();
    uploadHelp.textContent = "Faixa salva neste navegador. O acesso entre dispositivos não é sincronizado.";
  } catch (error) {
    uploadHelp.textContent = displayError(error);
  } finally {
    uploadButton.disabled = false;
  }
});

function setEditorStatus(message) {
  editorStatus.textContent = message;
}

function setEditorControlsEnabled(enabled) {
  for (const control of [
    trimStart,
    trimEnd,
    splitPoint,
    editorVolume,
    fadeInInput,
    fadeOutInput,
    editorTitle,
    saveCutButton,
    saveSplitButton,
    downloadCutButton,
  ]) {
    control.disabled = !enabled;
  }
}

function updateEditorControls() {
  const ready = Boolean(editorBuffer);
  const duration = editorBuffer?.duration || 0;
  const start = Number(trimStart.value);
  const end = Number(trimEnd.value);
  const split = Number(splitPoint.value);
  const validRange = ready && start >= 0 && start < end && end <= duration;
  const validSplit = validRange && split > start && split < end;

  saveCutButton.disabled = !validRange;
  downloadCutButton.disabled = !validRange;
  saveSplitButton.disabled = !validSplit;
  volumeValue.value = `${editorVolume.value}%`;
  volumeValue.textContent = `${editorVolume.value}%`;
}

function clearEditorPreview() {
  editorPreview.pause();
  editorPreview.removeAttribute("src");
  editorPreview.load();
  if (editorObjectUrl) {
    URL.revokeObjectURL(editorObjectUrl);
    editorObjectUrl = null;
  }
  editorBuffer = null;
  editorFile = null;
  setEditorControlsEnabled(false);
  updateEditorControls();
}

async function loadEditorFile(file, title = "") {
  const sequence = ++editorLoadSequence;
  const mimeType = file ? audioMimeType(file.name, file.type) : "";
  if (!file || !mimeType) {
    setEditorStatus("Escolha um arquivo de áudio compatível.");
    return false;
  }
  if (file.size > maxTrackSize) {
    setEditorStatus("O arquivo deve ter no máximo 50 MB.");
    return false;
  }

  clearEditorPreview();
  setEditorStatus("Carregando o áudio para edição...");
  try {
    const AudioContextType = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextType) {
      throw new Error("Este navegador não oferece suporte à edição de áudio.");
    }
    const context = new AudioContextType();
    let buffer;
    try {
      buffer = await context.decodeAudioData(await file.arrayBuffer());
    } finally {
      await context.close();
    }
    if (sequence !== editorLoadSequence) {
      return false;
    }
    if (buffer.duration > 600) {
      throw new Error("A edição aceita faixas de até 10 minutos para manter o uso de memória seguro.");
    }

    editorFile = new File([file], file.name || "audio", { type: mimeType });
    editorBuffer = buffer;
    editorObjectUrl = URL.createObjectURL(editorFile);
    editorPreview.src = editorObjectUrl;
    editorPreview.load();
    trimStart.value = "0";
    trimEnd.value = String(buffer.duration);
    trimStart.max = String(buffer.duration);
    trimEnd.max = String(buffer.duration);
    splitPoint.value = (buffer.duration / 2).toFixed(2);
    splitPoint.max = buffer.duration.toFixed(2);
    fadeInInput.max = Math.min(10, buffer.duration).toFixed(1);
    fadeOutInput.max = Math.min(10, buffer.duration).toFixed(1);
    editorTitle.value = title || editorFile.name.replace(/\.[^/.]+$/, "");
    setEditorControlsEnabled(true);
    updateEditorControls();
    setEditorStatus(`Áudio carregado (${formatDuration(buffer.duration)}).`);
    return true;
  } catch (error) {
    if (sequence === editorLoadSequence) {
      clearEditorPreview();
      const message = error.name === "EncodingError"
        ? "Não foi possível decodificar. Tente WAV, MP3 ou M4A."
        : displayError(error);
      setEditorStatus(message);
    }
    return false;
  }
}

async function loadSavedTrackIntoEditor(track) {
  editorTrack.value = String(track.id);
  const file = new File([track.file], track.filename, { type: track.mimeType });
  await loadEditorFile(file, track.title);
}

editorTrack.addEventListener("change", () => {
  const track = tracks.get(editorTrack.value);
  if (track) {
    void loadSavedTrackIntoEditor(track);
  }
});

editorFileInput.addEventListener("change", () => {
  const file = editorFileInput.files[0];
  if (file) {
    editorTrack.value = "";
    void loadEditorFile(file);
  }
});

for (const input of [
  trimStart,
  trimEnd,
  splitPoint,
  editorVolume,
  fadeInInput,
  fadeOutInput,
]) {
  input.addEventListener("input", updateEditorControls);
}

function audioFilename(title) {
  const safeTitle = title.replace(/[\\/:*?"<>|]/g, "-").trim().slice(0, 100);
  return `${safeTitle || "audio-editado"}.wav`;
}

async function saveEditorSegment(start, end, title) {
  const blob = createWavSegment(editorBuffer, start, end, {
    volume: Number(editorVolume.value),
    fadeIn: Number(fadeInInput.value),
    fadeOut: Number(fadeOutInput.value),
  });
  if (blob.size > maxTrackSize) {
    throw new Error("O trecho exportado ultrapassa o limite local de 50 MB.");
  }
  const filename = audioFilename(title);
  const file = new File([blob], filename, { type: "audio/wav" });
  await saveToLibrary(file, title, `Editado de ${editorFile.name}`);
}

saveCutButton.addEventListener("click", async () => {
  const title = editorTitle.value.trim();
  if (!title) {
    setEditorStatus("Digite um nome para a faixa editada.");
    editorTitle.focus();
    return;
  }
  saveCutButton.disabled = true;
  setEditorStatus("Renderizando e salvando o corte neste navegador...");
  try {
    await saveEditorSegment(Number(trimStart.value), Number(trimEnd.value), title);
    await refreshTracks();
    setEditorStatus("O corte WAV foi salvo neste navegador.");
  } catch (error) {
    setEditorStatus(displayError(error));
  } finally {
    updateEditorControls();
  }
});

saveSplitButton.addEventListener("click", async () => {
  const title = editorTitle.value.trim();
  const split = Number(splitPoint.value);
  if (!title || !(split > Number(trimStart.value) && split < Number(trimEnd.value))) {
    setEditorStatus("Digite um nome e escolha um ponto de divisão dentro do trecho.");
    return;
  }
  saveSplitButton.disabled = true;
  setEditorStatus("Criando a primeira parte...");
  try {
    await saveEditorSegment(Number(trimStart.value), split, `${title} (parte 1)`.slice(0, 100));
    setEditorStatus("Primeira parte salva. Salvando a segunda...");
    await saveEditorSegment(split, Number(trimEnd.value), `${title} (parte 2)`.slice(0, 100));
    await refreshTracks();
    setEditorStatus("As duas partes foram salvas neste navegador.");
  } catch (error) {
    setEditorStatus(`A divisão não foi concluída: ${displayError(error)}`);
    await refreshTracks();
  } finally {
    updateEditorControls();
  }
});

downloadCutButton.addEventListener("click", () => {
  try {
    const blob = createWavSegment(editorBuffer, Number(trimStart.value), Number(trimEnd.value), {
      volume: Number(editorVolume.value),
      fadeIn: Number(fadeInInput.value),
      fadeOut: Number(fadeOutInput.value),
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = audioFilename(editorTitle.value);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setEditorStatus("O corte WAV foi preparado para baixar.");
  } catch (error) {
    setEditorStatus(displayError(error));
  }
});

function stopRecording(discard = false) {
  const recording = activeRecording;
  if (!recording) {
    return;
  }

  activeRecording = null;
  clearTimeout(recordingTimer);
  recording.processor.onaudioprocess = null;
  recording.source.disconnect();
  recording.processor.disconnect();
  recording.silentGain.disconnect();
  recording.stream.getTracks().forEach((track) => track.stop());
  recordStopButton.disabled = true;
  recordStartButton.disabled = false;

  if (discard) {
    void recording.context.close();
    return;
  }

  try {
    const blob = createWavFromPcmChunks(
      recording.chunks,
      recording.channelCount,
      recording.sampleRate,
    );
    const filename = `gravacao-${Date.now()}.wav`;
    const file = new File([blob], filename, { type: "audio/wav" });
    editorTrack.value = "";
    recordStatus.textContent = "Preparando a gravação...";
    void recording.context.close()
      .then(() => loadEditorFile(file, filename.replace(/\.wav$/, "")))
      .then((loaded) => {
        recordStatus.textContent = loaded
          ? "Gravação carregada no editor."
          : "A gravação foi feita, mas não pôde ser aberta no editor.";
      })
      .catch(() => {
        recordStatus.textContent = "Não foi possível preparar a gravação para edição.";
      });
  } catch (error) {
    void recording.context.close();
    recordStatus.textContent = displayError(error);
  }
}

recordStartButton.addEventListener("click", async () => {
  const AudioContextType = window.AudioContext || window.webkitAudioContext;
  if (!navigator.mediaDevices?.getUserMedia || !AudioContextType) {
    recordStatus.textContent = "Gravação não suportada neste navegador.";
    return;
  }

  recordStartButton.disabled = true;
  let stream;
  let context;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: { ideal: 2 } },
    });
    context = new AudioContextType();
    await context.resume();
    const source = context.createMediaStreamSource(stream);
    const channelCount = Math.min(
      2,
      Math.max(1, stream.getAudioTracks()[0].getSettings().channelCount || 1),
    );
    const processor = context.createScriptProcessor(4096, channelCount, channelCount);
    const silentGain = context.createGain();
    silentGain.gain.value = 0;
    const recording = {
      channelCount,
      chunks: [],
      context,
      frames: 0,
      processor,
      sampleRate: context.sampleRate,
      silentGain,
      source,
      stream,
    };
    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer;
      const inputChannels = Math.min(2, input.numberOfChannels);
      if (inputChannels !== recording.channelCount) {
        recordStatus.textContent = "A quantidade de canais do microfone mudou durante a gravação.";
        stopRecording();
        return;
      }

      const pcm = new Uint8Array(input.length * inputChannels * 2);
      const view = new DataView(pcm.buffer);
      for (let frame = 0; frame < input.length; frame += 1) {
        for (let channel = 0; channel < inputChannels; channel += 1) {
          const sample = Math.max(-1, Math.min(1, input.getChannelData(channel)[frame]));
          view.setInt16(
            (frame * inputChannels + channel) * 2,
            sample < 0 ? sample * 0x8000 : sample * 0x7fff,
            true,
          );
        }
      }

      const recordedBytes = (recording.frames + input.length) * inputChannels * 2;
      if (recordedBytes > 45 * 1024 * 1024) {
        recordStatus.textContent = "Limite de 45 MB atingido; finalizando a gravação.";
        stopRecording();
        return;
      }
      recording.frames += input.length;
      recording.chunks.push(pcm);
    };
    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(context.destination);
    activeRecording = recording;
    recordStopButton.disabled = false;
    recordStatus.textContent = "Gravando... limite de 45 MB.";
    recordingTimer = setTimeout(() => {
      recordStatus.textContent = "Limite de tempo atingido; finalizando a gravação.";
      stopRecording();
    }, 10 * 60 * 1000);
  } catch (error) {
    stream?.getTracks().forEach((track) => track.stop());
    if (context && context.state !== "closed") {
      await context.close();
    }
    recordStartButton.disabled = false;
    recordStatus.textContent = error.name === "NotAllowedError"
      ? "Permita o acesso ao microfone para gravar."
      : displayError(error);
  }
});

recordStopButton.addEventListener("click", () => stopRecording());

audioPlayer.addEventListener("loadedmetadata", () => {
  if (currentTrack) {
    currentTrack.durationElement.textContent = formatDuration(audioPlayer.duration);
  }
});
audioPlayer.addEventListener("play", updatePlayButtons);
audioPlayer.addEventListener("pause", updatePlayButtons);
audioPlayer.addEventListener("ended", updatePlayButtons);
audioPlayer.addEventListener("error", () => {
  playerStatus.textContent = "Este arquivo não pôde ser carregado pelo navegador.";
});

window.addEventListener("pagehide", () => {
  stopRecording(true);
  clearTimeout(recordingTimer);
  for (const track of tracks.values()) {
    URL.revokeObjectURL(track.url);
  }
  if (editorObjectUrl) {
    URL.revokeObjectURL(editorObjectUrl);
  }
});

setEditorControlsEnabled(false);
refreshTracks().catch((error) => {
  uploadButton.disabled = true;
  uploadHelp.textContent = displayError(error);
});
