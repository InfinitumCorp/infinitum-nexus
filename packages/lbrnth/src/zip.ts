import { crc32 } from "node:zlib";

/** One file for {@link zipStore}: a slash-separated path and its bytes. */
export type ZipEntry = { name: string; data: Uint8Array };

// 1 Jan 1980 00:00:00 in MS-DOS time and date, so identical content always gives an identical archive.
const DOS_TIME = 0, DOS_DATE = (0 << 9) | (1 << 5) | 1;
const UTF8_NAME = 0x0800;

/**
 * Build a ZIP archive that stores every file uncompressed (method 0). The output is deterministic: entries keep the
 * given order and carry a fixed timestamp. ZIP64 is not used, so the total must stay under 4 GiB and 65535 entries.
 */
export function zipStore(entries: ReadonlyArray<ZipEntry>): Buffer {
  if (entries.length > 0xffff) throw new RangeError("Too many files for a ZIP archive");
  const parts: Buffer[] = []; const central: Buffer[] = []; let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    if (nameBytes.length > 0xffff) throw new RangeError("File name too long for a ZIP archive");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(UTF8_NAME, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(DOS_TIME, 10); local.writeUInt16LE(DOS_DATE, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26); local.writeUInt16LE(0, 28);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(20, 6); head.writeUInt16LE(UTF8_NAME, 8); head.writeUInt16LE(0, 10);
    head.writeUInt16LE(DOS_TIME, 12); head.writeUInt16LE(DOS_DATE, 14); head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(data.length, 20); head.writeUInt32LE(data.length, 24); head.writeUInt16LE(nameBytes.length, 28);
    head.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([head, nameBytes]));
    parts.push(local, nameBytes, Buffer.from(data));
    offset += 30 + nameBytes.length + data.length;
    if (offset > 0xfffffff0) throw new RangeError("ZIP archive too large");
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}
