export function createWavSegment(audioBuffer, startSeconds, endSeconds, options = {}) {
  const volume = Number(options.volume ?? 100);
  const fadeIn = Number(options.fadeIn ?? 0);
  const fadeOut = Number(options.fadeOut ?? 0);
  if (!audioBuffer || !Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)
      || startSeconds < 0 || endSeconds <= startSeconds || endSeconds > audioBuffer.duration) {
    throw new Error("Informe um intervalo de áudio válido.");
  }
  if (!Number.isFinite(volume) || volume < 0 || volume > 200) {
    throw new Error("O volume deve ficar entre 0 e 200 por cento.");
  }
  if (!Number.isFinite(fadeIn) || !Number.isFinite(fadeOut)
      || fadeIn < 0 || fadeOut < 0 || fadeIn > 10 || fadeOut > 10) {
    throw new Error("Os fades devem ficar entre 0 e 10 segundos.");
  }

  const sampleRate = audioBuffer.sampleRate;
  const startFrame = Math.floor(startSeconds * sampleRate);
  const endFrame = Math.min(audioBuffer.length, Math.round(endSeconds * sampleRate));
  const frameCount = endFrame - startFrame;
  const fadeInFrames = Math.floor(fadeIn * sampleRate);
  const fadeOutFrames = Math.floor(fadeOut * sampleRate);
  if (frameCount <= 0 || fadeInFrames + fadeOutFrames > frameCount) {
    throw new Error("Os fades juntos não podem ser maiores que o trecho selecionado.");
  }

  const channelCount = audioBuffer.numberOfChannels;
  const bytesPerSample = 2;
  const dataLength = frameCount * channelCount * bytesPerSample;
  if (dataLength > 0xffffffff - 36) {
    throw new Error("O trecho é muito grande para exportar como WAV.");
  }
  const wav = new ArrayBuffer(44 + dataLength);
  const view = new DataView(wav);
  const writeText = (text, offset) => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };

  writeText("RIFF", 0);
  view.setUint32(4, 36 + dataLength, true);
  writeText("WAVE", 8);
  writeText("fmt ", 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channelCount * bytesPerSample, true);
  view.setUint16(32, channelCount * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeText("data", 36);
  view.setUint32(40, dataLength, true);

  const sourceChannels = Array.from(
    { length: channelCount },
    (_, channel) => audioBuffer.getChannelData(channel),
  );
  let offset = 44;
  for (let frame = 0; frame < frameCount; frame += 1) {
    let gain = volume / 100;
    if (fadeInFrames > 0 && frame < fadeInFrames) {
      gain *= frame / fadeInFrames;
    }
    const framesFromEnd = frameCount - 1 - frame;
    if (fadeOutFrames > 0 && framesFromEnd < fadeOutFrames) {
      gain *= framesFromEnd / fadeOutFrames;
    }
    for (const channel of sourceChannels) {
      const sample = Math.max(-1, Math.min(1, channel[startFrame + frame] * gain));
      view.setInt16(
        offset,
        sample < 0 ? sample * 0x8000 : sample * 0x7fff,
        true,
      );
      offset += bytesPerSample;
    }
  }

  return new Blob([wav], { type: "audio/wav" });
}

export function createWavFromPcmChunks(chunks, channelCount, sampleRate) {
  if (!Array.isArray(chunks) || !Number.isInteger(channelCount) || channelCount < 1
      || channelCount > 2 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error("Os dados da gravação são inválidos.");
  }
  const bytesPerFrame = channelCount * 2;
  if (chunks.some((chunk) => !(chunk instanceof Uint8Array) || chunk.length % bytesPerFrame !== 0)) {
    throw new Error("Os dados da gravação estão incompletos.");
  }
  const dataLength = chunks.reduce((total, chunk) => total + chunk.length, 0);
  if (!dataLength || dataLength > 0xffffffff - 36) {
    throw new Error("A gravação está vazia ou é grande demais para WAV.");
  }

  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeText = (text, offset) => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };
  writeText("RIFF", 0);
  view.setUint32(4, 36 + dataLength, true);
  writeText("WAVE", 8);
  writeText("fmt ", 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerFrame, true);
  view.setUint16(32, bytesPerFrame, true);
  view.setUint16(34, 16, true);
  writeText("data", 36);
  view.setUint32(40, dataLength, true);

  return new Blob([header, ...chunks], { type: "audio/wav" });
}
