/**
 * Just enough MP3 to join sentence clips into one continuous stream.
 *
 * An MP3 file is a run of independent-length "frames", each starting with a
 * 4-byte header. Our clips are all encoded the same way (mono, 24 kHz,
 * 64 kbps, no bit reservoir carried across files), so frames from different
 * clips can simply be placed one after another and every browser plays them
 * as one file. Counting frames gives each clip's exact length, which is how
 * the player knows which sentence is being heard at any moment.
 */

/** LAME (lamejs) and every decoder together put 1105 samples of delay before a clip's sound at 24 kHz; measured with ffmpeg. */
export const MP3_DELAY_SAMPLES = 1105;

export interface Mp3Clip {
  /** Only the audio frames (no tags, no Xing/Info header). */
  frames: Uint8Array;
  seconds: number;
  sampleRate: number;
  /** Header of the first frame, used to make matching silence. */
  header: Uint8Array;
}

const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

interface Frame {
  size: number;
  samples: number;
  sampleRate: number;
}

function readFrame(b: Uint8Array, i: number): Frame | null {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const version = (b[i + 1] >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
  const layer = (b[i + 1] >> 1) & 3; // 1 = Layer III
  if (version === 1 || layer !== 1) return null;
  const brIndex = b[i + 2] >> 4;
  const srIndex = (b[i + 2] >> 2) & 3;
  if (brIndex === 0 || brIndex === 15 || srIndex === 3) return null;
  const bitrate = (version === 3 ? BITRATES_V1 : BITRATES_V2)[brIndex] * 1000;
  const sampleRate = RATES[version][srIndex];
  const samples = version === 3 ? 1152 : 576;
  const padding = (b[i + 2] >> 1) & 1;
  const size = Math.floor(((samples / 8) * bitrate) / sampleRate) + padding;
  if (size < 8) return null;
  return { size, samples, sampleRate };
}

/** A frame that only carries an encoder's info tag (Xing/Info/VBRI); it would mislead players about the length. */
function isInfoFrame(b: Uint8Array, i: number): boolean {
  const version = (b[i + 1] >> 3) & 3;
  const mono = b[i + 3] >> 6 === 3;
  const crc = (b[i + 1] & 1) === 0 ? 2 : 0;
  const side = version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17;
  const at = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  const tag = at(i + 4 + crc + side);
  return tag === "Xing" || tag === "Info" || at(i + 36) === "VBRI";
}

/** Find the frames in an MP3 file and measure it. Returns null if it isn't an MP3 we understand. */
export function parseMp3(bytes: Uint8Array): Mp3Clip | null {
  let i = 0;
  // Skip an ID3v2 tag if present.
  if (bytes.length > 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    i = 10 + ((bytes[6] & 0x7f) << 21) + ((bytes[7] & 0x7f) << 14) + ((bytes[8] & 0x7f) << 7) + (bytes[9] & 0x7f);
  }
  const ranges: Array<[number, number]> = [];
  let samples = 0;
  let sampleRate = 0;
  let first = -1;
  while (i + 4 <= bytes.length) {
    const f = readFrame(bytes, i);
    if (!f || i + f.size > bytes.length || (sampleRate && f.sampleRate !== sampleRate)) {
      i++; // lost sync: look for the next frame
      continue;
    }
    if (!isInfoFrame(bytes, i)) {
      sampleRate = f.sampleRate;
      samples += f.samples;
      if (first < 0) first = i;
      const last = ranges[ranges.length - 1];
      if (last && last[1] === i) last[1] = i + f.size;
      else ranges.push([i, i + f.size]);
    }
    i += f.size;
  }
  if (!sampleRate || first < 0) return null;
  let frames: Uint8Array;
  if (ranges.length === 1) frames = bytes.subarray(ranges[0][0], ranges[0][1]);
  else {
    frames = new Uint8Array(ranges.reduce((n, [a, b]) => n + b - a, 0));
    let off = 0;
    for (const [a, b] of ranges) {
      frames.set(bytes.subarray(a, b), off);
      off += b - a;
    }
  }
  return { frames, seconds: samples / sampleRate, sampleRate, header: bytes.slice(first, first + 4) };
}

const silenceCache = new Map<string, { bytes: Uint8Array; seconds: number }>();

/**
 * Silent frames matching a clip's format, about `ms` long. Built by hand:
 * a frame whose side information says "no audio data" decodes to silence in
 * every decoder (it's what encoders themselves write for digital silence).
 */
export function silence(ms: number, like: Uint8Array): { bytes: Uint8Array; seconds: number } {
  const key = `${ms}|${like[1]}|${like[2] & 0xfc}|${like[3] >> 6}`;
  const hit = silenceCache.get(key);
  if (hit) return hit;
  const header = new Uint8Array([like[0], like[1] | 1 /* no CRC */, like[2] & 0xfc /* no padding */, like[3]]);
  const f = readFrame(header, 0);
  if (!f) return { bytes: new Uint8Array(0), seconds: 0 };
  const count = Math.max(1, Math.round((ms / 1000) * (f.sampleRate / f.samples)));
  const frame = new Uint8Array(f.size);
  frame.set(header, 0);
  const version = (header[1] >> 3) & 3;
  const mono = header[3] >> 6 === 3;
  if (version !== 3 && mono) {
    // Side info exactly as LAME writes it for a silent MPEG-2 mono frame.
    frame.set([0x00, 0x00, 0x00, 0x03, 0x48, 0x00, 0x00, 0x00, 0x00], 4);
  }
  const bytes = new Uint8Array(f.size * count);
  for (let k = 0; k < count; k++) bytes.set(frame, k * f.size);
  const out = { bytes, seconds: (count * f.samples) / f.sampleRate };
  silenceCache.set(key, out);
  return out;
}
