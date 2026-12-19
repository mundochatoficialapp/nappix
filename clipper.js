"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { promisify } = require("util");
const multer = require("multer");
const ffmpegPath = require("ffmpeg-static");

const execFileAsync = promisify(execFile);
const jobs = new Map();
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_SECONDS = 10 * 60;
const JOB_TTL_MS = 45 * 60 * 1000;
const MODEL = process.env.GEMINI_VIDEO_MODEL || "gemini-3.8-flash";
const uploadDir = path.join(os.tmpdir(), "nappix-clipper-incoming");
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, _file, cb) => cb(null, crypto.randomUUID())
});
const upload = multer({
  storage,
  limits: { fileSize: MAX_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    cb(null, new Set([".mp4", ".mov", ".m4v", ".webm", ".mpeg", ".mpg", ".3gp", ".wmv"]).has(ext));
  }
});

function removeJob(id) {
  const job = jobs.get(id);
  if (!job) return;
  jobs.delete(id);
  fs.rmSync(job.dir, { recursive: true, force: true });
}

function parseDuration(stderr) {
  const match = String(stderr || "").match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

async function getDuration(file) {
  try {
    await execFileAsync(ffmpegPath, ["-hide_banner", "-i", file], { timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
  } catch (error) {
    const duration = parseDuration(error.stderr);
    if (duration !== null) return duration;
    throw new Error("No se pudo leer la duración. Comprueba que el video esté en buen estado.");
  }
  throw new Error("No se pudo leer la duración del video.");
}

async function geminiRequest(url, key, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { ...(options.headers || {}), "x-goog-api-key": key }
  });
  const body = await response.text();
  let data;
  try { data = body ? JSON.parse(body) : {}; } catch { data = {}; }
  if (!response.ok) {
    const rawMessage = data.error && data.error.message ? data.error.message : "";
    const combined = (rawMessage + " " + body).toLowerCase();
    if (response.status === 429 || /too many requests|rate.?limit|resource_exhausted|quota/.test(combined)) {
      throw new Error("El servicio de inteligencia artificial está recibiendo demasiadas solicitudes. Espera unos minutos e inténtalo nuevamente.");
    }
    const message = rawMessage || "El servicio de IA no pudo completar la solicitud.";
    throw new Error(message.slice(0, 500));
  }
  return data;
}

async function uploadToGemini(filePath, mimeType, key, displayName) {
  const bytes = fs.readFileSync(filePath);
  const start = await fetch("https://generativelanguage.googleapis.com/upload/v1beta/files", {
    method: "POST",
    headers: {
      "x-goog-api-key": key,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(bytes.length),
      "X-Goog-Upload-Header-Content-Type": mimeType,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ file: { display_name: displayName } })
  });
  if (!start.ok) {
    const errorText = (await start.text().catch(() => "")).toLowerCase();
    if (start.status === 429 || /too many requests|rate.?limit|resource_exhausted|quota/.test(errorText)) {
      throw new Error("El servicio de inteligencia artificial está ocupado por alta demanda. Espera unos minutos e inténtalo nuevamente.");
    }
    throw new Error("Gemini no pudo iniciar la carga del video. Inténtalo nuevamente más tarde.");
  }
  const uploadUrl = start.headers.get("x-goog-upload-url");
  if (!uploadUrl) throw new Error("Gemini no devolvió la dirección de carga.");
  const uploaded = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(bytes.length),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize"
    },
    body: bytes
  });
  const raw = await uploaded.text();
  let data;
  try { data = JSON.parse(raw); } catch { data = {}; }
  if (!uploaded.ok || !data.file || !data.file.name || !data.file.uri) {
    throw new Error((data.error && data.error.message) || "No se pudo cargar el video en Gemini.");
  }
  return data.file;
}

async function analyzeJob(job) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("La conexión con Gemini aún no está configurada en el servidor.");
  job.status = "uploading";
  job.progress = "Subiendo el video al motor de IA…";
  const ext = path.extname(job.originalName).toLowerCase();
  const mime = ({
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
    ".webm": "video/webm", ".mpeg": "video/mpeg", ".mpg": "video/mpeg",
    ".3gp": "video/3gpp", ".wmv": "video/wmv"
  })[ext] || "video/mp4";
  const file = await uploadToGemini(job.input, mime, key, "nappix-" + job.id);
  job.geminiFileName = file.name;
  job.status = "analyzing";
  job.progress = "La IA está revisando las escenas, el audio y los momentos destacados…";

  const deadline = Date.now() + 3 * 60 * 1000;
  let current = file;
  while (current.state === "PROCESSING" && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 2500));
    current = await geminiRequest(
      "https://generativelanguage.googleapis.com/v1beta/" + file.name,
      key
    );
  }
  if (current.state === "FAILED") throw new Error("Gemini no pudo procesar este video. Prueba con otro archivo MP4.");
  if (current.state !== "ACTIVE") throw new Error("El procesamiento del video está tardando demasiado. Inténtalo nuevamente.");

  const prompt = [
    "Eres un editor profesional de videos cortos para redes sociales.",
    "Analiza el video completo, incluyendo lo que se ve y lo que se dice.",
    "Encuentra entre 5 y 10 momentos con valor propio: ideas claras, historias, emoción, humor, consejos, reacciones, demostraciones o frases memorables.",
    "Cada clip debe durar entre 12 y 60 segundos, estar dentro de la duración real del video y comenzar/terminar en límites naturales de frase o acción.",
    "Evita silencios largos, repeticiones y fragmentos que empiecen o terminen a mitad de palabra.",
    "No inventes contenido ni timestamps. Ordena por potencial de interés, no necesariamente por orden cronológico.",
    "Devuelve únicamente JSON válido con esta forma: {\"clips\":[{\"title\":\"título corto\",\"start\":12.4,\"end\":48.2,\"reason\":\"por qué funciona\",\"hook\":\"frase o idea inicial\"}],\"subtitles\":[{\"start\":1.2,\"end\":3.8,\"text\":\"Texto exacto que se escucha\"}]}",
    "Además de los clips, transcribe el diálogo audible de todo el video en fragmentos breves de subtítulos. Cada fragmento debe durar aproximadamente entre 1 y 5 segundos, conservar las palabras tal como se dicen, usar marcas de tiempo en segundos desde el inicio del video y no inventar diálogo. Omite música sin voz y sonidos no verbales. Si no hay diálogo, devuelve subtitles como arreglo vacío.",
    "Duración del video en segundos: " + job.duration.toFixed(2),
    "Propón de 5 a 10 clips distintos, sin solapamientos importantes."
  ].join("\n");

  const result = await geminiRequest(
    "https://generativelanguage.googleapis.com/v1beta/models/" + MODEL + ":generateContent",
    key,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(6 * 60 * 1000),
      body: JSON.stringify({
        contents: [{
          parts: [
            { file_data: { mime_type: mime, file_uri: file.uri }, media_processing: "AGENTIC" },
            { text: prompt }
          ]
        }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.35,
          maxOutputTokens: 8192
        }
      })
    }
  );

  const text = (result.candidates || [])
    .flatMap(candidate => candidate.content && candidate.content.parts || [])
    .map(part => part.text || "")
    .join("\n");
  let parsed;
  try { parsed = JSON.parse(text); }
  catch { throw new Error("La IA no devolvió una lista de clips válida. Inténtalo nuevamente."); }
  const clips = Array.isArray(parsed.clips) ? parsed.clips : [];
  const subtitles = (Array.isArray(parsed.subtitles) ? parsed.subtitles : [])
    .map(item => ({
      start: Number(item.start),
      end: Number(item.end),
      text: String(item.text || "").replace(/\\s+/g, " ").trim().slice(0, 220)
    }))
    .filter(item =>
      Number.isFinite(item.start) && Number.isFinite(item.end) &&
      item.start >= 0 && item.end <= job.duration &&
      item.end > item.start && item.text
    )
    .sort((a, b) => a.start - b.start)
    .slice(0, 1200);
  const valid = clips.map(clip => ({
    title: String(clip.title || "Momento destacado").slice(0, 90),
    start: Number(clip.start),
    end: Number(clip.end),
    reason: String(clip.reason || "").slice(0, 240),
    hook: String(clip.hook || "").slice(0, 180),
    subtitles: subtitles.filter(item => item.end > Number(clip.start) && item.start < Number(clip.end))
  })).filter(clip =>
    Number.isFinite(clip.start) && Number.isFinite(clip.end) &&
    clip.start >= 0 && clip.end <= job.duration &&
    clip.end > clip.start && clip.end - clip.start >= 8 &&
    clip.end - clip.start <= 75
  ).slice(0, 10);

  if (valid.length < 3) throw new Error("No se encontraron suficientes momentos claros para crear clips. Prueba con un video con más diálogo o acción.");
  job.clips = valid;
  job.status = "completed";
  job.progress = "¡Análisis terminado! Revisa los clips sugeridos.";
}

function registerClipperRoutes(app) {
  app.post("/api/ai/clipper/analyze", upload.single("file"), async (req, res) => {
    let dir;
    try {
      if (!process.env.GEMINI_API_KEY) {
        if (req.file) fs.unlink(req.file.path, () => {});
        return res.status(503).json({ error: "El recortador con IA todavía no está conectado. Inténtalo más tarde." });
      }
      if (!req.file) return res.status(400).json({ error: "Selecciona un video compatible de hasta 50 MB." });
      const duration = await getDuration(req.file.path);
      if (!duration || duration > MAX_SECONDS) {
        fs.unlink(req.file.path, () => {});
        return res.status(400).json({ error: "El video debe durar 10 minutos o menos." });
      }
      if ([...jobs.values()].some(job => job.status === "uploading" || job.status === "analyzing")) {
        fs.unlink(req.file.path, () => {});
        return res.status(429).json({ error: "Ya hay un video en análisis. Espera a que termine antes de iniciar otro." });
      }
      dir = path.join(os.tmpdir(), "nappix-clipper-" + crypto.randomUUID());
      fs.mkdirSync(dir, { recursive: true });
      const input = path.join(dir, "source" + path.extname(req.file.originalname).toLowerCase());
      fs.copyFileSync(req.file.path, input);
      const id = crypto.randomUUID();
      const job = {
        id, dir, input, originalName: req.file.originalname,
        duration, status: "queued", progress: "Preparando el análisis…",
        clips: [], createdAt: Date.now()
      };
      jobs.set(id, job);
      setTimeout(() => removeJob(id), JOB_TTL_MS).unref?.();
      analyzeJob(job).catch(async error => {
        console.error("ÑAPPIX clipper:", error.message);
        job.status = "failed";
        job.progress = error.message || "No se pudo analizar el video.";
        if (job.geminiFileName && process.env.GEMINI_API_KEY) {
          try {
            await fetch("https://generativelanguage.googleapis.com/v1beta/" + job.geminiFileName, {
              method: "DELETE", headers: { "x-goog-api-key": process.env.GEMINI_API_KEY }
            });
          } catch {}
          job.geminiFileName = null;
        }
      }).then(async () => {
        if (job.geminiFileName && process.env.GEMINI_API_KEY) {
          try {
            await fetch("https://generativelanguage.googleapis.com/v1beta/" + job.geminiFileName, {
              method: "DELETE", headers: { "x-goog-api-key": process.env.GEMINI_API_KEY }
            });
          } catch {}
          job.geminiFileName = null;
        }
      });
      res.status(202).json({ jobId: id, status: job.status });
    } catch (error) {
      if (req.file) fs.unlink(req.file.path, () => {});
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
      res.status(400).json({ error: error.message || "No se pudo iniciar el análisis." });
    }
  });

  app.get("/api/ai/clipper/status/:id", (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: "El análisis ya no está disponible. Vuelve a cargar el video." });
    res.json({
      jobId: job.id, status: job.status, progress: job.progress,
      duration: job.duration,
      clips: job.status === "completed" ? job.clips : []
    });
  });

  app.post("/api/ai/clipper/render/:id/:index", async (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "completed") return res.status(404).json({ error: "Los clips ya no están disponibles. Analiza el video nuevamente." });
    const index = Number(req.params.index);
    const clip = job.clips[index];
    if (!clip) return res.status(404).json({ error: "No se encontró ese clip." });
    const start = req.body && req.body.start !== undefined ? Number(req.body.start) : clip.start;
    const end = req.body && req.body.end !== undefined ? Number(req.body.end) : clip.end;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > job.duration || end - start < 3 || end - start > 90) {
      return res.status(400).json({ error: "Ajusta el clip a una duración entre 3 y 90 segundos." });
    }
    const output = path.join(job.dir, "clip-" + index + "-" + Date.now() + ".mp4");
    const requestedSubtitles = Array.isArray(req.body && req.body.subtitles) ? req.body.subtitles : [];
    const subtitleLines = requestedSubtitles.slice(0, 1200).map((item, i) => {
      const original = clip.subtitles && clip.subtitles[i];
      const text = String(item && item.text !== undefined ? item.text : original && original.text || "")
        .replace(/[\\r\\n]+/g, " ").replace(/\\s+/g, " ").trim().slice(0, 220);
      const absoluteStart = Number(original && original.start);
      const absoluteEnd = Number(original && original.end);
      if (!text || !Number.isFinite(absoluteStart) || !Number.isFinite(absoluteEnd)) return null;
      const from = Math.max(absoluteStart, start);
      const to = Math.min(absoluteEnd, end);
      if (to <= from) return null;
      const stamp = seconds => {
        const ms = Math.max(0, Math.round(seconds * 1000));
        const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
        const m = String(Math.floor(ms % 3600000 / 60000)).padStart(2, "0");
        const s = String(Math.floor(ms % 60000 / 1000)).padStart(2, "0");
        const milli = String(ms % 1000).padStart(3, "0");
        return h + ":" + m + ":" + s + "," + milli;
      };
      return (i + 1) + "\\n" + stamp(from - start) + " --> " + stamp(to - start) + "\\n" + text + "\\n";
    }).filter(Boolean);
    const subtitleFile = path.join(job.dir, "clip-" + index + "-" + Date.now() + ".srt");
    const includeSubtitles = subtitleLines.length > 0;
    try {
      const args = [
        "-y", "-hide_banner", "-ss", String(start), "-i", job.input
      ];
      if (includeSubtitles) {
        fs.writeFileSync(subtitleFile, "\\uFEFF" + subtitleLines.join("\\n"), "utf8");
        args.push("-i", subtitleFile);
      }
      args.push("-t", String(end - start), "-map", "0:v:0", "-map", "0:a?");
      if (includeSubtitles) args.push("-map", "1:0");
      args.push(
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
        "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k"
      );
      if (includeSubtitles) args.push("-c:s", "mov_text");
      args.push("-movflags", "+faststart", output);
      await execFileAsync(require("ffmpeg-static"), args, { timeout: 5 * 60 * 1000, maxBuffer: 2 * 1024 * 1024 });
      res.download(output, "clip-" + (index + 1) + "-nappix.mp4", () => {
        fs.unlink(output, () => {});
        fs.unlink(subtitleFile, () => {});
      });
    } catch (error) {
      fs.unlink(output, () => {});
      fs.unlink(subtitleFile, () => {});
      console.error("ÑAPPIX clip render:", error.message);
      if (!res.headersSent) res.status(500).json({ error: "No se pudo exportar el clip. Inténtalo nuevamente." });
    }
  });
}

module.exports = { registerClipperRoutes };
