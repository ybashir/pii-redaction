function readUint16(view, offset) {
  return view.getUint16(offset, true);
}

function readUint32(view, offset) {
  return view.getUint32(offset, true);
}

async function inflateDeflateRaw(buffer) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("Deflate decompression is not available in this browser.");
  }

  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function guessTypeFromName(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".txt") || lower.endsWith(".md")) return "text/plain";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return "application/octet-stream";
}

export async function extractZipEntries(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = [];

  let offset = 0;
  while (offset + 30 < view.byteLength) {
    const signature = readUint32(view, offset);
    if (signature !== 0x04034b50) {
      break;
    }

    const flags = readUint16(view, offset + 6);
    const method = readUint16(view, offset + 8);
    const compressedSize = readUint32(view, offset + 18);
    const uncompressedSize = readUint32(view, offset + 22);
    const fileNameLength = readUint16(view, offset + 26);
    const extraLength = readUint16(view, offset + 28);

    const nameStart = offset + 30;
    const nameEnd = nameStart + fileNameLength;
    const entryName = new TextDecoder().decode(bytes.slice(nameStart, nameEnd));

    const dataStart = nameEnd + extraLength;
    if (flags & 0x08) {
      throw new Error("ZIP data descriptor format is not yet supported in this prototype.");
    }

    const dataEnd = dataStart + compressedSize;
    const compressed = bytes.slice(dataStart, dataEnd);

    let payload;
    if (method === 0) {
      payload = compressed;
    } else if (method === 8) {
      payload = await inflateDeflateRaw(compressed);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${entryName}.`);
    }

    if (uncompressedSize && payload.length !== uncompressedSize) {
      // Continue despite mismatch; some archives may report inconsistent sizes.
    }

    if (!entryName.endsWith("/")) {
      const extractedName = `${file.name.replace(/\.zip$/i, "")}/${entryName}`;
      entries.push(
        new File([payload], extractedName, {
          type: guessTypeFromName(entryName),
        })
      );
    }

    offset = dataEnd;
  }

  return entries;
}

export async function expandFilesForProcessing(files) {
  const expanded = [];

  for (const file of files) {
    if (file.name.toLowerCase().endsWith(".zip")) {
      const entries = await extractZipEntries(file);
      expanded.push(...entries);
      continue;
    }

    expanded.push(file);
  }

  return expanded;
}
