const express = require("express");
const path = require("path");
const multer = require("multer");
const sharp = require("sharp");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { PDFDocument } = require("pdf-lib");
const pdfParse = require("pdf-parse");
const { Document, Paragraph, TextRun, ImageRun, Packer } = require("docx");
const QRCode = require("qrcode");
const archiver = require("archiver");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { createCanvas } = require("@napi-rs/canvas");
const {
  runFfmpeg,
  busyGuard,
  mediaUpload,
  zipUpload,
  cleanupUploads,
  mediaLimiter
} = require("./media-utils");

const app = express();
const PORT = process.env.PORT || 3000;

app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));

// Procesar solicitudes JSON (por ejemplo, el generador de códigos QR).
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));


// GOOGLE: ROBOTS Y SITEMAP
const SITE_URL = "https://xn--appix-nta.com";

app.get("/robots.txt", (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  res.type("text/plain").send(
    `User-agent: *
Allow: /

Sitemap: ${SITE_URL}/sitemap.xml`
  );
});

app.get("/sitemap.xml", (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  res.type("application/xml").send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${SITE_URL}/</loc>
  </url>
  <url>
    <loc>${SITE_URL}/unir-pdf</loc>
  </url>
  <url>
    <loc>${SITE_URL}/convertir-imagenes</loc>
  </url>
</urlset>`);
});

app.use(express.static(path.join(__dirname, "public"), { index: false }));

app.use("/api", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false
}));

// Audio y video: borrar subidas al terminar, rechazar si hay mucha cola y límite estricto
app.use("/api", cleanupUploads);
app.use("/api/media", busyGuard, mediaLimiter);

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    cb(null, ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype));
  }
});

const pdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => {
    cb(null, file.mimetype === "application/pdf" ||
      file.originalname.toLowerCase().endsWith(".pdf"));
  }
});

function safeName(name) {
  return String(name || "archivo")
    .replace(/\.[^.]+$/, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 60) || "archivo";
}

function sendBuffer(res, buffer, filename, type) {
  res.setHeader("Content-Type", type || "application/octet-stream");
  res.setHeader("Content-Disposition",
    `attachment; filename="${filename.replace(/["\\]/g, "_")}"`);
  res.setHeader("Content-Length", buffer.length);
  res.send(buffer);
}

function tempDir() {
  const dir = path.join(os.tmpdir(), "nappix-" + crypto.randomUUID());
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    console.error("Error limpiando temporales:", e.message);
  }
}

function requireFile(req, res) {
  if (!req.file) {
    res.status(400).json({ error: "Selecciona un archivo válido." });
    return false;
  }
  return true;
}

function pageNumbers(value, total) {
  const pages = new Set();
  String(value || "").split(",").forEach(part => {
    const p = part.trim();
    if (/^\d+$/.test(p)) {
      const n = Number(p);
      if (n >= 1 && n <= total) pages.add(n - 1);
    } else {
      const match = p.match(/^(\d+)-(\d+)$/);
      if (match) {
        const start = Number(match[1]);
        const end = Number(match[2]);
        if (start <= end && start >= 1 && end <= total) {
          for (let i = start; i <= end; i++) pages.add(i - 1);
        }
      }
    }
  });
  return [...pages].sort((a, b) => a - b);
}

function uploadError(err, req, res, next) {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({
      error: err.code === "LIMIT_FILE_SIZE"
        ? "El archivo supera el tamaño máximo permitido."
        : "No se pudo cargar el archivo."
    });
  }
  next(err);
}

// ==========================================
// ESTADO
// ==========================================

app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    app: "ÑAPPIX",
    version: "2.2.0",
    tools: [
      "image-convert", "image-compress", "image-resize",
      "pdf-merge", "pdf-split", "pdf-delete-pages", "pdf-rotate",
      "pdf-to-word", "pdf-to-images", "qr", "zip",
      "media-convert", "media-cut", "media-audio",
      "audio-cut", "audio-compress", "video-compress"
    ]
  });
});

// ==========================================
// IMÁGENES
// ==========================================

app.post("/api/convert/image", imageUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;
    const format = String(req.body.format || "png").toLowerCase();
    if (!["png", "jpg", "webp"].includes(format))
      return res.status(400).json({ error: "Formato no permitido." });

    let image = sharp(req.file.buffer, { failOn: "none" }).rotate();
    let output, mime;
    if (format === "jpg") {
      output = await image.jpeg({ quality: 90 }).toBuffer();
      mime = "image/jpeg";
    } else if (format === "webp") {
      output = await image.webp({ quality: 90 }).toBuffer();
      mime = "image/webp";
    } else {
      output = await image.png().toBuffer();
      mime = "image/png";
    }
    sendBuffer(res, output, safeName(req.file.originalname) + "." + format, mime);
  } catch (e) {
    res.status(500).json({ error: "No se pudo convertir la imagen." });
  }
});

app.post("/api/compress/image", imageUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;
    const meta = await sharp(req.file.buffer).metadata();
    let image = sharp(req.file.buffer).rotate();
    let output, ext, mime;

    if (meta.format === "png") {
      output = await image.png({ compressionLevel: 9, effort: 8 }).toBuffer();
      ext = "png"; mime = "image/png";
    } else if (meta.format === "webp") {
      output = await image.webp({ quality: 65 }).toBuffer();
      ext = "webp"; mime = "image/webp";
    } else {
      output = await image.jpeg({ quality: 65, mozjpeg: true }).toBuffer();
      ext = "jpg"; mime = "image/jpeg";
    }
    sendBuffer(res, output, safeName(req.file.originalname) + "-comprimida." + ext, mime);
  } catch (e) {
    res.status(500).json({ error: "No se pudo comprimir la imagen." });
  }
});

app.post("/api/resize/image", imageUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;
    const width = Math.min(5000, Math.max(1, Number(req.body.width) || 800));
    const height = Math.min(5000, Math.max(1, Number(req.body.height) || 800));
    const output = await sharp(req.file.buffer)
      .rotate()
      .resize(width, height, { fit: "inside", withoutEnlargement: true })
      .png().toBuffer();
    sendBuffer(res, output, safeName(req.file.originalname) + "-redimensionada.png", "image/png");
  } catch (e) {
    res.status(500).json({ error: "No se pudo cambiar el tamaño de la imagen." });
  }
});

// ==========================================
// PDF
// ==========================================

app.post("/api/pdf/merge", pdfUpload.array("files", 10), async (req, res) => {
  try {
    if (!req.files || req.files.length < 2)
      return res.status(400).json({ error: "Selecciona al menos 2 archivos PDF." });
    const merged = await PDFDocument.create();
    for (const file of req.files) {
      const pdf = await PDFDocument.load(file.buffer);
      const pages = await merged.copyPages(pdf, pdf.getPageIndices());
      pages.forEach(page => merged.addPage(page));
    }
    sendBuffer(res, Buffer.from(await merged.save()), "nappix-pdf-unido.pdf", "application/pdf");
  } catch (e) {
    res.status(500).json({ error: "No se pudieron unir los PDF. Comprueba que no estén protegidos." });
  }
});

app.post("/api/pdf/split", pdfUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;
    const source = await PDFDocument.load(req.file.buffer);
    const total = source.getPageCount();
    const start = Math.max(1, Number(req.body.start) || 1);
    const end = Math.min(total, Number(req.body.end) || total);
    if (start > end || start > total)
      return res.status(400).json({ error: "El rango de páginas no es válido." });
    const output = await PDFDocument.create();
    const pages = await output.copyPages(source,
      Array.from({ length: end - start + 1 }, (_, i) => start - 1 + i));
    pages.forEach(p => output.addPage(p));
    sendBuffer(res, Buffer.from(await output.save()), "nappix-paginas.pdf", "application/pdf");
  } catch (e) {
    res.status(500).json({ error: "No se pudo dividir el PDF." });
  }
});

app.post("/api/pdf/delete-pages", pdfUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;
    const pdf = await PDFDocument.load(req.file.buffer);
    const total = pdf.getPageCount();
    const remove = pageNumbers(req.body.pages, total);
    if (!remove.length)
      return res.status(400).json({ error: "Indica las páginas que deseas eliminar." });
    if (remove.length >= total)
      return res.status(400).json({ error: "No puedes eliminar todas las páginas." });
    remove.sort((a, b) => b - a).forEach(index => pdf.removePage(index));
    sendBuffer(res, Buffer.from(await pdf.save()), "nappix-pdf-sin-paginas.pdf", "application/pdf");
  } catch (e) {
    res.status(500).json({ error: "No se pudieron eliminar las páginas." });
  }
});

app.post("/api/pdf/rotate", pdfUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;
    const pdf = await PDFDocument.load(req.file.buffer);
    const degrees = Number(req.body.degrees) || 90;
    if (![90, 180, 270].includes(degrees))
      return res.status(400).json({ error: "Elige 90, 180 o 270 grados." });
    pdf.getPages().forEach(page =>
      page.setRotation({ angle: (page.getRotation().angle + degrees) % 360 }));
    sendBuffer(res, Buffer.from(await pdf.save()), "nappix-pdf-rotado.pdf", "application/pdf");
  } catch (e) {
    res.status(500).json({ error: "No se pudo rotar el PDF." });
  }
});

app.post("/api/pdf/to-word", pdfUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;
    const parsed = await pdfParse(req.file.buffer);
    const lines = String(parsed.text || "").trim().split(/\n+/).filter(Boolean);
    if (!lines.length)
      return res.status(400).json({ error: "No se encontró texto seleccionable. Puede ser un PDF escaneado." });
    const paragraphs = lines.map(line => new Paragraph({ text: line.trim() }));
    const doc = new Document({ sections: [{ children: paragraphs }] });
    const output = await Packer.toBuffer(doc);
    sendBuffer(res, output, safeName(req.file.originalname) + ".docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  } catch (e) {
    res.status(500).json({ error: "No se pudo convertir el PDF a Word." });
  }
});

app.post("/api/pdf/to-images", pdfUpload.single("file"), async (req, res) => {
  let dir;
  let pdf;
  try {
    if (!requireFile(req, res)) return;
    const format = String(req.body.format || "jpg").toLowerCase();
    if (!["jpg", "png"].includes(format))
      return res.status(400).json({ error: "Elige JPG o PNG." });

    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({
      data: new Uint8Array(req.file.buffer),
      useSystemFonts: true,
      isEvalSupported: false
    });
    pdf = await task.promise;
    if (pdf.numPages > 30)
      return res.status(400).json({ error: "Se admiten hasta 30 páginas por conversión." });

    dir = tempDir();
    const zipPath = path.join(dir, "nappix-paginas.zip");
    const output = fs.createWriteStream(zipPath);
    const archive = archiver("zip", { zlib: { level: 6 } });
    const completed = new Promise((resolve, reject) => {
      output.on("close", resolve);
      output.on("error", reject);
      archive.on("error", reject);
    });
    archive.pipe(output);

    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const viewport = page.getViewport({ scale: 1.5 });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
      let buffer = canvas.toBuffer("image/png");
      if (format === "jpg") buffer = await sharp(buffer).jpeg({ quality: 90 }).toBuffer();
      archive.append(buffer, { name: `pagina-${String(i).padStart(3, "0")}.${format}` });
    }
    await archive.finalize();
    await completed;
    await pdf.destroy();
    pdf = null;
    sendBuffer(res, fs.readFileSync(zipPath), "nappix-pdf-a-imagenes.zip", "application/zip");
  } catch (e) {
    console.error("PDF a imágenes:", e.message);
    if (!res.headersSent) res.status(500).json({ error: "No se pudo convertir el PDF a imágenes." });
  } finally {
    if (pdf) await pdf.destroy().catch(() => {});
    if (dir) cleanup(dir);
  }
});

// ==========================================
// QR Y ZIP
// ==========================================

app.post("/api/qr", async (req, res) => {
  try {
    const text = String(req.body.text || "").trim();
    if (!text || text.length > 2000)
      return res.status(400).json({ error: "Escribe un texto o enlace válido (máximo 2.000 caracteres)." });
    const output = await QRCode.toBuffer(text, {
      type: "png", width: 800, margin: 2, errorCorrectionLevel: "H"
    });
    sendBuffer(res, output, "nappix-codigo-qr.png", "image/png");
  } catch (e) {
    res.status(500).json({ error: "No se pudo generar el código QR." });
  }
});

app.post("/api/zip", zipUpload.array("files", 5), async (req, res) => {
  let dir;
  try {
    if (!req.files || !req.files.length)
      return res.status(400).json({ error: "Selecciona archivos para comprimir." });
    dir = tempDir();
    const zipPath = path.join(dir, "nappix-archivos.zip");
    const output = fs.createWriteStream(zipPath);
    const archive = archiver("zip", { zlib: { level: 6 } });
    const completed = new Promise((resolve, reject) => {
      output.on("close", resolve);
      output.on("error", reject);
      archive.on("error", reject);
    });
    archive.pipe(output);
    req.files.forEach((file, i) => archive.append(fs.createReadStream(file.path), {
      name: `${i + 1}-${safeName(file.originalname)}${path.extname(file.originalname).slice(0, 10)}`
    }));
    await archive.finalize();
    await completed;
    sendBuffer(res, fs.readFileSync(zipPath), "nappix-archivos.zip", "application/zip");
  } catch (e) {
    res.status(500).json({ error: "No se pudo crear el archivo ZIP." });
  } finally {
    if (dir) cleanup(dir);
  }
});

// ==========================================
// AUDIO Y VIDEO: HERRAMIENTAS EXISTENTES
// ==========================================

app.post("/api/media/convert", mediaUpload.single("file"), async (req, res) => {
  let dir;
  try {
    if (!requireFile(req, res)) return;
    const format = String(req.body.format || "mp4").toLowerCase();
    if (!["mp4", "webm", "mp3", "wav", "ogg"].includes(format))
      return res.status(400).json({ error: "Formato de salida no permitido." });

    dir = tempDir();
    const input = path.join(dir, "entrada");
    const output = path.join(dir, "salida." + format);
    fs.copyFileSync(req.file.path, input);
    const args = ["-y", "-i", input];

    if (format === "mp3") args.push("-vn", "-codec:a", "libmp3lame", "-q:a", "3");
    else if (format === "wav") args.push("-vn", "-codec:a", "pcm_s16le");
    else if (format === "ogg") args.push("-vn", "-codec:a", "libvorbis", "-q:a", "5");
    else if (format === "webm") args.push("-c:v", "libvpx", "-c:a", "libopus");
    else args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-movflags", "+faststart");

    args.push(output);
    await runFfmpeg(args);
    const mime = {
      mp4: "video/mp4", webm: "video/webm",
      mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg"
    }[format];
    sendBuffer(res, fs.readFileSync(output), safeName(req.file.originalname) + "." + format, mime);
  } catch (e) {
    console.error("Conversión multimedia:", e.message);
    res.status(500).json({ error: "No se pudo convertir el archivo multimedia." });
  } finally {
    if (dir) cleanup(dir);
  }
});

app.post("/api/media/cut", mediaUpload.single("file"), async (req, res) => {
  let dir;
  try {
    if (!requireFile(req, res)) return;
    const start = Math.max(0, Number(req.body.start) || 0);
    const duration = Number(req.body.duration);
    if (!Number.isFinite(duration) || duration <= 0 || duration > 3600)
      return res.status(400).json({ error: "Indica una duración válida de hasta 60 minutos." });

    dir = tempDir();
    const input = path.join(dir, "entrada");
    const output = path.join(dir, "recorte.mp4");
    fs.copyFileSync(req.file.path, input);
    await runFfmpeg([
      "-y", "-ss", String(start), "-i", input, "-t", String(duration),
      "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac",
      "-movflags", "+faststart", output
    ]);
    sendBuffer(res, fs.readFileSync(output), safeName(req.file.originalname) + "-recortado.mp4", "video/mp4");
  } catch (e) {
    res.status(500).json({ error: "No se pudo recortar el archivo." });
  } finally {
    if (dir) cleanup(dir);
  }
});

app.post("/api/media/audio", mediaUpload.single("file"), async (req, res) => {
  let dir;
  try {
    if (!requireFile(req, res)) return;
    dir = tempDir();
    const input = path.join(dir, "entrada");
    const output = path.join(dir, "audio.mp3");
    fs.copyFileSync(req.file.path, input);
    await runFfmpeg(["-y", "-i", input, "-vn", "-codec:a", "libmp3lame", "-q:a", "3", output]);
    sendBuffer(res, fs.readFileSync(output), safeName(req.file.originalname) + ".mp3", "audio/mpeg");
  } catch (e) {
    res.status(500).json({ error: "No se pudo extraer el audio." });
  } finally {
    if (dir) cleanup(dir);
  }
});

// ==========================================
// NUEVO: CORTAR AUDIO
// ==========================================

app.post("/api/media/audio-cut", mediaUpload.single("file"), async (req, res) => {
  let dir;
  try {
    if (!requireFile(req, res)) return;
    const start = Math.max(0, Number(req.body.start) || 0);
    const duration = Number(req.body.duration);
    if (!Number.isFinite(duration) || duration <= 0 || duration > 3600)
      return res.status(400).json({ error: "La duración debe ser mayor que cero y no superar 60 minutos." });

    dir = tempDir();
    const input = path.join(dir, "entrada");
    const output = path.join(dir, "audio-recortado.mp3");
    fs.copyFileSync(req.file.path, input);
    await runFfmpeg([
      "-y", "-ss", String(start), "-i", input, "-t", String(duration),
      "-vn", "-codec:a", "libmp3lame", "-b:a", "192k", output
    ]);
    sendBuffer(res, fs.readFileSync(output), safeName(req.file.originalname) + "-recortado.mp3", "audio/mpeg");
  } catch (e) {
    console.error("Cortar audio:", e.message);
    res.status(500).json({ error: "No se pudo cortar el audio. Comprueba que el archivo contenga audio." });
  } finally {
    if (dir) cleanup(dir);
  }
});

// ==========================================
// NUEVO: COMPRIMIR AUDIO
// ==========================================

app.post("/api/media/audio-compress", mediaUpload.single("file"), async (req, res) => {
  let dir;
  try {
    if (!requireFile(req, res)) return;
    const bitrate = String(req.body.bitrate || "128k");
    if (!["64k", "96k", "128k", "192k"].includes(bitrate))
      return res.status(400).json({ error: "Selecciona una calidad de audio válida." });

    dir = tempDir();
    const input = path.join(dir, "entrada");
    const output = path.join(dir, "audio-comprimido.mp3");
    fs.copyFileSync(req.file.path, input);
    await runFfmpeg([
      "-y", "-i", input, "-vn", "-codec:a", "libmp3lame",
      "-b:a", bitrate, "-ar", "44100", output
    ]);
    sendBuffer(res, fs.readFileSync(output), safeName(req.file.originalname) + "-comprimido.mp3", "audio/mpeg");
  } catch (e) {
    console.error("Comprimir audio:", e.message);
    res.status(500).json({ error: "No se pudo comprimir el audio. Comprueba el archivo." });
  } finally {
    if (dir) cleanup(dir);
  }
});

// ==========================================
// NUEVO: COMPRIMIR VIDEO
// ==========================================

app.post("/api/media/video-compress", mediaUpload.single("file"), async (req, res) => {
  let dir;
  try {
    if (!requireFile(req, res)) return;
    const quality = String(req.body.quality || "28");
    const settings = {
      "23": { crf: "23", preset: "veryfast" },
      "28": { crf: "28", preset: "veryfast" },
      "32": { crf: "32", preset: "veryfast" }
    };
    if (!settings[quality])
      return res.status(400).json({ error: "Selecciona un nivel de compresión válido." });

    dir = tempDir();
    const input = path.join(dir, "entrada");
    const output = path.join(dir, "video-comprimido.mp4");
    fs.copyFileSync(req.file.path, input);
    await runFfmpeg([
      "-y", "-i", input,
      "-vf", "scale='min(1280,iw)':-2",
      "-c:v", "libx264", "-preset", settings[quality].preset,
      "-crf", settings[quality].crf,
      "-c:a", "aac", "-b:a", "128k",
      "-movflags", "+faststart", output
    ]);
    sendBuffer(res, fs.readFileSync(output), safeName(req.file.originalname) + "-comprimido.mp4", "video/mp4");
  } catch (e) {
    console.error("Comprimir video:", e.message);
    res.status(500).json({ error: "No se pudo comprimir el video. Comprueba el formato del archivo." });
  } finally {
    if (dir) cleanup(dir);
  }
});

// ==========================================
// PÁGINA SEO: UNIR PDF
// ==========================================

app.get("/unir-pdf", (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">

<title>ÑAPPIX | Herramientas digitales gratis online</title>

<meta name="description" content="ÑAPPIX es una plataforma gratuita de herramientas digitales online. Convierte PDF, comprime imágenes, crea códigos QR y transforma archivos fácilmente.">

  <meta name="robots" content="index, follow">
  <link rel="canonical" href="https://xn--appix-nta.com/unir-pdf">

  <meta property="og:title" content="Unir PDF gratis online | ÑAPPIX">
  <meta property="og:description" content="Combina varios archivos PDF en un solo documento de forma fácil y gratuita.">
  <meta property="og:url" content="https://xn--appix-nta.com/unir-pdf">
  <meta property="og:type" content="website">

  <style>
    body {
      margin: 0;
      padding: 30px 20px;
      font-family: Arial, sans-serif;
      background: #f4f6fb;
      color: #20243a;
      line-height: 1.7;
    }
    main {
      max-width: 850px;
      margin: 40px auto;
      padding: 35px;
      background: white;
      border-radius: 16px;
      box-shadow: 0 5px 25px rgba(0,0,0,0.06);
    }
    h1, h2 {
      color: #20243a;
    }
    .boton {
      display: inline-block;
      margin: 20px 0;
      padding: 14px 25px;
      background: #6254e8;
      color: white;
      text-decoration: none;
      border-radius: 9px;
      font-weight: bold;
    }
    .boton:hover {
      background: #493bd0;
    }
    a {
      color: #6254e8;
    }

/* ===== MEJORA VISUAL ÑAPPIX ===== */

body {
  background: #f6f5fc;
  color: #201b35;
}

header {
  box-shadow: 0 4px 20px rgba(40, 20, 90, 0.06);
}

.nav {
  min-height: 76px;
}

.logo {
  font-size: 31px;
}

.hero {
  padding: 65px 15px 35px;
}

.hero h1 {
  font-size: clamp(34px, 5vw, 54px);
  line-height: 1.12;
}

.hero p {
  max-width: 650px;
  margin: 15px auto;
  line-height: 1.7;
}

.search input {
  box-shadow: 0 8px 28px rgba(50, 30, 100, 0.06);
}

.tool {
  min-height: 145px;
  padding: 23px;
  border-radius: 19px;
  box-shadow: 0 5px 18px rgba(50, 30, 100, 0.035);
}

.tool:hover {
  transform: translateY(-5px);
  border-color: #7046e8;
  box-shadow: 0 12px 28px rgba(112, 70, 232, 0.12);
}

.tool .emoji {
  font-size: 29px;
}

.section {
  margin: 42px 0;
}

.section h2 {
  font-size: 21px;
  margin-bottom: 19px;
}

.workspace {
  box-shadow: 0 12px 35px rgba(50, 30, 100, 0.07);
}

.primary {
  background: linear-gradient(120deg, #7046e8, #4321a5);
}

.primary:hover {
  background: #4321a5;
}

@media (max-width: 560px) {
  .hero {
    padding-top: 35px;
  }

  .tool {
    min-height: 120px;
  }
}


  </style>

<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "WebSite",
  "name": "ÑAPPIX",
  "alternateName": "Nappix",
  "url": "https://xn--appix-nta.com/"
}
</script>

</head>
<body>
  <main>
    <h1>Unir archivos PDF gratis online</h1>

    <p>Con ÑAPPIX puedes combinar varios archivos PDF en un solo documento de manera sencilla, rápida y gratuita. No necesitas instalar programas ni complicarte con procesos difíciles.</p>

    <h2>¿Cómo unir varios PDF?</h2>
    <p>Selecciona los archivos PDF que deseas combinar, cárgalos en nuestra herramienta y utiliza la opción para unirlos. Obtendrás un solo documento con tus archivos organizados.</p>

    <h2>¿Por qué utilizar ÑAPPIX?</h2>
    <ul>
      <li>Herramienta gratuita y online.</li>
      <li>Proceso sencillo y fácil de utilizar.</li>
      <li>No necesitas instalar programas.</li>
      <li>Acceso desde tu computador o celular.</li>
    </ul>

    <h2>Preguntas frecuentes</h2>

    <h3>¿Puedo unir varios archivos PDF gratis?</h3>
    <p>Sí. ÑAPPIX ofrece una herramienta para combinar documentos PDF sin costo.</p>

    <h3>¿Necesito instalar algún programa?</h3>
    <p>No. Puedes utilizar la herramienta directamente desde tu navegador.</p>

    <h3>¿Cómo puedo comenzar?</h3>
    <p>Entra a la herramienta, selecciona tus documentos PDF y comienza a unirlos.</p>

    <a class="boton" href="/#unir-pdf">UNIR MIS ARCHIVOS PDF</a>

    <p><a href="/">Volver a ÑAPPIX</a></p>
  </main>
</body>
</html>`);
});

// ==========================================
// PÁGINA SEO: CONVERTIR IMÁGENES
// ==========================================

app.get("/convertir-imagenes", (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Convertir imágenes JPG, PNG y WEBP gratis | ÑAPPIX</title>
  <meta name="description" content="Convierte imágenes JPG, PNG y WEBP gratis y online con ÑAPPIX. Cambia el formato de tus imágenes desde el navegador, sin instalar programas.">
  <meta name="robots" content="index, follow">
  <link rel="canonical" href="https://xn--appix-nta.com/convertir-imagenes">
  <meta property="og:type" content="website">
  <meta property="og:locale" content="es_CO">
  <meta property="og:site_name" content="ÑAPPIX">
  <meta property="og:title" content="Convertir imágenes JPG, PNG y WEBP gratis | ÑAPPIX">
  <meta property="og:description" content="Cambia el formato de tus imágenes gratis y online con ÑAPPIX.">
  <meta property="og:url" content="https://xn--appix-nta.com/convertir-imagenes">
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "name": "Convertir imágenes - ÑAPPIX",
    "applicationCategory": "MultimediaApplication",
    "operatingSystem": "Web",
    "offers": { "@type": "Offer", "price": "0", "priceCurrency": "COP" },
    "description": "Herramienta online para convertir imágenes entre JPG, PNG y WEBP."
  }
  </script>
  <style>
    body{margin:0;padding:30px 20px;font-family:Arial,sans-serif;background:#f4f6fb;color:#20243a;line-height:1.7}
    main{max-width:850px;margin:40px auto;padding:35px;background:#fff;border-radius:16px;box-shadow:0 5px 25px rgba(0,0,0,.06)}
    h1,h2{color:#20243a}.boton{display:inline-block;margin:20px 0;padding:14px 25px;background:#6254e8;color:#fff;text-decoration:none;border-radius:9px;font-weight:bold}
    .boton:hover{background:#493bd0}a{color:#6254e8}
    @media(max-width:600px){main{padding:22px;margin:10px auto}body{padding:15px}}
  </style>
</head>
<body>
  <main>
    <h1>Convertir imágenes JPG, PNG y WEBP gratis online</h1>
    <p>Con ÑAPPIX puedes cambiar el formato de tus imágenes de manera sencilla y gratuita. Convierte archivos JPG, PNG y WEBP directamente desde tu navegador, sin instalar programas.</p>
    <h2>¿Cómo convertir una imagen?</h2>
    <ol>
      <li>Selecciona la imagen JPG, PNG o WEBP que deseas convertir.</li>
      <li>Elige el formato de salida.</li>
      <li>Procesa el archivo y descarga la imagen convertida.</li>
    </ol>
    <h2>Formatos de imagen compatibles</h2>
    <ul>
      <li><strong>JPG:</strong> formato habitual para fotografías y uso web.</li>
      <li><strong>PNG:</strong> útil cuando necesitas conservar transparencias.</li>
      <li><strong>WEBP:</strong> formato moderno usado en sitios web.</li>
    </ul>
    <h2>¿Por qué usar el convertidor de imágenes de ÑAPPIX?</h2>
    <ul>
      <li>Acceso gratuito desde el navegador.</li>
      <li>No necesitas instalar aplicaciones.</li>
      <li>Funciona desde computadores y celulares.</li>
      <li>Permite elegir entre JPG, PNG y WEBP.</li>
    </ul>
    <h2>Preguntas frecuentes</h2>
    <h3>¿Puedo convertir JPG a PNG?</h3>
    <p>Sí. Selecciona tu archivo JPG y elige PNG como formato de salida.</p>
    <h3>¿Puedo convertir PNG a WEBP?</h3>
    <p>Sí. La herramienta permite seleccionar WEBP como formato de salida.</p>
    <h3>¿Tengo que instalar un programa?</h3>
    <p>No. Puedes utilizar el convertidor directamente desde tu navegador.</p>
    <a class="boton" href="/#convertir-imagenes">CONVERTIR MI IMAGEN</a>
    <p><a href="/">Volver a ÑAPPIX</a></p>
    <p><a href="/unir-pdf">También puedes unir archivos PDF gratis</a></p>
  </main>
</body>
</html>`);
});

// ==========================================
// PÁGINA PRINCIPAL
// ==========================================

app.get("/", (req, res) => {
res.send(`<!DOCTYPE html>
<html lang="es">

<head>
<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-6809874345809793"
     crossorigin="anonymous"></script>
     
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" type="image/png" href="/favicon.png">

<meta name="google-site-verification" content="e76-GL-WwZdNeNp3KjC-Q9IgxNVP_lvLdqhBBVgR1Pw">

<meta name="theme-color" content="#6428d9">

<title>ÑAPPIX | Herramientas gratis para PDF, imágenes y archivos</title>

<meta name="description" content="Convierte y comprime imágenes, edita PDF, crea códigos QR y organiza archivos ZIP, audio y video gratis y online con ÑAPPIX.">

<meta name="robots" content="index, follow">

<link rel="canonical" href="https://xn--appix-nta.com/">

<meta property="og:type" content="website">
<meta property="og:locale" content="es_CO">
<meta property="og:site_name" content="ÑAPPIX">
<meta property="og:title" content="ÑAPPIX | Herramientas digitales gratis">
<meta property="og:description" content="Convierte, comprime y organiza archivos gratis y online con ÑAPPIX.">
<meta property="og:url" content="https://xn--appix-nta.com/">

<script async src="https://www.googletagmanager.com/gtag/js?id=G-LFMVQP9L33"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-LFMVQP9L33');
</script>

<style>

@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700;800&display=swap');
:root{--purple:#7046e8;--dark:#4321a5;--turquoise:#23c9bb;--ink:#201b35;--muted:#77738a;--bg:#f7f6fb;--white:#fff;--border:#ebe8f4}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:'DM Sans',Arial,sans-serif}
header{background:#fff;border-bottom:1px solid var(--border);position:sticky;top:0;z-index:10}
.nav{max-width:1150px;margin:auto;padding:17px 22px;display:flex;align-items:center;justify-content:space-between}
.logo{font-size:27px;font-weight:800;letter-spacing:-1.5px;color:var(--purple)}
.logo span{color:var(--turquoise)}
.nav small{color:var(--muted)}
main{max-width:1150px;margin:auto;padding:35px 22px 65px}
.hero{text-align:center;padding:35px 0 25px}
.hero h1{font-size:clamp(30px,5vw,48px);margin:0 0 12px;letter-spacing:-1.8px}
.hero h1 span{color:var(--purple)}
.hero p{color:var(--muted);margin:0;font-size:16px}
.search{max-width:600px;margin:28px auto 35px}
.search input{width:100%;padding:17px 20px;border:1px solid var(--border);border-radius:15px;font:inherit;outline:none;background:white}
.search input:focus{border-color:var(--purple);box-shadow:0 0 0 3px #7046e81a}
.section{margin:30px 0}
.section h2{font-size:19px;margin:0 0 15px}
.tools{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:15px}
.tool{background:#fff;border:1px solid var(--border);border-radius:16px;padding:19px;text-align:left;cursor:pointer;transition:.2s;min-height:120px;color:var(--ink);font:inherit}
.tool:hover{transform:translateY(-3px);border-color:#bcaafa;box-shadow:0 8px 24px #3920780c}
.tool .emoji{font-size:25px;margin-bottom:10px}
.tool strong{display:block;font-size:15px;margin-bottom:5px}
.tool small{color:var(--muted);font-size:12px;line-height:1.5}
.workspace{display:none;background:white;border:1px solid var(--border);border-radius:20px;padding:25px;max-width:720px;margin:20px auto 40px}
.workspace.active{display:block}
.back{border:0;background:#f1edfc;color:var(--purple);font-weight:700;padding:10px 14px;border-radius:10px;cursor:pointer;margin-bottom:20px}
.workspace h2{margin:0 0 8px;font-size:25px}
.description{color:var(--muted);font-size:14px;margin:0 0 24px}
.field{margin:17px 0}
.field label{display:block;font-weight:700;font-size:13px;margin-bottom:8px}
.field input,.field select{width:100%;padding:13px;border:1px solid var(--border);border-radius:10px;font:inherit;background:white;max-width:100%}
.field input[type=file]{background:#faf9fd}
.field small{display:block;color:var(--muted);margin-top:6px;font-size:12px}
.primary{border:0;background:var(--purple);color:white;padding:14px 20px;border-radius:11px;font:inherit;font-weight:700;cursor:pointer;width:100%;margin-top:12px}
.primary:hover{background:var(--dark)}
.primary:disabled{opacity:.6;cursor:wait}
.message{margin-top:16px;padding:13px;border-radius:10px;font-size:13px;display:none;white-space:pre-wrap}
.message.error{display:block;background:#fff0f0;color:#a32323}
.message.success{display:block;background:#eafaf5;color:#087b60}
.empty{text-align:center;color:var(--muted);padding:30px;display:none}
.notice{background:#f0edfc;border-radius:13px;padding:16px;color:#55428c;font-size:12px;line-height:1.6;margin-top:35px}
footer{text-align:center;padding:25px;color:var(--muted);font-size:12px;border-top:1px solid var(--border);background:white}
@media(max-width:850px){.tools{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:560px){.tools{grid-template-columns:1fr}.hero{padding-top:20px}main{padding:22px 15px 45px}.workspace{padding:18px}.nav{padding:14px 16px}}

/* ESPACIO PUBLICITARIO ÑAPPIX */
.ad-container {
  max-width: 850px;
  margin: 25px auto 35px;
  text-align: center;
}

.ad-container > span {
  display: block;
  color: #9993aa;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 1px;
  margin-bottom: 8px;
}

.ad-placeholder {
  min-height: 100px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f0edf7;
  border: 1px dashed #d5cce9;
  border-radius: 12px;
  color: #9993aa;
  font-size: 13px;
  padding: 15px;
}

</style>
</head>
<body>
<header><div class="nav"><div class="logo">ÑAPP<span>IX</span></div><small>Herramientas digitales</small></div></header>
<main>
<section class="hero">
<h1>Todo lo que necesitas, <span>en un solo lugar.</span></h1>
<p>Convierte, comprime, organiza y crea con ÑAPPIX.</p>
</section>
<div class="search"><input id="search" type="search" placeholder="¿Qué herramienta estás buscando?"></div>

<!-- ESPACIO RESERVADO PARA PUBLICIDAD -->
<div class="ad-container">
  <span>Espacio publicitario</span>
  <div class="ad-placeholder">
    Aquí se mostrarán anuncios próximamente
  </div>
</div>


<section id="catalog">

<div class="section">
<h2>🖼️ Herramientas de imágenes</h2>
<div class="tools">
<button class="tool" data-tool="image-convert"><div class="emoji">🔄</div><strong>Convertir imágenes</strong><small>Convierte JPG, PNG y WEBP.</small></button>
<button class="tool" data-tool="image-compress"><div class="emoji">📉</div><strong>Comprimir imágenes</strong><small>Reduce el peso de tus imágenes.</small></button>
<button class="tool" data-tool="image-resize"><div class="emoji">📐</div><strong>Cambiar tamaño</strong><small>Ajusta las dimensiones de una imagen.</small></button>
</div>
</div>

<div class="section">
<h2>📄 Herramientas PDF</h2>
<div class="tools">
<button class="tool" data-tool="pdf-merge"><div class="emoji">📚</div><strong>Unir PDF</strong><small>Combina varios documentos PDF.</small></button>
<button class="tool" data-tool="pdf-split"><div class="emoji">✂️</div><strong>Dividir PDF</strong><small>Extrae un rango de páginas.</small></button>
<button class="tool" data-tool="pdf-delete"><div class="emoji">🗑️</div><strong>Eliminar páginas PDF</strong><small>Quita las páginas que no necesitas.</small></button>
<button class="tool" data-tool="pdf-rotate"><div class="emoji">🔃</div><strong>Rotar PDF</strong><small>Gira las páginas de tu documento.</small></button>
<button class="tool" data-tool="pdf-word"><div class="emoji">📝</div><strong>PDF a Word</strong><small>Extrae texto y crea un documento DOCX.</small></button>
<button class="tool" data-tool="pdf-images"><div class="emoji">🖼️</div><strong>PDF a JPG / PNG</strong><small>Convierte las páginas en imágenes.</small></button>
</div>
</div>

<div class="section">
<h2>🧰 Herramientas adicionales</h2>
<div class="tools">
<button class="tool" data-tool="qr"><div class="emoji">🔳</div><strong>Crear código QR</strong><small>Genera un QR para un texto o enlace.</small></button>
<button class="tool" data-tool="zip"><div class="emoji">🗜️</div><strong>Comprimir archivos ZIP</strong><small>Guarda varios archivos en un ZIP.</small></button>
</div>
</div>

<div class="section">
<h2>🎬 Herramientas de audio y video</h2>
<div class="tools">
<button class="tool" data-tool="media-convert"><div class="emoji">🔄</div><strong>Convertir audio y video</strong><small>Convierte MP4, WEBM, MP3, WAV y OGG.</small></button>
<button class="tool" data-tool="media-cut"><div class="emoji">🎞️</div><strong>Recortar video</strong><small>Extrae un fragmento de un video.</small></button>
<button class="tool" data-tool="media-audio"><div class="emoji">🎵</div><strong>Extraer audio</strong><small>Obtén el audio de un video.</small></button>
<button class="tool" data-tool="audio-cut"><div class="emoji">✂️</div><strong>Cortar audio</strong><small>Recorta un fragmento y guárdalo en MP3.</small></button>
<button class="tool" data-tool="audio-compress"><div class="emoji">📉</div><strong>Comprimir audio</strong><small>Reduce el tamaño de archivos de audio.</small></button>
<button class="tool" data-tool="video-compress"><div class="emoji">📦</div><strong>Comprimir video</strong><small>Reduce el peso de videos y exporta MP4.</small></button>
</div>
</div>
<div class="empty" id="empty">No encontramos herramientas con esa búsqueda.</div>
</section>

<section class="workspace" id="workspace">
<button class="back" id="back">← Volver a las herramientas</button>
<h2 id="toolTitle"></h2>
<p class="description" id="toolDescription"></p>
<form id="toolForm">
<div id="fields"></div>
<button class="primary" id="submit" type="submit">Procesar archivo</button>
<div class="message" id="message"></div>
</form>
</section>

<div class="notice">
<strong>Uso responsable:</strong> utiliza únicamente archivos propios o aquellos sobre los que tengas autorización. Respeta los derechos de autor, las licencias y la privacidad de terceros. ÑAPPIX no permite ni promueve la distribución no autorizada de contenido protegido.
<br><br>Los archivos se procesan temporalmente para generar el resultado. No subas documentos confidenciales o información sensible.
<br><br>Los límites de carga pueden variar según la herramienta y la capacidad del servidor.
</div>
</main>
<footer>© 2026 ÑAPPIX · Más herramientas. Más posibilidades.</footer>

<script>
const definitions = {
"image-convert": {
title:"Convertir imágenes",description:"Transforma tus imágenes a otro formato.",
endpoint:"/api/convert/image",fields:[
{type:"file",name:"file",label:"Selecciona una imagen",accept:"image/jpeg,image/png,image/webp",required:true},
{type:"select",name:"format",label:"Formato de salida",options:["png","jpg","webp"]}
]},
"image-compress": {
title:"Comprimir imágenes",description:"Reduce el tamaño del archivo de imagen.",
endpoint:"/api/compress/image",fields:[
{type:"file",name:"file",label:"Selecciona una imagen",accept:"image/jpeg,image/png,image/webp",required:true}
]},
"image-resize": {
title:"Cambiar tamaño de imagen",description:"Ajusta las dimensiones de tu imagen.",
endpoint:"/api/resize/image",fields:[
{type:"file",name:"file",label:"Selecciona una imagen",accept:"image/jpeg,image/png,image/webp",required:true},
{type:"number",name:"width",label:"Ancho en píxeles",value:800},
{type:"number",name:"height",label:"Alto en píxeles",value:800}
]},
"pdf-merge": {
title:"Unir PDF",description:"Selecciona dos o más documentos PDF.",
endpoint:"/api/pdf/merge",fields:[
{type:"file",name:"files",label:"Selecciona los PDF",accept:"application/pdf",multiple:true,required:true}
]},
"pdf-split": {
title:"Dividir PDF",description:"Extrae un rango de páginas de un documento.",
endpoint:"/api/pdf/split",fields:[
{type:"file",name:"file",label:"Selecciona un PDF",accept:"application/pdf",required:true},
{type:"number",name:"start",label:"Página inicial",value:1},
{type:"number",name:"end",label:"Página final",value:2}
]},
"pdf-delete": {
title:"Eliminar páginas PDF",description:"Indica las páginas que deseas quitar. Puedes escribir 2, 4 o 6-8.",
endpoint:"/api/pdf/delete-pages",fields:[
{type:"file",name:"file",label:"Selecciona un PDF",accept:"application/pdf",required:true},
{type:"text",name:"pages",label:"Páginas que deseas eliminar",placeholder:"Ejemplo: 2, 4, 6-8",required:true}
]},
"pdf-rotate": {
title:"Rotar PDF",description:"Gira todas las páginas del documento.",
endpoint:"/api/pdf/rotate",fields:[
{type:"file",name:"file",label:"Selecciona un PDF",accept:"application/pdf",required:true},
{type:"select",name:"degrees",label:"Rotación",options:["90","180","270"]}
]},
"pdf-word": {
title:"Convertir PDF a Word",description:"Extrae texto seleccionable y crea un documento DOCX. Los PDF escaneados pueden necesitar OCR.",
endpoint:"/api/pdf/to-word",fields:[
{type:"file",name:"file",label:"Selecciona un PDF",accept:"application/pdf",required:true}
]},
"pdf-images": {
title:"Convertir PDF a imágenes",description:"Convierte cada página en JPG o PNG y las descarga juntas en un ZIP.",
endpoint:"/api/pdf/to-images",fields:[
{type:"file",name:"file",label:"Selecciona un PDF (máximo 30 páginas)",accept:"application/pdf",required:true},
{type:"select",name:"format",label:"Formato de imagen",options:["jpg","png"]}
]},
"qr": {
title:"Crear código QR",description:"Crea un código QR para un enlace o texto.",
endpoint:"/api/qr",json:true,fields:[
{type:"text",name:"text",label:"Escribe un enlace o texto",placeholder:"https://ejemplo.com",required:true}
]},
"zip": {
title:"Comprimir archivos ZIP",description:"Agrupa hasta cinco archivos en un solo ZIP.",
endpoint:"/api/zip",fields:[
{type:"file",name:"files",label:"Selecciona tus archivos",multiple:true,required:true}
]},
"media-convert": {
title:"Convertir audio y video",description:"Convierte archivos multimedia a formatos compatibles.",
endpoint:"/api/media/convert",fields:[
{type:"file",name:"file",label:"Selecciona un archivo multimedia",required:true},
{type:"select",name:"format",label:"Formato de salida",options:["mp4","webm","mp3","wav","ogg"]}
]},
"media-cut": {
title:"Recortar video",description:"Extrae un fragmento de tu video. El resultado se guarda en MP4.",
endpoint:"/api/media/cut",fields:[
{type:"file",name:"file",label:"Selecciona un video",required:true},
{type:"number",name:"start",label:"Inicio en segundos",value:0},
{type:"number",name:"duration",label:"Duración en segundos",value:10}
]},
"media-audio": {
title:"Extraer audio",description:"Extrae la pista de audio de un archivo multimedia y guárdala en MP3.",
endpoint:"/api/media/audio",fields:[
{type:"file",name:"file",label:"Selecciona un archivo multimedia",required:true}
]},
"audio-cut": {
title:"Cortar audio",description:"Indica desde qué segundo comienza el corte y cuánto debe durar. El resultado será MP3.",
endpoint:"/api/media/audio-cut",fields:[
{type:"file",name:"file",label:"Selecciona un archivo de audio o video",required:true},
{type:"number",name:"start",label:"Inicio en segundos",value:0},
{type:"number",name:"duration",label:"Duración en segundos",value:10}
]},
"audio-compress": {
title:"Comprimir audio",description:"Reduce el peso del audio convirtiéndolo a MP3. Una tasa menor suele generar un archivo más pequeño.",
endpoint:"/api/media/audio-compress",fields:[
{type:"file",name:"file",label:"Selecciona un archivo de audio",required:true},
{type:"select",name:"bitrate",label:"Calidad de audio",options:["64k","96k","128k","192k"]}
]},
"video-compress": {
title:"Comprimir video",description:"Reduce el tamaño del video y lo exporta en MP4. Una compresión mayor puede reducir la calidad.",
endpoint:"/api/media/video-compress",fields:[
{type:"file",name:"file",label:"Selecciona un video",required:true},
{type:"select",name:"quality",label:"Nivel de compresión",options:["23","28","32"]}
]}
};

const catalog = document.getElementById("catalog");
const workspace = document.getElementById("workspace");
const fields = document.getElementById("fields");
const form = document.getElementById("toolForm");
const message = document.getElementById("message");
const search = document.getElementById("search");
let currentTool = null;

function openTool(id) {
  const tool = definitions[id];
  if (!tool) return;
  currentTool = tool;
  document.getElementById("toolTitle").textContent = tool.title;
  document.getElementById("toolDescription").textContent = tool.description;
  fields.innerHTML = "";

  tool.fields.forEach(field => {
    const wrapper = document.createElement("div");
    wrapper.className = "field";
    const label = document.createElement("label");
    label.textContent = field.label;
    wrapper.appendChild(label);

    let input;
    if (field.type === "select") {
      input = document.createElement("select");
      field.options.forEach(option => {
        const opt = document.createElement("option");
        opt.value = option;
        opt.textContent = option.toUpperCase();
        input.appendChild(opt);
      });
    } else {
      input = document.createElement("input");
      input.type = field.type;
      if (field.accept) input.accept = field.accept;
      if (field.multiple) input.multiple = true;
      if (field.placeholder) input.placeholder = field.placeholder;
      if (field.value !== undefined) input.value = field.value;
    }
    input.name = field.name;
    input.required = Boolean(field.required);
    wrapper.appendChild(input);
    fields.appendChild(wrapper);
  });

  message.className = "message";
  message.textContent = "";
  document.getElementById("submit").disabled = false;
  document.getElementById("submit").textContent = "Procesar archivo";
  catalog.style.display = "none";
  document.querySelector(".hero").style.display = "none";
  document.querySelector(".search").style.display = "none";
  workspace.classList.add("active");
  window.scrollTo({ top:0, behavior:"smooth" });
}

function backToCatalog() {
  workspace.classList.remove("active");
  catalog.style.display = "";
  document.querySelector(".hero").style.display = "";
  document.querySelector(".search").style.display = "";
  currentTool = null;
  window.scrollTo({ top:0, behavior:"smooth" });
}

document.querySelectorAll(".tool").forEach(button => {
  button.addEventListener("click", () => openTool(button.dataset.tool));
});
document.getElementById("back").addEventListener("click", backToCatalog);

search.addEventListener("input", () => {
  const query = search.value.toLowerCase().trim();
  let visible = 0;
  document.querySelectorAll(".section").forEach(section => {
    let sectionVisible = 0;
    section.querySelectorAll(".tool").forEach(button => {
      const match = button.innerText.toLowerCase().includes(query);
      button.style.display = match ? "" : "none";
      if (match) sectionVisible++;
    });
    section.style.display = sectionVisible ? "" : "none";
    visible += sectionVisible;
  });
  document.getElementById("empty").style.display = visible ? "none" : "block";
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (!currentTool) return;
  const button = document.getElementById("submit");
  button.disabled = true;
  button.textContent = "Procesando...";
  message.className = "message";
  message.textContent = "";

  try {
    let response;
    if (currentTool.json) {
      const data = {};
      new FormData(form).forEach((value, key) => data[key] = value);
      response = await fetch(currentTool.endpoint, {
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify(data)
      });
    } else {
      response = await fetch(currentTool.endpoint, {
        method:"POST",
        body:new FormData(form)
      });
    }

    if (!response.ok) {
      let error = "No se pudo procesar el archivo.";
      try {
        const data = await response.json();
        if (data.error) error = data.error;
      } catch {}
      throw new Error(error);
    }

    const blob = await response.blob();
    const disposition = response.headers.get("Content-Disposition") || "";
    const match = disposition.match(/filename="?([^";]+)"?/i);
    const filename = match ? match[1] : "nappix-archivo";
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    message.className = "message success";
    message.textContent = "¡Listo! Tu archivo se ha procesado y la descarga ha comenzado.";
  } catch (error) {
    message.className = "message error";
    message.textContent = error.message || "Ocurrió un error.";
  } finally {
    button.disabled = false;
    button.textContent = "Procesar archivo";
  }
});
// Abrir directamente la herramienta Unir PDF
if (window.location.hash === "#unir-pdf") {
  openTool("pdf-merge");
}

// Abrir directamente la herramienta Convertir imágenes
if (window.location.hash === "#convertir-imagenes") {
  openTool("image-convert");
}

</script>
</body>
</html>`);
});

// ==========================================
// ERRORES
// ==========================================

app.use(uploadError);

app.use((err, req, res, next) => {
  console.error("Error:", err.message);
  if (!res.headersSent) {
    res.status(500).json({ error: "Ocurrió un error interno al procesar la solicitud." });
  }
});

app.listen(PORT, () => {
  console.log(`ÑAPPIX 2.2.0 funcionando en el puerto ${PORT}`);
});
