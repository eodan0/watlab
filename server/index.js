import "dotenv/config";

import { S3Client } from "@aws-sdk/client-s3";
import argon2 from "argon2";
import connectPgSimple from "connect-pg-simple";
import express from "express";
import { rateLimit } from "express-rate-limit";
import session from "express-session";
import helmet from "helmet";
import multer from "multer";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, open as openFile, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { Server } from "socket.io";
import { AudioNotFoundError, createAudioStorage } from "./audio-storage.js";

const { Pool } = pg;
const directory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(directory, "..");
const docsDirectory = path.join(projectDirectory, "docs");
const audioDirectory = path.resolve(
  process.env.AUDIO_STORAGE_DIR || path.join(projectDirectory, "private-audio"),
);
const temporaryAudioDirectory = path.join(audioDirectory, ".tmp");
const maxAudioSize = 50 * 1024 * 1024;
const maxUserAudioStorage = 500 * 1024 * 1024;
const maxTotalAudioStorage = 8 * 1024 * 1024 * 1024;
const audioUploadLockKey = 0x5741544c;
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";
const audioStorageDriver = process.env.AUDIO_STORAGE_DRIVER || "local";
const configuredAppOrigin = process.env.APP_ORIGIN || process.env.RENDER_EXTERNAL_URL;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL precisa ser configurada.");
}
if (!process.env.SESSION_SECRET || Buffer.byteLength(process.env.SESSION_SECRET) < 32) {
  throw new Error("SESSION_SECRET precisa ter pelo menos 32 bytes.");
}
if (isProduction && !configuredAppOrigin) {
  throw new Error("APP_ORIGIN ou RENDER_EXTERNAL_URL precisa ser configurada em produção.");
}

if (isProduction && audioStorageDriver !== "r2") {
  throw new Error("AUDIO_STORAGE_DRIVER=r2 é obrigatório em produção para preservar os arquivos.");
}

const appOrigin = configuredAppOrigin ? new URL(configuredAppOrigin).origin : null;
if (isProduction && !appOrigin.startsWith("https://")) {
  throw new Error("A origem da aplicação precisa usar HTTPS em produção.");
}

const r2AccountId = process.env.R2_ACCOUNT_ID;
const r2Bucket = process.env.R2_BUCKET;
const r2AccessKeyId = process.env.R2_ACCESS_KEY_ID;
const r2SecretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
let r2Client;
if (audioStorageDriver === "r2") {
  if (!r2AccountId || !/^[a-f\d]{32}$/i.test(r2AccountId)
      || !r2Bucket || !r2AccessKeyId || !r2SecretAccessKey) {
    throw new Error("Configure R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID e R2_SECRET_ACCESS_KEY.");
  }
  r2Client = new S3Client({
    region: "auto",
    endpoint: `https://${r2AccountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: r2AccessKeyId,
      secretAccessKey: r2SecretAccessKey,
    },
  });
}
const audioStorage = createAudioStorage({
  driver: audioStorageDriver,
  directory: audioDirectory,
  bucket: r2Bucket,
  client: r2Client,
});
const websocketUrl = new URL(appOrigin || `http://localhost:${port}`);
websocketUrl.protocol = websocketUrl.protocol === "https:" ? "wss:" : "ws:";
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
pool.on("error", (error) => console.error("Erro inesperado no pool PostgreSQL.", error));
const app = express();
const httpServer = createServer(app);
const chatMessageTimes = new Map();
const io = new Server(httpServer, {
  maxHttpBufferSize: 64 * 1024,
  allowRequest: (request, callback) => callback(null, hasTrustedOrigin(request)),
});

if (isProduction) {
  app.set("trust proxy", 1);
}

function hasTrustedOrigin(request) {
  const origin = request.headers.origin;
  const protocol = request.protocol
    || request.headers["x-forwarded-proto"]?.split(",")[0]
    || (appOrigin?.startsWith("https://") ? "https" : "http");
  const requestOrigin = `${protocol}://${request.headers.host}`;
  if (origin) {
    return origin === (appOrigin || requestOrigin);
  }
  return Boolean(request.headers.host) && (!appOrigin || requestOrigin === appOrigin);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function runMigrations() {
  const { readFile } = await import("node:fs/promises");
  const migration = await readFile(
    path.join(directory, "migrations", "001_initial_schema.sql"),
    "utf8",
  );
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const { rows } = await pool.query(
    "SELECT 1 FROM schema_migrations WHERE name = $1",
    ["001_initial_schema.sql"],
  );
  if (rows.length === 0) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(migration);
      await client.query(
        "INSERT INTO schema_migrations (name) VALUES ($1)",
        ["001_initial_schema.sql"],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

const PgSessionStore = connectPgSimple(session);
const sessionMiddleware = session({
  store: new PgSessionStore({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true,
  }),
  name: "watlab.sid",
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: isProduction,
    sameSite: "strict",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/",
  },
});

app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      connectSrc: ["'self'", websocketUrl.origin],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      imgSrc: ["'self'", "data:"],
      mediaSrc: ["'self'", "blob:"],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      upgradeInsecureRequests: isProduction ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
  strictTransportSecurity: isProduction ? undefined : false,
}));
app.use(express.json({ limit: "16kb", strict: true }));
app.use(sessionMiddleware);

app.use("/api", (request, response, next) => {
  response.set("Cache-Control", "no-store");
  if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)
      && (!request.headers.origin || !hasTrustedOrigin(request))) {
    next(new HttpError(403, "Origem da solicitação não autorizada."));
    return;
  }
  next();
});

const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});
const registrationRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});
const uploadRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

function requireAuthentication(request, response, next) {
  if (!request.session.userId) {
    next(new HttpError(401, "Faça login para continuar."));
    return;
  }
  next();
}

function getNickname(value) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_]{3,24}$/.test(value)) {
    throw new HttpError(400, "O nickname deve ter de 3 a 24 caracteres: letras, números ou _.");
  }
  return value;
}

function getPassword(value) {
  if (typeof value !== "string" || value.length < 12 || value.length > 128) {
    throw new HttpError(400, "A senha deve ter entre 12 e 128 caracteres.");
  }
  return value;
}

function saveSession(request) {
  return new Promise((resolve, reject) => {
    request.session.save((error) => error ? reject(error) : resolve());
  });
}

function regenerateSession(request) {
  return new Promise((resolve, reject) => {
    request.session.regenerate((error) => error ? reject(error) : resolve());
  });
}

function destroySession(request) {
  return new Promise((resolve, reject) => {
    request.session.destroy((error) => error ? reject(error) : resolve());
  });
}

function publicTrack(track) {
  return {
    id: track.id,
    title: track.title,
    filename: track.filename,
    context: track.context,
    mimeType: track.mime_type,
    createdAt: track.created_at,
  };
}

function isUuid(value) {
  return typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

const audioExtensions = new Map([
  ["audio/aac", "aac"],
  ["audio/flac", "flac"],
  ["audio/m4a", "m4a"],
  ["audio/mp4", "m4a"],
  ["audio/mpeg", "mp3"],
  ["audio/ogg", "ogg"],
  ["audio/wav", "wav"],
  ["audio/wave", "wav"],
  ["audio/webm", "webm"],
  ["audio/x-m4a", "m4a"],
  ["audio/x-wav", "wav"],
]);

const upload = multer({
  storage: multer.diskStorage({
    destination: (request, file, callback) => callback(null, temporaryAudioDirectory),
    filename: (request, file, callback) => callback(null, randomUUID()),
  }),
  limits: { fileSize: maxAudioSize, files: 1, fields: 2, fieldSize: 1024 },
  fileFilter: (request, file, callback) => {
    const mimeType = file.mimetype.toLowerCase().split(";")[0].trim();
    if (!audioExtensions.has(mimeType)) {
      callback(new HttpError(415, "Formato de áudio não aceito."));
      return;
    }
    file.mimetype = mimeType;
    callback(null, true);
  },
});

function hasValidAudioSignature(buffer, mimeType) {
  if (mimeType === "audio/wav" || mimeType === "audio/wave" || mimeType === "audio/x-wav") {
    return buffer.length >= 12
      && buffer.toString("ascii", 0, 4) === "RIFF"
      && buffer.toString("ascii", 8, 12) === "WAVE";
  }
  if (mimeType === "audio/ogg") return buffer.toString("ascii", 0, 4) === "OggS";
  if (mimeType === "audio/webm") return buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (mimeType === "audio/flac") return buffer.toString("ascii", 0, 4) === "fLaC";
  if (mimeType === "audio/mp4" || mimeType === "audio/m4a" || mimeType === "audio/x-m4a") {
    return buffer.toString("ascii", 4, 8) === "ftyp";
  }
  if (mimeType === "audio/mpeg") {
    return buffer.toString("ascii", 0, 3) === "ID3"
      || (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0);
  }
  if (mimeType === "audio/aac") {
    return buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0;
  }
  return false;
}

function cleanFilename(filename) {
  const basename = path.basename(filename).replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return [...basename].slice(0, 150).join("") || "audio";
}

function canSendChatMessage(userId) {
  const now = Date.now();
  const recentTimes = (chatMessageTimes.get(userId) || [])
    .filter((time) => now - time < 10_000);
  if (recentTimes.length >= 8) {
    chatMessageTimes.set(userId, recentTimes);
    return false;
  }
  if (!chatMessageTimes.has(userId) && chatMessageTimes.size >= 5000) {
    for (const [id, times] of chatMessageTimes) {
      if (now - times.at(-1) >= 10_000) {
        chatMessageTimes.delete(id);
      }
    }
    if (chatMessageTimes.size >= 5000) {
      return false;
    }
  }
  recentTimes.push(now);
  chatMessageTimes.set(userId, recentTimes);
  return true;
}

const dummyPasswordHash = await argon2.hash(randomUUID(), {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
});

app.post("/api/auth/register", registrationRateLimit, async (request, response) => {
  const nickname = getNickname(request.body?.nickname);
  const password = getPassword(request.body?.password);
  const id = randomUUID();
  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });

  let user;
  try {
    const result = await pool.query(
      `INSERT INTO accounts (id, nickname, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, nickname`,
      [id, nickname, passwordHash],
    );
    user = result.rows[0];
  } catch (error) {
    if (error.code === "23505") {
      throw new HttpError(409, "Esse nickname já está em uso.");
    }
    throw error;
  }

  await regenerateSession(request);
  request.session.userId = user.id;
  request.session.nickname = user.nickname;
  await saveSession(request);
  response.status(201).json({ user: { id: user.id, nickname: user.nickname } });
});

app.post("/api/auth/login", authRateLimit, async (request, response) => {
  const nickname = getNickname(request.body?.nickname);
  const password = getPassword(request.body?.password);
  const result = await pool.query(
    "SELECT id, nickname, password_hash FROM accounts WHERE LOWER(nickname) = LOWER($1)",
    [nickname],
  );
  const user = result.rows[0];
  const validPassword = await argon2.verify(
    user?.password_hash ?? dummyPasswordHash,
    password,
  );
  if (!user || !validPassword) {
    throw new HttpError(401, "Nickname ou senha incorretos.");
  }

  await regenerateSession(request);
  request.session.userId = user.id;
  request.session.nickname = user.nickname;
  await saveSession(request);
  response.json({ user: { id: user.id, nickname: user.nickname } });
});

app.get("/api/auth/me", (request, response) => {
  if (!request.session.userId) {
    response.json({ user: null });
    return;
  }
  response.json({
    user: {
      id: request.session.userId,
      nickname: request.session.nickname,
    },
  });
});

app.post("/api/auth/logout", requireAuthentication, async (request, response) => {
  await destroySession(request);
  response.clearCookie("watlab.sid", {
    httpOnly: true,
    secure: isProduction,
    sameSite: "strict",
    path: "/",
  });
  response.status(204).end();
});

app.get("/api/tracks", requireAuthentication, async (request, response) => {
  const { rows } = await pool.query(
    `SELECT id, title, filename, context, mime_type, created_at
     FROM audio_tracks WHERE user_id = $1 ORDER BY created_at DESC`,
    [request.session.userId],
  );
  response.json({ tracks: rows.map(publicTrack) });
});

app.post(
  "/api/tracks",
  requireAuthentication,
  uploadRateLimit,
  upload.single("audio"),
  async (request, response) => {
    let client;
    let storedAudio;
    let audioStored = false;
    let transactionCommitted = false;
    try {
      const title = typeof request.body?.title === "string" ? request.body.title.trim() : "";
      const context = typeof request.body?.context === "string" ? request.body.context.trim() : "";
      if (!title || [...title].length > 100) {
        throw new HttpError(400, "O título deve ter entre 1 e 100 caracteres.");
      }
      if ([...context].length > 500) {
        throw new HttpError(400, "O contexto deve ter no máximo 500 caracteres.");
      }
      if (!request.file) {
        throw new HttpError(400, "Selecione um arquivo de áudio.");
      }
      const mimeType = request.file.mimetype.toLowerCase();
      const headerFile = await openFile(request.file.path, "r");
      const header = Buffer.alloc(16);
      let bytesRead;
      try {
        ({ bytesRead } = await headerFile.read(header, 0, header.length, 0));
      } finally {
        await headerFile.close();
      }
      if (!hasValidAudioSignature(header.subarray(0, bytesRead), mimeType)) {
        throw new HttpError(415, "O conteúdo do arquivo não corresponde a um áudio aceito.");
      }

      const userId = request.session.userId;
      const id = randomUUID();
      const extension = audioExtensions.get(mimeType);
      const filename = cleanFilename(request.file.originalname);
      storedAudio = { extension, trackId: id, userId };
      client = await pool.connect();
      await client.query("BEGIN");
      const account = await client.query(
        "SELECT id FROM accounts WHERE id = $1 FOR UPDATE",
        [userId],
      );
      if (account.rowCount === 0) {
        throw new HttpError(401, "Faça login novamente para enviar arquivos.");
      }
      await client.query("SELECT pg_advisory_xact_lock($1, 1)", [audioUploadLockKey]);
      const totalStorageResult = await client.query(
        "SELECT COALESCE(SUM(size_bytes), 0) AS total FROM audio_tracks",
      );
      if (Number(totalStorageResult.rows[0].total) + request.file.size > maxTotalAudioStorage) {
        throw new HttpError(413, "A biblioteca atingiu o limite compartilhado de 8 GB.");
      }
      const storageResult = await client.query(
        "SELECT COALESCE(SUM(size_bytes), 0) AS total FROM audio_tracks WHERE user_id = $1",
        [userId],
      );
      if (Number(storageResult.rows[0].total) + request.file.size > maxUserAudioStorage) {
        throw new HttpError(413, "Sua biblioteca atingiu o limite de 500 MB.");
      }
      const inserted = await client.query(
        `INSERT INTO audio_tracks
          (id, user_id, title, filename, context, mime_type, size_bytes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, title, filename, context, mime_type, created_at`,
        [id, userId, title, filename, context, mimeType, request.file.size],
      );
      audioStored = true;
      await audioStorage.storeAudio({
        ...storedAudio,
        sourcePath: request.file.path,
        mimeType,
        sizeBytes: request.file.size,
      });
      await client.query("COMMIT");
      transactionCommitted = true;
      response.status(201).json({ track: publicTrack(inserted.rows[0]) });
    } catch (error) {
      if (client && !transactionCommitted) {
        await client.query("ROLLBACK").catch((rollbackError) => {
          console.error("Falha ao reverter transação de upload.", rollbackError);
        });
      }
      if (!transactionCommitted && audioStored) {
        await audioStorage.deleteAudio(storedAudio).catch((cleanupError) => {
          console.error("Falha ao remover áudio após erro no upload.", cleanupError);
        });
      }
      if (!transactionCommitted && request.file?.path) {
        await unlink(request.file.path).catch((cleanupError) => {
          if (cleanupError.code !== "ENOENT") {
            console.error("Falha ao remover arquivo temporário após erro no upload.", cleanupError);
          }
        });
      }
      throw error;
    } finally {
      client?.release();
    }
  },
);

app.get("/api/tracks/:id/audio", requireAuthentication, async (request, response, next) => {
  if (!isUuid(request.params.id)) {
    next(new HttpError(404, "Faixa não encontrada."));
    return;
  }
  const { rows } = await pool.query(
    `SELECT id, filename, mime_type FROM audio_tracks
     WHERE id = $1 AND user_id = $2`,
    [request.params.id, request.session.userId],
  );
  const track = rows[0];
  if (!track) {
    next(new HttpError(404, "Faixa não encontrada."));
    return;
  }

  const extension = audioExtensions.get(track.mime_type);
  let stream;
  try {
    stream = await audioStorage.getAudioStream({
      extension,
      trackId: track.id,
      userId: request.session.userId,
    });
  } catch (error) {
    if (error instanceof AudioNotFoundError) {
      next(new HttpError(404, "Arquivo de áudio não encontrado."));
      return;
    }
    throw error;
  }
  stream.on("error", (error) => {
    if (error.code === "ENOENT" || error instanceof AudioNotFoundError) {
      next(new HttpError(404, "Arquivo de áudio não encontrado."));
      return;
    }
    next(error);
  });
  response.set({
    "Content-Type": track.mime_type,
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(track.filename)}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  });
  stream.pipe(response);
});

app.delete("/api/tracks/:id", requireAuthentication, async (request, response, next) => {
  if (!isUuid(request.params.id)) {
    next(new HttpError(404, "Faixa não encontrada."));
    return;
  }
  const { rows } = await pool.query(
    `SELECT id, mime_type FROM audio_tracks
     WHERE id = $1 AND user_id = $2`,
    [request.params.id, request.session.userId],
  );
  const track = rows[0];
  if (!track) {
    next(new HttpError(404, "Faixa não encontrada."));
    return;
  }

  const extension = audioExtensions.get(track.mime_type);
  await audioStorage.deleteAudio({
    extension,
    trackId: track.id,
    userId: request.session.userId,
  });
  await pool.query(
    "DELETE FROM audio_tracks WHERE id = $1 AND user_id = $2",
    [track.id, request.session.userId],
  );
  response.status(204).end();
});

app.get("/api/chat/history", requireAuthentication, async (request, response) => {
  const { rows } = await pool.query(
    `SELECT chat_messages.id, chat_messages.body, chat_messages.created_at,
            accounts.id AS user_id, accounts.nickname
     FROM chat_messages
     JOIN accounts ON accounts.id = chat_messages.user_id
     ORDER BY chat_messages.created_at DESC
     LIMIT 50`,
  );
  response.json({ messages: rows.reverse() });
});

app.use(express.static(docsDirectory, {
  index: "index.html",
  etag: true,
  maxAge: isProduction ? "1h" : 0,
}));

io.engine.use(sessionMiddleware);
io.use((socket, next) => {
  if (!socket.request.session?.userId || !hasTrustedOrigin(socket.request)) {
    next(new Error("Não autenticado."));
    return;
  }
  next();
});

io.on("connection", (socket) => {
  pool.query(
    `SELECT chat_messages.id, chat_messages.body, chat_messages.created_at,
            accounts.id AS user_id, accounts.nickname
     FROM chat_messages
     JOIN accounts ON accounts.id = chat_messages.user_id
     ORDER BY chat_messages.created_at DESC
     LIMIT 50`,
  ).then(({ rows }) => {
    socket.emit("chat:history", rows.reverse());
  }).catch((error) => {
    console.error("Falha ao carregar o histórico do chat.", error);
    socket.emit("chat:error", "Não foi possível carregar o histórico do chat.");
  });

  socket.on("chat:send", (payload, acknowledge) => {
    void (async () => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      if (typeof payload?.body !== "string") {
        reply({ error: "Mensagem inválida." });
        return;
      }
      const body = payload.body.trim();
      if (!body || [...body].length > 1000) {
        reply({ error: "A mensagem deve ter de 1 a 1000 caracteres." });
        return;
      }

      const userId = socket.request.session.userId;
      if (!canSendChatMessage(userId)) {
        reply({ error: "Aguarde um pouco antes de enviar outra mensagem." });
        return;
      }

      try {
        const { rows } = await pool.query(
          `WITH inserted AS (
             INSERT INTO chat_messages (id, user_id, body)
             VALUES ($1, $2, $3)
             RETURNING id, user_id, body, created_at
           )
           SELECT inserted.id, inserted.user_id, inserted.body, inserted.created_at,
                  accounts.nickname
           FROM inserted JOIN accounts ON accounts.id = inserted.user_id`,
          [randomUUID(), userId, body],
        );
        io.emit("chat:message", rows[0]);
        reply({ ok: true });
      } catch (error) {
        console.error("Falha ao salvar mensagem do chat.", error);
        reply({ error: "Não foi possível enviar a mensagem." });
      }
    })();
  });
});

app.use((error, request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
    response.status(413).json({ error: "O arquivo de áudio deve ter no máximo 50 MB." });
    return;
  }
  if (error instanceof HttpError) {
    response.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof SyntaxError && "body" in error) {
    response.status(400).json({ error: "O corpo da solicitação não é um JSON válido." });
    return;
  }

  console.error("Erro não tratado na aplicação.", error);
  response.status(500).json({ error: "Ocorreu um erro interno. Tente novamente." });
});

try {
  await runMigrations();
  await mkdir(audioDirectory, { recursive: true, mode: 0o700 });
  await mkdir(temporaryAudioDirectory, { recursive: true, mode: 0o700 });
  await new Promise((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, resolve);
  });
  console.log(`Watlab disponível na porta ${port}.`);
} catch (error) {
  console.error("Não foi possível iniciar o banco ou o armazenamento de áudio.", error);
  await pool.end();
  process.exitCode = 1;
}
