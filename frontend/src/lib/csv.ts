export function csvCell(value: unknown): string {
  const rawText = String(value ?? "");
  const text = typeof value === "string" && /^[\u0000-\u0020\uFEFF]*[=+\-@]/.test(rawText)
    ? `'${rawText}`
    : rawText;

  return text.includes(",") || text.includes('"') || text.includes("\n") || text.includes("\r")
    ? `"${text.replace(/"/g, '""')}"`
    : text;
}

export function downloadBlob(content: string, type: string, fileName: string): void {
  const downloadContent = type.toLowerCase().includes("text/csv") && !content.startsWith("\uFEFF")
    ? `\uFEFF${content}`
    : content;
  const blob = new Blob([downloadContent], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.style.visibility = "hidden";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
