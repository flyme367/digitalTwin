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

function pgReadyForQuery(): Buffer {
  return pgPacket("Z", Buffer.from("I", "ascii"));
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

export async function startPostgresMockServer(
  options: PostgresMockOptions = {},
): Promise<DbMockServerHandle> {
  const rejectAuth = options.rejectAuth ?? true;
  const errorMessage =
    options.errorMessage ?? "password authentication failed for user (E2E mock)";

  const { server, host, port, sockets } = await listenEphemeralServer((socket) => {
    let startupDone = false;
    let buffer = Buffer.alloc(0);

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
          socket.write(Buffer.concat([pgAuthOk(), pgReadyForQuery()]));
          continue;
        }

        if (msgType === "Q" || msgType === "S") {
          socket.write(
            Buffer.concat([
              pgErrorResponse("0A000", "E2E mock PG server: query execution not enabled"),
              pgReadyForQuery(),
            ]),
          );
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

export async function startMssqlMockServer(
  options: MssqlMockOptions = {},
): Promise<DbMockServerHandle> {
  const rejectLogin = options.rejectLogin ?? true;
  const errorMessage =
    options.errorMessage ?? "Login failed for user (E2E mock MSSQL)";

  const { server, host, port, sockets } = await listenEphemeralServer((socket) => {
    let buffer = Buffer.alloc(0);

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);

      while (buffer.length >= 8) {
        const type = buffer.readUInt8(0);
        const packetLen = buffer.readUInt16BE(2);
        if (packetLen < 8 || buffer.length < packetLen) return;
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
          }
          socket.end();
          return;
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
