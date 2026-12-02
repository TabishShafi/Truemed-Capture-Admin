import { withAudit } from "@/lib/withAudit";
import { requireSuperAdmin } from "@/lib/auth";
import { icd10Count, importIcd10 } from "@/lib/icd10";
import { recordAccess } from "@/lib/accessLog";

// The ICD-10-CM list is global and changes once a year: TrueMed staff load
// CMS's file. 20 MB is three times the 2027 file.
const MAX_MB = 20;

async function GET_handler() {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;
  return Response.json({ codes: await icd10Count() });
}

async function POST_handler(request: Request) {
  const gate = await requireSuperAdmin();
  if (gate instanceof Response) return gate;
  if (Number(request.headers.get("content-length")) > MAX_MB * 1024 * 1024) {
    return Response.json({ error: `The file is larger than ${MAX_MB} MB` }, { status: 413 });
  }
  let file: File | null = null;
  try {
    const f = (await request.formData()).get("file");
    if (f instanceof File) file = f;
  } catch {
    return Response.json({ error: "Upload could not be read" }, { status: 400 });
  }
  if (!file) return Response.json({ error: "The icd10cm_codes text file is required" }, { status: 400 });
  if (file.size > MAX_MB * 1024 * 1024) return Response.json({ error: `The file is larger than ${MAX_MB} MB` }, { status: 413 });
  try {
    const result = await importIcd10(Buffer.from(await file.arrayBuffer()));
    recordAccess(gate, "import_icd10", { facilityId: null, details: { codes: result.codes } });
    return Response.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/No ICD-10 codes/.test(message)) return Response.json({ error: message }, { status: 400 });
    console.error(`[icd10] import failed: ${message}`);
    return Response.json({ error: "The ICD-10 list could not be imported" }, { status: 500 });
  }
}

export const GET = withAudit("/api/admin/icd10", GET_handler);
export const POST = withAudit("/api/admin/icd10", POST_handler);
