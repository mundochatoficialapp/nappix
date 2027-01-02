const express = require("express");
const path = require("path");
const multer = require("multer");
const sharp = require("sharp");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { PDFDocument, StandardFonts } = require("pdf-lib");
const { PDFDocument: SecurePDFDocument } = require("@carboneio/pdf-lib");
const pdfParse = require("pdf-parse");
const ExcelJS = require("exceljs");
const { Document, Paragraph, TextRun, ImageRun, Packer } = require("docx");
const QRCode = require("qrcode");
const archiver = require("archiver");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { createCanvas } = require("@napi-rs/canvas");
const { execFile } = require("child_process");
const { promisify } = require("util");
const execFileAsync = promisify(execFile);
const ffmpegPath = require("ffmpeg-static");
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

// REDIRECCIÓN PERMANENTE DE WWW AL DOMINIO PRINCIPAL
app.use((req, res, next) => {
  if (req.hostname === "www.xn--appix-nta.com") {
    return res.redirect(301, `https://xn--appix-nta.com${req.originalUrl}`);
  }
  next();
});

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


const urls = [
  `${SITE_URL}/`,
  `${SITE_URL}/en/`,
  ...Object.keys(toolPages).map(path => `${SITE_URL}${path}`),
  ...Object.keys(englishToolRoutes).map(path => `${SITE_URL}${path}`),
  `${SITE_URL}/nosotros.html`,
  `${SITE_URL}/contacto.html`,
  `${SITE_URL}/privacidad.html`,
  `${SITE_URL}/blog.html`,
  `${SITE_URL}/en/nosotros.html`,
  `${SITE_URL}/en/contacto.html`,
  `${SITE_URL}/en/privacidad.html`,
  `${SITE_URL}/en/blog.html`
];


  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(url => `  <url>
    <loc>${url}</loc>
  </url>`).join("\n")}
</urlset>`;

  res.type("application/xml").send(sitemap);
});

// Servir PDF.js al navegador para generar las miniaturas de los documentos.
app.use("/pdfjs", express.static(
  path.join(__dirname, "node_modules", "pdfjs-dist", "build"),
  { maxAge: "1d" }
));

app.use(express.static(path.join(__dirname, "public"), { index: false }));

app.use("/api", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({
    error: "Has realizado varias solicitudes en poco tiempo. Espera unos minutos e inténtalo nuevamente."
  })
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

const jpgToPdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => {
    cb(null, ["image/jpeg"].includes(file.mimetype));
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
  const cleaned = String(name || "archivo")
    .replace(/\.[^.]+$/, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9 -]/g, "-")
    .replace(/-+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/-+$/g, "");

  return cleaned.slice(0, 60).trim().replace(/-+$/g, "") || "archivo";
}

function sendBuffer(res, buffer, filename, type) {
  const safeFilename = String(filename || "archivo")
    .replace(/["\\\\]/g, "_");
  const extensionIndex = safeFilename.lastIndexOf(".");
  const hasExtension = extensionIndex > 0;
  const name = hasExtension ? safeFilename.slice(0, extensionIndex) : safeFilename;
  const extension = hasExtension ? safeFilename.slice(extensionIndex) : "";
  const cleanName = name.replace(/^nappix-/i, "");
  const brandedName = /-nappix$/i.test(cleanName) ? cleanName : cleanName + "-nappix";
  const downloadName = brandedName + extension;

  res.setHeader("Content-Type", type || "application/octet-stream");
  res.setHeader("Content-Disposition",
    `attachment; filename="${downloadName}"`);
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
  "remove-bg", "image-convert", "image-compress", "image-resize", "image-crop", "image-transform",
  "pdf-merge", "pdf-split", "pdf-delete-pages", "pdf-rotate",
  "pdf-to-word", "pdf-to-images", "pdf-compress", "pdf-unlock", "pdf-sign", "pdf-edit", "pdf-excel", "jpg-pdf",
  "qr", "zip", "percentage-calculator",
  "media-convert", "audio-convert", "media-cut", "media-audio",
  "audio-cut", "audio-compress", "video-compress", "video-resize", "video-merge"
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

app.post("/api/image/crop", imageUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;
    const ratios = {
      "1:1": { width: 1200, height: 1200 },
      "4:5": { width: 1200, height: 1500 },
      "16:9": { width: 1920, height: 1080 },
      "9:16": { width: 1080, height: 1920 },
      "3:2": { width: 1200, height: 800 }
    };
    const positions = ["centre", "north", "south", "east", "west"];
    const size = ratios[String(req.body.ratio || "1:1")];
    const position = String(req.body.position || "centre");
    if (!size || !positions.includes(position)) {
      return res.status(400).json({ error: "Elige una proporción y una posición válidas." });
    }
    const output = await sharp(req.file.buffer, { failOn: "none" })
      .rotate()
      .resize(size.width, size.height, { fit: "cover", position })
      .png()
      .toBuffer();
    sendBuffer(res, output, safeName(req.file.originalname) + "-recortada.png", "image/png");
  } catch (e) {
    console.error("Recortar imagen:", e.message);
    res.status(500).json({ error: "No se pudo recortar la imagen." });
  }
});

app.post("/api/image/transform", imageUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;
    const degrees = Number(req.body.degrees || 0);
    const flip = String(req.body.flip || "none");
    if (![0, 90, 180, 270].includes(degrees) ||
        !["none", "horizontal", "vertical", "both"].includes(flip)) {
      return res.status(400).json({ error: "La rotación o el volteo seleccionado no es válido." });
    }
    let image = sharp(req.file.buffer, { failOn: "none" });
    image = degrees === 0 ? image.rotate() : image.rotate(degrees);
    if (flip === "horizontal" || flip === "both") image = image.flop();
    if (flip === "vertical" || flip === "both") image = image.flip();
    const output = await image.png().toBuffer();
    sendBuffer(res, output, safeName(req.file.originalname) + "-ajustada.png", "image/png");
  } catch (e) {
    console.error("Girar o voltear imagen:", e.message);
    res.status(500).json({ error: "No se pudo girar o voltear la imagen." });
  }
});

app.post("/api/resize/crop", imageUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;
    const width = Number(req.body.width);
    const height = Number(req.body.height);
    const density = Number(req.body.density || 96);
    if (!Number.isInteger(width) || !Number.isInteger(height) ||
        width < 1 || height < 1 || width > 3000 || height > 3000 ||
        width * height > 12000000) {
      return res.status(400).json({ error: "Las dimensiones elegidas no son válidas. Usa un máximo de 3000 px por lado y 12 megapíxeles." });
    }
    if (![96, 300].includes(density)) {
      return res.status(400).json({ error: "La resolución de salida no es válida." });
    }
    const output = await sharp(req.file.buffer, { failOn: "none" })
      .resize(width, height, { fit: "fill" })
      .withMetadata({ density })
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();
    sendBuffer(res, output, safeName(req.file.originalname) + "-nappix.jpg", "image/jpeg");
  } catch (e) {
    console.error("Recortar y redimensionar imagen:", e.message);
    res.status(500).json({ error: "No se pudo crear la imagen recortada." });
  }
});

// ==========================================
// PDF
// ==========================================

app.post(["/api/pdf/sign", "/api/pdf/edit"], multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 6, fieldSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = file.fieldname === "file" ? (file.mimetype === "application/pdf" || file.originalname.toLowerCase().endsWith(".pdf")) : (file.fieldname === "assets" && ["image/png", "image/jpeg"].includes(file.mimetype));
    cb(null, ok);
  }
}).fields([{ name: "file", maxCount: 1 }, { name: "assets", maxCount: 5 }]), async (req, res) => {
  try {
    const source = req.files && req.files.file && req.files.file[0];
    if (!source) return res.status(400).json({ error: "Selecciona un archivo PDF válido." });
    const pdf = await PDFDocument.load(source.buffer);
    const pages = pdf.getPages();
    if (!pages.length || pages.length > 100) return res.status(400).json({ error: "El PDF debe tener entre 1 y 100 páginas." });
    let elements;
    try { elements = JSON.parse(req.body.elements || "[]"); } catch { return res.status(400).json({ error: "La información de las firmas no es válida." }); }
    if (!Array.isArray(elements) || elements.length < 1 || elements.length > 100) return res.status(400).json({ error: "Añade al menos un elemento y no superes 100 elementos." });
    const embedded = [];
    for (const asset of (req.files.assets || [])) {
      if (asset.mimetype === "image/png") embedded.push(await pdf.embedPng(asset.buffer));
      else if (asset.mimetype === "image/jpeg") embedded.push(await pdf.embedJpg(asset.buffer));
      else throw new Error("Solo se admiten imágenes PNG o JPG.");
    }
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    for (const item of elements) {
      const pageIndex = Number(item.page), x = Number(item.x), y = Number(item.y), w = Number(item.w), h = Number(item.h);
      if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pages.length || ![x,y,w,h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.001 || y + h > 1.001) throw new Error("La posición de uno de los elementos no es válida.");
      const page = pages[pageIndex], pageWidth = page.getWidth(), pageHeight = page.getHeight();
      const box = { x: x * pageWidth, y: pageHeight - (y + h) * pageHeight, width: w * pageWidth, height: h * pageHeight };
      if (item.kind === "image") {
        const image = embedded[Number(item.asset)];
        if (!image) throw new Error("No se encontró una imagen de firma.");
        const fit = image.scaleToFit(box.width, box.height);
        page.drawImage(image, { x: box.x + (box.width - fit.width) / 2, y: box.y + (box.height - fit.height) / 2, width: fit.width, height: fit.height });
      } else if (item.kind === "text") {
        const value = String(item.text || "").trim().slice(0, 250);
        if (!value) continue;
        const size = Math.max(6, Math.min(48, Number(item.fontSize) || 14));
        page.drawText(value, { x: box.x, y: box.y + Math.max(0, (box.height - size) / 2), size, font, maxWidth: box.width });
      } else throw new Error("Tipo de elemento no admitido.");
    }
    sendBuffer(res, Buffer.from(await pdf.save()), safeName(source.originalname) + (req.path === "/api/pdf/edit" ? "-editado.pdf" : "-firmado.pdf"), "application/pdf");
  } catch (error) {
    console.error("Firmar PDF:", error.message);
    res.status(400).json({ error: "No se pudo firmar el PDF. Comprueba que no esté dañado o protegido y vuelve a intentarlo." });
  }
});

app.post("/api/pdf/to-excel", pdfUpload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "Selecciona un archivo PDF válido." });
    const parsed = await pdfParse(req.file.buffer);
    const sourceText = String(parsed.text || "").trim();
    if (!sourceText) return res.status(422).json({ error: "No se encontró texto seleccionable. Si es un PDF escaneado, utiliza primero la herramienta OCR." });
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "ÑAPPIX";
    const sheet = workbook.addWorksheet("Contenido del PDF");
    let rows = 0;
    for (const rawLine of sourceText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const cells = line.split(/\t+| {2,}/).map(value => value.trim()).filter(Boolean);
      sheet.addRow(cells.length > 1 ? cells : [line]);
      rows++;
      if (rows >= 10000) break;
    }
    if (!rows) return res.status(422).json({ error: "No se encontró contenido para convertir." });
    sheet.getRow(1).font = { bold: true };
    sheet.columns = Array.from({ length: Math.max(1, sheet.columnCount) }, (_, index) => ({ key: "c" + index, width: 28 }));
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    const output = Buffer.from(await workbook.xlsx.writeBuffer());
    sendBuffer(res, output, safeName(req.file.originalname) + "-excel.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  } catch (error) {
    console.error("PDF a Excel:", error.message);
    res.status(400).json({ error: "No se pudo convertir el PDF. Comprueba que no esté dañado o protegido." });
  }
});

app.post("/api/pdf/merge", pdfUpload.array("files", 10), async (req, res) => {
  try {
    if (!req.files || req.files.length < 2) {
      return res.status(400).json({
        error: "Selecciona al menos 2 archivos PDF."
      });
    }

    const merged = await PDFDocument.create();
    const sourcePdfs = [];

    for (const file of req.files) {
      const pdf = await PDFDocument.load(file.buffer);
      sourcePdfs.push(pdf);
    }

    let pageOrder;

    if (req.body.pageOrder) {
      pageOrder = JSON.parse(req.body.pageOrder);
    } else {
      pageOrder = [];

      sourcePdfs.forEach((pdf, fileIndex) => {
        for (let i = 1; i <= pdf.getPageCount(); i++) {
          pageOrder.push({
            fileIndex,
            pageNumber: i
          });
        }
      });
    }

    const totalPages = sourcePdfs.reduce(
      (total, pdf) => total + pdf.getPageCount(),
      0
    );

    if (!Array.isArray(pageOrder) || pageOrder.length !== totalPages) {
      throw new Error("El orden de las páginas no es válido.");
    }

    const usedPages = new Set();

    for (const item of pageOrder) {
      const fileIndex = Number(item.fileIndex);
      const pageNumber = Number(item.pageNumber);

      if (
        !Number.isInteger(fileIndex) ||
        !Number.isInteger(pageNumber) ||
        fileIndex < 0 ||
        fileIndex >= sourcePdfs.length ||
        pageNumber < 1 ||
        pageNumber > sourcePdfs[fileIndex].getPageCount()
      ) {
        throw new Error("Página no válida.");
      }

      const key = fileIndex + ":" + pageNumber;

      if (usedPages.has(key)) {
        throw new Error("Hay páginas repetidas.");
      }

      usedPages.add(key);

      const [page] = await merged.copyPages(
        sourcePdfs[fileIndex],
        [pageNumber - 1]
      );

      merged.addPage(page);
    }

    sendBuffer(
      res,
      Buffer.from(await merged.save()),
      "nappix-pdf-unido.pdf",
      "application/pdf"
    );

  } catch (e) {
    console.error("Error al unir PDF:", e);

    res.status(500).json({
      error: "No se pudieron unir los PDF. Comprueba que no estén protegidos."
    });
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
    const source = await PDFDocument.load(req.file.buffer);
    const total = source.getPageCount();
    const remove = pageNumbers(req.body.pages, total);
    if (!remove.length)
      return res.status(400).json({ error: "Selecciona al menos una página que deseas eliminar." });
    if (remove.length >= total)
      return res.status(400).json({ error: "No puedes eliminar todas las páginas." });

    let order;
    if (req.body.pageOrder) {
      order = JSON.parse(req.body.pageOrder);
    } else {
      order = Array.from({ length: total }, (_, index) => index + 1);
    }

    if (!Array.isArray(order) || order.length !== total ||
        order.some(page => !Number.isInteger(Number(page)) || Number(page) < 1 || Number(page) > total) ||
        new Set(order.map(Number)).size !== total) {
      return res.status(400).json({ error: "El nuevo orden de las páginas no es válido." });
    }

    const removed = new Set(remove);
    const keptPages = order.map(Number).filter(pageNumber => !removed.has(pageNumber - 1));
    const output = await PDFDocument.create();
    const copiedPages = await output.copyPages(source, keptPages.map(pageNumber => pageNumber - 1));
    copiedPages.forEach(page => output.addPage(page));

    sendBuffer(res, Buffer.from(await output.save()), safeName(req.file.originalname) + "-organizado.pdf", "application/pdf");
  } catch (e) {
    console.error("Error al eliminar u ordenar páginas:", e);
    res.status(500).json({ error: "No se pudieron eliminar u ordenar las páginas del PDF." });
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

app.post("/api/pdf/compress", pdfUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;

    const pdf = await PDFDocument.load(req.file.buffer);

    const optimized = await pdf.save({
      useObjectStreams: true
    });

    sendBuffer(
      res,
      Buffer.from(optimized),
      "nappix-pdf-comprimido.pdf",
      "application/pdf"
    );
  } catch (e) {
    res.status(500).json({
      error: "No se pudo optimizar el PDF. Comprueba que no esté protegido."
    });
  }
});

app.post("/api/pdf/unlock", pdfUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;

    // Solo se quita el cifrado cuando el usuario proporciona
    // la contraseña válida del documento.
    const password = String(req.body.password ?? "");
    const pdf = await SecurePDFDocument.load(req.file.buffer, { password });
    const unlockedPdf = await pdf.save({ useObjectStreams: true });

    sendBuffer(
      res,
      Buffer.from(unlockedPdf),
      safeName(req.file.originalname) + "-desbloqueado.pdf",
      "application/pdf"
    );
  } catch (e) {
    console.error("Error desbloqueando PDF:", e.name || "PDF error");
    res.status(400).json({
      error: "No se pudo desbloquear el PDF. Comprueba que la contraseña sea correcta y que el documento sea válido y compatible."
    });
  }
});

app.post("/api/pdf/protect", pdfUpload.single("file"), async (req, res) => {
  try {
    if (!requireFile(req, res)) return;

    const { password, confirmPassword } = req.body;

    if (!password || password.length < 4) {
      return res.status(400).json({
        error: "La contraseña debe tener al menos 4 caracteres."
      });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({
        error: "Las contraseñas no coinciden."
      });
    }

    const pdf = await SecurePDFDocument.load(req.file.buffer);

    await pdf.encrypt({
      userPassword: password,
      ownerPassword: crypto.randomBytes(32).toString("hex"),
      permissions: {
        printing: "highResolution",
        modifying: false,
        copying: false,
        annotating: false,
        fillingForms: false,
        contentAccessibility: true,
        documentAssembly: false
      }
    });

    const protectedPdf = await pdf.save();

    sendBuffer(
      res,
      Buffer.from(protectedPdf),
      "nappix-pdf-protegido.pdf",
      "application/pdf"
    );
  } catch (e) {
    console.error("Error protegiendo PDF:", e);
    res.status(500).json({
      error: "No se pudo proteger el PDF. Comprueba que sea válido y no esté dañado."
    });
  }
});

// ==========================================
// CONVERTIR JPG A PDF
// ==========================================

app.post("/api/jpg/to-pdf", jpgToPdfUpload.array("files", 10), async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({
        error: "Selecciona al menos una imagen JPG."
      });
    }

    const pdf = await PDFDocument.create();

    for (const file of req.files) {
      const image = await pdf.embedJpg(file.buffer);

      const page = pdf.addPage([
        image.width,
        image.height
      ]);

      page.drawImage(image, {
        x: 0,
        y: 0,
        width: image.width,
        height: image.height
      });
    }

    const output = await pdf.save({
      useObjectStreams: true
    });

    sendBuffer(
      res,
      Buffer.from(output),
      "nappix-jpg-a-pdf.pdf",
      "application/pdf"
    );

  } catch (e) {
    res.status(500).json({
      error: "No se pudieron convertir las imágenes. Comprueba que sean archivos JPG válidos."
    });
  }
});

app.post("/api/pdf/to-word", pdfUpload.single("file"), async (req, res) => {
  let pdf;
  let tempDir;
  try {
    if (!requireFile(req, res)) return;
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({ data: new Uint8Array(req.file.buffer), useSystemFonts: true, isEvalSupported: false });
    pdf = await task.promise;
    if (pdf.numPages > 30) return res.status(400).json({ error: "Se admiten hasta 30 páginas por conversión." });
    await pdf.destroy();
    pdf = null;
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "nappix-pdf-word-"));
    const inputPath = path.join(tempDir, "documento.pdf");
    const outputPath = path.join(tempDir, "documento.docx");
    await fs.promises.writeFile(inputPath, req.file.buffer);
    await execFileAsync("python3", [path.join(__dirname, "pdf_to_word.py"), inputPath, outputPath], { timeout: 120000, maxBuffer: 1024 * 1024 });
    const stat = await fs.promises.stat(outputPath);
    if (!stat.isFile() || stat.size < 100) throw new Error("DOCX inválido.");
    const output = await fs.promises.readFile(outputPath);
    return sendBuffer(res, output, safeName(req.file.originalname) + ".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  } catch (e) {
    console.error("PDF a Word avanzado:", e);
    if (!res.headersSent) {
      const timedOut = e.killed || e.signal === "SIGTERM";
      res.status(timedOut ? 504 : 500).json({ error: timedOut ? "La conversión tardó demasiado. Prueba con un PDF más pequeño." : "No se pudo reconstruir el PDF en Word. Comprueba que el archivo no esté dañado o protegido." });
    }
  } finally {
    if (pdf) await pdf.destroy().catch(() => {});
    if (tempDir) await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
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

if (pdf.numPages === 1) {
  const page = await pdf.getPage(1);
  const viewport = page.getViewport({ scale: 1.5 });
  const canvas = createCanvas(
    Math.ceil(viewport.width),
    Math.ceil(viewport.height)
  );

  await page.render({
    canvasContext: canvas.getContext("2d"),
    viewport
  }).promise;

  let buffer = canvas.toBuffer("image/png");

  if (format === "jpg") {
    buffer = await sharp(buffer)
      .jpeg({ quality: 90 })
      .toBuffer();
  }

  sendBuffer(
    res,
    buffer,
    `nappix-pagina.${format}`,
    format === "jpg" ? "image/jpeg" : "image/png"
  );

  return;
}
 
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

app.post("/api/media/audio-convert", mediaUpload.single("file"), async (req, res) => {
  let dir;
  try {
    if (!requireFile(req, res)) return;

    const inputExt = path.extname(req.file.originalname || "").slice(1).toLowerCase();
    const audioExtensions = new Set(["mp3", "m4a", "aac", "wav", "ogg", "oga", "opus", "flac", "wma"]);
    if (!audioExtensions.has(inputExt) || String(req.file.mimetype || "").startsWith("video/")) {
      return res.status(400).json({ error: "Selecciona un archivo de audio válido: MP3, WAV, OGG, M4A, AAC, OPUS, WMA o FLAC." });
    }

    const format = String(req.body.format || "mp3").toLowerCase();
    const formats = {
      mp3: { args: ["-c:a", "libmp3lame", "-q:a", "2"], mime: "audio/mpeg" },
      wav: { args: ["-c:a", "pcm_s16le"], mime: "audio/wav" },
      ogg: { args: ["-c:a", "libvorbis", "-q:a", "5"], mime: "audio/ogg" },
      aac: { args: ["-c:a", "aac", "-b:a", "192k", "-f", "adts"], mime: "audio/aac" },
      m4a: { args: ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"], mime: "audio/mp4" },
      flac: { args: ["-c:a", "flac"], mime: "audio/flac" }
    };
    if (!formats[format]) {
      return res.status(400).json({ error: "Elige MP3, WAV, OGG, AAC, M4A o FLAC como formato de salida." });
    }

    dir = tempDir();
    const input = path.join(dir, "entrada." + inputExt);
    const output = path.join(dir, "audio-convertido." + format);
    fs.copyFileSync(req.file.path, input);
    await runFfmpeg(["-y", "-i", input, "-map", "0:a:0", "-vn", ...formats[format].args, output]);
    sendBuffer(res, fs.readFileSync(output), safeName(req.file.originalname) + "." + format, formats[format].mime);
  } catch (e) {
    console.error("Conversión de audio:", e.message);
    res.status(500).json({ error: "No se pudo convertir el audio. Comprueba que el archivo contenga una pista de sonido válida." });
  } finally {
    if (dir) cleanup(dir);
  }
});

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
// NUEVO: REDIMENSIONAR VIDEO (GRATIS)
// ==========================================

app.post("/api/media/video-resize", mediaUpload.single("file"), async (req, res) => {
  let dir;
  try {
    if (!requireFile(req, res)) return;
    const inputExt = path.extname(req.file.originalname || "").slice(1).toLowerCase();
    if (!new Set(["mp4", "m4v", "mov", "mkv", "avi", "webm", "wmv", "mpg", "mpeg", "3gp", "ogv"]).has(inputExt))
      return res.status(400).json({ error: "Selecciona un archivo de video compatible." });
    const presets = { vertical: [1080,1920], square: [1080,1080], landscape: [1920,1080], portrait: [720,1280], hd: [1280,720], fullhd: [1920,1080] };
    const dimensions = presets[String(req.body.preset || "vertical")];
    if (!dimensions) return res.status(400).json({ error: "Selecciona un tamaño de video válido." });
    const mode = String(req.body.mode || "fit");
    if (!["fit", "crop"].includes(mode)) return res.status(400).json({ error: "Selecciona un modo de ajuste válido." });
    const [width, height] = dimensions;
    const filter = mode === "crop"
      ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
      : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`;
    dir = tempDir();
    const input = path.join(dir, "entrada." + inputExt);
    const output = path.join(dir, "video-redimensionado.mp4");
    fs.copyFileSync(req.file.path, input);
    await runFfmpeg(["-y","-i",input,"-map","0:v:0","-map","0:a?","-vf",filter,
      "-c:v","libx264","-preset","veryfast","-crf","23","-pix_fmt","yuv420p",
      "-c:a","aac","-b:a","128k","-movflags","+faststart",output]);
    sendBuffer(res, fs.readFileSync(output), safeName(req.file.originalname) + "-redimensionado.mp4", "video/mp4");
  } catch (e) {
    console.error("Redimensionar video:", e.message);
    res.status(500).json({ error: "No se pudo redimensionar el video. Comprueba que tenga una pista de imagen válida." });
  } finally { if (dir) cleanup(dir); }
});

// ==========================================
// UNIR VIDEOS
// ==========================================

app.post("/api/media/video-merge", mediaUpload.array("files", 5), async (req, res) => {
  let dir;
  try {
    const files = req.files || [];
    if (files.length < 2) return res.status(400).json({ error: "Selecciona al menos 2 videos para unir." });
    const extensions = new Set(["mp4", "m4v", "mov", "mkv", "avi", "webm", "wmv", "mpg", "mpeg", "3gp", "ogv"]);
    for (const file of files) {
      const ext = path.extname(file.originalname || "").slice(1).toLowerCase();
      if (!extensions.has(ext) || String(file.mimetype || "").startsWith("audio/")) {
        return res.status(400).json({ error: "Todos los archivos deben ser videos compatibles." });
      }
    }
    dir = tempDir();
    const normalized = [];
    for (let i = 0; i < files.length; i++) {
      const input = files[i].path;
      const output = path.join(dir, "clip-" + i + ".mp4");
      let probe = "";
      try {
        await execFileAsync(ffmpegPath, ["-hide_banner", "-nostdin", "-protocol_whitelist", "file", "-i", input], { timeout: 15000, maxBuffer: 1024 * 1024 });
      } catch (error) {
        probe = String(error.stderr || "") + String(error.stdout || "");
      }
      if (!/Video:/i.test(probe)) {
        return res.status(400).json({ error: "Uno de los archivos no contiene una pista de video válida." });
      }
      const hasAudio = /Audio:/i.test(probe);
      const args = ["-y", "-i", input];
      if (!hasAudio) args.push("-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100");
      args.push(
        "-map", "0:v:0", "-map", hasAudio ? "0:a:0" : "1:a:0",
        "-vf", "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,fps=30",
        "-af", "apad",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
        "-shortest", "-movflags", "+faststart", output
      );
      await runFfmpeg(args);
      normalized.push(output);
    }
    const listPath = path.join(dir, "lista.txt");
    fs.writeFileSync(listPath, normalized.map(file => "file '" + file + "'").join("\n") + "\n", "utf8");
    const output = path.join(dir, "videos-unidos.mp4");
    await runFfmpeg(["-y", "-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", "-movflags", "+faststart", output]);
    sendBuffer(res, fs.readFileSync(output), "videos-unidos.mp4", "video/mp4");
  } catch (e) {
    console.error("Unir videos:", e.message);
    res.status(500).json({ error: "No se pudieron unir los videos. Comprueba que los archivos sean válidos e inténtalo de nuevo." });
  } finally {
    if (dir) cleanup(dir);
  }
});

// ==========================================
// PÁGINA PRINCIPAL
// ==========================================


// ==========================================
// PÁGINAS INDIVIDUALES DE ÑAPPIX
// ==========================================

const toolPages = {
  "/convertir-imagenes": {
    tool: "image-convert",
    title: "Convertir imágenes JPG, PNG y WEBP online | ÑAPPIX",
    description: "Convierte imágenes entre formatos JPG, PNG y WEBP con ÑAPPIX. Una herramienta online para adaptar tus imágenes a diferentes usos sin instalar programas."
  },
  "/quitar-fondo-imagen": {
    tool: "remove-bg",
    title: "Quitar fondo de imagen online gratis | ÑAPPIX",
    description: "Elimina el fondo de una imagen desde tu navegador y descarga el resultado en PNG transparente. Tus fotos se procesan localmente en tu dispositivo."
  },
  "/comprimir-imagenes": {
    tool: "image-compress",
    title: "Comprimir imágenes y reducir su peso online | ÑAPPIX",
    description: "Reduce el tamaño de tus imágenes con ÑAPPIX. Comprime archivos para facilitar su almacenamiento, envío y publicación en páginas web."
  },
  "/redimensionar-imagenes": {
    tool: "image-resize",
    title: "Recortar fotos 3x4, 4x4 y cambiar tamaño online | ÑAPPIX",
    description: "Recorta fotos en tamaño 3x4, 4x4, pasaporte, visa y redes sociales. Ajusta el encuadre y descarga tu imagen JPG con ÑAPPIX."
  },
  "/recortar-imagenes": {
    tool: "image-crop",
    title: "Recortar imágenes online gratis | ÑAPPIX",
    description: "Recorta imágenes JPG, PNG y WEBP con proporciones cuadradas, verticales y horizontales. Ajusta la posición y descarga tu imagen gratis."
  },
  "/girar-voltear-imagenes": {
    tool: "image-transform",
    title: "Girar y voltear imágenes online gratis | ÑAPPIX",
    description: "Gira imágenes 90, 180 o 270 grados y voltéalas horizontal o verticalmente. Corrige la orientación de tus fotos gratis con ÑAPPIX."
  },
  "/calculadora-porcentajes": {
    tool: "percentage-calculator",
    title: "Calculadora de porcentajes online gratis | ÑAPPIX",
    description: "Calcula porcentajes, descuentos, aumentos y disminuciones fácilmente. Utiliza la calculadora de porcentajes online gratis de ÑAPPIX, sin instalar programas."
  },
  "/contador-palabras": {
    tool: "word-counter",
    title: "Contador de palabras y caracteres online gratis | ÑAPPIX",
    description: "Cuenta palabras, caracteres, frases y párrafos al instante. Usa el contador de palabras online gratis de ÑAPPIX, sin registrarte ni instalar programas."
  },
  "/generador-contrasenas": { tool: "password-generator", title: "Generador de contraseñas seguras online gratis | ÑAPPIX", description: "Crea contraseñas aleatorias con letras, números y símbolos. Ajusta su longitud y copia tu contraseña." },
  "/conversor-unidades": { tool: "unit-converter", title: "Conversor de unidades online gratis | ÑAPPIX", description: "Convierte unidades de longitud, peso y temperatura directamente en tu navegador." },
  "/comparar-textos": { tool: "text-compare", title: "Comparar textos online y encontrar diferencias | ÑAPPIX", description: "Compara dos textos y encuentra líneas añadidas o eliminadas directamente en tu navegador." },
  "/generador-facturas": { tool: "invoice-generator", title: "Generador de facturas PDF online gratis | ÑAPPIX", description: "Crea una factura sencilla y guárdala como PDF desde tu navegador." },
  "/firmar-pdf": { tool: "pdf-sign", title: "Firmar PDF online gratis | ÑAPPIX", description: "Añade firmas, iniciales, fechas, textos y logos a tus documentos PDF y descarga el resultado." },
  "/unir-pdf": {
    tool: "pdf-merge",
    title: "Unir varios archivos PDF en un solo documento | ÑAPPIX",
    description: "Combina dos o más documentos PDF en un solo archivo. Organiza tus páginas y reúne documentos con la herramienta para unir PDF de ÑAPPIX."
  },
  "/dividir-pdf": {
    tool: "pdf-split",
    title: "Dividir PDF y extraer páginas online | ÑAPPIX",
    description: "Extrae un rango de páginas de un documento PDF indicando dónde comienza y termina. Obtén un archivo independiente con ÑAPPIX."
  },
  "/eliminar-paginas-pdf": {
    tool: "pdf-delete",
    title: "Eliminar páginas de un PDF online | ÑAPPIX",
    description: "Elimina páginas de un PDF y reorganiza las restantes antes de descargar el documento."
  },
  "/quitar-paginas-en-blanco-pdf": {
    tool: "pdf-blank",
    title: "Quitar páginas en blanco de un PDF online | ÑAPPIX",
    description: "Detecta páginas que parecen estar vacías en tu PDF, revísalas y elimínalas para descargar una copia más limpia."
  },
  "/desbloquear-pdf": {
    tool: "pdf-unlock",
    title: "Desbloquear PDF con contraseña online | ÑAPPIX",
    description: "Quita la protección de un PDF utilizando la contraseña que conoces y descarga una copia sin contraseña."
  },
  "/ocr-pdf-imagenes": {
    tool: "pdf-ocr",
    title: "OCR online: extraer texto de PDF e imágenes | ÑAPPIX",
    description: "Reconoce texto en documentos PDF escaneados e imágenes JPG, PNG y WEBP. Copia el resultado o descárgalo como TXT."
  },
  "/rotar-pdf": {
    tool: "pdf-rotate",
    title: "Rotar y girar páginas de un PDF online | ÑAPPIX",
    description: "Corrige la orientación de tus documentos PDF con giros de 90, 180 o 270 grados. Ajusta las páginas para facilitar su lectura."
  },
  "/pdf-a-word": {
    tool: "pdf-word",
    title: "Convertir PDF a Word DOCX online | ÑAPPIX",
    description: "Convierte PDF a Word editable y conserva lo mejor posible el texto, las tablas, las imágenes y la distribución del documento."
  },
  "/pdf-a-imagenes": {
    tool: "pdf-images",
    title: "Convertir páginas PDF a imágenes JPG o PNG | ÑAPPIX",
    description: "Transforma las páginas de un documento PDF en imágenes JPG o PNG. Descarga los archivos generados juntos en un ZIP."
  },
 "/comprimir-pdf": {
    tool: "pdf-compress",
    title: "Comprimir PDF online gratis y reducir su tamaño | ÑAPPIX",
    description: "Intenta reducir el tamaño de tus archivos PDF gratis y online con ÑAPPIX. Sube tu documento y descarga el resultado. La reducción depende del contenido original."
},
  "/jpg-a-pdf": {
    tool: "jpg-pdf",
    title: "Convertir imágenes JPG a PDF online | ÑAPPIX",
    description: "Convierte una o varias imágenes JPG en un solo documento PDF. Reúne tus fotografías en un archivo fácil de compartir."
  },
  "/proteger-pdf": {
    tool: "pdf-protect",
    title: "Proteger PDF con contraseña online | ÑAPPIX",
    description: "Añade una contraseña a tus documentos PDF con ÑAPPIX. Escribe y confirma la clave antes de procesar el archivo."
  },
  "/editar-pdf": { tool: "pdf-edit", title: "Editar PDF online: añadir texto e imágenes | ÑAPPIX", description: "Añade textos e imágenes sobre las páginas de tus documentos PDF y descarga una copia editada." },
  "/pdf-a-excel": { tool: "pdf-excel", title: "Convertir PDF a Excel online gratis | ÑAPPIX", description: "Extrae texto y contenido tabular de un PDF y organízalo en una hoja de cálculo Excel XLSX." },
  "/crear-codigo-qr": {
    tool: "qr",
    title: "Crear códigos QR para enlaces y textos | ÑAPPIX",
    description: "Genera códigos QR a partir de enlaces o textos. Crea un código que permita acceder fácilmente a la información que deseas compartir."
  },
  "/comprimir-archivos-zip": {
    tool: "zip",
    title: "Crear archivos ZIP y agrupar documentos | ÑAPPIX",
    description: "Agrupa varios archivos en un solo documento ZIP. Organiza hasta cinco archivos para facilitar su almacenamiento y distribución."
  },
  "/convertir-audio": {
    tool: "audio-convert",
    title: "Convertir audio online a MP3, WAV y otros formatos | ÑAPPIX",
    description: "Convierte archivos de audio entre MP3, WAV, OGG, AAC, M4A y FLAC gratis online. Cambia el formato de tus canciones y grabaciones con ÑAPPIX."
  },
  "/convertir-audio-video": {
    tool: "media-convert",
    title: "Convertir formatos de audio y video online | ÑAPPIX",
    description: "Convierte archivos multimedia y selecciona un formato de salida como MP4, WEBM, MP3, WAV u OGG, según el tipo de archivo."
  },
  "/recortar-video": {
    tool: "media-cut",
    title: "Recortar videos y extraer fragmentos online | ÑAPPIX",
    description: "Recorta un video online con vista previa y controles de inicio y final. Selecciona el fragmento que quieres conservar y descarga un nuevo archivo MP4."
  },
  "/extraer-audio": {
    tool: "media-audio",
    title: "Extraer audio de un video y convertirlo a MP3 | ÑAPPIX",
    description: "Extrae el sonido de videos y otros archivos multimedia online. Descarga la pista de audio como MP3, sin modificar el archivo original."
  },
  "/cortar-audio": {
    tool: "audio-cut",
    title: "Cortar y recortar archivos de audio online | ÑAPPIX",
    description: "Visualiza la onda del audio y arrastra sobre ella los marcadores de inicio y final para elegir con precisión el fragmento que deseas guardar en MP3."
  },
  "/comprimir-audio": {
    tool: "audio-compress",
    title: "Comprimir audio MP3 y reducir su tamaño | ÑAPPIX",
    description: "Reduce el tamaño de tus archivos de audio y selecciona una calidad de salida de 64k, 96k, 128k o 192k para generar un MP3."
  },
  "/redimensionar-video": {
    tool: "video-resize",
    title: "Redimensionar videos para TikTok, Reels y YouTube | ÑAPPIX",
    description: "Adapta tus videos a formatos verticales, cuadrados u horizontales para redes sociales. Ajusta el encuadre y descarga el resultado en MP4."
  },
  "/unir-videos": {
    tool: "video-merge",
    title: "Unir videos online gratis y combinar varios clips | ÑAPPIX",
    description: "Une varios videos en un solo archivo MP4 gratis y online. Combina clips en el orden que elijas, sin instalar programas, con ÑAPPIX."
  },
  "/comprimir-video": {
    tool: "video-compress",
    title: "Comprimir videos MP4 y reducir su tamaño | ÑAPPIX",
    description: "Reduce el tamaño de tus videos con ÑAPPIX. Selecciona el nivel de compresión para generar un archivo MP4 más ligero."
  },};


// ENGLISH LANDING PAGE — first international release
app.get(["/en", "/en/"], (req, res) => {
  const groups = [
    { title: "Image tools", items: [
      ["Remove image background", "/en/remove-background", "Create transparent PNG images.", "✂️"],
      ["Convert images", "/en/convert-images", "Convert JPG, PNG and WEBP files.", "🔄"],
      ["Compress images", "/en/compress-images", "Reduce image file sizes.", "📉"],
      ["Resize images", "/en/resize-images", "Resize photos for documents, printing and social media.", "📐"],
      ["Crop images", "/en/crop-images", "Crop images into square, portrait and landscape formats.", "✂️"],
      ["Rotate and flip images", "/en/rotate-flip-images", "Correct image orientation and flip photos.", "🔄"]
    ]},
    { title: "PDF tools", items: [
      ["Merge PDF files", "/en/merge-pdf", "Combine multiple PDF documents into one file.", "📚"],
      ["Split PDF", "/en/split-pdf", "Extract the pages or page range you need.", "✂️"],
      ["Delete PDF pages", "/en/delete-pdf-pages", "Remove pages and rearrange your PDF.", "🗑️"],
      ["Remove blank PDF pages", "/en/remove-blank-pdf-pages", "Find, review and remove blank pages.", "🧹"],
      ["Unlock PDF", "/en/unlock-pdf", "Remove opening-password protection using a password you know.", "🔓"],
      ["OCR: extract text from PDF and images", "/en/ocr-pdf-images", "Recognize text in scanned PDF documents and images.", "🔎"],
      ["Rotate PDF", "/en/rotate-pdf", "Correct the orientation of PDF pages.", "🔃"],
      ["PDF to Word", "/en/pdf-to-word", "Convert PDF documents to editable Word files.", "📝"],
      ["PDF to images", "/en/pdf-to-images", "Convert PDF pages to JPG or PNG images.", "🖼️"],
      ["Compress PDF", "/en/compress-pdf", "Try to reduce the size of your PDF files.", "🗜️"],
      ["JPG to PDF", "/en/jpg-to-pdf", "Combine JPG images into a single PDF.", "📸"],
      ["Sign PDF", "/en/sign-pdf", "Add signatures, initials, dates, text and logos to PDF documents.", "✍️"],
      ["Protect PDF", "/en/protect-pdf", "Protect your PDF documents with a password.", "🔒"],
      ["Edit PDF", "/en/edit-pdf", "Add text and make supported edits to PDF documents.", "✏️"],
      ["PDF to Excel", "/en/pdf-to-excel", "Convert supported PDF tables into Excel spreadsheets.", "📊"]
    ]},
    { title: "Audio and video tools", items: [
      ["Convert audio", "/en/convert-audio", "Convert MP3, WAV, OGG and other audio formats.", "🎧"],
      ["Convert audio and video", "/en/convert-media", "Convert audio and video files between supported formats.", "🔄"],
      ["Trim video", "/en/trim-video", "Save only the video segment you need.", "🎞️"],
      ["Extract audio", "/en/extract-audio", "Extract an audio track from a video.", "🎵"],
      ["Trim audio", "/en/trim-audio", "Select and save an audio segment.", "✂️"],
      ["Compress audio", "/en/compress-audio", "Reduce the size of audio files.", "📉"],
      ["Compress video", "/en/compress-video", "Reduce the size of video files.", "📦"],
      ["Resize video", "/en/resize-video", "Prepare videos for Reels, TikTok and YouTube.", "📐"],
      ["Merge videos", "/en/merge-videos", "Combine video clips into one MP4 file.", "🎬"]
    ]},
    { title: "Additional tools", items: [
      ["Create a QR code", "/en/create-qr-code", "Generate QR codes from links and text.", "🔳"],
      ["Create ZIP files", "/en/create-zip", "Bundle multiple files into one ZIP archive.", "🗜️"],
      ["Percentage calculator", "/en/percentage-calculator", "Calculate percentages, discounts, increases and decreases.", "％"],
      ["Word and character counter", "/en/word-counter", "Count words, characters, sentences and paragraphs.", "📝"],
      ["Password generator", "/en/password-generator", "Create strong random passwords.", "🔐"],
      ["Unit converter", "/en/unit-converter", "Convert length, weight and temperature.", "📏"],
      ["Compare texts", "/en/text-compare", "Find differences between two texts.", "📝"],
      ["Invoice generator", "/en/invoice-generator", "Create invoices and save them as PDF.", "🧾"]
    ]}
  ];
  const cards = groups.map(group => `
    <section class="group">
      <h2>${group.title}</h2>
      <div class="tools">${group.items.map(([name, href, desc, emoji]) => `
        <a class="tool" href="${href}"><div class="emoji">${emoji}</div><strong>${name}</strong><small>${desc}</small></a>
      `).join("")}</div>
    </section>
  `).join("");
  res.set("Content-Language", "en");
  res.send(`<!doctype html>
<html lang="en">
<head>
<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-6809874345809793" crossorigin="anonymous"></script>

<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Free Online Tools for Images, PDF, Audio and Video | ÑAPPIX</title>
<meta name="description" content="Use free online tools to convert and compress images, edit PDF files, create QR codes and process audio and video with ÑAPPIX.">
<meta name="robots" content="index,follow">
<link rel="canonical" href="${SITE_URL}/en/">
<link rel="alternate" hreflang="es" href="${SITE_URL}/">
<link rel="alternate" hreflang="en" href="${SITE_URL}/en/">
<link rel="alternate" hreflang="x-default" href="${SITE_URL}/">
<meta property="og:type" content="website">
<meta property="og:locale" content="en_US">
<meta property="og:site_name" content="ÑAPPIX">
<meta property="og:title" content="Free Online Tools | ÑAPPIX">
<meta property="og:description" content="Convert, compress and organize your files online for free.">
<meta property="og:url" content="${SITE_URL}/en/">
<style>
*{box-sizing:border-box}body{margin:0;background:#f7f6fb;color:#201b35;font-family:Arial,sans-serif}header{background:#fff;border-bottom:1px solid #ebe8f4}.nav{max-width:1150px;margin:auto;padding:17px 22px;display:flex;justify-content:space-between;align-items:center}.logo{font-size:27px;font-weight:800;color:#7046e8;text-decoration:none}.logo span{color:#087f78}.lang{color:#7046e8;font-weight:700;text-decoration:none}main{max-width:1100px;margin:auto;padding:35px 22px 70px}.hero{text-align:center;padding:58px 22px;background:linear-gradient(135deg,#f1ebff,#fff 55%,#eafffc);border:1px solid #e8e1fb;border-radius:25px}.tag{color:#7046e8;font-size:12px;font-weight:800;letter-spacing:.08em}.hero h1{font-size:clamp(32px,5vw,52px);line-height:1.1;color:#4321a5;margin:18px auto;max-width:800px}.hero p{max-width:720px;margin:auto;color:#625d73;line-height:1.7}.benefits{margin-top:22px;color:#4321a5;font-weight:700}.group{margin-top:38px}.group h2{font-size:21px}.tools{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px}.tool{position:relative;overflow:hidden;display:flex;flex-direction:column;align-items:flex-start;gap:0;background:linear-gradient(145deg,#fff,#faf8ff);border:1px solid #e9e2fa;border-radius:20px;padding:24px;text-align:left;text-decoration:none;cursor:pointer;transition:all .25s ease;min-height:155px;color:#201b35;font:inherit;box-shadow:0 4px 14px rgba(67,33,165,.04)}.tool:hover{transform:translateY(-6px);border-color:#bcaafa;box-shadow:0 14px 30px rgba(67,33,165,.12);background:#fff}.tool .emoji{display:flex;align-items:center;justify-content:center;width:52px;height:52px;flex:0 0 52px;border-radius:16px;background:#f0ebff;font-size:27px;margin-bottom:16px}.tool strong{display:block;font-size:16px;font-weight:800;margin-bottom:8px;color:#4321a5}.tool small{display:block;color:#625d73;font-size:13px;line-height:1.6}.tool:focus-visible{outline:3px solid #7046e8;outline-offset:4px}@media(max-width:850px){.tools{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:560px){.tools{grid-template-columns:1fr}.tool{min-height:130px;padding:20px}.tool .emoji{width:46px;height:46px;font-size:24px;margin-bottom:12px}.tool strong{font-size:15px}}.note{margin-top:35px;padding:18px;background:#fff;border:1px solid #ebe8f4;border-radius:14px;color:#625d73;line-height:1.6;font-size:13px}footer{text-align:center;padding:25px;color:#625d73;font-size:13px}.site-footer{margin-top:56px;padding:42px 20px 24px;color:#e9e3ff;background:linear-gradient(135deg,#24134f 0%,#4321a5 58%,#30206f 100%)}.footer-inner{max-width:1100px;margin:0 auto;text-align:center}.footer-brand{display:inline-flex;align-items:center;gap:3px;color:#fff;text-decoration:none;font-size:34px;font-weight:800;letter-spacing:-2px}.footer-brand span{color:#45dfd0}.footer-tagline{margin:9px 0 22px;color:#d8cff7;font-size:14px;line-height:1.6}.footer-social{display:flex;justify-content:center;gap:12px;flex-wrap:wrap;margin:0 auto 25px}.footer-social a{display:inline-flex;align-items:center;gap:9px;padding:10px 16px;border:1px solid #ffffff45;border-radius:999px;color:#fff;text-decoration:none;font-size:13px;font-weight:700}.footer-social a:hover{background:#ffffff1c;border-color:#ffffffa8}.footer-social svg{width:18px;height:18px;fill:currentColor;flex:0 0 auto}.footer-domain{display:inline-block;margin:0 0 18px;color:#fff;text-decoration:none;font-size:15px;font-weight:700}.footer-bottom{padding-top:18px;border-top:1px solid #ffffff30;color:#c9bee9;font-size:11px;line-height:1.7}@media(max-width:560px){.site-footer{margin-top:38px;padding:34px 16px 20px}.footer-brand{font-size:30px}.footer-social{gap:9px}.footer-social a{padding:9px 13px}}@media(max-width:600px){.nav{padding:15px}.hero{padding:40px 17px}}header{position:sticky;top:0;z-index:10}nav{display:flex;align-items:center;gap:8px;flex-wrap:wrap}nav a{color:#201b35;font-size:14px;font-weight:700;padding:10px 15px;border-radius:12px;text-decoration:none;transition:background .2s,color .2s}nav a:hover{background:#f0ebff;color:#7046e8}@media(max-width:760px){.nav{flex-direction:column;gap:15px}nav{justify-content:center}nav a{padding:9px 12px;font-size:13px}}
.seo-content{margin-top:42px;padding:28px 30px;background:#fff;border:1px solid #e9e2fa;border-radius:18px;color:#625d73;line-height:1.75}.seo-content h2{margin:0 0 18px;color:#4321a5;font-size:22px}.seo-content p{margin:10px 0}.seo-content ul{padding-left:22px;margin:14px 0 0}.seo-content li{margin:9px 0}.faq details{padding:14px 0;border-bottom:1px solid #eee9f8}.faq details:last-child{border-bottom:0}.faq summary{color:#4321a5;font-weight:700;cursor:pointer}.faq details p{margin:10px 0 0}@media(max-width:560px){.seo-content{padding:22px 18px}.seo-content h2{font-size:20px}}
</style>
</head>
<body>
<header><div class="nav"><a class="logo" href="/en/">ÑAPP<span>IX</span></a><nav><a href="/en/">Home</a><a href="/en/convert-images">Images</a><a href="/en/merge-pdf">Merge PDF</a><a href="/en/blog.html">Blog</a><a href="/en/nosotros.html">About us</a><a href="/en/contacto.html">Contact</a><a href="/en/privacidad.html">Privacy</a><a href="/">Español</a></nav></div></header>
<main>
<section class="hero"><span class="tag">FREE ONLINE DIGITAL TOOLS</span><h1>Free online tools to convert and organize your files</h1><p>Convert images, compress files, edit PDF documents, create QR codes and work with audio and video — right from your browser.</p><div class="benefits">✓ Free to use &nbsp; ✓ No installation required &nbsp; ✓ Easy to use</div></section>
${cards}
<div class="note"><strong>English version:</strong> Use ÑAPPIX tools in English. You can switch to the Spanish version at any time.</div>
<section class="seo-content">
  <h2>How to prepare files before using an online tool</h2>
  <p>Start by checking the file format and the result you need. Image tools accept JPG, PNG and WEBP files up to 15 MB. PDF tools accept files up to 25 MB each; the number of files depends on the operation. Always check the limit shown beside the upload control.</p>
  <p>Keep an original copy before editing. When the download is ready, open it and verify that the pages, order, orientation and quality meet your needs.</p>
  <p>File handling depends on the selected tool: some operations run in your browser, while others use temporary server-side processing. Read our <a href="/en/privacidad.html">Privacy Policy</a> and avoid uploading confidential or sensitive information.</p>
</section>
<section class="seo-content faq">
  <h2>Frequently asked questions about ÑAPPIX</h2>
  <details><summary>Is ÑAPPIX free?</summary><p>The available tools can be used without creating an account or installing desktop software. An internet connection and a compatible browser are required.</p></details>
  <details><summary>Can I use ÑAPPIX on my phone?</summary><p>Yes. You can open the tools in an up-to-date browser on a phone, tablet or computer. Processing large files also depends on your device's memory and performance.</p></details>
  <details><summary>Which image formats are supported?</summary><p>Image tools support JPG, PNG and WEBP, although available input and output formats can vary by tool. PNG supports transparency; JPG does not.</p></details>
  <details><summary>What can I do with PDF files?</summary><p>You can merge, split, rotate, compress, sign and convert PDF files using the relevant tools. Each tool has its own file-size, page and feature limits.</p></details>
  <details><summary>Are my files processed in the browser?</summary><p>It depends on the tool. Some operations run locally in your browser, while others use temporary server processing. See the <a href="/en/privacidad.html">Privacy Policy</a> for details.</p></details>
  <details><summary>What should I do if a file does not process?</summary><p>Check that the file is not damaged, uses a supported format and stays within the stated limit. Keep your original and <a href="/en/contacto.html">contact us</a> with the tool name and error message. Do not send confidential files.</p></details>
</section>
<section class="seo-content">
  <h2>Use online file tools carefully</h2>
  <p>Only process files you have the right to use. Keep a backup before making changes and check every downloaded result before sharing or replacing the original.</p>
  <ul>
    <li>Avoid uploading passwords, banking details or confidential documents.</li>
    <li>Review converted documents because complex layouts may not be preserved exactly.</li>
    <li>Respect copyright and other people's privacy when editing images, audio, video and documents.</li>
    <li>Results can vary with the file format, size, quality and structure.</li>
  </ul>
</section>
</main>
<footer class="site-footer">
  <div class="footer-inner">
    <a class="footer-brand" href="/en/" aria-label="ÑAPPIX - Home">ÑAPP<span>IX</span></a>
    <p class="footer-tagline">Free online tools to make your digital life easier.</p>
    <div class="footer-social" aria-label="Social media">
      <a href="https://www.facebook.com/nappixweb/" target="_blank" rel="noopener noreferrer" aria-label="ÑAPPIX on Facebook">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13.5 21v-8.2h2.8l.4-3.2h-3.2V7.5c0-.9.3-1.6 1.6-1.6h1.7V3.1c-.3 0-1.4-.1-2.6-.1-2.6 0-4.3 1.6-4.3 4.5v2.1H7v3.2h2.9V21h3.6z"/></svg>
        Facebook
      </a>
      <a href="https://www.instagram.com/nappixweb/" target="_blank" rel="noopener noreferrer" aria-label="ÑAPPIX on Instagram">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 2h9A5.5 5.5 0 0 1 22 7.5v9a5.5 5.5 0 0 1-5.5 5.5h-9A5.5 5.5 0 0 1 2 16.5v-9A5.5 5.5 0 0 1 7.5 2zm0 2A3.5 3.5 0 0 0 4 7.5v9A3.5 3.5 0 0 0 7.5 20h9a3.5 3.5 0 0 0 3.5-3.5v-9A3.5 3.5 0 0 0 16.5 4h-9zM12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm5.2-3.5a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4z"/></svg>
        Instagram
      </a>
    </div>
    <a class="footer-domain" href="${SITE_URL}/">ñappix.com</a>
    <div class="footer-bottom"><div style="display:flex;justify-content:center;gap:12px 20px;flex-wrap:wrap;margin:0 0 14px"><a href="/en/nosotros.html" style="color:#fff">About us</a><a href="/en/contacto.html" style="color:#fff">Contact</a><a href="/en/privacidad.html" style="color:#fff">Privacy</a><a href="/en/blog.html" style="color:#fff">Blog</a></div>© ${new Date().getFullYear()} ÑAPPIX. All rights reserved. · <a href="/" style="color:#fff">Spanish version</a></div>
  </div>
</footer>
</body></html>`);
});

// Preguntas frecuentes específicas para cada herramienta
const toolFaqs = {
  "remove-bg": [
    ["¿Cómo quitar el fondo de una imagen?", "Selecciona una imagen JPG, PNG o WEBP de hasta 15 MB y pulsa Quitar fondo. El navegador prepara el modelo de detección, analiza la imagen y genera una vista previa con transparencia para descargarla en PNG."],
    ["¿La imagen se sube a un servidor de ÑAPPIX?", "No. La fotografía se procesa en tu navegador y no se envía a los servidores de ÑAPPIX. Para utilizar la función, el navegador descarga los componentes necesarios del motor de procesamiento y el modelo desde servicios externos."],
    ["¿Qué formato tiene la descarga?", "El resultado se descarga en PNG, un formato que admite transparencia. JPG no conserva un fondo transparente."],
    ["¿Qué tipo de fotografías dan mejores resultados?", "Suelen funcionar mejor las imágenes nítidas en las que la persona u objeto principal se distingue claramente del fondo y tiene buena iluminación."],
    ["¿Puedo quitar el fondo de cualquier imagen?", "El resultado depende de la imagen y del modelo de detección. Fondos complejos, objetos pequeños, cabello fino, transparencias o sujetos poco definidos pueden producir bordes imperfectos."],
    ["¿Por qué tarda más la primera vez?", "En el primer uso se cargan el motor y el modelo de detección. El tiempo depende de tu conexión, el dispositivo y el tamaño de la imagen."],
    ["¿Qué tamaño máximo admite?", "Puedes seleccionar imágenes JPG, PNG o WEBP de hasta 15 MB. Si la imagen es demasiado grande o supera el límite de procesamiento, reduce sus dimensiones e inténtalo de nuevo."]
  ],
  "image-convert": [
    ["¿Qué formatos de imagen puedo convertir?", "Puedes cargar imágenes JPG, PNG o WEBP y elegir PNG, JPG o WEBP como formato de salida. La herramienta permite convertir entre estos tres formatos."],
    ["¿Cómo convierto una imagen paso a paso?", "Selecciona una imagen JPG, PNG o WEBP, elige el formato de salida en el menú y pulsa Procesar archivo. Cuando termine la conversión, ÑAPPIX descargará automáticamente una copia en el formato elegido."],
    ["¿Cuál es la diferencia entre JPG, PNG y WEBP?", "JPG es habitual en fotografías y suele generar archivos relativamente ligeros, pero no admite transparencia. PNG conserva la transparencia y es útil para gráficos, capturas e imágenes con bordes definidos. WEBP es un formato moderno que puede ofrecer archivos más ligeros con buena calidad; su compatibilidad depende del programa o plataforma donde quieras utilizarlo."],
    ["¿Cuándo debería elegir JPG?", "Elige JPG para fotografías y para compartir imágenes cuando no necesites un fondo transparente. La conversión de ÑAPPIX utiliza calidad JPEG 90; al ser un formato con pérdida, puede modificar algunos detalles de la imagen."],
    ["¿Cuándo debería elegir PNG?", "Elige PNG cuando necesites conservar transparencia o utilizar gráficos, logotipos y capturas con bordes nítidos. PNG utiliza compresión sin pérdida, aunque el archivo puede quedar más pesado que un JPG o WEBP."],
    ["¿Cuándo debería elegir WEBP?", "WEBP puede ser una buena opción para imágenes de sitios web y contenido digital cuando la plataforma de destino lo admite. ÑAPPIX genera WEBP con calidad 90; comprueba la compatibilidad antes de compartirlo o publicarlo."],
    ["¿La conversión mantiene la calidad original?", "Depende del formato de salida. PNG utiliza compresión sin pérdida, mientras que JPG y WEBP se generan con calidad 90 y pueden descartar parte de la información de la imagen. Conserva el original si necesitas comparar o volver a convertir."],
    ["¿Puedo convertir una imagen PNG transparente a JPG?", "Sí, pero JPG no admite transparencia. Si el archivo de origen tiene zonas transparentes, estas no podrán conservarse en el resultado JPG. Elige PNG o WEBP si necesitas mantener transparencia."],
    ["¿Qué tamaño máximo de imagen admite?", "Puedes cargar una imagen JPG, PNG o WEBP de hasta 15 MB por operación. La herramienta procesa un archivo a la vez."],
    ["¿Puedo convertir varias imágenes al mismo tiempo?", "Actualmente la herramienta convierte un archivo por operación. Para convertir otra imagen, repite el proceso con el siguiente archivo."],
    ["¿Necesito instalar un programa?", "No. Puedes utilizar el conversor directamente desde el navegador, sin instalar un editor de imágenes."],
    ["¿La conversión cambia las dimensiones de la imagen?", "La herramienta convierte el formato y aplica la orientación indicada por los metadatos de la fotografía. No ofrece controles para cambiar manualmente el ancho o el alto; utiliza la herramienta de redimensionar si necesitas otras dimensiones."]
  ],
  "image-compress": [
    ["¿Qué formatos puedo comprimir?", "ÑAPPIX acepta imágenes JPG, PNG y WEBP de hasta 15 MB por archivo. El resultado conserva el formato de origen: JPG se descarga como JPG, PNG como PNG y WEBP como WEBP."],
    ["¿Cómo comprimir una imagen paso a paso?", "Selecciona una imagen JPG, PNG o WEBP, pulsa Procesar archivo y espera a que termine. El navegador descargará una copia comprimida con el sufijo -comprimida en el nombre."],
    ["¿La imagen pierde calidad?", "En JPG y WEBP se aplica una compresión con pérdida, por lo que pueden cambiar algunos detalles. En PNG se utiliza compresión sin pérdida: no debería alterar los píxeles, aunque el tamaño final depende de la imagen."],
    ["¿Por qué mi PNG no queda mucho más pequeño?", "PNG utiliza compresión sin pérdida. Si la imagen ya está optimizada o contiene muchos detalles, la reducción puede ser pequeña e incluso el archivo resultante puede no pesar menos."],
    ["¿Puedo elegir el nivel de compresión?", "La herramienta aplica automáticamente sus ajustes según el formato. Actualmente no ofrece un control manual de calidad ni una comparación antes y después."],
    ["¿Qué tamaño máximo admite?", "Puedes cargar un archivo JPG, PNG o WEBP de hasta 15 MB. Si supera ese límite, reduce sus dimensiones o utiliza una copia más pequeña."],
    ["¿Para qué sirve comprimir imágenes?", "Una imagen más ligera puede facilitar el envío por correo o mensajería, ocupar menos espacio y ayudar a reducir el peso de una página web. Comprueba siempre que el resultado conserve la calidad que necesitas."]
  ],
  "image-resize": [
    ["¿Cómo redimensionar una imagen con ÑAPPIX?", "Selecciona una imagen JPG, PNG o WEBP de hasta 15 MB, elige una medida predeterminada o personalizada y ajusta el encuadre. Después pulsa Procesar archivo para descargar el resultado en JPG."],
    ["¿Puedo crear una foto 3x4 o 4x4?", "Sí. Elige el tamaño 3 × 4 cm o 4 × 4 cm, ajusta la posición de la foto y descarga el archivo JPG preparado a 300 DPI."],
    ["¿Puedo hacer una foto para pasaporte o visa?", "Puedes seleccionar el formato 35 × 45 mm o 2 × 2 pulgadas. Las medidas son orientativas: revisa siempre las dimensiones, el fondo y demás requisitos oficiales del país y trámite."],
    ["¿Qué tamaños para redes sociales están disponibles?", "Hay opciones para publicación cuadrada de Instagram, historias o estados verticales, miniatura de YouTube, portada de Facebook y foto de perfil de LinkedIn."],
    ["¿Puedo definir el ancho y el alto?", "Sí. Selecciona Tamaño personalizado e introduce el ancho y el alto en píxeles. Cada lado admite hasta 3000 píxeles y el área total no puede superar 12 megapíxeles."],
    ["¿Cómo ajusto el encuadre de la fotografía?", "Arrastra la imagen dentro del marco para moverla y utiliza el control de zoom para acercarla o alejarla. Así puedes ubicar el rostro o el objeto principal antes de generar el archivo."],
    ["¿Puedo cambiar el fondo de la foto?", "Sí. Puedes conservar el fondo original o elegir blanco, azul, rojo, gris o un color personalizado. Al elegir un color, se utiliza detección automática con IA en el navegador para intentar separar a la persona del fondo; el resultado puede variar según la foto."],
    ["¿La opción de fondo de color funciona con cualquier fotografía?", "No garantiza un recorte perfecto. Los fondos complejos, el cabello fino, las sombras, los objetos transparentes o una iluminación poco uniforme pueden afectar la detección. Revisa la vista previa antes de descargar."],
    ["¿La herramienta conserva la fotografía completa?", "Sí. Selecciona Mantener foto completa · sin recortar para adaptar la imagen sin elegir un marco de recorte. Las demás opciones utilizan un encuadre con dimensiones específicas."],
    ["¿La foto resultante se descarga en JPG?", "Sí. La herramienta genera un archivo JPG. Conserva también la imagen original por si necesitas otra medida o un encuadre diferente."]
  ],
  "image-crop": [
    ["¿Cómo recortar una imagen online con ÑAPPIX?", "Selecciona una imagen JPG, PNG o WEBP de hasta 15 MB. Escoge la proporción que necesitas y la posición que deseas conservar. Después pulsa Procesar archivo para descargar la imagen recortada."],
    ["¿Qué proporciones de recorte están disponibles?", "Puedes elegir entre cuadrado 1:1, vertical 4:5, vertical 9:16, horizontal 16:9 y horizontal 3:2. Cada opción genera una imagen con dimensiones predefinidas."],
    ["¿Para qué sirve la proporción 1:1?", "El formato 1:1 crea una imagen cuadrada. Puede servir para fotos de perfil, publicaciones cuadradas y otros diseños que necesitan ancho y alto iguales."],
    ["¿Qué proporción puedo usar para una publicación vertical?", "Puedes probar 4:5 para una imagen vertical o 9:16 para historias, estados y contenido de pantalla completa en teléfonos."],
    ["¿Qué diferencia hay entre 16:9 y 3:2?", "Ambas son proporciones horizontales. 16:9 es un formato panorámico habitual en videos y miniaturas; 3:2 es una proporción más cercana a la fotografía tradicional."],
    ["¿Puedo elegir qué parte de la imagen conservar?", "Sí. En Posición del recorte puedes priorizar el centro, la parte superior, inferior, izquierda o derecha de la fotografía."],
    ["¿Puedo mover el recorte libremente con el mouse?", "Esta herramienta ofrece posiciones predefinidas: centro, arriba, abajo, izquierda y derecha. No incluye un marco de recorte de movimiento libre."],
    ["¿Se pierde una parte de la fotografía al recortar?", "Sí. Para adaptar la imagen a la proporción seleccionada, se conservan las dimensiones del marco y se descartan las zonas que quedan fuera. Elige la posición que mejor mantenga el contenido importante."],
    ["¿Qué formato tiene la imagen descargada?", "El resultado se genera en formato PNG, independientemente de que la imagen original sea JPG, PNG o WEBP."],
    ["¿Cuál es el tamaño máximo de archivo?", "Puedes seleccionar una imagen de hasta 15 MB. Se admiten archivos JPG, PNG y WEBP. Si el archivo supera el límite, intenta reducir su tamaño antes de cargarlo."],
    ["¿Recortar una imagen reduce necesariamente su peso?", "No necesariamente. El recorte cambia las dimensiones y genera un archivo PNG, pero el peso final depende del contenido y de la imagen original."],
    ["¿La herramienta es gratuita y requiere instalación?", "Puedes utilizar el recortador online desde el navegador sin instalar un programa. Selecciona tu imagen, configura el recorte y descarga el resultado."]
  ],
  "image-transform": [
    ["¿Cómo girar una imagen online?", "Selecciona una imagen JPG, PNG o WEBP, elige el ángulo de giro y pulsa Procesar archivo. ÑAPPIX genera una copia ajustada en formato PNG para descargar."],
    ["¿Puedo girar una imagen 90, 180 o 270 grados?", "Sí. Puedes elegir 90 grados hacia la derecha, 180 grados para invertir la orientación o 270 grados para girarla 90 grados hacia la izquierda."],
    ["¿Qué diferencia hay entre girar y voltear una imagen?", "Girar cambia la orientación de la imagen en un ángulo. Voltear crea un reflejo horizontal, vertical o en ambos sentidos."],
    ["¿Qué significa voltear horizontalmente?", "La imagen se refleja de izquierda a derecha, como si la observaras en un espejo. Puede servir para corregir una foto reflejada."],
    ["¿Qué significa voltear verticalmente?", "La imagen se invierte de arriba abajo. La parte superior pasa a quedar abajo y viceversa."],
    ["¿Puedo girar y voltear la misma imagen?", "Sí. Puedes seleccionar un ángulo de giro y, además, aplicar un volteo horizontal, vertical o ambos antes de procesar el archivo."],
    ["¿Qué formatos de imagen acepta la herramienta?", "Puedes cargar imágenes JPG, PNG y WEBP. El archivo resultante se descarga en formato PNG."],
    ["¿Cuál es el tamaño máximo de imagen?", "La herramienta admite un archivo de hasta 15 MB por operación. Si supera ese límite, reduce el tamaño del archivo e inténtalo de nuevo."],
    ["¿Girar o voltear reduce la calidad de la imagen?", "La herramienta genera un nuevo archivo PNG. El resultado depende de la imagen original y de su contenido; revisa la descarga antes de utilizarla."],
    ["¿Puedo usar la herramienta desde el celular?", "Sí. Abre ÑAPPIX desde el navegador de tu celular, selecciona una imagen compatible y elige los ajustes de giro o volteo."],
    ["¿Necesito instalar un programa para girar una foto?", "No. Puedes utilizar la herramienta desde el navegador, sin instalar un editor de imágenes."]
  ],
  "pdf-merge": [
    ["¿Cómo unir varios archivos PDF en uno solo?", "Selecciona al menos dos documentos PDF, revisa las miniaturas de sus páginas y pulsa Procesar archivo. ÑAPPIX generará un único PDF con el contenido seleccionado."],
    ["¿Cuántos archivos PDF puedo unir?", "Puedes seleccionar entre dos y diez archivos PDF en una sola operación."],
    ["¿Cuál es el tamaño máximo de cada PDF?", "Cada documento puede pesar hasta 25 MB. El límite se aplica a cada archivo individual."],
    ["¿Puedo cambiar el orden de los documentos?", "Sí. Antes de procesar, arrastra las miniaturas de las páginas para colocarlas en el orden en que deben aparecer en el PDF final."],
    ["¿Puedo cambiar el orden de páginas de distintos archivos?", "Sí. La vista previa reúne las páginas de los documentos seleccionados y puedes reorganizarlas para crear una secuencia personalizada."],
    ["¿Se mantienen todas las páginas?", "La herramienta incorpora las páginas de los archivos seleccionados. No está diseñada para eliminar páginas durante la unión; utiliza la herramienta para eliminar páginas si necesitas excluir alguna."],
    ["¿Puedo unir PDF protegidos con contraseña?", "Los documentos que requieren una contraseña para abrirse pueden no procesarse correctamente. Utiliza archivos que puedas abrir sin introducir una clave."],
    ["¿Puedo unir archivos PDF desde el celular?", "Sí. Abre ÑAPPIX en el navegador de tu celular, selecciona al menos dos PDF y organiza sus páginas antes de procesarlos."],
    ["¿Necesito instalar un programa?", "No. Puedes combinar tus documentos directamente desde el navegador, sin instalar un editor de PDF."],
    ["¿La herramienta es gratis?", "Sí. Puedes utilizar la herramienta de unión de PDF de ÑAPPIX gratis y descargar el documento resultante."],
    ["¿La unión modifica el contenido de los documentos?", "La herramienta combina las páginas en un nuevo archivo PDF. Revisa el documento descargado para confirmar que el orden y el contenido sean los esperados."],
    ["¿Qué hago si no se puede unir un archivo?", "Comprueba que el documento se abra correctamente, que no esté dañado ni protegido con contraseña y que no supere los 25 MB. Después, vuelve a intentarlo."]
  ],
  "pdf-split": [
    ["¿Cómo dividir un PDF y extraer páginas?", "Selecciona un documento PDF, indica el número de la primera página y el de la última página del fragmento que necesitas, y pulsa Procesar archivo. ÑAPPIX creará un nuevo PDF con ese rango."],
    ["¿Puedo extraer una sola página de un PDF?", "Sí. Escribe el mismo número como página inicial y página final para crear un PDF que contenga únicamente esa página."],
    ["¿Puedo extraer varias páginas consecutivas?", "Sí. Indica la primera y la última página del tramo que deseas conservar. Se incluirán todas las páginas comprendidas entre esos dos números."],
    ["¿Puedo seleccionar páginas sueltas, por ejemplo la 1, 3 y 5?", "Esta herramienta extrae un rango continuo entre una página inicial y una final. Para seleccionar páginas no consecutivas, utiliza una herramienta que permita organizar o eliminar páginas."],
    ["¿La numeración empieza desde la primera página?", "Sí. Los números se cuentan desde la primera página del PDF. Comprueba la numeración del documento antes de indicar el rango."],
    ["¿Qué pasa si escribo un rango de páginas incorrecto?", "La página inicial no puede ser posterior a la página final ni superar el total de páginas del documento. Corrige los números e inténtalo de nuevo."],
    ["¿Se modifica el PDF original?", "No. La herramienta genera un nuevo archivo PDF con las páginas del rango indicado; el documento original permanece separado."],
    ["¿Qué tamaño máximo admite?", "Puedes cargar un archivo PDF de hasta 25 MB por operación."],
    ["¿Puedo dividir varios PDF al mismo tiempo?", "La herramienta procesa un documento por operación. Para extraer páginas de otro PDF, repite el proceso con el siguiente archivo."],
    ["¿Puedo dividir un PDF desde el celular?", "Sí. Abre ÑAPPIX desde el navegador de tu celular, selecciona el documento e indica las páginas que deseas extraer."],
    ["¿Necesito instalar un programa?", "No. Puedes extraer un rango de páginas directamente desde el navegador, sin instalar un editor de PDF."],
    ["¿La herramienta es gratis?", "Sí. Puedes utilizar la herramienta para dividir PDF de ÑAPPIX gratis y descargar el nuevo documento."]
  ],
  "pdf-blank": [
    ["¿Cómo detecta ÑAPPIX las páginas en blanco?", "La herramienta revisa una vista previa de cada página y marca las que parecen no tener contenido visible. La detección es automática y orientativa."],
    ["¿Debo revisar las páginas marcadas?", "Sí. Antes de descargar el resultado, revisa las miniaturas. Una página clara o con contenido muy tenue podría parecer vacía."],
    ["¿Puedo conservar una página marcada por error?", "Sí. Haz clic en la miniatura marcada para quitarla de la selección y conservar esa página."],
    ["¿Se modifica mi PDF original?", "No. ÑAPPIX genera un nuevo archivo PDF y deja intacto el documento original."],
    ["¿Qué tamaño máximo admite?", "Puedes cargar un PDF de hasta 25 MB por operación."]
  ],
  "pdf-delete": [
    ["¿Cómo elimino páginas de un PDF?", "Selecciona tu documento PDF y espera a que aparezcan las miniaturas. Haz clic en cada página que quieras quitar; las páginas seleccionadas quedarán marcadas. Después pulsa Procesar archivo para descargar el documento actualizado."],
    ["¿Puedo eliminar varias páginas a la vez?", "Sí. Puedes marcar varias miniaturas en una misma operación. Revisa cuáles están seleccionadas antes de procesar el documento."],
    ["¿También puedo cambiar el orden de las páginas?", "Sí. Arrastra las miniaturas para organizar las páginas que vas a conservar. ÑAPPIX aplica el nuevo orden y excluye las páginas marcadas para eliminar."],
    ["¿Puedo eliminar una sola página?", "Sí. Marca la miniatura de la página que deseas quitar y procesa el documento. El PDF descargado conservará las demás páginas."],
    ["¿Puedo eliminar todas las páginas del PDF?", "No. Debes conservar al menos una página para generar el nuevo documento."],
    ["¿Puedo eliminar páginas no consecutivas?", "Sí. Selecciona individualmente las miniaturas que quieras quitar, aunque estén separadas dentro del documento."],
    ["¿Se modifica el archivo PDF original?", "No se sobrescribe el archivo que seleccionaste. ÑAPPIX genera y descarga un nuevo PDF con las páginas restantes y el orden elegido."],
    ["¿Qué tamaño máximo admite?", "Puedes cargar un archivo PDF de hasta 25 MB por operación."],
    ["¿Puedo procesar varios PDF al mismo tiempo?", "No. La herramienta trabaja con un documento PDF por operación. Para editar otro archivo, inicia un nuevo proceso."],
    ["¿Qué ocurre si no selecciono ninguna página?", "La herramienta te pedirá que selecciones al menos una página para eliminar antes de continuar."],
    ["¿Puedo usar la herramienta desde el celular?", "Sí. Abre ÑAPPIX en el navegador de tu celular, selecciona el PDF y toca las miniaturas para marcar las páginas que deseas quitar. Arrastrar y ordenar puede resultar más cómodo en una pantalla grande."],
    ["¿Puedo eliminar páginas de un PDF protegido con contraseña?", "Los PDF cifrados o protegidos pueden no abrirse para su edición. Si el documento no se puede procesar, comprueba sus permisos y utiliza una copia que puedas abrir y editar."]
  ],
  "pdf-edit": [
    ["¿Qué puedo añadir al PDF?", "Puedes colocar textos e imágenes sobre las páginas, moverlos y ajustar su tamaño."],
    ["¿Puedo modificar el texto original?", "No. Esta herramienta añade elementos encima del documento; no reescribe ni elimina el texto original."],
    ["¿Se conserva el PDF original?", "Sí. Se genera una copia editada independiente."],
    ["¿Cómo añadir texto a un PDF?", "Abre el documento, selecciona la opción de texto, escribe el contenido y colócalo en la página. Ajusta su posición y tamaño antes de procesar el archivo."],
    ["¿Cómo insertar una imagen o un logo?", "Selecciona una imagen desde tu dispositivo y colócala sobre la página del PDF. Revisa el tamaño y la ubicación en la vista previa."],
    ["¿Puedo mover o cambiar el tamaño de los elementos?", "Sí. Selecciona el texto o la imagen añadida y utiliza los controles disponibles para ajustar su posición y tamaño."],
    ["¿Puedo editar todas las páginas?", "Puedes añadir elementos a las páginas que necesites desde la vista previa. Comprueba cada página antes de descargar el documento."],
    ["¿El contenido añadido queda integrado en el PDF?", "Los elementos se incorporan al archivo de salida como contenido visible del documento. No equivale a editar el texto original."],
    ["¿Puedo usar esta herramienta para corregir un error del texto original?", "No directamente. Como el texto original no se reemplaza, puedes cubrir una zona y añadir texto encima, pero el resultado puede no ser adecuado para documentos formales."],
    ["¿La herramienta modifica el archivo de mi dispositivo?", "No. ÑAPPIX genera una copia editada para descargar y no sobrescribe el PDF que seleccionaste."]
  ],
  "pdf-excel": [
    ["¿Cómo convertir PDF a Excel?", "Sube un PDF con texto seleccionable y ÑAPPIX organizará el contenido extraído en una hoja XLSX."],
    ["¿Convierte tablas complejas exactamente?", "La distribución depende de cómo esté creado el PDF; puede ser necesario revisar las columnas en Excel."],
    ["¿Puedo convertir un PDF escaneado?", "Primero utiliza OCR para reconocer el texto del documento y después conviértelo a Excel."],
    ["¿Qué tipo de PDF ofrece mejores resultados?", "Los documentos digitales con texto seleccionable suelen ser más adecuados que los escaneos. La estructura del archivo influye en cómo se distribuyen los datos."],
    ["¿Se conservan las filas y columnas?", "La herramienta intenta organizar el contenido tabular, pero no garantiza que todas las filas, columnas o celdas queden exactamente como en el PDF original."],
    ["¿Puedo convertir varias páginas?", "Sí, puedes procesar el contenido del documento seleccionado. Revisa las hojas generadas para comprobar que la información de las páginas se haya organizado correctamente."],
    ["¿Qué archivo se descarga?", "El resultado se genera como un libro de Excel en formato XLSX, que puedes abrir con Microsoft Excel y programas compatibles."],
    ["¿Puedo convertir varios PDF a la vez?", "La herramienta procesa un documento por operación. Repite el procedimiento para cada archivo adicional."],
    ["¿Se modifica el PDF original?", "No. Se genera un archivo XLSX independiente y el PDF seleccionado permanece sin cambios."],
    ["¿Qué hago si faltan datos en la hoja?", "Comprueba si el PDF contiene texto seleccionable y si sus tablas tienen una estructura clara. En documentos escaneados, ejecuta OCR antes de convertir y revisa el resultado."]
  ],
  "pdf-sign": [
    ["¿Cómo firmar un PDF con ÑAPPIX?", "Sube tu documento, crea una firma dibujándola, escribiendo tu nombre o cargando una imagen. Colócala en la página que necesites y descarga el PDF firmado."],
    ["¿Puedo añadir más de una firma?", "Sí. Puedes colocar varias firmas, iniciales, fechas, textos y logos en distintas páginas."],
    ["¿Puedo mover o cambiar el tamaño de la firma?", "Sí. Selecciona el elemento en la vista previa para moverlo o ajustar su tamaño antes de descargar."],
    ["¿Se modifica el PDF original?", "No. ÑAPPIX genera una copia firmada y deja intacto el archivo original."],
    ["¿La firma es una firma digital certificada?", "No. Esta herramienta inserta una representación visual de tu firma en el PDF; no aplica un certificado digital ni sustituye una firma electrónica cualificada."]
  ],
  "pdf-rotate": [
    ["¿Cómo puedo girar un PDF online?", "Selecciona tu documento PDF, elige el ángulo de giro disponible y pulsa Procesar archivo. Cuando termine, podrás descargar una copia con la orientación corregida."],
    ["¿Qué ángulos de rotación puedo elegir?", "Puedes girar el documento 90, 180 o 270 grados. Estas opciones permiten corregir páginas que aparecen de lado o al revés."],
    ["¿Se giran todas las páginas del PDF?", "Sí. La herramienta aplica el giro elegido a todas las páginas del documento, no permite seleccionar páginas individuales."],
    ["¿Puedo girar un PDF que está de lado?", "Sí. Si las páginas aparecen en orientación horizontal o vertical incorrecta, elige 90 o 270 grados según la dirección que necesites."],
    ["¿Cómo pongo un PDF que está al revés en su posición correcta?", "Selecciona la rotación de 180 grados. Esta opción invierte la orientación de cada página para dejarla boca arriba."],
    ["¿Puedo girar solo una página del documento?", "No. Actualmente el giro se aplica a todas las páginas del PDF. Si necesitas modificar una sola página, puedes separar primero el documento con la herramienta Dividir PDF y luego girar el archivo resultante."],
    ["¿Se cambia el archivo original?", "No. ÑAPPIX genera un nuevo PDF rotado para descargar; el archivo que seleccionaste no se sobrescribe."],
    ["¿Qué tamaño máximo de PDF puedo subir?", "La herramienta permite cargar archivos PDF de hasta 25 MB por operación."],
    ["¿Puedo girar varios PDF al mismo tiempo?", "No. Se procesa un documento PDF por operación. Para girar otro archivo, inicia un nuevo proceso."],
    ["¿Puedo utilizarla desde mi celular?", "Sí. Abre ÑAPPIX en el navegador de tu celular, selecciona el PDF y elige el ángulo de rotación antes de procesarlo."],
    ["¿Se modifica el contenido del PDF al girarlo?", "La herramienta cambia la orientación de las páginas. No está diseñada para editar el texto, las imágenes ni otros elementos del documento."],
    ["¿Qué hago si el PDF no se puede procesar?", "Comprueba que el archivo sea un PDF válido, que no esté dañado y que no tenga restricciones de cifrado que impidan abrirlo. También verifica que no supere los 25 MB."]
  ],
  "pdf-word": [
    ["¿Cómo convertir un PDF a Word online?", "Selecciona tu documento PDF en la herramienta PDF a Word y pulsa Procesar archivo. ÑAPPIX intentará convertir su contenido en un documento DOCX que podrás abrir y editar en un programa compatible con Word."],
    ["¿El documento Word queda completamente editable?", "El archivo DOCX generado permite editar el contenido que se haya podido reconstruir. La facilidad de edición depende de la estructura, las fuentes y los elementos del PDF original."],
    ["¿Se conserva el diseño original del PDF?", "La conversión intenta mantener la distribución de la página, los textos, las imágenes y las tablas. Sin embargo, pueden cambiar los saltos de línea, márgenes, posiciones o tamaños de algunos elementos."],
    ["¿Puedo convertir un PDF escaneado a Word?", "Los PDF escaneados que contienen únicamente imágenes pueden no tener texto extraíble. Esta herramienta no realiza reconocimiento óptico de caracteres (OCR), por lo que necesitarás un PDF con texto seleccionable para obtener mejores resultados."],
    ["¿Se convierten las tablas del PDF?", "La herramienta intenta detectar y reconstruir tablas, pero el resultado depende de cómo estén organizadas en el documento. Revisa filas, columnas y alineaciones después de la conversión."],
    ["¿Se conservan las imágenes del documento?", "La conversión intenta conservar las imágenes y su ubicación. Algunos elementos gráficos complejos pueden cambiar de tamaño o posición en el archivo Word."],
    ["¿Qué formato tiene el archivo descargado?", "El resultado se genera en formato DOCX, compatible con Microsoft Word y otros editores que admiten documentos de Word."],
    ["¿Cuántas páginas puede tener el PDF?", "La herramienta admite documentos PDF de hasta 30 páginas por conversión."],
    ["¿Cuál es el tamaño máximo del PDF?", "Puedes seleccionar un archivo PDF de hasta 25 MB por operación."],
    ["¿Puedo convertir varios PDF a la vez?", "No. La herramienta procesa un documento PDF por operación. Para convertir otro, inicia un nuevo proceso."],
    ["¿Puedo convertir un PDF protegido con contraseña?", "Los PDF cifrados o protegidos pueden no abrirse para la conversión. Utiliza un documento que puedas abrir sin restricciones de contraseña."],
    ["¿Qué hago si la conversión falla o el Word se ve diferente?", "Comprueba que el PDF no esté dañado, que no tenga contraseña y que cumpla los límites de 25 MB y 30 páginas. Si el DOCX se genera pero cambia el diseño, revisa y ajusta el formato desde tu editor de Word."]
  ],
  "pdf-images": [
    ["¿Cómo convertir un PDF a imágenes con ÑAPPIX?", "Abre la herramienta PDF a imágenes, selecciona tu documento PDF, elige JPG o PNG y pulsa Procesar archivo. ÑAPPIX convertirá las páginas y preparará la descarga."],
    ["¿Qué formatos de imagen puedo elegir?", "Puedes convertir las páginas del PDF a JPG o PNG. No se ofrecen otros formatos de salida en esta herramienta."],
    ["¿Cómo se descargan las imágenes?", "Si el PDF contiene varias páginas, las imágenes se reúnen en un archivo ZIP para descargarlas juntas. Si contiene una sola página, se descarga directamente un archivo JPG o PNG."],
    ["¿Puedo convertir todas las páginas del documento?", "Sí. La herramienta procesa todas las páginas del PDF; no incluye una selección para convertir únicamente algunas páginas."],
    ["¿Cuántas páginas puede tener el PDF?", "Puedes convertir documentos de hasta 30 páginas por operación."],
    ["¿Cuál es el tamaño máximo del archivo?", "Puedes seleccionar un archivo PDF de hasta 25 MB por operación."],
    ["¿Puedo convertir varios PDF al mismo tiempo?", "No. Se procesa un documento PDF por operación. Cuando termine, puedes iniciar otro proceso con un archivo diferente."],
    ["¿Qué resolución tienen las imágenes generadas?", "Las páginas se renderizan con una escala de 1,5 respecto a las dimensiones del PDF. El resultado depende del tamaño de página y del contenido original."],
    ["¿JPG o PNG: cuál debo elegir?", "JPG suele ser práctico para páginas con fotografías y archivos más ligeros. PNG puede conservar mejor los bordes del texto y los gráficos, aunque el archivo puede ocupar más espacio."],
    ["¿El texto de la página se puede editar después?", "No. La herramienta crea imágenes de las páginas; el texto pasa a formar parte de la imagen y no queda como texto editable."],
    ["¿Puedo convertir un PDF escaneado?", "Sí. Como se convierte la página visual en una imagen, también puedes convertir documentos escaneados, siempre que el PDF se pueda abrir y procesar."],
    ["¿Qué hago si la conversión falla?", "Comprueba que el PDF no esté dañado o protegido, que tenga 30 páginas o menos y que no supere los 25 MB. Si el problema continúa, prueba con una copia del documento."]
  ],
 
"pdf-compress": [
  ["¿Cómo comprimir un PDF online con ÑAPPIX?", "Abre la herramienta Comprimir PDF, selecciona un documento PDF y pulsa Procesar archivo. Cuando termine, descarga el nuevo documento optimizado."],
  ["¿Cómo intenta reducir el tamaño de un PDF esta herramienta?", "ÑAPPIX vuelve a guardar el documento utilizando flujos de objetos para optimizar su estructura interna. No aplica un proceso de recompresión de imágenes ni ofrece un nivel de compresión ajustable."],
  ["¿La compresión garantiza que el PDF quede más pequeño?", "No. El resultado depende de la estructura y el contenido del archivo original. Algunos PDF pueden reducir su tamaño, mientras que otros pueden quedar prácticamente iguales o incluso aumentar ligeramente."],
  ["¿Puedo comprimir un PDF que contiene fotografías?", "Sí, puedes procesarlo, pero la herramienta no recomprime las fotografías ni reduce su resolución. Si las imágenes son la parte más pesada del documento, la reducción puede ser limitada."],
  ["¿Se pierde calidad en el texto o las imágenes?", "La herramienta optimiza la estructura del PDF y no convierte sus imágenes a otra calidad. Aun así, revisa el archivo descargado para comprobar que se visualice correctamente."],
  ["¿Puedo elegir el nivel o la calidad de compresión?", "No. La herramienta realiza una optimización automática y no incluye controles para elegir calidad, resolución o intensidad de compresión."],
  ["¿Qué tamaño máximo de archivo admite?", "Puedes seleccionar un archivo PDF de hasta 25 MB por operación."],
  ["¿Puedo comprimir varios PDF al mismo tiempo?", "No. Se procesa un documento PDF por operación. Para comprimir otro archivo, inicia un nuevo proceso."],
  ["¿El archivo original se modifica?", "No. ÑAPPIX genera un nuevo archivo llamado nappix-pdf-comprimido.pdf. El documento original que seleccionaste no se sobrescribe."],
  ["¿Puedo comprimir un PDF protegido con contraseña?", "Los documentos cifrados o protegidos pueden no abrirse correctamente. Si aparece un error, comprueba que puedas abrir el PDF y que no tenga restricciones de contraseña."],
  ["¿Puedo utilizar el compresor desde mi celular?", "Sí. Abre ÑAPPIX en el navegador de tu celular, selecciona el PDF y pulsa Procesar archivo. La descarga dependerá de las opciones de tu navegador."],
  ["¿Qué hago si el archivo no reduce su tamaño?", "Es posible que el PDF ya esté optimizado o que su peso provenga principalmente de imágenes y otros elementos que esta herramienta no recomprime. Puedes reducir el tamaño de las imágenes antes de crear el PDF y volver a intentarlo."]
 ],

  "jpg-pdf": [
    ["¿Cómo convertir imágenes JPG a PDF con ÑAPPIX?", "Abre la herramienta JPG a PDF, selecciona una o varias imágenes JPG y pulsa Procesar archivo. ÑAPPIX las reúne en un solo documento PDF para descargar."],
    ["¿Cuántas imágenes JPG puedo convertir?", "Puedes seleccionar hasta 10 imágenes JPG en una misma operación."],
    ["¿Qué formatos de imagen admite?", "La herramienta admite imágenes JPG o JPEG. No permite seleccionar PNG o WEBP en esta conversión."],
    ["¿Cuál es el tamaño máximo de cada imagen?", "Cada imagen puede pesar hasta 15 MB. El límite se aplica a cada archivo seleccionado."],
    ["¿Puedo convertir una sola imagen JPG?", "Sí. Puedes seleccionar una sola imagen o reunir varias en un único documento PDF."],
    ["¿En qué orden aparecen las imágenes en el PDF?", "Las imágenes se incorporan siguiendo el orden en que aparecen en la selección de archivos. Organízalas antes de procesar el documento."],
    ["¿Cada imagen ocupa una página del PDF?", "Sí. La herramienta crea una página para cada imagen y utiliza las dimensiones de esa imagen para definir el tamaño de la página."],
    ["¿Se recortan o estiran las fotografías?", "La herramienta coloca cada imagen en una página con sus dimensiones originales, sin aplicar controles adicionales de recorte o ajuste."],
    ["¿Puedo cambiar el tamaño de página a A4?", "No hay una opción para elegir un tamaño de papel como A4. El tamaño de cada página se basa en las dimensiones de la imagen correspondiente."],
    ["¿Se modifica la calidad de las imágenes?", "Las imágenes JPG se incorporan al PDF sin ofrecer un control para ajustar la calidad o la compresión. El resultado depende de los archivos originales."],
    ["¿Puedo convertir imágenes desde el celular?", "Sí. Abre ÑAPPIX en el navegador de tu celular, selecciona las imágenes JPG y procesa el archivo. La descarga dependerá de las opciones del navegador."],
    ["¿Qué hago si una imagen no se puede convertir?", "Comprueba que el archivo sea un JPG válido, que no esté dañado y que no supere los 15 MB. También puedes probar con otra copia de la imagen."]
  ],
  "pdf-ocr": [
    ["¿Qué es el OCR y para qué sirve?", "El OCR es una tecnología que reconoce las letras y palabras de una imagen o de un PDF escaneado y las convierte en texto que puedes copiar o descargar."],
    ["¿Cómo extraer texto de un PDF o una imagen?", "Selecciona un PDF escaneado o una imagen JPG, PNG o WEBP, elige el idioma del documento y pulsa Extraer texto. Cuando termine el reconocimiento, podrás copiar el resultado o descargarlo como archivo TXT."],
    ["¿Qué tipos de archivos admite?", "Puedes utilizar imágenes JPG, PNG y WEBP de hasta 15 MB, o documentos PDF de hasta 10 páginas."],
    ["¿Qué idiomas reconoce?", "Puedes elegir español, inglés o español e inglés si el documento contiene ambos idiomas."],
    ["¿Puedo extraer texto de un PDF escaneado?", "Sí. La herramienta convierte las páginas del PDF en imágenes y aplica reconocimiento OCR para intentar detectar el texto."],
    ["¿El texto reconocido será exactamente igual al original?", "No siempre. La precisión depende de la nitidez, resolución, orientación, iluminación y calidad del documento. Revisa y corrige el texto después de extraerlo."],
    ["¿Puedo copiar y descargar el texto?", "Sí. Utiliza Copiar texto para llevar el resultado al portapapeles o Descargar TXT para guardar un archivo de texto."],
    ["¿Mis archivos se suben a los servidores de ÑAPPIX?", "El reconocimiento se realiza en tu navegador. Los archivos se procesan localmente y no se envían a los servidores de ÑAPPIX. El navegador puede cargar los componentes necesarios del motor OCR desde servicios externos."],
    ["¿Por qué el reconocimiento puede tardar?", "La primera vez se descargan los componentes del motor OCR y los datos del idioma seleccionado. El tiempo también depende del tamaño del archivo y de la capacidad del dispositivo."],
    ["¿Qué hago si no reconoce bien el texto?", "Prueba con una imagen más nítida, derecha y con buen contraste. Selecciona el idioma correcto y evita fotografías borrosas, sombras o páginas inclinadas."]
  ],
  "pdf-unlock": [
    ["¿Cómo desbloquear un PDF con ÑAPPIX?", "Selecciona el PDF e introduce la contraseña que conoces para abrirlo. ÑAPPIX generará una copia sin contraseña."],
    ["¿Necesito conocer la contraseña del PDF?", "Sí. Debes conocer la contraseña válida del documento. ÑAPPIX no adivina, recupera ni elimina contraseñas desconocidas."],
    ["¿Puedo desbloquear un PDF sin contraseña?", "No. Para quitar la protección de apertura debes proporcionar la contraseña correcta."],
    ["¿Qué pasa si escribo una contraseña incorrecta?", "El documento no se desbloqueará. Comprueba la contraseña e inténtalo de nuevo."],
    ["¿Se modifica el PDF original?", "No. ÑAPPIX genera una copia nueva sin la protección de contraseña; el archivo original permanece sin cambios."],
    ["¿Puedo desbloquear varios PDF al mismo tiempo?", "No. Se procesa un documento PDF por operación."],
    ["¿Qué tamaño máximo admite?", "Puedes seleccionar un PDF de hasta 25 MB por operación."],
    ["¿El PDF queda completamente editable?", "La herramienta quita la protección de contraseña de apertura cuando puede validar la clave. No modifica el contenido ni garantiza que se eliminen otras restricciones ajenas a esa protección."],
    ["¿Qué hago si el PDF no se puede desbloquear?", "Comprueba que la contraseña sea correcta, que el archivo sea un PDF válido y que no esté dañado. Algunos tipos de cifrado o documentos especiales pueden no ser compatibles."],
    ["¿ÑAPPIX guarda mi contraseña?", "La contraseña se utiliza para procesar el archivo durante la solicitud. No la compartas con nadie y utiliza únicamente documentos que tengas autorización para desbloquear."]
  ],
  "pdf-protect": [
    ["¿Cómo proteger un PDF con contraseña en ÑAPPIX?", "Selecciona un archivo PDF, escribe una contraseña de al menos 4 caracteres y repítela en el campo de confirmación. Pulsa Procesar archivo y descarga el PDF protegido cuando termine."],
    ["¿Qué tamaño de PDF puedo subir?", "La herramienta admite un archivo PDF de hasta 25 MB por operación. Si el documento supera ese límite, reduce su tamaño con una herramienta adecuada e inténtalo de nuevo."],
    ["¿Por qué debo escribir la contraseña dos veces?", "La confirmación ayuda a detectar errores al escribirla. Los dos campos deben coincidir exactamente para que ÑAPPIX pueda crear el documento protegido."],
    ["¿Cuál es la longitud mínima de la contraseña?", "La contraseña debe tener al menos 4 caracteres. Para proteger información importante, utiliza una clave más larga y difícil de adivinar, combinando letras, números y símbolos."],
    ["¿Qué restricciones aplica al PDF?", "Además de establecer una contraseña para abrir el documento, la herramienta configura restricciones para impedir la modificación, la copia de contenido, las anotaciones, el llenado de formularios y el ensamblaje de páginas. Permite la impresión en alta resolución."],
    ["¿Puedo proteger varios PDF al mismo tiempo?", "No. La herramienta procesa un solo documento PDF por operación. Cuando termines, puedes volver a utilizarla con otro archivo."],
    ["¿Puedo proteger un PDF que ya tiene contraseña?", "El procesamiento puede fallar si el documento de origen ya está protegido o requiere una contraseña para abrirse. Utiliza un archivo al que tengas acceso y que pueda abrirse sin una clave adicional."],
    ["¿La contraseña se puede recuperar si la olvido?", "ÑAPPIX no ofrece una función para recuperar la contraseña olvidada. Guarda la clave en un lugar seguro y conserva una copia del documento original."],
    ["¿El PDF original se modifica?", "La herramienta genera y descarga una nueva copia protegida. Conserva el archivo original por separado, especialmente si necesitas acceder a una versión sin contraseña."],
    ["¿Puedo abrir el PDF protegido en cualquier lector?", "Los lectores de PDF actuales suelen admitir documentos protegidos con contraseña, pero la compatibilidad puede variar según la aplicación o el dispositivo. Si tienes problemas, prueba con un lector PDF actualizado."],
    ["¿Qué hago si las contraseñas no coinciden?", "Revisa ambos campos y vuelve a escribir la misma clave. Comprueba también que no hayas añadido espacios al principio o al final."],
    ["¿Qué hago si no se puede proteger el documento?", "Verifica que el archivo sea un PDF válido, que no esté dañado, que no supere los 25 MB y que no requiera una contraseña previa para abrirse. Después vuelve a intentarlo con una copia del documento."]
  ],
  "qr": [
    ["¿Cómo crear un código QR con ÑAPPIX?", "Escribe o pega un enlace, una dirección web o un texto en el campo y pulsa Procesar archivo. ÑAPPIX generará una imagen PNG que podrás descargar y utilizar."],
    ["¿Qué información puedo convertir en un código QR?", "Puedes introducir una dirección web, un enlace o texto plano. El código QR guardará el contenido que escribas para que pueda leerse con un dispositivo compatible."],
    ["¿Cuál es la longitud máxima del texto?", "El contenido puede tener hasta 2.000 caracteres. Si supera ese límite, reduce el texto o utiliza un enlace más corto."],
    ["¿En qué formato se descarga el código QR?", "El resultado se genera como una imagen PNG de 800 píxeles de ancho, lista para guardar, compartir o insertar en un documento."],
    ["¿Necesito instalar un programa?", "No. Puedes generar el código QR directamente desde el navegador, sin instalar una aplicación adicional."],
    ["¿Puedo crear un código QR para mi página web?", "Sí. Copia la dirección completa de tu sitio, incluido https:// cuando corresponda, y pégala en el campo de texto antes de procesar."],
    ["¿El código QR tiene que contener obligatoriamente un enlace?", "No. También puedes generar un código a partir de texto normal, siempre que no supere los 2.000 caracteres."],
    ["¿Puedo imprimir el código QR?", "Sí. Descarga el PNG e insértalo en el diseño o documento que quieras imprimir. Antes de distribuirlo, realiza una prueba de lectura en el tamaño final."],
    ["¿Cómo puedo comprobar que el QR funciona?", "Escanéalo con la cámara de un teléfono o una aplicación lectora y verifica que el contenido mostrado sea exactamente el que escribiste."],
    ["¿Puedo cambiar los colores o agregar un logotipo?", "La herramienta genera el código con una configuración predeterminada. No incluye controles para personalizar colores ni insertar un logotipo."],
    ["¿Por qué mi teléfono no puede leer el código?", "Comprueba que la imagen esté nítida, que el código no esté recortado y que tenga suficiente espacio alrededor. Prueba también con una imagen más grande y buena iluminación."],
    ["¿El contenido del QR se puede editar después de descargarlo?", "No directamente. El contenido queda codificado en la imagen generada. Si necesitas cambiar el enlace o el texto, crea un nuevo código QR con la información actualizada."]
  ],
  "zip": [
    ["¿Cómo crear un archivo ZIP con ÑAPPIX?", "Selecciona los archivos que deseas reunir y pulsa el botón para procesarlos. ÑAPPIX creará un único archivo ZIP para descargar."],
    ["¿Cuántos archivos puedo añadir?", "Puedes seleccionar hasta cinco archivos en una sola operación."],
    ["¿Qué tamaño máximo puede tener cada archivo?", "Cada archivo puede tener un tamaño máximo de 50 MB. El límite se aplica individualmente a cada archivo seleccionado."],
    ["¿Puedo combinar archivos de distintos formatos?", "Sí. Puedes agrupar archivos de diferentes tipos en el mismo ZIP; la herramienta no exige que todos tengan la misma extensión."],
    ["¿La herramienta cambia el formato de mis archivos?", "No. Los archivos se incorporan al ZIP conservando su contenido y extensión. La herramienta los reúne, no los convierte."],
    ["¿El archivo ZIP siempre ocupa menos espacio?", "No necesariamente. ÑAPPIX crea un archivo ZIP con compresión estándar, pero algunos formatos como JPG, MP3, MP4 o PDF ya comprimidos pueden reducirse muy poco o mantener un tamaño parecido."],
    ["¿Puedo elegir el nombre del archivo ZIP?", "El archivo descargable se genera automáticamente con un nombre de ÑAPPIX. No hay un campo para personalizar el nombre antes de crearlo."],
    ["¿Cómo aparecen los archivos dentro del ZIP?", "Cada elemento recibe un prefijo numérico y conserva su nombre y extensión, lo que ayuda a distinguir los archivos incluidos."],
    ["¿Puedo añadir carpetas completas?", "La herramienta permite seleccionar archivos individuales. No ofrece una opción específica para cargar una carpeta completa."],
    ["¿Necesito instalar un programa para crear el ZIP?", "No. Puedes seleccionar los archivos desde el navegador y descargar el archivo ZIP generado, sin instalar una aplicación adicional."],
    ["¿Cómo abro un archivo ZIP descargado?", "En la mayoría de los equipos puedes abrirlo con la herramienta integrada del sistema o con una aplicación compatible con archivos ZIP. Después, extrae su contenido en una carpeta."],
    ["¿Qué hago si no se puede crear el ZIP?", "Comprueba que hayas seleccionado al menos un archivo, que ninguno supere los 50 MB y que la conexión se mantenga estable durante la carga. Si el problema continúa, vuelve a intentarlo."]
  ],
  "percentage-calculator": [
    ["¿Cómo calcular un porcentaje de una cantidad?", "Selecciona la opción correspondiente, escribe el porcentaje y la cantidad base. ÑAPPIX mostrará el resultado."],
    ["¿Puedo calcular un descuento?", "Sí. Elige la opción de disminución porcentual e introduce el precio inicial y el porcentaje de descuento."],
    ["¿Cómo saber qué porcentaje representa una cantidad de otra?", "Selecciona qué porcentaje representa y escribe la parte y el total para obtener el resultado."],
    ["¿Cómo calcular el  porcentaje de un número?", "Multiplica el número por el porcentaje y divide el resultado entre 100. También puedes introducir ambos valores en la calculadora para obtenerlo automáticamente."],
    ["¿Cómo calcular cuánto ahorro con un descuento?", "Introduce el precio original y el porcentaje de descuento en la opción de disminución. El resultado permite conocer el valor descontado y el precio final."],
    ["¿Cómo calcular un aumento porcentual?", "Selecciona la opción de aumento, escribe el valor inicial y el porcentaje que deseas incrementar. La calculadora mostrará el nuevo valor."],
    ["¿Cómo calcular la diferencia porcentual entre dos valores?", "Utiliza la opción de aumento o disminución e introduce el valor inicial y el valor porcentual que corresponda según el cálculo disponible."],
    ["¿Puedo calcular porcentajes con decimales?", "Sí. Puedes introducir valores decimales cuando el cálculo lo requiera. Utiliza el separador decimal que acepte el campo numérico de tu dispositivo."],
    ["¿La calculadora sirve para precios e impuestos?", "Puede ayudarte con operaciones matemáticas de porcentajes, descuentos y aumentos. No determina por sí sola qué impuestos o tarifas legales debes aplicar."],
    ["¿Necesito registrarme o instalar un programa?", "No. La calculadora funciona directamente desde el navegador y no requiere crear una cuenta."]
  ],
  "word-counter": [
    ["¿Cómo contar palabras y caracteres online?", "Escribe o pega tu texto en el cuadro. El contador actualiza automáticamente las palabras, los caracteres, las frases y los párrafos."],
    ["¿Cuál es la diferencia entre caracteres con y sin espacios?", "El conteo con espacios incluye letras, números, signos y espacios. El conteo sin espacios excluye todos los espacios en blanco, incluidos saltos de línea y tabulaciones."],
    ["¿Cómo se cuentan las palabras?", "Se cuentan las secuencias de letras y números. Las palabras separadas por espacios o signos de puntuación se cuentan individualmente."],
    ["¿El contador calcula el tiempo de lectura?", "Sí. Muestra una estimación basada en un ritmo promedio de 200 palabras por minuto. El tiempo real puede variar según la persona y la dificultad del texto."],
    ["¿Cómo se cuentan las frases y los párrafos?", "Las frases se estiman usando signos de cierre como punto, interrogación y exclamación. Los párrafos se identifican por líneas separadas por una línea en blanco."],
    ["¿Mis textos se guardan o se envían a ÑAPPIX?", "No. El conteo se realiza directamente en tu navegador. El texto que escribes o pegas no se envía a los servidores de ÑAPPIX."],
    ["¿Puedo usar el contador desde mi celular?", "Sí. Puedes abrir la herramienta desde el navegador de tu celular, tableta o computador."],
    ["¿El contador es gratuito?", "Sí. Puedes contar palabras y caracteres gratis, sin registrarte ni instalar programas."]
  ],
  "password-generator": [
    ["¿Cómo generar una contraseña segura?", "Elige la longitud y los tipos de caracteres y pulsa Generar contraseña. Utiliza una clave larga y diferente para cada cuenta."],
    ["¿Puedo incluir números y símbolos?", "Sí. Puedes activar letras mayúsculas, minúsculas, números y símbolos."],
    ["¿Mi contraseña se envía a ÑAPPIX?", "No. La contraseña se genera en tu navegador y no se envía ni se guarda en nuestros servidores."],
    ["¿Qué longitud debería tener una contraseña?", "Utiliza una contraseña larga y única para cada cuenta. Cuando el servicio lo permita, una longitud de 14 a 16 caracteres o más ofrece más combinaciones posibles."],
    ["¿Es mejor usar una contraseña diferente en cada sitio?", "Sí. Reutilizar contraseñas aumenta el riesgo: si una cuenta queda expuesta, otras cuentas que usen la misma clave también pueden verse comprometidas."],
    ["¿Debo activar todos los tipos de caracteres?", "Incluir mayúsculas, minúsculas, números y símbolos amplía las combinaciones posibles. Comprueba que el sitio donde usarás la clave acepte esos caracteres."],
    ["¿Puedo guardar la contraseña en el navegador?", "Puedes utilizar un gestor de contraseñas confiable para guardar claves únicas. Evita enviarlas por mensajes o almacenarlas en documentos sin protección."],
    ["¿ÑAPPIX guarda las contraseñas generadas?", "No. La generación ocurre en el navegador y la contraseña no se transmite a los servidores de ÑAPPIX."],
    ["¿Una contraseña generada garantiza que mi cuenta sea segura?", "No por sí sola. Activa la verificación en dos pasos cuando esté disponible, protege tu correo de recuperación y no compartas la contraseña."],
    ["¿Qué hago si un sitio no acepta la contraseña?", "Revisa sus requisitos de longitud y caracteres permitidos. Ajusta las opciones del generador para cumplir las reglas de ese servicio."]
  ],
  "unit-converter": [
    ["¿Qué unidades puedo convertir?", "Puedes convertir unidades de longitud, peso y temperatura, como metros, kilómetros, centímetros, kilogramos, gramos, libras y grados Celsius, Fahrenheit o Kelvin."],
    ["¿Cómo funciona el conversor?", "Selecciona una categoría, introduce un valor y elige las unidades de origen y destino. El resultado se actualiza automáticamente."],
    ["¿Necesito instalar algo?", "No. El conversor funciona directamente en tu navegador."],
    ["¿Puedo convertir kilómetros a metros?", "Sí. Selecciona longitud, elige kilómetros como unidad de origen y metros como destino. Introduce el valor que deseas convertir."],
    ["¿Cómo convertir kilogramos a libras?", "Selecciona la categoría de peso, elige kilogramos y libras y escribe la cantidad. El conversor calcula el equivalente."],
    ["¿Cómo pasar de Celsius a Fahrenheit?", "Selecciona temperatura, elige Celsius como unidad inicial y Fahrenheit como unidad de destino. El resultado se actualiza con la conversión correspondiente."],
    ["¿Qué diferencia hay entre masa y peso?", "En el uso cotidiano suelen confundirse, pero físicamente son magnitudes distintas. Este conversor realiza conversiones entre las unidades de masa que ofrece, no cálculos de fuerza gravitatoria."],
    ["¿Puedo convertir valores decimales?", "Sí. Introduce el valor decimal en el campo numérico y selecciona las unidades que necesitas."],
    ["¿El conversor sirve para cualquier unidad?", "No. Actualmente se centra en categorías de longitud, peso y temperatura. No convierte monedas, volumen, velocidad ni otras magnitudes que no aparezcan en el selector."],
    ["¿Necesito conexión a Internet?", "Sí, debes abrir la página desde un navegador con conexión. Una vez cargada, las operaciones se realizan en la interfaz del conversor."]
  ],
  "text-compare": [
    ["¿Cómo comparar dos textos?", "Pega el texto original y la nueva versión y pulsa Comparar textos para identificar líneas añadidas y eliminadas."],
    ["¿Mis textos se envían a ÑAPPIX?", "No. La comparación se realiza localmente en tu navegador."],
    ["¿Puedo comparar textos en distintos idiomas?", "Sí. Puedes comparar textos en español, inglés y otros idiomas."],
    ["¿Qué debo pegar en cada cuadro?", "Coloca la versión anterior en el primer campo y la versión nueva en el segundo. Así podrás identificar qué líneas se añadieron o eliminaron."],
    ["¿La herramienta compara palabra por palabra?", "La comparación está orientada a detectar diferencias entre líneas. Si una frase cambia dentro de una línea, revisa el contexto para identificar el cambio exacto."],
    ["¿Cómo identificar el contenido añadido?", "Después de comparar, revisa las líneas marcadas como nuevas o añadidas en el resultado."],
    ["¿Cómo identificar el contenido eliminado?", "El resultado señala las líneas que estaban en el texto original y ya no aparecen en la nueva versión."],
    ["¿Puedo comparar documentos completos?", "Puedes copiar y pegar el texto de los documentos en los campos de comparación. El resultado depende de la cantidad de texto que el navegador pueda manejar con fluidez."],
    ["¿Se conserva el formato del documento?", "La herramienta compara texto, no reproduce el diseño original de un archivo. Formatos como tablas, imágenes, fuentes y márgenes no se conservan como en el documento de origen."],
    ["¿Puedo comparar textos en español e inglés?", "Sí. Puedes comparar contenido en distintos idiomas siempre que lo pegues como texto en los campos."],
    ["¿Puedo usar el comparador para revisar cambios en un contrato?", "Puede ayudar a localizar diferencias entre dos versiones, pero no sustituye una revisión jurídica. Comprueba manualmente cada cambio importante antes de aceptar un documento."],
    ["¿Necesito instalar un programa?", "No. El comparador funciona desde el navegador y no requiere instalar un editor de texto."]
  ],
  "invoice-generator": [
    ["¿Cómo crear una factura en PDF?", "Completa los datos del emisor y del cliente, añade conceptos e importes y pulsa Generar / Guardar PDF. En la ventana de impresión elige Guardar como PDF."],
    ["¿Puedo añadir varios productos o servicios?", "Sí. Puedes añadir tantas líneas de conceptos como necesites."],
    ["¿Esta herramienta genera una factura electrónica validada?", "No. Crea un documento PDF sencillo y no sustituye un sistema de facturación electrónica autorizado ni garantiza el cumplimiento de requisitos fiscales."],
    ["¿Puedo crear una cotización o presupuesto?", "Puedes utilizar el documento como una cotización si adaptas el título y los conceptos antes de guardarlo. Verifica que el contenido corresponda al propósito del documento."],
    ["¿Puedo incluir los datos del cliente y del vendedor?", "Sí. Completa los campos disponibles para identificar al emisor y al cliente antes de generar el PDF."],
    ["¿Puedo agregar varios productos o servicios?", "Sí. Añade una línea por cada concepto e introduce su descripción, cantidad y valor según los campos de la herramienta."],
    ["¿La herramienta calcula automáticamente el total?", "El documento calcula los importes a partir de los conceptos que ingreses. Revisa cantidades, valores y total antes de guardar o enviar el archivo."],
    ["¿Puedo descargar el documento como PDF?", "Sí. Selecciona Generar / Guardar PDF y utiliza la opción Guardar como PDF en el diálogo de impresión del navegador."],
    ["¿La factura cumple por sí sola los requisitos tributarios de Colombia?", "No. Es un formato sencillo para generar un documento imprimible; no es un sistema autorizado de facturación electrónica DIAN ni certifica el cumplimiento tributario."],
    ["¿Se guardan los datos de mis clientes?", "No introduzcas información que no quieras incluir en el documento. Consulta la política de privacidad para conocer el tratamiento técnico de los datos y evita compartir el PDF con personas no autorizadas."]
  ],
  "audio-convert": [
    ["¿Qué formatos de audio puedo convertir?", "Puedes elegir MP3, WAV, OGG, AAC, M4A o FLAC como formato de salida."],
    ["¿Qué formatos de audio puedo subir?", "La herramienta admite archivos MP3, WAV, OGG, OGA, M4A, AAC, OPUS, WMA y FLAC."],
    ["¿Cuál es el tamaño máximo del archivo?", "Puedes subir un archivo de audio de hasta 50 MB por operación."],
    ["¿Cómo convierto un audio paso a paso?", "Selecciona un archivo compatible, elige el formato de salida y pulsa Procesar archivo. Cuando termine la conversión, descarga el nuevo audio."],
    ["¿Puedo convertir MP3 a WAV o WAV a MP3?", "Sí. Carga el archivo y selecciona el formato de destino en las opciones disponibles."],
    ["¿Cuál es la diferencia entre MP3 y WAV?", "MP3 utiliza compresión con pérdida y suele ocupar menos espacio. WAV se genera como audio PCM de 16 bits y normalmente produce archivos más grandes."],
    ["¿Cuándo conviene elegir OGG?", "OGG con códec Vorbis es una opción comprimida para audio digital. Comprueba que el reproductor o dispositivo donde lo usarás sea compatible."],
    ["¿Qué diferencia hay entre AAC y M4A?", "Ambos se generan con códec AAC a 192 kb/s. AAC se entrega como flujo ADTS, mientras que M4A se guarda en un contenedor MP4 de audio."],
    ["¿FLAC conserva la calidad del audio?", "FLAC utiliza compresión sin pérdida, por lo que conserva los datos de audio de la fuente durante la codificación. No puede recuperar información que ya se haya perdido en el archivo original."],
    ["¿La conversión mantiene exactamente la calidad original?", "No siempre. MP3, OGG, AAC y M4A utilizan codificación con pérdida; WAV y FLAC pueden conservar mejor la información según la fuente. Mantén una copia del archivo original."],
    ["¿Puedo convertir varios audios al mismo tiempo?", "No. La herramienta procesa un archivo por operación. Repite el procedimiento para convertir otros audios."],
    ["¿Necesito instalar un programa?", "No. Puedes utilizar el convertidor desde el navegador. Si el archivo está dañado o no contiene una pista de audio válida, la conversión puede fallar."]
  ],
  "media-convert": [
    ["¿Qué formatos puedo convertir?", "Puedes elegir entre MP4, WEBM, MP3, WAV y OGG como formatos de salida."],
    ["¿Necesito instalar un convertidor?", "No. Puedes convertir archivos multimedia desde tu navegador."],
    ["¿Cómo convertir un video a MP4?", "Selecciona un archivo de video compatible, elige MP4 como formato de salida y pulsa Procesar archivo. Descarga el resultado cuando termine."],
    ["¿Puedo convertir un video a WEBM?", "Sí. Si WEBM aparece entre las opciones de salida para el archivo seleccionado, elige ese formato antes de procesar."],
    ["¿Puedo extraer el audio de un video?", "Sí. Puedes elegir un formato de audio disponible como MP3, WAV u OGG cuando el archivo de origen contiene una pista de sonido."],
    ["¿Puedo convertir un archivo de audio a video?", "No se crea una composición de video con imágenes. La herramienta convierte los flujos multimedia compatibles y las opciones disponibles dependen del archivo de origen."],
    ["¿Qué ocurre con la calidad durante la conversión?", "La conversión puede recodificar el audio o el video y modificar la calidad, el tamaño o algunas características del archivo. Conserva el original y revisa el resultado."],
    ["¿Se mantienen los subtítulos?", "No des por hecho que los subtítulos o pistas adicionales se conservarán. Comprueba el archivo final y utiliza una herramienta especializada si necesitas conservar pistas específicas."],
    ["¿Por qué no aparece un formato de salida?", "Las opciones dependen del tipo de archivo y de las pistas que el sistema pueda reconocer. Prueba con un archivo compatible o selecciona una salida adecuada al contenido."],
    ["¿Puedo convertir varios archivos a la vez?", "La herramienta procesa un archivo por operación. Repite el procedimiento para cada archivo adicional."],
    ["¿La conversión modifica el archivo original?", "No. El resultado se descarga como un archivo nuevo y el original de tu dispositivo permanece separado."],
    ["¿Qué hago si la conversión falla?", "Comprueba que el archivo no esté dañado, que el formato sea compatible y que la conexión se mantenga estable durante la carga y el procesamiento."]
  ],
  "media-cut": [
    ["¿Cómo recortar un video online con ÑAPPIX?", "Selecciona un video y espera a que aparezca la vista previa. Reprodúcelo para ubicar el fragmento, mueve los marcadores de inicio y final en la línea de tiempo y pulsa Procesar archivo para descargar el recorte."],
    ["¿Cómo elijo el inicio y el final del fragmento?", "Arrastra el marcador INICIO hasta el momento donde debe comenzar el clip y el marcador FINAL hasta donde debe terminar. La herramienta muestra los tiempos seleccionados y la duración del fragmento."],
    ["¿Puedo ver el video antes de recortarlo?", "Sí. Al seleccionar un archivo compatible, ÑAPPIX carga una vista previa en el navegador para que puedas reproducirlo y ubicar el tramo que deseas conservar."],
    ["¿En qué formato se descarga el video recortado?", "El resultado se genera en formato MP4. Durante el procesamiento, el video se codifica con H.264 y la pista de audio, si existe, se convierte a AAC."],
    ["¿Qué formatos de video puedo seleccionar?", "El selector admite formatos habituales como MP4, WEBM, MOV, M4V, AVI, MKV, MPEG, MPG, 3GP y OGV. La posibilidad de procesar cada archivo también depende de que su contenido sea compatible y no esté dañado."],
    ["¿Cuál es el tamaño máximo del video?", "Puedes cargar un archivo multimedia de hasta 50 MB por operación. Si supera ese límite, reduce su tamaño antes de volver a intentarlo."],
    ["¿Puedo recortar varios videos al mismo tiempo?", "No. La herramienta procesa un solo video por operación. Cuando termine la descarga, puedes iniciar otro proceso con un archivo diferente."],
    ["¿Cuál es la duración máxima del fragmento?", "El fragmento que se genera no puede superar los 60 minutos. Elige un intervalo de inicio y final cuya duración esté dentro de ese límite."],
    ["¿Puedo conservar solo una parte del video sin modificar el original?", "Sí. ÑAPPIX genera un nuevo archivo MP4 con el fragmento elegido. El archivo original que seleccionaste no se sobrescribe."],
    ["¿Puedo recortar un video desde el celular?", "Sí. Abre ÑAPPIX en el navegador de tu celular, selecciona el video y utiliza los controles de la línea de tiempo. La carga y el procesamiento pueden tardar más según el tamaño del archivo y la conexión."],
    ["¿El recorte mantiene exactamente la calidad original?", "No necesariamente. El fragmento se vuelve a codificar en MP4 con H.264 y audio AAC cuando hay una pista de sonido. Puede haber diferencias respecto al archivo original, por lo que conviene conservar una copia."],
    ["¿Qué hago si la vista previa o el recorte no funcionan?", "Comprueba que el archivo sea un video válido, que no supere los 50 MB y que la conexión se mantenga estable. Algunos códecs o archivos dañados pueden impedir la vista previa o la conversión; prueba con otra copia o formato compatible."]
  ],
  "media-audio": [
    ["¿Cómo extraer el audio de un video online?", "Selecciona un archivo de video que contenga una pista de sonido y pulsa Procesar archivo. ÑAPPIX separa el audio del contenido visual y descarga el resultado como un archivo MP3."],
    ["¿En qué formato se descarga el audio?", "El resultado se genera en formato MP3, compatible con la mayoría de reproductores, teléfonos y aplicaciones de edición."],
    ["¿Puedo extraer audio de cualquier video?", "Puedes probar con formatos multimedia habituales como MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG y 3GP. El archivo debe ser válido y contener una pista de audio que FFmpeg pueda leer."],
    ["¿Puedo extraer audio de un archivo que ya es de audio?", "Sí. La herramienta también puede procesar archivos de audio compatibles y generar una copia en MP3."],
    ["¿Cuál es el tamaño máximo del archivo?", "Puedes seleccionar un archivo de hasta 50 MB por operación. Si pesa más, comprímelo o reduce su tamaño antes de volver a cargarlo."],
    ["¿Puedo extraer el audio de varios videos a la vez?", "No. La herramienta procesa un solo archivo por operación. Cuando termine la descarga, puedes repetir el proceso con otro video."],
    ["¿Se conserva el video original?", "Sí. ÑAPPIX crea un archivo MP3 independiente y no sobrescribe el video que seleccionaste."],
    ["¿Se extraen también las imágenes del video?", "No. La herramienta descarta la pista de video y conserva únicamente el sonido en el archivo MP3."],
    ["¿Qué calidad tendrá el MP3?", "El audio se codifica en MP3 con el codificador LAME y un ajuste de calidad variable. El resultado depende también de la calidad y las características del audio original."],
    ["¿Puedo extraer música o voces de un video?", "Sí. Si el archivo contiene una pista de audio legible, puedes extraer música, diálogos, narraciones u otros sonidos. El resultado no separa automáticamente voces, música ni efectos."],
    ["¿Puedo usar la herramienta desde mi celular?", "Sí. Abre ÑAPPIX en el navegador de tu teléfono, selecciona el archivo y procesa la extracción. El tiempo dependerá del tamaño del archivo, del dispositivo y de la conexión."],
    ["¿Por qué no se pudo extraer el audio?", "Comprueba que el archivo no supere los 50 MB, que sea un formato compatible y que realmente contenga una pista de sonido. Los archivos dañados o con códecs no compatibles pueden producir errores."]
  ],
  "audio-cut": [
    ["¿Cómo cortar un archivo de audio?", "Selecciona un archivo, espera a que aparezca la vista previa de la onda sonora y arrastra los marcadores de inicio y final. Puedes reproducir el fragmento elegido antes de procesarlo."],
    ["¿Puedo cortar el audio de un video?", "Sí. Puedes seleccionar un archivo de audio o video compatible. El resultado conserva únicamente el sonido del tramo elegido."],
    ["¿Qué formato tiene el archivo descargado?", "El fragmento se exporta como MP3 con una tasa de bits de 192 kb/s."],
    ["¿Cuál es el tamaño máximo del archivo?", "Puedes cargar un archivo de hasta 50 MB por operación."],
    ["¿Puedo cortar varios archivos al mismo tiempo?", "No. La herramienta procesa un archivo por operación. Para otro audio, repite el procedimiento."],
    ["¿Cuál es la duración máxima del fragmento?", "La duración solicitada no puede superar los 60 minutos. También debe ser mayor que cero."],
    ["¿Puedo escuchar el fragmento antes de descargarlo?", "Sí. La vista previa permite reproducir el medio y revisar la selección realizada con los marcadores."],
    ["¿Se modifica el archivo original?", "No. ÑAPPIX genera un archivo MP3 nuevo; conserva intacto el archivo que seleccionaste en tu dispositivo."],
    ["¿Puedo elegir la calidad del MP3?", "La salida utiliza una tasa de bits fija de 192 kb/s. Actualmente no hay un selector manual de calidad."],
    ["¿Qué hago si no aparece la onda sonora?", "Comprueba que el archivo sea compatible, no supere los 50 MB y contenga una pista de audio legible. Algunos archivos dañados o códecs no compatibles pueden impedir la vista previa."],
    ["¿Puedo usar la herramienta desde el celular?", "Sí. Abre ÑAPPIX en el navegador del teléfono y selecciona el archivo. La carga y el procesamiento dependen del tamaño del archivo y de la conexión."],
    ["¿Necesito instalar un programa?", "No. Puedes seleccionar el fragmento desde el navegador y descargar el resultado en MP3."]
  ],
  "audio-compress": [
    ["¿Cómo comprimir un archivo de audio?", "Selecciona un archivo de audio, elige una tasa de bits y pulsa Procesar archivo. ÑAPPIX crea una copia en formato MP3."],
    ["¿Qué tasas de bits están disponibles?", "Puedes elegir 64, 96, 128 o 192 kb/s. Una tasa menor suele producir un archivo más pequeño y puede reducir más la calidad."],
    ["¿Qué formato tiene el resultado?", "El archivo descargado se genera en MP3, independientemente del formato de audio de origen."],
    ["¿Qué formatos de audio puedo cargar?", "La herramienta admite formatos habituales como MP3, M4A, AAC, WAV, OGG, OGA, OPUS, FLAC y WMA, siempre que el archivo pueda procesarse."],
    ["¿Cuál es el tamaño máximo?", "Puedes cargar un archivo de hasta 50 MB por operación."],
    ["¿Puedo comprimir varios audios a la vez?", "No. Se procesa un archivo por operación. Repite el proceso para cada archivo adicional."],
    ["¿Una tasa de bits menor siempre es mejor?", "No. Una tasa menor puede reducir el peso, pero también descartar más información sonora. Elige el equilibrio según el uso que le darás al audio."],
    ["¿El archivo siempre queda más pequeño?", "No necesariamente. El tamaño final depende del audio original, su duración, formato y tasa de bits. Un archivo que ya esté muy comprimido podría no reducirse."],
    ["¿Se conserva exactamente la calidad original?", "No. La salida MP3 utiliza compresión con pérdida, por lo que puede cambiar la calidad. Conserva el original si necesitas una copia sin modificar."],
    ["¿Qué frecuencia utiliza la conversión?", "El audio de salida se codifica a 44,1 kHz. No hay controles manuales para cambiar la frecuencia."],
    ["¿Puedo comprimir un audio desde el celular?", "Sí. Utiliza ÑAPPIX desde el navegador del teléfono y selecciona el archivo que deseas procesar."],
    ["¿Por qué no se pudo comprimir el archivo?", "Verifica que el archivo no supere los 50 MB, que tenga una pista de audio válida y que no esté dañado. También puedes probar con otra copia."]
  ],
  "video-compress": [
    ["¿Cómo comprimir un video con ÑAPPIX?", "Selecciona un video, elige uno de los niveles de compresión disponibles y pulsa Procesar archivo. La herramienta genera un nuevo archivo MP4."],
    ["¿Qué formato tiene el video comprimido?", "El resultado se exporta como MP4 con video H.264 y audio AAC cuando la fuente contiene audio."],
    ["¿Qué niveles de compresión puedo elegir?", "Hay tres valores disponibles: 23, 28 y 32. Un valor CRF mayor suele aplicar una compresión más fuerte y puede reducir la calidad."],
    ["¿Cuál es el tamaño máximo del video?", "Puedes cargar un archivo de hasta 50 MB por operación."],
    ["¿Puedo comprimir varios videos a la vez?", "No. La herramienta procesa un video por operación."],
    ["¿Se mantiene la resolución original?", "La salida limita el ancho del video a un máximo de 1280 píxeles y conserva la proporción. Por eso, un video de mayor anchura puede reducir sus dimensiones."],
    ["¿La compresión puede afectar la imagen?", "Sí. La recodificación puede cambiar detalles, nitidez y tamaño. Una compresión más intensa puede producir un archivo más ligero, pero con mayor pérdida visual."],
    ["¿El audio también se procesa?", "Sí. Si el video tiene audio, se codifica como AAC a 128 kb/s."],
    ["¿El archivo comprimido siempre pesa menos?", "No se puede garantizar. El resultado depende del tamaño y la compresión del archivo original, así como del contenido del video."],
    ["¿Se modifica el video original?", "No. ÑAPPIX crea un archivo MP4 nuevo y no sobrescribe el video seleccionado."],
    ["¿Puedo utilizar la herramienta en mi teléfono?", "Sí. Puedes abrir la página desde el navegador del celular. La carga y el procesamiento dependen del tamaño del archivo y de la conexión."],
    ["¿Qué hago si la compresión falla?", "Comprueba que el archivo no supere los 50 MB, que sea un video válido y que sus pistas puedan leerse. Si está dañado, intenta con otra copia."]
  ],
  "video-resize": [
    ["¿Cómo redimensionar un video para redes sociales?", "Selecciona un video, elige una proporción o tamaño predeterminado y selecciona cómo ajustar la imagen: mostrar el video completo o llenar el marco recortando los bordes."],
    ["¿Qué formatos de salida están disponibles?", "La herramienta exporta el resultado como MP4 con video H.264 y audio AAC cuando existe una pista de sonido."],
    ["¿Qué tamaños puedo elegir?", "Puedes elegir vertical 1080 × 1920, cuadrado 1080 × 1080, horizontal 1920 × 1080, retrato 720 × 1280, HD 1280 × 720 o Full HD 1920 × 1080."],
    ["¿Qué diferencia hay entre Mostrar video completo y Llenar el marco?", "Mostrar video completo conserva toda la imagen y añade bandas negras si hacen falta. Llenar el marco recorta los bordes para ocupar todo el formato."],
    ["¿Qué formato sirve para TikTok, Reels y Shorts?", "El formato vertical 1080 × 1920 es una opción adecuada para videos verticales de pantalla completa. Revisa también los requisitos vigentes de cada plataforma."],
    ["¿Cuál es el tamaño máximo del archivo?", "Puedes cargar un video de hasta 50 MB por operación."],
    ["¿Qué formatos de video puedo cargar?", "Se admiten MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG, 3GP y OGV, siempre que el archivo contenga una pista de imagen legible."],
    ["¿Puedo redimensionar varios videos a la vez?", "No. La herramienta procesa un video por operación."],
    ["¿Se conserva el audio del video?", "Sí, si el archivo original contiene una pista de audio compatible. El audio se exporta como AAC a 128 kb/s."],
    ["¿El video mantiene su calidad original?", "No necesariamente. El video se vuelve a codificar en H.264; la resolución, el encuadre y la compresión pueden cambiar el resultado."],
    ["¿Puedo usarla desde un celular?", "Sí. Abre ÑAPPIX en el navegador de tu teléfono, selecciona el video y configura el formato antes de procesarlo."],
    ["¿Por qué puede fallar el redimensionamiento?", "Comprueba el límite de 50 MB, la extensión compatible y que el archivo contenga una pista de video válida. Los archivos dañados pueden impedir la conversión."]
  ],
  "video-merge": [
    ["¿Cómo unir varios videos en uno solo?", "Selecciona entre dos y cinco videos. Puedes arrastrar los clips para ordenar la secuencia; el primer elemento de la lista aparecerá primero en el resultado."],
    ["¿Cuántos videos puedo combinar?", "Puedes unir de dos a cinco archivos en una sola operación."],
    ["¿Cuál es el tamaño máximo de cada video?", "Cada archivo puede pesar hasta 50 MB."],
    ["¿Qué formatos de video admite?", "Se admiten MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG, 3GP y OGV, siempre que contengan una pista de video válida."],
    ["¿Qué resolución tendrá el video unido?", "Los clips se normalizan a un formato horizontal de 1280 × 720 píxeles y 30 fotogramas por segundo."],
    ["¿Puedo cambiar el orden de los clips?", "Sí. Arrastra cada elemento desde su control de orden para definir la secuencia antes de procesar."],
    ["¿Puedo unir videos con diferentes resoluciones?", "Sí. Cada clip se ajusta a la salida horizontal HD. Se conservan las proporciones y se añaden bandas cuando son necesarias."],
    ["¿Qué pasa si uno de los videos no tiene audio?", "La herramienta añade una pista de silencio a ese clip para que pueda combinarse con los demás."],
    ["¿En qué formato se descarga el resultado?", "El archivo final se genera en MP4 con video H.264 y audio AAC."],
    ["¿Puedo unir más de cinco videos?", "No en una sola operación. El límite actual es de cinco archivos; puedes preparar varios grupos por separado."],
    ["¿Se conserva exactamente la calidad original?", "No. Los clips se recodifican para igualar resolución, frecuencia de imagen y parámetros de audio. La calidad final puede diferir de la fuente."],
    ["¿Por qué no se pudieron unir los videos?", "Comprueba que hayas seleccionado entre dos y cinco videos compatibles, que cada uno pese como máximo 50 MB y que los archivos no estén dañados."]
  ],
};
const englishToolRoutes = {
  "/en/remove-background": "/quitar-fondo-imagen", "/en/convert-images": "/convertir-imagenes",
  "/en/compress-images": "/comprimir-imagenes", "/en/resize-images": "/redimensionar-imagenes",
  "/en/crop-images": "/recortar-imagenes", "/en/rotate-flip-images": "/girar-voltear-imagenes",
  "/en/percentage-calculator": "/calculadora-porcentajes",
  "/en/word-counter": "/contador-palabras",
  "/en/password-generator": "/generador-contrasenas",
  "/en/unit-converter": "/conversor-unidades",
  "/en/text-compare": "/comparar-textos",
  "/en/invoice-generator": "/generador-facturas", "/en/sign-pdf": "/firmar-pdf",
  "/en/merge-pdf": "/unir-pdf", "/en/split-pdf": "/dividir-pdf", "/en/delete-pdf-pages": "/eliminar-paginas-pdf",
  "/en/remove-blank-pdf-pages": "/quitar-paginas-en-blanco-pdf", "/en/unlock-pdf": "/desbloquear-pdf",
  "/en/ocr-pdf-images": "/ocr-pdf-imagenes",
  "/en/rotate-pdf": "/rotar-pdf", "/en/pdf-to-word": "/pdf-a-word", "/en/pdf-to-images": "/pdf-a-imagenes",
  "/en/compress-pdf": "/comprimir-pdf", "/en/jpg-to-pdf": "/jpg-a-pdf", "/en/protect-pdf": "/proteger-pdf",
  "/en/edit-pdf": "/editar-pdf", "/en/pdf-to-excel": "/pdf-a-excel",
  "/en/convert-audio": "/convertir-audio", "/en/convert-media": "/convertir-audio-video", "/en/trim-video": "/recortar-video",
  "/en/extract-audio": "/extraer-audio", "/en/trim-audio": "/cortar-audio", "/en/compress-audio": "/comprimir-audio",
  "/en/compress-video": "/comprimir-video", "/en/resize-video": "/redimensionar-video", "/en/merge-videos": "/unir-videos",
  "/en/create-qr-code": "/crear-codigo-qr", "/en/create-zip": "/comprimir-archivos-zip"
};

app.get(["/", ...Object.keys(toolPages), ...Object.keys(englishToolRoutes)], (req, res) => {
  
const isEnglishPage = Boolean(englishToolRoutes[req.path]);
const sourcePath = englishToolRoutes[req.path] || req.path;
const isUnirPdfPage = sourcePath === "/unir-pdf";
const currentPage = toolPages[sourcePath] || null;
const englishPageMeta = {
  "remove-bg": { title: "Remove Image Background Online Free | ÑAPPIX", description: "Remove the background from an image and download a transparent PNG. Processing runs directly in your browser." },
  "image-convert": { title: "Convert Images Online: JPG, PNG and WEBP | ÑAPPIX", description: "Convert images between JPG, PNG and WEBP formats online with ÑAPPIX." },
  "image-compress": { title: "Compress Images Online Free | ÑAPPIX", description: "Reduce the file size of JPG, PNG and WEBP images with ÑAPPIX." },
  "image-resize": { title: "Resize and Crop Images Online | ÑAPPIX", description: "Crop and resize photos for documents, printing and social media." },
  "image-crop": { title: "Crop Images Online Free | ÑAPPIX", description: "Crop JPG, PNG and WEBP images into square, portrait and landscape formats." },
  "image-transform": { title: "Rotate and Flip Images Online Free | ÑAPPIX", description: "Rotate images by 90, 180 or 270 degrees and flip them horizontally or vertically." },
  "percentage-calculator": { title: "Percentage Calculator Online Free | ÑAPPIX", description: "Calculate percentages, discounts, increases and decreases with this free online percentage calculator." },
  "word-counter": { title: "Word and Character Counter Online Free | ÑAPPIX", description: "Count words, characters, sentences and paragraphs instantly with ÑAPPIX's free online word counter. No registration or installation required." },
  "password-generator": { title: "Strong Password Generator Online Free | ÑAPPIX", description: "Create random passwords with letters, numbers and symbols." },
  "unit-converter": { title: "Online Unit Converter | ÑAPPIX", description: "Convert length, weight and temperature units in your browser." },
  "text-compare": { title: "Compare Texts Online | ÑAPPIX", description: "Find added and removed lines when comparing two texts." },
  "invoice-generator": { title: "Free Online Invoice Generator PDF | ÑAPPIX", description: "Create a simple invoice and save it as a PDF." },
  "image-transform": { title: "Rotate and Flip Images Online Free | ÑAPPIX", description: "Rotate and flip JPG, PNG and WEBP images online." },
  "pdf-merge": { title: "Merge PDF Files Online Free | ÑAPPIX", description: "Combine multiple PDF documents into one file online." },
  "pdf-split": { title: "Split PDF Online and Extract Pages | ÑAPPIX", description: "Extract the page range you need from a PDF document." },
  "pdf-delete": { title: "Delete and Rearrange PDF Pages Online | ÑAPPIX", description: "Remove PDF pages and rearrange the remaining pages." },
  "pdf-blank": { title: "Remove Blank Pages from PDF Online | ÑAPPIX", description: "Find pages that appear blank, review the suggestions and remove them from your PDF." },
  "pdf-unlock": { title: "Unlock PDF Online with Your Password | ÑAPPIX", description: "Remove PDF password protection using a password you know and download an unlocked copy." },
  "pdf-rotate": { title: "Rotate PDF Pages Online | ÑAPPIX", description: "Rotate PDF pages to correct their orientation." },
  "pdf-word": { title: "Convert PDF to Word Online | ÑAPPIX", description: "Convert PDF documents into editable Word files." },
  "pdf-images": { title: "Convert PDF to JPG or PNG Images | ÑAPPIX", description: "Export PDF pages as JPG or PNG images in a ZIP file." },
  "pdf-compress": { title: "Compress PDF Online Free | ÑAPPIX", description: "Try to reduce the file size of your PDF documents." },
  "jpg-pdf": { title: "Convert JPG Images to PDF Online | ÑAPPIX", description: "Combine multiple JPG images into a single PDF document." },
"pdf-protect": { title: "Protect PDF with a Password Online | ÑAPPIX", description: "Add password protection to your PDF documents." },
  "qr": { title: "Create QR Codes Online Free | ÑAPPIX", description: "Generate QR codes from links and text online." },
  "zip": { title: "Create ZIP Files Online | ÑAPPIX", description: "Bundle multiple files into one ZIP archive." },
  "audio-convert": { title: "Convert Audio Online: MP3, WAV, OGG and More | ÑAPPIX", description: "Convert audio files between popular formats online." },
  "media-convert": { title: "Convert Audio and Video Online | ÑAPPIX", description: "Convert audio and video files to supported formats." },
  "media-cut": { title: "Trim Videos Online Free | ÑAPPIX", description: "Preview a video, select its start and end points, and download the chosen segment as an MP4 file." },
  "media-audio": { title: "Extract Audio from Video Online to MP3 | ÑAPPIX", description: "Extract sound from a video or supported media file and download the audio track as an MP3 file." },
  "audio-cut": { title: "Trim Audio Online Free | ÑAPPIX", description: "Select and save a specific segment of an audio file." },
  "audio-compress": { title: "Compress Audio Online and Reduce File Size | ÑAPPIX", description: "Reduce audio file size and export it as MP3." },
  "video-compress": { title: "Compress Video Online and Reduce File Size | ÑAPPIX", description: "Reduce video file size and export your video as MP4." },
  "video-resize": { title: "Resize Videos for Social Media Online | ÑAPPIX", description: "Resize videos for TikTok, Reels, Shorts and other platforms." },
  "video-merge": { title: "Merge Videos Online Free: Combine Video Clips | ÑAPPIX", description: "Combine two to five video clips into one MP4 file online for free. Merge videos without installing software with ÑAPPIX." },
  "pdf-sign": { title: "Sign PDF Online: Add a Signature | ÑAPPIX", description: "Add a signature, initials, date, text or logo to a PDF and download the edited document." },
  "pdf-ocr": { title: "Extract Text from PDF and Images with OCR | ÑAPPIX", description: "Recognize text in scanned PDF files and JPG, PNG or WEBP images. Copy the extracted text or download it as TXT." },
  "pdf-edit": { title: "Edit PDF Online: Add Text and Images | ÑAPPIX", description: "Add text and images over PDF pages, then download a copy of your edited document." },
  "pdf-excel": { title: "Convert PDF to Excel Online | ÑAPPIX", description: "Extract text and table content from a PDF and organize the results in an Excel XLSX spreadsheet." }
};
const pageTitle = isEnglishPage ? (englishPageMeta[currentPage?.tool]?.title || "Free Online Tool | ÑAPPIX") : currentPage?.title;
const pageDescription = isEnglishPage ? (englishPageMeta[currentPage?.tool]?.description || "Use this free online tool with ÑAPPIX.") : currentPage?.description;

const currentDefinition = currentPage
  ? {
      title: isEnglishPage ? (pageTitle || currentPage.title) : currentPage.title,
      description: isEnglishPage ? (pageDescription || currentPage.description) : currentPage.description,
      fields: [],
      faqs: isEnglishPage ? ({
        "remove-bg": [["How do I remove an image background?", "Choose a JPG, PNG or WEBP image up to 15 MB and select Remove background. Your browser loads the detection model, analyzes the image and creates a transparent preview that you can download as a PNG."], ["Is my image uploaded to ÑAPPIX servers?", "No. Your photo is processed in your browser and is not sent to ÑAPPIX servers. The browser does download the processing engine and detection model from external services."], ["Which images work best?", "Clear, well-lit images where the main person or object stands out from the background usually produce better results."], ["Can every background be removed perfectly?", "Results depend on the image and detection model. Complex backgrounds, fine hair, transparent objects and poorly defined subjects may leave imperfect edges."], ["Why can the first use take longer?", "The processing engine and detection model must load the first time. Loading time depends on your connection, device and image size."]],
        "image-convert": [
          ["Which image formats can I convert?", "Upload a JPG, PNG or WEBP image and choose PNG, JPG or WEBP as the output format. The tool converts between these three formats."],
          ["How do I convert an image step by step?", "Choose a JPG, PNG or WEBP image, select an output format from the menu and click Process file. When conversion is complete, ÑAPPIX automatically downloads a copy in the selected format."],
          ["What is the difference between JPG, PNG and WEBP?", "JPG is common for photographs and often creates relatively small files, but it does not support transparency. PNG preserves transparency and is useful for graphics, screenshots and sharp edges. WEBP is a modern format that can provide smaller files with good quality; compatibility depends on the app or platform where you use it."],
          ["When should I choose JPG?", "Choose JPG for photographs and sharing images when you do not need a transparent background. ÑAPPIX converts to JPEG at quality 90; because JPG is lossy, some image details may change."],
          ["When should I choose PNG?", "Choose PNG when you need transparency or are working with graphics, logos and screenshots with crisp edges. PNG uses lossless compression, although the resulting file may be larger than JPG or WEBP."],
          ["When should I choose WEBP?", "WEBP can be a useful choice for websites and digital content when the destination supports it. ÑAPPIX creates WEBP at quality 90; check compatibility before sharing or publishing the file."],
          ["Will conversion preserve the original image quality?", "It depends on the output format. PNG uses lossless compression, while JPG and WEBP are generated at quality 90 and may discard some image information. Keep the original if you need to compare or convert again."],
          ["Can I convert a transparent PNG to JPG?", "Yes, but JPG does not support transparency. Transparent areas from the source image cannot remain transparent in a JPG result. Choose PNG or WEBP if you need to preserve transparency."],
          ["What is the maximum image file size?", "You can upload one JPG, PNG or WEBP image up to 15 MB per operation."],
          ["Can I convert multiple images at once?", "The tool currently converts one file per operation. Repeat the process for each additional image."],
          ["Do I need to install software?", "No. Use the converter directly in your browser without installing an image editor."],
          ["Does conversion change the image dimensions?", "The tool converts the format and applies the orientation stored in the photo metadata. It does not provide manual width or height controls; use the image resizing tool if you need different dimensions."]
        ],
        "image-compress": [["Which image formats can I compress?", "ÑAPPIX accepts JPG, PNG and WEBP images up to 15 MB. The output keeps the original format: JPG remains JPG, PNG remains PNG and WEBP remains WEBP."], ["How do I compress an image?", "Choose a JPG, PNG or WEBP image, select Process file and wait for the operation to finish. Your browser downloads a compressed copy with -comprimida in its filename."], ["Will compression reduce image quality?", "JPG and WEBP use lossy compression, so some details may change. PNG uses lossless compression and should not alter pixel data, although the final file size depends on the image."], ["Why is my PNG not much smaller?", "PNG compression is lossless. If an image is already optimized or contains complex detail, the size reduction may be small and the resulting file may even be larger."], ["Can I choose the compression level?", "The tool applies automatic settings based on the image format. It currently does not provide a manual quality slider or a before-and-after comparison."], ["What is the maximum file size?", "You can select a JPG, PNG or WEBP file up to 15 MB. If it exceeds the limit, reduce its dimensions or use a smaller copy."], ["Why should I compress images?", "Smaller images can be easier to send, take up less storage and help reduce the weight of a web page. Always check that the result has the quality you need."]],
        "image-resize": [["Can I resize photos for documents?", "Yes. Prepare photos for documents, printing and social media."], ["Can I adjust the crop?", "Yes. Drag the image to position it inside the frame."]],
        "image-crop": [
          ["How do I crop an image online with ÑAPPIX?", "Choose a JPG, PNG or WEBP image up to 15 MB. Select a crop ratio and the position you want to keep, then choose Process file to download the cropped image."],
          ["Which crop ratios are available?", "Choose square 1:1, portrait 4:5 or 9:16, and landscape 16:9 or 3:2. Each option creates an image with preset dimensions."],
          ["What is the 1:1 crop ratio used for?", "The 1:1 ratio creates a square image. It can be useful for profile pictures, square posts and designs that need equal width and height."],
          ["Which ratio should I use for vertical posts?", "Try 4:5 for a portrait image or 9:16 for stories, status updates and full-screen mobile content."],
          ["What is the difference between 16:9 and 3:2?", "Both are landscape ratios. 16:9 is a widescreen format commonly used for video and thumbnails, while 3:2 is closer to a traditional photography ratio."],
          ["Can I choose which part of the image to keep?", "Yes. Under Crop position, you can prioritize the centre, top, bottom, left or right of the image."],
          ["Can I freely move the crop area with my mouse?", "This tool provides preset crop positions: centre, top, bottom, left and right. It does not include a freely movable crop frame."],
          ["Will cropping remove part of my photo?", "Yes. The image is fitted to the selected ratio, and areas outside the crop are discarded. Choose the position that keeps the most important content."],
          ["What format will the downloaded image be?", "The result is generated as a PNG file, whether the original image was JPG, PNG or WEBP."],
          ["What is the maximum file size?", "You can select a JPG, PNG or WEBP image up to 15 MB. If your file is larger, try reducing its size before uploading."],
          ["Does cropping always make an image file smaller?", "Not necessarily. Cropping changes the dimensions and creates a PNG file, but the final file size depends on the image content and original file."],
          ["Is the image cropper free and does it require installation?", "You can use the online cropper in your browser without installing software. Select an image, set the crop options and download the result."]
        ],
        "image-transform": [
          ["How do I rotate an image online?", "Choose a JPG, PNG or WEBP image, select a rotation angle and click Process file. ÑAPPIX creates an adjusted PNG copy for download."],
          ["Can I rotate an image by 90, 180 or 270 degrees?", "Yes. Choose 90 degrees clockwise, 180 degrees to turn it upside down, or 270 degrees to rotate it 90 degrees counterclockwise."],
          ["What is the difference between rotating and flipping an image?", "Rotation changes the image orientation by an angle. Flipping creates a horizontal, vertical or combined mirror reflection."],
          ["What does horizontal flip mean?", "The image is mirrored from left to right, as if viewed in a mirror. This can help correct a mirrored photo."],
          ["What does vertical flip mean?", "The image is inverted from top to bottom, so the top and bottom are exchanged."],
          ["Can I rotate and flip the same image?", "Yes. Select a rotation angle and also apply a horizontal flip, vertical flip or both before processing the file."],
          ["Which image formats are supported?", "You can upload JPG, PNG and WEBP images. The processed file is downloaded as a PNG."],
          ["What is the maximum image size?", "The tool accepts one file up to 15 MB per operation. If your image is larger, reduce its file size and try again."],
          ["Will rotating or flipping reduce image quality?", "The tool creates a new PNG file. The result depends on the original image and its content; check the downloaded copy before using it."],
          ["Can I use the tool on my phone?", "Yes. Open ÑAPPIX in your phone's browser, choose a supported image and select the rotation or flip settings."],
          ["Do I need to install software to rotate a photo?", "No. You can use the tool in your browser without installing an image editor."]
        ],
        "percentage-calculator": [["How do I calculate a percentage?", "Choose a calculation type, enter the numbers and select Calculate."], ["Can I calculate discounts and increases?", "Yes. The calculator supports percentages, increases and decreases."]],
        "word-counter": [
          ["How do I count words and characters online?", "Type or paste your text into the box. The counter automatically updates the number of words, characters, sentences and paragraphs."],
          ["What is the difference between characters with and without spaces?", "The count with spaces includes letters, numbers, punctuation and spaces. The count without spaces excludes whitespace characters, including line breaks and tabs."],
          ["How are words counted?", "The counter identifies sequences of letters and numbers. Words separated by spaces or punctuation are counted individually."],
          ["Does the counter estimate reading time?", "Yes. It displays an estimate based on an average reading speed of 200 words per minute. Actual reading time varies by reader and text difficulty."],
          ["How are sentences and paragraphs counted?", "Sentences are estimated using ending punctuation such as periods, question marks and exclamation marks. Paragraphs are separated by a blank line."],
          ["Is my text saved or sent to ÑAPPIX?", "No. Counting happens directly in your browser. The text you type or paste is not sent to ÑAPPIX servers."],
          ["Can I use the word counter on my phone?", "Yes. Open the tool in your phone, tablet or computer browser."],
          ["Is the word counter free?", "Yes. Count words and characters for free, without signing up or installing software."]
        ],
        "pdf-merge": [
          ["How do I merge multiple PDF files into one?", "Select at least two PDF documents, review the page previews and choose Process file. ÑAPPIX creates one PDF containing the selected pages."],
          ["How many PDF files can I merge?", "You can select between two and ten PDF files in one operation."],
          ["What is the maximum size for each PDF?", "Each document can be up to 25 MB. The limit applies to each individual file."],
          ["Can I change the order of the documents?", "Yes. Drag the page previews before processing to arrange the pages in the order you want in the final PDF."],
          ["Can I rearrange pages from different files?", "Yes. The preview brings together the pages from your selected documents, and you can arrange them into a custom sequence."],
          ["Are all pages included?", "The tool adds the pages from the selected files. It does not remove pages during merging; use the PDF page deletion tool if you need to exclude any."],
          ["Can I merge password-protected PDFs?", "Documents that require a password to open may not process correctly. Use files that you can open without entering a password."],
          ["Can I merge PDFs on my phone?", "Yes. Open ÑAPPIX in your phone's browser, select at least two PDFs and arrange their pages before processing."],
          ["Do I need to install software?", "No. You can combine your documents directly in your browser without installing a PDF editor."],
          ["Is the PDF merger free?", "Yes. You can use ÑAPPIX's PDF merger for free and download the resulting document."],
          ["Does merging change the document content?", "The tool combines the pages into a new PDF file. Review the downloaded document to confirm that the order and content are correct."],
          ["What if a file cannot be merged?", "Check that the document opens correctly, is not damaged or password-protected, and does not exceed 25 MB. Then try again."]
        ],
        "pdf-split": [
          ["How do I split a PDF and extract pages?", "Choose a PDF document, enter the first and last page numbers for the section you need, and select Process file. ÑAPPIX creates a new PDF containing that page range."],
          ["Can I extract just one page from a PDF?", "Yes. Enter the same number as both the first and last page to create a PDF containing only that page."],
          ["Can I extract several consecutive pages?", "Yes. Enter the first and last page of the section you want to keep. Every page between those numbers will be included."],
          ["Can I select separate pages, such as 1, 3 and 5?", "This tool extracts one continuous page range. To select non-consecutive pages, use a tool that lets you rearrange or delete pages."],
          ["Does page numbering start at the first page?", "Yes. Page numbers are counted from the first page of the PDF. Check the document's page numbering before entering the range."],
          ["What if I enter an invalid page range?", "The first page cannot be after the last page or exceed the document's total page count. Correct the numbers and try again."],
          ["Does the tool change my original PDF?", "No. The tool creates a new PDF containing the pages in the selected range; your original document remains separate."],
          ["What is the maximum file size?", "You can upload one PDF file up to 25 MB per operation."],
          ["Can I split multiple PDFs at once?", "The tool processes one document per operation. Repeat the process with another file to extract pages from a different PDF."],
          ["Can I split a PDF on my phone?", "Yes. Open ÑAPPIX in your phone's browser, choose the document and enter the page range you want to extract."],
          ["Do I need to install software?", "No. You can extract a page range directly in your browser without installing a PDF editor."],
          ["Is the PDF splitter free?", "Yes. You can use ÑAPPIX's PDF splitter for free and download the new document."]
        ],
        "pdf-delete": [
          ["How do I delete pages from a PDF?", "Choose your PDF and wait for the page previews to appear. Click each page you want to remove; selected pages will be marked. Then click Process file to download the updated document."],
          ["Can I delete several pages at once?", "Yes. Select multiple page previews in the same operation. Review your selections before processing the document."],
          ["Can I change the page order too?", "Yes. Drag the previews to arrange the pages you want to keep. ÑAPPIX applies the new order and excludes the pages marked for deletion."],
          ["Can I delete just one page?", "Yes. Select the preview of the page you want to remove and process the document. The downloaded PDF will keep the remaining pages."],
          ["Can I delete every page in a PDF?", "No. You must keep at least one page to create the new document."],
          ["Can I delete non-consecutive pages?", "Yes. Select individual page previews, even when the pages are not next to each other."],
          ["Will the original PDF be changed?", "No. The selected file is not overwritten. ÑAPPIX creates and downloads a new PDF with the remaining pages in the order you chose."],
          ["What is the maximum file size?", "You can upload one PDF file up to 25 MB per operation."],
          ["Can I process multiple PDFs at once?", "No. The tool works with one PDF document per operation. Start a new process to edit another file."],
          ["What if I do not select any pages?", "The tool will ask you to select at least one page to remove before continuing."],
          ["Can I use the tool on my phone?", "Yes. Open ÑAPPIX in your phone browser, select the PDF and tap the previews of the pages you want to remove. Dragging and rearranging pages may be easier on a larger screen."],
          ["Can I delete pages from a password-protected PDF?", "Encrypted or protected PDFs may not open for editing. If the document cannot be processed, check its permissions and use a copy that you are allowed to open and edit."]
        ],
        "pdf-rotate": [
          ["How do I rotate a PDF online?", "Choose your PDF document, select an available rotation angle and click Process file. When processing is complete, download a copy with the corrected orientation."],
          ["Which rotation angles are available?", "You can rotate the document by 90, 180 or 270 degrees. These options help correct pages that appear sideways or upside down."],
          ["Are all PDF pages rotated?", "Yes. The selected rotation is applied to every page in the document. You cannot select individual pages to rotate."],
          ["Can I rotate a PDF that is sideways?", "Yes. If the pages have the wrong landscape or portrait orientation, choose 90 or 270 degrees depending on the direction you need."],
          ["How do I turn an upside-down PDF the right way up?", "Choose the 180-degree rotation. This reverses the orientation of every page."],
          ["Can I rotate just one page?", "No. The rotation currently applies to every page in the PDF. To change only one page, first extract it with the Split PDF tool, then rotate the resulting file."],
          ["Will the original PDF be changed?", "No. ÑAPPIX creates a new rotated PDF for download; the file you selected is not overwritten."],
          ["What is the maximum PDF file size?", "You can upload PDF files up to 25 MB per operation."],
          ["Can I rotate several PDFs at once?", "No. The tool processes one PDF document per operation. Start a new process to rotate another file."],
          ["Can I use the tool on my phone?", "Yes. Open ÑAPPIX in your phone browser, select the PDF and choose the rotation angle before processing."],
          ["Does rotating a PDF change its content?", "The tool changes page orientation. It is not designed to edit the document's text, images or other elements."],
          ["What if my PDF cannot be processed?", "Check that the file is a valid PDF, is not damaged and has no encryption restrictions that prevent it from opening. Also make sure it is no larger than 25 MB."]
        ],
        "pdf-word": [
           ["How do I convert a PDF to Word online?", "Choose your PDF in the PDF to Word tool and click Process file. ÑAPPIX will try to convert its content into a DOCX document that you can open and edit in a compatible word processor."],
           ["Will the Word document be fully editable?", "The generated DOCX lets you edit the content that could be reconstructed. How easy it is to edit depends on the structure, fonts and elements in the original PDF."],
           ["Will the original PDF layout be preserved?", "The conversion attempts to retain page layout, text, images and tables. However, line breaks, margins, positions or sizes of some elements may change."],
           ["Can I convert a scanned PDF to Word?", "Scanned PDFs that contain only images may not have extractable text. This tool does not perform optical character recognition (OCR), so a PDF with selectable text is needed for better results."],
           ["Are PDF tables converted?", "The tool attempts to detect and rebuild tables, but the result depends on how they are arranged in the document. Check rows, columns and alignment after conversion."],
           ["Are images preserved in the document?", "The conversion attempts to retain images and their placement. Some complex graphic elements may change size or position in the Word file."],
           ["What format is the downloaded file?", "The result is generated as a DOCX file, compatible with Microsoft Word and other editors that support Word documents."],
           ["How many pages can the PDF contain?", "The tool supports PDF documents of up to 30 pages per conversion."],
           ["What is the maximum PDF file size?", "You can select one PDF file up to 25 MB per operation."],
           ["Can I convert multiple PDFs at once?", "No. The tool processes one PDF document per operation. Start a new process to convert another file."],
           ["Can I convert a password-protected PDF?", "Encrypted or password-protected PDFs may not open for conversion. Use a document that you can open without password restrictions."],
           ["What if the conversion fails or the Word layout looks different?", "Check that the PDF is not damaged, is not password-protected and meets the 25 MB and 30-page limits. If the DOCX is created but its layout changes, review and adjust the formatting in your Word editor."]
         ],
        "pdf-images": [
          ["How do I convert a PDF to images with ÑAPPIX?", "Open the PDF to Images tool, choose your PDF document, select JPG or PNG and click Process file. ÑAPPIX converts the pages and prepares the download."],
          ["Which image formats can I choose?", "You can convert PDF pages to JPG or PNG. The tool does not currently offer other output formats."],
          ["How are the images downloaded?", "If the PDF has multiple pages, the images are bundled into a ZIP file for one download. If it has only one page, the JPG or PNG image downloads directly."],
          ["Can I convert every page in the document?", "Yes. The tool processes all pages in the PDF; it does not provide an option to select only specific pages."],
          ["How many pages can the PDF contain?", "You can convert PDF documents with up to 30 pages per operation."],
          ["What is the maximum PDF file size?", "You can select one PDF file up to 25 MB per operation."],
          ["Can I convert multiple PDFs at once?", "No. The tool processes one PDF document per operation. Start another process for each additional file."],
          ["What resolution are the images?", "Pages are rendered at a scale of 1.5 relative to the PDF page dimensions. The output size depends on the original page size and content."],
          ["Should I choose JPG or PNG?", "JPG is often practical for pages with photos and smaller files. PNG can preserve text edges and graphics well, but the resulting file may be larger."],
          ["Can I edit the text in the converted image?", "No. The tool creates images of the pages, so text becomes part of the image and is not editable as text."],
          ["Can I convert a scanned PDF?", "Yes. Because the page is converted visually into an image, scanned documents can also be converted as long as the PDF can be opened and processed."],
          ["What should I do if the conversion fails?", "Check that the PDF is not damaged or password-protected, has no more than 30 pages and is no larger than 25 MB. If the problem continues, try a copy of the document."]
        ],
        "pdf-compress": [
           ["How do I compress a PDF online with ÑAPPIX?", "Open the Compress PDF tool, choose a PDF document and click Process file. When processing is complete, download the newly optimized document."],
           ["How does this tool try to reduce PDF file size?", "ÑAPPIX saves the document again using object streams to optimize its internal structure. It does not recompress images or offer adjustable compression levels."],
           ["Will compression always make my PDF smaller?", "No. The result depends on the structure and content of the original file. Some PDFs may become smaller, while others may remain almost the same size or even increase slightly."],
           ["Can I compress a PDF that contains photos?", "Yes, but the tool does not recompress photos or reduce their resolution. If images account for most of the document size, the reduction may be limited."],
           ["Will text or image quality be lost?", "The tool optimizes the PDF structure and does not convert its images to another quality setting. Review the downloaded file to make sure it displays correctly."],
           ["Can I choose the compression level or quality?", "No. The tool performs automatic optimization and does not include controls for quality, resolution or compression intensity."],
           ["What is the maximum file size?", "You can select one PDF file up to 25 MB per operation."],
           ["Can I compress multiple PDFs at once?", "No. The tool processes one PDF document per operation. Start a new process to compress another file."],
           ["Will my original PDF be changed?", "No. ÑAPPIX creates a new file named nappix-pdf-comprimido.pdf. The original document you selected is not overwritten."],
           ["Can I compress a password-protected PDF?", "Encrypted or protected documents may not open correctly. If an error appears, check that you can open the PDF and that it has no password restrictions."],
           ["Can I use the PDF compressor on my phone?", "Yes. Open ÑAPPIX in your phone's browser, select the PDF and click Process file. The download will depend on your browser settings."],
           ["What if the file does not become smaller?", "The PDF may already be optimized, or its size may mainly come from images and other elements that this tool does not recompress. You can reduce image sizes before creating the PDF and try again."]
         ],
        "jpg-pdf": [
          ["How do I convert JPG images to PDF with ÑAPPIX?", "Open the JPG to PDF tool, select one or more JPG images and click Process file. ÑAPPIX combines them into one PDF document for download."],
          ["How many JPG images can I convert?", "You can select up to 10 JPG images in one operation."],
          ["Which image formats are supported?", "The tool accepts JPG or JPEG images. PNG and WEBP files are not supported by this conversion."],
          ["What is the maximum size for each image?", "Each image can be up to 15 MB. The limit applies to every selected file."],
          ["Can I convert just one JPG image?", "Yes. Select a single image or combine multiple images into one PDF document."],
          ["In what order will the images appear in the PDF?", "Images are added in the order they appear in the file selection. Arrange them before processing the document."],
          ["Does each image become a separate PDF page?", "Yes. The tool creates one page for each image and uses that image's dimensions to set the page size."],
          ["Are photos cropped or stretched?", "The tool places each image on a page using its original dimensions. It does not provide additional cropping or fitting controls."],
          ["Can I set the PDF page size to A4?", "There is no option to choose a paper size such as A4. Each page is based on the dimensions of its corresponding image."],
          ["Does the tool change image quality?", "The JPG images are embedded in the PDF without a control to adjust quality or compression. The result depends on the original files."],
          ["Can I convert images from my phone?", "Yes. Open ÑAPPIX in your phone's browser, select the JPG images and process the file. The download depends on your browser settings."],
          ["What if an image cannot be converted?", "Check that the file is a valid JPG, is not damaged and does not exceed 15 MB. You can also try another copy of the image."]
        ],
        "pdf-ocr": [
          ["What is OCR and what is it used for?", "OCR is technology that recognizes letters and words in an image or scanned PDF and converts them into text you can copy or download."],
          ["How do I extract text from a PDF or image?", "Choose a scanned PDF or a JPG, PNG or WEBP image, select the document language and click Extract text. When recognition is complete, you can copy the result or download it as a TXT file."],
          ["Which file types are supported?", "You can use JPG, PNG and WEBP images up to 15 MB, or PDF documents up to 10 pages."],
          ["Which languages can it recognize?", "You can choose Spanish, English or Spanish and English if the document contains both languages."],
          ["Can I extract text from a scanned PDF?", "Yes. The tool converts PDF pages into images and applies OCR to try to recognize the text."],
          ["Will the recognized text exactly match the original?", "Not always. Accuracy depends on sharpness, resolution, orientation, lighting and document quality. Review and correct the text after extraction."],
          ["Can I copy and download the extracted text?", "Yes. Use Copy text to place the result on your clipboard or Download TXT to save a text file."],
          ["Are my files uploaded to ÑAPPIX servers?", "Recognition runs in your browser. Files are processed locally and are not sent to ÑAPPIX servers. Your browser may load the OCR engine components from external services."],
          ["Why can text recognition take some time?", "The OCR engine components and selected language data are downloaded the first time. Processing time also depends on file size and your device."],
          ["What can I do if the text is not recognized correctly?", "Try a sharper, upright image with good contrast. Select the correct language and avoid blurry photos, shadows or tilted pages."]
        ],
        "pdf-unlock": [
          ["How do I unlock a PDF with ÑAPPIX?", "Choose the PDF and enter the password you know to open it. ÑAPPIX will create a new copy without the password requirement."],
          ["Do I need to know the PDF password?", "Yes. You must provide a valid password for the document. ÑAPPIX does not guess, recover or remove unknown passwords."],
          ["Can I unlock a PDF without its password?", "No. You must enter the correct password to remove opening protection."],
          ["What happens if I enter the wrong password?", "The document will not be unlocked. Check the password and try again."],
          ["Will my original PDF be changed?", "No. ÑAPPIX creates a new copy; the original file remains unchanged."],
          ["Can I unlock multiple PDFs at once?", "No. The tool processes one PDF document per operation."],
          ["What is the maximum file size?", "You can select one PDF file up to 25 MB per operation."],
          ["Will the PDF become fully editable?", "The tool removes opening-password protection when it can validate the password. It does not change the document content or guarantee removal of other restrictions unrelated to that protection."],
          ["What if the PDF cannot be unlocked?", "Check that the password is correct, the file is a valid PDF and it is not damaged. Some encryption types or special documents may not be compatible."],
          ["Does ÑAPPIX store my password?", "The password is used to process the file during the request. Do not share it with anyone and only unlock documents you are authorized to use."]
        ],
        "pdf-protect": [
          ["How do I password-protect a PDF with ÑAPPIX?", "Choose a PDF file, enter a password of at least 4 characters, and type it again in the confirmation field. Select Process file and download the protected PDF when processing is complete."],
          ["What is the maximum PDF file size?", "The tool accepts one PDF file up to 25 MB per operation. If your document is larger, reduce its size with an appropriate tool and try again."],
          ["Why do I have to enter the password twice?", "The confirmation field helps catch typing mistakes. Both fields must match exactly before ÑAPPIX can create the protected document."],
          ["What is the minimum password length?", "Your password must contain at least 4 characters. For important documents, choose a longer, harder-to-guess password using a mix of letters, numbers and symbols."],
          ["What restrictions are applied to the PDF?", "In addition to requiring a password to open the document, the tool applies restrictions against modifying or copying content, adding annotations, filling forms and assembling pages. High-resolution printing is allowed."],
          ["Can I protect multiple PDFs at once?", "No. The tool processes one PDF document per operation. You can use it again to protect another file."],
          ["Can I protect a PDF that already has a password?", "Processing may fail if the source document is already protected or requires a password to open. Use a file you can access and open without an additional password."],
          ["Can ÑAPPIX recover my password if I forget it?", "ÑAPPIX does not provide a forgotten-password recovery feature. Store your password safely and keep a separate copy of the original document."],
          ["Will the original PDF be changed?", "The tool creates and downloads a new protected copy. Keep the original file separately, especially if you need an unprotected version."],
          ["Can I open the protected PDF in any reader?", "Most current PDF readers support password-protected documents, but compatibility may vary by app or device. If you have trouble, try an updated PDF reader."],
          ["What if the two passwords do not match?", "Check both fields and enter the same password again. Make sure you have not added spaces at the beginning or end."],
          ["What if the document cannot be protected?", "Check that the file is a valid PDF, is not damaged, is no larger than 25 MB and does not require an existing password to open. Then try again with another copy."]
        ],
        "qr": [
          ["How do I create a QR code with ÑAPPIX?", "Type or paste a link, web address or text into the field and select Process file. ÑAPPIX will generate a PNG image that you can download and use."],
          ["What information can I turn into a QR code?", "You can enter a website address, a link or plain text. The QR code stores the content you provide so that a compatible device can read it."],
          ["What is the maximum text length?", "Your content can contain up to 2,000 characters. If it is longer, shorten the text or use a shorter link."],
          ["What file format does the QR code use?", "The result is generated as an 800-pixel-wide PNG image that you can save, share or insert into a document."],
          ["Do I need to install software?", "No. You can generate a QR code directly in your browser without installing an additional app."],
          ["Can I create a QR code for my website?", "Yes. Copy your full website address, including https:// when applicable, and paste it into the text field before processing."],
          ["Does a QR code have to contain a link?", "No. You can also create a code from plain text, as long as it does not exceed 2,000 characters."],
          ["Can I print the QR code?", "Yes. Download the PNG and place it in the design or document you want to print. Test that it scans correctly at its final size before distributing it."],
          ["How can I check whether the QR code works?", "Scan it with a phone camera or QR reader app and make sure the displayed content matches exactly what you entered."],
          ["Can I change the colors or add a logo?", "The tool generates the code with a default configuration. It does not include controls for custom colors or adding a logo."],
          ["Why can't my phone read the code?", "Make sure the image is sharp, the code is not cropped and there is enough clear space around it. You can also try a larger image and better lighting."],
          ["Can I edit the QR content after downloading it?", "Not directly. The content is encoded in the generated image. If you need to change the link or text, create a new QR code with the updated information."]
        ],
        "zip": [
          ["How do I create a ZIP file with ÑAPPIX?", "Select the files you want to bundle and start processing. ÑAPPIX will create one ZIP archive for you to download."],
          ["How many files can I add?", "You can select up to five files in one operation."],
          ["What is the maximum size for each file?", "Each file can be up to 50 MB. The limit applies individually to every selected file."],
          ["Can I combine files with different formats?", "Yes. You can bundle different file types in the same ZIP archive; the files do not need to share the same extension."],
          ["Does the tool change my files' formats?", "No. Files are added to the ZIP with their content and extensions preserved. The tool bundles files; it does not convert them."],
          ["Will the ZIP file always be smaller?", "Not necessarily. ÑAPPIX uses standard ZIP compression, but formats that are already compressed, such as JPG, MP3, MP4 or PDF, may shrink very little or remain about the same size."],
          ["Can I choose the ZIP file name?", "The downloadable archive is generated automatically with a ÑAPPIX name. There is no field to customize its name before creation."],
          ["How are files named inside the ZIP?", "Each item receives a numeric prefix and keeps its original name and extension, helping distinguish the included files."],
          ["Can I upload entire folders?", "The tool lets you select individual files. It does not provide a dedicated option to upload an entire folder."],
          ["Do I need to install software to create a ZIP?", "No. You can select files in your browser and download the generated ZIP archive without installing an additional application."],
          ["How do I open a downloaded ZIP file?", "Most computers can open ZIP files with a built-in system utility or a compatible application. Then extract the contents into a folder."],
          ["What if the ZIP file cannot be created?", "Make sure you selected at least one file, none exceeds 50 MB, and your connection remains stable during upload. If the problem continues, try again."]
        ],
        "audio-convert": [
          ["Which audio output formats are available?", "You can choose MP3, WAV, OGG, AAC, M4A or FLAC as the output format."],
          ["Which audio formats can I upload?", "The tool accepts MP3, WAV, OGG, OGA, M4A, AAC, OPUS, WMA and FLAC files."],
          ["What is the maximum file size?", "You can upload one audio file up to 50 MB per operation."],
          ["How do I convert audio step by step?", "Choose a supported audio file, select an output format and click Process file. When conversion finishes, download the new audio."],
          ["Can I convert MP3 to WAV or WAV to MP3?", "Yes. Upload your file and choose the target format from the available options."],
          ["What is the difference between MP3 and WAV?", "MP3 uses lossy compression and usually takes up less space. WAV is generated as 16-bit PCM audio and normally creates larger files."],
          ["When should I choose OGG?", "OGG with the Vorbis codec is a compressed format for digital audio. Check that your intended player or device supports it."],
          ["What is the difference between AAC and M4A?", "Both are generated using the AAC codec at 192 kb/s. AAC is delivered as an ADTS stream, while M4A is saved in an audio MP4 container."],
          ["Does FLAC preserve audio quality?", "FLAC uses lossless compression, preserving the source audio data during encoding. It cannot restore information that was already lost in the original file."],
          ["Will conversion keep exactly the same audio quality?", "Not always. MP3, OGG, AAC and M4A use lossy encoding; WAV and FLAC can preserve more source information depending on the input. Keep a copy of your original file."],
          ["Can I convert several audio files at once?", "No. The tool processes one file per operation. Repeat the process for additional audio files."],
          ["Do I need to install software?", "No. You can use the converter in your browser. A damaged file or a file without a valid audio track may fail to convert."]
        ],
        "media-convert": [
          ["Which output formats can I choose?", "You can export a supported media file as MP4, WEBM, MP3, WAV or OGG. The available choice should match the kind of result you need."],
          ["Which files can I upload?", "The converter accepts common audio and video formats, including MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG, 3GP, MP3, M4A, AAC, WAV, OGG, OGA, OPUS, FLAC and WMA."],
          ["What is the maximum file size?", "Each operation accepts one file up to 50 MB."],
          ["Can I convert a video to MP3?", "Yes. Upload a video that contains an audio track and choose MP3. The conversion removes the video stream and exports the sound."],
          ["Can I convert an audio file to MP4?", "MP4 is a video container. If the source has no video stream, choosing MP4 may not produce a valid video. Choose an audio output such as MP3, WAV or OGG for audio-only files."],
          ["What happens when I choose WEBM?", "The converter encodes video with VP8 and audio with Opus. The output is a WEBM media file."],
          ["What happens when I choose MP4?", "The converter encodes video with H.264 and audio with AAC, using settings intended for a practical web-compatible MP4 file."],
          ["Does converting a file preserve its original quality?", "Not necessarily. MP4 and WEBM video are re-encoded, and MP3 or OGG audio uses lossy compression. The result may differ from the source. Keep the original file."],
          ["Can I convert several files at once?", "No. The tool processes one file per operation. Repeat the process for each additional file."],
          ["Can I choose the video resolution or bitrate?", "No. This converter does not provide manual controls for resolution, bitrate or codec settings."],
          ["Why did my conversion fail?", "The file may be damaged, unsupported, larger than 50 MB or missing the audio or video stream required by the selected output. Try another supported file or output format."],
          ["Do I need to install a program?", "No. You can use the converter from your browser. Processing is performed on the ÑAPPIX service, so a stable connection is needed to upload the file and download the result."]
        ],
        "media-cut": [
          ["How do I trim a video online with ÑAPPIX?", "Choose a video and wait for the preview to load. Play it to find the segment, move the start and end markers on the timeline, then select Process file to download the trimmed clip."],
          ["How do I choose the start and end of the clip?", "Drag the START marker to the point where the clip should begin and the END marker to where it should finish. The tool displays the selected times and clip duration."],
          ["Can I preview the video before trimming it?", "Yes. After you select a supported file, ÑAPPIX loads a preview in your browser so you can play it and locate the section you want to keep."],
          ["What format is the trimmed video saved in?", "The result is generated as an MP4 file. During processing, the video is encoded with H.264 and an existing audio track is converted to AAC."],
          ["Which video formats can I select?", "The file picker accepts common formats such as MP4, WEBM, MOV, M4V, AVI, MKV, MPEG, MPG, 3GP and OGV. Successful processing also depends on the file contents being compatible and undamaged."],
          ["What is the maximum video file size?", "You can upload one media file up to 50 MB per operation. If it exceeds this limit, reduce its size before trying again."],
          ["Can I trim several videos at once?", "No. The tool processes one video per operation. After the download finishes, you can start another process with a different file."],
          ["What is the maximum length of the selected clip?", "The generated segment cannot be longer than 60 minutes. Choose a start and end interval that stays within this limit."],
          ["Can I keep only part of a video without changing the original?", "Yes. ÑAPPIX creates a new MP4 file containing the selected segment. The original file you chose is not overwritten."],
          ["Can I trim a video on my phone?", "Yes. Open ÑAPPIX in your phone browser, select the video and use the timeline controls. Uploading and processing may take longer depending on the file size and your connection."],
          ["Will the trimmed clip keep exactly the same quality?", "Not necessarily. The segment is re-encoded as MP4 with H.264 and AAC audio when a sound track is present. The result may differ from the original, so keep a copy of the source file."],
          ["What should I do if the preview or trimming fails?", "Check that the file is a valid video, is no larger than 50 MB and that your connection is stable. Some codecs or damaged files may prevent preview or conversion; try another copy or a compatible format."]
        ],
        "media-audio": [
          ["How do I extract audio from a video online?", "Choose a video file that contains an audio track and select Process file. ÑAPPIX separates the sound from the visual content and downloads the result as an MP3 file."],
          ["What format is the extracted audio saved in?", "The result is generated as an MP3 file, which is compatible with most media players, phones and editing apps."],
          ["Can I extract audio from any video?", "You can try common media formats such as MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG and 3GP. The file must be valid and contain an audio track that FFmpeg can read."],
          ["Can I extract audio from a file that is already an audio file?", "Yes. The tool can also process supported audio files and create an MP3 copy."],
          ["What is the maximum file size?", "You can select one file up to 50 MB per operation. If it is larger, compress it or reduce its size before uploading it again."],
          ["Can I extract audio from several videos at once?", "No. The tool processes one file per operation. When the download is complete, you can repeat the process with another video."],
          ["Will the original video be kept?", "Yes. ÑAPPIX creates a separate MP3 file and does not overwrite the video you selected."],
          ["Does the tool also extract images from the video?", "No. The tool discards the video stream and keeps only the sound in the MP3 file."],
          ["What quality will the MP3 have?", "The audio is encoded as MP3 with the LAME encoder and a variable-quality setting. The result also depends on the quality and characteristics of the source audio."],
          ["Can I extract music or voices from a video?", "Yes. If the file contains a readable audio track, you can extract music, dialogue, narration or other sounds. The tool does not automatically separate voices, music and sound effects."],
          ["Can I use the tool on my phone?", "Yes. Open ÑAPPIX in your phone browser, select the file and process the extraction. Processing time depends on file size, your device and your connection."],
          ["Why could the audio not be extracted?", "Check that the file is no larger than 50 MB, uses a supported format and actually contains an audio track. Damaged files or unsupported codecs may cause errors."]
        ],
        "audio-cut": [
          ["How do I trim an audio file?", "Choose a file, wait for the waveform preview and drag the start and end markers to select the segment. You can play the selection before processing."],
          ["Can I trim audio from a video?", "Yes. You can select a supported audio or video file. The downloaded result contains only the sound from the selected segment."],
          ["What format is the trimmed file?", "The selected segment is exported as an MP3 file at 192 kb/s."],
          ["What is the maximum upload size?", "You can upload one file up to 50 MB per operation."],
          ["Can I trim multiple files at once?", "No. The tool processes one file per operation. Repeat the steps for another recording."],
          ["What is the maximum clip duration?", "The requested segment cannot be longer than 60 minutes and must have a duration greater than zero."],
          ["Can I listen to the selected segment before downloading?", "Yes. Use the media preview and selection markers to review the portion you want to keep."],
          ["Will the original file be changed?", "No. ÑAPPIX creates a separate MP3 file and does not overwrite the file on your device."],
          ["Can I choose the MP3 quality?", "The output uses a fixed bitrate of 192 kb/s. There is currently no manual quality selector."],
          ["Why is the waveform or preview unavailable?", "Check that the file is supported, is no larger than 50 MB and contains readable audio. Damaged files or unsupported codecs may prevent preview."],
          ["Can I trim audio on my phone?", "Yes. Open ÑAPPIX in your mobile browser and select your file. Upload and processing times depend on file size and connection."],
          ["Do I need to install software?", "No. Select the segment in your browser and download the processed MP3."]
        ],
        "audio-compress": [
          ["How do I compress an audio file?", "Choose an audio file, select an output bitrate and click Process file. ÑAPPIX creates a new MP3 copy."],
          ["Which audio bitrates are available?", "You can choose 64, 96, 128 or 192 kb/s. A lower bitrate usually creates a smaller file and may reduce audio quality."],
          ["What format does the tool export?", "The result is saved as an MP3 file, regardless of the source audio format."],
          ["Which audio formats can I upload?", "Common supported formats include MP3, M4A, AAC, WAV, OGG, OGA, OPUS, FLAC and WMA, provided the file can be processed."],
          ["What is the maximum file size?", "You can upload one file up to 50 MB per operation."],
          ["Can I compress multiple audio files at once?", "No. The tool processes one file per operation. Repeat the process for each additional file."],
          ["Is a lower bitrate always better?", "No. A lower bitrate can reduce file size but may discard more audio information. Choose a balance that suits how you plan to use the recording."],
          ["Will the compressed file always be smaller?", "Not necessarily. The result depends on the source file, its duration, format and bitrate. An audio file that is already highly compressed may not become smaller."],
          ["Does the result keep the original audio quality?", "Not exactly. MP3 uses lossy compression, so some audio information may change. Keep the original if you need an unchanged copy."],
          ["What sample rate does the output use?", "The output is encoded at 44.1 kHz. There is no manual control for changing the sample rate."],
          ["Can I compress audio on my phone?", "Yes. Open ÑAPPIX in your mobile browser and select the audio file you want to process."],
          ["Why did audio compression fail?", "Check that the file is no larger than 50 MB, contains a valid audio stream and is not damaged. You can also try another copy."]
        ],
        "video-compress": [
          ["How do I compress a video with ÑAPPIX?", "Choose a video, select one of the available compression levels and click Process file. The tool creates a new MP4 file."],
          ["What format does the compressed video use?", "The result is exported as MP4 with H.264 video and AAC audio when the source contains an audio track."],
          ["Which compression levels can I choose?", "Three values are available: 23, 28 and 32. A higher CRF value usually applies stronger compression and may reduce visual quality."],
          ["What is the maximum video file size?", "You can upload one file up to 50 MB per operation."],
          ["Can I compress several videos at once?", "No. The tool processes one video per operation."],
          ["Will the original resolution be preserved?", "The output limits video width to a maximum of 1280 pixels while preserving its aspect ratio. A wider source video may therefore be resized."],
          ["Can compression affect video quality?", "Yes. Re-encoding can change detail, sharpness and file size. Stronger compression may create a smaller file but can cause more visible quality loss."],
          ["Is the audio compressed too?", "Yes. If the video contains audio, it is encoded as AAC at 128 kb/s."],
          ["Will the compressed file always be smaller?", "This is not guaranteed. The result depends on the source file size, its existing compression and the video content."],
          ["Will the original video be changed?", "No. ÑAPPIX creates a new MP4 file and does not overwrite the selected video."],
          ["Can I use the tool on my phone?", "Yes. Open the page in your mobile browser. Upload and processing times depend on file size and connection."],
          ["What should I do if compression fails?", "Check that the file is no larger than 50 MB, is a valid video and contains readable streams. If it is damaged, try another copy."]
        ],
        "video-resize": [
          ["How do I resize a video for social media?", "Choose a video, select a preset size or aspect ratio and decide whether to fit the entire video or fill the frame by cropping its edges."],
          ["What output format does the tool create?", "The result is exported as MP4 with H.264 video and AAC audio when an audio track is present."],
          ["Which video sizes can I choose?", "Available presets are vertical 1080 × 1920, square 1080 × 1080, landscape 1920 × 1080, portrait 720 × 1280, HD 1280 × 720 and Full HD 1920 × 1080."],
          ["What is the difference between Fit and Crop?", "Fit keeps the full image and adds black bars when needed. Crop fills the selected frame but cuts off parts of the edges."],
          ["Which size should I use for TikTok, Reels and Shorts?", "The vertical 1080 × 1920 preset is suitable for full-screen vertical video. Also check the current requirements of the platform where you plan to publish."],
          ["What is the maximum upload size?", "You can upload one video up to 50 MB per operation."],
          ["Which video formats are supported?", "Supported extensions include MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG, 3GP and OGV, provided the file contains a readable video stream."],
          ["Can I resize multiple videos at once?", "No. The tool processes one video per operation."],
          ["Will the original audio be kept?", "Yes, if the source contains a compatible audio track. Audio is exported as AAC at 128 kb/s."],
          ["Will the video keep exactly the same quality?", "Not necessarily. The video is re-encoded as H.264, so resolution, framing and compression can change the result."],
          ["Can I resize a video on my phone?", "Yes. Open ÑAPPIX in your mobile browser, choose a video and select the output format before processing."],
          ["Why did video resizing fail?", "Check the 50 MB limit, supported extension and whether the file contains a valid video stream. Damaged files may prevent conversion."]
        ],
        "video-merge": [
          ["How do I merge several videos into one?", "Select two to five videos. Drag the clips to arrange their order; the first item in the list will appear first in the final video."],
          ["How many videos can I combine?", "You can merge two to five files in one operation."],
          ["What is the maximum size of each video?", "Each selected file can be up to 50 MB."],
          ["Which video formats can I merge?", "Supported extensions include MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG, 3GP and OGV, provided each file contains a valid video stream."],
          ["What resolution will the merged video have?", "Clips are normalized to a horizontal 1280 × 720 output at 30 frames per second."],
          ["Can I change the order of the clips?", "Yes. Drag each item by its order handle to set the sequence before processing."],
          ["Can I merge videos with different resolutions?", "Yes. Each clip is fitted to the horizontal HD output. The aspect ratio is preserved and bars are added when needed."],
          ["What happens if a video has no audio?", "The tool adds a silent audio track to that clip so it can be combined with the others."],
          ["What format is the merged file?", "The final file is MP4 with H.264 video and AAC audio."],
          ["Can I merge more than five videos?", "Not in a single operation. The current limit is five files; you can prepare separate groups if needed."],
          ["Will the original quality be preserved exactly?", "No. Clips are re-encoded to match resolution, frame rate and audio settings. The final quality may differ from the source."],
          ["Why could the videos not be merged?", "Check that you selected two to five supported videos, each file is no larger than 50 MB and the files are not damaged."]
        ],
        "password-generator": [["How do I generate a strong password?", "Choose a length and character types, then select Generate password. Use a long, unique password for every account."], ["Are passwords sent to ÑAPPIX?", "No. Passwords are generated locally in your browser and are not sent to ÑAPPIX servers."]],
  "unit-converter": [["Which units can I convert?", "Convert common length, weight and temperature units, including metres, kilometres, centimetres, kilograms, grams, pounds, Celsius, Fahrenheit and Kelvin."], ["How does the converter work?", "Choose a category, enter a value and select the source and destination units. The result updates automatically."]],
  "text-compare": [["How do I compare two texts?", "Paste the original and updated versions, then select Compare texts to identify lines that were added or removed."], ["Are my texts uploaded?", "No. Text comparison runs locally in your browser."]],
  "invoice-generator": [["How do I create an invoice PDF?", "Enter seller and customer details, add items and amounts, then select Generate / Save PDF. Choose Save as PDF in your browser's print dialog."], ["Is this a certified electronic tax invoice?", "No. This tool creates a simple printable PDF and does not replace an authorized electronic invoicing system."]],
  "pdf-blank": [
    ["How are blank PDF pages detected?", "The tool checks a preview of each page and marks pages that appear to have no visible content. Detection is automatic and may not be perfect."],
    ["Should I review the suggested pages?", "Yes. Check the thumbnails before processing. A page with very light text or graphics may look blank."],
    ["Can I keep a page marked by mistake?", "Yes. Select the marked thumbnail to remove it from the deletion selection and keep that page."],
    ["Is my original PDF changed?", "No. ÑAPPIX creates a separate PDF and leaves the selected original file unchanged."],
    ["What is the maximum file size?", "You can upload one PDF file up to 25 MB per operation."]
  ],
  "pdf-edit": [
    ["What can I add to a PDF?", "You can place text and images over PDF pages, then move and resize those added elements."],
    ["Can I edit or replace the original PDF text?", "No. This tool overlays new elements on the document; it does not rewrite or remove the original text."],
    ["Will my original PDF be preserved?", "Yes. ÑAPPIX creates a separate edited copy."]
  ],
  "pdf-excel": [
    ["How do I convert a PDF to Excel?", "Upload a PDF with selectable text. ÑAPPIX extracts the content and organizes it in an XLSX spreadsheet."],
    ["Will complex tables keep their exact layout?", "Not always. The result depends on how the PDF was created, so you may need to review and adjust columns in Excel."],
    ["Can I convert a scanned PDF?", "Use OCR first to recognize text in the scanned document, then convert the recognized content to Excel."]
  ],
  "pdf-sign": [
    ["How do I sign a PDF with ÑAPPIX?", "Upload your PDF, create a signature by drawing or typing your name, place it on the required page and download the signed copy."],
    ["Can I add initials, dates or text as well?", "Yes. You can place signatures, initials, dates and text on different pages."],
    ["Can I move or resize a signature?", "Yes. Select an element in the preview to move or resize it before downloading."],
    ["Is the original PDF changed?", "No. ÑAPPIX creates a separate signed copy and leaves the selected original file unchanged."],
    ["Is this a certified digital signature?", "No. The tool inserts a visual representation of your signature. It does not apply a digital certificate or replace a qualified electronic signature."]
  ],
})[currentPage.tool] || [["How do I use this tool?", "Choose a supported file, review the available options and select Process file to download your result."]] : (toolFaqs[currentPage.tool] || [])
    }
  : null;

// Agrupación de herramientas para crear enlaces internos relevantes.
const toolGroups = {
  images: ["remove-bg", "image-convert", "image-compress", "image-resize", "image-crop", "image-transform", "jpg-pdf"],
  pdf: ["pdf-merge", "pdf-split", "pdf-delete", "pdf-blank", "pdf-unlock", "pdf-ocr", "pdf-rotate", "pdf-word", "pdf-images", "pdf-compress", "jpg-pdf", "pdf-protect", "pdf-sign", "pdf-excel", "pdf-edit"],
  media: ["audio-convert", "media-convert", "media-cut", "media-audio", "audio-cut", "audio-compress", "video-compress", "video-resize", "video-merge"],
  utilities: ["qr", "zip", "percentage-calculator", "word-counter", "password-generator", "unit-converter", "text-compare", "invoice-generator"]
};

const currentToolGroup = currentPage
  ? Object.keys(toolGroups).find(group => toolGroups[group].includes(currentPage.tool))
  : null;

const relatedTools = currentPage
  ? (toolGroups[currentToolGroup] || [])
      .map((tool, index) => ({ tool, index }))
      .filter(item => item.tool !== currentPage.tool)
      .sort((a, b) => {
        const currentIndex = toolGroups[currentToolGroup].indexOf(currentPage.tool);
        const groupLength = toolGroups[currentToolGroup].length;
        return ((a.index - currentIndex + groupLength) % groupLength) -
               ((b.index - currentIndex + groupLength) % groupLength);
      })
      .slice(0, 4)
      .map(item => Object.entries(toolPages).find(([, page]) => page.tool === item.tool))
      .filter(Boolean)
  : [];

const toolSeoGuides = {"image-crop":{"es":"<h2>Elige la proporción antes de recortar</h2><p>Esta herramienta permite adaptar una imagen a proporciones cuadradas, verticales u horizontales. Puedes elegir 1:1, 4:5, 9:16, 16:9 o 3:2 y seleccionar qué zona de la fotografía conservar. Es útil para preparar fotos de perfil, publicaciones, historias y composiciones apaisadas.</p><ol><li>Selecciona una imagen JPG, PNG o WEBP de hasta 15 MB.</li><li>Escoge la proporción que corresponda al destino de la imagen y la posición que quieras conservar.</li><li>Procesa el archivo y revisa el encuadre descargado antes de publicarlo.</li></ol><p><strong>Ten en cuenta:</strong> recortar elimina las zonas que quedan fuera del encuadre. Conserva el original si podrías necesitar otra composición.</p>","en":"<h2>Choose the aspect ratio before cropping</h2><p>This tool adapts an image to square, portrait or landscape proportions. Choose 1:1, 4:5, 9:16, 16:9 or 3:2 and select the area of the photo to keep. It can help prepare profile pictures, posts, stories and landscape layouts.</p><ol><li>Choose a JPG, PNG or WEBP image up to 15 MB.</li><li>Select the aspect ratio for your destination and the crop position.</li><li>Process the file and review the downloaded crop before publishing it.</li></ol><p><strong>Keep in mind:</strong> cropping removes the areas outside the frame. Keep the original if you may need a different composition.</p>"},"percentage-calculator":{"es":"<h2>Resuelve distintos cálculos porcentuales</h2><p>La calculadora permite obtener el porcentaje de una cantidad, saber qué porcentaje representa una parte del total y calcular aumentos o disminuciones. También resulta práctica para estimar descuentos y comparar valores sin hacer las operaciones manualmente.</p><ol><li>Elige el tipo de cálculo que necesitas.</li><li>Introduce los valores solicitados, como la cantidad base y el porcentaje.</li><li>Comprueba el resultado y verifica que los datos correspondan al precio o cantidad que estás analizando.</li></ol><p><strong>Ejemplo:</strong> para calcular un descuento, introduce el precio original y el porcentaje que deseas descontar. El resultado depende de los valores ingresados.</p>","en":"<h2>Work through different percentage calculations</h2><p>The calculator can find a percentage of an amount, show what percentage one value represents of a total, and calculate increases or decreases. It is also useful for estimating discounts and comparing values without doing the arithmetic by hand.</p><ol><li>Choose the type of calculation you need.</li><li>Enter the requested values, such as the base amount and percentage.</li><li>Check the result and make sure the inputs match the price or quantity you are reviewing.</li></ol><p><strong>Example:</strong> to calculate a discount, enter the original price and the percentage to subtract. The result depends on the values you provide.</p>"},"word-counter":{"es":"<h2>Revisa la extensión y estructura de un texto</h2><p>Pega o escribe el contenido en el cuadro para consultar el número de palabras, caracteres con y sin espacios, frases y párrafos. También muestra un tiempo de lectura estimado, que sirve como referencia para preparar publicaciones, trabajos académicos o descripciones.</p><ol><li>Pega el texto completo en el área de escritura.</li><li>Consulta los contadores mientras editas; los resultados se actualizan automáticamente.</li><li>Vuelve a revisar las cifras después de hacer cambios en el contenido.</li></ol><p><strong>Importante:</strong> el tiempo de lectura es una estimación basada en una velocidad promedio y puede variar según la dificultad del texto y el lector.</p>","en":"<h2>Check the length and structure of your text</h2><p>Type or paste content into the text area to see word count, characters with and without spaces, sentences and paragraphs. The tool also provides an estimated reading time, which can help when preparing posts, school assignments or descriptions.</p><ol><li>Paste the complete text into the writing area.</li><li>Review the counters as you edit; results update automatically.</li><li>Check the figures again after making changes.</li></ol><p><strong>Important:</strong> reading time is an estimate based on an average reading speed and may vary with the text's difficulty and the reader.</p>"},"password-generator":{"es":"<h2>Genera claves únicas con los caracteres que necesitas</h2><p>Configura la longitud de la contraseña y decide si incluirá letras mayúsculas, minúsculas, números y símbolos. Una clave larga y diferente para cada servicio reduce el riesgo asociado a reutilizar la misma contraseña en varias cuentas.</p><ol><li>Selecciona una longitud adecuada para el servicio donde la utilizarás.</li><li>Activa los grupos de caracteres que quieras incluir.</li><li>Genera la contraseña y cópiala directamente en un gestor de contraseñas confiable.</li></ol><p><strong>Privacidad:</strong> la generación se realiza en el navegador. No compartas la contraseña en mensajes ni la reutilices en otros sitios.</p>","en":"<h2>Create unique passwords with the character sets you need</h2><p>Set the password length and choose whether to include uppercase letters, lowercase letters, numbers and symbols. A long, unique password for each service reduces the risks of reusing the same password across accounts.</p><ol><li>Choose a length suitable for the service where you will use it.</li><li>Enable the character groups you want to include.</li><li>Generate the password and copy it directly into a trusted password manager.</li></ol><p><strong>Privacy:</strong> generation runs in your browser. Do not share the password in messages or reuse it on other sites.</p>"},"unit-converter":{"es":"<h2>Convierte longitud, peso y temperatura</h2><p>El conversor trabaja con categorías de longitud, peso y temperatura. Puedes realizar conversiones habituales como kilómetros a metros, kilogramos a libras o grados Celsius a Fahrenheit, sin instalar una aplicación adicional.</p><ol><li>Selecciona la categoría de unidades.</li><li>Introduce el valor y elige las unidades de origen y destino.</li><li>Lee el resultado y comprueba que seleccionaste las unidades correctas.</li></ol><p><strong>Consejo:</strong> revisa siempre la unidad de origen y la de destino antes de utilizar el resultado en cálculos técnicos o documentos.</p>","en":"<h2>Convert length, weight and temperature</h2><p>The converter works with length, weight and temperature categories. You can make common conversions such as kilometres to metres, kilograms to pounds or Celsius to Fahrenheit without installing another app.</p><ol><li>Select a unit category.</li><li>Enter the value and choose the source and target units.</li><li>Read the result and confirm that you selected the correct units.</li></ol><p><strong>Tip:</strong> always check the source and target units before using the result in technical calculations or documents.</p>"},"text-compare":{"es":"<h2>Identifica cambios entre dos versiones</h2><p>La herramienta compara dos textos y señala líneas añadidas o eliminadas. Puede ayudarte a revisar una versión corregida de un documento, comparar instrucciones o detectar cambios en un borrador sin leer ambos textos línea por línea.</p><ol><li>Pega la versión anterior en el primer campo.</li><li>Pega la versión nueva en el segundo campo.</li><li>Pulsa Comparar textos y revisa las líneas marcadas como añadidas o eliminadas.</li></ol><p><strong>Alcance:</strong> la comparación está orientada a diferencias entre líneas; no sustituye una revisión editorial del significado o contexto de cada cambio. El procesamiento se realiza en el navegador.</p>","en":"<h2>Identify changes between two versions</h2><p>This tool compares two text passages and highlights added or removed lines. It can help review an edited document, compare instructions or spot changes in a draft without reading both versions line by line.</p><ol><li>Paste the earlier version into the first field.</li><li>Paste the newer version into the second field.</li><li>Select Compare texts and review the lines marked as added or removed.</li></ol><p><strong>Scope:</strong> comparison focuses on line-level differences; it does not replace an editorial review of the meaning or context of each change. Processing runs in your browser.</p>"},"invoice-generator":{"es":"<h2>Prepara un documento sencillo con conceptos e importes</h2><p>El generador permite completar los datos del emisor y del cliente, añadir varias líneas de productos o servicios y calcular los importes del documento antes de guardarlo como PDF. También puedes adaptar el título y los conceptos para preparar una cotización o presupuesto.</p><ol><li>Completa los datos disponibles del emisor y del cliente.</li><li>Añade una línea por cada producto o servicio e introduce cantidades y valores.</li><li>Revisa los datos y el total; luego utiliza Generar / Guardar PDF y elige Guardar como PDF en la ventana de impresión.</li></ol><p><strong>Importante en Colombia:</strong> este formato es un documento sencillo imprimible. No es un sistema autorizado de facturación electrónica de la DIAN ni certifica el cumplimiento de obligaciones tributarias.</p>","en":"<h2>Prepare a simple document with line items and amounts</h2><p>The generator lets you enter issuer and customer details, add multiple product or service lines, and calculate document amounts before saving the result as a PDF. You can also adapt the title and line items to prepare a quotation or estimate.</p><ol><li>Complete the available issuer and customer details.</li><li>Add one line for each product or service and enter quantities and amounts.</li><li>Review the information and total, then select Generate / Save PDF and choose Save as PDF in the print dialog.</li></ol><p><strong>Important:</strong> this is a simple printable document. It is not an authorized electronic invoicing system and does not certify compliance with tax requirements.</p>"},"pdf-sign":{"es":"<h2>Coloca una representación visual de tu firma</h2><p>Puedes crear una firma dibujándola, escribiendo tu nombre o cargando una imagen. Después puedes colocarla en la página correspondiente y añadir elementos como iniciales, fechas, textos o logotipos. La vista previa permite ajustar la posición y el tamaño antes de descargar.</p><ol><li>Selecciona el PDF y crea o carga la firma.</li><li>Ubica la firma y los demás elementos en las páginas necesarias; revisa su tamaño y posición.</li><li>Procesa el documento y abre la copia descargada para verificar el resultado.</li></ol><p><strong>Alcance legal:</strong> la herramienta inserta una imagen o representación visual de la firma. No aplica un certificado digital ni sustituye una firma digital certificada o un mecanismo de autenticación.</p>","en":"<h2>Place a visual representation of your signature</h2><p>You can create a signature by drawing it, typing your name or uploading an image. Then place it on the relevant page and add items such as initials, dates, text or logos. The preview lets you adjust position and size before downloading.</p><ol><li>Select the PDF and create or upload your signature.</li><li>Place the signature and any other elements on the required pages; review their size and position.</li><li>Process the document and open the downloaded copy to verify the result.</li></ol><p><strong>Legal scope:</strong> this tool inserts an image or visual representation of a signature. It does not apply a digital certificate or replace a certified digital signature or authentication method.</p>"},"pdf-delete":{"es":"<h2>Selecciona las páginas que quieres quitar</h2><p>La herramienta muestra miniaturas del documento para que puedas marcar varias páginas y eliminarlas en una sola operación. También permite organizar el orden de las páginas que conservarás, de modo que el PDF descargado contenga únicamente el contenido que necesitas.</p><ol><li>Selecciona un PDF y espera a que cargue la vista previa.</li><li>Marca las páginas que deseas eliminar y, si hace falta, arrastra las miniaturas para cambiar el orden de las restantes.</li><li>Revisa la selección antes de procesar y abre el nuevo documento para comprobarlo.</li></ol><p><strong>Consejo:</strong> conserva una copia del archivo original. Verifica con cuidado la numeración y las miniaturas antes de eliminar páginas importantes.</p>","en":"<h2>Select the pages you want to remove</h2><p>The tool displays document thumbnails so you can mark several pages and delete them in one operation. You can also arrange the order of the pages you keep, so the downloaded PDF contains only the content you need.</p><ol><li>Select a PDF and wait for the preview to load.</li><li>Mark the pages to remove and, if needed, drag the remaining thumbnails to change their order.</li><li>Review your selection before processing and open the new document to check it.</li></ol><p><strong>Tip:</strong> keep a copy of the original file. Carefully check page numbers and thumbnails before removing important pages.</p>"},"pdf-blank":{"es":"<h2>Revisa las páginas detectadas antes de quitarlas</h2><p>La herramienta analiza la vista previa y marca las páginas que parecen no tener contenido visible. La detección automática sirve para localizar posibles páginas vacías en documentos largos, pero una página con texto tenue, marcas pequeñas o un fondo claro podría clasificarse por error.</p><ol><li>Selecciona el PDF y espera a que se analicen sus páginas.</li><li>Revisa las miniaturas marcadas y desmarca cualquier página que quieras conservar.</li><li>Procesa el documento y comprueba el PDF resultante antes de compartirlo.</li></ol><p><strong>Importante:</strong> no elimines páginas solo por la marca automática; confirma visualmente que realmente estén vacías.</p>","en":"<h2>Review detected pages before removing them</h2><p>The tool analyzes the page preview and marks pages that appear to contain no visible content. Automatic detection can help locate possible blank pages in long documents, but a page with faint text, small marks or a light background may be misclassified.</p><ol><li>Select the PDF and wait for its pages to be analyzed.</li><li>Review the marked thumbnails and unmark any page you want to keep.</li><li>Process the document and check the resulting PDF before sharing it.</li></ol><p><strong>Important:</strong> do not remove pages based only on the automatic mark; visually confirm that they are actually blank.</p>"},"pdf-unlock":{"es":"<h2>Quita la contraseña de apertura que conoces</h2><p>Esta herramienta permite generar una copia de un PDF protegido cuando proporcionas la contraseña válida que ya conoces. Puede ser útil para trabajar con una copia sin tener que introducir la clave cada vez que abras el documento.</p><ol><li>Selecciona el PDF protegido.</li><li>Introduce la contraseña correcta de apertura.</li><li>Procesa el archivo y comprueba que la copia descargada se abra como esperas.</li></ol><p><strong>Límite:</strong> ÑAPPIX no adivina, recupera ni elimina contraseñas desconocidas. Utiliza únicamente documentos a los que tengas derecho de acceso.</p>","en":"<h2>Remove an opening password you already know</h2><p>This tool can create a copy of a protected PDF when you provide its valid password. It may be useful when you want to work with a copy without entering the password each time you open the document.</p><ol><li>Select the protected PDF.</li><li>Enter its correct opening password.</li><li>Process the file and check that the downloaded copy opens as expected.</li></ol><p><strong>Limit:</strong> ÑAPPIX does not guess, recover or remove unknown passwords. Only use documents you are authorized to access.</p>"},"pdf-ocr":{"es":"<h2>Convierte texto de escaneos e imágenes en contenido seleccionable</h2><p>El reconocimiento óptico de caracteres (OCR) analiza imágenes de documentos para identificar letras y palabras. Puedes usarlo con imágenes JPG, PNG o WEBP de hasta 15 MB, o con PDF de hasta 10 páginas. Elige español, inglés o ambos idiomas cuando el documento combine los dos.</p><ol><li>Selecciona una imagen o un PDF escaneado y el idioma del contenido.</li><li>Pulsa Extraer texto y espera a que termine el reconocimiento.</li><li>Revisa el texto detectado, corrige posibles errores y cópialo o descárgalo como TXT.</li></ol><p><strong>Calidad del resultado:</strong> depende de la nitidez, resolución, contraste, orientación y calidad del escaneo. Revisa nombres, cifras y fechas antes de reutilizar el texto.</p>","en":"<h2>Turn text in scans and images into selectable content</h2><p>Optical character recognition (OCR) analyzes document images to identify letters and words. You can use JPG, PNG or WEBP images up to 15 MB, or PDFs up to 10 pages. Choose English, Spanish or both languages when a document contains both.</p><ol><li>Select an image or scanned PDF and choose the document language.</li><li>Select Extract text and wait for recognition to finish.</li><li>Review the detected text, correct possible errors, then copy it or download it as a TXT file.</li></ol><p><strong>Result quality:</strong> depends on scan sharpness, resolution, contrast, orientation and image quality. Check names, numbers and dates before reusing the text.</p>"},"pdf-rotate":{"es":"<h2>Corrige la orientación de todas las páginas</h2><p>La herramienta aplica un giro de 90, 180 o 270 grados al documento PDF completo. Es útil cuando las páginas se muestran de lado o al revés y necesitas una copia con orientación uniforme.</p><ol><li>Selecciona un archivo PDF de hasta 25 MB.</li><li>Elige el ángulo de rotación según la orientación que necesites corregir.</li><li>Procesa y abre el PDF descargado para comprobar que las páginas se lean correctamente.</li></ol><p><strong>Alcance:</strong> el giro se aplica a todas las páginas; no permite seleccionar páginas individuales. Si solo necesitas corregir una página, separa primero el documento.</p>","en":"<h2>Correct the orientation of every page</h2><p>The tool applies a 90, 180 or 270-degree rotation to the entire PDF document. It is useful when pages appear sideways or upside down and you need a copy with consistent orientation.</p><ol><li>Select a PDF file up to 25 MB.</li><li>Choose the rotation angle that corrects the page orientation.</li><li>Process the file and open the downloaded PDF to check that the pages are readable.</li></ol><p><strong>Scope:</strong> rotation applies to every page; individual page selection is not available. If you only need to correct one page, split the document first.</p>"},"pdf-word":{"es":"<h2>Convierte el texto del PDF a un documento DOCX</h2><p>La conversión puede facilitar la edición de documentos que contienen texto seleccionable. El resultado se guarda como DOCX para abrirlo en Word u otro procesador compatible. La distribución puede cambiar si el PDF contiene columnas, tablas, fuentes especiales o elementos complejos.</p><ol><li>Selecciona el PDF y pulsa Procesar archivo.</li><li>Descarga el documento DOCX generado.</li><li>Ábrelo en un procesador de texto y revisa párrafos, saltos de línea, tablas y caracteres antes de editarlo o compartirlo.</li></ol><p><strong>Si el PDF es un escaneo:</strong> primero utiliza OCR para reconocer el texto de las páginas. La extracción directa no convierte imágenes de texto en contenido editable.</p>","en":"<h2>Convert PDF text into a DOCX document</h2><p>Conversion can make documents with selectable text easier to edit. The result is saved as DOCX for Word or another compatible word processor. Layout may change when a PDF contains columns, tables, special fonts or complex elements.</p><ol><li>Select the PDF and choose Process file.</li><li>Download the generated DOCX document.</li><li>Open it in a word processor and review paragraphs, line breaks, tables and characters before editing or sharing.</li></ol><p><strong>If the PDF is a scan:</strong> use OCR first to recognize text on the pages. Direct text extraction does not turn text images into editable content.</p>"},"pdf-images":{"es":"<h2>Exporta las páginas de un PDF como imágenes</h2><p>La herramienta convierte las páginas del documento a JPG o PNG. Procesa PDF de hasta 25 MB y 30 páginas. Cuando hay varias páginas, las imágenes se reúnen en un archivo ZIP para facilitar su descarga; un documento de una sola página puede descargarse directamente como imagen.</p><ol><li>Selecciona el PDF y elige JPG o PNG como formato de salida.</li><li>Inicia la conversión y espera a que se preparen las imágenes.</li><li>Descarga el archivo generado y revisa que las páginas tengan la legibilidad necesaria.</li></ol><p><strong>Elección del formato:</strong> JPG suele ser práctico para páginas con fotografías; PNG puede conservar mejor los bordes definidos de texto y gráficos.</p>","en":"<h2>Export PDF pages as images</h2><p>This tool converts document pages to JPG or PNG. It processes PDFs up to 25 MB and 30 pages. When a document has multiple pages, the images are bundled in a ZIP file for convenient downloading; a single-page document may download directly as an image.</p><ol><li>Select the PDF and choose JPG or PNG as the output format.</li><li>Start the conversion and wait for the images to be prepared.</li><li>Download the generated file and check that the pages are readable enough for your purpose.</li></ol><p><strong>Choosing a format:</strong> JPG is often practical for pages with photographs; PNG can preserve crisp text and graphic edges.</p>"},"jpg-pdf":{"es":"<h2>Reúne varias imágenes JPG en un documento PDF</h2><p>La herramienta permite seleccionar hasta 10 imágenes JPG o JPEG, de un máximo de 15 MB cada una, y reunirlas en un solo PDF. Puede servir para crear un documento a partir de fotografías de recibos, páginas fotografiadas o imágenes que quieras enviar juntas.</p><ol><li>Selecciona una o varias imágenes JPG o JPEG.</li><li>Comprueba el orden en el que aparecen los archivos antes de procesar.</li><li>Genera el PDF y abre el resultado para verificar la secuencia y orientación de las páginas.</li></ol><p><strong>Compatibilidad:</strong> esta herramienta acepta JPG/JPEG; convierte PNG o WEBP a JPG antes de utilizarlos si necesitas incluirlos en el documento.</p>","en":"<h2>Combine JPG images into one PDF document</h2><p>This tool lets you select up to 10 JPG or JPEG images, each up to 15 MB, and combine them into a single PDF. It can help create a document from receipt photos, photographed pages or images you want to send together.</p><ol><li>Select one or more JPG or JPEG images.</li><li>Check the order of the files before processing.</li><li>Create the PDF and open the result to verify page sequence and orientation.</li></ol><p><strong>Compatibility:</strong> this tool accepts JPG/JPEG files. Convert PNG or WEBP to JPG first if you need to include them.</p>"},"pdf-edit":{"es":"<h2>Añade texto e imágenes sobre las páginas del documento</h2><p>El editor permite colocar textos e imágenes sobre el PDF, moverlos y ajustar su tamaño antes de generar una copia. Puede servir para añadir una nota, una etiqueta, un sello visual o un logotipo sin volver a crear el documento desde cero.</p><ol><li>Selecciona el PDF y abre la vista previa.</li><li>Agrega el texto o la imagen y colócalos en la página correspondiente.</li><li>Ajusta posición y tamaño, procesa el archivo y revisa la copia descargada.</li></ol><p><strong>Alcance:</strong> los elementos añadidos se superponen al documento. La herramienta no reescribe ni elimina el texto original que ya forma parte del PDF.</p>","en":"<h2>Add text and images over document pages</h2><p>The editor lets you place text and images over a PDF, move them and adjust their size before creating a copy. It can be useful for adding a note, label, visual stamp or logo without recreating the document from scratch.</p><ol><li>Select the PDF and open its preview.</li><li>Add text or an image and place it on the relevant page.</li><li>Adjust position and size, process the file and review the downloaded copy.</li></ol><p><strong>Scope:</strong> added elements are overlaid on the document. The tool does not rewrite or remove original text that is already part of the PDF.</p>"},"pdf-excel":{"es":"<h2>Extrae datos de un PDF a una hoja de cálculo</h2><p>La conversión intenta organizar el contenido tabular de un PDF en un archivo XLSX que puedes abrir con Excel u otra aplicación compatible. Los documentos digitales con texto seleccionable suelen ofrecer una mejor base que los escaneos; la distribución de filas y columnas puede requerir ajustes.</p><ol><li>Selecciona un PDF que contenga texto y tablas legibles.</li><li>Procesa el documento y descarga el archivo XLSX.</li><li>Abre la hoja de cálculo y revisa encabezados, columnas, cifras y celdas antes de usar los datos.</li></ol><p><strong>Si el documento está escaneado:</strong> aplica OCR primero. La conversión no garantiza reconstruir exactamente tablas complejas ni fórmulas del PDF original.</p>","en":"<h2>Extract data from a PDF into a spreadsheet</h2><p>The conversion attempts to organize tabular PDF content into an XLSX file that you can open in Excel or another compatible app. Digital documents with selectable text are usually a better starting point than scans; row and column layout may need adjustments.</p><ol><li>Select a PDF containing readable text and tables.</li><li>Process the document and download the XLSX file.</li><li>Open the spreadsheet and review headings, columns, figures and cells before using the data.</li></ol><p><strong>If the document is scanned:</strong> run OCR first. Conversion does not guarantee an exact reconstruction of complex tables or formulas from the original PDF.</p>"},"media-cut":{"es":"<h2>Selecciona el fragmento de video que quieres conservar</h2><p>La herramienta muestra una vista previa para que puedas reproducir el video y ubicar el tramo que necesitas. Ajusta los marcadores de inicio y final en la línea de tiempo; el resultado se genera como archivo MP4.</p><ol><li>Selecciona un video compatible y espera a que cargue la vista previa.</li><li>Reproduce el contenido y ajusta los marcadores de inicio y final.</li><li>Comprueba la duración seleccionada, procesa el archivo y reproduce el MP4 descargado.</li></ol><p><strong>Consejo:</strong> deja unos segundos de margen si no estás seguro del punto exacto de corte. La duración máxima de corte es de 3600 segundos.</p>","en":"<h2>Select the video segment you want to keep</h2><p>The tool displays a preview so you can play the video and locate the section you need. Adjust the start and end markers on the timeline; the result is generated as an MP4 file.</p><ol><li>Select a supported video and wait for the preview to load.</li><li>Play the content and adjust the start and end markers.</li><li>Check the selected duration, process the file and play the downloaded MP4.</li></ol><p><strong>Tip:</strong> leave a few seconds of margin if you are unsure about the exact cut point. The maximum trim duration is 3,600 seconds.</p>"},"media-audio":{"es":"<h2>Separa la pista de sonido de un archivo multimedia</h2><p>La herramienta extrae el audio de un video compatible y genera un archivo MP3. También puede procesar archivos de audio compatibles para crear una copia en MP3. Es útil cuando necesitas escuchar una grabación sin conservar la imagen o reutilizar una pista en otro proyecto.</p><ol><li>Selecciona un video con pista de audio o un archivo de audio compatible.</li><li>Inicia el proceso y espera a que termine la extracción.</li><li>Descarga el MP3 y comprueba que el sonido se reproduzca correctamente.</li></ol><p><strong>Importante:</strong> el resultado es una pista MP3; no conserva el video ni permite editar por separado fragmentos de audio dentro de esta herramienta.</p>","en":"<h2>Separate the audio track from a media file</h2><p>This tool extracts audio from a supported video and creates an MP3 file. It can also process compatible audio files to create an MP3 copy. It is useful when you need to listen to a recording without its video or reuse a soundtrack in another project.</p><ol><li>Select a video with an audio track or a supported audio file.</li><li>Start the process and wait for extraction to finish.</li><li>Download the MP3 and check that the sound plays correctly.</li></ol><p><strong>Important:</strong> the result is an MP3 audio track; it does not keep the video or let you edit separate audio segments in this tool.</p>"}};

res.send(`<!DOCTYPE html>
<html lang="${isEnglishPage ? "en" : "es"}">

<head>
<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-6809874345809793"
     crossorigin="anonymous"></script>
     
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" type="image/png" href="/favicon.png">

<meta name="google-site-verification" content="e76-GL-WwZdNeNp3KjC-Q9IgxNVP_lvLdqhBBVgR1Pw">

<meta name="theme-color" content="#6428d9">

<title>${currentPage ? (pageTitle || currentPage.title) : "ÑAPPIX | Herramientas online gratis para PDF, imágenes, audio y video"}</title>
<meta name="description" content="${currentPage ? (pageDescription || currentPage.description) : "Utiliza herramientas online gratis para unir y editar PDF, convertir y comprimir imágenes, crear códigos QR, comprimir ZIP y convertir audio y video con ÑAPPIX."}"><meta name="robots" content="index, follow">

<link rel="canonical" href="https://xn--appix-nta.com${req.path === "/" ? "/" : req.path}">
<link rel="alternate" hreflang="es" href="https://xn--appix-nta.com${isEnglishPage ? sourcePath : (currentPage ? sourcePath : "/")}">
<link rel="alternate" hreflang="en" href="https://xn--appix-nta.com${isEnglishPage ? req.path : (Object.entries(englishToolRoutes).find(([, spanishPath]) => spanishPath === sourcePath)?.[0] || "/en/")}">
<link rel="alternate" hreflang="x-default" href="https://xn--appix-nta.com/">

<meta property="og:type" content="website">
<meta property="og:locale" content="${isEnglishPage ? "en_US" : "es_CO"}">
<meta property="og:site_name" content="ÑAPPIX">
<meta property="og:title" content="${currentPage ? (pageTitle || currentPage.title) : "ÑAPPIX | Herramientas digitales gratis"}"><meta property="og:description" content="${currentPage ? (pageDescription || currentPage.description) : "Convierte, comprime y organiza archivos gratis y online con ÑAPPIX."}">
<meta property="og:url" content="https://xn--appix-nta.com${req.path === "/" ? "/" : req.path}">
<script async src="https://www.googletagmanager.com/gtag/js?id=G-LFMVQP9L33"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-LFMVQP9L33');
</script>
${currentPage && currentDefinition ? `
<script type="application/ld+json">
${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  "name": currentDefinition.title,
  "applicationCategory": "UtilitiesApplication",
  "operatingSystem": "Web",
  "url": `https://xn--appix-nta.com${req.path}`,
  "description": currentDefinition.description,
  "offers": {
    "@type": "Offer",
    "price": "0",
    "priceCurrency": "USD"
  },
  "publisher": {
    "@type": "Organization",
    "name": "ÑAPPIX",
    "url": "https://xn--appix-nta.com/"
  }
}, null, 2)}
</script>
` : ""}
<style>

@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700;800&display=swap');
:root{--purple:#7046e8;--dark:#4321a5;--turquoise:#087f78;--ink:#201b35;--muted:#625d73;--bg:#f7f6fb;--white:#fff;--border:#ebe8f4}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:'DM Sans',Arial,sans-serif}
header{background:#fff;border-bottom:1px solid var(--border);position:sticky;top:0;z-index:10}
.nav{max-width:1150px;margin:auto;padding:17px 22px;display:flex;align-items:center;justify-content:space-between}
.logo{font-size:27px;font-weight:800;letter-spacing:-1.5px;color:var(--purple)}
.logo span{color:var(--turquoise)}
/* Encabezado y navegación ÑAPPIX */
.logo,
.logo:hover,
.logo:focus,
nav a,
nav a:hover,
nav a:focus{
  text-decoration:none !important;
}

nav{
  display:flex;
  align-items:center;
  gap:8px;
  flex-wrap:wrap;
}

nav a{
  color:var(--ink);
  font-size:14px;
  font-weight:700;
  padding:10px 15px;
  border-radius:12px;
  transition:background .2s,color .2s;
}

nav a:hover{
  background:#f0ebff;
  color:var(--purple);
}

@media(max-width:760px){
  .nav{
    flex-direction:column;
    gap:15px;
  }

  nav{
    justify-content:center;
  }

  nav a{
    padding:9px 12px;
    font-size:13px;
  }
}
.nav small{color:var(--muted)}
main{max-width:1150px;margin:auto;padding:35px 22px 65px}
.hero{
  position:relative;
  overflow:hidden;
  padding:65px 25px 55px;
  margin:25px auto 30px;
  border:1px solid #e8e1fb;
  border-radius:28px;
  background:linear-gradient(135deg,#f4efff 0%,#ffffff 55%,#eafffc 100%);
  text-align:center;
}

.hero-content{
  max-width:850px;
  margin:0 auto;
}

.hero-tag{
  display:inline-block;
  padding:9px 15px;
  border-radius:999px;
  background:#fff;
  color:var(--purple);
  font-size:12px;
  font-weight:800;
  letter-spacing:.06em;
  border:1px solid #e7defb;
  margin-bottom:20px;
}

.hero h1{
  max-width:820px;
  margin:0 auto 18px;
  font-size:clamp(34px,5vw,58px);
  line-height:1.08;
  letter-spacing:-1.8px;
  color:var(--dark);
}

.hero h1 span{
  display:block;
  color:var(--purple);
}

.hero p{
  max-width:690px;
  margin:0 auto;
  color:var(--muted);
  font-size:16px;
  line-height:1.75;
}

.hero-benefits{
  display:flex;
  justify-content:center;
  flex-wrap:wrap;
  gap:12px;
  margin-top:25px;
}

.hero-benefits span{
  padding:9px 13px;
  background:rgba(255,255,255,.85);
  border:1px solid #e8e1fb;
  border-radius:999px;
  color:var(--ink);
  font-size:13px;
  font-weight:700;
}

@media(max-width:560px){
  .hero{
    padding:45px 18px 38px;
    margin:18px auto 24px;
    border-radius:22px;
  }

  .hero h1{
    font-size:36px;
    letter-spacing:-1px;
  }

  .hero p{
    font-size:14px;
  }

  .hero-benefits{
    gap:8px;
  }

  .hero-benefits span{
    font-size:12px;
  }
}

.search{
  position:relative;
  max-width:650px;
  margin:30px auto 40px;
}

.search input{
  width:100%;
  padding:19px 22px 19px 55px;
  border:1px solid #e5def5;
  border-radius:18px;
  font:inherit;
  font-size:15px;
  outline:none;
  background:#fff;
  color:var(--ink);
  box-shadow:0 6px 20px rgba(67,33,165,.06);
  transition:all .25s ease;
}

.search input::placeholder{
  color:#9992aa;
}

.search input:focus{
  border-color:var(--purple);
  box-shadow:0 0 0 4px #7046e81a,0 10px 25px rgba(67,33,165,.08);
}
.section{margin:30px 0}
.section h2{font-size:19px;margin:0 0 15px}
.tools{
  display:grid;
  grid-template-columns:repeat(3,minmax(0,1fr));
  gap:20px;
}

.tool{
  position:relative;
  overflow:hidden;
  background:linear-gradient(145deg,#ffffff,#faf8ff);
  border:1px solid #e9e2fa;
  border-radius:20px;
  padding:24px;
  text-align:left;
  cursor:pointer;
  transition:all .25s ease;
  min-height:155px;
  color:var(--ink);
  font:inherit;
  box-shadow:0 4px 14px rgba(67,33,165,.04);
}

.tool:hover{
  transform:translateY(-6px);
  border-color:#bcaafa;
  box-shadow:0 14px 30px rgba(67,33,165,.12);
  background:#fff;
}

.tool .emoji{
  display:flex;
  align-items:center;
  justify-content:center;
  width:52px;
  height:52px;
  border-radius:16px;
  background:#f0ebff;
  font-size:27px;
  margin-bottom:16px;
}

.tool strong{
  display:block;
  font-size:16px;
  font-weight:800;
  margin-bottom:8px;
  color:var(--dark);
}

.tool small{
  display:block;
  color:var(--muted);
  font-size:13px;
  line-height:1.6;
}

.tool:focus-visible{
  outline:3px solid var(--purple);
  outline-offset:4px;
}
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
.video-resize-panel{margin-top:18px;padding:16px;border:1px solid var(--border);border-radius:15px;background:#faf9ff}
.video-merge-panel{margin:18px 0;padding:18px;border:1px solid var(--border);border-radius:16px;background:#faf9ff}
.video-merge-drop{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:150px;padding:20px;border:2px dashed #b9a8ee;border-radius:14px;background:#fff;text-align:center;cursor:pointer;transition:.18s}
.video-merge-drop.is-over{border-color:var(--purple);background:#f0ebff;transform:scale(1.005)}
.video-merge-drop-icon{font-size:32px}
.video-merge-drop strong{font-size:15px;color:var(--dark)}
.video-merge-drop span{font-size:12px;color:var(--muted)}
.video-merge-add{margin-top:12px;border:1px solid #d8cff4;background:#f1edfc;color:var(--dark);padding:10px 14px;border-radius:10px;font:inherit;font-weight:700;cursor:pointer}
.video-merge-list{display:grid;gap:10px;margin-top:16px}
.video-merge-item{display:grid;grid-template-columns:28px 92px minmax(0,1fr) 38px;align-items:center;gap:12px;padding:10px;background:#fff;border:1px solid var(--border);border-radius:12px;cursor:grab}
.video-merge-item.is-dragging{opacity:.45;border-color:var(--purple)}
.video-merge-handle{font-size:20px;color:#8b80a7;text-align:center;cursor:grab;user-select:none}
.video-merge-thumb{width:92px;height:62px;object-fit:cover;background:#211d2d;border-radius:8px}
.video-merge-name{font-size:12px;font-weight:700;overflow-wrap:anywhere}
.video-merge-size{font-size:11px;color:var(--muted);margin-top:4px}
.video-merge-remove{width:34px;height:34px;border:0;border-radius:9px;background:#fff0f0;color:#a32323;font-size:19px;cursor:pointer}
.video-merge-count{margin:12px 0 0;font-size:12px;color:var(--muted)}
.video-merge-order-help{font-size:12px;line-height:1.5;color:var(--muted);margin:12px 0 0}
.video-merge-source{display:none!important}
@media(max-width:480px){.video-merge-item{grid-template-columns:22px 72px minmax(0,1fr) 34px;gap:8px;padding:8px}.video-merge-thumb{width:72px;height:54px}}

.video-resize-preview{display:flex;justify-content:center;align-items:center;min-height:220px;padding:14px;background:#211d2d;border-radius:12px;overflow:hidden}
.video-resize-frame{width:min(100%,420px);aspect-ratio:9/16;display:flex;align-items:center;justify-content:center;background:#080808;overflow:hidden;border:1px solid #ffffff33;border-radius:8px;transition:aspect-ratio .2s}
.video-resize-frame video{width:100%;height:100%;object-fit:contain;background:#080808}
.video-resize-frame.is-crop video{object-fit:cover}
.video-resize-meta{font-size:13px;color:var(--muted);line-height:1.6;margin:10px 0 0}
.video-resize-placeholder{color:#d8d2e8;text-align:center;font-size:13px}
.video-resize-tip{font-size:12px;color:var(--muted);line-height:1.6;margin:10px 0 0}
.resize-helper{margin-top:16px;padding:15px;border:1px solid var(--border);border-radius:12px;background:#faf9ff}\n.resize-preset-label{display:block;font-size:14px;font-weight:700;color:var(--dark);margin-bottom:8px}\n.resize-preset{width:100%;padding:13px;border:1px solid var(--border);border-radius:10px;font:inherit;background:white}\n.resize-helper .resize-help{margin:10px 0}
.resize-help,.resize-original,.resize-ratio-note{font-size:13px;line-height:1.6;color:var(--muted)}
.resize-original{font-weight:700;color:var(--dark);margin:10px 0 4px}
.resize-ratio-note{margin:0;color:var(--dark);font-weight:600}
.resize-editor{margin-top:16px;padding:16px;border:1px solid var(--border);border-radius:14px;background:#faf9ff}
.resize-preset-label,.resize-zoom-label{display:block;font-size:14px;font-weight:700;color:var(--dark);margin:10px 0 8px}
.resize-preset{width:100%;padding:13px;border:1px solid var(--border);border-radius:10px;font:inherit;background:white}
.resize-original,.resize-help{font-size:13px;line-height:1.6;color:var(--muted)}
.resize-original{font-weight:700;color:var(--dark);margin:12px 0}
.resize-crop-wrap{display:flex;justify-content:center;align-items:center;overflow:hidden;background:#eee;border-radius:10px;padding:10px;min-height:40px}
.resize-crop-canvas{display:block;width:auto;max-width:100%;max-height:480px;height:auto;object-fit:contain;touch-action:none;cursor:grab;background:#fff}
.resize-crop-canvas:active{cursor:grabbing}
.resize-zoom{width:100%;accent-color:var(--purple)}
.resize-custom{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}
.resize-custom label{font-size:12px;font-weight:700;color:var(--dark)}
.resize-custom input{width:100%;padding:11px;border:1px solid var(--border);border-radius:9px;font:inherit}
.bg-remove-panel{margin-top:20px;padding:18px;border:1px solid var(--border);border-radius:14px;background:#fbfaff}
.bg-remove-note,.bg-remove-status{font-size:13px;line-height:1.6;color:var(--muted)}
.bg-remove-status{font-weight:700;color:var(--dark)}
.bg-remove-preview{margin-top:14px;min-height:30px;display:flex;justify-content:center;align-items:center;border-radius:10px;background-color:#fff;background-image:linear-gradient(45deg,#eee 25%,transparent 25%),linear-gradient(-45deg,#eee 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#eee 75%),linear-gradient(-45deg,transparent 75%,#eee 75%);background-size:20px 20px;background-position:0 0,0 10px,10px -10px,-10px 0}
.bg-remove-canvas{display:block;max-width:100%;height:auto;border-radius:8px}

.seo-content{
  margin:32px 0;
  padding:26px;
  background:#fff;
  border:1px solid var(--border);
  border-radius:18px;
  line-height:1.75;
}
.seo-content h1,.seo-content h2{color:var(--dark);line-height:1.3}
.seo-content h1{font-size:clamp(23px,3vw,30px);margin:0 0 16px}
.seo-content h2{font-size:19px;margin:26px 0 10px}
.seo-content p,.seo-content li{color:var(--muted);font-size:14px}
.seo-content li{margin:8px 0}

/* Footer oficial de ÑAPPIX */
.site-footer{
  margin-top:56px;
  padding:42px 20px 24px;
  color:#e9e3ff;
  background:linear-gradient(135deg,#24134f 0%,#4321a5 58%,#30206f 100%);
}
.footer-inner{max-width:1100px;margin:0 auto;text-align:center}
.footer-brand{display:inline-flex;align-items:center;gap:3px;color:#fff;text-decoration:none;font-size:34px;font-weight:800;letter-spacing:-2px}
.footer-brand span{color:#45dfd0}
.footer-tagline{margin:9px 0 22px;color:#d8cff7;font-size:14px;line-height:1.6}
.footer-social{display:flex;justify-content:center;gap:12px;flex-wrap:wrap;margin:0 auto 25px}
.footer-social a{display:inline-flex;align-items:center;gap:9px;padding:10px 16px;border:1px solid #ffffff45;border-radius:999px;color:#fff;text-decoration:none;font-size:13px;font-weight:700;transition:background .2s,border-color .2s,transform .2s}
.footer-social a:hover{background:#ffffff1c;border-color:#ffffffa8;transform:translateY(-2px)}
.footer-social svg{width:18px;height:18px;fill:currentColor;flex:0 0 auto}
.footer-domain{display:inline-block;margin:0 0 18px;color:#fff;text-decoration:none;font-size:15px;font-weight:700;letter-spacing:.3px}
.footer-domain:hover{text-decoration:underline}
.footer-bottom{padding-top:18px;border-top:1px solid #ffffff30;color:#c9bee9;font-size:11px;line-height:1.7}
@media(max-width:560px){.site-footer{margin-top:38px;padding:34px 16px 20px}.footer-brand{font-size:30px}.footer-social{gap:9px}.footer-social a{padding:9px 13px}}

.related-tools{padding-left:22px}
.related-tools a{color:var(--purple);font-weight:700;text-decoration:none}
.related-tools a:hover{text-decoration:underline}
.related-tools p{margin:4px 0 14px}

.faq{
display:grid;
gap:12px;
margin-top:18px;
}

.faq details{
background:white;
border:1px solid var(--border);
border-radius:12px;
padding:16px 18px;
transition:all .2s ease;
}

.faq details[open]{
border-color:#8b78d6;
background:#faf9ff;
}

.faq summary{
cursor:pointer;
font-weight:600;
font-size:14px;
color:var(--text);
list-style:none;
display:flex;
align-items:center;
justify-content:space-between;
gap:12px;
}

.faq summary::-webkit-details-marker{
display:none;
}

.faq summary::after{
content:"+";
font-size:22px;
color:#8066c5;
font-weight:400;
}

.faq details[open] summary::after{
content:"−";
}

.faq p{
font-size:13px;
line-height:1.7;
color:var(--muted);
margin:12px 0 0;
}

footer{
  text-align:center;
  padding:28px 20px;
  color:var(--muted);
  font-size:13px;
  border-top:1px solid var(--border);
  background:white;
}

@media(max-width:850px){
  .tools{
    grid-template-columns:repeat(2,minmax(0,1fr));
    gap:16px;
  }
}

@media(max-width:560px){
  .tools{
    grid-template-columns:1fr;
    gap:14px;
  }

  .tool{
    min-height:130px;
    padding:20px;
  }

  .tool .emoji{
    width:46px;
    height:46px;
    font-size:24px;
    margin-bottom:12px;
  }

  .tool strong{
    font-size:15px;
  }

  .tool small{
    font-size:13px;
  }

  .hero{
    padding-top:20px;
  }

  main{
    padding:22px 15px 45px;
  }

  .workspace{
    padding:18px;
  }

  .nav{
    padding:14px 16px;
  }
}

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

.pdf-preview {
  margin-top: 20px;
  padding: 16px;
  border: 1px solid #e5e1f2;
  border-radius: 14px;
  background: #faf9ff;
}

.pdf-preview h3 {
  margin: 0 0 14px;
  font-size: 16px;
  color: #4321a5;
}

.pdf-file-preview {
  margin-bottom: 22px;
}

.pdf-file-preview h4 {
  margin: 0 0 12px;
  font-size: 14px;
  color: #333;
  overflow-wrap: anywhere;
}

.pdf-pages {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 14px;
}

.pdf-page {
  padding: 8px;
  border: 2px solid #e5e1f2;
  border-radius: 10px;
  background: white;
  cursor: pointer;
  text-align: center;
}

.pdf-page canvas {
  display: block;
  width: 100%;
  height: auto;
  margin-bottom: 8px;
  box-shadow: 0 2px 7px #00000018;
}

.pdf-page span {
  font-size: 12px;
  color: #555;
}

.pdf-page.selected {
  border-color: #7046e8;
  background: #eee9ff;
  box-shadow: 0 0 0 2px #7046e833;
}

.pdf-page[role="button"] {
  user-select: none;
}

.pdf-page[role="button"]:focus-visible {
  outline: 3px solid #23c9bb;
  outline-offset: 3px;
}

.pdf-page.selected::after {
  content: "✓ Se eliminará";
  display: block;
  margin-top: 6px;
  color: #4321a5;
  font-size: 11px;
  font-weight: 700;
}

.pdf-page.selected span {
  color: #4321a5;
  font-weight: 700;
}

.pdf-preview-status {
  margin: 10px 0;
  font-size: 13px;
  color: #666;
}



.video-timeline-wrap{margin:20px 0 14px;padding:14px 12px 10px;background:#f3f0fb;border:1px solid #e5e1f2;border-radius:13px}
.video-timeline-labels{display:flex;justify-content:space-between;gap:12px;margin-bottom:12px;color:#655b7c;font-size:11px;font-weight:800;letter-spacing:.04em}
.video-timeline-labels b{display:block;margin-top:3px;color:#4321a5;font-size:14px;letter-spacing:0}
.video-timeline{position:relative;height:54px;border-radius:9px;background:linear-gradient(180deg,#e3def0,#f8f6fc);overflow:visible;touch-action:pan-y}
.video-timeline-ruler{position:absolute;inset:0;display:flex;justify-content:space-between;pointer-events:none}
.video-timeline-ruler i{height:100%;width:1px;background:#c9c0dc;opacity:.8}
.video-timeline-selection{position:absolute;top:0;bottom:0;left:0;width:100%;background:#7046e833;border-top:2px solid #7046e8;border-bottom:2px solid #7046e8;pointer-events:none}
.video-timeline input[type=range]{position:absolute;inset:0;width:100%;height:54px;margin:0;padding:0;background:transparent;appearance:none;-webkit-appearance:none;pointer-events:none;outline:none}
.video-timeline input[type=range]::-webkit-slider-runnable-track{height:54px;background:transparent}
.video-timeline input[type=range]::-moz-range-track{height:54px;background:transparent}
.video-timeline input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:18px;height:54px;border:3px solid white;border-radius:7px;background:#7046e8;box-shadow:0 1px 5px #24134b55;cursor:ew-resize;pointer-events:auto}
.video-timeline input[type=range]::-moz-range-thumb{width:12px;height:48px;border:3px solid white;border-radius:7px;background:#7046e8;box-shadow:0 1px 5px #24134b55;cursor:ew-resize;pointer-events:auto}
.video-timeline input:disabled{opacity:.45}
.video-timeline-hint{margin:10px 0 0;color:#6d6680;font-size:12px}

.media-trim{margin-top:20px;padding:18px;border:1px solid #e5e1f2;border-radius:15px;background:#faf9ff}
.media-trim h3{margin:0 0 8px;color:#4321a5;font-size:17px}
.media-trim-help{margin:0 0 14px;color:#666;font-size:13px;line-height:1.5}
.media-trim-player{display:block;width:100%;max-height:360px;border-radius:11px;background:#171321;margin:12px 0}
.audio-wave-wrap{margin:20px 0 14px;padding:14px 12px 10px;background:#f3f0fb;border:1px solid #e5e1f2;border-radius:13px}
.audio-wave-timeline{position:relative;height:110px;border-radius:9px;background:#f0ecfb;overflow:hidden;touch-action:pan-y}
.media-trim-wave{position:absolute;inset:0;display:block;width:100%;height:110px;margin:0;background:transparent;border-radius:9px;pointer-events:none}
.audio-wave-selection{position:absolute;top:0;bottom:0;left:0;width:100%;background:#7046e822;border-top:2px solid #7046e8;border-bottom:2px solid #7046e8;pointer-events:none}
.audio-wave-timeline input[type=range]{position:absolute;inset:0;width:100%;height:110px;margin:0;padding:0;background:transparent;appearance:none;-webkit-appearance:none;pointer-events:none;outline:none}
.audio-wave-timeline input[type=range]::-webkit-slider-runnable-track{height:110px;background:transparent}
.audio-wave-timeline input[type=range]::-moz-range-track{height:110px;background:transparent}
.audio-wave-timeline input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:16px;height:110px;border:3px solid white;border-radius:7px;background:#7046e8;box-shadow:0 1px 5px #24134b55;cursor:ew-resize;pointer-events:auto}
.audio-wave-timeline input[type=range]::-moz-range-thumb{width:12px;height:104px;border:3px solid white;border-radius:7px;background:#7046e8;box-shadow:0 1px 5px #24134b55;cursor:ew-resize;pointer-events:auto}
.audio-wave-timeline input:disabled{opacity:.45}
.percentage-calculator{display:grid;gap:14px;max-width:680px;margin:12px 0 20px;padding:20px;background:#fff;border:1px solid var(--border);border-radius:16px}
.percentage-calculator label{display:block;margin-bottom:7px;font-size:14px;font-weight:700;color:var(--ink)}
.percentage-calculator select,.percentage-calculator input{width:100%;min-height:46px;padding:11px 12px;border:1px solid var(--border);border-radius:10px;background:#fff;color:var(--ink);font:inherit}
.percentage-inputs{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.percentage-result{padding:18px;border-radius:12px;background:#f1edff;border:1px solid #ded5ff}
.percentage-result[hidden]{display:none}
.percentage-result span{display:block;color:var(--muted);font-size:13px;font-weight:700}
.percentage-result strong{display:block;margin-top:5px;color:var(--dark);font-size:clamp(25px,5vw,36px);overflow-wrap:anywhere}
.percentage-result p{margin:8px 0 0;color:var(--muted);font-size:13px}
@media(max-width:520px){.percentage-inputs{grid-template-columns:1fr}}
.media-trim-times{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;color:#55428c;font-size:13px;font-weight:700}
.media-trim-status{font-size:12px;color:#666;margin-top:10px}
@media(max-width:520px){.media-trim{padding:13px}.media-trim-player{max-height:240px}}

</style>
</head>
<body>

<header>
  <div class="nav">
    <a href="${isEnglishPage ? "/en/" : "/"}" class="logo">ÑAPP<span>IX</span></a>

    <nav>
      ${isEnglishPage ? '<a href="/en/">Home</a><a href="/en/convert-images">Images</a><a href="/en/merge-pdf">Merge PDF</a><a href="/en/blog.html">Blog</a><a href="/en/nosotros.html">About us</a><a href="/en/contacto.html">Contact</a><a href="/en/privacidad.html">Privacy</a><a href="/">Español</a>' : '<a href="/">Inicio</a><a href="/convertir-imagenes">Imágenes</a><a href="/unir-pdf">Unir PDF</a><a href="/blog.html">Blog</a><a href="/nosotros.html">Nosotros</a><a href="/contacto.html">Contacto</a><a href="/privacidad.html">Privacidad</a><a href="/en/">English</a>'}
    </nav>
  </div>
</header>

<main>
<section class="hero">
  <div class="hero-content">
    <span class="hero-tag">${isEnglishPage ? "FREE ONLINE DIGITAL TOOLS" : "HERRAMIENTAS DIGITALES GRATIS"}</span>
    <h1>${isEnglishPage ? (currentPage ? (pageTitle || currentPage.title).replace(/\s*\|\s*ÑAPPIX$/, "") : "Free online tools to convert and organize your files") : "Herramientas online gratis para convertir y comprimir archivos"}</h1>
    <p>${isEnglishPage ? (currentPage ? (pageDescription || "Use this free online tool with ÑAPPIX.") : "Convert images, compress files, edit PDF documents, create QR codes and work with audio and video — right from your browser.") : "Convierte imágenes, comprime fotografías, une y divide archivos PDF, crea códigos QR y transforma audio y vídeo gratis desde tu navegador, sin instalar programas ni registrarte."}</p>
    <div class="hero-benefits">
      <span>✓ ${isEnglishPage ? "Free to use" : "Gratis y online"}</span>
      <span>✓ ${isEnglishPage ? "Easy to use" : "Fácil de usar"}</span>
      <span>✓ ${isEnglishPage ? "No installation required" : "Sin instalar programas"}</span>
    </div>
  </div>
</section>

<div class="search" ${currentPage ? 'style="display:none"' : ""}><input id="search" type="search" placeholder="¿Qué herramienta estás buscando?"></div>

<!-- ESPACIO RESERVADO PARA PUBLICIDAD -->
<div class="ad-container" ${currentPage ? 'style="display:none"' : ""}>
  <span>Espacio publicitario</span>
  <div class="ad-placeholder">
    Aquí se mostrarán anuncios próximamente
  </div>
</div>

<section id="catalog" ${currentPage ? 'style="display:none"' : ""}>

<div class="section">
  <h2>📄 Herramientas PDF</h2>
  <div class="tools">
    <button class="tool" data-tool="pdf-merge">
      <div class="emoji">📚</div>
      <strong>Unir PDF</strong>
      <small>Une varios archivos PDF en un solo documento gratis y online.</small>
    </button>

    <button class="tool" data-tool="pdf-split">
      <div class="emoji">✂️</div>
      <strong>Dividir PDF</strong>
      <small>Divide un PDF y extrae las páginas o el rango que necesitas.</small>
    </button>

    <button class="tool" data-tool="pdf-delete">
      <div class="emoji">🗑️</div>
      <strong>Eliminar páginas PDF</strong>
      <small>Elimina páginas y reorganiza el orden del PDF arrastrando sus miniaturas.</small>
    </button>

    <button class="tool" data-tool="pdf-blank">
      <div class="emoji">🧹</div>
      <strong>Quitar páginas en blanco</strong>
      <small>Detecta posibles páginas vacías, revísalas y elimínalas de tu PDF.</small>
    </button>

    <button class="tool" data-tool="pdf-unlock">
      <div class="emoji">🔓</div>
      <strong>Desbloquear PDF</strong>
      <small>Quita la contraseña de apertura de un PDF utilizando la contraseña que conoces.</small>
    </button>

    <button class="tool" data-tool="pdf-ocr">
      <div class="emoji">🔎</div>
      <strong>OCR: Extraer texto de PDF e imágenes</strong>
      <small>Reconoce texto de documentos escaneados e imágenes y permite copiarlo o descargarlo.</small>
    </button>

    <button class="tool" data-tool="pdf-rotate">
      <div class="emoji">🔃</div>
      <strong>Rotar PDF</strong>
      <small>Rota páginas de un archivo PDF para corregir su orientación.</small>
    </button>

    <button class="tool" data-tool="pdf-word">
      <div class="emoji">📝</div>
      <strong>PDF a Word</strong>
      <small>Convierte documentos PDF a Word editable conservando su estructura y elementos.</small>
    </button>

    <button class="tool" data-tool="pdf-images">
      <div class="emoji">🖼️</div>
      <strong>PDF a JPG / PNG</strong>
      <small>Convierte páginas de PDF a imágenes JPG o PNG fácilmente.</small>
    </button>

    <button class="tool" data-tool="pdf-compress">
      <div class="emoji">🗜️</div>
      <strong>Comprimir PDF</strong>
      <small>Reduce el tamaño de tus archivos PDF gratis y online.</small>
    </button>

    <button class="tool" data-tool="jpg-pdf">
      <div class="emoji">📸</div>
      <strong>JPG a PDF</strong>
      <small>Convierte varias imágenes JPG en un solo archivo PDF gratis y online.</small>
    </button>

    <button class="tool" data-tool="pdf-sign"><div class="emoji">✍️</div><strong>Firmar PDF</strong><small>Añade firmas, iniciales, fechas, textos y logos a tus documentos PDF.</small></button>

    <button class="tool" data-tool="pdf-protect">
      <div class="emoji">🔒</div>
      <strong>Proteger PDF</strong>
      <small>Protege tus documentos PDF con contraseña.</small>
    </button>
    <button class="tool" data-tool="pdf-excel"><div class="emoji">📊</div><strong>PDF a Excel</strong><small>Extrae contenido de un PDF y organízalo en una hoja de cálculo Excel.</small></button>
    <button class="tool" data-tool="pdf-edit"><div class="emoji">🖊️</div><strong>Editar PDF</strong><small>Añade textos e imágenes sobre las páginas de tu PDF.</small></button>
  </div>
</div>

<div class="section">
  <h2>🖼️ Herramientas de imágenes</h2>
  <div class="tools">
    <button class="tool" data-tool="remove-bg">
      <div class="emoji">✂️</div>
      <strong>Quitar fondo de imagen</strong>
      <small>Elimina el fondo de tus fotos y descarga una imagen PNG transparente.</small>
    </button>

    <button class="tool" data-tool="image-convert">
      <div class="emoji">🔄</div>
      <strong>Convertir imágenes</strong>
      <small>Convierte imágenes JPG, PNG y WEBP gratis online a otros formatos.</small>
    </button>

    <button class="tool" data-tool="image-compress">
      <div class="emoji">📉</div>
      <strong>Comprimir imágenes</strong>
      <small>Comprime imágenes JPG y PNG para reducir su peso y facilitar su envío.</small>
    </button>

    <button class="tool" data-tool="image-resize">
      <div class="emoji">📐</div>
      <strong>Cambiar tamaño</strong>
      <small>Recorta fotos 3x4, 4x4, pasaporte y redes sociales con medidas listas para usar.</small>
    </button>
    <button class="tool" data-tool="image-crop">
      <div class="emoji">✂️</div>
      <strong>Recortar imágenes</strong>
      <small>Adapta tus fotos a formatos cuadrados, verticales y horizontales.</small>
    </button>
    <button class="tool" data-tool="image-transform">
      <div class="emoji">🔄</div>
      <strong>Girar y voltear imágenes</strong>
      <small>Corrige la orientación de tus fotografías en unos segundos.</small>
    </button>
  </div>
</div>

<div class="section">
  <h2>🎬 Herramientas de audio y video</h2>
  <div class="tools">
    <button class="tool" data-tool="audio-convert">
      <div class="emoji">🎧</div>
      <strong>Convertir audio</strong>
      <small>Convierte MP3, WAV, OGG, AAC, M4A y FLAC gratis online. Cambia el formato de tus archivos de sonido fácilmente.</small>
    </button>

    <button class="tool" data-tool="media-convert">
      <div class="emoji">🔄</div>
      <strong>Convertir audio y video</strong>
      <small>Convierte archivos de audio y video entre formatos MP4, WEBM, MP3, WAV y OGG gratis online.</small>
    </button>

    <button class="tool" data-tool="media-cut">
      <div class="emoji">🎞️</div>
      <strong>Recortar video</strong>
      <small>Recorta videos y extrae fácilmente el fragmento que necesitas.</small>
    </button>

    <button class="tool" data-tool="media-audio">
      <div class="emoji">🎵</div>
      <strong>Extraer audio</strong>
      <small>Extrae el audio de tus videos y obtén archivos de sonido para guardar o compartir.</small>
    </button>

    <button class="tool" data-tool="audio-cut">
      <div class="emoji">✂️</div>
      <strong>Cortar audio</strong>
      <small>Corta archivos de audio y guarda el fragmento seleccionado en formato MP3.</small>
    </button>

    <button class="tool" data-tool="audio-compress">
      <div class="emoji">📉</div>
      <strong>Comprimir audio</strong>
      <small>Comprime archivos de audio para reducir su tamaño y facilitar su almacenamiento.</small>
    </button>

    <button class="tool" data-tool="video-compress">
      <div class="emoji">📦</div>
      <strong>Comprimir video</strong>
      <small>Comprime videos MP4 para reducir su peso y ahorrar espacio de almacenamiento.</small>
    </button>

    <button class="tool" data-tool="video-resize">
      <div class="emoji">📐</div>
      <strong>Redimensionar video</strong>
      <small>Adapta tus videos a formatos verticales, cuadrados y horizontales para redes sociales, gratis.</small>
    </button>

    <button class="tool" data-tool="video-merge">
      <div class="emoji">🎬</div>
      <strong>Unir videos</strong>
      <small>Combina de 2 a 5 clips en un solo video MP4, gratis y online.</small>
    </button>
  </div>
</div>

<div class="section">
  <h2>🧰 Herramientas adicionales</h2>
  <div class="tools">
    <button class="tool" data-tool="qr">
      <div class="emoji">🔳</div>
      <strong>Crear código QR</strong>
      <small>Crea códigos QR gratis online para enlaces, textos y compartir información fácilmente.</small>
    </button>

    <button class="tool" data-tool="zip">
      <div class="emoji">🗜️</div>
      <strong>Comprimir archivos ZIP</strong>
      <small>Comprime varios archivos en un archivo ZIP para almacenarlos y compartirlos fácilmente.</small>
    </button>
    <button class="tool" data-tool="percentage-calculator">
      <div class="emoji">％</div>
      <strong>Calculadora de porcentajes</strong>
      <small>Calcula porcentajes, descuentos, aumentos y disminuciones de forma rápida y gratuita.</small>
    </button>
    <button class="tool" data-tool="word-counter"><div class="emoji">📝</div><strong>Contador de palabras y caracteres</strong><small>Cuenta palabras, caracteres, frases y párrafos al instante.</small></button>
    <button class="tool" data-tool="password-generator"><div class="emoji">🔐</div><strong>Generador de contraseñas</strong><small>Crea contraseñas aleatorias con letras, números y símbolos.</small></button>
    <button class="tool" data-tool="unit-converter"><div class="emoji">📏</div><strong>Conversor de unidades</strong><small>Convierte medidas de longitud, peso y temperatura.</small></button>
    <button class="tool" data-tool="text-compare"><div class="emoji">📝</div><strong>Comparar textos</strong><small>Encuentra diferencias entre dos textos.</small></button>
    <button class="tool" data-tool="invoice-generator"><div class="emoji">🧾</div><strong>Generador de facturas PDF</strong><small>Prepara facturas con conceptos, cantidades e importes y guárdalas como PDF.</small></button>
  </div>
</div>
<div class="empty" id="empty">No encontramos herramientas con esa búsqueda.</div>
</section>

<section class="workspace${currentPage ? " active" : ""}" id="workspace">
<button class="back" id="back">${isEnglishPage ? "← Back to all tools" : "← Volver a las herramientas"}</button>
<h2 id="toolTitle"></h2>
<p class="description" id="toolDescription"></p>
<form id="toolForm">
<div id="fields"></div>
<button class="primary" id="submit" type="submit">${isEnglishPage ? "Process file" : "Procesar archivo"}</button>
<div class="message" id="message"></div>
</form>
</section>

${currentPage && currentDefinition ? `
<section class="section seo-content">
  <h2>${(isEnglishPage ? (pageTitle || currentPage.title) : currentPage.title).replace(/\s*\|\s*ÑAPPIX$/, "")}</h2>
  <p>${currentDefinition.description}</p>

  <h2>${isEnglishPage ? "What is this tool for?" : "¿Para qué sirve esta herramienta?"}</h2>
  <p>${isEnglishPage ? currentDefinition.description + " Use it directly in ÑAPPIX without installing software. Choose a file or enter the requested information, then follow the on-screen instructions." : currentDefinition.description + " Puedes utilizarla directamente desde ÑAPPIX, sin instalar un programa. Selecciona el archivo o introduce los datos solicitados en el formulario y sigue las indicaciones que aparecen en pantalla."}</p>

  <h2>${isEnglishPage ? "How to use " + (pageTitle || currentPage.title).replace(/\s*\|\s*ÑAPPIX$/, "") + "?" : "¿Cómo utilizar " + currentPage.title.replace(/\s*\|\s*ÑAPPIX$/, "") + "?"}</h2>
  <ol>
    <li>${isEnglishPage ? "Choose a supported file or fill in the required fields." : "Selecciona el archivo compatible o completa los campos solicitados."}</li>
    <li>${isEnglishPage ? "Review the available options before starting." : "Revisa las opciones disponibles antes de iniciar el proceso."}</li>
    <li>${isEnglishPage ? "Select the button to process the file and wait for completion." : "Pulsa el botón para procesar el archivo y espera a que termine."}</li>
    <li>${isEnglishPage ? "Download the result and open it to check that it is correct." : "Descarga el resultado y ábrelo para comprobar que sea correcto."}</li>
  </ol>

  ${toolSeoGuides[currentPage.tool] ? toolSeoGuides[currentPage.tool][isEnglishPage ? "en" : "es"] : ""}

  ${currentPage.tool === "pdf-merge" ? `
    <h2>${isEnglishPage ? "Build a custom PDF from multiple documents" : "Crea un PDF personalizado a partir de varios documentos"}</h2>
    <p>${isEnglishPage ? "The merge tool combines the pages of the PDF files you select into one new document. It is useful when you need to bring together a contract and its attachments, collect class notes, or organize several related reports before sharing them. You can select between 2 and 10 PDF files, with a maximum of 25 MB per file." : "La herramienta de unión reúne en un solo documento las páginas de los archivos PDF que selecciones. Puede servirte para juntar un contrato con sus anexos, reunir apuntes de clase u organizar varios informes relacionados antes de compartirlos. Puedes seleccionar entre 2 y 10 archivos PDF, con un máximo de 25 MB por archivo."}</p>
    <h2>${isEnglishPage ? "Reorder individual pages before merging" : "Organiza las páginas antes de unir los documentos"}</h2>
    <p>${isEnglishPage ? "After selecting the files, ÑAPPIX displays page thumbnails in a preview. Drag a page to change its position. You can move pages across the selected documents, so the final PDF does not have to follow the original file-by-file order. Review the sequence from beginning to end before processing." : "Después de seleccionar los archivos, ÑAPPIX muestra miniaturas de sus páginas. Arrastra una miniatura para cambiar su posición. Puedes mover páginas entre los distintos documentos seleccionados, así que el PDF final no tiene que conservar el orden original de cada archivo. Revisa la secuencia completa antes de procesar."}</p>
    <h2>${isEnglishPage ? "Steps to merge PDF files" : "Pasos para unir archivos PDF"}</h2>
    <ol>
      <li>${isEnglishPage ? "Select at least two and no more than ten PDF files. Each file can be up to 25 MB." : "Selecciona como mínimo dos y como máximo diez archivos PDF. Cada archivo puede pesar hasta 25 MB."}</li>
      <li>${isEnglishPage ? "Wait for the page thumbnails to appear in the preview." : "Espera a que aparezcan las miniaturas de las páginas en la vista previa."}</li>
      <li>${isEnglishPage ? "Drag the thumbnails into the exact order you want in the new document." : "Arrastra las miniaturas hasta dejarlas en el orden que deseas para el nuevo documento."}</li>
      <li>${isEnglishPage ? "Select Process file and open the downloaded PDF to verify its page order and content." : "Pulsa Procesar archivo y abre el PDF descargado para comprobar el orden y el contenido de las páginas."}</li>
    </ol>
    <h2>${isEnglishPage ? "Before you merge" : "Antes de unir los PDF"}</h2>
    <ul>
      <li>${isEnglishPage ? "Make sure each PDF opens correctly and is not damaged or encrypted with an opening password." : "Comprueba que cada PDF se abra correctamente y que no esté dañado ni cifrado con una contraseña de apertura."}</li>
      <li>${isEnglishPage ? "Use clear file names to identify documents while selecting them." : "Utiliza nombres de archivo claros para identificar los documentos al seleccionarlos."}</li>
      <li>${isEnglishPage ? "Remember that this tool combines pages; it does not remove unwanted pages. Use the PDF page removal tool first if needed." : "Recuerda que esta herramienta combina páginas, pero no elimina las que no necesitas. Si hace falta, utiliza primero la herramienta para eliminar páginas de PDF."}</li>
      <li>${isEnglishPage ? "Keep the original documents until you have checked the merged copy." : "Conserva los documentos originales hasta comprobar que la copia unida quedó como esperabas."}</li>
    </ul>
  ` : ""}
  
  ${currentPage.tool === "pdf-split" ? `
    <h2>${isEnglishPage ? "Extract a page or a continuous page range" : "Extrae una página o un rango continuo de páginas"}</h2>
    <p>${isEnglishPage ? "The PDF splitter creates a new document from the page interval you enter. For example, entering 8 as the start and 12 as the end creates a PDF containing pages 8, 9, 10, 11 and 12. To extract only page 8, enter 8 in both fields. The original PDF is not overwritten." : "El divisor de PDF crea un documento nuevo a partir del intervalo de páginas que indiques. Por ejemplo, si escribes 8 como página inicial y 12 como página final, obtendrás un PDF con las páginas 8, 9, 10, 11 y 12. Para extraer únicamente la página 8, escribe 8 en ambos campos. El PDF original no se sobrescribe."}</p>
    <h2>${isEnglishPage ? "How to split a PDF" : "Cómo dividir un PDF"}</h2>
    <ol>
      <li>${isEnglishPage ? "Select one PDF file. The maximum file size is 25 MB." : "Selecciona un archivo PDF. El tamaño máximo es de 25 MB."}</li>
      <li>${isEnglishPage ? "Enter the number of the first page you want to keep in Start page." : "Escribe en Página inicial el número de la primera página que deseas conservar."}</li>
      <li>${isEnglishPage ? "Enter the number of the last page you want to keep in End page." : "Escribe en Página final el número de la última página que deseas conservar."}</li>
      <li>${isEnglishPage ? "Select Process file and check the downloaded PDF to make sure it contains the intended pages." : "Pulsa Procesar archivo y revisa el PDF descargado para confirmar que contiene las páginas deseadas."}</li>
    </ol>
    <h2>${isEnglishPage ? "Choose the right page range" : "Elige correctamente el rango de páginas"}</h2>
    <ul>
      <li>${isEnglishPage ? "To extract one page, use the same number for the start and end." : "Para extraer una sola página, utiliza el mismo número como inicio y final."}</li>
      <li>${isEnglishPage ? "To extract consecutive pages, enter the first and last page; every page between them will be included." : "Para extraer páginas consecutivas, indica la primera y la última; se incluirán todas las páginas intermedias."}</li>
      <li>${isEnglishPage ? "This tool does not select separate, non-consecutive pages such as 1, 3 and 5 in one operation." : "Esta herramienta no permite seleccionar en una sola operación páginas separadas y no consecutivas, como la 1, la 3 y la 5."}</li>
      <li>${isEnglishPage ? "Count pages as they appear in the PDF and make sure the start number is not greater than the end number." : "Cuenta las páginas tal como aparecen en el PDF y verifica que el número inicial no sea mayor que el final."}</li>
    </ul>
    <p>${isEnglishPage ? "Splitting is useful when you need to send only a chapter, share selected consecutive pages, or separate an attachment from a longer document. If you need to remove scattered pages or rearrange the remaining pages, use ÑAPPIX's page removal and organization tool instead." : "Dividir un PDF resulta útil cuando necesitas enviar solo un capítulo, compartir varias páginas consecutivas o separar un anexo de un documento extenso. Si necesitas quitar páginas dispersas o reorganizar las restantes, utiliza en su lugar la herramienta de ÑAPPIX para eliminar y ordenar páginas."}</p>
  ` : ""}
  
  ${currentPage.tool === "pdf-compress" ? `
    <h2>${isEnglishPage ? "What PDF compression does in ÑAPPIX" : "Qué hace la compresión de PDF en ÑAPPIX"}</h2>
    <p>${isEnglishPage ? "ÑAPPIX re-saves the PDF using object streams to optimize parts of the document's internal structure. This is a structural optimization, not an image compressor: it does not lower image resolution or re-encode embedded photographs to a smaller quality setting. The tool applies its process automatically and does not provide a compression-level selector." : "ÑAPPIX vuelve a guardar el PDF utilizando flujos de objetos para optimizar partes de la estructura interna del documento. Es una optimización estructural, no un compresor de imágenes: no reduce la resolución ni vuelve a codificar las fotografías incrustadas con un ajuste de menor calidad. El proceso es automático y no incluye un selector de nivel de compresión."}</p>
    <h2>${isEnglishPage ? "How to optimize a PDF" : "Cómo optimizar un PDF"}</h2>
    <ol>
      <li>${isEnglishPage ? "Select one PDF file up to 25 MB." : "Selecciona un archivo PDF de hasta 25 MB."}</li>
      <li>${isEnglishPage ? "Click Process file and wait while ÑAPPIX creates an optimized copy." : "Pulsa Procesar archivo y espera mientras ÑAPPIX genera una copia optimizada."}</li>
      <li>${isEnglishPage ? "Compare the downloaded file size with the original before replacing or sharing it." : "Compara el peso del archivo descargado con el original antes de reemplazarlo o compartirlo."}</li>
      <li>${isEnglishPage ? "Open the new PDF and check that its pages, text and images display as expected." : "Abre el nuevo PDF y comprueba que las páginas, los textos y las imágenes se vean correctamente."}</li>
    </ol>
    <h2>${isEnglishPage ? "Why might the PDF not become smaller?" : "¿Por qué el PDF puede no quedar más pequeño?"}</h2>
    <p>${isEnglishPage ? "The result depends on how the original document is built. A PDF that is already optimized, or whose size mainly comes from embedded photographs and scanned pages, may show little reduction. The output can also remain almost the same size or become slightly larger. ÑAPPIX does not guarantee a specific percentage of savings." : "El resultado depende de cómo esté construido el documento original. Un PDF que ya está optimizado, o cuyo peso proviene principalmente de fotografías y páginas escaneadas, puede reducirse muy poco. El archivo resultante también puede conservar casi el mismo tamaño o aumentar ligeramente. ÑAPPIX no garantiza un porcentaje específico de ahorro."}</p>
    <h2>${isEnglishPage ? "When to use this tool" : "Cuándo conviene utilizar esta herramienta"}</h2>
    <p>${isEnglishPage ? "Try this option when you want ÑAPPIX to optimize the PDF's internal structure without deliberately reducing the visual quality of its images. If the document is still too large, consider resizing or compressing the source images before creating the PDF, then export a new document. Keep the original until you have checked the result." : "Prueba esta opción cuando quieras que ÑAPPIX optimice la estructura interna del PDF sin reducir deliberadamente la calidad visual de sus imágenes. Si el documento sigue pesando demasiado, considera redimensionar o comprimir las imágenes originales antes de crear el PDF y luego exportar un documento nuevo. Conserva el original hasta revisar el resultado."}</p>
  ` : ""}
  
  ${currentPage.tool === "qr" ? `
    <h2>${isEnglishPage ? "How QR codes store information" : "Cómo almacenan información los códigos QR"}</h2>
    <p>${isEnglishPage ? "A QR code is a two-dimensional pattern that stores text. When someone scans it with a compatible camera or reader, the device decodes the pattern and displays the stored content. For a website QR code, the scanner can offer to open the address; users should check the destination before following it." : "Un código QR es un patrón bidimensional que almacena texto. Cuando alguien lo escanea con una cámara o lector compatible, el dispositivo interpreta el patrón y muestra el contenido guardado. Si contiene una dirección web, el lector puede ofrecer abrirla; conviene comprobar el destino antes de continuar."}</p>
    <h2>${isEnglishPage ? "Tips for creating a readable QR code" : "Consejos para crear un código QR fácil de leer"}</h2>
    <ul>
      <li>${isEnglishPage ? "Check the link or text carefully before generating the image." : "Revisa cuidadosamente el enlace o texto antes de generar la imagen."}</li>
      <li>${isEnglishPage ? "Keep the downloaded image clear and avoid cropping its edges or the surrounding margin." : "Conserva la imagen descargada con buena nitidez y evita recortar sus bordes o el margen que la rodea."}</li>
      <li>${isEnglishPage ? "Test the code with a phone before printing or sharing it widely." : "Prueba el código con un teléfono antes de imprimirlo o compartirlo ampliamente."}</li>
      <li>${isEnglishPage ? "Use a short URL when possible, since shorter content can produce a less dense QR pattern." : "Utiliza una URL corta cuando sea posible, ya que un contenido más breve puede generar un patrón QR menos denso."}</li>
    </ul>
  ` : ""}

  ${currentPage.tool === "audio-convert" ? `
    <h2>${isEnglishPage ? "Supported audio formats and output options" : "Formatos de audio compatibles y opciones de salida"}</h2>
    <p>${isEnglishPage ? "ÑAPPIX accepts one audio file per operation in MP3, WAV, OGG, OGA, M4A, AAC, OPUS, WMA or FLAC format, up to 50 MB. You can export the audio as MP3, WAV, OGG, AAC, M4A or FLAC. The converter processes the first audio stream and does not provide batch conversion or manual bitrate controls." : "ÑAPPIX admite un archivo de audio por operación en formato MP3, WAV, OGG, OGA, M4A, AAC, OPUS, WMA o FLAC, de hasta 50 MB. Puedes exportarlo como MP3, WAV, OGG, AAC, M4A o FLAC. El convertidor procesa la primera pista de audio y no ofrece conversión por lotes ni controles manuales de tasa de bits."}</p>
    <h2>${isEnglishPage ? "Choosing an audio format" : "Cómo elegir el formato de audio"}</h2>
    <p>${isEnglishPage ? "MP3 and OGG are compressed formats that can reduce file size but may discard audio information. AAC is encoded at 192 kb/s in both AAC and M4A outputs. WAV is created as 16-bit PCM, while FLAC uses lossless compression. The best choice depends on your playback device, intended use and whether file size or preservation matters more." : "MP3 y OGG son formatos comprimidos que pueden reducir el tamaño, pero descartan parte de la información sonora. AAC se codifica a 192 kb/s tanto en la salida AAC como en M4A. WAV se genera como PCM de 16 bits, mientras que FLAC utiliza compresión sin pérdida. La elección depende del reproductor, el uso que le darás y de si priorizas el tamaño o la conservación del audio."}</p>
    <h2>${isEnglishPage ? "Tips for a successful audio conversion" : "Consejos para convertir audio correctamente"}</h2>
    <ul>
      <li>${isEnglishPage ? "Check that the selected file is an audio file and does not exceed 50 MB." : "Comprueba que el archivo seleccionado sea de audio y no supere los 50 MB."}</li>
      <li>${isEnglishPage ? "Choose a format supported by the device or application where you will play the result." : "Elige un formato compatible con el dispositivo o la aplicación donde reproducirás el resultado."}</li>
      <li>${isEnglishPage ? "Keep the original file if you may need to convert it again or compare quality." : "Conserva el archivo original si necesitas convertirlo nuevamente o comparar la calidad."}</li>
      <li>${isEnglishPage ? "Remember that converting a lossy file to WAV or FLAC does not restore audio details that were previously removed." : "Recuerda que convertir un archivo con pérdida a WAV o FLAC no recupera los detalles de audio que ya se habían eliminado."}</li>
      <li>${isEnglishPage ? "If processing fails, check that the file is not damaged and contains a readable audio track." : "Si el procesamiento falla, verifica que el archivo no esté dañado y contenga una pista de audio legible."}</li>
    </ul>
  ` : ""}

  ${currentPage.tool === "media-convert" ? `
    <h2>${isEnglishPage ? "Supported media formats and conversion options" : "Formatos multimedia compatibles y opciones de conversión"}</h2>
    <p>${isEnglishPage ? "ÑAPPIX accepts one audio or video file per operation, up to 50 MB. Supported input extensions include MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG, 3GP, MP3, M4A, AAC, WAV, OGG, OGA, OPUS, FLAC and WMA. Available output formats are MP4, WEBM, MP3, WAV and OGG." : "ÑAPPIX admite un archivo de audio o video por operación, de hasta 50 MB. Entre las extensiones de entrada compatibles están MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG, 3GP, MP3, M4A, AAC, WAV, OGG, OGA, OPUS, FLAC y WMA. Los formatos de salida disponibles son MP4, WEBM, MP3, WAV y OGG."}</p>
    <h2>${isEnglishPage ? "How the output formats are encoded" : "Cómo se generan los formatos de salida"}</h2>
    <p>${isEnglishPage ? "MP4 output uses H.264 video and AAC audio. WEBM output uses VP8 video and Opus audio. MP3 uses the LAME encoder, WAV uses 16-bit PCM, and OGG uses Vorbis. When MP3, WAV or OGG is selected, the video stream is excluded and only audio is exported. For audio-only sources, choose an audio output format." : "La salida MP4 utiliza video H.264 y audio AAC. WEBM utiliza video VP8 y audio Opus. MP3 se genera con el codificador LAME, WAV con PCM de 16 bits y OGG con Vorbis. Al elegir MP3, WAV u OGG se excluye la pista de video y se exporta únicamente el audio. Si el archivo original solo contiene audio, selecciona un formato de salida de audio."}</p>
    <h2>${isEnglishPage ? "Tips for a successful conversion" : "Consejos para convertir archivos correctamente"}</h2>
    <ul>
      <li>${isEnglishPage ? "Check that your file is supported and does not exceed 50 MB." : "Comprueba que el archivo tenga un formato compatible y no supere los 50 MB."}</li>
      <li>${isEnglishPage ? "Choose MP4 or WEBM when you need a video, and MP3, WAV or OGG when you only need sound." : "Elige MP4 o WEBM cuando necesites conservar el video, y MP3, WAV u OGG cuando solo necesites el sonido."}</li>
      <li>${isEnglishPage ? "Make sure the source contains the audio or video stream needed for your chosen output." : "Asegúrate de que el archivo original contenga la pista de audio o video necesaria para el formato elegido."}</li>
      <li>${isEnglishPage ? "Keep a copy of the original. Re-encoding can change quality, and this tool does not offer manual bitrate or resolution controls." : "Conserva una copia del original. La recodificación puede cambiar la calidad y esta herramienta no ofrece controles manuales de tasa de bits o resolución."}</li>
      <li>${isEnglishPage ? "Use a stable internet connection while uploading and downloading larger files." : "Utiliza una conexión estable a internet durante la carga y descarga de archivos grandes."}</li>
    </ul>
    <h2>${isEnglishPage ? "Current limitations" : "Limitaciones actuales"}</h2>
    <p>${isEnglishPage ? "Only one file can be converted per operation, with a 50 MB upload limit. The converter does not offer batch processing, custom codec settings, manual resolution or bitrate selection. Conversion may fail if a file is damaged or does not contain a stream compatible with the selected output." : "Solo se puede convertir un archivo por operación, con un límite de carga de 50 MB. El convertidor no ofrece procesamiento por lotes, ajustes personalizados de códecs ni selección manual de resolución o tasa de bits. La conversión puede fallar si el archivo está dañado o no contiene una pista compatible con el formato seleccionado."}</p>
  ` : ""}

  ${currentPage.tool === "audio-cut" ? `
    <h2>${isEnglishPage ? "How audio trimming works" : "Cómo funciona el recorte de audio"}</h2>
    <p>${isEnglishPage ? "The audio trimming workspace loads a browser preview and displays a waveform so you can identify the section you want to keep. Move the start and end markers, listen to the selection and process the chosen segment. The server exports the selected audio as an MP3 file at 192 kb/s." : "El espacio de recorte carga una vista previa en el navegador y muestra la onda sonora para ayudarte a identificar el tramo que deseas conservar. Mueve los marcadores de inicio y final, escucha la selección y procesa el fragmento. El servidor exporta el audio elegido como MP3 a 192 kb/s."}</p>
    <h2>${isEnglishPage ? "Supported files and current limits" : "Archivos compatibles y límites actuales"}</h2>
    <p>${isEnglishPage ? "You can select one audio or video file up to 50 MB. The requested segment must be longer than zero and no longer than 60 minutes. The tool creates an MP3 copy and does not modify the source file." : "Puedes seleccionar un archivo de audio o video de hasta 50 MB. El fragmento solicitado debe durar más de cero y no superar los 60 minutos. La herramienta crea una copia MP3 y no modifica el archivo original."}</p>
    <h2>${isEnglishPage ? "Tips for a clean audio clip" : "Consejos para obtener un buen fragmento"}</h2>
    <ul>
      <li>${isEnglishPage ? "Play the preview before processing to check the beginning and ending points." : "Reproduce la vista previa antes de procesar para comprobar los puntos de inicio y final."}</li>
      <li>${isEnglishPage ? "Move the markers carefully to avoid cutting off a word, musical note or important sound." : "Mueve los marcadores con cuidado para no cortar una palabra, nota musical o sonido importante."}</li>
      <li>${isEnglishPage ? "Keep the original if you may want to create another selection later." : "Conserva el original si más adelante necesitas crear otro fragmento."}</li>
      <li>${isEnglishPage ? "Remember that the exported MP3 uses a fixed bitrate of 192 kb/s." : "Ten presente que el MP3 exportado utiliza una tasa de bits fija de 192 kb/s."}</li>
    </ul>
  ` : ""}

  ${currentPage.tool === "audio-compress" ? `
    <h2>${isEnglishPage ? "How audio compression works" : "Cómo funciona la compresión de audio"}</h2>
    <p>${isEnglishPage ? "ÑAPPIX converts the selected audio into MP3 and lets you choose a bitrate of 64, 96, 128 or 192 kb/s. The encoder uses a 44.1 kHz sample rate. A lower bitrate generally reduces data per second and can make the file smaller, but it may also remove more audio detail." : "ÑAPPIX convierte el audio seleccionado a MP3 y permite elegir una tasa de bits de 64, 96, 128 o 192 kb/s. El codificador utiliza una frecuencia de muestreo de 44,1 kHz. Una tasa menor suele reducir los datos por segundo y puede generar un archivo más pequeño, aunque también puede eliminar más detalles del sonido."}</p>
    <h2>${isEnglishPage ? "Choosing an MP3 bitrate" : "Cómo elegir la tasa de bits del MP3"}</h2>
    <p>${isEnglishPage ? "Use a lower bitrate when file size is the priority and the recording does not need high fidelity. Choose a higher bitrate when you want to retain more detail. The best setting depends on the source and intended playback; converting an already compressed file cannot restore details that were previously lost." : "Elige una tasa menor cuando priorices el tamaño y la grabación no requiera alta fidelidad. Selecciona una tasa mayor si deseas conservar más detalles. El ajuste adecuado depende del archivo original y del uso previsto; convertir un audio ya comprimido no recupera la información que se perdió anteriormente."}</p>
    <h2>${isEnglishPage ? "Supported files and limitations" : "Archivos compatibles y limitaciones"}</h2>
    <p>${isEnglishPage ? "The tool processes one file up to 50 MB per operation and exports MP3. Common input formats include MP3, M4A, AAC, WAV, OGG, OGA, OPUS, FLAC and WMA. It does not provide batch processing, custom sample-rate controls or a guarantee that every output will be smaller than its source." : "La herramienta procesa un archivo de hasta 50 MB por operación y exporta MP3. Entre los formatos de entrada habituales están MP3, M4A, AAC, WAV, OGG, OGA, OPUS, FLAC y WMA. No ofrece procesamiento por lotes, controles personalizados de frecuencia de muestreo ni garantiza que todos los resultados pesen menos que el original."}</p>
    <ul>
      <li>${isEnglishPage ? "Keep a copy of the source file before converting it." : "Conserva una copia del archivo original antes de convertirlo."}</li>
      <li>${isEnglishPage ? "Compare the available bitrates using a short test if sound quality is important." : "Compara las tasas disponibles con una prueba corta si la calidad del sonido es importante."}</li>
      <li>${isEnglishPage ? "Use the result on the device or platform where you plan to play it." : "Comprueba el resultado en el dispositivo o plataforma donde planeas reproducirlo."}</li>
    </ul>
  ` : ""}

  ${currentPage.tool === "video-compress" ? `
    <h2>${isEnglishPage ? "How video compression works" : "Cómo funciona la compresión de video"}</h2>
    <p>${isEnglishPage ? "The compressor re-encodes the selected video as MP4 using H.264. It limits the output width to 1280 pixels while preserving the aspect ratio, and encodes an available audio track as AAC at 128 kb/s. The result is a new file; your original video is not overwritten." : "El compresor vuelve a codificar el video seleccionado como MP4 con H.264. Limita el ancho de salida a 1280 píxeles y conserva la proporción de la imagen; si existe una pista de audio, la codifica como AAC a 128 kb/s. El resultado es un archivo nuevo y el video original no se sobrescribe."}</p>
    <h2>${isEnglishPage ? "Understanding the compression levels" : "Qué significan los niveles de compresión"}</h2>
    <p>${isEnglishPage ? "The available CRF values are 23, 28 and 32. In this encoding method, a higher CRF value generally means stronger compression and lower visual quality, while a lower value usually preserves more detail and can produce a larger file. The final size depends on the source video." : "Los valores CRF disponibles son 23, 28 y 32. En este método de codificación, un valor CRF mayor suele representar una compresión más intensa y menor calidad visual, mientras que un valor menor normalmente conserva más detalles y puede generar un archivo más grande. El tamaño final depende del video original."}</p>
    <h2>${isEnglishPage ? "Tips and current limitations" : "Consejos y limitaciones actuales"}</h2>
    <ul>
      <li>${isEnglishPage ? "Choose a compression level according to whether file size or visual detail matters more." : "Elige el nivel según priorices el tamaño del archivo o los detalles de la imagen."}</li>
      <li>${isEnglishPage ? "Check the result before deleting or sharing the source video." : "Revisa el resultado antes de eliminar o compartir el video original."}</li>
      <li>${isEnglishPage ? "The upload limit is 50 MB and only one video is processed per operation." : "El límite de carga es de 50 MB y se procesa un solo video por operación."}</li>
      <li>${isEnglishPage ? "The tool does not guarantee a smaller file and does not provide custom resolution, codec or bitrate settings." : "La herramienta no garantiza un archivo más pequeño ni ofrece ajustes personalizados de resolución, códec o tasa de bits."}</li>
    </ul>
  ` : ""}

  ${currentPage.tool === "video-resize" ? `
    <h2>${isEnglishPage ? "Video dimensions and aspect ratios" : "Dimensiones y proporciones de video"}</h2>
    <p>${isEnglishPage ? "ÑAPPIX offers vertical 1080 × 1920, square 1080 × 1080, landscape 1920 × 1080, portrait 720 × 1280, HD 1280 × 720 and Full HD 1920 × 1080 presets. These sizes can help prepare clips for different social formats, but you should check the latest publishing specifications of the destination platform." : "ÑAPPIX ofrece los tamaños vertical 1080 × 1920, cuadrado 1080 × 1080, horizontal 1920 × 1080, retrato 720 × 1280, HD 1280 × 720 y Full HD 1920 × 1080. Estas medidas ayudan a preparar clips para distintos formatos sociales, pero conviene revisar las especificaciones de publicación vigentes de la plataforma de destino."}</p>
    <h2>${isEnglishPage ? "Fit the full video or crop to fill the frame" : "Mostrar el video completo o recortar para llenar el marco"}</h2>
    <p>${isEnglishPage ? "Fit preserves the entire image and adds black padding where the source aspect ratio does not match the selected frame. Crop fills the frame by scaling and cutting off parts of the edges. Preview the result and choose the mode that keeps the important subject visible." : "Mostrar el video completo conserva toda la imagen y añade bandas negras cuando la proporción original no coincide con el marco elegido. Llenar el marco amplía la imagen y recorta partes de los bordes. Revisa la vista previa y selecciona el modo que mantenga visible el contenido importante."}</p>
    <h2>${isEnglishPage ? "Export settings and limitations" : "Ajustes de exportación y limitaciones"}</h2>
    <p>${isEnglishPage ? "The tool accepts one supported video up to 50 MB and exports MP4 using H.264 video. A compatible source audio track is included as AAC at 128 kb/s. Available inputs include MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG, 3GP and OGV. The video is re-encoded, so the result may differ in quality from the source." : "La herramienta admite un video compatible de hasta 50 MB y exporta MP4 con video H.264. Si el archivo contiene una pista de audio compatible, se incluye como AAC a 128 kb/s. Entre las entradas disponibles están MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG, 3GP y OGV. El video se vuelve a codificar, por lo que la calidad puede diferir de la fuente."}</p>
    <ul>
      <li>${isEnglishPage ? "Use Fit when the entire frame matters; use Crop when filling the selected format is more important." : "Usa Mostrar video completo cuando necesites conservar todo el encuadre; utiliza Llenar el marco cuando sea más importante ocupar el formato seleccionado."}</li>
      <li>${isEnglishPage ? "Keep the original video in case you want to export another size or framing." : "Conserva el video original por si necesitas exportarlo con otro tamaño o encuadre."}</li>
      <li>${isEnglishPage ? "Only one video can be resized per operation." : "Solo se puede redimensionar un video por operación."}</li>
    </ul>
  ` : ""}

  ${currentPage.tool === "video-merge" ? `
    <h2>${isEnglishPage ? "How video merging works" : "Cómo funciona la unión de videos"}</h2>
    <p>${isEnglishPage ? "Select two to five supported video files and arrange them in the order you want. ÑAPPIX processes each clip into a common horizontal 1280 × 720 format at 30 frames per second, then combines the normalized clips into one MP4 file." : "Selecciona de dos a cinco archivos de video compatibles y organízalos en el orden deseado. ÑAPPIX procesa cada clip en un formato horizontal común de 1280 × 720 píxeles a 30 fotogramas por segundo y después combina los clips normalizados en un solo MP4."}</p>
    <h2>${isEnglishPage ? "What happens to different resolutions and audio?" : "Qué ocurre con las distintas resoluciones y pistas de audio"}</h2>
    <p>${isEnglishPage ? "Clips with different dimensions are fitted to the same horizontal frame while preserving their proportions; black bars may be added. If a clip has no audio stream, a silent track is added so the clips can be joined consistently. Existing audio is encoded as AAC at 128 kb/s." : "Los clips con dimensiones distintas se ajustan al mismo marco horizontal conservando sus proporciones; pueden añadirse bandas negras. Si un clip no tiene pista de audio, se incorpora una pista silenciosa para poder unirlo de forma uniforme. El audio existente se codifica como AAC a 128 kb/s."}</p>
    <h2>${isEnglishPage ? "Supported formats, limits and tips" : "Formatos compatibles, límites y recomendaciones"}</h2>
    <p>${isEnglishPage ? "The tool accepts MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG, 3GP and OGV files. Select at least two and no more than five videos, each up to 50 MB. The clips are re-encoded as H.264 video and AAC audio, so the output quality may differ from the originals." : "La herramienta admite archivos MP4, M4V, MOV, MKV, AVI, WEBM, WMV, MPG, MPEG, 3GP y OGV. Selecciona al menos dos y como máximo cinco videos, cada uno de hasta 50 MB. Los clips se vuelven a codificar como video H.264 y audio AAC, por lo que la calidad de salida puede diferir de los originales."}</p>
    <ul>
      <li>${isEnglishPage ? "Arrange the clips before processing; the displayed order determines the sequence." : "Organiza los clips antes de procesarlos; el orden mostrado determina la secuencia final."}</li>
      <li>${isEnglishPage ? "Check that every file contains a valid video stream and can be played." : "Comprueba que cada archivo contenga una pista de video válida y pueda reproducirse."}</li>
      <li>${isEnglishPage ? "Keep the source clips if you may need to create a different sequence later." : "Conserva los clips originales si más adelante necesitas crear otra secuencia."}</li>
      <li>${isEnglishPage ? "The tool does not provide a timeline editor, transitions or individual clip effects." : "La herramienta no incluye editor de línea de tiempo, transiciones ni efectos individuales para cada clip."}</li>
    </ul>
  ` : ""}

  ${currentPage.tool === "zip" ? `
    <h2>${isEnglishPage ? "What happens when you create a ZIP archive?" : "¿Qué ocurre al crear un archivo ZIP?"}</h2>
    <p>${isEnglishPage ? "A ZIP archive is a container that brings several files together in one downloadable file. ÑAPPIX accepts up to five individual files, with a maximum size of 50 MB per file, and packages them using standard ZIP compression. The original file formats are not converted." : "Un archivo ZIP es un contenedor que reúne varios archivos en una sola descarga. ÑAPPIX permite seleccionar hasta cinco archivos individuales, de máximo 50 MB cada uno, y los agrupa mediante compresión ZIP estándar. Los formatos originales no se convierten."}</p>
    <h2>${isEnglishPage ? "How ZIP compression affects file size" : "Cómo influye la compresión ZIP en el tamaño"}</h2>
    <p>${isEnglishPage ? "ZIP compression can reduce the size of some documents and uncompressed files. However, images, videos, audio and PDFs may already use compression, so placing them in a ZIP does not guarantee a noticeable size reduction. The main benefit is often keeping related files together for easier storage and sharing." : "La compresión ZIP puede reducir el tamaño de algunos documentos y archivos sin comprimir. Sin embargo, las imágenes, los videos, el audio y los PDF pueden utilizar compresión desde su formato original, por lo que incluirlos en un ZIP no garantiza una reducción notable. La ventaja principal suele ser mantener archivos relacionados juntos para almacenarlos y compartirlos con mayor facilidad."}</p>
    <h2>${isEnglishPage ? "Tips before creating your ZIP file" : "Consejos antes de crear tu archivo ZIP"}</h2>
    <ul>
      <li>${isEnglishPage ? "Select only the files you need and check that each one is no larger than 50 MB." : "Selecciona únicamente los archivos que necesitas y comprueba que cada uno pese como máximo 50 MB."}</li>
      <li>${isEnglishPage ? "Use clear file names so you can identify each item after extraction." : "Utiliza nombres claros para identificar fácilmente cada archivo después de extraerlo."}</li>
      <li>${isEnglishPage ? "Remember that you can add up to five individual files per archive." : "Recuerda que puedes añadir hasta cinco archivos individuales por cada ZIP."}</li>
      <li>${isEnglishPage ? "After downloading, open the archive and check that all expected files are present." : "Después de descargarlo, abre el ZIP y verifica que incluya todos los archivos esperados."}</li>
      <li>${isEnglishPage ? "Keep a copy of important originals before sharing or moving files." : "Conserva una copia de los archivos originales importantes antes de compartirlos o moverlos."}</li>
    </ul>
  ` : ""}

  ${currentPage.tool === "pdf-protect" ? `
    <h2>${isEnglishPage ? "How password protection works" : "Cómo funciona la protección con contraseña"}</h2>
    <p>${isEnglishPage ? "ÑAPPIX creates a new encrypted PDF using the password you enter. The document is configured to restrict editing, copying, annotations, form filling and page assembly, while allowing high-resolution printing. These permissions are enforced according to the capabilities of the PDF reader being used." : "ÑAPPIX crea un nuevo archivo PDF cifrado con la contraseña que escribes. El documento se configura para restringir la edición, la copia de contenido, las anotaciones, el llenado de formularios y el ensamblaje de páginas, mientras permite la impresión en alta resolución. La aplicación de estos permisos depende también de las capacidades del lector de PDF utilizado."}</p>
    <h2>${isEnglishPage ? "Tips for choosing and keeping a password" : "Consejos para elegir y guardar tu contraseña"}</h2>
    <ul>
      <li>${isEnglishPage ? "Use a password longer than the 4-character minimum, especially for sensitive documents." : "Utiliza una contraseña más larga que el mínimo de 4 caracteres, especialmente si el documento contiene información delicada."}</li>
      <li>${isEnglishPage ? "Avoid predictable details such as your name, birth date or simple number sequences." : "Evita datos fáciles de adivinar, como tu nombre, fecha de nacimiento o secuencias numéricas simples."}</li>
      <li>${isEnglishPage ? "Share the password with the intended recipient through a separate, trusted channel." : "Comparte la contraseña con el destinatario mediante un canal seguro y separado del archivo."}</li>
      <li>${isEnglishPage ? "Keep the password and the original PDF in a safe place. ÑAPPIX cannot retrieve a forgotten password." : "Guarda la contraseña y el PDF original en un lugar seguro. ÑAPPIX no puede recuperar una contraseña olvidada."}</li>
    </ul>
  ` : ""}

  <h2>${isEnglishPage ? "Frequently asked questions" : "Preguntas frecuentes"}</h2>
  <div class="faq">
    ${(currentDefinition.faqs || []).map(([question, answer]) => `
      <details>
        <summary>${question}</summary>
        <p>${answer}</p>
      </details>
    `).join("")}
  </div>

  ${currentPage.tool === "remove-bg" ? `
    <h2>${isEnglishPage ? "How background removal works" : "Cómo funciona la eliminación del fondo"}</h2>
    <p>${isEnglishPage ? "ÑAPPIX uses an image-detection model that runs in your browser to estimate which parts belong to the main subject and which belong to the background. It then applies a transparency mask and prepares a PNG preview. The photo itself is not uploaded to ÑAPPIX." : "ÑAPPIX utiliza un modelo de detección que se ejecuta en tu navegador para estimar qué partes pertenecen al sujeto principal y cuáles al fondo. Después aplica una máscara de transparencia y prepara una vista previa en PNG. La fotografía no se carga en los servidores de ÑAPPIX."}</p>

    <h2>${isEnglishPage ? "Step-by-step instructions" : "Instrucciones paso a paso"}</h2>
    <ol>
      <li>${isEnglishPage ? "Choose a JPG, PNG or WEBP image. The maximum file size is 15 MB." : "Selecciona una imagen JPG, PNG o WEBP. El tamaño máximo del archivo es de 15 MB."}</li>
      <li>${isEnglishPage ? "Select Remove background and wait while the detection model analyzes the image." : "Pulsa Quitar fondo y espera mientras el modelo de detección analiza la imagen."}</li>
      <li>${isEnglishPage ? "Review the preview. Check the outline around hair, clothing and other fine details." : "Revisa la vista previa. Comprueba especialmente los bordes del cabello, la ropa y otros detalles finos."}</li>
      <li>${isEnglishPage ? "When the result is ready, select Download PNG to save the transparent image." : "Cuando el resultado esté listo, pulsa Descargar PNG para guardar la imagen con transparencia."}</li>
    </ol>

    <h2>${isEnglishPage ? "Tips for a cleaner result" : "Consejos para obtener un mejor resultado"}</h2>
    <ul>
      <li>${isEnglishPage ? "Use a sharp image with good lighting and a clearly visible subject." : "Utiliza una fotografía nítida, bien iluminada y con el sujeto claramente visible."}</li>
      <li>${isEnglishPage ? "Choose an image where the subject contrasts with the background." : "Prefiere imágenes en las que el sujeto tenga contraste con el fondo."}</li>
      <li>${isEnglishPage ? "Avoid very small, blurry or heavily compressed images." : "Evita fotografías demasiado pequeñas, borrosas o muy comprimidas."}</li>
      <li>${isEnglishPage ? "Inspect fine edges before using the PNG in a design or publication." : "Inspecciona los bordes antes de utilizar el PNG en un diseño o publicación."}</li>
    </ul>

    <h2>${isEnglishPage ? "What to expect and current limitations" : "Qué puedes esperar y cuáles son sus limitaciones"}</h2>
    <p>${isEnglishPage ? "Automatic background removal is an estimate, not a manual editing service. Hair strands, transparent materials, shadows, similar colors between subject and background, and crowded scenes can affect the result. The first use may take longer because the browser needs to load the processing engine and model. A compatible, up-to-date browser and a stable internet connection are recommended." : "La eliminación automática del fondo es una estimación, no un servicio de edición manual. Los cabellos sueltos, materiales transparentes, sombras, colores similares entre el sujeto y el fondo y escenas con muchos elementos pueden afectar el resultado. El primer uso puede tardar más porque el navegador necesita cargar el motor de procesamiento y el modelo. Se recomienda utilizar un navegador actualizado y una conexión estable a internet."}</p>
  ` : ""}

  ${currentPage.tool === "image-convert" ? `
    <h2>${isEnglishPage ? "Understanding JPG, PNG and WEBP" : "Conoce los formatos JPG, PNG y WEBP"}</h2>
    <p>${isEnglishPage ? "Image formats store visual information in different ways. JPG is widely used for photographs and everyday sharing. PNG is useful for transparent graphics and screenshots. WEBP is designed for modern web use and can offer a useful balance between file size and visual quality. The best choice depends on how you plan to use the image and which formats your destination supports." : "Los formatos de imagen guardan la información visual de distintas maneras. JPG se utiliza mucho en fotografías y para compartir imágenes. PNG es útil para gráficos con transparencia y capturas de pantalla. WEBP está pensado para el entorno digital moderno y puede ofrecer un equilibrio entre el peso del archivo y la calidad visual. La mejor opción depende del uso que le darás a la imagen y de los formatos que admita la plataforma de destino."}</p>

    <h2>${isEnglishPage ? "How to convert an image with ÑAPPIX" : "Cómo convertir una imagen con ÑAPPIX"}</h2>
    <ol>
      <li>${isEnglishPage ? "Select one JPG, PNG or WEBP image. The maximum file size is 15 MB." : "Selecciona una imagen JPG, PNG o WEBP. El tamaño máximo permitido es de 15 MB."}</li>
      <li>${isEnglishPage ? "Open the output format menu and choose PNG, JPG or WEBP." : "Abre el menú de formato de salida y elige PNG, JPG o WEBP."}</li>
      <li>${isEnglishPage ? "Click Process file and wait while the image is converted." : "Pulsa Procesar archivo y espera mientras se convierte la imagen."}</li>
      <li>${isEnglishPage ? "Open the downloaded file and check its appearance and transparency if relevant." : "Abre el archivo descargado y comprueba su apariencia y transparencia, si corresponde."}</li>
    </ol>

    <h2>${isEnglishPage ? "Choosing the right output format" : "Cómo elegir el formato de salida"}</h2>
    <ul>
      <li>${isEnglishPage ? "Choose JPG for photographs when you do not need transparency and want a widely supported format." : "Elige JPG para fotografías cuando no necesites transparencia y quieras un formato ampliamente compatible."}</li>
      <li>${isEnglishPage ? "Choose PNG for logos, screenshots or graphics where transparency and crisp edges matter." : "Elige PNG para logotipos, capturas o gráficos en los que importen la transparencia y los bordes definidos."}</li>
      <li>${isEnglishPage ? "Choose WEBP for web and digital use when the destination platform supports it." : "Elige WEBP para páginas web y contenido digital cuando la plataforma de destino sea compatible."}</li>
      <li>${isEnglishPage ? "Keep a copy of the original image before converting, especially when using a lossy output format." : "Conserva una copia de la imagen original antes de convertirla, especialmente si utilizas un formato de salida con pérdida."}</li>
    </ul>

    <h2>${isEnglishPage ? "What conversion changes — and what it does not" : "Qué cambia al convertir una imagen y qué debes tener en cuenta"}</h2>
    <p>${isEnglishPage ? "The converter changes the file format; it is not an image editor and does not provide manual resizing or cropping controls. PNG output uses PNG encoding, while JPG and WEBP output are encoded at quality 90. JPG and WEBP are lossy formats, so the converted image may not be pixel-identical to the original. JPG cannot preserve transparent areas. The tool accepts one JPG, PNG or WEBP file up to 15 MB per operation." : "El conversor cambia el formato del archivo; no es un editor de imágenes y no incluye controles para redimensionar o recortar manualmente. La salida PNG utiliza codificación PNG, mientras que JPG y WEBP se generan con calidad 90. JPG y WEBP son formatos con pérdida, por lo que la imagen convertida puede no ser idéntica píxel por píxel al original. JPG no puede conservar zonas transparentes. La herramienta admite un archivo JPG, PNG o WEBP de hasta 15 MB por operación."}</p>
  ` : ""}

  ${currentPage.tool === "image-compress" ? `
    <h2>${isEnglishPage ? "How image compression works in ÑAPPIX" : "Cómo funciona la compresión de imágenes en ÑAPPIX"}</h2>
    <p>${isEnglishPage ? "The tool reads the image format and applies a compression method suited to it. JPG images are re-encoded with JPEG quality 65, WEBP images with quality 65, and PNG images with maximum lossless compression effort. The output is downloaded in the same format as the source image." : "La herramienta identifica el formato de la imagen y aplica un método de compresión adecuado. Las imágenes JPG se vuelven a codificar con calidad JPEG 65, las WEBP con calidad 65 y las PNG reciben compresión sin pérdida con el nivel de esfuerzo más alto. El archivo descargado conserva el formato de la imagen original."}</p>
    <h2>${isEnglishPage ? "Step-by-step instructions" : "Instrucciones paso a paso"}</h2>
    <ol>
      <li>${isEnglishPage ? "Select one JPG, PNG or WEBP image. The maximum upload size is 15 MB." : "Selecciona una imagen JPG, PNG o WEBP. El tamaño máximo permitido es de 15 MB."}</li>
      <li>${isEnglishPage ? "Choose Process file to start automatic compression." : "Pulsa Procesar archivo para iniciar la compresión automática."}</li>
      <li>${isEnglishPage ? "Wait while ÑAPPIX processes the image. The time depends on the file and your device." : "Espera mientras ÑAPPIX procesa la imagen. El tiempo depende del archivo y de tu dispositivo."}</li>
      <li>${isEnglishPage ? "Open the downloaded copy and check its appearance and file size before using it." : "Abre la copia descargada y comprueba su apariencia y peso antes de utilizarla."}</li>
    </ol>
    <h2>${isEnglishPage ? "Tips to get a useful result" : "Consejos para obtener un buen resultado"}</h2>
    <ul>
      <li>${isEnglishPage ? "Keep the original file in case you need to compare quality or try another setting in an image editor." : "Conserva el archivo original por si necesitas comparar la calidad o probar otro ajuste en un editor de imágenes."}</li>
      <li>${isEnglishPage ? "For photographs, compare fine details such as text, faces and edges after compression." : "En fotografías, compara detalles como textos, rostros y bordes después de comprimir."}</li>
      <li>${isEnglishPage ? "For transparent graphics, check that the PNG transparency is preserved." : "Si trabajas con gráficos transparentes, comprueba que el PNG conserve la transparencia."}</li>
      <li>${isEnglishPage ? "Do not assume every file will become smaller. Already optimized images and lossless PNG compression may show little or no reduction." : "No des por hecho que todos los archivos quedarán más pequeños. Las imágenes ya optimizadas y la compresión PNG sin pérdida pueden reducir poco o nada el tamaño."}</li>
    </ul>
    <h2>${isEnglishPage ? "Understanding file size and quality" : "Cómo entender el peso y la calidad"}</h2>
    <p>${isEnglishPage ? "Compression changes how image data is stored. JPG and WEBP can discard some visual information to reduce file size, while PNG compression preserves image data. The amount saved varies with dimensions, colors, detail and the original encoding. ÑAPPIX currently applies automatic settings; it does not let you set a target file size or manually adjust quality." : "La compresión modifica la forma en que se almacenan los datos de una imagen. JPG y WEBP pueden descartar parte de la información visual para reducir el peso, mientras que la compresión PNG conserva los datos de la imagen. El ahorro depende de las dimensiones, los colores, los detalles y la codificación original. ÑAPPIX aplica ajustes automáticos: por ahora no permite fijar un peso de destino ni modificar manualmente la calidad."}</p>
  ` : ""}
  ${currentPage.tool === "image-resize" ? `
    <h2>${isEnglishPage ? "Resize and prepare photos for documents and social media" : "Redimensionar y preparar fotos para documentos y redes sociales"}</h2>
    <p>${isEnglishPage ? "ÑAPPIX lets you choose a ready-made photo size or enter custom pixel dimensions. Presets include 3 × 4 cm and 4 × 4 cm document photos, 35 × 45 mm passport or visa photos, a 2 × 2 inch U.S. visa format, 10 × 15 cm prints, and common social media layouts. The tool creates a JPG file; document-oriented presets are prepared at 300 DPI." : "ÑAPPIX permite elegir una medida preparada o introducir dimensiones personalizadas en píxeles. Incluye formatos de foto 3 × 4 cm y 4 × 4 cm para documentos, 35 × 45 mm para pasaporte o visa, 2 × 2 pulgadas para visa de Estados Unidos, impresión de 10 × 15 cm y formatos habituales para redes sociales. La herramienta genera un archivo JPG; las medidas orientadas a documentos se preparan a 300 DPI."}</p>
    <h2>${isEnglishPage ? "How to resize a photo step by step" : "Cómo redimensionar una foto paso a paso"}</h2>
    <ol>
      <li>${isEnglishPage ? "Select one JPG, PNG or WEBP image. Files can be up to 15 MB." : "Selecciona una imagen JPG, PNG o WEBP de hasta 15 MB."}</li>
      <li>${isEnglishPage ? "Choose a preset such as 3 × 4 cm, passport, print or a social media format. Select Keep full photo if you do not want to crop." : "Elige una medida como 3 × 4 cm, pasaporte, impresión o un formato para redes sociales. Selecciona Mantener foto completa si no deseas recortar."}</li>
      <li>${isEnglishPage ? "Drag the photo inside the preview to position it, then use the zoom slider to adjust the framing." : "Arrastra la foto dentro de la vista previa para ubicarla y utiliza el control de zoom para ajustar el encuadre."}</li>
      <li>${isEnglishPage ? "If needed, choose a background color or enter custom width and height values in pixels." : "Si lo necesitas, elige un color de fondo o introduce un ancho y alto personalizados en píxeles."}</li>
      <li>${isEnglishPage ? "Click Process file, wait for the result and check the downloaded JPG before using it." : "Pulsa Procesar archivo, espera el resultado y revisa el JPG descargado antes de utilizarlo."}</li>
    </ol>
    <h2>${isEnglishPage ? "Custom dimensions, framing and background" : "Medidas personalizadas, encuadre y fondo"}</h2>
    <p>${isEnglishPage ? "Custom dimensions accept values from 1 to 3000 pixels per side, with a maximum total area of 12 megapixels. You can move the image and zoom in or out to choose which part remains inside the frame. The background selector can keep the original background or replace it with white, blue, red, gray or a custom color. When a replacement color is selected, AI-based subject detection runs in the browser; it may not produce clean edges for every image." : "Las dimensiones personalizadas admiten valores de 1 a 3000 píxeles por lado, con un área máxima de 12 megapíxeles. Puedes mover la imagen y acercarla o alejarla para decidir qué parte queda dentro del marco. El selector de fondo permite conservar el original o sustituirlo por blanco, azul, rojo, gris o un color personalizado. Al elegir un color nuevo, la detección de la persona mediante IA se ejecuta en el navegador; los bordes pueden variar según la fotografía."}</p>
    <h2>${isEnglishPage ? "Important tips before using a document photo" : "Consejos importantes antes de usar una foto para documentos"}</h2>
    <ul>
      <li>${isEnglishPage ? "Check the official requirements of the institution or country. A preset does not guarantee that a photo will be accepted." : "Consulta los requisitos oficiales de la entidad o del país. Elegir una medida predeterminada no garantiza que la fotografía sea aceptada."}</li>
      <li>${isEnglishPage ? "Check whether the process requires a specific background, face position, expression, lighting or recent photo." : "Comprueba si el trámite exige un fondo, posición del rostro, expresión, iluminación o antigüedad específicos."}</li>
      <li>${isEnglishPage ? "Use a clear, well-lit original image with enough resolution. Enlarging a small photo cannot restore missing detail." : "Utiliza una fotografía original nítida, bien iluminada y con resolución suficiente. Ampliar una imagen pequeña no recupera los detalles que no tiene."}</li>
      <li>${isEnglishPage ? "Keep the original image and inspect the final crop and background before submitting or printing." : "Conserva la imagen original y revisa el recorte y el fondo final antes de presentar o imprimir la fotografía."}</li>
    </ul>
    <h2>${isEnglishPage ? "Dimensions and print resolution" : "Dimensiones y resolución de impresión"}</h2>
    <p>${isEnglishPage ? "The editor uses pixel dimensions for the generated image and stores print-oriented presets at 300 DPI. Social media presets use 96 DPI. Pixel dimensions determine the image detail; DPI is print metadata and does not by itself increase the source photo's sharpness. Always follow the receiving institution's exact specifications." : "El editor utiliza dimensiones en píxeles para generar la imagen y guarda las medidas orientadas a impresión a 300 DPI. Los formatos para redes sociales utilizan 96 DPI. Los píxeles determinan el detalle de la imagen; los DPI son metadatos de impresión y por sí solos no aumentan la nitidez de la fotografía original. Sigue siempre las especificaciones exactas de la entidad que recibirá la imagen."}</p>
  ` : ""}
  ${currentPage.tool === "image-transform" ? `
    <h2>${isEnglishPage ? "Rotate and flip images to correct their orientation" : "Girar y voltear imágenes para corregir su orientación"}</h2>
    <p>${isEnglishPage ? "ÑAPPIX lets you adjust the orientation of a JPG, PNG or WEBP image. You can rotate it by 90, 180 or 270 degrees, or mirror it horizontally, vertically or in both directions. The tool creates a PNG copy and does not overwrite your original file." : "ÑAPPIX te permite corregir la orientación de una imagen JPG, PNG o WEBP. Puedes girarla 90, 180 o 270 grados, o reflejarla horizontalmente, verticalmente o en ambos sentidos. La herramienta crea una copia en PNG y no modifica el archivo original."}</p>
    <h2>${isEnglishPage ? "How to rotate or flip an image step by step" : "Cómo girar o voltear una imagen paso a paso"}</h2>
    <ol>
      <li>${isEnglishPage ? "Select one JPG, PNG or WEBP image up to 15 MB." : "Selecciona una imagen JPG, PNG o WEBP de hasta 15 MB."}</li>
      <li>${isEnglishPage ? "Under Rotate image, choose no rotation, 90° clockwise, 180° or 90° counterclockwise." : "En Girar imagen, elige sin giro, 90° a la derecha, 180° o 90° a la izquierda."}</li>
      <li>${isEnglishPage ? "Under Flip image, keep the original orientation or choose horizontal, vertical or both." : "En Voltear imagen, conserva la orientación original o selecciona horizontal, vertical o ambos."}</li>
      <li>${isEnglishPage ? "Click Process file and wait for ÑAPPIX to prepare the adjusted image." : "Pulsa Procesar archivo y espera a que ÑAPPIX prepare la imagen ajustada."}</li>
      <li>${isEnglishPage ? "Open the downloaded PNG and check that the orientation is correct." : "Abre el PNG descargado y comprueba que la orientación sea la que necesitas."}</li>
    </ol>
    <h2>${isEnglishPage ? "When should you rotate or flip a photo?" : "Cuándo conviene girar o voltear una fotografía"}</h2>
    <ul>
      <li>${isEnglishPage ? "Rotate a photo when it appears sideways or upside down." : "Gira una fotografía cuando aparece de lado o está al revés."}</li>
      <li>${isEnglishPage ? "Use a horizontal flip to mirror a selfie or correct a reversed image." : "Utiliza el volteo horizontal para reflejar una selfie o corregir una imagen invertida."}</li>
      <li>${isEnglishPage ? "Use a vertical flip only when you need to reverse the image from top to bottom." : "Aplica el volteo vertical cuando necesites invertir la imagen de arriba abajo."}</li>
      <li>${isEnglishPage ? "Keep a copy of the original so you can compare the result or try another orientation." : "Conserva una copia del original para comparar el resultado o probar otra orientación."}</li>
    </ul>
    <h2>${isEnglishPage ? "Supported formats and output" : "Formatos compatibles y archivo de salida"}</h2>
    <p>${isEnglishPage ? "The tool accepts one JPG, PNG or WEBP image up to 15 MB. The processed image is exported as PNG, regardless of the input format. Rotation and flipping change the image orientation; they are not intended as a compression method and do not guarantee a smaller file." : "La herramienta acepta una imagen JPG, PNG o WEBP de hasta 15 MB. El resultado se exporta como PNG, sin importar el formato de origen. Girar y voltear cambia la orientación de la imagen; no es un método de compresión ni garantiza que el archivo pese menos."}</p>
  ` : ""}
  ${relatedTools.length ? `
    <h2>${isEnglishPage ? "You may also like" : "También te puede interesar"}</h2>
    <ul class="related-tools">
      ${relatedTools.map(([path, page]) => `
        <li>
          <a href="${isEnglishPage ? (Object.entries(englishToolRoutes).find(([, spanishPath]) => spanishPath === path)?.[0] || path) : path}">${isEnglishPage ? (englishPageMeta[page.tool]?.title || page.title).replace(/\s*\|\s*ÑAPPIX$/, "") : page.title.replace(/\s*\|\s*ÑAPPIX$/, "")}</a>
          <p>${isEnglishPage ? (englishPageMeta[page.tool]?.description || "Explore another free online tool from ÑAPPIX.") : page.description}</p>
        </li>
      `).join("")}
    </ul>
  ` : ""}
  <p>${isEnglishPage ? "ÑAPPIX provides online tools to help you organize and process files. Keep a copy of the original and check the result before sharing or deleting the original file." : "ÑAPPIX ofrece herramientas digitales online para ayudarte a organizar y procesar tus archivos. Conserva siempre una copia del original y comprueba el resultado antes de compartirlo o eliminar el archivo inicial."}</p>
</section>
` : ""}
${!currentPage ? `
<section class="seo-content">
  <h2>Preguntas frecuentes sobre ÑAPPIX</h2>
  <div class="faq">
    <details>
      <summary>¿ÑAPPIX es gratis?</summary>
      <p>Sí. Puedes utilizar las herramientas disponibles sin pagar ni instalar un programa.</p>
    </details>
    <details>
      <summary>¿Necesito instalar alguna aplicación?</summary>
      <p>No. Las herramientas funcionan desde el navegador de tu dispositivo.</p>
    </details>
    <details>
      <summary>¿Puedo utilizar ÑAPPIX desde mi celular?</summary>
      <p>Sí. Puedes acceder desde un navegador en tu celular, tableta o computadora.</p>
    </details>
    <details>
      <summary>¿Qué sucede con los archivos que subo?</summary>
      <p>Los archivos se procesan temporalmente para generar el resultado. Evita subir documentos confidenciales o información sensible.</p>
    </details>
  </div>
</section>
` : ""}

${!currentPage ? `
<section class="seo-content">
  <h2>Uso responsable de ÑAPPIX</h2>
  <p>Utiliza las herramientas de ÑAPPIX únicamente con archivos que tengas derecho a modificar y compartir. Antes de procesar un documento, conserva una copia del original y verifica que el archivo seleccionado sea el correcto.</p>
  <ul>
    <li>No subas contraseñas, datos bancarios ni documentos confidenciales si no es necesario.</li>
    <li>Revisa los archivos descargados para comprobar que se abran y conserven la información esperada.</li>
    <li>Respeta los derechos de autor y la privacidad de las personas al utilizar imágenes, audio, video y documentos.</li>
    <li>El resultado puede variar según el formato, el tamaño y la estructura del archivo original.</li>
  </ul>
</section>
` : ""}
<footer class="site-footer">
  <div class="footer-inner">
    <a class="footer-brand" href="${isEnglishPage ? "/en/" : "/"}" aria-label="ÑAPPIX - ${isEnglishPage ? "Home" : "Inicio"}">ÑAPP<span>IX</span></a>
    <p class="footer-tagline">${isEnglishPage ? "Free online tools to make your digital life easier." : "Herramientas digitales gratis para hacer tu vida más fácil."}</p>
    <div class="footer-social" aria-label="${isEnglishPage ? "Social media" : "Redes sociales"}">
      <a href="https://www.facebook.com/nappixweb/" target="_blank" rel="noopener noreferrer" aria-label="ÑAPPIX en Facebook">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13.5 21v-8.2h2.8l.4-3.2h-3.2V7.5c0-.9.3-1.6 1.6-1.6h1.7V3.1c-.3 0-1.4-.1-2.6-.1-2.6 0-4.3 1.6-4.3 4.5v2.1H7v3.2h2.9V21h3.6z"/></svg>
        Facebook
      </a>
      <a href="https://www.instagram.com/nappixweb/" target="_blank" rel="noopener noreferrer" aria-label="ÑAPPIX en Instagram">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 2h9A5.5 5.5 0 0 1 22 7.5v9a5.5 5.5 0 0 1-5.5 5.5h-9A5.5 5.5 0 0 1 2 16.5v-9A5.5 5.5 0 0 1 7.5 2zm0 2A3.5 3.5 0 0 0 4 7.5v9A3.5 3.5 0 0 0 7.5 20h9a3.5 3.5 0 0 0 3.5-3.5v-9A3.5 3.5 0 0 0 16.5 4h-9zM12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm5.2-3.5a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4z"/></svg>
        Instagram
      </a>
    </div>
    <a class="footer-domain" href="https://xn--appix-nta.com/">ñappix.com</a>
    <div class="footer-bottom">© ${new Date().getFullYear()} ÑAPPIX. ${isEnglishPage ? 'All rights reserved. · <a href="/en/privacidad.html" style="color:#fff">Privacy</a>' : 'Todos los derechos reservados. · <a href="/privacidad.html" style="color:#fff">Privacidad</a>'}</div>
  </div>
</footer>

<script>
const isEnglish = ${isEnglishPage};
function translateServerError(error) {
  if (!isEnglish || typeof error !== "string") return error;
  const translations = {
    "Selecciona un archivo válido.":"Select a valid file.",
    "Formato no permitido.":"File format not allowed.",
    "Has realizado varias solicitudes en poco tiempo. Espera unos minutos e inténtalo nuevamente.":"You have made too many requests in a short time. Please wait a few minutes and try again.",
    "Las dimensiones elegidas no son válidas. Usa un máximo de 3000 px por lado y 12 megapíxeles.":"The selected dimensions are invalid. Use a maximum of 3000 px per side and 12 megapixels.",
    "El orden de las páginas no es válido.":"The page order is invalid.",
    "Página no válida.":"Invalid page.",
    "Hay páginas repetidas.":"Duplicate pages were found.",
    "El rango de páginas no es válido.":"The page range is invalid.",
    "DOCX inválido.":"Invalid DOCX file.",
    "No se encontró el área de vista previa de la imagen.":"The image preview area could not be found.",
    "No se pudo convertir la imagen.":"Could not convert the image.",
    "No se pudo comprimir la imagen.":"Could not compress the image.",
    "No se pudo cambiar el tamaño de la imagen.":"Could not resize the image.",
    "Elige una proporción y una posición válidas.":"Choose a valid aspect ratio and position.",
    "No se pudo recortar la imagen.":"Could not crop the image.",
    "No se pudo girar o voltear la imagen.":"Could not rotate or flip the image.",
    "Selecciona al menos 2 archivos PDF.":"Select at least 2 PDF files.",
    "No se pudieron unir los PDF. Comprueba que no estén protegidos.":"Could not merge the PDFs. Make sure they are not password-protected.",
    "No se pudo dividir el PDF.":"Could not split the PDF.",
    "Selecciona al menos una página que deseas eliminar.":"Select at least one page to delete.",
    "No puedes eliminar todas las páginas.":"You cannot delete all pages.",
    "No se pudo rotar el PDF.":"Could not rotate the PDF.",
    "La contraseña debe tener al menos 4 caracteres.":"The password must contain at least 4 characters.",
    "Las contraseñas no coinciden.":"The passwords do not match.",
    "No se pudo proteger el PDF. Comprueba que sea válido y no esté dañado.":"Could not protect the PDF. Make sure it is valid and not damaged.",
    "No se pudo convertir el PDF a imágenes.":"Could not convert the PDF to images.",
    "No se pudo generar el código QR.":"Could not generate the QR code.",
    "Selecciona archivos para comprimir.":"Select files to compress.",
    "No se pudo crear el archivo ZIP.":"Could not create the ZIP file.",
    "No se pudo convertir el archivo multimedia.":"Could not convert the media file.",
    "No se pudo recortar el archivo.":"Could not trim the file.",
    "No se pudo extraer el audio.":"Could not extract the audio.",
    "No se pudo comprimir el audio. Comprueba el archivo.":"Could not compress the audio. Check the file.",
    "No se pudo comprimir el video. Comprueba el formato del archivo.":"Could not compress the video. Check the file format.",
    "No se pudieron unir los videos. Comprueba que los archivos sean válidos e inténtalo de nuevo.":"Could not merge the videos. Make sure the files are valid and try again.",
    "Ocurrió un error interno al procesar la solicitud.":"An internal error occurred while processing the request.",
    "La conversión tardó demasiado. Prueba con un PDF más pequeño.":"The conversion took too long. Try a smaller PDF.",
    "Se admiten hasta 30 páginas por conversión.":"Up to 30 pages are supported per conversion."
  };
  if (translations[error]) return translations[error];
  if (/^(No se pudo|No se pudieron|No puedes|Selecciona|Selecciona|Elige|El archivo|La duración|La resolución|La rotación|El nuevo orden|Todos los archivos|Uno de los archivos|Indica|Escribe|Formato|Se admiten|Ocurrió)/i.test(error)) {
    return "The request could not be completed. Check your selections and file, then try again.";
  }
  return error;
}
const englishToolRoutes = ${JSON.stringify(englishToolRoutes)};
const definitions = {
"remove-bg": {
title:"Quitar fondo de imagen",description:"Elimina el fondo de una imagen y descarga un PNG transparente. El procesamiento se realiza directamente en tu navegador, sin subir la foto a ÑAPPIX.",
clientOnly:true,fields:[
{type:"file",name:"file",label:"Selecciona una imagen (JPG, PNG o WEBP; máximo 15 MB)",accept:"image/jpeg,image/png,image/webp",required:true}
]},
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
title:"Recortar y cambiar tamaño de imagen",description:"Recorta tus fotos con medidas exactas para documentos, impresión y redes sociales. Ajusta el encuadre arrastrando la imagen y descarga un JPG listo para usar.",
endpoint:"/api/resize/crop",cropper:true,fields:[
{type:"file",name:"file",label:"Selecciona una imagen (JPG, PNG o WEBP; máximo 15 MB)",accept:"image/jpeg,image/png,image/webp",required:true}
]},
"image-crop": {
title:"Recortar imágenes",description:"Adapta tus fotos a proporciones cuadradas, verticales u horizontales y elige qué zona conservar.",
endpoint:"/api/image/crop",fields:[
{type:"file",name:"file",label:"Selecciona una imagen (JPG, PNG o WEBP; máximo 15 MB)",accept:"image/jpeg,image/png,image/webp",required:true},
{type:"select",name:"ratio",label:"Proporción del recorte",options:["1:1","4:5","9:16","16:9","3:2"]},
{type:"select",name:"position",label:"Posición del recorte",options:["centre","north","south","west","east"]}
]},
"image-transform": {
title:"Girar y voltear imágenes",description:"Gira tus fotografías y voltéalas horizontal o verticalmente para corregir su orientación.",
endpoint:"/api/image/transform",fields:[
{type:"file",name:"file",label:"Selecciona una imagen (JPG, PNG o WEBP; máximo 15 MB)",accept:"image/jpeg,image/png,image/webp",required:true},
{type:"select",name:"degrees",label:"Girar imagen",options:["0","90","180","270"]},
{type:"select",name:"flip",label:"Voltear imagen",options:["none","horizontal","vertical","both"]}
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
title:"Eliminar y ordenar páginas PDF",description:"Elimina páginas y reorganiza tu PDF desde las miniaturas. Haz clic para marcar las páginas que deseas quitar y arrastra para cambiar el orden de las demás.",
endpoint:"/api/pdf/delete-pages",fields:[
{type:"file",name:"file",label:"Selecciona un PDF",accept:"application/pdf",required:true}
]},
"pdf-blank": {
title:"Quitar páginas en blanco de PDF",description:"ÑAPPIX analiza las miniaturas y marca posibles páginas en blanco. Revisa las sugerencias: puedes marcar o desmarcar páginas antes de descargar el PDF limpio.",
endpoint:"/api/pdf/delete-pages",fields:[
{type:"file",name:"file",label:"Selecciona un PDF (máximo 25 MB)",accept:"application/pdf",required:true}
]},
"pdf-ocr": {
title:"OCR: Extraer texto de PDF e imágenes",description:"Reconoce texto en documentos PDF escaneados e imágenes JPG, PNG y WEBP. El procesamiento se realiza en tu navegador.",clientOnly:true,ocr:true,fields:[
{type:"file",name:"file",label:"Selecciona un PDF o imagen JPG, PNG o WEBP (máximo 15 MB; PDF de hasta 10 páginas)",accept:"application/pdf,image/jpeg,image/png,image/webp",required:true},
{type:"select",name:"language",label:"Idioma del documento",options:["spa","eng","spa+eng"]}
]},
"pdf-rotate": {
title:"Rotar PDF",description:"Gira todas las páginas del documento.",
endpoint:"/api/pdf/rotate",fields:[
{type:"file",name:"file",label:"Selecciona un PDF",accept:"application/pdf",required:true},
{type:"select",name:"degrees",label:"Rotación",options:["90","180","270"]}
]},
"pdf-word": {
title:"Convertir PDF a Word",description:"Convierte PDF a Word editable, conservando lo mejor posible textos, tablas, imágenes y distribución.",
endpoint:"/api/pdf/to-word",fields:[
{type:"file",name:"file",label:"Selecciona un PDF (máximo 30 páginas)",accept:"application/pdf",required:true}
]},
"pdf-images": {
title:"Convertir PDF a imágenes",description:"Convierte cada página en JPG o PNG y las descarga juntas en un ZIP.",
endpoint:"/api/pdf/to-images",fields:[
{type:"file",name:"file",label:"Selecciona un PDF (máximo 30 páginas)",accept:"application/pdf",required:true},
{type:"select",name:"format",label:"Formato de imagen",options:["jpg","png"]}
]},

"pdf-compress": {
  title: "Comprimir PDF",
  description: "Intenta reducir el tamaño de tu archivo PDF.",
  endpoint: "/api/pdf/compress",
  fields: [
    {
      type: "file",
      name: "file",
      label: "Selecciona un PDF",
      accept: "application/pdf",
      required: true
    }
  ]
},
"jpg-pdf": {
  title: "JPG a PDF",
  description: "Convierte varias imágenes JPG en un solo archivo PDF.",
  endpoint: "/api/jpg/to-pdf",
  fields: [
    {
      type: "file",
      name: "files",
      label: "Selecciona tus imágenes JPG (máximo 10)",
      accept: "image/jpeg",
      multiple: true,
      required: true
    }
  ]
},

"pdf-unlock": {
  title: "Desbloquear PDF",
  description: "Quita la contraseña de apertura de un PDF utilizando una clave que conoces.",
  endpoint: "/api/pdf/unlock",
  fields: [
    { type: "file", name: "file", label: "Selecciona un PDF (máximo 25 MB)", accept: "application/pdf", required: true },
    { type: "password", name: "password", label: "Escribe la contraseña actual del PDF", required: true }
  ]
},

"pdf-sign": { title: "Firmar PDF", description: "Añade firmas, iniciales, fechas, textos y logos y descarga una copia del PDF.", interactiveTool: true, fields: [] },
"pdf-edit": { title: "Editar PDF", description: "Añade textos e imágenes sobre las páginas de un PDF.", interactiveTool: true, fields: [] },
"pdf-excel": { title: "Convertir PDF a Excel", description: "Extrae texto de un PDF y lo organiza en una hoja de cálculo Excel.", endpoint: "/api/pdf/to-excel", fields: [{ type: "file", name: "file", label: "Selecciona un PDF (máximo 25 MB)", accept: "application/pdf", required: true }] },

"pdf-protect": {
  title: "Proteger PDF",
  description: "Protege tu documento PDF con una contraseña.",
  endpoint: "/api/pdf/protect",
  fields: [
    {
      type: "file",
      name: "file",
      label: "Selecciona un PDF",
      accept: "application/pdf",
      required: true
    },
    {
      type: "password",
      name: "password",
      label: "Escribe la contraseña",
      required: true
    },
    {
      type: "password",
      name: "confirmPassword",
      label: "Confirma la contraseña",
      required: true
    }
  ]
},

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
"percentage-calculator": {
title:"Calculadora de porcentajes",description:"Calcula porcentajes, descuentos, aumentos y disminuciones directamente en tu navegador.",
calculator:true,fields:[]
},
"word-counter": {
title:"Contador de palabras y caracteres",description:"Cuenta palabras, caracteres con y sin espacios, frases y párrafos al instante. El texto se procesa localmente en tu navegador.",
calculator:true,fields:[]
},
"password-generator": { title:"Generador de contraseñas", description:"Crea contraseñas aleatorias directamente en tu navegador.", interactiveTool:true, fields:[] },
"unit-converter": { title:"Conversor de unidades", description:"Convierte unidades de longitud, peso y temperatura.", interactiveTool:true, fields:[] },
"text-compare": { title:"Comparar textos", description:"Compara dos textos e identifica líneas añadidas y eliminadas.", interactiveTool:true, fields:[] },
"invoice-generator": { title:"Generador de facturas PDF", description:"Crea una factura sencilla y guárdala como PDF desde tu navegador.", interactiveTool:true, fields:[] },
"password-generator": { title:"Generador de contraseñas", description:"Crea contraseñas aleatorias directamente en tu navegador.", interactiveTool:true, fields:[] },
"unit-converter": { title:"Conversor de unidades", description:"Convierte unidades de longitud, peso y temperatura.", interactiveTool:true, fields:[] },
"text-compare": { title:"Comparar textos", description:"Compara dos textos e identifica líneas añadidas y eliminadas.", interactiveTool:true, fields:[] },
"invoice-generator": { title:"Generador de facturas PDF", description:"Crea una factura sencilla y guárdala como PDF desde tu navegador.", interactiveTool:true, fields:[] },
"audio-convert": {
title:"Convertir audio",description:"Convierte archivos de audio entre MP3, WAV, OGG, AAC, M4A y FLAC.",
endpoint:"/api/media/audio-convert",fields:[
{type:"file",name:"file",label:"Selecciona un archivo de audio (máximo 50 MB)",accept:"audio/*,.mp3,.m4a,.aac,.wav,.ogg,.oga,.opus,.wma,.flac",required:true},
{type:"select",name:"format",label:"Formato de salida",options:["mp3","wav","ogg","aac","m4a","flac"]}
]},
"media-convert": {
title:"Convertir audio y video",description:"Convierte archivos multimedia a formatos compatibles.",
endpoint:"/api/media/convert",fields:[
{type:"file",name:"file",label:"Selecciona un archivo multimedia",required:true},
{type:"select",name:"format",label:"Formato de salida",options:["mp4","webm","mp3","wav","ogg"]}
]},
"media-cut": {
title:"Recortar video",description:"Visualiza tu video y arrastra los controles para elegir el fragmento que deseas conservar. El resultado se guarda en MP4.",
endpoint:"/api/media/cut",fields:[
{type:"file",name:"file",label:"Selecciona únicamente un video",accept:"video/*,.mp4,.webm,.mov,.m4v,.avi,.mkv,.mpeg,.mpg,.3gp,.ogv",required:true}
]},
"media-audio": {
title:"Extraer audio",description:"Extrae la pista de audio de un archivo multimedia y guárdala en MP3.",
endpoint:"/api/media/audio",fields:[
{type:"file",name:"file",label:"Selecciona un archivo multimedia",required:true}
]},
"audio-cut": {
title:"Cortar audio",description:"Visualiza la onda sonora y arrastra los marcadores de inicio y final directamente sobre ella. Escucha el fragmento antes de descargarlo en MP3.",
endpoint:"/api/media/audio-cut",fields:[
{type:"file",name:"file",label:"Selecciona un archivo de audio o video",accept:"audio/*,video/*",required:true}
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
,
"video-resize": {
title:"Redimensionar video para redes sociales",description:"Previsualiza tu video y adáptalo a TikTok, Reels, Shorts, Instagram, Facebook o YouTube. Elige la proporción y revisa el encuadre antes de exportar.",
endpoint:"/api/media/video-resize",fields:[
{type:"file",name:"file",label:"Selecciona un video (máximo 50 MB)",accept:"video/*,.mp4,.webm,.mov,.m4v,.avi,.mkv,.mpeg,.mpg,.3gp,.ogv",required:true},
{type:"select",name:"preset",label:"Plataforma y formato",options:["vertical","square","landscape","portrait","hd","fullhd"]},
{type:"select",name:"mode",label:"Ajuste del encuadre",options:["fit","crop"]}
]},
"video-merge": {
title:"Unir videos online",description:"Combina de dos a cinco videos en un solo archivo MP4. Selecciona los clips en el orden en que deseas unirlos; se ajustan a un formato horizontal HD.",
endpoint:"/api/media/video-merge",fields:[
{type:"file",name:"files",label:"Selecciona de 2 a 5 videos (máximo 50 MB cada uno)",accept:"video/*,.mp4,.m4v,.mov,.mkv,.avi,.webm,.wmv,.mpg,.mpeg,.3gp,.ogv",multiple:true,required:true}
]},
};

if (isEnglish) {
  Object.assign(definitions, {
    "remove-bg": { title: "Remove image background", description: "Remove an image background and download a transparent PNG. Processing runs in your browser.", clientOnly: true, fields: [{ type: "file", name: "file", label: "Choose an image (JPG, PNG or WEBP; up to 15 MB)", accept: "image/jpeg,image/png,image/webp", required: true }] },
    "image-convert": { title: "Convert images", description: "Convert your images to another file format.", endpoint: "/api/convert/image", fields: [{ type: "file", name: "file", label: "Choose an image", accept: "image/jpeg,image/png,image/webp", required: true }, { type: "select", name: "format", label: "Output format", options: ["png", "jpg", "webp"] }] },
    "image-compress": { title: "Compress images", description: "Reduce the size of your image files.", endpoint: "/api/compress/image", fields: [{ type: "file", name: "file", label: "Choose an image", accept: "image/jpeg,image/png,image/webp", required: true }] },
    "image-resize": { title: "Resize and crop images", description: "Crop photos to exact dimensions for documents, printing and social media. Drag the image to adjust the frame and download a JPG.", endpoint: "/api/resize/crop", cropper: true, fields: [{ type: "file", name: "file", label: "Choose an image (JPG, PNG or WEBP; up to 15 MB)", accept: "image/jpeg,image/png,image/webp", required: true }] },
    "image-crop": { title: "Crop images", description: "Crop your photos into square, portrait and landscape formats.", endpoint: "/api/image/crop", fields: [{ type: "file", name: "file", label: "Choose an image (JPG, PNG or WEBP; up to 15 MB)", accept: "image/jpeg,image/png,image/webp", required: true }, { type: "select", name: "ratio", label: "Crop ratio", options: ["1:1","4:5","9:16","16:9","3:2"] }, { type: "select", name: "position", label: "Crop position", options: ["centre","north","south","west","east"] }] },
    "image-transform": { title: "Rotate and flip images", description: "Rotate your photos and flip them horizontally or vertically.", endpoint: "/api/image/transform", fields: [{ type: "file", name: "file", label: "Choose an image (JPG, PNG or WEBP; up to 15 MB)", accept: "image/jpeg,image/png,image/webp", required: true }, { type: "select", name: "degrees", label: "Rotate image", options: ["0","90","180","270"] }, { type: "select", name: "flip", label: "Flip image", options: ["none","horizontal","vertical","both"] }] },
    "pdf-ocr": { title: "OCR: Extract text from PDF and images", description: "Recognize text in scanned PDF documents and images. Processing runs in your browser.", clientOnly: true, ocr: true, fields: [{ type: "file", name: "file", label: "Choose a PDF or JPG, PNG or WEBP image (up to 15 MB; PDF up to 10 pages)", accept: "application/pdf,image/jpeg,image/png,image/webp", required: true }, { type: "select", name: "language", label: "Document language", options: ["spa","eng","spa+eng"] }] }
  });
}

const englishToolCopy = {
  "remove-bg": ["Remove image background", "Remove an image background and download a transparent PNG.", ["Choose an image (JPG, PNG or WEBP; up to 15 MB)"]],
  "image-convert": ["Convert images", "Convert your images to another file format.", ["Choose an image", "Output format"]],
  "image-compress": ["Compress images", "Reduce the size of your image files.", ["Choose an image"]],
  "image-resize": ["Resize and crop images", "Crop photos to exact dimensions for documents, printing and social media.", ["Choose an image (JPG, PNG or WEBP; up to 15 MB)"]],
  "image-crop": ["Crop images", "Crop your photos into square, portrait and landscape formats.", ["Choose an image", "Crop ratio", "Crop position"]],
  "image-transform": ["Rotate and flip images", "Rotate your photos and flip them horizontally or vertically.", ["Choose an image", "Rotate image", "Flip image"]],
  "pdf-merge": ["Merge PDF files", "Combine two or more PDF documents into a single file.", ["Choose PDF files"]],
  "pdf-split": ["Split PDF", "Extract a page range from a PDF document.", ["Choose a PDF file", "First page", "Last page"]],
  "pdf-delete": ["Delete and rearrange PDF pages", "Remove pages and rearrange your PDF using page previews.", ["Choose a PDF file"]],
  "pdf-rotate": ["Rotate PDF", "Rotate all pages in your PDF document.", ["Choose a PDF file", "Rotation"]],
  "pdf-sign": ["Sign PDF", "Add signatures, initials, dates, text and logos to your PDF document.", ["Choose a PDF file"]],
  "pdf-word": ["Convert PDF to Word", "Convert PDF files into editable Word documents.", ["Choose a PDF (up to 30 pages)"]],
  "pdf-images": ["Convert PDF to images", "Convert each PDF page to JPG or PNG and download them in a ZIP file.", ["Choose a PDF (up to 30 pages)", "Image format"]],
  "pdf-compress": ["Compress PDF", "Try to reduce the size of your PDF file.", ["Choose a PDF file"]],
  "jpg-pdf": ["JPG to PDF", "Convert multiple JPG images into a single PDF file.", ["Choose JPG images (up to 10)"]],
  "pdf-unlock": ["Unlock PDF", "Remove opening-password protection using a password you know.", ["Choose a PDF file (up to 25 MB)", "Enter the current PDF password"]],
  "pdf-ocr": ["OCR: Extract text from PDF and images", "Recognize text in scanned PDF documents and images. Processing runs in your browser.", ["Choose a PDF or JPG, PNG or WEBP image (up to 15 MB; PDF up to 10 pages)", "Document language"]],
  "pdf-protect": ["Protect PDF", "Protect your PDF document with a password.", ["Choose a PDF file", "Enter password", "Confirm password"]],
  "qr": ["Create a QR code", "Generate a QR code from a link or text.", ["Enter a link or text"]],
  "zip": ["Create ZIP files", "Bundle up to five files into a single ZIP archive.", ["Choose your files"]],
  "percentage-calculator": ["Percentage calculator", "Calculate percentages, discounts, increases and decreases directly in your browser.", []],
  "word-counter": ["Word and character counter", "Count words, characters with and without spaces, sentences and paragraphs instantly in your browser.", []],
  "password-generator": ["Password generator", "Create strong random passwords directly in your browser.", []],
  "unit-converter": ["Unit converter", "Convert length, weight and temperature units in your browser.", []],
  "text-compare": ["Compare texts", "Compare two text passages and identify added or removed lines.", []],
  "invoice-generator": ["Invoice generator", "Create a simple invoice and save it as a PDF.", []],
  "audio-convert": ["Convert audio", "Convert audio files between MP3, WAV, OGG, AAC, M4A and FLAC.", ["Choose an audio file (up to 50 MB)", "Output format"]],
  "media-convert": ["Convert audio and video", "Convert media files to supported formats.", ["Choose a media file", "Output format"]],
  "media-cut": ["Trim video", "Preview your video and select the segment you want to keep. The result is saved as MP4.", ["Choose a video file"]],
  "media-audio": ["Extract audio", "Extract the audio track from a media file and save it as MP3.", ["Choose a media file"]],
  "audio-cut": ["Trim audio", "View the audio waveform and select the segment you want to save as MP3.", ["Choose an audio or video file"]],
  "audio-compress": ["Compress audio", "Reduce audio file size by converting it to MP3.", ["Choose an audio file", "Audio quality"]],
  "video-compress": ["Compress video", "Reduce video file size and export it as MP4.", ["Choose a video file", "Compression level"]],
  "video-resize": ["Resize video for social media", "Prepare your video for TikTok, Reels, Shorts, Instagram, Facebook or YouTube.", ["Choose a video (up to 50 MB)", "Platform and format", "Frame adjustment"]],
  "video-merge": ["Merge videos online", "Combine two to five video clips into one MP4 file. Clips are normalized to a horizontal HD format.", ["Choose 2 to 5 videos (up to 50 MB each)"]],
};
if (isEnglish) {
  Object.entries(englishToolCopy).forEach(([id, copy]) => {
    const tool = definitions[id];
    if (!tool) return;
    tool.title = copy[0];
    tool.description = copy[1];
    tool.fields = tool.fields.map((field, index) => ({ ...field, label: copy[2][index] || field.label }));
  });
}
const catalog = document.getElementById("catalog");
const workspace = document.getElementById("workspace");
const fields = document.getElementById("fields");
const form = document.getElementById("toolForm");
const message = document.getElementById("message");
const search = document.getElementById("search");
let currentTool = null;

function openTool(id) {

async function renderPdfPreview(file, container, fileIndex) {
  const status = document.querySelector(".pdf-preview-status");
  status.textContent = (isEnglish ? "Loading: " : "Cargando: ") + file.name;

  const pdfData = await file.arrayBuffer();
  // Cargar la versión local de PDF.js; no depender de una variable global inexistente.
  const pdfjsLib = await import("/pdfjs/pdf.mjs");
  pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.mjs";
  const pdf = await pdfjsLib.getDocument({
    data: pdfData,
    isEvalSupported: false
  }).promise;

  const fileSection = document.createElement("div");
  fileSection.className = "pdf-file-preview";

  const heading = document.createElement("h4");
  heading.textContent = file.name + " (" + pdf.numPages + (isEnglish ? " pages)" : " páginas)");
  fileSection.appendChild(heading);

  const pages = document.createElement("div");
  pages.className = "pdf-pages";
  fileSection.appendChild(pages);
  container.appendChild(fileSection);

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 0.35 });

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");

    canvas.width = viewport.width;
    canvas.height = viewport.height;

    await page.render({
      canvasContext: context,
      viewport: viewport
    }).promise;

    const card = document.createElement("div");
    card.className = "pdf-page";
    card.draggable = id === "pdf-merge" || id === "pdf-delete";
    card.dataset.pageNumber = pageNumber;
    card.dataset.fileIndex = fileIndex;

    if (id === "pdf-delete" || id === "pdf-blank") {
      card.setAttribute("role", "button");
      card.setAttribute("tabindex", "0");
      card.setAttribute("aria-pressed", "false");
      const toggleSelection = () => {
        card.classList.toggle("selected");
        const selected = card.classList.contains("selected");
        card.setAttribute("aria-pressed", String(selected));
        const count = document.querySelectorAll("#pdfPreviewContent .pdf-page.selected").length;
        const counter = document.getElementById("pdfSelectedCount");
        if (counter) counter.textContent = count + (count === 1 ? (isEnglish ? " page selected" : " página seleccionada") : (isEnglish ? " pages selected" : " páginas seleccionadas"));
      };
      card.addEventListener("click", toggleSelection);
      card.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          toggleSelection();
        }
      });
    }

card.addEventListener("dragstart", event => {
  event.dataTransfer.setData("text/plain", "");
  window.draggedPdfPage = card;
});

card.addEventListener("dragend", () => {
  window.draggedPdfPage = null;
});

card.addEventListener("dragover", event => {
  event.preventDefault();
});

card.addEventListener("drop", event => {
  event.preventDefault();
  event.stopPropagation();

  const draggedPage = window.draggedPdfPage;

  if (draggedPage && draggedPage !== card) {
    card.parentElement.insertBefore(draggedPage, card);

    card.parentElement.querySelectorAll(".pdf-page").forEach((page, index) => {
      page.querySelector("span").textContent = (isEnglish ? "Page " : "Página ") + (index + 1);
    });
  }
});

    const label = document.createElement("span");
   label.textContent = (isEnglish ? "Page " : "Página ") + (container.querySelectorAll(".pdf-page").length + 1);

    if (id === "pdf-blank") {
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let markedPixels = 0;
      for (let p = 0; p < pixels.length; p += 16) {
        if (pixels[p + 3] > 16 && (pixels[p] < 245 || pixels[p + 1] < 245 || pixels[p + 2] < 245)) markedPixels++;
      }
      const sampledPixels = Math.ceil((pixels.length / 4) / 4);
      const inkRatio = markedPixels / Math.max(1, sampledPixels);
      if (inkRatio < 0.0015) {
        card.classList.add("selected");
        card.setAttribute("aria-pressed", "true");
        card.title = isEnglish ? "Possible blank page — selected for removal. Click to keep it." : "Posible página en blanco: marcada para eliminar. Haz clic para conservarla.";
      } else {
        card.title = isEnglish ? "Page appears to contain content. Click to mark it if needed." : "La página parece tener contenido. Haz clic para marcarla si es necesario.";
      }
    }
    card.appendChild(canvas);
    card.appendChild(label);
    pages.appendChild(card);
  }

  if (id === "pdf-blank") {
    const count = document.querySelectorAll("#pdfPreviewContent .pdf-page.selected").length;
    const counter = document.getElementById("pdfSelectedCount");
    if (counter) counter.textContent = count + (isEnglish ? " possible blank page(s) selected. Review before removing." : " posible(s) página(s) en blanco marcada(s). Revisa antes de eliminarlas.");
    status.textContent = isEnglish ? "Analysis complete. Review the highlighted pages; click any page to change its selection." : "Análisis terminado. Revisa las páginas marcadas; haz clic en cualquiera para cambiar su selección.";
  } else {
    status.textContent = isEnglish ? "Preview loaded successfully." : "Vista previa cargada correctamente.";
  }
}

  const tool = definitions[id];
  if (!tool) return;
  currentTool = tool;
  document.getElementById("submit").hidden = Boolean(tool.interactiveTool);
  document.getElementById("toolTitle").textContent = tool.title;
  document.getElementById("toolDescription").textContent = tool.description;
  fields.parentElement.appendChild(document.getElementById("submit"));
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
        const videoLabels = isEnglish ? {
          vertical: "TikTok · Reels · Shorts (9:16 · 1080 × 1920)",
          square: "Instagram · Facebook (1:1 · 1080 × 1080)",
          landscape: "YouTube · landscape (16:9 · 1920 × 1080)",
          portrait: "Compact vertical (9:16 · 720 × 1280)",
          hd: "HD landscape (16:9 · 1280 × 720)",
          fullhd: "Full HD landscape (16:9 · 1920 × 1080)"
        } : {
          vertical: "TikTok · Reels · Shorts (9:16 · 1080 × 1920)",
          square: "Instagram · Facebook (1:1 · 1080 × 1080)",
          landscape: "YouTube · horizontal (16:9 · 1920 × 1080)",
          portrait: "Vertical compacto (9:16 · 720 × 1280)",
          hd: "Horizontal HD (16:9 · 1280 × 720)",
          fullhd: "Horizontal Full HD (16:9 · 1920 × 1080)"
        };
        opt.textContent = id === "video-resize" && field.name === "preset"
          ? videoLabels[option]
          : id === "video-resize" && field.name === "mode"
            ? (isEnglish ? (option === "fit" ? "Fit entire video (may add bars)" : "Fill frame (crops edges)") : (option === "fit" ? "Mostrar video completo (puede dejar bandas)" : "Llenar el marco (recorta los bordes)"))
            : field.name === "mode"
              ? (option === "editable" ? (isEnglish ? "Editable text" : "Texto editable") : (isEnglish ? "Keep layout" : "Conservar diseño"))
              : id === "image-crop" && field.name === "ratio"
                ? (isEnglish ? {"1:1":"Square 1:1","4:5":"Portrait 4:5 · Instagram","9:16":"Story / Reel 9:16","16:9":"Landscape 16:9","3:2":"Photo 3:2"} : {"1:1":"Cuadrada 1:1","4:5":"Vertical 4:5 · Instagram","9:16":"Historia / Reel 9:16","16:9":"Horizontal 16:9","3:2":"Foto 3:2"})[option] || option
                : id === "image-crop" && field.name === "position"
                  ? (isEnglish ? {centre:"Centre",north:"Top",south:"Bottom",west:"Left",east:"Right"} : {centre:"Centro",north:"Parte superior",south:"Parte inferior",west:"Lado izquierdo",east:"Lado derecho"})[option] || option
                  : id === "image-transform" && field.name === "degrees"
                    ? (isEnglish ? {"0":"No rotation","90":"90° clockwise","180":"180°","270":"90° counterclockwise"} : {"0":"Sin giro","90":"90° a la derecha","180":"180°","270":"90° a la izquierda"})[option] || option
                    : id === "image-transform" && field.name === "flip"
                      ? (isEnglish ? {none:"No flip",horizontal:"Horizontal",vertical:"Vertical",both:"Horizontal and vertical"} : {none:"Sin volteo",horizontal:"Horizontal",vertical:"Vertical",both:"Horizontal y vertical"})[option] || option
                      : id === "pdf-ocr" && field.name === "language"
                        ? (isEnglish ? {spa:"Spanish",eng:"English","spa+eng":"Spanish and English"} : {spa:"Español",eng:"Inglés","spa+eng":"Español e inglés"})[option] || option
                        : option.toUpperCase();
        input.appendChild(opt);
      });

    } else {
      input = document.createElement("input");
      input.type = field.type === "password" ? "password" : field.type;
      if (field.accept) input.accept = field.accept;
      if (field.multiple) input.multiple = true;
      if (field.placeholder) input.placeholder = field.placeholder;
      if (field.value !== undefined) input.value = field.value;
    }
    input.name = field.name;
    input.required = Boolean(field.required) && id !== "video-merge";
    wrapper.appendChild(input);
    fields.appendChild(wrapper);

    // Las herramientas con selección múltiple conservan los archivos
    // anteriores cuando el usuario vuelve a abrir el selector.
    if (field.multiple && id !== "video-merge") {
      const accumulatedFiles = [];
      const maxFiles = id === "zip" ? 5 : 10;

      input.addEventListener("change", () => {
        const incomingFiles = Array.from(input.files || []);

        for (const file of incomingFiles) {
          const duplicate = accumulatedFiles.some(existing =>
            existing.name === file.name &&
            existing.size === file.size &&
            existing.lastModified === file.lastModified
          );

          if (duplicate) continue;

          if (accumulatedFiles.length >= maxFiles) {
            message.className = "message error";
            message.textContent = (isEnglish ? "You can select up to " : "Puedes seleccionar máximo ") + maxFiles + (isEnglish ? " files." : " archivos.");
            break;
          }

          accumulatedFiles.push(file);
        }

        const transfer = new DataTransfer();
        accumulatedFiles.forEach(file => transfer.items.add(file));
        input.files = transfer.files;

        if (accumulatedFiles.length) {
          message.className = "message";
          message.textContent = "";
        }
      });
    }
  });

if (id === "pdf-ocr") {
  const panel = document.createElement("section");
  panel.className = "pdf-ocr-panel";
  panel.innerHTML =
    '<p class="pdf-preview-status">' + (isEnglish ? "Your file is processed locally in this browser. Scanned PDFs are converted page by page." : "Tu archivo se procesa localmente en este navegador. Los PDF escaneados se revisan página por página.") + '</p>' +
    '<p class="pdf-ocr-status" aria-live="polite"></p>' +
    '<label for="pdfOcrResult">' + (isEnglish ? "Recognized text" : "Texto reconocido") + '</label>' +
    '<textarea id="pdfOcrResult" rows="12" style="width:100%;min-height:240px" placeholder="' + (isEnglish ? "The recognized text will appear here..." : "Aquí aparecerá el texto reconocido...") + '"></textarea>' +
    '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px">' +
      '<button type="button" class="primary pdf-ocr-copy">' + (isEnglish ? "Copy text" : "Copiar texto") + '</button>' +
      '<button type="button" class="primary pdf-ocr-download">' + (isEnglish ? "Download TXT" : "Descargar TXT") + '</button>' +
    '</div>';
  fields.appendChild(panel);
  fields.insertBefore(document.getElementById("submit"), panel);
  const result = panel.querySelector("#pdfOcrResult");
  panel.querySelector(".pdf-ocr-copy").addEventListener("click", async () => {
    if (!result.value.trim()) return;
    try {
      await navigator.clipboard.writeText(result.value);
      panel.querySelector(".pdf-ocr-status").textContent = isEnglish ? "Text copied." : "Texto copiado.";
    } catch {
      result.select();
      document.execCommand("copy");
      panel.querySelector(".pdf-ocr-status").textContent = isEnglish ? "Select and copy the text if automatic copying is unavailable." : "Selecciona y copia el texto si la copia automática no está disponible.";
    }
  });
  panel.querySelector(".pdf-ocr-download").addEventListener("click", () => {
    if (!result.value.trim()) return;
    const blob = new Blob([result.value], {type:"text/plain;charset=utf-8"});
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "texto-extraido-nappix.txt";
    link.click();
    URL.revokeObjectURL(url);
  });
}

if (id === "video-merge") {
  const sourceInput = fields.querySelector('input[type="file"][name="files"]');
  const sourceWrapper = sourceInput.closest(".field");
  sourceWrapper.classList.add("video-merge-source");
  sourceInput.required = false;

  const panel = document.createElement("section");
  panel.className = "video-merge-panel";
  panel.innerHTML =
    '<div class="video-merge-drop" tabindex="0" role="button" aria-label="' + (isEnglish ? "Select or drag videos" : "Seleccionar o arrastrar videos") + '">' +
      '<div class="video-merge-drop-icon">🎬</div>' +
      '<strong>' + (isEnglish ? "Drag your videos here" : "Arrastra tus videos aquí") + '</strong>' +
      '<span>' + (isEnglish ? "Or click to browse · 2 to 5 videos · up to 50 MB each" : "O haz clic para buscarlos · de 2 a 5 videos · máximo 50 MB cada uno") + '</span>' +
    '</div>' +
    '<button type="button" class="video-merge-add">' + (isEnglish ? "+ Add videos" : "+ Agregar videos") + '</button>' +
    '<div class="video-merge-list" aria-live="polite"></div>' +
    '<p class="video-merge-count">' + (isEnglish ? "No videos selected." : "Aún no has seleccionado videos.") + '</p>' +
    '<p class="video-merge-order-help">' + (isEnglish ? "Drag each clip by its handle to set the final order. The first clip will appear first in the merged video." : "Arrastra cada clip desde el símbolo de puntos para organizar el orden. El primer video de la lista aparecerá primero en el resultado.") + '</p>';
  fields.appendChild(panel);

  const dropZone = panel.querySelector(".video-merge-drop");
  const addButton = panel.querySelector(".video-merge-add");
  const list = panel.querySelector(".video-merge-list");
  const count = panel.querySelector(".video-merge-count");
  let orderedVideos = [];
  let previewUrls = [];
  let draggedIndex = -1;
  const maxVideoBytes = 50 * 1024 * 1024;
  const validVideo = file => {
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    return file.type.startsWith("video/") || ["mp4","m4v","mov","mkv","avi","webm","wmv","mpg","mpeg","3gp","ogv"].includes(ext);
  };
  function syncVideoFiles() {
    const transfer = new DataTransfer();
    orderedVideos.forEach(file => transfer.items.add(file));
    sourceInput.files = transfer.files;
  }
  function renderVideoList() {
    previewUrls.forEach(url => URL.revokeObjectURL(url));
    previewUrls = [];
    list.innerHTML = "";
    orderedVideos.forEach((file, index) => {
      const item = document.createElement("div");
      item.className = "video-merge-item";
      item.draggable = true;
      item.dataset.index = String(index);
      const handle = document.createElement("div");
      handle.className = "video-merge-handle";
      handle.textContent = "⠿";
      handle.title = isEnglish ? "Drag to reorder" : "Arrastra para ordenar";
      const video = document.createElement("video");
      video.className = "video-merge-thumb";
      video.muted = true;
      video.playsInline = true;
      video.preload = "metadata";
      const url = URL.createObjectURL(file);
      previewUrls.push(url);
      video.src = url;
      const details = document.createElement("div");
      const name = document.createElement("div");
      name.className = "video-merge-name";
      name.textContent = (index + 1) + ". " + file.name;
      const size = document.createElement("div");
      size.className = "video-merge-size";
      size.textContent = (file.size / (1024 * 1024)).toFixed(2) + " MB";
      details.append(name, size);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "video-merge-remove";
      remove.textContent = "×";
      remove.setAttribute("aria-label", (isEnglish ? "Remove " : "Quitar ") + file.name);
      remove.addEventListener("click", () => {
        orderedVideos.splice(index, 1);
        syncVideoFiles();
        renderVideoList();
      });
      item.append(handle, video, details, remove);
      item.addEventListener("dragstart", event => {
        draggedIndex = index;
        item.classList.add("is-dragging");
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(index));
      });
      item.addEventListener("dragend", () => {
        draggedIndex = -1;
        item.classList.remove("is-dragging");
      });
      item.addEventListener("dragover", event => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      });
      item.addEventListener("drop", event => {
        event.preventDefault();
        event.stopPropagation();
        const from = draggedIndex;
        const to = index;
        if (from < 0 || from === to) return;
        const moved = orderedVideos.splice(from, 1)[0];
        orderedVideos.splice(to, 0, moved);
        syncVideoFiles();
        renderVideoList();
      });
      list.appendChild(item);
    });
    count.textContent = orderedVideos.length + (isEnglish ? " of 5 videos selected" : " de 5 videos seleccionados") +
      (orderedVideos.length < 2 ? (isEnglish ? " · Select at least 2." : " · Selecciona al menos 2.") : "");
    syncVideoFiles();
  }
  function addVideoFiles(files) {
    const incoming = Array.from(files || []);
    const accepted = [];
    for (const file of incoming) {
      if (!validVideo(file)) {
        message.className = "message error";
        message.textContent = (isEnglish ? "Unsupported video format: " : "Formato de video no compatible: ") + file.name;
        continue;
      }
      if (file.size > maxVideoBytes) {
        message.className = "message error";
        message.textContent = (isEnglish ? "This video exceeds 50 MB: " : "Este video supera los 50 MB: ") + file.name;
        continue;
      }
      if (orderedVideos.length + accepted.length >= 5) {
        message.className = "message error";
        message.textContent = isEnglish ? "You can select up to 5 videos." : "Puedes seleccionar máximo 5 videos.";
        break;
      }
      if (!orderedVideos.some(existing => existing.name === file.name && existing.size === file.size && existing.lastModified === file.lastModified)) accepted.push(file);
    }
    orderedVideos = orderedVideos.concat(accepted);
    renderVideoList();
    if (accepted.length) {
      message.className = "message";
      message.textContent = "";
    }
  }
  sourceInput.addEventListener("change", () => {
    addVideoFiles(sourceInput.files);
  });
  dropZone.addEventListener("click", () => sourceInput.click());
  dropZone.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      sourceInput.click();
    }
  });
  addButton.addEventListener("click", () => sourceInput.click());
  ["dragenter","dragover"].forEach(type => dropZone.addEventListener(type, event => {
    event.preventDefault();
    dropZone.classList.add("is-over");
  }));
  ["dragleave","drop"].forEach(type => dropZone.addEventListener(type, event => {
    event.preventDefault();
    dropZone.classList.remove("is-over");
  }));
  dropZone.addEventListener("drop", event => addVideoFiles(event.dataTransfer.files));
  renderVideoList();
}

if (id === "password-generator") {
 const p=document.createElement("section");p.className="percentage-calculator";
 p.innerHTML='<label>'+ (isEnglish?"Password length":"Longitud de la contraseña") +'</label><input id="pg-len" type="number" min="8" max="64" value="16" style="width:100%;padding:12px"><div style="display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin:14px 0"><label><input id="pg-u" type="checkbox" checked> '+(isEnglish?"Uppercase":"Mayúsculas")+'</label><label><input id="pg-l" type="checkbox" checked> '+(isEnglish?"Lowercase":"Minúsculas")+'</label><label><input id="pg-n" type="checkbox" checked> '+(isEnglish?"Numbers":"Números")+'</label><label><input id="pg-s" type="checkbox" checked> '+(isEnglish?"Symbols":"Símbolos")+'</label></div><input id="pg-out" readonly style="width:100%;padding:14px;font:600 18px monospace"><button type="button" class="primary-button" id="pg-new">'+(isEnglish?"Generate password":"Generar contraseña")+'</button> <button type="button" class="primary-button" id="pg-copy">'+(isEnglish?"Copy":"Copiar")+'</button><p style="font-size:13px;color:var(--muted)">'+(isEnglish?"Generated locally; never sent to ÑAPPIX.":"Se genera localmente; nunca se envía a ÑAPPIX.")+'</p>';
 fields.appendChild(p);
 const make=()=>{const sets=[];if(p.querySelector("#pg-u").checked)sets.push("ABCDEFGHJKLMNPQRSTUVWXYZ");if(p.querySelector("#pg-l").checked)sets.push("abcdefghijkmnopqrstuvwxyz");if(p.querySelector("#pg-n").checked)sets.push("23456789");if(p.querySelector("#pg-s").checked)sets.push("!@#$%^&*()-_=+[]{}?");if(!sets.length){message.textContent=isEnglish?"Select a character type.":"Selecciona un tipo de carácter.";return;}const pool=sets.join(""),len=Math.max(8,Math.min(64,Number(p.querySelector("#pg-len").value)||16)),buf=new Uint32Array(len);crypto.getRandomValues(buf);let out=Array.from(buf,n=>pool[n%pool.length]);sets.forEach((set,i)=>out[i]=set[buf[i]%set.length]);for(let i=out.length-1;i>0;i--){const r=new Uint32Array(1);crypto.getRandomValues(r);const j=r[0]%(i+1);[out[i],out[j]]=[out[j],out[i]];}p.querySelector("#pg-out").value=out.join("");message.className="message success";message.textContent=isEnglish?"Password generated.":"Contraseña generada.";};
 p.querySelector("#pg-new").onclick=make;p.querySelector("#pg-copy").onclick=async()=>{const v=p.querySelector("#pg-out").value;if(!v)return;try{await navigator.clipboard.writeText(v);message.textContent=isEnglish?"Copied.":"Copiada.";message.className="message success";}catch{p.querySelector("#pg-out").select();message.textContent=isEnglish?"Select and copy the password.":"Selecciona y copia la contraseña.";}};make();
}
if (id === "unit-converter") {
 const p=document.createElement("section");p.className="percentage-calculator";
 p.innerHTML='<label>'+ (isEnglish?"Category":"Categoría") +'</label><select id="uc-cat" style="width:100%;padding:12px"><option value="length">'+(isEnglish?"Length":"Longitud")+'</option><option value="weight">'+(isEnglish?"Weight":"Peso")+'</option><option value="temp">'+(isEnglish?"Temperature":"Temperatura")+'</option></select><div class="percentage-inputs"><div><label>'+ (isEnglish?"Value":"Valor") +'</label><input id="uc-val" type="number" step="any" value="1"></div><div><label>'+ (isEnglish?"From":"De") +'</label><select id="uc-from"></select></div><div><label>'+ (isEnglish?"To":"A") +'</label><select id="uc-to"></select></div></div><div class="percentage-result"><span>'+ (isEnglish?"Result":"Resultado") +'</span><strong id="uc-result">—</strong></div>';
 fields.appendChild(p);
 const units={length:{m:1,km:1000,cm:.01,mm:.001,mi:1609.344,ft:.3048,in:.0254},weight:{kg:1,g:.001,mg:.000001,lb:.45359237,oz:.028349523125},temp:{C:0,F:1,K:2}},names={m:"m",km:"km",cm:"cm",mm:"mm",mi:"mi",ft:"ft",in:"in",kg:"kg",g:"g",mg:"mg",lb:"lb",oz:"oz",C:"°C",F:"°F",K:"K"};
 const cat=p.querySelector("#uc-cat"),from=p.querySelector("#uc-from"),to=p.querySelector("#uc-to"),val=p.querySelector("#uc-val"),out=p.querySelector("#uc-result");
 function calc(){const n=Number(val.value);if(!Number.isFinite(n)||val.value===""){out.textContent="—";return;}let result;if(cat.value==="temp"){const c=from.value==="C"?n:from.value==="F"?(n-32)*5/9:n-273.15;result=to.value==="C"?c:to.value==="F"?c*9/5+32:c+273.15;}else result=n*units[cat.value][from.value]/units[cat.value][to.value];out.textContent=new Intl.NumberFormat(isEnglish?"en-US":"es-CO",{maximumFractionDigits:8}).format(result)+" "+names[to.value];}
 function fill(){const keys=Object.keys(units[cat.value]);[from,to].forEach(sel=>{sel.innerHTML="";keys.forEach(k=>{const o=document.createElement("option");o.value=k;o.textContent=names[k];sel.appendChild(o);});});if(keys.length>1)to.selectedIndex=1;calc();}
 cat.onchange=fill;[from,to,val].forEach(el=>{el.addEventListener("input",calc);el.addEventListener("change",calc);});fill();
}
if (id === "text-compare") {
 const p=document.createElement("section");p.className="percentage-calculator";
 p.innerHTML='<div class="percentage-inputs"><div><label>'+(isEnglish?"Original text":"Texto original")+'</label><textarea id="tc-a" rows="9" style="width:100%;padding:12px"></textarea></div><div><label>'+(isEnglish?"New text":"Texto nuevo")+'</label><textarea id="tc-b" rows="9" style="width:100%;padding:12px"></textarea></div></div><button type="button" class="primary-button" id="tc-go">'+(isEnglish?"Compare texts":"Comparar textos")+'</button><p id="tc-count" aria-live="polite"></p><div id="tc-out"></div><p style="font-size:13px;color:var(--muted)">'+(isEnglish?"Text stays in your browser.":"El texto permanece en tu navegador.")+'</p>';
 fields.appendChild(p);
 p.querySelector("#tc-go").onclick=()=>{const a=p.querySelector("#tc-a").value.split(/\\r?\\n/),b=p.querySelector("#tc-b").value.split(/\\r?\\n/),as=new Set(a),bs=new Set(b),removed=a.filter(x=>!bs.has(x)),added=b.filter(x=>!as.has(x)),out=p.querySelector("#tc-out");out.innerHTML="";[[isEnglish?"Removed lines":"Líneas eliminadas",removed,"#fff0f0"],[isEnglish?"Added lines":"Líneas añadidas",added,"#eafff4"]].forEach(([title,items,color])=>{const h=document.createElement("h3");h.textContent=title;out.appendChild(h);if(!items.length){const q=document.createElement("p");q.textContent=isEnglish?"None":"Ninguna";out.appendChild(q);}items.forEach(line=>{const q=document.createElement("p");q.textContent=line;q.style.cssText="padding:8px;background:"+color+";border-radius:7px";out.appendChild(q);});});p.querySelector("#tc-count").textContent=removed.length+" "+(isEnglish?"removed":"eliminadas")+" · "+added.length+" "+(isEnglish?"added":"añadidas");};
}
if (id === "pdf-sign" || id === "pdf-edit") {
  const panel = document.createElement("section");
  panel.className = "pdf-sign-editor";
  panel.innerHTML = '<style>.pdf-sign-editor{color:#25213a}.pdf-sign-toolbar{display:flex;gap:8px;flex-wrap:wrap;margin:14px 0}.pdf-sign-btn{border:0;border-radius:9px;padding:10px 13px;background:#eee9fb;color:#4321a5;font-weight:700;cursor:pointer}.pdf-sign-btn.primary{background:#7046e8;color:#fff}.pdf-sign-btn:disabled{opacity:.5;cursor:not-allowed}.pdf-sign-drop{border:2px dashed #c9b9f3;border-radius:14px;padding:22px;text-align:center;background:#faf9ff}.pdf-sign-drop input{max-width:100%}.pdf-sign-help{font-size:13px;color:#716b82;line-height:1.55}.pdf-sign-pages{display:grid;gap:18px;margin-top:18px}.pdf-sign-page{position:relative;margin:auto;width:min(100%,760px);background:#fff;border:1px solid #ded8ed;box-shadow:0 4px 18px #35205b14;line-height:0}.pdf-sign-page canvas{display:block;width:100%;height:auto}.pdf-sign-overlay{position:absolute;box-sizing:border-box;border:1px dashed #7046e8;background:#7046e814;display:flex;align-items:center;justify-content:center;cursor:move;touch-action:none;min-width:34px;min-height:24px;line-height:1.1}.pdf-sign-overlay img{max-width:100%;max-height:100%;object-fit:contain;pointer-events:none}.pdf-sign-overlay span{font:14px Arial,sans-serif;color:#17132a;overflow:hidden;pointer-events:none}.pdf-sign-overlay.selected{border:2px solid #23bfb2;background:#23bfb214}.pdf-sign-resize{position:absolute;right:-7px;bottom:-7px;width:15px;height:15px;border-radius:50%;background:#23bfb2;border:2px solid white;cursor:nwse-resize}.pdf-sign-page-label{position:absolute;top:7px;left:8px;background:#4321a5;color:#fff;border-radius:6px;padding:5px 8px;font:12px Arial,sans-serif}.pdf-sign-draw{display:grid;gap:8px;padding:14px;margin-top:12px;background:#faf9fd;border:1px solid #e9e4f2;border-radius:12px}.pdf-sign-draw canvas{width:100%;max-width:520px;height:130px;background:#fff;border:1px solid #dcd5eb;border-radius:8px;touch-action:none}.pdf-sign-fields{display:flex;gap:8px;flex-wrap:wrap}.pdf-sign-fields input{flex:1;min-width:150px;padding:10px;border:1px solid #ddd6eb;border-radius:8px}.pdf-sign-status{font-size:13px;color:#625d73;margin-top:10px}.pdf-sign-itembar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:12px 0}.pdf-sign-itembar select{padding:9px;border:1px solid #ddd6eb;border-radius:8px}.pdf-sign-editor .pdf-sign-download{margin-top:16px}@media(max-width:600px){.pdf-sign-toolbar .pdf-sign-btn{flex:1 1 42%}.pdf-sign-page{width:100%}}</style>' +
    '<div class="pdf-sign-drop"><strong>' + (isEnglish ? "Upload your PDF" : "Sube tu documento PDF") + '</strong><p class="pdf-sign-help">' + (isEnglish ? "One PDF · up to 25 MB · up to 100 pages" : "Un PDF · máximo 25 MB · hasta 100 páginas") + '</p><input class="pdf-sign-file" type="file" accept="application/pdf,.pdf"></div>' +
    '<div class="pdf-sign-toolbar"><button type="button" class="pdf-sign-btn" data-add="initials">' + (isEnglish ? "＋ Initials" : "＋ Iniciales") + '</button><button type="button" class="pdf-sign-btn" data-add="date">' + (isEnglish ? "＋ Date" : "＋ Fecha") + '</button><button type="button" class="pdf-sign-btn" data-add="text">' + (isEnglish ? "＋ Text" : "＋ Texto") + '</button><button type="button" class="pdf-sign-btn" data-upload="signature">' + (isEnglish ? "Upload signature" : "Subir firma") + '</button><button type="button" class="pdf-sign-btn" data-upload="logo">' + (isEnglish ? "Add logo" : "Añadir logo") + '</button></div>' +
    '<div class="pdf-sign-draw"><strong>' + (isEnglish ? "Create your signature" : "Crea tu firma") + '</strong><p class="pdf-sign-help">' + (isEnglish ? "Draw with your mouse or finger, or type your name to create a signature." : "Dibuja con el mouse o el dedo, o escribe tu nombre para crear una firma.") + '</p><canvas class="pdf-sign-pad" width="900" height="220"></canvas><div class="pdf-sign-fields"><input class="pdf-sign-name" type="text" maxlength="80" placeholder="' + (isEnglish ? "Type your name" : "Escribe tu nombre") + '"><button type="button" class="pdf-sign-btn" data-create="typed">' + (isEnglish ? "Create typed signature" : "Crear firma escrita") + '</button><button type="button" class="pdf-sign-btn" data-create="drawn">' + (isEnglish ? "Use drawing" : "Usar dibujo") + '</button><button type="button" class="pdf-sign-btn" data-clear>' + (isEnglish ? "Clear" : "Limpiar") + '</button></div></div>' +
    '<div class="pdf-sign-itembar"><label>' + (isEnglish ? "Page:" : "Página:") + '</label><select class="pdf-sign-page-select" disabled><option>1</option></select><button type="button" class="pdf-sign-btn" data-remove disabled>' + (isEnglish ? "Remove selected" : "Eliminar elemento seleccionado") + '</button><span class="pdf-sign-help">' + (isEnglish ? "Drag an element to move it; use the turquoise handle to resize." : "Arrastra un elemento para moverlo; usa el punto turquesa para cambiar su tamaño.") + '</span></div>' +
    '<div class="pdf-sign-pages"></div><p class="pdf-sign-status" role="status">' + (isEnglish ? "Choose a PDF to start." : "Selecciona un PDF para comenzar.") + '</p><button type="button" class="pdf-sign-btn primary pdf-sign-download" disabled>' + (isEnglish ? "Download signed PDF" : "Descargar PDF firmado") + '</button>';
  if (id === "pdf-edit") {
    panel.querySelector(".pdf-sign-draw").style.display = "none";
    ["[data-add=initials]", "[data-add=date]", "[data-upload=signature]"].forEach(selector => {
      const button = panel.querySelector(selector);
      if (button) button.style.display = "none";
    });
    const logoButton = panel.querySelector("[data-upload=logo]");
    if (logoButton) logoButton.textContent = isEnglish ? "Add image" : "Añadir imagen";
    const download = panel.querySelector(".pdf-sign-download");
    if (download) download.textContent = isEnglish ? "Download edited PDF" : "Descargar PDF editado";
    const heading = panel.querySelector(".pdf-sign-drop strong");
    if (heading) heading.textContent = isEnglish ? "Upload a PDF to edit" : "Sube un PDF para editar";
  }
  fields.appendChild(panel);  fields.appendChild(panel);
  const fileInput = panel.querySelector(".pdf-sign-file"), pagesHost = panel.querySelector(".pdf-sign-pages"), status = panel.querySelector(".pdf-sign-status");
  const pageSelect = panel.querySelector(".pdf-sign-page-select"), removeButton = panel.querySelector("[data-remove]"), downloadButton = panel.querySelector(".pdf-sign-download"), pad = panel.querySelector(".pdf-sign-pad"), padCtx = pad.getContext("2d");
  let sourceFile = null, pdfPageCount = 0, activePage = 0, selected = null, elements = [], assets = [], drawing = false, lastPoint = null;
  const setStatus = text => { status.textContent = text; };
  const today = () => new Date().toLocaleDateString(isEnglish ? "en-US" : "es-CO");
  const resetPad = () => { padCtx.clearRect(0,0,pad.width,pad.height); };
  resetPad();
  const point = event => { const r=pad.getBoundingClientRect(); return {x:(event.clientX-r.left)*pad.width/r.width,y:(event.clientY-r.top)*pad.height/r.height}; };
  pad.addEventListener("pointerdown", event => { drawing=true; lastPoint=point(event); pad.setPointerCapture(event.pointerId); });
  pad.addEventListener("pointermove", event => { if(!drawing)return; const p=point(event); padCtx.strokeStyle="#20202b";padCtx.lineWidth=5;padCtx.lineCap="round";padCtx.lineJoin="round";padCtx.beginPath();padCtx.moveTo(lastPoint.x,lastPoint.y);padCtx.lineTo(p.x,p.y);padCtx.stroke();lastPoint=p; });
  ["pointerup","pointercancel","lostpointercapture"].forEach(name=>pad.addEventListener(name,()=>{drawing=false;lastPoint=null;}));
  panel.querySelector("[data-clear]").addEventListener("click",resetPad);
  const activeWrap = () => pagesHost.querySelector('.pdf-sign-page[data-page="' + activePage + '"]');
  const renderElements = () => {
    pagesHost.querySelectorAll(".pdf-sign-overlay").forEach(node=>node.remove());
    elements.forEach((item,index)=>{ if(item.page!==activePage)return; const wrap=activeWrap(); if(!wrap)return; const node=document.createElement("div");node.className="pdf-sign-overlay"+(selected===index?" selected":"");node.style.left=(item.x*100)+"%";node.style.top=(item.y*100)+"%";node.style.width=(item.w*100)+"%";node.style.height=(item.h*100)+"%";node.dataset.index=String(index);
      if(item.kind==="image"){const img=document.createElement("img");img.src=item.url;img.alt=isEnglish?"Signature or logo":"Firma o logo";node.appendChild(img);}else{const span=document.createElement("span");span.textContent=item.text;node.appendChild(span);}
      const handle=document.createElement("i");handle.className="pdf-sign-resize";node.appendChild(handle);wrap.appendChild(node);
      node.addEventListener("pointerdown",event=>{event.preventDefault();event.stopPropagation();selected=index;renderElements();const target=pagesHost.querySelector('.pdf-sign-overlay[data-index="' + index + '"]');const box=wrap.getBoundingClientRect();const resizing=event.target.classList.contains("pdf-sign-resize");const startX=event.clientX,startY=event.clientY,old={x:item.x,y:item.y,w:item.w,h:item.h};const move=move=>{const dx=(move.clientX-startX)/box.width,dy=(move.clientY-startY)/box.height;if(resizing){item.w=Math.max(.05,Math.min(1-old.x,old.w+dx));item.h=Math.max(.025,Math.min(1-old.y,old.h+dy));}else{item.x=Math.max(0,Math.min(1-item.w,old.x+dx));item.y=Math.max(0,Math.min(1-item.h,old.y+dy));}target.style.left=(item.x*100)+"%";target.style.top=(item.y*100)+"%";target.style.width=(item.w*100)+"%";target.style.height=(item.h*100)+"%";};const end=()=>{window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",end);};window.addEventListener("pointermove",move);window.addEventListener("pointerup",end,{once:true});
      });
    });
    removeButton.disabled=selected===null; downloadButton.disabled=!sourceFile||elements.length===0;
  };
  const addText = (text,kind) => { if(!sourceFile){setStatus(isEnglish?"Upload a PDF first.":"Primero sube un PDF.");return;} elements.push({page:activePage,kind:"text",text:String(text).slice(0,250),fontSize:kind==="initials"?20:14,x:.12,y:.78,w:.42,h:.07});selected=elements.length-1;renderElements(); };
  const addImageBlob = blob => { if(!sourceFile){setStatus(isEnglish?"Upload a PDF first.":"Primero sube un PDF.");return;} if(assets.length>=5){setStatus(isEnglish?"You can add up to five signature/logo images.":"Puedes añadir máximo cinco imágenes de firma o logo.");return;} const url=URL.createObjectURL(blob);const asset=assets.length;assets.push({blob,url});elements.push({page:activePage,kind:"image",asset,url,x:.12,y:.76,w:.42,h:.10});selected=elements.length-1;renderElements(); };
  panel.querySelector("[data-create=typed]").addEventListener("click",()=>{const name=panel.querySelector(".pdf-sign-name").value.trim();if(!name){setStatus(isEnglish?"Type your name first.":"Escribe tu nombre primero.");return;}const c=document.createElement("canvas");c.width=900;c.height=220;const x=c.getContext("2d");x.clearRect(0,0,c.width,c.height);x.fillStyle="#111";x.font="italic 92px cursive";x.textBaseline="middle";x.fillText(name,24,112,850);c.toBlob(blob=>blob&&addImageBlob(blob),"image/png");});
  panel.querySelector("[data-create=drawn]").addEventListener("click",()=>{const pixels=padCtx.getImageData(0,0,pad.width,pad.height).data;let ink=false;for(let i=3;i<pixels.length;i+=4){if(pixels[i]>0&&pixels[i-1]<245){ink=true;break;}}if(!ink){setStatus(isEnglish?"Draw your signature first.":"Dibuja tu firma primero.");return;}const c=document.createElement("canvas");c.width=pad.width;c.height=pad.height;const x=c.getContext("2d");x.drawImage(pad,0,0);c.toBlob(blob=>blob&&addImageBlob(blob),"image/png");});
  panel.querySelectorAll("[data-add]").forEach(button=>button.addEventListener("click",()=>{const kind=button.dataset.add;if(kind==="date")addText(today(),"text");else if(kind==="initials"){const initials=(panel.querySelector(".pdf-sign-name").value.trim().split(/\s+/).map(x=>x[0]).join("").slice(0,6)||"AB");addText(initials,"initials");}else{const value=window.prompt(isEnglish?"Enter the text to add:":"Escribe el texto que deseas añadir:");if(value)addText(value,"text");}}));
  const uploadImage = kind => {const input=document.createElement("input");input.type="file";input.accept="image/png,image/jpeg";input.onchange=()=>{const file=input.files&&input.files[0];if(!file)return;if(file.size>5*1024*1024){setStatus(isEnglish?"Image limit: 5 MB.":"La imagen no puede superar 5 MB.");return;}createImageBitmap(file).then(bitmap=>{const c=document.createElement("canvas");const scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height));c.width=Math.round(bitmap.width*scale);c.height=Math.round(bitmap.height*scale);c.getContext("2d").drawImage(bitmap,0,0,c.width,c.height);bitmap.close();c.toBlob(blob=>blob&&addImageBlob(blob),"image/png");}).catch(()=>setStatus(isEnglish?"The image could not be opened.":"No se pudo abrir la imagen."));};input.click();};
  panel.querySelectorAll("[data-upload]").forEach(button=>button.addEventListener("click",()=>uploadImage(button.dataset.upload)));
  removeButton.addEventListener("click",()=>{if(selected===null)return;elements.splice(selected,1);selected=null;renderElements();});
  pageSelect.addEventListener("change",()=>{activePage=Number(pageSelect.value)-1;selected=null;renderElements();});
  fileInput.addEventListener("change",async()=>{const file=fileInput.files&&fileInput.files[0];if(!file)return;if(file.size>25*1024*1024){fileInput.value="";setStatus(isEnglish?"PDF limit: 25 MB.":"El PDF no puede superar 25 MB.");return;}sourceFile=file;elements=[];assets.forEach(x=>x&&URL.revokeObjectURL(x.url));assets=[];selected=null;pagesHost.innerHTML="";downloadButton.disabled=true;setStatus(isEnglish?"Loading PDF pages...":"Cargando páginas del PDF...");try{const lib=await import("/pdfjs/pdf.mjs");lib.GlobalWorkerOptions.workerSrc="/pdfjs/pdf.worker.mjs";const pdf=await lib.getDocument({data:await file.arrayBuffer(),isEvalSupported:false}).promise;if(pdf.numPages>100)throw new Error(isEnglish?"The PDF has more than 100 pages.":"El PDF supera el límite de 100 páginas.");pdfPageCount=pdf.numPages;pageSelect.innerHTML="";for(let n=1;n<=pdf.numPages;n++){const opt=document.createElement("option");opt.value=String(n);opt.textContent=String(n);pageSelect.appendChild(opt);}pageSelect.disabled=false;for(let n=1;n<=pdf.numPages;n++){const page=await pdf.getPage(n);const scale=Math.min(1.15,720/page.getViewport({scale:1}).width);const viewport=page.getViewport({scale});const wrap=document.createElement("div");wrap.className="pdf-sign-page";wrap.dataset.page=String(n-1);wrap.style.width=viewport.width+"px";const canvas=document.createElement("canvas");canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);wrap.appendChild(canvas);const label=document.createElement("div");label.className="pdf-sign-page-label";label.textContent=(isEnglish?"Page ":"Página ")+n;wrap.appendChild(label);pagesHost.appendChild(wrap);await page.render({canvasContext:canvas.getContext("2d"),viewport}).promise;}activePage=0;pageSelect.value="1";setStatus((isEnglish?"PDF ready · ":"PDF listo · ")+pdf.numPages+(isEnglish?" pages. Add your signature and position it on the page.":" páginas. Añade tu firma y colócala en la página."));renderElements();}catch(error){sourceFile=null;pagesHost.innerHTML="";setStatus(error.message|| (isEnglish?"Could not load the PDF.":"No se pudo cargar el PDF."));}});
  downloadButton.addEventListener("click",async()=>{if(!sourceFile||!elements.length)return;downloadButton.disabled=true;downloadButton.textContent=isEnglish?"Preparing PDF...":"Preparando PDF...";setStatus(isEnglish?"Applying signatures and text...":"Aplicando firmas y textos...");try{const data=new FormData();data.append("file",sourceFile);data.append("elements",JSON.stringify(elements.map(item=>({page:item.page,kind:item.kind,x:item.x,y:item.y,w:item.w,h:item.h,asset:item.asset,text:item.text,fontSize:item.fontSize}))));assets.forEach(item=>{if(item)data.append("assets",item.blob,"firma.png");});const response=await fetch(id === "pdf-edit" ? "/api/pdf/edit" : "/api/pdf/sign",{method:"POST",body:data});if(!response.ok){let error={};try{error=await response.json();}catch{}throw new Error(error.error||(isEnglish?"Could not sign the PDF.":"No se pudo firmar el PDF."));}const blob=await response.blob(),url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download=(sourceFile.name.replace(/\.pdf$/i,"")||"documento")+"-firmado-nappix.pdf";document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);setStatus(isEnglish?"Signed PDF downloaded.":"¡PDF firmado descargado correctamente!");}catch(error){setStatus(error.message);}finally{downloadButton.disabled=false;downloadButton.textContent=isEnglish?"Download signed PDF":"Descargar PDF firmado";}});
}
if (id === "invoice-generator") {
  // Generador de facturas integrado directamente en server.js.
  (function () {
  "use strict";

  function initNappixInvoice(fields, message, isEnglish) {
    if (!fields || !message) return;
    fields.innerHTML = "";
    const root = document.createElement("section");
    root.className = "percentage-calculator nappix-invoice";
    const en = Boolean(isEnglish);
    const t = (es, english) => en ? english : es;
    root.innerHTML = \`
      <style>
        .nappix-invoice{color:#25213a}
        .nappix-invoice .iv-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
        .nappix-invoice .iv-field{min-width:0}
        .nappix-invoice label{display:block;font-size:13px;font-weight:700;margin:0 0 6px}
        .nappix-invoice input,.nappix-invoice select,.nappix-invoice textarea{width:100%;max-width:100%;padding:11px;border:1px solid #e5e0ef;border-radius:9px;font:inherit;background:#fff;color:#25213a}
        .nappix-invoice textarea{min-height:76px;resize:vertical}
        .nappix-invoice .iv-section{margin:22px 0 10px;font-size:16px}
        .nappix-invoice .iv-items{display:grid;gap:9px}
        .nappix-invoice .iv-item{display:grid;grid-template-columns:minmax(0,2fr) .65fr 1fr 1fr 38px;gap:8px;align-items:end;padding:11px;background:#faf9fd;border:1px solid #eeeaf5;border-radius:11px}
        .nappix-invoice .iv-item label{font-size:11px}
        .nappix-invoice .iv-item input{padding:9px}
        .nappix-invoice .iv-actions{display:flex;gap:9px;flex-wrap:wrap;margin-top:13px}
        .nappix-invoice .iv-btn{border:0;border-radius:9px;padding:11px 15px;font:inherit;font-weight:700;cursor:pointer;background:#7046e8;color:#fff}
        .nappix-invoice .iv-btn.secondary{background:#eee9fb;color:#4321a5}
        .nappix-invoice .iv-btn.danger{background:#fff0f0;color:#a32323;padding:9px}
        .nappix-invoice .iv-summary{margin:16px 0 0 auto;max-width:310px;background:#faf9fd;border-radius:12px;padding:14px}
        .nappix-invoice .iv-summary div{display:flex;justify-content:space-between;gap:15px;margin:7px 0;font-size:14px}
        .nappix-invoice .iv-summary .iv-grand{border-top:1px solid #ded8ed;padding-top:11px;font-size:19px;font-weight:800}
        .nappix-invoice .iv-payment-status{margin-top:12px;padding:12px;border:1px solid #e8e3f0;border-radius:10px;background:#faf9fd}
        .nappix-invoice .iv-logo-preview{display:none;max-width:150px;max-height:80px;object-fit:contain;margin-top:9px}
        .nappix-invoice .iv-hint{font-size:12px;color:#77738a;margin:6px 0}
        .nappix-invoice .iv-preview{margin-top:20px;border:1px solid #e8e3f0;border-radius:12px;padding:14px;background:#fff;overflow:auto}
        .nappix-invoice .iv-preview:empty{display:none}
        .nappix-invoice .iv-preview-paper{min-width:520px;max-width:760px;margin:auto;padding:28px;color:#25213a;background:#fff;font:13px Arial,sans-serif}
        .nappix-invoice .iv-preview-paper h2{margin:0;color:#4321a5;font-size:26px}
        .nappix-invoice .iv-preview-paper .iv-head{display:flex;justify-content:space-between;gap:20px;border-bottom:3px solid #7046e8;padding-bottom:18px}
        .nappix-invoice .iv-preview-paper .iv-head img{max-width:120px;max-height:65px;object-fit:contain}
        .nappix-invoice .iv-preview-paper .iv-parties{display:grid;grid-template-columns:1fr 1fr;gap:25px;margin:22px 0}
        .nappix-invoice .iv-preview-paper .iv-parties p{margin:5px 0;white-space:pre-line}
        .nappix-invoice .iv-preview-paper table{width:100%;border-collapse:collapse;margin:20px 0}
        .nappix-invoice .iv-preview-paper th{background:#f0edfc;color:#4321a5}
        .nappix-invoice .iv-preview-paper th,.nappix-invoice .iv-preview-paper td{padding:10px;text-align:left;border-bottom:1px solid #e8e3f0}
        .nappix-invoice .iv-preview-paper .iv-totals{width:260px;margin-left:auto}
        .nappix-invoice .iv-preview-paper .iv-totals div{display:flex;justify-content:space-between;padding:5px 0}
        .nappix-invoice .iv-preview-paper .iv-totals .grand{font-size:18px;font-weight:bold;border-top:2px solid #7046e8;padding-top:10px}
        .nappix-invoice .iv-preview-paper .iv-payment-status{margin:16px 0;padding:11px 13px;border:1px solid #e8e3f0;border-left:4px solid var(--iv-accent,#7046e8);border-radius:8px;background:#faf9fd}
        .nappix-invoice .iv-preview-paper .iv-notes{margin-top:24px;padding:12px;background:#faf9fd;white-space:pre-line}
        .nappix-invoice .iv-disclaimer{font-size:11px;color:#77738a;margin-top:20px}
        .nappix-invoice .iv-template-modern{--iv-accent:#7046e8}
        .nappix-invoice .iv-template-corporate{--iv-accent:#263b59}
        .nappix-invoice .iv-template-creative{--iv-accent:#078b83}
        .nappix-invoice .iv-template-elegant{--iv-accent:#9a7444}
        .nappix-invoice .iv-preview-paper[class*="iv-template-"] h2{color:var(--iv-accent)}
        .nappix-invoice .iv-preview-paper[class*="iv-template-"] .iv-head{border-color:var(--iv-accent)}
        .nappix-invoice .iv-preview-paper[class*="iv-template-"] th{color:var(--iv-accent);background:color-mix(in srgb,var(--iv-accent) 10%,white)}
        .nappix-invoice .iv-preview-paper[class*="iv-template-"] .iv-totals .grand{border-color:var(--iv-accent)}
        @media(max-width:620px){.nappix-invoice .iv-grid{grid-template-columns:1fr}.nappix-invoice .iv-item{grid-template-columns:1fr 1fr}.nappix-invoice .iv-item .iv-desc{grid-column:1/-1}.nappix-invoice .iv-item .iv-remove{grid-column:2}.nappix-invoice .iv-preview-paper{min-width:480px}}
        @media print{body{background:#fff}.nappix-invoice .iv-preview{border:0;padding:0}.nappix-invoice .iv-preview-paper{min-width:0;padding:0}}
      </style>
      <div class="iv-grid">
        <div class="iv-field"><label for="iv-template">\${t("Diseño de factura","Invoice design")}</label><select id="iv-template"><option value="modern">\${t("Moderno","Modern")}</option><option value="corporate">\${t("Corporativo","Corporate")}</option><option value="creative">\${t("Creativo","Creative")}</option><option value="elegant">\${t("Elegante","Elegant")}</option></select></div>
        <div class="iv-field"><label for="iv-document-type">\${t("Tipo de documento","Document type")}</label><select id="iv-document-type"><option value="invoice">\${t("Factura","Invoice")}</option><option value="quote">\${t("Cotización","Quotation")}</option></select></div>
        <div class="iv-field"><label for="iv-currency">\${t("Moneda","Currency")}</label><select id="iv-currency"><option value="COP">COP · Peso colombiano</option><option value="USD">USD · US dollar</option><option value="EUR">EUR · Euro</option></select></div>
        <div class="iv-field"><label for="iv-logo">\${t("Logo (PNG o JPG)","Logo (PNG or JPG)")}</label><input id="iv-logo" type="file" accept="image/png,image/jpeg"><img class="iv-logo-preview" id="iv-logo-preview" alt="Logo preview"><p class="iv-hint">\${t("La imagen se procesa localmente en tu navegador.","The image is processed locally in your browser.")}</p></div>
        <div class="iv-field"><label for="iv-number">\${t("Número de factura","Invoice number")}</label><input id="iv-number" value="001" maxlength="40"></div>
        <div class="iv-field"><label for="iv-date">\${t("Fecha de emisión","Issue date")}</label><input id="iv-date" type="date"></div>
        <div class="iv-field"><label for="iv-due">\${t("Fecha de vencimiento","Due date")}</label><input id="iv-due" type="date"></div>
      </div>
      <h3 class="iv-section">\${t("Datos del emisor / negocio","Seller / business details")}</h3>
      <div class="iv-grid">
        <div class="iv-field"><label for="iv-seller">\${t("Nombre o razón social *","Name or business name *")}</label><input id="iv-seller" maxlength="120"></div>
        <div class="iv-field"><label for="iv-nit">\${t("NIT / identificación","Tax ID")}</label><input id="iv-nit" maxlength="60"></div>
        <div class="iv-field"><label for="iv-seller-address">\${t("Dirección","Address")}</label><input id="iv-seller-address" maxlength="180"></div>
        <div class="iv-field"><label for="iv-seller-phone">\${t("Teléfono","Phone")}</label><input id="iv-seller-phone" maxlength="50"></div>
        <div class="iv-field"><label for="iv-seller-email">Email</label><input id="iv-seller-email" type="email" maxlength="120"></div>
      </div>
      <h3 class="iv-section">\${t("Datos del cliente","Customer details")}</h3>
      <div class="iv-grid">
        <div class="iv-field"><label for="iv-customer">\${t("Nombre o razón social *","Name or business name *")}</label><input id="iv-customer" maxlength="120"></div>
        <div class="iv-field"><label for="iv-customer-id">\${t("Documento / NIT","ID / Tax ID")}</label><input id="iv-customer-id" maxlength="60"></div>
        <div class="iv-field"><label for="iv-customer-address">\${t("Dirección","Address")}</label><input id="iv-customer-address" maxlength="180"></div>
        <div class="iv-field"><label for="iv-customer-phone">\${t("Teléfono","Phone")}</label><input id="iv-customer-phone" maxlength="50"></div>
        <div class="iv-field"><label for="iv-customer-email">Email</label><input id="iv-customer-email" type="email" maxlength="120"></div>
      </div>
      <h3 class="iv-section">\${t("Productos o servicios","Products or services")}</h3>
      <div class="iv-items" id="iv-items"></div>
      <div class="iv-actions"><button class="iv-btn secondary" type="button" id="iv-add">\${t("+ Añadir concepto","+ Add item")}</button></div>
      <div class="iv-grid" style="margin-top:18px">
        <div class="iv-field"><label for="iv-discount">\${t("Descuento (%)","Discount (%)")}</label><input id="iv-discount" type="number" min="0" max="100" step="0.01" value="0"></div>
        <div class="iv-field"><label for="iv-tax">\${t("Impuesto / IVA (%)","Tax / VAT (%)")}</label><input id="iv-tax" type="number" min="0" max="100" step="0.01" value="0"></div>
        <div class="iv-field"><label for="iv-payment">\${t("Método de pago","Payment method")}</label><select id="iv-payment"><option value="">\${t("Seleccionar","Select")}</option><option>\${t("Efectivo","Cash")}</option><option>Transferencia</option><option>Tarjeta</option><option>Nequi</option><option>Daviplata</option><option>PayPal</option><option>\${t("Otro","Other")}</option></select></div>
        <div class="iv-field" id="iv-status-wrap"><label for="iv-payment-status">\${t("Estado de pago","Payment status")}</label><select id="iv-payment-status"><option value="pending">\${t("Pendiente de pago","Payment pending")}</option><option value="paid">\${t("Pagada","Paid")}</option><option value="partial">\${t("Abono parcial","Partially paid")}</option><option value="overdue">\${t("Vencida","Overdue")}</option></select></div>
        <div class="iv-field" id="iv-paid-wrap" hidden><label for="iv-paid">\${t("Valor abonado","Amount paid")}</label><input id="iv-paid" type="number" min="0" step="0.01" value="0"></div>
        <div class="iv-field"><label for="iv-terms">\${t("Condiciones de pago","Payment terms")}</label><input id="iv-terms" maxlength="160" placeholder="\${t("Ej. Pago a 15 días","e.g. Due in 15 days")}"></div>
      </div>
      <div class="iv-summary" aria-live="polite"><div><span>\${t("Subtotal","Subtotal")}</span><strong id="iv-subtotal">—</strong></div><div><span>\${t("Descuento","Discount")}</span><strong id="iv-discount-value">—</strong></div><div><span>\${t("Impuesto","Tax")}</span><strong id="iv-tax-value">—</strong></div><div class="iv-grand"><span>Total</span><strong id="iv-total">—</strong></div></div>
      <h3 class="iv-section">\${t("Notas adicionales","Additional notes")}</h3>
      <textarea id="iv-notes" maxlength="1200" placeholder="\${t("Gracias por tu compra.","Thank you for your business.")}"></textarea>
      <div class="iv-actions">
        <button class="iv-btn secondary" type="button" id="iv-preview">\${t("Actualizar vista previa","Update preview")}</button>
        <button class="iv-btn" type="button" id="iv-pdf">\${t("Descargar / imprimir PDF","Download / print PDF")}</button>
        <button class="iv-btn danger" type="button" id="iv-reset">\${t("Limpiar formulario","Clear form")}</button>
      </div>
      <div class="iv-preview" id="iv-preview-area" aria-live="polite"></div>
      <p class="iv-disclaimer">\${t("Documento comercial básico. No es una factura electrónica validada ni certificada por la DIAN.","Basic commercial document. It is not a DIAN-validated or certified electronic invoice.")}</p>
    \`;
    fields.appendChild(root);

    const $ = selector => root.querySelector(selector);
    const itemsBox = $("#iv-items");
    let logoData = "";
    const today = new Date();
    const localDate = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0,10);
    $("#iv-date").value = localDate;

    const esc = value => String(value == null ? "" : value).replace(/[&<>"']/g, char => ({
      "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
    })[char]);
    const number = selector => {
      const value = Number($(selector).value);
      return Number.isFinite(value) ? Math.max(0, value) : 0;
    };
    const money = value => new Intl.NumberFormat(en ? "en-US" : "es-CO", {
      style:"currency", currency:$("#iv-currency").value, maximumFractionDigits:2
    }).format(Number.isFinite(value) ? value : 0);

    function addItem(description = "", quantity = 1, price = 0) {
      const row = document.createElement("div");
      row.className = "iv-item";
      row.innerHTML = \`
        <div class="iv-field iv-desc"><label>\${t("Descripción","Description")}</label><input class="iv-description" maxlength="160" placeholder="\${t("Producto o servicio","Product or service")}"></div>
        <div class="iv-field"><label>\${t("Cantidad","Qty")}</label><input class="iv-quantity" type="number" min="0.01" step="any" value="1"></div>
        <div class="iv-field"><label>\${t("Precio unitario","Unit price")}</label><input class="iv-price" type="number" min="0" step="any" value="0"></div>
        <div class="iv-field"><label>\${t("Importe","Amount")}</label><input class="iv-line-total" readonly value="0"></div>
        <button type="button" class="iv-btn danger iv-remove" aria-label="\${t("Quitar concepto","Remove item")}">×</button>\`;
      row.querySelector(".iv-description").value = description;
      row.querySelector(".iv-quantity").value = quantity;
      row.querySelector(".iv-price").value = price;
      row.querySelectorAll("input").forEach(input => input.addEventListener("input", calculate));
      row.querySelector(".iv-remove").addEventListener("click", () => {
        row.remove();
        if (!itemsBox.children.length) addItem();
        calculate();
      });
      itemsBox.appendChild(row);
      calculate();
    }

    function getItems() {
      return Array.from(itemsBox.children).map(row => ({
        description:row.querySelector(".iv-description").value.trim(),
        quantity:Number(row.querySelector(".iv-quantity").value),
        price:Number(row.querySelector(".iv-price").value)
      })).filter(item => item.description && Number.isFinite(item.quantity) && item.quantity > 0 && Number.isFinite(item.price) && item.price >= 0);
    }

    function calculate() {
      let subtotal = 0;
      Array.from(itemsBox.children).forEach(row => {
        const q = Math.max(0, Number(row.querySelector(".iv-quantity").value) || 0);
        const price = Math.max(0, Number(row.querySelector(".iv-price").value) || 0);
        const amount = q * price;
        subtotal += amount;
        row.querySelector(".iv-line-total").value = money(amount);
      });
      const discountRate = Math.min(100, number("#iv-discount"));
      const taxRate = Math.min(100, number("#iv-tax"));
      const discount = subtotal * discountRate / 100;
      const taxable = Math.max(0, subtotal - discount);
      const tax = taxable * taxRate / 100;
      $("#iv-subtotal").textContent = money(subtotal);
      $("#iv-discount-value").textContent = "− " + money(discount);
      $("#iv-tax-value").textContent = money(tax);
      $("#iv-total").textContent = money(taxable + tax);
      return {subtotal, discount, tax, total:taxable + tax, discountRate, taxRate};
    }

    function collect() {
      const seller = $("#iv-seller").value.trim();
      const customer = $("#iv-customer").value.trim();
      const items = getItems();
      if (!seller || !customer) throw new Error(t("Completa el nombre del emisor y del cliente.","Enter the seller and customer names."));
      if (!items.length) throw new Error(t("Añade al menos un concepto válido con cantidad y precio.","Add at least one valid item with quantity and price."));
      const totals = calculate();
      return {
        template:$("#iv-template").value, documentType:$("#iv-document-type").value, currency:$("#iv-currency").value, logo:logoData,
        number:$("#iv-number").value.trim() || "001", date:$("#iv-date").value, due:$("#iv-due").value,
        seller, sellerId:$("#iv-nit").value.trim(), sellerAddress:$("#iv-seller-address").value.trim(),
        sellerPhone:$("#iv-seller-phone").value.trim(), sellerEmail:$("#iv-seller-email").value.trim(),
        customer, customerId:$("#iv-customer-id").value.trim(), customerAddress:$("#iv-customer-address").value.trim(),
        customerPhone:$("#iv-customer-phone").value.trim(), customerEmail:$("#iv-customer-email").value.trim(),
        items, payment:$("#iv-payment").value, paymentStatus:$("#iv-payment-status").value, paid:Math.min(totals.total, number("#iv-paid")), balance:Math.max(0, totals.total - Math.min(totals.total, number("#iv-paid"))), terms:$("#iv-terms").value.trim(), notes:$("#iv-notes").value.trim(), ...totals
      };
    }

    function buildDocument(data) {
      const sellerExtra = [data.sellerId, data.sellerAddress, data.sellerPhone, data.sellerEmail].filter(Boolean).map(esc).join("<br>");
      const customerExtra = [data.customerId, data.customerAddress, data.customerPhone, data.customerEmail].filter(Boolean).map(esc).join("<br>");
      const rows = data.items.map(item => \`<tr><td>\${esc(item.description)}</td><td>\${item.quantity}</td><td>\${money(item.price)}</td><td>\${money(item.quantity * item.price)}</td></tr>\`).join("");
      const template = "iv-template-" + data.template;
      const statusLabels = {pending:t("PENDIENTE DE PAGO","PAYMENT PENDING"),paid:t("PAGADA","PAID"),partial:t("ABONO PARCIAL","PARTIALLY PAID"),overdue:t("VENCIDA","OVERDUE")};
      const paymentStatusBlock = data.documentType === "quote" ? "" : '<div class="iv-payment-status"><b>' + t("Estado de pago","Payment status") + ':</b> ' + (statusLabels[data.paymentStatus] || statusLabels.pending) + (data.paymentStatus === "partial" ? '<br>' + t("Abonado","Paid") + ': ' + money(data.paid) + ' · ' + t("Saldo pendiente","Balance due") + ': ' + money(data.balance) : (data.paymentStatus === "pending" || data.paymentStatus === "overdue" ? '<br>' + t("Saldo pendiente","Balance due") + ': ' + money(data.total) : "")) + '</div>';
      return \`
        <article class="iv-preview-paper \${template}">
          <div class="iv-head"><div><h2>\${data.documentType === "quote" ? t("COTIZACIÓN","QUOTATION") : t("FACTURA","INVOICE")}</h2><p><b>#\${esc(data.number)}</b></p></div>\${data.logo ? \`<img src="\${data.logo}" alt="Logo">\` : ""}</div>
          <div class="iv-parties">
            <div><b>\${t("EMISOR","FROM")}</b><p><strong>\${esc(data.seller)}</strong></p><p>\${sellerExtra}</p></div>
            <div><b>\${t("CLIENTE","BILL TO")}</b><p><strong>\${esc(data.customer)}</strong></p><p>\${customerExtra}</p></div>
          </div>
          <p><b>\${t("Fecha de emisión","Issue date")}:</b> \${esc(data.date || "—")} &nbsp; <b>\${t("Vencimiento","Due date")}:</b> \${esc(data.due || "—")}</p>
          <table><thead><tr><th>\${t("Descripción","Description")}</th><th>\${t("Cant.","Qty")}</th><th>\${t("Precio unitario","Unit price")}</th><th>\${t("Importe","Amount")}</th></tr></thead><tbody>\${rows}</tbody></table>
          <div class="iv-totals"><div><span>\${t("Subtotal","Subtotal")}</span><b>\${money(data.subtotal)}</b></div><div><span>\${t("Descuento","Discount")} (\${data.discountRate}%)</span><b>− \${money(data.discount)}</b></div><div><span>\${t("Impuesto","Tax")} (\${data.taxRate}%)</span><b>\${money(data.tax)}</b></div><div class="grand"><span>Total</span><b>\${money(data.total)}</b></div></div>
          \${paymentStatusBlock}
          \${data.payment || data.terms ? \`<p><b>\${t("Pago","Payment")}:</b> \${esc(data.payment)} \${data.terms ? " · " + esc(data.terms) : ""}</p>\` : ""}
          \${data.notes ? \`<div class="iv-notes"><b>\${t("Notas","Notes")}:</b><br>\${esc(data.notes)}</div>\` : ""}
          <p class="iv-disclaimer">\${t("Documento comercial básico. No es una factura electrónica validada ni certificada por la DIAN.","Basic commercial document. Not a DIAN-validated or certified electronic invoice.")}</p>
        </article>\`;
    }

    function preview() {
      try {
        const data = collect();
        $("#iv-preview-area").innerHTML = buildDocument(data);
        message.className = "message success";
        message.textContent = t("Vista previa actualizada.","Preview updated.");
        return data;
      } catch (error) {
        message.className = "message error";
        message.textContent = error.message;
        return null;
      }
    }

    $("#iv-add").addEventListener("click", () => addItem());
    $("#iv-document-type").addEventListener("change", () => { $("#iv-status-wrap").hidden = $("#iv-document-type").value === "quote"; $("#iv-paid-wrap").hidden = $("#iv-document-type").value === "quote" || $("#iv-payment-status").value !== "partial"; preview(); });
    $("#iv-payment-status").addEventListener("change", () => { const status = $("#iv-payment-status").value; $("#iv-paid-wrap").hidden = status !== "partial" || $("#iv-document-type").value === "quote"; if (status === "paid") $("#iv-paid").value = String(calculate().total); else if (status !== "partial") $("#iv-paid").value = "0"; preview(); });
    $("#iv-paid").addEventListener("input", () => { const total = calculate().total; if (number("#iv-paid") > total) $("#iv-paid").value = String(total); preview(); });
    ["#iv-discount","#iv-tax","#iv-currency"].forEach(selector => $(selector).addEventListener("input", calculate));
    $("#iv-logo").addEventListener("change", event => {
      const file = event.target.files && event.target.files[0];
      if (!file) { logoData = ""; $("#iv-logo-preview").style.display = "none"; return; }
      if (!["image/png","image/jpeg"].includes(file.type) || file.size > 2 * 1024 * 1024) {
        event.target.value = "";
        logoData = "";
        $("#iv-logo-preview").style.display = "none";
        message.className = "message error";
        message.textContent = t("Usa un logo PNG o JPG de máximo 2 MB.","Use a PNG or JPG logo up to 2 MB.");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        logoData = String(reader.result || "");
        $("#iv-logo-preview").src = logoData;
        $("#iv-logo-preview").style.display = "block";
        preview();
      };
      reader.onerror = () => {
        message.className = "message error";
        message.textContent = t("No se pudo leer el logo.","Could not read the logo.");
      };
      reader.readAsDataURL(file);
    });
    $("#iv-preview").addEventListener("click", preview);
    $("#iv-pdf").addEventListener("click", () => {
      const data = preview();
      if (!data) return;
      const popup = window.open("", "_blank");
      if (!popup) {
        message.className = "message error";
        message.textContent = t("Permite las ventanas emergentes para imprimir o guardar el PDF.","Allow pop-ups to print or save the PDF.");
        return;
      }
      popup.document.open();
      popup.document.write(\`<!doctype html><html lang="\${en ? "en" : "es"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>\${data.documentType === "quote" ? t("Cotización","Quotation") : t("Factura","Invoice")} \${esc(data.number)}</title><style>
        *{box-sizing:border-box}body{margin:0;padding:35px;color:#25213a;font:13px Arial,sans-serif}
        .iv-preview-paper{max-width:800px;margin:auto}.iv-head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #7046e8;padding-bottom:18px}
        .iv-head h2{margin:0;color:#4321a5;font-size:26px}.iv-head img{max-width:120px;max-height:65px;object-fit:contain}
        .iv-parties{display:grid;grid-template-columns:1fr 1fr;gap:25px;margin:22px 0}.iv-parties p{margin:5px 0;white-space:pre-line}
        table{width:100%;border-collapse:collapse;margin:20px 0}th{background:#f0edfc;color:#4321a5}th,td{padding:10px;text-align:left;border-bottom:1px solid #e8e3f0}
        .iv-totals{width:260px;margin-left:auto}.iv-totals div{display:flex;justify-content:space-between;padding:5px 0}.iv-totals .grand{font-size:18px;font-weight:bold;border-top:2px solid #7046e8;padding-top:10px}
        .iv-notes{margin-top:24px;padding:12px;background:#faf9fd;white-space:pre-line}.iv-payment-status{margin:16px 0;padding:11px 13px;border:1px solid #e8e3f0;border-left:4px solid #7046e8;border-radius:8px;background:#faf9fd}.iv-disclaimer{font-size:11px;color:#777;margin-top:20px}
        .iv-template-corporate h2{color:#263b59}.iv-template-corporate .iv-head{border-color:#263b59}.iv-template-creative h2{color:#078b83}.iv-template-creative .iv-head{border-color:#078b83}.iv-template-elegant h2{color:#9a7444}.iv-template-elegant .iv-head{border-color:#9a7444}
        @page{size:A4;margin:16mm}@media print{body{padding:0}}
      </style></head><body>\${buildDocument(data)}</body></html>\`);
      popup.document.close();
      popup.focus();
      setTimeout(() => popup.print(), 450);
      message.className = "message success";
      message.textContent = t("Factura preparada. Selecciona «Guardar como PDF» en el diálogo de impresión.","Invoice ready. Choose “Save as PDF” in the print dialog.");
    });
    $("#iv-reset").addEventListener("click", () => {
      root.querySelectorAll("input,textarea").forEach(input => {
        if (input.type === "file") input.value = "";
        else if (input.id === "iv-number") input.value = "001";
        else if (input.id === "iv-date") input.value = localDate;
        else if (input.type === "number") input.value = "0";
        else input.value = "";
      });
      $("#iv-template").value = "modern";
      $("#iv-document-type").value = "invoice";
      $("#iv-currency").value = "COP";
      $("#iv-payment").value = "";
      $("#iv-payment-status").value = "pending";
      $("#iv-paid").value = "0";
      $("#iv-paid-wrap").hidden = true;
      $("#iv-status-wrap").hidden = false;
      logoData = "";
      $("#iv-logo-preview").removeAttribute("src");
      $("#iv-logo-preview").style.display = "none";
      itemsBox.innerHTML = "";
      addItem();
      $("#iv-preview-area").innerHTML = "";
      calculate();
      message.className = "message";
      message.textContent = "";
    });

    addItem();
    window.initNappixInvoice = initNappixInvoice;
  }

  window.initNappixInvoice = initNappixInvoice;
})();
  window.initNappixInvoice(fields, message, isEnglish);
}
if (id === "percentage-calculator") {
  const panel = document.createElement("section");
  panel.className = "percentage-calculator";
  panel.innerHTML =
    '<label for="percentage-operation">' + (isEnglish ? "What do you want to calculate?" : "¿Qué deseas calcular?") + '</label>' +
    '<select id="percentage-operation" class="percentage-operation">' +
      '<option value="of">' + (isEnglish ? "What is a percentage of an amount?" : "¿Cuánto es un porcentaje de una cantidad?") + '</option>' +
      '<option value="what">' + (isEnglish ? "What percentage is one amount of another?" : "¿Qué porcentaje representa una cantidad de otra?") + '</option>' +
      '<option value="increase">' + (isEnglish ? "Increase an amount by a percentage" : "Aumentar una cantidad en un porcentaje") + '</option>' +
      '<option value="decrease">' + (isEnglish ? "Decrease an amount by a percentage (discount)" : "Disminuir una cantidad en un porcentaje (descuento)") + '</option>' +
    '</select>' +
    '<div class="percentage-inputs">' +
      '<div><label id="percentage-amount-label" for="percentage-amount">' + (isEnglish ? "Percentage" : "Porcentaje") + '</label><input id="percentage-amount" type="number" step="any" inputmode="decimal" placeholder="20" required></div>' +
      '<div><label id="percentage-rate-label" for="percentage-rate">' + (isEnglish ? "Amount" : "Cantidad") + '</label><input id="percentage-rate" type="number" step="any" inputmode="decimal" placeholder="150000" required></div>' +
    '</div>' +
    '<div class="percentage-result" id="percentage-result" aria-live="polite" hidden><span>' + (isEnglish ? "Result" : "Resultado") + '</span><strong id="percentage-result-value"></strong><p id="percentage-result-detail"></p></div>';
  fields.appendChild(panel);
  const operation = panel.querySelector("#percentage-operation");
  const amountLabel = panel.querySelector("#percentage-amount-label");
  const rateLabel = panel.querySelector("#percentage-rate-label");
  const amountInput = panel.querySelector("#percentage-amount");
  const rateInput = panel.querySelector("#percentage-rate");
  const resultPanel = panel.querySelector("#percentage-result");
  function updatePercentageLabels() {
    const mode = operation.value;
    if (mode === "of") {
      amountLabel.textContent = isEnglish ? "Percentage" : "Porcentaje";
      rateLabel.textContent = isEnglish ? "Amount" : "Cantidad";
      amountInput.placeholder = "20"; rateInput.placeholder = "150000";
    } else if (mode === "what") {
      amountLabel.textContent = isEnglish ? "Part" : "Cantidad";
      rateLabel.textContent = isEnglish ? "Total" : "Total";
      amountInput.placeholder = "30"; rateInput.placeholder = "150";
    } else {
      amountLabel.textContent = isEnglish ? "Original amount" : "Cantidad inicial";
      rateLabel.textContent = isEnglish ? "Percentage" : "Porcentaje";
      amountInput.placeholder = "150000"; rateInput.placeholder = "20";
    }
    resultPanel.hidden = true;
  }
  operation.addEventListener("change", updatePercentageLabels);
  updatePercentageLabels();
}
if (id === "word-counter") {
  const panel = document.createElement("section");
  panel.className = "percentage-calculator word-counter";
  panel.innerHTML =
    '<label for="word-counter-text">' + (isEnglish ? "Enter or paste your text" : "Escribe o pega tu texto") + '</label>' +
    '<textarea id="word-counter-text" rows="9" spellcheck="true" placeholder="' + (isEnglish ? "Start writing or paste your text here..." : "Empieza a escribir o pega tu texto aquí...") + '" style="width:100%;min-height:190px;padding:14px;border:1px solid var(--border);border-radius:12px;font:inherit;resize:vertical"></textarea>' +
    '<div class="percentage-inputs">' +
      '<div class="percentage-result"><span>' + (isEnglish ? "Words" : "Palabras") + '</span><strong id="wc-words">0</strong></div>' +
      '<div class="percentage-result"><span>' + (isEnglish ? "Characters (with spaces)" : "Caracteres (con espacios)") + '</span><strong id="wc-chars">0</strong></div>' +
      '<div class="percentage-result"><span>' + (isEnglish ? "Characters (without spaces)" : "Caracteres (sin espacios)") + '</span><strong id="wc-no-spaces">0</strong></div>' +
      '<div class="percentage-result"><span>' + (isEnglish ? "Sentences" : "Frases") + '</span><strong id="wc-sentences">0</strong></div>' +
      '<div class="percentage-result"><span>' + (isEnglish ? "Paragraphs" : "Párrafos") + '</span><strong id="wc-paragraphs">0</strong></div>' +
      '<div class="percentage-result"><span>' + (isEnglish ? "Reading time" : "Tiempo de lectura") + '</span><strong id="wc-reading">0 min</strong></div>' +
    '</div>' +
    '<p style="margin:0;color:var(--muted);font-size:13px">' + (isEnglish ? "Your text stays in this browser and is not uploaded." : "Tu texto permanece en este navegador y no se sube a ningún servidor.") + '</p>' +
    '<button type="button" class="primary-button" id="wc-clear">' + (isEnglish ? "Clear text" : "Borrar texto") + '</button>';
  fields.appendChild(panel);
  const textArea = panel.querySelector("#word-counter-text");
  const count = (id, value) => { panel.querySelector("#" + id).textContent = value.toLocaleString(isEnglish ? "en-US" : "es-CO"); };
  function updateWordCount() {
    const value = textArea.value;
    const trimmed = value.trim();
    const words = trimmed ? (trimmed.match(/[\\p{L}\\p{N}]+(?:['’][\\p{L}\\p{N}]+)*/gu) || []).length : 0;
    const sentences = trimmed ? (trimmed.match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g) || []).filter(part => part.trim()).length : 0;
    const paragraphs = trimmed ? trimmed.split(/\\n\\s*\\n/).filter(part => part.trim()).length : 0;
    const readingMinutes = words ? Math.max(1, Math.ceil(words / 200)) : 0;
    count("wc-words", words);
    count("wc-chars", value.length);
    count("wc-no-spaces", value.replace(/\\s/g, "").length);
    count("wc-sentences", sentences);
    count("wc-paragraphs", paragraphs);
    panel.querySelector("#wc-reading").textContent = readingMinutes + " min";
  }
  textArea.addEventListener("input", updateWordCount);
  panel.querySelector("#wc-clear").addEventListener("click", () => {
    textArea.value = "";
    updateWordCount();
    textArea.focus();
  });
}
if (id === "video-resize") {
  const panel = document.createElement("section");
  panel.className = "video-resize-panel";
  panel.innerHTML = isEnglish ? '<strong>Result preview</strong><p class="video-resize-tip">Upload your video and change the format to see how it will look before downloading.</p><div class="video-resize-preview"><div class="video-resize-frame"><div class="video-resize-placeholder">Your preview will appear here when you select a video.</div><video controls playsinline muted style="display:none"></video></div></div><p class="video-resize-meta" role="status">Choose a video to get started. The export format will be MP4.</p><p class="video-resize-tip">“Fit entire video” keeps the full image and adds bars if needed. “Fill frame” fills the format but may crop the edges.</p>' : '<strong>Vista previa del resultado</strong><p class="video-resize-tip">Sube tu video y cambia el formato para comprobar cómo quedará antes de descargarlo.</p><div class="video-resize-preview"><div class="video-resize-frame"><div class="video-resize-placeholder">La vista previa aparecerá aquí cuando selecciones un video.</div><video controls playsinline muted style="display:none"></video></div></div><p class="video-resize-meta" role="status">Elige un video para comenzar. La exportación será MP4.</p><p class="video-resize-tip">“Mostrar video completo” conserva toda la imagen y añade bandas si hacen falta. “Llenar el marco” ocupa todo el formato, pero puede cortar los bordes.</p>';
  fields.appendChild(panel);
  const fileInput = fields.querySelector('input[type="file"][name="file"]');
  const presetInput = fields.querySelector('select[name="preset"]');
  const modeInput = fields.querySelector('select[name="mode"]');
  const preview = panel.querySelector("video");
  const frame = panel.querySelector(".video-resize-frame");
  const placeholder = panel.querySelector(".video-resize-placeholder");
  const meta = panel.querySelector(".video-resize-meta");
  let previewUrl = null;
  const ratios = {
    vertical: ["9 / 16", "1080 × 1920 px"],
    square: ["1 / 1", "1080 × 1080 px"],
    landscape: ["16 / 9", "1920 × 1080 px"],
    portrait: ["9 / 16", "720 × 1280 px"],
    hd: ["16 / 9", "1280 × 720 px"],
    fullhd: ["16 / 9", "1920 × 1080 px"]
  };
  function updateVideoPreview() {
    const selected = ratios[presetInput.value] || ratios.vertical;
    frame.style.aspectRatio = selected[0];
    frame.classList.toggle("is-crop", modeInput.value === "crop");
    meta.textContent = selected[1] + (modeInput.value === "crop"
      ? (isEnglish ? " · The frame is filled and the edges are cropped." : " · El encuadre llena el marco y recorta los bordes.")
      : (isEnglish ? " · The full video is kept with bars if needed." : " · Se conserva el video completo con bandas si son necesarias."));
  }
  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    preview.pause();
    preview.removeAttribute("src");
    preview.load();
    if (!file) {
      preview.style.display = "none";
      placeholder.style.display = "block";
      meta.textContent = isEnglish ? "Choose a video to get started. The export format will be MP4." : "Elige un video para comenzar. La exportación será MP4.";
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      fileInput.value = "";
      preview.style.display = "none";
      placeholder.style.display = "block";
      meta.textContent = isEnglish ? "The video exceeds the 50 MB limit." : "El video supera el límite de 50 MB.";
      return;
    }
    previewUrl = URL.createObjectURL(file);
    preview.src = previewUrl;
    preview.style.display = "block";
    placeholder.style.display = "none";
    preview.load();
    updateVideoPreview();
  });
  presetInput.addEventListener("change", updateVideoPreview);
  modeInput.addEventListener("change", updateVideoPreview);
  updateVideoPreview();
}

if (id === "image-resize") {
  const panel = document.createElement("section");
  panel.className = "resize-editor";
  panel.innerHTML =
    '<label class="resize-preset-label" for="resize-preset">' + (isEnglish ? "What size do you need?" : "¿Qué tamaño necesitas?") + '</label>' +
    '<select id="resize-preset" class="resize-preset">' +
      '<option value="original">' + (isEnglish ? "Keep full photo · no cropping" : "Mantener foto completa · sin recortar") + '</option>' +
      '<option value="photo3x4">' + (isEnglish ? "3 × 4 cm photo · ID document" : "Foto 3 × 4 cm · documento / carnet") + '</option>' +
      '<option value="photo4x4">' + (isEnglish ? "4 × 4 cm photo · square format" : "Foto 4 × 4 cm · formato cuadrado") + '</option>' +
      '<option value="passport">' + (isEnglish ? "35 × 45 mm photo · passport / visa" : "Foto 35 × 45 mm · pasaporte / visa") + '</option>' +
      '<option value="visa2x2">' + (isEnglish ? "2 × 2 inch photo · U.S. visa" : "Foto 2 × 2 pulgadas · visa de EE. UU.") + '</option>' +
      '<option value="print10x15">' + (isEnglish ? "10 × 15 cm photo · print" : "Foto 10 × 15 cm · impresión") + '</option>' +
      '<option value="instagram">' + (isEnglish ? "Instagram · square post" : "Instagram · publicación cuadrada") + '</option>' +
      '<option value="story">' + (isEnglish ? "Story / Status · 9:16" : "Historia / Estado · 9:16") + '</option>' +
      '<option value="youtube">' + (isEnglish ? "YouTube thumbnail · 16:9" : "Miniatura de YouTube · 16:9") + '</option>' +
      '<option value="facebook">' + (isEnglish ? "Facebook cover" : "Portada de Facebook") + '</option>' +
      '<option value="linkedin">' + (isEnglish ? "Profile photo · LinkedIn" : "Foto de perfil · LinkedIn") + '</option>' +
      '<option value="custom">' + (isEnglish ? "Custom size" : "Tamaño personalizado") + '</option>' +
    '</select>' +
    '<div class="resize-custom" style="display:none">' +
      '<label for="resize-custom-width">' + (isEnglish ? "Width (px)" : "Ancho (px)") + '</label><input id="resize-custom-width" type="number" min="1" max="3000" value="600">' +
      '<label for="resize-custom-height">' + (isEnglish ? "Height (px)" : "Alto (px)") + '</label><input id="resize-custom-height" type="number" min="1" max="3000" value="800">' +
    '</div>' +
    '<label class="resize-background-label" for="resize-background">' + (isEnglish ? "Photo background" : "Fondo de la foto") + '</label>' +
    '<div class="resize-background-controls">' +
      '<select id="resize-background" class="resize-background">' +
        '<option value="original">' + (isEnglish ? "Keep original background" : "Conservar fondo original") + '</option>' +
        '<option value="#ffffff">' + (isEnglish ? "White" : "Blanco") + '</option>' +
        '<option value="#2b65c8">' + (isEnglish ? "Blue" : "Azul") + '</option>' +
        '<option value="#d92535">' + (isEnglish ? "Red" : "Rojo") + '</option>' +
        '<option value="#808080">' + (isEnglish ? "Gray" : "Gris") + '</option>' +
        '<option value="custom">' + (isEnglish ? "Choose another color" : "Elegir otro color") + '</option>' +
      '</select>' +
      '<input id="resize-background-custom" type="color" value="#ffffff" aria-label="' + (isEnglish ? "Choose background color" : "Elegir color de fondo") + '" style="display:none">' +
    '</div>' +
    '<p class="resize-background-help">' + (isEnglish ? "When you choose a color, ÑAPPIX uses AI to detect the person and replace the background. Processing takes place in your browser." : "Al elegir un color, ÑAPPIX detectará a la persona con IA y sustituirá el fondo. El procesamiento se realiza en tu navegador.") + '</p>' +
    '<canvas class="bg-remove-canvas" aria-hidden="true" style="display:none"></canvas>' +
    '<p class="resize-original" role="status">' + (isEnglish ? "Choose an image to get started." : "Selecciona una imagen para comenzar.") + '</p>' +
    '<div class="resize-crop-wrap"><canvas class="resize-crop-canvas" aria-label="' + (isEnglish ? "Crop preview. Drag the image to adjust the frame." : "Vista previa del recorte. Arrastra la imagen para ajustar el encuadre.") + '"></canvas></div>' +
    '<label class="resize-zoom-label" for="resize-zoom">' + (isEnglish ? "Zoom in or out" : "Acercar o alejar") + '</label>' +
    '<input id="resize-zoom" class="resize-zoom" type="range" min="1" max="3" step="0.01" value="1" disabled>' +
    '<p class="resize-help">' + (isEnglish ? "Drag the photo inside the frame to centre it. Use the slider to zoom in or out." : "Arrastra la foto dentro del marco para centrarla. Usa el control para acercar o alejar.") + '</p>' +
    '<p class="resize-help">' + (isEnglish ? "Document photo sizes are prepared at 300 DPI. Always check the official requirements before submitting your photo." : "Las medidas para documentos se preparan a 300 DPI. Comprueba siempre los requisitos del trámite antes de presentar la foto.") + '</p>';
  fields.appendChild(panel);
  const fileInput = fields.querySelector('input[type="file"][name="file"]');
  const preset = panel.querySelector("#resize-preset");
  const canvas = panel.querySelector(".resize-crop-canvas");
  const ctx = canvas.getContext("2d");
  const status = panel.querySelector(".resize-original");
  const zoom = panel.querySelector("#resize-zoom");
  const custom = panel.querySelector(".resize-custom");
  const customWidth = panel.querySelector("#resize-custom-width");
  const customHeight = panel.querySelector("#resize-custom-height");
  const backgroundSelect = panel.querySelector("#resize-background");
  const backgroundCustom = panel.querySelector("#resize-background-custom");
  const backgroundResultCanvas = panel.querySelector(".bg-remove-canvas");
  const presets = {
    photo3x4: [354, 472, 300],
    photo4x4: [472, 472, 300],
    passport: [413, 531, 300],
    visa2x2: [600, 600, 300],
    print10x15: [1181, 1772, 300],
    instagram: [1080, 1080, 96],
    story: [1080, 1920, 96],
    youtube: [1280, 720, 96],
    facebook: [820, 312, 96],
    linkedin: [800, 800, 96],
    custom: [600, 800, 300]
  };
  let bitmap = null;
  let sourceFile = null;
  let transparentBlob = null;
  let backgroundColor = "#ffffff";
  let backgroundMode = "original";
  let outputWidth = 354, outputHeight = 472, density = 300;
  let baseScale = 1, scale = 1, offsetX = 0, offsetY = 0;
  let dragging = false, lastX = 0, lastY = 0;
  function dimensions() {
    if (preset.value === "custom") {
      return [Number(customWidth.value), Number(customHeight.value), 300];
    }
    if (preset.value === "original" && bitmap) {
      const width = Math.min(1200, bitmap.width);
      return [width, Math.max(1, Math.round(width * bitmap.height / bitmap.width)), 96];
    }
    return presets[preset.value] || presets.photo3x4;
  }
  function draw(reset) {
    if (!bitmap) return;
    const values = dimensions();
    outputWidth = Math.round(values[0]);
    outputHeight = Math.round(values[1]);
    density = values[2];
    if (!Number.isInteger(outputWidth) || !Number.isInteger(outputHeight) ||
        outputWidth < 1 || outputHeight < 1 || outputWidth > 3000 ||
        outputHeight > 3000 || outputWidth * outputHeight > 12000000) {
      status.textContent = isEnglish ? "Use dimensions up to 3000 px per side and 12 megapixels." : "Usa dimensiones de hasta 3000 px por lado y 12 megapíxeles.";
      return;
    }
    canvas.width = outputWidth;
    canvas.height = outputHeight;
    const minimumScale = Math.max(outputWidth / bitmap.width, outputHeight / bitmap.height);
    baseScale = minimumScale;
    if (reset) {
      scale = baseScale * Number(zoom.value || 1);
      offsetX = (outputWidth - bitmap.width * scale) / 2;
      offsetY = (outputHeight - bitmap.height * scale) / 2;
    }
    scale = Math.max(baseScale, scale);
    const drawnWidth = bitmap.width * scale;
    const drawnHeight = bitmap.height * scale;
    offsetX = Math.min(0, Math.max(outputWidth - drawnWidth, offsetX));
    offsetY = Math.min(0, Math.max(outputHeight - drawnHeight, offsetY));
    ctx.clearRect(0, 0, outputWidth, outputHeight);
    ctx.fillStyle = backgroundMode === "original" ? "#ffffff" : backgroundColor;
    ctx.fillRect(0, 0, outputWidth, outputHeight);
    ctx.drawImage(bitmap, offsetX, offsetY, drawnWidth, drawnHeight);
    status.textContent = (isEnglish ? "Preview: " : "Vista previa: ") + outputWidth + " × " + outputHeight + " px" +
      (density === 300 ? (isEnglish ? " · 300 DPI for print" : " · 300 DPI para impresión") : (isEnglish ? " · digital size" : " · tamaño digital")) +
      (isEnglish ? ". Drag the photo to adjust the frame." : ". Arrastra la foto para ajustar el encuadre.");
  }
  preset.addEventListener("change", () => {
    custom.style.display = preset.value === "custom" ? "grid" : "none";
    draw(true);
  });
  [customWidth, customHeight].forEach(input => input.addEventListener("change", () => draw(true)));
  async function applyBackground() {
    if (!sourceFile) return;
    const selected = backgroundSelect.value;
    backgroundMode = selected;
    backgroundColor = selected === "custom" ? backgroundCustom.value : selected;
    try {
      if (bitmap) bitmap.close();
      if (selected === "original") {
        bitmap = await createImageBitmap(sourceFile);
      } else {
        if (!transparentBlob) {
          status.textContent = "Detectando a la persona y cambiando el fondo con IA...";
          transparentBlob = await runBackgroundRemoval(sourceFile, status, backgroundResultCanvas);
        }
        bitmap = await createImageBitmap(transparentBlob);
      }
      draw(true);
      status.textContent = selected === "original"
        ? "Fondo original conservado. " + outputWidth + " × " + outputHeight + " px."
        : "Fondo actualizado. Puedes ajustar el encuadre y descargar la foto.";
    } catch (error) {
      backgroundSelect.value = "original";
      backgroundMode = "original";
      backgroundColor = "#ffffff";
      bitmap = await createImageBitmap(sourceFile);
      draw(true);
      status.textContent = error.message || (isEnglish ? "Background removal failed. Your original photo was kept." : "No se pudo cambiar el fondo. Se conservó la foto original.");
    }
  }
  backgroundSelect.addEventListener("change", () => {
    backgroundCustom.style.display = backgroundSelect.value === "custom" ? "block" : "none";
    applyBackground();
  });
  backgroundCustom.addEventListener("input", () => {
    if (backgroundSelect.value === "custom") applyBackground();
  });
  zoom.addEventListener("input", () => {
    if (!bitmap) return;
    scale = baseScale * Number(zoom.value);
    offsetX = (outputWidth - bitmap.width * scale) / 2;
    offsetY = (outputHeight - bitmap.height * scale) / 2;
    draw(false);
  });
  canvas.addEventListener("pointerdown", event => {
    if (!bitmap) return;
    dragging = true;
    const rect = canvas.getBoundingClientRect();
    lastX = (event.clientX - rect.left) * (canvas.width / rect.width);
    lastY = (event.clientY - rect.top) * (canvas.height / rect.height);
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", event => {
    if (!dragging || !bitmap) return;
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * (canvas.width / rect.width);
    const y = (event.clientY - rect.top) * (canvas.height / rect.height);
    offsetX += x - lastX;
    offsetY += y - lastY;
    lastX = x;
    lastY = y;
    draw(false);
  });
  ["pointerup", "pointercancel", "lostpointercapture"].forEach(name =>
    canvas.addEventListener(name, () => { dragging = false; })
  );
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0];
    if (bitmap) bitmap.close();
    bitmap = null;
    sourceFile = file || null;
    transparentBlob = null;
    backgroundSelect.value = "original";
    backgroundCustom.style.display = "none";
    backgroundMode = "original";
    backgroundColor = "#ffffff";
    canvas.width = 0;
    canvas.height = 0;
    zoom.disabled = true;
    if (!file) {
      status.textContent = isEnglish ? "Choose an image to get started." : "Selecciona una imagen para comenzar.";
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      fileInput.value = "";
      status.textContent = isEnglish ? "The image exceeds the 15 MB limit." : "La imagen supera el límite de 15 MB.";
      return;
    }
    try {
      bitmap = await createImageBitmap(file);
      if (bitmap.width * bitmap.height > 20000000) {
        bitmap.close();
        bitmap = null;
        fileInput.value = "";
        status.textContent = isEnglish ? "The image exceeds 20 megapixels. Reduce its dimensions and try again." : "La imagen supera los 20 megapíxeles. Reduce sus dimensiones e inténtalo de nuevo.";
        return;
      }
      zoom.value = "1";
      zoom.disabled = false;
      status.textContent = "Imagen cargada: " + bitmap.width + " × " + bitmap.height + " px.";
      draw(true);
    } catch (_) {
      status.textContent = isEnglish ? "The image could not be opened. Try a JPG, PNG or WEBP file." : "No se pudo abrir la imagen. Prueba con un JPG, PNG o WEBP.";
    }
  });
  window.nappixResizeEditor = {
    get canvas() { return canvas; },
    get width() { return outputWidth; },
    get height() { return outputHeight; },
    get density() { return density; },
    get ready() { return Boolean(bitmap && canvas.width && canvas.height); }
  };
}

if (id === "remove-bg") {
  const panel = document.createElement("section");
  panel.className = "bg-remove-panel";
  panel.innerHTML = isEnglish ? '<p class="bg-remove-note">Your image is processed on your device. The first time, a lightweight model will be downloaded to detect the main subject.</p>' + '<p class="bg-remove-status" role="status">Choose an image to get started.</p>' + '<div class="bg-remove-preview"><canvas class="bg-remove-canvas" aria-label="Preview of the image with its background removed"></canvas></div>' + '<button type="button" class="primary bg-remove-download" disabled style="display:none;margin-top:14px">Download PNG</button>' : '<p class="bg-remove-note">La imagen se procesa en tu dispositivo. La primera vez se descargará un modelo ligero para detectar el sujeto principal.</p>' + '<p class="bg-remove-status" role="status">Selecciona una imagen para comenzar.</p>' + '<div class="bg-remove-preview"><canvas class="bg-remove-canvas" aria-label="Vista previa de la imagen sin fondo"></canvas></div>' + '<button type="button" class="primary bg-remove-download" disabled style="display:none;margin-top:14px">Descargar PNG</button>';
  fields.appendChild(panel);
  const fileInput = fields.querySelector('input[type="file"][name="file"]');
  const status = panel.querySelector(".bg-remove-status");
  const canvas = panel.querySelector(".bg-remove-canvas");
  const downloadButton = panel.querySelector(".bg-remove-download");
  downloadButton.addEventListener("click", () => {
    if (!downloadButton._blob) return;
    const url = URL.createObjectURL(downloadButton._blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = downloadButton._filename || "imagen-nappix-sin-fondo.png";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    canvas.width = 0;
    canvas.height = 0;
    downloadButton._blob = null;
    downloadButton._filename = null;
    downloadButton.disabled = true;
    downloadButton.style.display = "none";
    if (!file) {
      status.textContent = isEnglish ? "Choose an image to get started." : "Selecciona una imagen para comenzar.";
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      fileInput.value = "";
      status.textContent = isEnglish ? "The image exceeds the 15 MB limit." : "La imagen supera el límite de 15 MB.";
      return;
    }
    status.textContent = isEnglish ? "Image selected: " + file.name + ". Select Remove background to process it." : "Imagen seleccionada: " + file.name + ". Pulsa Quitar fondo para procesarla.";
  });
}

if (id === "pdf-merge" || id === "pdf-delete" || id === "pdf-blank") {
  const preview = document.createElement("div");
  preview.id = "pdfPreview";
  preview.className = "pdf-preview";
  
preview.innerHTML =
  (isEnglish ? "<h3>Page preview</h3>" : "<h3>Vista previa de páginas</h3>") +
  (id === "pdf-delete"
    ? (isEnglish ? '<p class="pdf-preview-status">To reorder pages, drag the thumbnails into the desired position. To delete pages, select them. You can select more than one.</p><p id="pdfSelectedCount" class="pdf-preview-status">0 pages selected for deletion</p>' : '<p class="pdf-preview-status">Para ordenar: arrastra las miniaturas a la posición que quieras. Para eliminar: haz clic en una página para marcarla; puedes seleccionar varias.</p><p id="pdfSelectedCount" class="pdf-preview-status">0 páginas seleccionadas para eliminar</p>')
    : id === "pdf-blank"
      ? (isEnglish ? '<p class="pdf-preview-status">ÑAPPIX highlights pages that look blank. Review every highlighted page; click it to keep or remove it from the selection.</p><p id="pdfSelectedCount" class="pdf-preview-status">No pages analyzed yet.</p>' : '<p class="pdf-preview-status">ÑAPPIX marcará las páginas que parecen estar en blanco. Revisa cada sugerencia; haz clic en una página para conservarla o incluirla en la selección.</p><p id="pdfSelectedCount" class="pdf-preview-status">Aún no se han analizado páginas.</p>')
      : (isEnglish ? '<p class="pdf-preview-status">Choose your PDF files to preview the pages.</p>' : '<p class="pdf-preview-status">Selecciona tus archivos PDF para ver las páginas.</p>')) +
  '<div id="pdfPreviewContent"></div>';

  fields.appendChild(preview);
}

if (id === "media-cut" || id === "audio-cut") {
  const isVideo = id === "media-cut";
  const panel = document.createElement("section");
  panel.className = "media-trim";
  panel.innerHTML =
    "<h3>" + (isEnglish ? (isVideo ? "Video preview" : "Audio preview") : (isVideo ? "Vista previa del video" : "Vista previa del audio")) + "</h3>" +
    '<p class="media-trim-help">' + (isEnglish ? (isVideo ? "Drag the start and end markers on the timeline to select the clip." : "The waveform shows the full audio. Drag the markers to choose the start and end; you can listen to your selection before downloading.") : (isVideo ? "Arrastra los marcadores de inicio y final sobre la línea de tiempo para elegir el fragmento." : "La onda sonora muestra el audio completo. Arrastra los marcadores directamente sobre ella para elegir el inicio y el final; puedes escuchar tu selección antes de descargarla.")) + '</p>' +
    '<div class="media-trim-player-wrap"></div>' +
    (isVideo
      ? '<div class="video-timeline-wrap"><div class="video-timeline-labels"><span>' + (isEnglish ? "START" : "INICIO") + ' <b class="trim-start-label">0:00</b></span><span>' + (isEnglish ? "END" : "FINAL") + ' <b class="trim-end-label">0:00</b></span></div><div class="video-timeline" role="group" aria-label="' + (isEnglish ? "Timeline for selecting a clip" : "Línea de tiempo para seleccionar el fragmento") + '"><div class="video-timeline-ruler"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div><div class="video-timeline-selection"></div><input class="trim-start" type="range" min="0" max="1" step="0.1" value="0" aria-label="' + (isEnglish ? "Trim start" : "Inicio del recorte") + '" disabled><input class="trim-end" type="range" min="0" max="1" step="0.1" value="1" aria-label="' + (isEnglish ? "Trim end" : "Final del recorte") + '" disabled></div><p class="video-timeline-hint">' + (isEnglish ? "Drag both markers on the timeline to choose which part to keep." : "Arrastra los dos marcadores sobre la línea para elegir qué parte conservar.") + '</p></div>'
      : '<div class="audio-wave-wrap"><div class="video-timeline-labels"><span>' + (isEnglish ? "START" : "INICIO") + ' <b class="trim-start-label">0:00</b></span><span>' + (isEnglish ? "END" : "FINAL") + ' <b class="trim-end-label">0:00</b></span></div><div class="audio-wave-timeline" role="group" aria-label="' + (isEnglish ? "Audio waveform and clip selection" : "Onda de audio y selección del fragmento") + '"><canvas class="media-trim-wave" height="110" aria-label="' + (isEnglish ? "Audio waveform" : "Forma de onda del audio") + '"></canvas><div class="audio-wave-selection"></div><input class="trim-start" type="range" min="0" max="1" step="0.01" value="0" aria-label="' + (isEnglish ? "Trim start" : "Inicio del recorte") + '" disabled><input class="trim-end" type="range" min="0" max="1" step="0.01" value="1" aria-label="' + (isEnglish ? "Trim end" : "Final del recorte") + '" disabled></div><p class="video-timeline-hint">' + (isEnglish ? "Drag the markers on the waveform to select the segment you want to keep." : "Arrastra los marcadores directamente sobre la onda para elegir el fragmento que deseas conservar.") + '</p></div>') +
    '<div class="media-trim-times"><span class="trim-duration">' + (isEnglish ? "Clip: 0:00" : "Fragmento: 0:00") + '</span><span class="trim-total">' + (isEnglish ? "Total duration: --:--" : "Duración total: --:--") + '</span></div>' +
    '<p class="media-trim-status">' + (isEnglish ? "Choose a file to load the preview." : "Selecciona un archivo para cargar la vista previa.") + '</p>';
  fields.appendChild(panel);

  const startField = document.createElement("input");
  startField.type = "hidden"; startField.name = "start"; startField.value = "0";
  const durationField = document.createElement("input");
  durationField.type = "hidden"; durationField.name = "duration"; durationField.value = "1";
  fields.appendChild(startField); fields.appendChild(durationField);

  const playerWrap = panel.querySelector(".media-trim-player-wrap");
  const startRange = panel.querySelector(".trim-start");
  const endRange = panel.querySelector(".trim-end");
  const status = panel.querySelector(".media-trim-status");
  const formatTime = seconds => {
    seconds = Math.max(0, Math.floor(Number(seconds) || 0));
    const mins = Math.floor(seconds / 60), secs = seconds % 60, hrs = Math.floor(mins / 60);
    return hrs ? hrs + ":" + String(mins % 60).padStart(2,"0") + ":" + String(secs).padStart(2,"0") : mins + ":" + String(secs).padStart(2,"0");
  };
  let mediaPlayer = null, mediaUrl = null;
  const updateSelection = () => {
    const start = Number(startRange.value), end = Number(endRange.value);
    startField.value = String(start);
    durationField.value = String(Math.max(0.1, end - start));
    panel.querySelector(".trim-start-label").textContent = formatTime(start);
    panel.querySelector(".trim-end-label").textContent = formatTime(end);
    panel.querySelector(".trim-duration").textContent = "Fragmento: " + formatTime(end - start);
    const selection = panel.querySelector(isVideo ? ".video-timeline-selection" : ".audio-wave-selection");
    if (selection) {
      selection.style.left = (start / Number(startRange.max) * 100) + "%";
      selection.style.width = ((end - start) / Number(endRange.max) * 100) + "%";
    }
    if (mediaPlayer && mediaPlayer.currentTime >= end) mediaPlayer.pause();
  };
  const fileInput = fields.querySelector('input[type="file"][name="file"]');
  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    const videoExtensions = /\\.(mp4|webm|mov|m4v|avi|mkv|mpeg|mpg|3gp|ogv)$/i;
    const isValidVideo = file.type.startsWith("video/") || videoExtensions.test(file.name);
    if (isVideo && !isValidVideo) {
      fileInput.value = "";
      status.textContent = isEnglish ? "This tool only accepts videos. Choose an MP4, MOV, WEBM or other supported video file." : "Este espacio es solo para videos. Selecciona un archivo MP4, MOV, WEBM u otro formato de video compatible.";
      return;
    }
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    mediaUrl = URL.createObjectURL(file);
    playerWrap.innerHTML = "";
    mediaPlayer = document.createElement(isVideo ? "video" : "audio");
    mediaPlayer.className = "media-trim-player";
    mediaPlayer.controls = true; mediaPlayer.preload = "metadata"; mediaPlayer.src = mediaUrl;
    if (isVideo) mediaPlayer.playsInline = true;
    playerWrap.appendChild(mediaPlayer);
    status.textContent = isEnglish ? "Loading file information..." : "Cargando información del archivo...";
    startRange.disabled = true; endRange.disabled = true;
    mediaPlayer.addEventListener("loadedmetadata", async () => {
      const total = mediaPlayer.duration;
      if (!Number.isFinite(total) || total <= 0) { status.textContent = isEnglish ? "The file duration could not be determined." : "No se pudo determinar la duración de este archivo."; return; }
      if (total > 3600) { status.textContent = isEnglish ? "This editor supports files up to 60 minutes long." : "Este editor admite archivos de hasta 60 minutos."; return; }
      startRange.max = String(total); endRange.max = String(total);
      startRange.value = "0"; endRange.value = String(total);
      startRange.disabled = false; endRange.disabled = false;
      panel.querySelector(".trim-total").textContent = (isEnglish ? "Total duration: " : "Duración total: ") + formatTime(total);
      updateSelection();
      status.textContent = isEnglish ? (isVideo ? "Video ready. Drag the timeline markers to select the clip." : "Audio ready. Drag the waveform markers and play to listen to your selection.") : (isVideo ? "Video listo. Arrastra los marcadores de la línea de tiempo para elegir el fragmento." : "Audio listo. Arrastra los marcadores sobre la onda y reproduce para escuchar el fragmento seleccionado.");
      if (!isVideo) {
        const canvas = panel.querySelector(".media-trim-wave"), ctx = canvas.getContext("2d");
        const drawWave = peaks => {
          const width = Math.max(320, canvas.clientWidth || 600);
          const height = 110, middle = height / 2;
          const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
          canvas.width = Math.round(width * pixelRatio);
          canvas.height = Math.round(height * pixelRatio);
          ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
          ctx.clearRect(0, 0, width, height);
          ctx.fillStyle = "#7046e8";
          const count = Math.min(width, peaks.length), step = peaks.length / count;
          for (let i = 0; i < count; i++) {
            const amp = peaks[Math.floor(i * step)] || 0.025;
            const bar = Math.max(3, amp * 92);
            ctx.fillRect(i, middle - bar / 2, Math.max(1, width / count * 0.68), bar);
          }
        };
        if (file.size <= 25000000 && window.AudioContext) {
          try {
            const audioContext = new AudioContext();
            const decoded = await audioContext.decodeAudioData(await file.arrayBuffer());
            const channel = decoded.getChannelData(0), peaks=[], bucket=Math.max(1,Math.floor(channel.length/1800));
            for(let i=0;i<channel.length;i+=bucket){let peak=0;for(let j=i;j<Math.min(i+bucket,channel.length);j++)peak=Math.max(peak,Math.abs(channel[j]));peaks.push(peak);}
            drawWave(peaks); await audioContext.close();
          } catch(error) { status.textContent = isEnglish ? "Audio ready. The waveform preview could not be generated, but you can still select and listen to the clip." : "Audio listo. No se pudo generar la onda visual, pero puedes seleccionar y escuchar el fragmento."; }
        } else {
          drawWave(new Array(600).fill(0.035));
          status.textContent = isEnglish ? "Audio ready. A detailed waveform could not be generated, but you can still select and listen to the clip." : "Audio listo. No se pudo generar la onda detallada para este archivo, pero puedes seleccionar y escuchar el fragmento.";
        }
      }
    }, {once:true});
    mediaPlayer.addEventListener("play", () => {
      if (mediaPlayer.currentTime < Number(startRange.value) || mediaPlayer.currentTime >= Number(endRange.value)) {
        mediaPlayer.currentTime = Number(startRange.value);
      }
    });
    mediaPlayer.addEventListener("timeupdate", () => {
      if (mediaPlayer && mediaPlayer.currentTime >= Number(endRange.value)) { mediaPlayer.pause(); mediaPlayer.currentTime = Number(startRange.value); }
    });
  });
  startRange.addEventListener("input", () => {
    if (Number(startRange.value) >= Number(endRange.value)) startRange.value = String(Math.max(0,Number(endRange.value)-0.1));
    updateSelection();
  });
  endRange.addEventListener("input", () => {
    if (Number(endRange.value) <= Number(startRange.value)) endRange.value = String(Math.min(Number(endRange.max),Number(startRange.value)+0.1));
    updateSelection();
  });
}

if (id === "pdf-merge" || id === "pdf-delete" || id === "pdf-blank") {
  const previewContent = document.getElementById("pdfPreviewContent");
  const status = document.querySelector(".pdf-preview-status");

  fields.querySelectorAll('input[type="file"]').forEach(input => {
    input.addEventListener("change", async () => {
      previewContent.innerHTML = "";

      const files = Array.from(input.files || []);

      if (!files.length) {
        status.textContent = isEnglish ? "Choose your PDF files." : "Selecciona tus archivos PDF.";
        return;
      }

      status.textContent = isEnglish ? "Preparing preview..." : "Preparando vista previa...";

      try {
      for (let i = 0; i < files.length; i++) {
  await renderPdfPreview(files[i], previewContent, i);
}
      } catch (error) {
        console.error("Error al mostrar PDF:", error);
        status.textContent = isEnglish ? "One of the PDF files could not be displayed. Check that the file is valid." : "No se pudo mostrar uno de los PDF. Comprueba que el archivo sea válido.";
      }
    });
  });
}

  message.className = "message";
  message.textContent = "";
  document.getElementById("submit").disabled = false;
  document.getElementById("submit").textContent = isEnglish ? (currentTool.calculator ? "Calculate" : (currentTool.cropper ? "Crop and download JPG" : (currentTool.ocr ? "Extract text" : (currentTool.clientOnly ? "Remove background" : "Process file")))) : (currentTool.calculator ? "Calcular" : (currentTool.aiClipper ? "Analizar video con IA" : (currentTool.cropper ? "Recortar y descargar JPG" : (currentTool.ocr ? "Extraer texto" : (currentTool.clientOnly ? "Quitar fondo" : "Procesar archivo")))));
  catalog.style.display = "none";
  document.querySelector(".hero").style.display = "none";
  document.querySelector(".search").style.display = "none";
  workspace.classList.add("active");
  window.scrollTo({ top:0, behavior:"smooth" });
}

function backToCatalog() {
  // Desde una página individual, volver al catálogo principal.
  if (window.location.pathname !== "/") {
    window.location.href = isEnglish ? "/en/" : "/";
    return;
  }

  workspace.classList.remove("active");
  catalog.style.display = "";
  document.querySelector(".hero").style.display = "";
  document.querySelector(".search").style.display = "";
  currentTool = null;
  window.scrollTo({ top:0, behavior:"smooth" });
}

// Cada herramienta abre su página SEO individual y conserva una URL propia.
const pageTools = ${JSON.stringify(
  Object.fromEntries(
    Object.entries(toolPages).map(([path, page]) => [path, page.tool])
  )
)};

const toolPaths = Object.fromEntries(
  Object.entries(pageTools).map(([path, tool]) => [tool, path])
);
if (isEnglish) Object.assign(toolPaths, Object.fromEntries(Object.entries(englishToolRoutes).map(([path, source]) => [pageTools[source], path]).filter(([tool]) => Boolean(tool))));

// Delegación de eventos: permite abrir cualquier tarjeta incluso si su contenido interno recibe el clic.
document.addEventListener("click", event => {
  const button = event.target.closest(".tool");
  if (!button) return;

  const toolId = button.dataset.tool;
  // Los enlaces del catálogo inglés navegan mediante su href normal.
  if (!toolId) return;

  event.preventDefault();
  const toolPath = toolPaths[toolId];

  if (toolPath && window.location.pathname !== toolPath) {
    window.location.href = toolPath;
    return;
  }

  openTool(toolId);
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

async function runBackgroundRemoval(file, statusElement, resultCanvas) {
  const loadRuntime = () => new Promise((resolve, reject) => {
    if (window.ort) return resolve(window.ort);
    const existing = document.querySelector('script[data-onnxruntime]');
    if (existing) {
      existing.addEventListener("load", () => resolve(window.ort), {once:true});
      existing.addEventListener("error", () => reject(new Error(isEnglish ? "The processing engine could not be loaded." : "No se pudo cargar el motor de procesamiento.")), {once:true});
      return;
    }
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort.min.js";
    script.dataset.onnxruntime = "true";
    script.onload = () => resolve(window.ort);
    script.onerror = () => reject(new Error(isEnglish ? "The processing engine could not be loaded. Check your connection." : "No se pudo cargar el motor de procesamiento. Comprueba tu conexión."));
    document.head.appendChild(script);
  });

  if (!window.nappixBgSession) {
    statusElement.textContent = isEnglish ? "Preparing the AI engine..." : "Preparando el motor de inteligencia artificial...";
    const ort = await loadRuntime();
    ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
    ort.env.wasm.numThreads = 1;
    const modelUrl = "https://huggingface.co/edgetools/u2netp/resolve/main/u2netp.onnx";
    statusElement.textContent = isEnglish ? "Downloading the detection model (first use only)..." : "Descargando el modelo de detección (solo la primera vez)...";
    // WASM evita la ruta WebGPU, que no admite MaxPool con ceil_mode en este modelo.
    window.nappixBgSession = await ort.InferenceSession.create(modelUrl, {
      executionProviders: ["wasm"]
    });
  }

  statusElement.textContent = isEnglish ? "Analyzing the image..." : "Analizando la imagen...";
  const bitmap = await createImageBitmap(file);
  if (bitmap.width * bitmap.height > 20000000) {
    bitmap.close();
    throw new Error(isEnglish ? "The image exceeds 20 megapixels. Reduce its dimensions and try again." : "La imagen supera los 20 megapíxeles. Reduce sus dimensiones e inténtalo de nuevo.");
  }

  const size = 320;
  const inputCanvas = document.createElement("canvas");
  inputCanvas.width = size;
  inputCanvas.height = size;
  const inputContext = inputCanvas.getContext("2d", {willReadFrequently:true});
  // Mantiene la proporción original: deformar retratos a un cuadrado
  // puede confundir al modelo en los bordes del cabello y los hombros.
  const inputScale = Math.min(size / bitmap.width, size / bitmap.height);
  const scaledWidth = bitmap.width * inputScale;
  const scaledHeight = bitmap.height * inputScale;
  const inputOffsetX = (size - scaledWidth) / 2;
  const inputOffsetY = (size - scaledHeight) / 2;
  inputContext.fillStyle = "#777777";
  inputContext.fillRect(0, 0, size, size);
  inputContext.drawImage(bitmap, inputOffsetX, inputOffsetY, scaledWidth, scaledHeight);
  const pixels = inputContext.getImageData(0, 0, size, size).data;
  const input = new Float32Array(3 * size * size);
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = (y * size + x) * 4;
      const i = y * size + x;
      input[i] = (pixels[p] / 255 - mean[0]) / std[0];
      input[size * size + i] = (pixels[p + 1] / 255 - mean[1]) / std[1];
      input[2 * size * size + i] = (pixels[p + 2] / 255 - mean[2]) / std[2];
    }
  }

  statusElement.textContent = isEnglish ? "Removing the background. This may take a few seconds..." : "Quitando el fondo. Esto puede tardar unos segundos...";
  const ort = window.ort;
  const session = window.nappixBgSession;
  const tensor = new ort.Tensor("float32", input, [1, 3, size, size]);
  const outputMap = await session.run({[session.inputNames[0]]: tensor});
  const output = outputMap[session.outputNames[0]].data;
  // Conserva la probabilidad original del modelo: normalizar por min/max
  // vuelve visibles sombras débiles del fondo como si fueran parte del sujeto.
  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = size;
  maskCanvas.height = size;
  const maskContext = maskCanvas.getContext("2d");
  const maskImage = maskContext.createImageData(size, size);
  // Un umbral ligeramente más firme reduce restos del fondo sobre la persona
  // sin aplicar un recorte duro que elimine cabello o ropa.
  const lowerCutoff = 0.42;
  const upperCutoff = 0.70;
  for (let i = 0; i < size * size; i++) {
    const probability = Math.max(0, Math.min(1, output[i]));
    const t = Math.max(0, Math.min(1, (probability - lowerCutoff) / (upperCutoff - lowerCutoff)));
    // Curva suave: elimina respuestas tenues del fondo y mantiene bordes naturales.
    const alpha = Math.round((t * t * (3 - 2 * t)) * 255);
    const p = i * 4;
    maskImage.data[p] = 255;
    maskImage.data[p + 1] = 255;
    maskImage.data[p + 2] = 255;
    maskImage.data[p + 3] = alpha;
  }
  maskContext.putImageData(maskImage, 0, 0);

  if (!resultCanvas) {
    bitmap.close();
    throw new Error("No se encontró el área de vista previa de la imagen.");
  }
  resultCanvas.width = bitmap.width;
  resultCanvas.height = bitmap.height;
  const resultContext = resultCanvas.getContext("2d", {willReadFrequently:true});
  resultContext.drawImage(bitmap, 0, 0);
  const maskFull = document.createElement("canvas");
  maskFull.width = bitmap.width;
  maskFull.height = bitmap.height;
  const maskFullContext = maskFull.getContext("2d", {willReadFrequently:true});
  // Descarta el relleno añadido para conservar la proporción y ajusta
  // únicamente la zona de la máscara que corresponde a la fotografía.
  maskFullContext.drawImage(
    maskCanvas,
    inputOffsetX, inputOffsetY, scaledWidth, scaledHeight,
    0, 0, bitmap.width, bitmap.height
  );
  const imageData = resultContext.getImageData(0, 0, bitmap.width, bitmap.height);
  const maskData = maskFullContext.getImageData(0, 0, bitmap.width, bitmap.height).data;
  for (let i = 0; i < imageData.data.length; i += 4) {
    imageData.data[i + 3] = Math.round(imageData.data[i + 3] * maskData[i + 3] / 255);
  }
  resultContext.putImageData(imageData, 0, 0);
  bitmap.close();
  statusElement.textContent = isEnglish ? "Background removed! Preview the result and download your transparent PNG." : "¡Fondo eliminado! Revisa la vista previa y descarga tu PNG transparente.";
  return new Promise((resolve, reject) => {
    resultCanvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(isEnglish ? "The PNG image could not be created." : "No se pudo crear la imagen PNG.")), "image/png");
  });
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (!currentTool) return;
  if (currentTool.endpoint === "/api/media/video-merge") {
    const selected = form.querySelector('input[type="file"][name="files"]').files;
    if (!selected || selected.length < 2) {
      message.className = "message error";
      message.textContent = isEnglish ? "Select at least 2 videos before merging." : "Selecciona al menos 2 videos antes de unirlos.";
      return;
    }
  }
  const button = document.getElementById("submit");
  button.disabled = true;
  button.textContent = isEnglish ? "Processing..." : "Procesando...";
  message.className = "message";
  message.textContent = "";

  if (currentTool.calculator) {
    try {
      const mode = fields.querySelector("#percentage-operation").value;
      const amountText = fields.querySelector("#percentage-amount").value;
      const rateText = fields.querySelector("#percentage-rate").value;
      const first = Number(amountText);
      const second = Number(rateText);
      if (!Number.isFinite(first) || !Number.isFinite(second) || amountText.trim() === "" || rateText.trim() === "") {
        throw new Error(isEnglish ? "Enter both numbers to calculate." : "Introduce los dos valores para realizar el cálculo.");
      }
      let result, detail;
      if (mode === "of") {
        result = second * first / 100;
        detail = isEnglish ? first + "% of " + second + " equals " + result : first + "% de " + second + " es " + result;
      } else if (mode === "what") {
        if (second === 0) throw new Error(isEnglish ? "The total cannot be zero." : "El total no puede ser cero.");
        result = first / second * 100;
        detail = isEnglish ? first + " is " + result + "% of " + second : first + " representa el " + result + "% de " + second;
      } else if (mode === "increase") {
        result = first * (1 + second / 100);
        detail = isEnglish ? "Amount after a " + second + "% increase." : "Cantidad después de aumentar un " + second + "%.";
      } else {
        result = first * (1 - second / 100);
        detail = isEnglish ? "Amount after a " + second + "% decrease." : "Cantidad después de disminuir un " + second + "%.";
      }
      const formatted = new Intl.NumberFormat(isEnglish ? "en-US" : "es-CO", { maximumFractionDigits: 6 }).format(result);
      fields.querySelector("#percentage-result-value").textContent = mode === "what" ? formatted + "%" : formatted;
      fields.querySelector("#percentage-result-detail").textContent = detail;
      fields.querySelector("#percentage-result").hidden = false;
      message.className = "message success";
      message.textContent = isEnglish ? "Calculation completed." : "Cálculo realizado correctamente.";
    } catch (error) {
      message.className = "message error";
      message.textContent = error.message;
    } finally {
      button.disabled = false;
      button.textContent = isEnglish ? "Calculate" : "Calcular";
    }
    return;
  }

  if (currentTool.clientOnly && currentTool.ocr) {
    try {
      const fileInput = form.querySelector('input[type="file"][name="file"]');
      const file = fileInput && fileInput.files && fileInput.files[0];
      if (!file) throw new Error(isEnglish ? "Choose a PDF or image first." : "Selecciona primero un PDF o una imagen.");
      if (file.size > 15 * 1024 * 1024) throw new Error(isEnglish ? "The file exceeds 15 MB." : "El archivo supera los 15 MB.");
      const panel = fields.querySelector(".pdf-ocr-panel");
      const status = panel.querySelector(".pdf-ocr-status");
      const output = panel.querySelector("#pdfOcrResult");
      output.value = "";
      const language = fields.querySelector('select[name="language"]').value;
      status.textContent = isEnglish ? "Loading OCR engine..." : "Cargando motor de reconocimiento...";
      if (!window.Tesseract) {
        await new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
          script.onload = resolve;
          script.onerror = () => reject(new Error(isEnglish ? "Could not load the OCR engine. Check your internet connection and try again." : "No se pudo cargar el motor OCR. Comprueba tu conexión a internet e inténtalo de nuevo."));
          document.head.appendChild(script);
        });
      }
      const worker = await Tesseract.createWorker(language, 1, {
        logger: info => {
          if (info.status === "recognizing text") status.textContent = (isEnglish ? "Recognizing text: " : "Reconociendo texto: ") + Math.round((info.progress || 0) * 100) + "%";
          else if (info.status) status.textContent = isEnglish ? info.status : "Preparando reconocimiento...";
        }
      });
      try {
        const canvases = [];
        if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
          const pdfjsLib = await import("/pdfjs/pdf.mjs");
          pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.mjs";
          const pdf = await pdfjsLib.getDocument({data: await file.arrayBuffer(), isEvalSupported:false}).promise;
          if (pdf.numPages > 10) throw new Error(isEnglish ? "This tool supports PDFs with up to 10 pages per operation." : "Esta herramienta admite PDF de máximo 10 páginas por operación.");
          for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
            status.textContent = (isEnglish ? "Preparing page " : "Preparando página ") + pageNumber + "/" + pdf.numPages;
            const page = await pdf.getPage(pageNumber);
            const viewport = page.getViewport({scale:1.8});
            const canvas = document.createElement("canvas");
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            await page.render({canvasContext:canvas.getContext("2d"),viewport}).promise;
            canvases.push(canvas);
          }
        } else {
          const image = new Image();
          const imageUrl = URL.createObjectURL(file);
          try {
            await new Promise((resolve,reject) => { image.onload=resolve; image.onerror=reject; image.src=imageUrl; });
            const canvas = document.createElement("canvas");
            const scale = Math.min(1, 3000 / Math.max(image.naturalWidth,image.naturalHeight));
            canvas.width = Math.round(image.naturalWidth * scale);
            canvas.height = Math.round(image.naturalHeight * scale);
            canvas.getContext("2d").drawImage(image,0,0,canvas.width,canvas.height);
            canvases.push(canvas);
          } finally { URL.revokeObjectURL(imageUrl); }
        }
        const recognized = [];
        for (let i=0;i<canvases.length;i++) {
          status.textContent = (isEnglish ? "Recognizing page/image " : "Reconociendo página/imagen ") + (i+1) + "/" + canvases.length;
          const result = await worker.recognize(canvases[i]);
          recognized.push(result.data.text.trim());
          canvases[i].width = 0;
          canvases[i].height = 0;
        }
        output.value = recognized.map((text,index) => (recognized.length > 1 ? (isEnglish ? "--- Page " : "--- Página ") + (index+1) + " ---\\n" : "") + text).join("\\n\\n");
        if (!output.value.trim()) throw new Error(isEnglish ? "No readable text was detected. Try a clearer image." : "No se detectó texto legible. Prueba con una imagen más nítida.");
        status.textContent = isEnglish ? "Recognition complete. Review the text and copy or download it." : "Reconocimiento terminado. Revisa el texto, cópialo o descárgalo.";
        message.className = "message success";
        message.textContent = isEnglish ? "Text extracted successfully." : "¡Texto extraído correctamente!";
      } finally { await worker.terminate(); }
    } catch (error) {
      const status = fields.querySelector(".pdf-ocr-status");
      if (status) status.textContent = error.message || (isEnglish ? "OCR failed." : "No se pudo reconocer el texto.");
      message.className = "message error";
      message.textContent = error.message || (isEnglish ? "OCR failed." : "No se pudo reconocer el texto.");
    } finally {
      button.disabled = false;
      button.textContent = isEnglish ? "Extract text" : "Extraer texto";
    }
    return;
  }

  if (currentTool.clientOnly) {
    try {
      const fileInput = form.querySelector('input[type="file"][name="file"]');
      const file = fileInput && fileInput.files && fileInput.files[0];
      if (!file) throw new Error(isEnglish ? "Choose an image before continuing." : "Selecciona una imagen antes de continuar.");
      const status = fields.querySelector(".bg-remove-status");
      const downloadButton = fields.querySelector(".bg-remove-download");
      downloadButton._blob = null;
      downloadButton.disabled = true;
      downloadButton.style.display = "none";
      const resultCanvas = fields.querySelector(".bg-remove-canvas");
      const blob = await runBackgroundRemoval(file, status, resultCanvas);
      const baseName = file.name.replace(/\\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-") || "imagen";
      downloadButton._blob = blob;
      downloadButton._filename = baseName + "-nappix-sin-fondo.png";
      downloadButton.disabled = false;
      downloadButton.style.display = "block";
      status.textContent = isEnglish ? "Background removed! Preview the result and download your transparent PNG." : "¡Fondo eliminado! Revisa la vista previa y descarga tu PNG transparente.";
      message.className = "message success";
      message.textContent = isEnglish ? "Done! Preview the result and select Download PNG when you are ready." : "¡Listo! Revisa la vista previa y pulsa Descargar PNG cuando quieras.";
    } catch (error) {
      const status = fields.querySelector(".bg-remove-status");
      if (status) status.textContent = error.message || (isEnglish ? "The background could not be removed." : "No se pudo quitar el fondo.");
      const downloadButton = fields.querySelector(".bg-remove-download");
      if (downloadButton) {
        downloadButton._blob = null;
        downloadButton.disabled = true;
        downloadButton.style.display = "none";
      }
      message.className = "message error";
      message.textContent = error.message || (isEnglish ? "The background could not be removed." : "No se pudo quitar el fondo.");
    } finally {
      button.disabled = false;
      button.textContent = isEnglish ? "Remove background" : "Quitar fondo";
    }
    return;
  }

  try {
    let response;
    if (currentTool.cropper) {
      const editor = window.nappixResizeEditor;
      if (!editor || !editor.ready) throw new Error(isEnglish ? "Choose an image and wait for the preview to appear." : "Selecciona una imagen y espera a que aparezca la vista previa.");
      const croppedBlob = await new Promise((resolve, reject) => {
        editor.canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("No se pudo preparar la imagen.")), "image/jpeg", 0.94);
      });
      if (croppedBlob.size > 15 * 1024 * 1024) throw new Error(isEnglish ? "The resulting image exceeds 15 MB. Try a smaller size." : "La imagen resultante supera los 15 MB. Prueba con un tamaño menor.");
      const cropData = new FormData();
      cropData.append("file", croppedBlob, "foto.jpg");
      cropData.append("width", String(editor.width));
      cropData.append("height", String(editor.height));
      cropData.append("density", String(editor.density));
      response = await fetch(currentTool.endpoint, { method:"POST", body:cropData });
    } else if (currentTool.json) {
      const data = {};
      new FormData(form).forEach((value, key) => data[key] = value);
      response = await fetch(currentTool.endpoint, {
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify(data)
      });
  } else {
  const formData = new FormData(form);
  if (currentTool.endpoint === "/api/pdf/merge") {
  const pageOrder = Array.from(
    document.querySelectorAll("#pdfPreviewContent .pdf-page")
  ).map(card => ({
    fileIndex: Number(card.dataset.fileIndex),
    pageNumber: Number(card.dataset.pageNumber)
  }));

  formData.append("pageOrder", JSON.stringify(pageOrder));
}
if (currentTool.endpoint === "/api/pdf/delete-pages") {
  const selectedPages = Array.from(
    document.querySelectorAll("#pdfPreviewContent .pdf-page.selected")
  ).map(card => Number(card.dataset.pageNumber));
  if (!selectedPages.length) {
    throw new Error(isEnglish ? "Select at least one page to delete." : "Selecciona al menos una página que deseas eliminar.");
  }
  const pageOrder = Array.from(
    document.querySelectorAll("#pdfPreviewContent .pdf-page")
  ).map(card => Number(card.dataset.pageNumber));
  formData.append("pages", selectedPages.join(","));
  formData.append("pageOrder", JSON.stringify(pageOrder));
}

  response = await fetch(currentTool.endpoint, {
    method:"POST",
    body:formData
  });
}

    if (!response.ok) {
      let error = isEnglish ? "The file could not be processed." : "No se pudo procesar el archivo.";
      try {
        const data = await response.json();
        if (data.error) error = translateServerError(data.error);
      } catch {}
      throw new Error(error);
    }

    const blob = await response.blob();
    const disposition = response.headers.get("Content-Disposition") || "";
    const match = disposition.match(/filename="?([^";]+)"?/i);
    const filename = match ? match[1] : "archivo-nappix";
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    message.className = "message success";
    message.textContent = isEnglish ? "Done! Your file has been processed and the download has started." : "¡Listo! Tu archivo se ha procesado y la descarga ha comenzado.";
  } catch (error) {
    message.className = "message error";
    message.textContent = error.message || (isEnglish ? "An error occurred." : "Ocurrió un error.");
  } finally {
    button.disabled = false;
    button.textContent = isEnglish ? "Process file" : "Procesar archivo";
  }
});

// Abrir automáticamente la herramienta según la dirección


const englishPageTools = Object.fromEntries(Object.entries(englishToolRoutes).map(([path, source]) => [path, pageTools[source]]).filter(([, tool]) => Boolean(tool)));
const initialTool = pageTools[window.location.pathname] || englishPageTools[window.location.pathname];

if (initialTool) {
  openTool(initialTool);
}

// Compatibilidad con enlaces antiguos
if (window.location.hash === "#unir-pdf") {
  openTool("pdf-merge");
}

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