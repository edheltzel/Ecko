function illuminate(speaker: Element, buffer: AudioBuffer) {
  const pcm = buffer.getChannelData(0);
  const stride = Math.round(buffer.sampleRate * 0.02);
  const levels: number[] = [];
  for (let i = 0; i < pcm.length; i += stride) {
    const slice = pcm.subarray(i, i + stride);
    const energy = slice.reduce((sum, value) => sum + value * value, 0);
    levels.push(Math.min(1, Math.sqrt(energy / slice.length) * 2.5));
  }

  const duration = buffer.duration * 1000;
  const tracks: Animation[] = [];
  const lights = speaker.querySelectorAll('.meter');
  lights.forEach((light, i) => {
    const opacity = levels.map((level) => (level * lights.length > i ? 1 : 0.15));
    tracks.push(light.animate({ opacity }, duration));
  });
  const ripple = levels.map((level) => 0.2 + level * 0.8);
  speaker.querySelectorAll('.ripple').forEach((ring, i) => {
    tracks.push(ring.animate({ opacity: ripple }, { duration, delay: i * 10, fill: 'backwards' }));
  });
  const scan = speaker.querySelector('.scan');
  if (scan) tracks.push(scan.animate({ strokeDashoffset: ['.18', '-1'] }, duration));
  return tracks;
}

export function enablePreviews(panel: Element, speaker: Element, canMove: () => boolean) {
  const error = panel.querySelector('.sound-error')!;
  const buffers = new Map<string, AudioBuffer>();
  let context: AudioContext | undefined;
  let current: AbortController | undefined;
  let tracks: Animation[] = [];
  let playing: { buffer: AudioBuffer; start: number } | undefined;
  const stop = () => current?.abort();
  const syncMotion = () => {
    if (!playing || !context || !canMove()) {
      for (const track of tracks) track.cancel();
      tracks = [];
    } else if (!tracks.length) {
      const elapsed = (context.currentTime - playing.start) * 1000;
      tracks = illuminate(speaker, playing.buffer);
      for (const track of tracks) track.currentTime = elapsed;
    }
  };

  panel.querySelectorAll<HTMLButtonElement>('[data-sound]').forEach((button) => {
    button.addEventListener('click', async () => {
      const cancel = button.hasAttribute('data-playing');
      stop();
      if (cancel) return;

      const controller = new AbortController();
      const { signal } = controller;
      current = controller;
      const label = button.getAttribute('aria-label')!;
      const url = button.dataset.sound!;
      error.textContent = '';
      button.setAttribute('data-playing', '');
      button.setAttribute('aria-label', label.replace(/^Play /, 'Stop '));
      let source: AudioBufferSourceNode | undefined;
      const timeout = window.setTimeout(() => {
        error.textContent = 'Could not load the sound. Try again.';
        controller.abort();
      }, 5000);
      signal.addEventListener('abort', () => {
        clearTimeout(timeout);
        source?.stop();
        playing = undefined;
        syncMotion();
        button.removeAttribute('data-playing');
        button.setAttribute('aria-label', label);
        current = undefined;
        void context?.suspend();
      });

      try {
        context ??= new AudioContext();
        const audio = context;
        await audio.resume();
        let buffer = buffers.get(url);
        if (!buffer) {
          const response = await fetch(url, { signal });
          if (!response.ok) throw new Error('Missing notification sound');
          buffer = await audio.decodeAudioData(await response.arrayBuffer());
          buffers.set(url, buffer);
        }
        if (signal.aborted) return;
        clearTimeout(timeout);
        const gain = audio.createGain();
        gain.gain.value = 0.5;
        const node = audio.createBufferSource();
        node.buffer = buffer;
        node.connect(gain).connect(audio.destination);
        node.onended = () => controller.abort();
        const start = audio.currentTime;
        node.start(start);
        source = node;
        playing = { buffer, start };
        syncMotion();
      } catch {
        if (!signal.aborted) {
          error.textContent = 'Could not play the sound. Try again.';
          controller.abort();
        }
      }
    });
  });
  window.addEventListener('pagehide', () => {
    stop();
    void context?.close();
    context = undefined;
  });
  return { stop, syncMotion };
}
