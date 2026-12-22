import { z } from "zod";

/**
 * A file to download, as an `outputStructure: "detailed"` response: `attachment`, so a browser
 * saves it instead of showing it. Over RPC the client gets the `File` itself in `body`.
 */
export const download = (file: File) => ({
  // The name carries the organization's slug, which only the form that creates it checks: a quote
  // would break the header, a character outside Latin-1 the response.
  headers: { "content-disposition": `attachment; filename="${file.name.replace(/[^\w.-]/g, "_")}"` },
  body: file,
});

export const downloadOutput = z.object({ headers: z.object({ "content-disposition": z.string() }), body: z.file() });
