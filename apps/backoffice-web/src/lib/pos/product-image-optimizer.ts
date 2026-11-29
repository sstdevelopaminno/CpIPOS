type OptimizedImageFormat = "webp" | "jpeg";

export type OptimizedImage = {
  display: Blob;
  thumbnail: Blob;
  displayWidth: number;
  displayHeight: number;
  thumbnailWidth: number;
  thumbnailHeight: number;
  displayFormat: OptimizedImageFormat;
  thumbnailFormat: OptimizedImageFormat;
};

type RenderedImage = {
  blob: Blob;
  width: number;
  height: number;
  format: OptimizedImageFormat;
};

const ACCEPTED_SOURCE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const SOURCE_MAX_BYTES = 20 * 1024 * 1024;
const OPTIMIZED_FORMAT_EXTENSION: Record<OptimizedImageFormat, string> = {
  webp: "webp",
  jpeg: "jpg"
};

function optimizedFileName(prefix: "display" | "thumbnail", format: OptimizedImageFormat) {
  return `${prefix}.${OPTIMIZED_FORMAT_EXTENSION[format]}`;
}

function loadImage(file: File) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("image_decode_failed"));
    };
    image.src = url;
  });
}

function canvasToBlobType(canvas: HTMLCanvasElement, type: "image/webp" | "image/jpeg", quality: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob || blob.size <= 0) {
        reject(new Error(type === "image/webp" ? "webp_encode_failed" : "jpeg_encode_failed"));
        return;
      }
      resolve(blob);
    }, type, quality);
  });
}

async function canvasToOptimizedImageBlob(canvas: HTMLCanvasElement, webpQuality: number, jpegQuality: number): Promise<{ blob: Blob; format: OptimizedImageFormat }> {
  try {
    const webp = await canvasToBlobType(canvas, "image/webp", webpQuality);
    if (webp.type === "image/webp") return { blob: webp, format: "webp" };
  } catch {
    // Some Android WebViews and embedded browsers cannot encode Canvas to WebP. Fall back to JPEG.
  }

  const jpeg = await canvasToBlobType(canvas, "image/jpeg", jpegQuality);
  if (jpeg.type !== "image/jpeg") throw new Error("image_encode_failed");
  return { blob: jpeg, format: "jpeg" };
}

async function renderSquare(image: HTMLImageElement, maxSize: number, webpQuality: number, jpegQuality: number): Promise<RenderedImage> {
  const sourceWidth = Math.max(1, image.naturalWidth || image.width);
  const sourceHeight = Math.max(1, image.naturalHeight || image.height);
  const crop = Math.min(sourceWidth, sourceHeight);
  const sx = Math.max(0, (sourceWidth - crop) / 2);
  const sy = Math.max(0, (sourceHeight - crop) / 2);
  const outputSize = Math.min(maxSize, Math.max(320, crop));
  const canvas = document.createElement("canvas");
  canvas.width = outputSize;
  canvas.height = outputSize;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("canvas_unavailable");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, outputSize, outputSize);
  context.drawImage(image, sx, sy, crop, crop, 0, 0, outputSize, outputSize);
  const encoded = await canvasToOptimizedImageBlob(canvas, webpQuality, jpegQuality);
  return { blob: encoded.blob, width: outputSize, height: outputSize, format: encoded.format };
}

export async function optimizeProductImage(file: File): Promise<OptimizedImage> {
  if (!ACCEPTED_SOURCE_TYPES.has(file.type)) throw new Error("รองรับเฉพาะ JPG, PNG และ WebP");
  if (file.size <= 0 || file.size > SOURCE_MAX_BYTES) throw new Error("ไฟล์ต้นฉบับต้องมีขนาดไม่เกิน 20 MB");
  const image = await loadImage(file);
  const [display, thumbnail] = await Promise.all([
    renderSquare(image, 1200, 0.82, 0.86),
    renderSquare(image, 400, 0.76, 0.8)
  ]);
  if (display.blob.size > 1_572_864) throw new Error("รูปหลังปรับขนาดยังใหญ่เกิน 1.5 MB กรุณาเลือกรูปที่รายละเอียดน้อยลง");
  if (thumbnail.blob.size > 524_288) throw new Error("Thumbnail หลังปรับขนาดใหญ่เกิน 512 KB");
  return {
    display: display.blob,
    thumbnail: thumbnail.blob,
    displayWidth: display.width,
    displayHeight: display.height,
    thumbnailWidth: thumbnail.width,
    thumbnailHeight: thumbnail.height,
    displayFormat: display.format,
    thumbnailFormat: thumbnail.format
  };
}

export function productImageFormData(branchId:string, optimized:OptimizedImage){
 const form=new FormData();
 form.set("branch_id",branchId);
 form.set("display",optimized.display,optimizedFileName("display",optimized.displayFormat));
 form.set("thumbnail",optimized.thumbnail,optimizedFileName("thumbnail",optimized.thumbnailFormat));
 form.set("display_width",String(optimized.displayWidth));
 form.set("display_height",String(optimized.displayHeight));
 form.set("thumbnail_width",String(optimized.thumbnailWidth));
 form.set("thumbnail_height",String(optimized.thumbnailHeight));
 return form;
}
