import net, { type AddressInfo, type Socket } from "node:net";

export interface DbMockServerHandle {
  host: string;
  port: number;
  stop: () => Promise<void>;
}

export interface PostgresMockOptions {
  rejectAuth?: boolean;
  errorMessage?: string;
}

export interface MssqlMockOptions {
  rejectLogin?: boolean;
  errorMessage?: string;
}

export interface MongoMockOptions {
  rejectAuth?: boolean;
  errorMessage?: string;
}

export async function getClosedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo | null;
      if (!addr) {
        server.close(() => reject(new Error("getClosedPort: failed to resolve address")));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

async function listenEphemeralServer(
  onConnection: (socket: Socket) => void,
): Promise<{ server: net.Server; host: string; port: number; sockets: Set<Socket> }> {
  const sockets = new Set<Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => sockets.delete(socket));
    onConnection(socket);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo | null;
  if (!addr) {
    throw new Error("Failed to resolve ephemeral DB mock server address");
  }
  return { server, host: "127.0.0.1", port: addr.port, sockets };
}

function makeStopHandle(
  server: net.Server,
  sockets: Set<Socket>,
): () => Promise<void> {
  return async () => {
    for (const sock of sockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    sockets.clear();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };
}

// ============================================================================
// PostgreSQL v3 Wire Test Double
// ============================================================================

function pgPacket(tag: string, payload: Buffer): Buffer {
  const out = Buffer.alloc(5 + payload.length);
  out.write(tag, 0, 1, "ascii");
  out.writeInt32BE(4 + payload.length, 1);
  payload.copy(out, 5);
  return out;
}

function pgAuthCleartext(): Buffer {
  const payload = Buffer.alloc(4);
  payload.writeInt32BE(3, 0); // AuthenticationCleartextPassword
  return pgPacket("R", payload);
}

function pgAuthOk(): Buffer {
  const payload = Buffer.alloc(4);
  payload.writeInt32BE(0, 0); // AuthenticationOk
  return pgPacket("R", payload);
}

function pgReadyForQuery(txStatus: "I" | "T" = "I"): Buffer {
  return pgPacket("Z", Buffer.from(txStatus, "ascii"));
}

function pgErrorResponse(code: string, message: string): Buffer {
  const fields = Buffer.concat([
    Buffer.from(`SERROR\0`, "utf8"),
    Buffer.from(`C${code}\0`, "utf8"),
    Buffer.from(`M${message}\0`, "utf8"),
    Buffer.from([0]),
  ]);
  return pgPacket("E", fields);
}

function pgEmptyPacket(tag: string): Buffer {
  return pgPacket(tag, Buffer.alloc(0));
}

function pgParameterStatus(name: string, value: string): Buffer {
  return pgPacket("S", Buffer.from(`${name}\0${value}\0`, "utf8"));
}

function pgBackendKeyData(pid: number, secret: number): Buffer {
  const payload = Buffer.alloc(8);
  payload.writeInt32BE(pid, 0);
  payload.writeInt32BE(secret, 4);
  return pgPacket("K", payload);
}

function pgParameterDescription(paramOids: number[]): Buffer {
  const payload = Buffer.alloc(2 + paramOids.length * 4);
  payload.writeInt16BE(paramOids.length, 0);
  paramOids.forEach((oid, idx) => {
    payload.writeInt32BE(oid, 2 + idx * 4);
  });
  return pgPacket("t", payload);
}

interface PgMockCol {
  name: string;
  oid: number; // 23 = INT4, 25 = TEXT, 701 = FLOAT8
  size: number;
}

interface PgMockResult {
  commandTag: string;
  columns: PgMockCol[];
  rows: Array<Array<string | number>>;
}

function pgRowDescription(columns: PgMockCol[], resultFormats: number[]): Buffer {
  const parts: Buffer[] = [];
  const countBuf = Buffer.alloc(2);
  countBuf.writeInt16BE(columns.length, 0);
  parts.push(countBuf);

  columns.forEach((col, idx) => {
    const formatCode =
      resultFormats.length === 1
        ? (resultFormats[0] ?? 0)
        : (resultFormats[idx] ?? 0);
    const nameBuf = Buffer.from(`${col.name}\0`, "utf8");
    const meta = Buffer.alloc(18);
    meta.writeInt32BE(0, 0); // table oid
    meta.writeInt16BE(0, 4); // col attr
    meta.writeInt32BE(col.oid, 6); // type oid
    meta.writeInt16BE(col.size, 10); // type size
    meta.writeInt32BE(-1, 12); // type mod
    meta.writeInt16BE(formatCode, 16); // 0=text, 1=binary
    parts.push(nameBuf, meta);
  });

  return pgPacket("T", Buffer.concat(parts));
}

function pgDataRow(
  columns: PgMockCol[],
  row: Array<string | number>,
  resultFormats: number[],
): Buffer {
  const parts: Buffer[] = [];
  const countBuf = Buffer.alloc(2);
  countBuf.writeInt16BE(columns.length, 0);
  parts.push(countBuf);

  columns.forEach((col, idx) => {
    const formatCode =
      resultFormats.length === 1
        ? (resultFormats[0] ?? 0)
        : (resultFormats[idx] ?? 0);
    const val = row[idx];
    let valBuf: Buffer;
    if (formatCode === 1 && col.oid === 23) {
      valBuf = Buffer.alloc(4);
      valBuf.writeInt32BE(Number(val ?? 0), 0);
    } else if (formatCode === 1 && col.oid === 701) {
      valBuf = Buffer.alloc(8);
      valBuf.writeDoubleBE(Number(val ?? 0), 0);
    } else {
      valBuf = Buffer.from(String(val ?? ""), "utf8");
    }
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeInt32BE(valBuf.length, 0);
    parts.push(lenBuf, valBuf);
  });

  return pgPacket("D", Buffer.concat(parts));
}

function pgCommandComplete(tag: string): Buffer {
  return pgPacket("C", Buffer.from(`${tag}\0`, "utf8"));
}

function resolvePgResultForSql(sql: string): PgMockResult {
  const trimmed = sql.trim();
  if (/^\s*BEGIN\b/i.test(trimmed)) {
    return { commandTag: "BEGIN", columns: [], rows: [] };
  }
  if (/^\s*ROLLBACK\b/i.test(trimmed)) {
    return { commandTag: "ROLLBACK", columns: [], rows: [] };
  }
  if (/^\s*SET\b/i.test(trimmed)) {
    return { commandTag: "SET", columns: [], rows: [] };
  }
  if (/set_config\s*\(/i.test(trimmed)) {
    return {
      commandTag: "SELECT 1",
      columns: [{ name: "set_config", oid: 25, size: -1 }],
      rows: [["UTF8"]],
    };
  }
  if (/\bpg_database\b/i.test(trimmed)) {
    return {
      commandTag: "SELECT 2",
      columns: [{ name: "datname", oid: 25, size: -1 }],
      rows: [["postgres"], ["e2e_mock_db"]],
    };
  }
  if (/information_schema\.schemata/i.test(trimmed)) {
    return {
      commandTag: "SELECT 1",
      columns: [{ name: "schema_name", oid: 25, size: -1 }],
      rows: [["public"]],
    };
  }
  if (/information_schema\.tables/i.test(trimmed) && /\btable_type\b/i.test(trimmed)) {
    return {
      commandTag: "SELECT 2",
      columns: [
        { name: "table_name", oid: 25, size: -1 },
        { name: "table_type", oid: 25, size: -1 },
      ],
      rows: [
        ["sensors", "BASE TABLE"],
        ["v_sensors", "VIEW"],
      ],
    };
  }
  if (/information_schema\.tables/i.test(trimmed)) {
    return {
      commandTag: "SELECT 2",
      columns: [{ name: "table_name", oid: 25, size: -1 }],
      rows: [["sensors"], ["v_sensors"]],
    };
  }
  if (/information_schema\.columns/i.test(trimmed)) {
    return {
      commandTag: "SELECT 3",
      columns: [{ name: "column_name", oid: 25, size: -1 }],
      rows: [["id"], ["device"], ["temp"]],
    };
  }
  return {
    commandTag: "SELECT 2",
    columns: [
      { name: "id", oid: 23, size: 4 },
      { name: "device", oid: 25, size: -1 },
      { name: "temp", oid: 701, size: 8 },
    ],
    rows: [
      [1, "pg-sensor-01", 24.5],
      [2, "pg-sensor-02", 26.8],
    ],
  };
}

function readCString(buf: Buffer, offset: number): { text: string; nextOffset: number } {
  const zeroIdx = buf.indexOf(0x00, offset);
  if (zeroIdx === -1) {
    return { text: buf.toString("utf8", offset), nextOffset: buf.length };
  }
  return { text: buf.toString("utf8", offset, zeroIdx), nextOffset: zeroIdx + 1 };
}

export async function startPostgresMockServer(
  options: PostgresMockOptions = {},
): Promise<DbMockServerHandle> {
  const rejectAuth = options.rejectAuth ?? true;
  const errorMessage =
    options.errorMessage ?? "password authentication failed for user (E2E mock)";

  const { server, host, port, sockets } = await listenEphemeralServer((socket) => {
    let startupDone = false;
    let buffer = Buffer.alloc(0);
    let txStatus: "I" | "T" = "I";
    const statements = new Map<string, { sql: string; paramOids: number[] }>();
    const portals = new Map<string, { sql: string; resultFormats: number[] }>();

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);

      while (buffer.length > 0) {
        if (!startupDone) {
          if (buffer.length < 8) return;
          const len = buffer.readInt32BE(0);
          if (len < 8 || buffer.length < len) return;
          const code = buffer.readInt32BE(4);
          buffer = buffer.subarray(len);

          // SSLRequest (80877103)
          if (code === 80877103) {
            socket.write(Buffer.from("N", "ascii"));
            continue;
          }

          // StartupMessage (196608 = v3.0)
          startupDone = true;
          socket.write(pgAuthCleartext());
          continue;
        }

        // Regular frontend message: 1 byte type + 4 byte int32 length
        if (buffer.length < 5) return;
        const msgType = String.fromCharCode(buffer[0] ?? 0);
        const msgLen = buffer.readInt32BE(1);
        const totalLen = 1 + msgLen;
        if (msgLen < 4 || buffer.length < totalLen) return;
        const body = buffer.subarray(5, totalLen);
        buffer = buffer.subarray(totalLen);

        if (msgType === "X") {
          socket.end();
          return;
        }

        if (msgType === "p") {
          if (rejectAuth) {
            socket.write(pgErrorResponse("28P01", errorMessage));
            socket.end();
            return;
          }
          socket.write(
            Buffer.concat([
              pgAuthOk(),
              pgParameterStatus("server_version", "16.4"),
              pgParameterStatus("client_encoding", "UTF8"),
              pgParameterStatus("DateStyle", "ISO, MDY"),
              pgParameterStatus("integer_datetimes", "on"),
              pgParameterStatus("TimeZone", "UTC"),
              pgBackendKeyData(1001, 2002),
              pgReadyForQuery(),
            ]),
          );
          continue;
        }

        if (rejectAuth) {
          if (msgType === "Q" || msgType === "S") {
            socket.write(
              Buffer.concat([
                pgErrorResponse("0A000", "E2E mock PG server: query execution not enabled"),
                pgReadyForQuery(),
              ]),
            );
          }
          continue;
        }

        if (msgType === "P") {
          const stmt = readCString(body, 0);
          const query = readCString(body, stmt.nextOffset);
          const paramCount =
            query.nextOffset + 2 <= body.length ? body.readInt16BE(query.nextOffset) : 0;
          const paramOids: number[] = [];
          let oidPos = query.nextOffset + 2;
          for (let i = 0; i < paramCount && oidPos + 4 <= body.length; i += 1) {
            const oid = body.readInt32BE(oidPos);
            paramOids.push(oid === 0 ? 25 : oid);
            oidPos += 4;
          }
          statements.set(stmt.text, { sql: query.text, paramOids });
          socket.write(pgEmptyPacket("1")); // ParseComplete
          continue;
        }

        if (msgType === "B") {
          const portal = readCString(body, 0);
          const stmt = readCString(body, portal.nextOffset);
          let pos = stmt.nextOffset;
          const pFmtCount = pos + 2 <= body.length ? body.readInt16BE(pos) : 0;
          pos += 2 + pFmtCount * 2;
          const pValCount = pos + 2 <= body.length ? body.readInt16BE(pos) : 0;
          pos += 2;
          for (let i = 0; i < pValCount && pos + 4 <= body.length; i += 1) {
            const vLen = body.readInt32BE(pos);
            pos += 4;
            if (vLen > 0) pos += vLen;
          }
          const rFmtCount = pos + 2 <= body.length ? body.readInt16BE(pos) : 0;
          pos += 2;
          const resultFormats: number[] = [];
          for (let i = 0; i < rFmtCount && pos + 2 <= body.length; i += 1) {
            resultFormats.push(body.readInt16BE(pos));
            pos += 2;
          }
          const stmtSql = statements.get(stmt.text)?.sql ?? "";
          portals.set(portal.text, { sql: stmtSql, resultFormats });
          socket.write(pgEmptyPacket("2")); // BindComplete
          continue;
        }

        if (msgType === "D") {
          const kind = String.fromCharCode(body[0] ?? 0);
          const target = readCString(body, 1).text;
          if (kind === "S") {
            const stmtInfo = statements.get(target) ?? { sql: "", paramOids: [] };
            const res = resolvePgResultForSql(stmtInfo.sql);
            const packets = [pgParameterDescription(stmtInfo.paramOids)];
            if (res.columns.length > 0) {
              packets.push(pgRowDescription(res.columns, [0]));
            } else {
              packets.push(pgEmptyPacket("n")); // NoData
            }
            socket.write(Buffer.concat(packets));
          } else {
            const portalInfo = portals.get(target) ?? { sql: "", resultFormats: [0] };
            const res = resolvePgResultForSql(portalInfo.sql);
            socket.write(
              res.columns.length > 0
                ? pgRowDescription(res.columns, portalInfo.resultFormats)
                : pgEmptyPacket("n"),
            );
          }
          continue;
        }

        if (msgType === "E") {
          const portalName = readCString(body, 0).text;
          const portalInfo = portals.get(portalName) ?? { sql: "", resultFormats: [0] };
          const res = resolvePgResultForSql(portalInfo.sql);
          if (res.commandTag === "BEGIN") txStatus = "T";
          else if (res.commandTag === "ROLLBACK") txStatus = "I";
          const packets: Buffer[] = [];
          for (const row of res.rows) {
            packets.push(pgDataRow(res.columns, row, portalInfo.resultFormats));
          }
          packets.push(pgCommandComplete(res.commandTag));
          socket.write(Buffer.concat(packets));
          continue;
        }

        if (msgType === "C") {
          socket.write(pgEmptyPacket("3")); // CloseComplete
          continue;
        }

        if (msgType === "S") {
          socket.write(pgReadyForQuery(txStatus));
          continue;
        }

        if (msgType === "Q") {
          const sql = readCString(body, 0).text;
          const res = resolvePgResultForSql(sql);
          if (res.commandTag === "BEGIN") txStatus = "T";
          else if (res.commandTag === "ROLLBACK") txStatus = "I";
          const packets: Buffer[] = [];
          if (res.columns.length > 0) {
            packets.push(pgRowDescription(res.columns, [0]));
            for (const row of res.rows) {
              packets.push(pgDataRow(res.columns, row, [0]));
            }
          }
          packets.push(pgCommandComplete(res.commandTag), pgReadyForQuery(txStatus));
          socket.write(Buffer.concat(packets));
        }
      }
    });
  });

  return {
    host,
    port,
    stop: makeStopHandle(server, sockets),
  };
}

// ============================================================================
// SQL Server (TDS 7.x) Wire Test Double
// ============================================================================

function tdsPacket(type: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt8(type, 0);
  header.writeUInt8(0x01, 1); // EOM
  header.writeUInt16BE(8 + payload.length, 2);
  header.writeUInt16BE(0, 4);
  header.writeUInt8(1, 6);
  header.writeUInt8(0, 7);
  return Buffer.concat([header, payload]);
}

function buildTdsPreloginResponse(): Buffer {
  // Minimal PreLogin response tokens: VERSION (0), ENCRYPTION (1), TERMINATOR (0xFF)
  // Header entries: [token(1), offset(2 BE), len(2 BE)] x 2 + 0xFF (1 byte) = 11 bytes
  const headerLen = 11;
  const versionData = Buffer.from([15, 0, 0, 0, 0, 0]); // 6 bytes
  const encryptionData = Buffer.from([0x02]); // ENCRYPT_NOT_SUP

  const entries = Buffer.alloc(headerLen);
  // VERSION
  entries.writeUInt8(0x00, 0);
  entries.writeUInt16BE(headerLen, 1);
  entries.writeUInt16BE(versionData.length, 3);
  // ENCRYPTION
  entries.writeUInt8(0x01, 5);
  entries.writeUInt16BE(headerLen + versionData.length, 6);
  entries.writeUInt16BE(encryptionData.length, 8);
  // TERMINATOR
  entries.writeUInt8(0xff, 10);

  return tdsPacket(0x04, Buffer.concat([entries, versionData, encryptionData]));
}

function buildTdsErrorResponse(message: string): Buffer {
  const msgBytes = Buffer.from(message, "utf16le");
  const serverBytes = Buffer.from("e2e-mssql", "utf16le");

  // ERROR token (0xAA)
  const tokenBodyLen =
    4 + // errNumber
    1 + // state
    1 + // class
    2 + msgBytes.length +
    1 + serverBytes.length +
    1 + // procName len (0)
    4; // lineNumber (TDS 7.2+)

  const errToken = Buffer.alloc(3 + tokenBodyLen);
  let pos = 0;
  errToken.writeUInt8(0xaa, pos);
  pos += 1;
  errToken.writeUInt16LE(tokenBodyLen, pos);
  pos += 2;
  errToken.writeInt32LE(18456, pos); // Login failed
  pos += 4;
  errToken.writeUInt8(1, pos);
  pos += 1;
  errToken.writeUInt8(14, pos);
  pos += 1;
  errToken.writeUInt16LE(message.length, pos);
  pos += 2;
  msgBytes.copy(errToken, pos);
  pos += msgBytes.length;
  errToken.writeUInt8("e2e-mssql".length, pos);
  pos += 1;
  serverBytes.copy(errToken, pos);
  pos += serverBytes.length;
  errToken.writeUInt8(0, pos);
  pos += 1;
  errToken.writeUInt32LE(1, pos);

  // DONE token (0xFD): status=0x0002 (ERROR), curCmd=0, rowCount=0 (8 bytes)
  const doneToken = Buffer.alloc(13);
  doneToken.writeUInt8(0xfd, 0);
  doneToken.writeUInt16LE(0x0002, 1);
  doneToken.writeUInt16LE(0, 3);
  doneToken.writeBigUInt64LE(0n, 5);

  return tdsPacket(0x04, Buffer.concat([errToken, doneToken]));
}

function buildTdsLoginAckResponse(): Buffer {
  const progName = "Microsoft SQL Server";
  const progBytes = Buffer.from(progName, "utf16le");
  const bodyLen = 1 + 4 + 1 + progBytes.length + 4;
  const loginAck = Buffer.alloc(3 + bodyLen);
  let pos = 0;
  loginAck.writeUInt8(0xad, pos); // LOGINACK
  pos += 1;
  loginAck.writeUInt16LE(bodyLen, pos);
  pos += 2;
  loginAck.writeUInt8(1, pos); // interface: SQL_TSQL
  pos += 1;
  loginAck.writeUInt32BE(0x74000004, pos); // TDS 7.4
  pos += 4;
  loginAck.writeUInt8(progName.length, pos);
  pos += 1;
  progBytes.copy(loginAck, pos);
  pos += progBytes.length;
  loginAck.writeUInt8(15, pos); // major
  loginAck.writeUInt8(0, pos + 1); // minor
  loginAck.writeUInt8(0, pos + 2); // buildHi
  loginAck.writeUInt8(0, pos + 3); // buildLo

  // DONE token (0xFD): status=0x0000 (FINAL)
  const doneToken = Buffer.alloc(13);
  doneToken.writeUInt8(0xfd, 0);
  doneToken.writeUInt16LE(0x0000, 1);
  doneToken.writeUInt16LE(0, 3);
  doneToken.writeBigUInt64LE(0n, 5);

  return tdsPacket(0x04, Buffer.concat([loginAck, doneToken]));
}

interface TdsMockColumn {
  name: string;
  kind: "nvarchar" | "int" | "float";
}

function buildTdsQueryResponse(
  columns: TdsMockColumn[],
  rows: Array<Array<string | number>>,
): Buffer {
  const parts: Buffer[] = [];

  // COLMETADATA (0x81)
  const metaHeader = Buffer.alloc(3);
  metaHeader.writeUInt8(0x81, 0);
  metaHeader.writeUInt16LE(columns.length, 1);
  parts.push(metaHeader);

  for (const col of columns) {
    const colNameBytes = Buffer.from(col.name, "utf16le");
    const common = Buffer.alloc(7);
    common.writeUInt32LE(0, 0); // userType
    common.writeUInt16LE(0x0001, 4); // nullable
    if (col.kind === "int") {
      common.writeUInt8(0x26, 6); // INTN
      const typeInfo = Buffer.from([4]); // maxLen=4
      const nameLen = Buffer.from([col.name.length]);
      parts.push(common, typeInfo, nameLen, colNameBytes);
    } else if (col.kind === "float") {
      common.writeUInt8(0x6d, 6); // FLTN
      const typeInfo = Buffer.from([8]); // maxLen=8
      const nameLen = Buffer.from([col.name.length]);
      parts.push(common, typeInfo, nameLen, colNameBytes);
    } else {
      common.writeUInt8(0xe7, 6); // NVARCHAR
      const typeInfo = Buffer.alloc(7);
      typeInfo.writeUInt16LE(8000, 0); // maxLen
      // Standard SQL_Latin1_General_CP1_CI_AS collation (5 bytes)
      typeInfo.set([0x09, 0x04, 0xd0, 0x00, 0x34], 2);
      const nameLen = Buffer.from([col.name.length]);
      parts.push(common, typeInfo, nameLen, colNameBytes);
    }
  }

  // ROW (0xD1)
  for (const row of rows) {
    parts.push(Buffer.from([0xd1]));
    columns.forEach((col, idx) => {
      const val = row[idx];
      if (col.kind === "int") {
        const cell = Buffer.alloc(5);
        cell.writeUInt8(4, 0);
        cell.writeInt32LE(Number(val ?? 0), 1);
        parts.push(cell);
      } else if (col.kind === "float") {
        const cell = Buffer.alloc(9);
        cell.writeUInt8(8, 0);
        cell.writeDoubleLE(Number(val ?? 0), 1);
        parts.push(cell);
      } else {
        const strBytes = Buffer.from(String(val ?? ""), "utf16le");
        const lenBuf = Buffer.alloc(2);
        lenBuf.writeUInt16LE(strBytes.length, 0);
        parts.push(lenBuf, strBytes);
      }
    });
  }

  // DONE (0xFD): status=0x0010 (DONE_COUNT), curCmd=0x00C1 (SELECT)
  const doneToken = Buffer.alloc(13);
  doneToken.writeUInt8(0xfd, 0);
  doneToken.writeUInt16LE(0x0010, 1);
  doneToken.writeUInt16LE(0x00c1, 3);
  doneToken.writeBigUInt64LE(BigInt(rows.length), 5);
  parts.push(doneToken);

  return tdsPacket(0x04, Buffer.concat(parts));
}

function resolveTdsResultForPayload(payload: Buffer): {
  columns: TdsMockColumn[];
  rows: Array<Array<string | number>>;
} {
  // TDS 7.2+ SQL_BATCH / RPC starts with ALL_HEADERS (u32 LE total length).
  const allHeadersLen = payload.length >= 4 ? payload.readUInt32LE(0) : 0;
  const sqlSlice =
    allHeadersLen >= 4 && allHeadersLen < payload.length
      ? payload.subarray(allHeadersLen)
      : payload;
  const textUtf16 = sqlSlice.toString("utf16le");
  const textFull = payload.toString("utf16le");
  const combined = `${textUtf16}\n${textFull}`;

  if (/sys\.databases/i.test(combined)) {
    return {
      columns: [{ name: "name", kind: "nvarchar" }],
      rows: [["master"], ["e2e_mock_db"]],
    };
  }
  if (/INFORMATION_SCHEMA\.TABLES/i.test(combined) && /TABLE_TYPE/i.test(combined)) {
    return {
      columns: [
        { name: "TABLE_SCHEMA", kind: "nvarchar" },
        { name: "TABLE_NAME", kind: "nvarchar" },
        { name: "TABLE_TYPE", kind: "nvarchar" },
      ],
      rows: [
        ["dbo", "sensors", "BASE TABLE"],
        ["dbo", "v_sensors", "VIEW"],
      ],
    };
  }
  if (/INFORMATION_SCHEMA\.TABLES/i.test(combined)) {
    return {
      columns: [
        { name: "TABLE_SCHEMA", kind: "nvarchar" },
        { name: "TABLE_NAME", kind: "nvarchar" },
      ],
      rows: [
        ["dbo", "sensors"],
        ["dbo", "v_sensors"],
      ],
    };
  }
  if (/INFORMATION_SCHEMA\.COLUMNS/i.test(combined)) {
    return {
      columns: [{ name: "COLUMN_NAME", kind: "nvarchar" }],
      rows: [["id"], ["device"], ["temp"]],
    };
  }
  return {
    columns: [
      { name: "id", kind: "int" },
      { name: "device", kind: "nvarchar" },
      { name: "temp", kind: "float" },
    ],
    rows: [
      [1, "mssql-sensor-01", 25.5],
      [2, "mssql-sensor-02", 28.1],
    ],
  };
}

export async function startMssqlMockServer(
  options: MssqlMockOptions = {},
): Promise<DbMockServerHandle> {
  const rejectLogin = options.rejectLogin ?? true;
  const errorMessage =
    options.errorMessage ?? "Login failed for user (E2E mock MSSQL)";

  const { server, host, port, sockets } = await listenEphemeralServer((socket) => {
    let buffer = Buffer.alloc(0);
    let batchChunks: Buffer[] = [];

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);

      while (buffer.length >= 8) {
        const type = buffer.readUInt8(0);
        const packetLen = buffer.readUInt16BE(2);
        if (packetLen < 8 || buffer.length < packetLen) return;
        const packet = buffer.subarray(0, packetLen);
        const status = packet.readUInt8(1);
        buffer = buffer.subarray(packetLen);

        if (type === 0x12) {
          // PreLogin
          socket.write(buildTdsPreloginResponse());
          continue;
        }

        if (type === 0x10) {
          // Login7
          if (rejectLogin) {
            socket.write(buildTdsErrorResponse(errorMessage));
            socket.end();
            return;
          }
          socket.write(buildTdsLoginAckResponse());
          continue;
        }

        if (!rejectLogin && (type === 0x01 || type === 0x03)) {
          batchChunks.push(packet.subarray(8));
          if ((status & 0x01) === 0) continue;
          const fullPayload = Buffer.concat(batchChunks);
          batchChunks = [];
          const result = resolveTdsResultForPayload(fullPayload);
          socket.write(buildTdsQueryResponse(result.columns, result.rows));
          continue;
        }

        socket.write(buildTdsErrorResponse(errorMessage));
        socket.end();
        return;
      }
    });
  });

  return {
    host,
    port,
    stop: makeStopHandle(server, sockets),
  };
}

// ============================================================================
// MongoDB (OP_MSG) Wire Test Double
// ============================================================================

function encodeBsonValue(key: string, value: unknown): Buffer {
  const keyBuf = Buffer.from(`${key}\0`, "utf8");
  if (typeof value === "boolean") {
    return Buffer.concat([Buffer.from([0x08]), keyBuf, Buffer.from([value ? 1 : 0])]);
  }
  if (typeof value === "bigint") {
    const valBuf = Buffer.alloc(8);
    valBuf.writeBigInt64LE(value, 0);
    return Buffer.concat([Buffer.from([0x12]), keyBuf, valBuf]);
  }
  if (typeof value === "number") {
    if (Number.isInteger(value) && value >= -2147483648 && value <= 2147483647) {
      const valBuf = Buffer.alloc(4);
      valBuf.writeInt32LE(value, 0);
      return Buffer.concat([Buffer.from([0x10]), keyBuf, valBuf]);
    }
    const valBuf = Buffer.alloc(8);
    valBuf.writeDoubleLE(value, 0);
    return Buffer.concat([Buffer.from([0x01]), keyBuf, valBuf]);
  }
  if (typeof value === "string") {
    const strBuf = Buffer.from(`${value}\0`, "utf8");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeInt32LE(strBuf.length, 0);
    return Buffer.concat([Buffer.from([0x02]), keyBuf, lenBuf, strBuf]);
  }
  if (Array.isArray(value)) {
    const asObj: Record<string, unknown> = {};
    value.forEach((item, idx) => {
      asObj[String(idx)] = item;
    });
    return Buffer.concat([Buffer.from([0x04]), keyBuf, encodeBsonDocument(asObj)]);
  }
  if (value && typeof value === "object") {
    return Buffer.concat([
      Buffer.from([0x03]),
      keyBuf,
      encodeBsonDocument(value as Record<string, unknown>),
    ]);
  }
  return Buffer.concat([Buffer.from([0x0a]), keyBuf]);
}

function encodeBsonDocument(doc: Record<string, unknown>): Buffer {
  const fields: Buffer[] = [];
  for (const [k, v] of Object.entries(doc)) {
    if (v === undefined) continue;
    fields.push(encodeBsonValue(k, v));
  }
  const body = Buffer.concat(fields);
  const totalLen = 4 + body.length + 1;
  const out = Buffer.alloc(totalLen);
  out.writeInt32LE(totalLen, 0);
  body.copy(out, 4);
  out.writeUInt8(0x00, totalLen - 1);
  return out;
}

function extractFirstBsonKey(docBuf: Buffer): string {
  if (docBuf.length < 7) return "";
  // Skip 4-byte doc len + 1-byte element type
  const nullIdx = docBuf.indexOf(0x00, 5);
  if (nullIdx === -1) return "";
  return docBuf.toString("utf8", 5, nullIdx);
}

let mongoReqSeq = 1;
function buildMongoOpMsgReply(responseTo: number, doc: Record<string, unknown>): Buffer {
  const bson = encodeBsonDocument(doc);
  const payload = Buffer.alloc(4 + 1 + bson.length); // flagBits(4) + kind=0(1) + bson
  payload.writeUInt32LE(0, 0);
  payload.writeUInt8(0, 4);
  bson.copy(payload, 5);

  const totalLen = 16 + payload.length;
  const header = Buffer.alloc(16);
  header.writeInt32LE(totalLen, 0);
  header.writeInt32LE(mongoReqSeq, 4);
  mongoReqSeq += 1;
  header.writeInt32LE(responseTo, 8);
  header.writeInt32LE(2013, 12); // OP_MSG
  return Buffer.concat([header, payload]);
}

export async function startMongoMockServer(
  options: MongoMockOptions = {},
): Promise<DbMockServerHandle> {
  const rejectAuth = options.rejectAuth ?? true;
  const errorMessage =
    options.errorMessage ?? "Authentication failed (E2E mock MongoDB)";

  const { server, host, port, sockets } = await listenEphemeralServer((socket) => {
    let buffer = Buffer.alloc(0);

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);

      while (buffer.length >= 16) {
        const msgLen = buffer.readInt32LE(0);
        if (msgLen < 16 || buffer.length < msgLen) return;
        const msg = buffer.subarray(0, msgLen);
        buffer = buffer.subarray(msgLen);

        const requestId = msg.readInt32LE(4);
        const opCode = msg.readInt32LE(12);

        if (opCode === 2013 && msg.length >= 25) {
          // OP_MSG: header(16) + flags(4) + sectionKind(1) + bson(...)
          const cmdName = extractFirstBsonKey(msg.subarray(21)).toLowerCase();
          if (cmdName === "hello" || cmdName === "ismaster" || cmdName === "ping") {
            socket.write(
              buildMongoOpMsgReply(requestId, {
                ok: 1,
                ismaster: true,
                helloOk: true,
                maxBsonObjectSize: 16777216,
                maxMessageSizeBytes: 48000000,
                maxWriteBatchSize: 100000,
                minWireVersion: 0,
                maxWireVersion: 21,
                readOnly: false,
              }),
            );
            continue;
          }

          if (cmdName === "saslstart" || cmdName === "authenticate" || rejectAuth) {
            socket.write(
              buildMongoOpMsgReply(requestId, {
                ok: 0,
                errmsg: errorMessage,
                code: 18,
                codeName: "AuthenticationFailed",
              }),
            );
            continue;
          }

          if (cmdName === "listdatabases") {
            socket.write(
              buildMongoOpMsgReply(requestId, {
                databases: [{ name: "e2e_mock_db", sizeOnDisk: 4096, empty: false }],
                totalSize: 4096,
                ok: 1,
              }),
            );
            continue;
          }

          if (cmdName === "listcollections") {
            socket.write(
              buildMongoOpMsgReply(requestId, {
                cursor: {
                  id: 0n,
                  ns: "e2e_mock_db.$cmd",
                  firstBatch: [{ name: "events", type: "collection" }],
                },
                ok: 1,
              }),
            );
            continue;
          }

          if (cmdName === "find") {
            socket.write(
              buildMongoOpMsgReply(requestId, {
                cursor: {
                  id: 0n,
                  ns: "e2e_mock_db.events",
                  firstBatch: [
                    { id: 1, device: "mongo-sensor-01", zone: "A区", value: 24.5 },
                    { id: 2, device: "mongo-sensor-02", zone: "B区", value: 31.2 },
                  ],
                },
                ok: 1,
              }),
            );
            continue;
          }

          if (cmdName === "endsessions" || cmdName === "getlasterror") {
            socket.write(buildMongoOpMsgReply(requestId, { ok: 1 }));
            continue;
          }
        }

        socket.write(
          buildMongoOpMsgReply(requestId, {
            ok: 0,
            errmsg: errorMessage,
            code: 18,
          }),
        );
      }
    });
  });

  return {
    host,
    port,
    stop: makeStopHandle(server, sockets),
  };
}
