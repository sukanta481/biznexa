import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { requireAdmin, unauthorized } from "@/lib/admin-guard";
import { isS3Configured, putObject } from "@/lib/storage";

export const runtime = "nodejs";

const ALLOWED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/svg+xml",
  "image/avif",
]);

const MAX_SIZE = 5 * 1024 * 1024; // 5 MB

function sanitizeFilename(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_{2,}/g, "_")
    .toLowerCase();
}

export async function POST(request: Request) {
  try {
    const admin = await requireAdmin();
    if (!admin) return unauthorized();

    const formData = await request.formData();
    const file = formData.get("file");

    if (!file || typeof file === "string") {
      return Response.json(
        { ok: false, error: "No file provided." },
        { status: 400 },
      );
    }

    if (!ALLOWED_TYPES.has(file.type)) {
      return Response.json(
        {
          ok: false,
          error: `Unsupported file type: ${file.type}. Allowed: JPEG, PNG, WebP, GIF, SVG, AVIF.`,
        },
        { status: 400 },
      );
    }

    if (file.size > MAX_SIZE) {
      return Response.json(
        { ok: false, error: "File exceeds the 5 MB limit." },
        { status: 400 },
      );
    }

    const timestamp = Date.now();
    const sanitized = sanitizeFilename(file.name);
    const filename = `${timestamp}-${sanitized}`;
    const buffer = Buffer.from(await file.arrayBuffer());

    // S3 when it is configured, otherwise this server's own disk. Production is
    // a single VM whose disk is permanent, and Nginx serves /uploads/ from it:
    // `next start` only serves files that were in public/ at build time.
    // A read-only host fails the write below and reports why.
    let url: string;
    if (await isS3Configured()) {
      const key = `uploads/${filename}`;
      const stored = await putObject(key, buffer, file.type);
      if (!stored.ok || !stored.url) {
        return Response.json(
          { ok: false, error: `S3 upload failed: ${stored.error ?? "unknown error"}` },
          { status: 502 },
        );
      }
      url = stored.url;
    } else {
      try {
        const uploadDir = join(process.cwd(), "public", "uploads");
        await mkdir(uploadDir, { recursive: true });
        const filepath = join(uploadDir, filename);
        await writeFile(filepath, buffer);
      } catch (diskError) {
        const reason = diskError instanceof Error ? diskError.message : String(diskError);
        return Response.json(
          { ok: false, error: `Could not write to public/uploads: ${reason}` },
          { status: 500 },
        );
      }
      url = `/uploads/${filename}`;
    }

    return Response.json({ ok: true, url, filename });
  } catch (error) {
    console.error("[upload] Error:", error);
    const message =
      error instanceof Error ? error.message : "Upload failed.";
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
