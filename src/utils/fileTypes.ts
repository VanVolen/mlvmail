// File-type labels and colors for attachment chips, including CAD/BIM formats
// common in architectural practice.

export interface FileKind {
  label: string;
  color: string;
  group: "pdf" | "cad" | "bim" | "image" | "office" | "archive" | "text" | "other";
}

const KINDS: Record<string, FileKind> = {
  pdf: { label: "PDF", color: "#C0392B", group: "pdf" },
  dwg: { label: "DWG", color: "#1F6FB2", group: "cad" },
  dxf: { label: "DXF", color: "#1F6FB2", group: "cad" },
  dwf: { label: "DWF", color: "#1F6FB2", group: "cad" },
  pln: { label: "PLN", color: "#2E7D6B", group: "bim" },
  pla: { label: "PLA", color: "#2E7D6B", group: "bim" },
  ifc: { label: "IFC", color: "#2E7D6B", group: "bim" },
  rvt: { label: "RVT", color: "#2E5E9E", group: "bim" },
  rfa: { label: "RFA", color: "#2E5E9E", group: "bim" },
  skp: { label: "SKP", color: "#B5651D", group: "cad" },
  "3dm": { label: "3DM", color: "#555B66", group: "cad" },
  jpg: { label: "JPG", color: "#8E44AD", group: "image" },
  jpeg: { label: "JPG", color: "#8E44AD", group: "image" },
  png: { label: "PNG", color: "#8E44AD", group: "image" },
  gif: { label: "GIF", color: "#8E44AD", group: "image" },
  tif: { label: "TIF", color: "#8E44AD", group: "image" },
  tiff: { label: "TIF", color: "#8E44AD", group: "image" },
  heic: { label: "HEIC", color: "#8E44AD", group: "image" },
  doc: { label: "DOC", color: "#2B579A", group: "office" },
  docx: { label: "DOCX", color: "#2B579A", group: "office" },
  xls: { label: "XLS", color: "#217346", group: "office" },
  xlsx: { label: "XLSX", color: "#217346", group: "office" },
  ppt: { label: "PPT", color: "#B7472A", group: "office" },
  pptx: { label: "PPTX", color: "#B7472A", group: "office" },
  zip: { label: "ZIP", color: "#7A6A3A", group: "archive" },
  rar: { label: "RAR", color: "#7A6A3A", group: "archive" },
  "7z": { label: "7Z", color: "#7A6A3A", group: "archive" },
  txt: { label: "TXT", color: "#69727E", group: "text" },
  csv: { label: "CSV", color: "#217346", group: "text" },
  eml: { label: "EML", color: "#69727E", group: "text" },
};

export function fileExtension(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function fileKind(name: string): FileKind {
  const ext = fileExtension(name);
  return KINDS[ext] ?? { label: (ext || "FILE").slice(0, 4).toUpperCase(), color: "#69727E", group: "other" };
}
