import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { readRuntimeEnv } from "./harness";

export type CellScalar = string | number | boolean | null | undefined;

export interface XlsxSheetInput {
  name: string;
  rows: CellScalar[][];
}

export interface GeneratedFixture {
  filename: string;
  filePath: string;
  buffer: Buffer;
}

export interface SqliteFixtureTableDef {
  name: string;
  columnsSql: string;
  rows: Array<Array<string | number | null>>;
}

export interface SqliteFixtureOptions {
  tables?: SqliteFixtureTableDef[];
}

function resolveTargetDir(dir?: string): string {
  if (dir && dir.trim().length > 0) {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  const env = readRuntimeEnv();
  const fallback =
    env.fixturesDir && env.fixturesDir.trim().length > 0
      ? env.fixturesDir
      : env.runDir && env.runDir.trim().length > 0
        ? path.join(env.runDir, "fixtures")
        : "";
  if (!fallback) {
    throw new Error(
      "dataFixtures: target dir is required when RuntimeEnv has no runDir/fixturesDir.",
    );
  }
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

function writeFixtureFile(dir: string | undefined, filename: string, buffer: Buffer): GeneratedFixture {
  const targetDir = resolveTargetDir(dir);
  const filePath = path.join(targetDir, filename);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buffer);
  return { filename, filePath, buffer };
}

// ============================================================================
// Minimal Pure-Node ZIP + OpenXML (.xlsx) Builder
// ============================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = (CRC32_TABLE[(c ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipArchive(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed);
    const crc = crc32(uncompressed);

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBuf.copy(localHeader, 30);

    localParts.push(localHeader, compressed);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function colIndexToLetter(colIdx: number): string {
  let n = colIdx + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

const DEFAULT_XLSX_SHEETS: XlsxSheetInput[] = [
  {
    name: "Sales",
    rows: [
      ["region", "category", "amount", "orders"],
      ["华东", "服务器", 420.5, 18],
      ["华南", "存储设备", 310, 12],
      ["华北", "网络设备", 360, 21],
    ],
  },
  {
    name: "KPI",
    rows: [
      ["metric", "target", "actual", "achieved"],
      ["营收", 1000, 1090.5, true],
      ["订单", 40, 51, true],
    ],
  },
];

export function createMultiSheetXlsx(
  dir?: string,
  filename = "multi_sheet.xlsx",
  sheets: XlsxSheetInput[] = DEFAULT_XLSX_SHEETS,
): GeneratedFixture {
  const effectiveSheets = sheets.length > 0 ? sheets : [{ name: "Sheet1", rows: [] }];
  const sharedStrings: string[] = [];
  const sharedStringIndex = new Map<string, number>();

  const internString = (text: string): number => {
    const existing = sharedStringIndex.get(text);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(text);
    sharedStringIndex.set(text, idx);
    return idx;
  };

  const sheetXmlEntries: Array<{ name: string; data: Buffer }> = [];
  const sheetOverrides: string[] = [];
  const workbookRelXmls: string[] = [];
  const workbookSheetXmls: string[] = [];

  effectiveSheets.forEach((sheet, sheetIdx) => {
    const sheetNum = sheetIdx + 1;
    const rId = `rId${sheetNum}`;
    const relTarget = `worksheets/sheet${sheetNum}.xml`;
    const partName = `/xl/${relTarget}`;

    sheetOverrides.push(
      `<Override PartName="${partName}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    );
    workbookRelXmls.push(
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${relTarget}"/>`,
    );
    workbookSheetXmls.push(
      `<sheet name="${escapeXml(sheet.name)}" sheetId="${sheetNum}" r:id="${rId}"/>`,
    );

    const rowXmlParts: string[] = [];
    sheet.rows.forEach((row, rIdx) => {
      const rowNum = rIdx + 1;
      const cellParts: string[] = [];
      row.forEach((val, cIdx) => {
        if (val === null || val === undefined) return;
        const ref = `${colIndexToLetter(cIdx)}${rowNum}`;
        if (typeof val === "number" && Number.isFinite(val)) {
          cellParts.push(`<c r="${ref}"><v>${val}</v></c>`);
        } else if (typeof val === "boolean") {
          cellParts.push(`<c r="${ref}" t="b"><v>${val ? 1 : 0}</v></c>`);
        } else {
          const sIdx = internString(String(val));
          cellParts.push(`<c r="${ref}" t="s"><v>${sIdx}</v></c>`);
        }
      });
      if (cellParts.length > 0) {
        rowXmlParts.push(`<row r="${rowNum}">${cellParts.join("")}</row>`);
      }
    });

    const sheetXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<sheetData>${rowXmlParts.join("")}</sheetData>` +
      `</worksheet>`;

    sheetXmlEntries.push({
      name: `xl/${relTarget}`,
      data: Buffer.from(sheetXml, "utf8"),
    });
  });

  const sharedStringsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">` +
    sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join("") +
    `</sst>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
    sheetOverrides.join("") +
    `</Types>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>${workbookSheetXmls.join("")}</sheets>` +
    `</workbook>`;

  const sharedStringsRelId = `rId${effectiveSheets.length + 1}`;
  const workbookRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    workbookRelXmls.join("") +
    `<Relationship Id="${sharedStringsRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
    `</Relationships>`;

  const zipBuf = buildZipArchive([
    { name: "[Content_Types].xml", data: Buffer.from(contentTypesXml, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rootRelsXml, "utf8") },
    { name: "xl/workbook.xml", data: Buffer.from(workbookXml, "utf8") },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(workbookRelsXml, "utf8") },
    { name: "xl/sharedStrings.xml", data: Buffer.from(sharedStringsXml, "utf8") },
    ...sheetXmlEntries,
  ]);

  return writeFixtureFile(dir, filename, zipBuf);
}

export function createEmptySheetXlsx(
  dir?: string,
  filename = "empty_sheet.xlsx",
): GeneratedFixture {
  return createMultiSheetXlsx(dir, filename, [{ name: "EmptySheet", rows: [] }]);
}

export function createLargeXlsx(
  dir?: string,
  filename = "large_rows.xlsx",
  rowCount = 1500,
): GeneratedFixture {
  const rows: CellScalar[][] = [["id", "region", "metric", "value"]];
  const regions = ["华东", "华南", "华北", "西南"];
  for (let i = 1; i <= rowCount; i += 1) {
    rows.push([i, regions[i % regions.length] ?? "华东", `M-${i}`, (i * 17) % 1000]);
  }
  return createMultiSheetXlsx(dir, filename, [
    { name: "LargeMetrics", rows },
    {
      name: "Summary",
      rows: [
        ["total_rows", "status"],
        [rowCount, "ok"],
      ],
    },
  ]);
}

export function createCorruptXlsx(
  dir?: string,
  filename = "corrupt.xlsx",
): GeneratedFixture {
  return writeFixtureFile(
    dir,
    filename,
    Buffer.from("CORRUPT_NOT_A_ZIP_XLSX_PAYLOAD", "utf8"),
  );
}

// ============================================================================
// Pure-Node OLE2 CFBF + BIFF8 (.xls) Builder
// ============================================================================

function biffRecord(opcode: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(4);
  header.writeUInt16LE(opcode, 0);
  header.writeUInt16LE(payload.length, 2);
  return payload.length > 0 ? Buffer.concat([header, payload]) : header;
}

function biffBof(substreamType: number): Buffer {
  const buf = Buffer.alloc(16);
  buf.writeUInt16LE(0x0600, 0); // BIFF8
  buf.writeUInt16LE(substreamType, 2); // 0x0005 globals, 0x0010 worksheet
  buf.writeUInt16LE(0x0dbb, 4); // build id
  buf.writeUInt16LE(0x07cc, 6); // build year
  buf.writeUInt32LE(0, 8);
  buf.writeUInt32LE(0x0006, 12);
  return biffRecord(0x0809, buf);
}

function buildOle2CompoundFile(workbookStream: Buffer): Buffer {
  const SECTOR_SIZE = 512;
  const ENDOFCHAIN = 0xfffffffe;
  const FREESECT = 0xffffffff;
  const FATSECT = 0xfffffffd;

  // Pad stream to >= 4096 bytes so OLE2 stores it in regular sectors (no mini-stream needed)
  const minStreamLen = Math.max(4096, Math.ceil(workbookStream.length / SECTOR_SIZE) * SECTOR_SIZE);
  const paddedWorkbook = Buffer.alloc(minStreamLen, 0);
  workbookStream.copy(paddedWorkbook);

  const wbSectorCount = paddedWorkbook.length / SECTOR_SIZE;
  const entriesPerFatSector = SECTOR_SIZE / 4; // 128

  // Layout:
  // Sector 0: Directory
  // Sectors 1..F: FAT sectors
  // Sectors 1+F .. 1+F+wbSectorCount-1: Workbook stream
  let fatSectorCount = 1;
  while (1 + fatSectorCount + wbSectorCount > fatSectorCount * entriesPerFatSector) {
    fatSectorCount += 1;
  }
  if (fatSectorCount > 109) {
    throw new Error("createBiff8Xls: workbook exceeds 109 DIFAT header slots");
  }

  const wbStartSector = 1 + fatSectorCount;
  const totalSectors = wbStartSector + wbSectorCount;

  // Header (512 bytes)
  const header = Buffer.alloc(SECTOR_SIZE, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(0x003e, 24); // minor version
  header.writeUInt16LE(0x0003, 26); // major version 3 (512-byte sectors)
  header.writeUInt16LE(0xfffe, 28); // little-endian
  header.writeUInt16LE(9, 30); // sector shift 2^9 = 512
  header.writeUInt16LE(6, 32); // mini sector shift 2^6 = 64
  header.writeUInt32LE(0, 40); // directory sector count (0 for v3)
  header.writeUInt32LE(fatSectorCount, 44);
  header.writeUInt32LE(0, 48); // first directory sector = 0
  header.writeUInt32LE(0, 52);
  header.writeUInt32LE(4096, 56); // mini stream cutoff
  header.writeUInt32LE(ENDOFCHAIN, 60); // first miniFAT sector
  header.writeUInt32LE(0, 64); // miniFAT sector count
  header.writeUInt32LE(ENDOFCHAIN, 68); // first DIFAT sector
  header.writeUInt32LE(0, 72); // DIFAT sector count

  for (let i = 0; i < 109; i += 1) {
    header.writeUInt32LE(i < fatSectorCount ? 1 + i : FREESECT, 76 + i * 4);
  }

  // Sector 0: Directory (4 x 128-byte entries)
  const dirSector = Buffer.alloc(SECTOR_SIZE, 0);
  const writeDirEntry = (
    slot: number,
    name: string,
    objType: number,
    left: number,
    right: number,
    child: number,
    startSector: number,
    size: number,
  ) => {
    const base = slot * 128;
    if (name.length > 0) {
      const nameUtf16 = Buffer.from(`${name}\0`, "utf16le");
      nameUtf16.copy(dirSector, base);
      dirSector.writeUInt16LE(nameUtf16.length, base + 64);
    }
    dirSector.writeUInt8(objType, base + 66);
    dirSector.writeUInt8(1, base + 67); // black RB-tree node
    dirSector.writeInt32LE(left, base + 68);
    dirSector.writeInt32LE(right, base + 72);
    dirSector.writeInt32LE(child, base + 76);
    dirSector.writeUInt32LE(startSector >>> 0, base + 116);
    dirSector.writeUInt32LE(size >>> 0, base + 120);
  };

  writeDirEntry(0, "Root Entry", 5, -1, -1, 1, ENDOFCHAIN, 0);
  writeDirEntry(1, "Workbook", 2, -1, -1, -1, wbStartSector, paddedWorkbook.length);
  writeDirEntry(2, "", 0, -1, -1, -1, 0, 0);
  writeDirEntry(3, "", 0, -1, -1, -1, 0, 0);

  // FAT sectors (sectors 1..fatSectorCount)
  const fatBuf = Buffer.alloc(fatSectorCount * SECTOR_SIZE);
  fatBuf.fill(0xff);
  const setFat = (secIdx: number, val: number) => {
    fatBuf.writeUInt32LE(val >>> 0, secIdx * 4);
  };
  setFat(0, ENDOFCHAIN);
  for (let i = 0; i < fatSectorCount; i += 1) {
    setFat(1 + i, FATSECT);
  }
  for (let i = 0; i < wbSectorCount; i += 1) {
    const sec = wbStartSector + i;
    setFat(sec, i === wbSectorCount - 1 ? ENDOFCHAIN : sec + 1);
  }
  for (let s = totalSectors; s < fatSectorCount * entriesPerFatSector; s += 1) {
    setFat(s, FREESECT);
  }

  return Buffer.concat([header, dirSector, fatBuf, paddedWorkbook]);
}

const DEFAULT_XLS_ROWS: CellScalar[][] = [
  ["region", "category", "amount", "orders"],
  ["华东", "服务器", 420.5, 18],
  ["华南", "存储设备", 310, 12],
  ["华北", "网络设备", 360, 21],
];

export function createBiff8Xls(
  dir?: string,
  filename = "legacy.xls",
  rows: CellScalar[][] = DEFAULT_XLS_ROWS,
): GeneratedFixture {
  const globalsBof = biffBof(0x0005);

  const codepagePayload = Buffer.alloc(2);
  codepagePayload.writeUInt16LE(1200, 0); // UTF-16LE
  const codepageRec = biffRecord(0x0042, codepagePayload);

  const datemodePayload = Buffer.alloc(2);
  datemodePayload.writeUInt16LE(0, 0); // 1900 date system
  const datemodeRec = biffRecord(0x0022, datemodePayload);

  const sheetName = "Sheet1";
  const sheetNameBytes = Buffer.from(sheetName, "ascii");
  const boundsheetTemplate = Buffer.alloc(8 + sheetNameBytes.length);
  boundsheetTemplate.writeUInt32LE(0, 0); // lbPlyPos placeholder
  boundsheetTemplate.writeUInt16LE(0, 4); // hsState = visible, dt = worksheet
  boundsheetTemplate.writeUInt8(sheetNameBytes.length, 6);
  boundsheetTemplate.writeUInt8(0x00, 7); // 8-bit compressed string
  sheetNameBytes.copy(boundsheetTemplate, 8);
  const boundsheetRec = biffRecord(0x0085, boundsheetTemplate);

  const eofRec = biffRecord(0x000a);

  const globalsPrefix = Buffer.concat([globalsBof, codepageRec, datemodeRec]);
  const lbPlyPos = globalsPrefix.length + boundsheetRec.length + eofRec.length;

  // Patch lbPlyPos inside boundsheetRec (4-byte record header + offset 0)
  boundsheetRec.writeUInt32LE(lbPlyPos, 4);

  // Worksheet substream
  const sheetBof = biffBof(0x0010);
  const maxCols = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const dimPayload = Buffer.alloc(14);
  dimPayload.writeUInt32LE(0, 0);
  dimPayload.writeUInt32LE(rows.length, 4);
  dimPayload.writeUInt16LE(0, 8);
  dimPayload.writeUInt16LE(maxCols, 10);
  dimPayload.writeUInt16LE(0, 12);
  const dimRec = biffRecord(0x0200, dimPayload);

  const cellRecs: Buffer[] = [];
  rows.forEach((row, rIdx) => {
    row.forEach((val, cIdx) => {
      if (val === null || val === undefined) return;
      if (typeof val === "number" && Number.isFinite(val)) {
        const p = Buffer.alloc(14);
        p.writeUInt16LE(rIdx, 0);
        p.writeUInt16LE(cIdx, 2);
        p.writeUInt16LE(0, 4);
        p.writeDoubleLE(val, 6);
        cellRecs.push(biffRecord(0x0203, p)); // NUMBER
      } else if (typeof val === "boolean") {
        const p = Buffer.alloc(8);
        p.writeUInt16LE(rIdx, 0);
        p.writeUInt16LE(cIdx, 2);
        p.writeUInt16LE(0, 4);
        p.writeUInt8(val ? 1 : 0, 6);
        p.writeUInt8(0, 7);
        cellRecs.push(biffRecord(0x0205, p)); // BOOLERR
      } else {
        const text = String(val);
        const utf16 = Buffer.from(text, "utf16le");
        const p = Buffer.alloc(9 + utf16.length);
        p.writeUInt16LE(rIdx, 0);
        p.writeUInt16LE(cIdx, 2);
        p.writeUInt16LE(0, 4);
        p.writeUInt16LE(text.length, 6); // char count
        p.writeUInt8(0x01, 8); // fHighByte = 1 (UTF-16LE)
        utf16.copy(p, 9);
        cellRecs.push(biffRecord(0x0204, p)); // LABEL
      }
    });
  });

  const workbookStream = Buffer.concat([
    globalsPrefix,
    boundsheetRec,
    eofRec,
    sheetBof,
    dimRec,
    ...cellRecs,
    eofRec,
  ]);

  return writeFixtureFile(dir, filename, buildOle2CompoundFile(workbookStream));
}

export function createCorruptXls(
  dir?: string,
  filename = "corrupt.xls",
): GeneratedFixture {
  return writeFixtureFile(
    dir,
    filename,
    Buffer.from("CORRUPT_NOT_AN_OLE2_XLS_FILE", "utf8"),
  );
}

// ============================================================================
// CSV & JSON Generators
// ============================================================================

const DEFAULT_CSV_CONTENT =
  "region,category,amount,orders\n华东,服务器,420.5,18\n华南,存储设备,310,12\n华北,网络设备,360,21\n";

export function createCsvFixture(
  dir?: string,
  filename = "data.csv",
  content: string = DEFAULT_CSV_CONTENT,
): GeneratedFixture {
  return writeFixtureFile(dir, filename, Buffer.from(content, "utf8"));
}

export function createNonUtf8CsvFixture(
  dir?: string,
  filename = "gbk_invalid.csv",
): GeneratedFixture {
  // GBK-encoded bytes for "测试,值\n甲,100\n" — guaranteed invalid UTF-8
  const gbkBytes = Buffer.from([
    0xb2, 0xe2, 0xca, 0xd4, 0x2c, 0xd6, 0xb5, 0x0a,
    0xbc, 0xd7, 0x2c, 0x31, 0x30, 0x30, 0x0a,
  ]);
  return writeFixtureFile(dir, filename, gbkBytes);
}

export function createEmptyCsvFixture(
  dir?: string,
  filename = "empty.csv",
  headerOnly = false,
): GeneratedFixture {
  const content = headerOnly ? "region,category,amount\n" : "";
  return writeFixtureFile(dir, filename, Buffer.from(content, "utf8"));
}

const DEFAULT_JSON_DATA = [
  { region: "华东", category: "服务器", amount: 420.5, orders: 18 },
  { region: "华南", category: "存储设备", amount: 310, orders: 12 },
  { region: "华北", category: "网络设备", amount: 360, orders: 21 },
];

export function createJsonFixture(
  dir?: string,
  filename = "data.json",
  data: unknown = DEFAULT_JSON_DATA,
): GeneratedFixture {
  return writeFixtureFile(dir, filename, Buffer.from(JSON.stringify(data, null, 2), "utf8"));
}

export function createMalformedJsonFixture(
  dir?: string,
  filename = "malformed.json",
): GeneratedFixture {
  return writeFixtureFile(dir, filename, Buffer.from('{"broken": [1, 2,', "utf8"));
}

// ============================================================================
// SQLite (.db) Generator via Python stdlib sqlite3
// ============================================================================

const DEFAULT_SQLITE_TABLES: SqliteFixtureTableDef[] = [
  {
    name: "sensors",
    columnsSql:
      "id INTEGER PRIMARY KEY, code TEXT NOT NULL, zone TEXT NOT NULL, temp REAL NOT NULL, active INTEGER NOT NULL",
    rows: [
      [1, "S-101", "A区机房", 23.5, 1],
      [2, "S-102", "A区机房", 27.9, 1],
      [3, "S-201", "B区配电", 31.4, 1],
      [4, "S-301", "C区冷却", 19.2, 0],
    ],
  },
  {
    name: "alerts",
    columnsSql:
      "id INTEGER PRIMARY KEY, sensor_code TEXT NOT NULL, severity TEXT NOT NULL, message TEXT NOT NULL",
    rows: [
      [1, "S-102", "warning", "温度接近阈值"],
      [2, "S-201", "critical", "温度超过30度"],
      [3, "S-301", "info", "传感器离线"],
    ],
  },
  {
    name: "empty_table",
    columnsSql: "id INTEGER PRIMARY KEY, note TEXT, created_at TEXT",
    rows: [],
  },
];

export function createSqliteDbFixture(
  dir?: string,
  filename = "warehouse.db",
  options: SqliteFixtureOptions = {},
): GeneratedFixture {
  const targetDir = resolveTargetDir(dir);
  const filePath = path.join(targetDir, filename);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    fs.rmSync(filePath, { force: true });
  }

  const tables = options.tables ?? DEFAULT_SQLITE_TABLES;
  const pyScript = [
    "import json, sqlite3, sys",
    "db_path = sys.argv[1]",
    "tables = json.loads(sys.argv[2])",
    "conn = sqlite3.connect(db_path)",
    "try:",
    "    cur = conn.cursor()",
    "    for t in tables:",
    "        t_name = t['name'].replace('\"', '\"\"')",
    "        cur.execute(f'CREATE TABLE \"{t_name}\" ({t[\"columnsSql\"]})')",
    "        rows = t.get('rows', [])",
    "        if rows:",
    "            placeholders = ','.join(['?'] * len(rows[0]))",
    "            cur.executemany(f'INSERT INTO \"{t_name}\" VALUES ({placeholders})', rows)",
    "    conn.commit()",
    "finally:",
    "    conn.close()",
  ].join("\n");

  execFileSync("python3", ["-c", pyScript, filePath, JSON.stringify(tables)], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  const buffer = fs.readFileSync(filePath);
  return { filename, filePath, buffer };
}

export function createCorruptSqliteFixture(
  dir?: string,
  filename = "corrupt.db",
): GeneratedFixture {
  return writeFixtureFile(
    dir,
    filename,
    Buffer.from("NOT_A_VALID_SQLITE_FORMAT_3_DATABASE", "utf8"),
  );
}
