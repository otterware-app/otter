let audio: AudioContext | null = null;

/** A soft sine note, faded in and out so it doesn't click. */
function note(at: number, frequency: number, length: number, volume: number): void {
  audio ??= new AudioContext();
  const start = audio.currentTime + at;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = "sine";
  osc.frequency.value = frequency;
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(volume, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(gain).connect(audio.destination);
  osc.start(start);
  osc.stop(start + length);
}

/** The hour's chime: two quiet notes, a fifth apart. */
export function playChime(): void {
  note(0, 880, 0.9, 0.08);
  note(0.18, 1318.5, 1.1, 0.06);
}

/** The timer's end: three short notes. */
export function playTimerDone(): void {
  for (const at of [0, 0.22, 0.44]) note(at, 1046.5, 0.18, 0.12);
}
