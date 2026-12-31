// A tiny ZIP writer and reader, without compression (photos are already
// compressed). The backup opens on any computer as normal files.

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n >>> 0;
});

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ TABLE[(crc ^ bytes[i]) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

const LIMIT = 0xffffffff;

export class ZipWriter {
  parts = [];
  entries = [];
  offset = 0;

  add(name, buffer) {
    const bytes = new Uint8Array(buffer);
    const encoded = new TextEncoder().encode(name);
    const common = new DataView(new ArrayBuffer(26));
    common.setUint16(0, 20, true); // version needed
    common.setUint16(2, 0x0800, true); // names are UTF-8
    common.setUint16(8, 0x21, true); // 1 Jan 1980, ZIP's zero date
    common.setUint32(10, crc32(bytes), true);
    common.setUint32(14, bytes.length, true);
    common.setUint32(18, bytes.length, true);
    common.setUint16(22, encoded.length, true);
    const commonBytes = new Uint8Array(common.buffer);

    if (this.offset + bytes.length + 1e6 > LIMIT) throw new Error('This backup is over 4 GB.');
    this.entries.push({ encoded, commonBytes, offset: this.offset });
    // Wrapping in a Blob lets the browser move finished photos out of memory.
    this.parts.push(new Blob([Uint8Array.of(0x50, 0x4b, 3, 4), commonBytes, encoded, bytes]));
    this.offset += 30 + encoded.length + bytes.length;
  }

  finish() {
    const start = this.offset;
    let size = 0;
    for (const { encoded, commonBytes, offset } of this.entries) {
      const tail = new DataView(new ArrayBuffer(14));
      tail.setUint32(10, offset, true);
      this.parts.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0), commonBytes, new Uint8Array(tail.buffer), encoded);
      size += 46 + encoded.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.entries.length, true);
    end.setUint16(10, this.entries.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, start, true);
    this.parts.push(new Uint8Array(end.buffer));
    return new Blob(this.parts, { type: 'application/zip' });
  }
}

const NOT_OURS = 'This is not a backup from this app.';

// Returns Map(name -> async () => ArrayBuffer). Only the index is read up front.
export async function readZip(file) {
  const tailStart = Math.max(0, file.size - 66000);
  const tail = new DataView(await file.slice(tailStart).arrayBuffer());
  let at = tail.byteLength - 22;
  while (at >= 0 && tail.getUint32(at, true) !== 0x06054b50) at--;
  if (at < 0) throw new Error(NOT_OURS);
  const count = tail.getUint16(at + 10, true);
  const size = tail.getUint32(at + 12, true);
  const start = tail.getUint32(at + 16, true);
  const index = new DataView(await file.slice(start, start + size).arrayBuffer());

  const files = new Map();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > index.byteLength || index.getUint32(p, true) !== 0x02014b50) throw new Error(NOT_OURS);
    const method = index.getUint16(p + 10, true);
    const crc = index.getUint32(p + 16, true);
    const length = index.getUint32(p + 20, true);
    const nameLength = index.getUint16(p + 28, true);
    const skip = index.getUint16(p + 30, true) + index.getUint16(p + 32, true);
    const offset = index.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(index.buffer, p + 46, nameLength));
    p += 46 + nameLength + skip;
    files.set(name, async () => {
      if (method !== 0) throw new Error('This backup was re-zipped by another program. Use the original file.');
      const head = new DataView(await file.slice(offset, offset + 30).arrayBuffer());
      const from = offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
      const buffer = await file.slice(from, from + length).arrayBuffer();
      if (buffer.byteLength !== length || crc32(new Uint8Array(buffer)) !== crc)
        throw new Error(`The backup is damaged (${name}).`);
      return buffer;
    });
  }
  return files;
}
