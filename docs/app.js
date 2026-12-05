import { createWavFromPcmChunks, createWavSegment } from "./audio-utils.js";

const authPanel = document.getElementById("auth-panel");
const authStatus = document.getElementById("auth-status");
const accountBar = document.getElementById("account-bar");
const currentNickname = document.getElementById("current-nickname");
const logoutButton = document.getElementById("logout-button");
const librarySection = document.getElementById("suas-musicas");
const audioEditor = document.getElementById("audio-editor");
const registerForm = document.getElementById("register-form");
const loginForm = document.getElementById("login-form");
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
const chatPanel = document.getElementById("chat-panel");
const chatStatus = document.getElementById("chat-status");
const chatMessages = document.getElementById("chat-messages");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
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

const tracks = new Map();
const seenChatMessages = new Set();
let currentUser = null;
let currentTrack = null;
let socket = null;
let suggestedTitle = "";
let editorBuffer = null;
let editorFile = null;
let editorObjectUrl = null;
let editorLoadSequence = 0;
let activeRecording = null;
let recordingTimer = null;

async function requestApi(url, options = {}) {
  const headers = new Headers(options.headers || {});
  const isFormData = options.body instanceof FormData;
  if (options.body && !isFormData) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers,
  });
  if (response.status === 204) {
    return null;
  }

  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.error || "A solicitação não foi concluída.");
  }
  return result;
}

function setAuthStatus(message) {
  authStatus.textContent = message;
}

function setEditorStatus(message) {
  editorStatus.textContent = message;
}

function isAuthenticated() {
  return Boolean(currentUser);
}

function clearChat() {
  chatMessages.replaceChildren();
  seenChatMessages.clear();
}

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
    const title = filename.replace(/\.wav$/, "");
    editorTrack.value = "";
    recordStatus.textContent = "Preparando a gravação...";
    void recording.context.close()
      .then(() => loadEditorFile(file, title))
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
    recordStatus.textContent = error.message;
  }
}

function updateAuthenticationView(user) {
  currentUser = user;
  const authenticated = isAuthenticated();
  authPanel.hidden = authenticated;
  accountBar.hidden = !authenticated;
  librarySection.hidden = !authenticated;
  audioEditor.hidden = !authenticated;
  chatPanel.hidden = !authenticated;
  currentNickname.textContent = user?.nickname || "";

  if (authenticated) {
    connectChat();
    return;
  }

  socket?.disconnect();
  socket = null;
  clearChat();
  stopRecording(true);
  tracks.clear();
  trackList.replaceChildren();
  editorTrack.replaceChildren(new Option("Selecione uma faixa salva", ""));
  emptyState.hidden = false;
  audioPlayer.pause();
  audioPlayer.removeAttribute("src");
  audioPlayer.load();
  currentTrack = null;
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
    const isPlaying = track.id === currentTrack?.id && !audioPlayer.paused;
    track.playButton.textContent = isPlaying ? "Ⅱ" : "▶";
    track.playButton.setAttribute(
      "aria-label",
      `${isPlaying ? "Pausar" : "Reproduzir"} ${track.title}`,
    );
    track.row.classList.toggle("is-playing", track.id === currentTrack?.id);
  }
}

function playTrack(track) {
  if (track.id === currentTrack?.id && !audioPlayer.paused) {
    audioPlayer.pause();
    return;
  }

  currentTrack = track;
  audioPlayer.src = `/api/tracks/${encodeURIComponent(track.id)}/audio`;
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
    editorTrack.value = track.id;
    loadSavedTrackIntoEditor(track);
    audioEditor.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.textContent = "Excluir";
  deleteButton.setAttribute("aria-label", `Excluir ${track.title}`);
  deleteButton.addEventListener("click", () => deleteTrack(track));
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
    const isVisible = searchableText.includes(query);
    track.row.hidden = !isVisible;
    if (isVisible) {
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
    editorTrack.add(new Option(track.title, track.id));
  }
  if (tracks.has(selectedId)) {
    editorTrack.value = selectedId;
  }
}

async function refreshTracks() {
  const result = await requestApi("/api/tracks");
  tracks.clear();
  trackList.replaceChildren();
  for (const [index, track] of result.tracks.entries()) {
    tracks.set(track.id, track);
    createTrackRow(track, index);
  }
  populateEditorTrackOptions();
  filterTracks();
}

function extensionMimeType(filename, fallback = "") {
  if (fallback) {
    return fallback.split(";")[0].toLowerCase();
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
  return types[extension] || "application/octet-stream";
}

async function uploadAudio(file, title, context = "") {
  const formData = new FormData();
  formData.append("audio", file, file.name);
  formData.append("title", title);
  formData.append("context", context);
  return requestApi("/api/tracks", { method: "POST", body: formData });
}

function openLegacyDatabase() {
  if (!("indexedDB" in window)) {
    return Promise.resolve(null);
  }

  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open("minhas-musicas", 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("tracks")) {
        database.createObjectStore("tracks", { keyPath: "id", autoIncrement: true });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("O armazenamento local está bloqueado por outra aba."));
  });
}

async function readLegacyTracks(database) {
  return new Promise((resolve, reject) => {
    const request = database.transaction("tracks", "readonly")
      .objectStore("tracks")
      .getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function removeLegacyTrack(database, id) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("tracks", "readwrite");
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
    transaction.objectStore("tracks").delete(id);
  });
}

async function migrateLegacyTracks() {
  let database;
  try {
    database = await openLegacyDatabase();
    if (!database) {
      return;
    }
    const legacyTracks = await readLegacyTracks(database);
    let migrated = 0;

    for (const legacyTrack of legacyTracks) {
      if (!(legacyTrack.file instanceof Blob)) {
        continue;
      }
      const filename = legacyTrack.filename || "audio.wav";
      const file = new File(
        [legacyTrack.file],
        filename,
        { type: extensionMimeType(filename, legacyTrack.file.type) },
      );
      try {
        await uploadAudio(file, legacyTrack.title || filename.replace(/\.[^/.]+$/, ""), legacyTrack.context || "");
        await removeLegacyTrack(database, legacyTrack.id);
        migrated += 1;
      } catch {
        uploadHelp.textContent = "Algumas faixas antigas não foram migradas. Elas continuam neste navegador; verifique o formato e o limite de 50 MB e entre novamente para tentar.";
        return;
      }
    }

    if (migrated > 0) {
      await refreshTracks();
      uploadHelp.textContent = `${migrated} ${migrated === 1 ? "faixa antiga foi transferida" : "faixas antigas foram transferidas"} para sua conta.`;
    }
  } catch {
    uploadHelp.textContent = "Não foi possível verificar as faixas salvas anteriormente neste navegador.";
  } finally {
    database?.close();
  }
}

async function deleteTrack(track) {
  if (!window.confirm(`Excluir "${track.title}" da sua biblioteca?`)) {
    return;
  }

  try {
    await requestApi(`/api/tracks/${encodeURIComponent(track.id)}`, { method: "DELETE" });
    if (currentTrack?.id === track.id) {
      audioPlayer.pause();
      audioPlayer.removeAttribute("src");
      audioPlayer.load();
      currentTrack = null;
    }
    await refreshTracks();
    playerStatus.textContent = `${track.title} foi excluída da biblioteca.`;
  } catch (error) {
    playerStatus.textContent = error.message;
  }
}

function appendChatMessage(message) {
  if (!message?.id || seenChatMessages.has(message.id)) {
    return;
  }
  seenChatMessages.add(message.id);

  const item = document.createElement("li");
  item.className = "chat-message";
  const nickname = document.createElement("strong");
  nickname.textContent = message.nickname || "Usuário";
  const body = document.createElement("span");
  body.textContent = message.body;
  item.append(nickname, body);
  chatMessages.append(item);

  while (chatMessages.childElementCount > 100) {
    const first = chatMessages.firstElementChild;
    const oldId = first.dataset.messageId;
    if (oldId) {
      seenChatMessages.delete(oldId);
    }
    first.remove();
  }
  item.dataset.messageId = message.id;
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function connectChat() {
  if (socket?.connected) {
    return;
  }
  socket?.disconnect();
  clearChat();
  socket = window.io({ withCredentials: true });
  socket.on("connect", () => {
    chatStatus.textContent = "Conectado ao chat geral.";
  });
  socket.on("disconnect", () => {
    chatStatus.textContent = "Reconectando ao chat...";
  });
  socket.on("connect_error", () => {
    chatStatus.textContent = "Não foi possível conectar ao chat. Verifique sua sessão.";
  });
  socket.on("chat:history", (messages) => {
    for (const message of messages) {
      appendChatMessage(message);
    }
  });
  socket.on("chat:message", appendChatMessage);
  socket.on("chat:error", (message) => {
    chatStatus.textContent = message;
  });
}

async function applyAuthenticatedUser(user) {
  updateAuthenticationView(user);
  if (!user) {
    return;
  }

  try {
    await refreshTracks();
    await migrateLegacyTracks();
  } catch (error) {
    uploadHelp.textContent = error.message;
  }
}

for (const [form, endpoint] of [
  [registerForm, "/api/auth/register"],
  [loginForm, "/api/auth/login"],
]) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitButton = form.querySelector('button[type="submit"]');
    const formData = new FormData(form);
    const nickname = String(formData.get("nickname") || "").trim();
    const password = String(formData.get("password") || "");
    submitButton.disabled = true;
    setAuthStatus("Conectando...");

    try {
      const result = await requestApi(endpoint, {
        method: "POST",
        body: JSON.stringify({ nickname, password }),
      });
      form.reset();
      setAuthStatus("");
      await applyAuthenticatedUser(result.user);
    } catch (error) {
      setAuthStatus(error.message);
    } finally {
      submitButton.disabled = false;
    }
  });
}

logoutButton.addEventListener("click", async () => {
  logoutButton.disabled = true;
  try {
    await requestApi("/api/auth/logout", { method: "POST" });
    updateAuthenticationView(null);
    setAuthStatus("Você saiu da sua conta.");
  } catch (error) {
    playerStatus.textContent = error.message;
  } finally {
    logoutButton.disabled = false;
  }
});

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
  uploadHelp.textContent = "Enviando e salvando a faixa na sua conta...";
  try {
    const { track } = await uploadAudio(file, title, trackContextInput.value.trim());
    await refreshTracks();
    uploadForm.reset();
    suggestedTitle = "";
    searchInput.value = "";
    filterTracks();
    uploadHelp.textContent = `${track.title} foi salva na sua conta.`;
  } catch (error) {
    uploadHelp.textContent = error.message;
  } finally {
    uploadButton.disabled = false;
  }
});

chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const body = chatInput.value.trim();
  if (!body || !socket?.connected) {
    chatStatus.textContent = "Conecte-se ao chat antes de enviar uma mensagem.";
    return;
  }

  const sendButton = chatForm.querySelector("button");
  sendButton.disabled = true;
  socket.timeout(5000).emit("chat:send", { body }, (timeoutError, result) => {
    sendButton.disabled = false;
    if (timeoutError) {
      chatStatus.textContent = "O chat demorou para responder. Tente novamente.";
      return;
    }
    if (result?.error) {
      chatStatus.textContent = result.error;
      return;
    }
    chatInput.value = "";
    chatStatus.textContent = "Mensagem enviada.";
  });
});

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

async function loadEditorFile(file, title = "") {
  const sequence = ++editorLoadSequence;
  if (!file || !file.type.startsWith("audio/")) {
    setEditorStatus("Escolha um arquivo de áudio compatível.");
    return false;
  }
  if (file.size > 50 * 1024 * 1024) {
    setEditorStatus("O arquivo deve ter no máximo 50 MB.");
    return false;
  }

  setEditorControlsEnabled(false);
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

    if (editorObjectUrl) {
      URL.revokeObjectURL(editorObjectUrl);
    }
    editorFile = file;
    editorBuffer = buffer;
    editorObjectUrl = URL.createObjectURL(file);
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
    editorTitle.value = title || file.name.replace(/\.[^/.]+$/, "");
    setEditorControlsEnabled(true);
    updateEditorControls();
    setEditorStatus(`Áudio carregado (${formatDuration(buffer.duration)}).`);
    return true;
  } catch (error) {
    if (sequence === editorLoadSequence) {
      editorBuffer = null;
      editorFile = null;
      setEditorControlsEnabled(false);
      const message = error.name === "EncodingError"
        ? "Não foi possível decodificar o áudio. Tente WAV, MP3 ou M4A."
        : error.message || "Não foi possível decodificar este áudio.";
      setEditorStatus(message);
    }
    return false;
  }
}

async function loadSavedTrackIntoEditor(track) {
  editorTrack.value = track.id;
  setEditorStatus("Baixando a faixa da sua biblioteca...");
  try {
    const response = await fetch(`/api/tracks/${encodeURIComponent(track.id)}/audio`, {
      credentials: "same-origin",
    });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || "Não foi possível abrir esta faixa.");
    }
    const blob = await response.blob();
    const file = new File([blob], track.filename, { type: track.mimeType });
    await loadEditorFile(file, track.title);
  } catch (error) {
    setEditorStatus(error.message);
  }
}

editorTrack.addEventListener("change", () => {
  const track = tracks.get(editorTrack.value);
  if (track) {
    loadSavedTrackIntoEditor(track);
  }
});

editorFileInput.addEventListener("change", () => {
  const file = editorFileInput.files[0];
  if (file) {
    editorTrack.value = "";
    loadEditorFile(file);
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
  const filename = audioFilename(title);
  const file = new File([blob], filename, { type: "audio/wav" });
  return uploadAudio(file, title, `Editado de ${editorFile.name}`);
}

saveCutButton.addEventListener("click", async () => {
  const title = editorTitle.value.trim();
  if (!title) {
    setEditorStatus("Digite um nome para a faixa editada.");
    editorTitle.focus();
    return;
  }
  saveCutButton.disabled = true;
  setEditorStatus("Renderizando e salvando o corte...");
  try {
    await saveEditorSegment(Number(trimStart.value), Number(trimEnd.value), title);
    await refreshTracks();
    setEditorStatus("O corte foi salvo na sua biblioteca como WAV.");
  } catch (error) {
    setEditorStatus(error.message);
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
    const firstTitle = `${title} (parte 1)`.slice(0, 100);
    const secondTitle = `${title} (parte 2)`.slice(0, 100);
    await saveEditorSegment(Number(trimStart.value), split, firstTitle);
    setEditorStatus("Primeira parte salva. Salvando a segunda...");
    await saveEditorSegment(split, Number(trimEnd.value), secondTitle);
    await refreshTracks();
    setEditorStatus("As duas partes foram salvas na sua biblioteca.");
  } catch (error) {
    setEditorStatus(`A divisão foi iniciada, mas não concluída: ${error.message}`);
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
    setEditorStatus(error.message);
  }
});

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
    if (!isAuthenticated()) {
      stream.getTracks().forEach((track) => track.stop());
      recordStartButton.disabled = false;
      return;
    }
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
      : "Não foi possível iniciar a gravação.";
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
  socket?.disconnect();
  stopRecording(true);
  clearTimeout(recordingTimer);
  if (editorObjectUrl) {
    URL.revokeObjectURL(editorObjectUrl);
  }
});

setEditorControlsEnabled(false);
requestApi("/api/auth/me")
  .then(({ user }) => applyAuthenticatedUser(user))
  .catch((error) => {
    setAuthStatus(`Não foi possível conectar ao servidor: ${error.message}`);
  });
