const uploadForm = document.getElementById("upload-form");
const audioFileInput = document.getElementById("audio-file");
const trackTitleInput = document.getElementById("track-title");
const trackContextInput = document.getElementById("track-context");
const trackList = document.getElementById("track-list");
const emptyState = document.getElementById("empty-state");
const searchInput = document.getElementById("search-input");
const audioPlayer = document.getElementById("audio-player");
const nowPlayingTitle = document.getElementById("now-playing-title");
const nowPlayingArtist = document.getElementById("now-playing-artist");
const playerStatus = document.getElementById("player-status");

const tracks = [];
let suggestedTitle = "";
let currentTrack = null;

function getTitleFromFilename(filename) {
  return filename.replace(/\.[^/.]+$/, "");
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
  for (const track of tracks) {
    const isPlaying = track === currentTrack && !audioPlayer.paused;
    track.playButton.textContent = isPlaying ? "Ⅱ" : "▶";
    track.playButton.setAttribute(
      "aria-label",
      `${isPlaying ? "Pausar" : "Reproduzir"} ${track.title}`,
    );
    track.row.classList.toggle("is-playing", track === currentTrack);
  }
}

function playTrack(track) {
  if (track === currentTrack && !audioPlayer.paused) {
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

  track.row = row;
  track.playButton = playButton;
  track.duration = duration;
  row.append(number, main, context, duration);
  trackList.append(row);
}

function filterTracks() {
  const query = searchInput.value.trim().toLocaleLowerCase("pt-BR");
  let visibleTracks = 0;

  for (const track of tracks) {
    const searchableText = `${track.title} ${track.filename} ${track.context}`
      .toLocaleLowerCase("pt-BR");
    const isVisible = searchableText.includes(query);
    track.row.hidden = !isVisible;
    if (isVisible) {
      visibleTracks += 1;
    }
  }

  emptyState.hidden = tracks.length > 0 && visibleTracks > 0;
  if (tracks.length > 0 && visibleTracks === 0) {
    emptyState.querySelector("h2").textContent = "Nenhuma faixa encontrada";
    emptyState.querySelector("p").textContent = "Tente buscar por outro nome ou contexto.";
  } else {
    emptyState.querySelector("h2").textContent = "Nenhuma música por aqui ainda";
    emptyState.querySelector("p").textContent = "Adicione uma faixa e conte a história por trás dela.";
  }
}

audioFileInput.addEventListener("change", () => {
  const file = audioFileInput.files[0];
  if (!file) {
    return;
  }

  if (!trackTitleInput.value.trim() || trackTitleInput.value === suggestedTitle) {
    suggestedTitle = getTitleFromFilename(file.name);
    trackTitleInput.value = suggestedTitle;
  }
});

trackTitleInput.addEventListener("input", () => {
  trackTitleInput.setCustomValidity("");
});

uploadForm.addEventListener("submit", (event) => {
  event.preventDefault();

  const file = audioFileInput.files[0];
  const title = trackTitleInput.value.trim();
  if (!file) {
    audioFileInput.reportValidity();
    return;
  }
  if (!title) {
    trackTitleInput.setCustomValidity("Digite um nome para a música.");
    trackTitleInput.reportValidity();
    return;
  }

  const track = {
    file,
    filename: file.name,
    title,
    context: trackContextInput.value.trim(),
    url: URL.createObjectURL(file),
  };

  tracks.push(track);
  createTrackRow(track, tracks.length - 1);
  emptyState.hidden = true;
  playerStatus.textContent = `${track.title} foi adicionada à sua biblioteca.`;

  trackTitleInput.value = "";
  trackContextInput.value = "";
  audioFileInput.value = "";
  suggestedTitle = "";
  searchInput.value = "";
  filterTracks();
});

searchInput.addEventListener("input", filterTracks);

audioPlayer.addEventListener("loadedmetadata", () => {
  if (currentTrack) {
    currentTrack.duration.textContent = formatDuration(audioPlayer.duration);
  }
});

audioPlayer.addEventListener("play", updatePlayButtons);
audioPlayer.addEventListener("pause", updatePlayButtons);
audioPlayer.addEventListener("ended", updatePlayButtons);
audioPlayer.addEventListener("error", () => {
  playerStatus.textContent = "Este arquivo não pôde ser carregado pelo navegador.";
});

window.addEventListener("pagehide", () => {
  for (const track of tracks) {
    URL.revokeObjectURL(track.url);
  }
});