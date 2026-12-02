import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { deleteLab, importCompendium, listLabs } from "@/lib/compendium";
import { recordAccess } from "@/lib/accessLog";

// The catalogue is shared: a performing lab's compendium is the same whichever
// facility orders from it, so any facility admin may upload the lab's file.
// Which labs a FACILITY uses is per facility — see facilities/[id]/labs.

const MAX_MB = 20;

/** Every performing lab with its entry count. */
async function GET_handler() {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;
  return Response.json({ labs: await listLabs() });
}

/** Upload the lab's spreadsheet; each performing lab in it is replaced. */
async function POST_handler(request: Request) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;

  if (Number(request.headers.get("content-length")) > MAX_MB * 1024 * 1024) {
    return Response.json({ error: `The file is larger than ${MAX_MB} MB` }, { status: 413 });
  }
  let file: File | null = null;
  let api: unknown = null;
  try {
    const form = await request.formData();
    const f = form.get("file");
    if (f instanceof File) file = f;
    api = form.get("api");
  } catch {
    return Response.json({ error: "Upload could not be read" }, { status: 400 });
  }
  if (!file) return Response.json({ error: "A .xlsx file is required" }, { status: 400 });
  if (api !== "createorder" && api !== "ce") return Response.json({ error: "api must be createorder or ce" }, { status: 400 });
  if (file.size > MAX_MB * 1024 * 1024) return Response.json({ error: `The file is larger than ${MAX_MB} MB` }, { status: 413 });

  try {
    const result = await importCompendium(Buffer.from(await file.arrayBuffer()), file.name.replace(/\.xlsx$/i, ""), api);
    recordAccess(gate, "import_compendium", { facilityId: gate.facilityId, details: { api, labs: result.labs } });
    return Response.json(result);
  } catch (err) {
    // The parser's own messages name what is wrong with the sheet; anything
    // else (a database failure) is logged, not echoed.
    const message = err instanceof Error ? err.message : String(err);
    if (/zip|spreadsheet|compendium rows|columns/i.test(message)) return Response.json({ error: message }, { status: 400 });
    console.error(`[compendium] import failed: ${message}`);
    return Response.json({ error: "The compendium could not be imported" }, { status: 500 });
  }
}

/** Deletes one performing lab (?id=), with its rows and every facility's link to it. */
async function DELETE_handler(request: Request) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "A lab id is required" }, { status: 400 });
  const name = await deleteLab(id);
  if (!name) return Response.json({ error: "Lab not found" }, { status: 404 });
  recordAccess(gate, "delete_compendium_lab", { facilityId: gate.facilityId, details: { labs: [{ name, entries: 0 }] } });
  return Response.json({ deleted: name });
}

export const GET = withAudit("/api/admin/compendium", GET_handler);
export const DELETE = withAudit("/api/admin/compendium", DELETE_handler);
export const POST = withAudit("/api/admin/compendium", POST_handler);
