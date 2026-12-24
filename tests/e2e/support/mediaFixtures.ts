import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const SAMPLE_MP4_PATH = path.join(
  REPO_ROOT,
  "backend\u200c",
  "kits",
  "assets",
  "d73f23134ae39976f2204e81942a21617de5c7e67311baa35f1a19be724faa27.mp4",
);

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function makePng(
  width: number,
  height: number,
  pixelFn: (x: number, y: number) => [number, number, number, number],
): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + width * 4);
    raw[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y);
      const p = rowOff + 1 + x * 4;
      raw[p] = r;
      raw[p + 1] = g;
      raw[p + 2] = b;
      raw[p + 3] = a;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** 2-page valid PDF-1.4 document that pdfjs-dist renders reliably. */
export function makeTwoPagePdf(): Buffer {
  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 240] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 240] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>\nendobj\n",
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];
  const s1 = "0.1 0.35 0.7 rg 20 20 360 200 re f 1 1 1 rg BT /F1 24 Tf 70 110 Td (PDF PAGE ONE) Tj ET";
  const s2 = "0.1 0.55 0.35 rg 20 20 360 200 re f 1 1 1 rg BT /F1 24 Tf 70 110 Td (PDF PAGE TWO) Tj ET";
  objects.push(`6 0 obj\n<< /Length ${s1.length} >>\nstream\n${s1}\nendstream\nendobj\n`);
  objects.push(`7 0 obj\n<< /Length ${s2.length} >>\nstream\n${s2}\nendstream\nendobj\n`);

  let out = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, "ascii"));
    out += obj;
  }
  const xrefPos = Buffer.byteLength(out, "ascii");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, "ascii");
}

/** 0.7s 22050Hz 16-bit mono PCM WAV sine wave for real <audio> playback + audioNodeReached + videoEnded. */
export function makeShortWav(durationSec = 0.7, sampleRate = 22050): Buffer {
  const numSamples = Math.round(durationSec * sampleRate);
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 6000);
    buf.writeInt16LE(v, 44 + i * 2);
  }
  return buf;
}

interface ParsedMp4VideoTrack {
  timescale: number;
  sampleDuration: number;
  width: number;
  height: number;
  stsdBox: Buffer;
  avcC: Buffer;
  samples: Array<{ data: Buffer; duration: number; cts: number; isKey: boolean }>;
}

function findBoxes(buf: Buffer, start: number, end: number): Array<{ type: string; start: number; size: number }> {
  const out: Array<{ type: string; start: number; size: number }> = [];
  let pos = start;
  while (pos + 8 <= end) {
    const size = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    if (size < 8 || pos + size > end) break;
    out.push({ type, start: pos, size });
    pos += size;
  }
  return out;
}

function parseFirstAvcTrack(mp4: Buffer): ParsedMp4VideoTrack {
  const top = findBoxes(mp4, 0, mp4.length);
  const moov = top.find((b) => b.type === "moov");
  if (!moov) throw new Error("MP4 missing moov");
  const moovChildren = findBoxes(mp4, moov.start + 8, moov.start + moov.size);
  for (const trak of moovChildren.filter((b) => b.type === "trak")) {
    const tc = findBoxes(mp4, trak.start + 8, trak.start + trak.size);
    const tkhd = tc.find((b) => b.type === "tkhd");
    const mdia = tc.find((b) => b.type === "mdia");
    if (!tkhd || !mdia) continue;
    const mc = findBoxes(mp4, mdia.start + 8, mdia.start + mdia.size);
    const mdhd = mc.find((b) => b.type === "mdhd");
    const minf = mc.find((b) => b.type === "minf");
    if (!mdhd || !minf) continue;
    const minfC = findBoxes(mp4, minf.start + 8, minf.start + minf.size);
    const stbl = minfC.find((b) => b.type === "stbl");
    if (!stbl) continue;
    const sc = findBoxes(mp4, stbl.start + 8, stbl.start + stbl.size);
    const stsd = sc.find((b) => b.type === "stsd");
    const stts = sc.find((b) => b.type === "stts");
    const stsz = sc.find((b) => b.type === "stsz");
    const stco = sc.find((b) => b.type === "stco");
    const stss = sc.find((b) => b.type === "stss");
    const ctts = sc.find((b) => b.type === "ctts");
    if (!stsd || !stts || !stsz || !stco) continue;
    const entryType = mp4.toString("ascii", stsd.start + 20, stsd.start + 24);
    if (entryType !== "avc1") continue;

    const mdhdVer = mp4[mdhd.start + 8]!;
    const timescale = mdhdVer === 0 ? mp4.readUInt32BE(mdhd.start + 20) : mp4.readUInt32BE(mdhd.start + 28);
    const tkhdVer = mp4[tkhd.start + 8]!;
    const dimOff = tkhd.start + (tkhdVer === 0 ? 84 : 96);
    const width = mp4.readUInt32BE(dimOff) >>> 16;
    const height = mp4.readUInt32BE(dimOff + 4) >>> 16;

    const avcChildren = findBoxes(mp4, stsd.start + 16 + 86, stsd.start + stsd.size);
    const avcCBox = avcChildren.find((b) => b.type === "avcC");
    if (!avcCBox) throw new Error("avc1 missing avcC");
    const avcC = mp4.subarray(avcCBox.start + 8, avcCBox.start + avcCBox.size);

    const durations: number[] = [];
    const sttsCnt = mp4.readUInt32BE(stts.start + 12);
    for (let i = 0; i < sttsCnt; i++) {
      const n = mp4.readUInt32BE(stts.start + 16 + i * 8);
      const d = mp4.readUInt32BE(stts.start + 20 + i * 8);
      for (let k = 0; k < n; k++) durations.push(d);
    }

    const ctsList: number[] = [];
    if (ctts) {
      const cttsVer = mp4[ctts.start + 8]!;
      const cttsCnt = mp4.readUInt32BE(ctts.start + 12);
      for (let i = 0; i < cttsCnt; i++) {
        const n = mp4.readUInt32BE(ctts.start + 16 + i * 8);
        const off = cttsVer === 1
          ? mp4.readInt32BE(ctts.start + 20 + i * 8)
          : mp4.readUInt32BE(ctts.start + 20 + i * 8);
        for (let k = 0; k < n; k++) ctsList.push(off);
      }
    }

    const keySet = new Set<number>();
    if (stss) {
      const stssCnt = mp4.readUInt32BE(stss.start + 12);
      for (let i = 0; i < stssCnt; i++) keySet.add(mp4.readUInt32BE(stss.start + 16 + i * 4));
    } else {
      keySet.add(1);
    }

    const uniformSz = mp4.readUInt32BE(stsz.start + 12);
    const sampleCnt = mp4.readUInt32BE(stsz.start + 16);
    let offset = mp4.readUInt32BE(stco.start + 16);
    const samples: ParsedMp4VideoTrack["samples"] = [];
    for (let i = 0; i < sampleCnt; i++) {
      const sz = uniformSz || mp4.readUInt32BE(stsz.start + 20 + i * 4);
      samples.push({
        data: Buffer.from(mp4.subarray(offset, offset + sz)),
        duration: durations[i] ?? durations[0] ?? 512,
        cts: ctsList[i] ?? 0,
        isKey: keySet.has(i + 1),
      });
      offset += sz;
    }

    return {
      timescale,
      sampleDuration: durations[0] ?? 512,
      width,
      height,
      stsdBox: Buffer.from(mp4.subarray(stsd.start, stsd.start + stsd.size)),
      avcC: Buffer.from(avcC),
      samples,
    };
  }
  throw new Error("MP4 missing avc1 track");
}

function makeBox(type: string, ...parts: Buffer[]): Buffer {
  const payloadLen = parts.reduce((acc, p) => acc + p.length, 0);
  const hdr = Buffer.alloc(8);
  hdr.writeUInt32BE(8 + payloadLen, 0);
  hdr.write(type, 4, "ascii");
  return Buffer.concat([hdr, ...parts]);
}

function makeFullBox(type: string, version: number, flags: number, ...parts: Buffer[]): Buffer {
  const vf = Buffer.alloc(4);
  vf[0] = version;
  vf[1] = (flags >>> 16) & 0xff;
  vf[2] = (flags >>> 8) & 0xff;
  vf[3] = flags & 0xff;
  return makeBox(type, vf, ...parts);
}

/** Remuxes the real H.264 MP4 into a valid FLV stream playable by mpegts.js MSE in Chrome. */
function buildRealFlv(track: ParsedMp4VideoTrack, loops = 3): Buffer {
  const parts: Buffer[] = [];
  parts.push(Buffer.from([0x46, 0x4c, 0x56, 0x01, 0x01, 0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x00]));

  const writeTag = (tagType: number, timestampMs: number, data: Buffer) => {
    const hdr = Buffer.alloc(11);
    hdr[0] = tagType;
    hdr[1] = (data.length >>> 16) & 0xff;
    hdr[2] = (data.length >>> 8) & 0xff;
    hdr[3] = data.length & 0xff;
    const ts = Math.max(0, Math.round(timestampMs));
    hdr[4] = (ts >>> 16) & 0xff;
    hdr[5] = (ts >>> 8) & 0xff;
    hdr[6] = ts & 0xff;
    hdr[7] = (ts >>> 24) & 0xff;
    const prevSz = Buffer.alloc(4);
    prevSz.writeUInt32BE(11 + data.length, 0);
    parts.push(hdr, data, prevSz);
  };

  const seqHdr = Buffer.concat([Buffer.from([0x17, 0x00, 0x00, 0x00, 0x00]), track.avcC]);
  writeTag(9, 0, seqHdr);

  let dtsTicks = 0;
  for (let loop = 0; loop < loops; loop++) {
    for (const s of track.samples) {
      const dtsMs = (dtsTicks * 1000) / track.timescale;
      const ctsMs = Math.max(0, Math.round((s.cts * 1000) / track.timescale));
      const vh = Buffer.alloc(5);
      vh[0] = s.isKey ? 0x17 : 0x27;
      vh[1] = 0x01; // AVC NALU
      vh[2] = (ctsMs >>> 16) & 0xff;
      vh[3] = (ctsMs >>> 8) & 0xff;
      vh[4] = ctsMs & 0xff;
      writeTag(9, dtsMs, Buffer.concat([vh, s.data]));
      dtsTicks += s.duration;
    }
  }
  return Buffer.concat(parts);
}

/** Remuxes the real H.264 MP4 into CMAF fMP4 (init.mp4 + seg0.m4s + live.m3u8) playable by hls.js MSE in Chrome. */
function buildRealHlsFmp4(track: ParsedMp4VideoTrack): { initMp4: Buffer; segM4s: Buffer; playlist: string } {
  const ftyp = makeBox("ftyp", Buffer.from("isom\x00\x00\x02\x00isomiso5dash", "latin1"));

  const mvhdBody = Buffer.alloc(96);
  mvhdBody.writeUInt32BE(track.timescale, 8);
  mvhdBody.writeUInt32BE(0, 12);
  mvhdBody.writeUInt32BE(0x00010000, 16);
  mvhdBody.writeUInt16BE(0x0100, 20);
  mvhdBody.writeUInt32BE(0x00010000, 32);
  mvhdBody.writeUInt32BE(0x00010000, 48);
  mvhdBody.writeUInt32BE(0x40000000, 64);
  mvhdBody.writeUInt32BE(2, 92);
  const mvhd = makeFullBox("mvhd", 0, 0, mvhdBody);

  const tkhdBody = Buffer.alloc(80);
  tkhdBody.writeUInt32BE(1, 8);
  tkhdBody.writeUInt32BE(0, 16);
  tkhdBody.writeUInt32BE(0x00010000, 36);
  tkhdBody.writeUInt32BE(0x00010000, 52);
  tkhdBody.writeUInt32BE(0x40000000, 68);
  tkhdBody.writeUInt32BE(track.width << 16, 72);
  tkhdBody.writeUInt32BE(track.height << 16, 76);
  const tkhd = makeFullBox("tkhd", 0, 3, tkhdBody);

  const mdhdBody = Buffer.alloc(20);
  mdhdBody.writeUInt32BE(track.timescale, 8);
  mdhdBody.writeUInt32BE(0, 12);
  mdhdBody.writeUInt16BE(0x55c4, 16);
  const mdhd = makeFullBox("mdhd", 0, 0, mdhdBody);

  const hdlr = makeFullBox(
    "hdlr",
    0,
    0,
    Buffer.alloc(4),
    Buffer.from("vide", "ascii"),
    Buffer.alloc(12),
    Buffer.from("VideoHandler\0", "ascii"),
  );
  const vmhd = makeFullBox("vmhd", 0, 1, Buffer.alloc(8));
  const urlBox = makeFullBox("url ", 0, 1);
  const drefCnt = Buffer.alloc(4);
  drefCnt.writeUInt32BE(1, 0);
  const dref = makeFullBox("dref", 0, 0, drefCnt, urlBox);
  const dinf = makeBox("dinf", dref);

  const emptyCount = Buffer.alloc(4);
  const stts = makeFullBox("stts", 0, 0, emptyCount);
  const stsc = makeFullBox("stsc", 0, 0, emptyCount);
  const stsz = makeFullBox("stsz", 0, 0, Buffer.alloc(8));
  const stco = makeFullBox("stco", 0, 0, emptyCount);
  const stbl = makeBox("stbl", track.stsdBox, stts, stsc, stsz, stco);
  const minf = makeBox("minf", vmhd, dinf, stbl);
  const mdia = makeBox("mdia", mdhd, hdlr, minf);
  const trak = makeBox("trak", tkhd, mdia);

  const trexBody = Buffer.alloc(20);
  trexBody.writeUInt32BE(1, 0);
  trexBody.writeUInt32BE(1, 4);
  trexBody.writeUInt32BE(track.sampleDuration, 8);
  const trex = makeFullBox("trex", 0, 0, trexBody);
  const mvex = makeBox("mvex", trex);
  const moov = makeBox("moov", mvhd, trak, mvex);
  const initMp4 = Buffer.concat([ftyp, moov]);

  const mfhdBody = Buffer.alloc(4);
  mfhdBody.writeUInt32BE(1, 0);
  const mfhd = makeFullBox("mfhd", 0, 0, mfhdBody);

  const tfhdBody = Buffer.alloc(4);
  tfhdBody.writeUInt32BE(1, 0);
  const tfhd = makeFullBox("tfhd", 0, 0x020000, tfhdBody);

  const tfdtBody = Buffer.alloc(4);
  tfdtBody.writeUInt32BE(0, 0);
  const tfdt = makeFullBox("tfdt", 0, 0, tfdtBody);

  const trunFlags = 0x000f01;
  const trunEntries = Buffer.alloc(track.samples.length * 16);
  for (let i = 0; i < track.samples.length; i++) {
    const s = track.samples[i]!;
    const off = i * 16;
    trunEntries.writeUInt32BE(s.duration, off);
    trunEntries.writeUInt32BE(s.data.length, off + 4);
    trunEntries.writeUInt32BE(s.isKey ? 0x02000000 : 0x01010000, off + 8);
    trunEntries.writeInt32BE(s.cts, off + 12);
  }
  const trunHeader = Buffer.alloc(8);
  trunHeader.writeUInt32BE(track.samples.length, 0);
  trunHeader.writeInt32BE(0, 4);
  const trun = makeFullBox("trun", 1, trunFlags, trunHeader, trunEntries);
  const traf = makeBox("traf", tfhd, tfdt, trun);
  const moof = makeBox("moof", mfhd, traf);
  const trunOffsetInMoof = moof.indexOf(Buffer.from("trun", "ascii")) - 4;
  moof.writeInt32BE(moof.length + 8, trunOffsetInMoof + 16);

  const mdatPayload = Buffer.concat(track.samples.map((s) => s.data));
  const mdat = makeBox("mdat", mdatPayload);
  const segM4s = Buffer.concat([moof, mdat]);

  const totalSec = track.samples.reduce((acc, s) => acc + s.duration, 0) / track.timescale;
  const playlist = [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    "#EXT-X-TARGETDURATION:2",
    "#EXT-X-MEDIA-SEQUENCE:0",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    '#EXT-X-MAP:URI="/fixtures/init.mp4"',
    `#EXTINF:${totalSec.toFixed(3)},`,
    "/fixtures/seg0.m4s",
    "#EXT-X-ENDLIST",
    "",
  ].join("\n");

  return { initMp4, segM4s, playlist };
}

export interface RealMediaFixtureBundle {
  halfAlphaPng: Buffer;
  bgNinePatchPng: Buffer;
  slide1Png: Buffer;
  slide2Png: Buffer;
  clipMp4: Buffer;
  liveFlv: Buffer;
  hlsPlaylist: string;
  hlsInitMp4: Buffer;
  hlsSegM4s: Buffer;
  twoPagePdf: Buffer;
  shortWav: Buffer;
}

export function buildRealMediaFixtures(): RealMediaFixtureBundle {
  const clipMp4 = fs.readFileSync(SAMPLE_MP4_PATH);
  const track = parseFirstAvcTrack(clipMp4);
  const liveFlv = buildRealFlv(track, 3);
  const hls = buildRealHlsFmp4(track);

  // 400x200 PNG: left half (x < 200) fully transparent (alpha=0), right half solid cyan (alpha=255)
  const halfAlphaPng = makePng(400, 200, (x) => (x < 200 ? [0, 0, 0, 0] : [38, 189, 248, 255]));
  // 64x64 nine-patch background PNG: bright border (10px), dark navy center
  const bgNinePatchPng = makePng(64, 64, (x, y) =>
    x < 10 || x >= 54 || y < 10 || y >= 54 ? [250, 180, 40, 255] : [18, 42, 74, 255],
  );
  const slide1Png = makePng(240, 160, (_x, y) => [40, 120 + (y % 80), 220, 255]);
  const slide2Png = makePng(240, 160, (x) => [220, 90 + (x % 80), 60, 255]);

  return {
    halfAlphaPng,
    bgNinePatchPng,
    slide1Png,
    slide2Png,
    clipMp4,
    liveFlv,
    hlsPlaylist: hls.playlist,
    hlsInitMp4: hls.initMp4,
    hlsSegM4s: hls.segM4s,
    twoPagePdf: makeTwoPagePdf(),
    shortWav: makeShortWav(0.7),
  };
}
