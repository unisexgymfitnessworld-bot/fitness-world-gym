import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const METHODS = new Set(["Cash", "UPI", "Card", "Bank Transfer", "Other"]);
const REFERENCE = /^[A-Za-z0-9/_-]{1,64}$/;

export function validateReceiptDocument(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { receiptNo, memberCode, amount, paidOn, method } = value;
  if (typeof receiptNo !== "string" || !REFERENCE.test(receiptNo) ||
      typeof memberCode !== "string" || !REFERENCE.test(memberCode) ||
      typeof amount !== "string" || !/^\d{1,9}\.\d{2}$/.test(amount) || Number(amount) <= 0 ||
      typeof paidOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || !METHODS.has(method)) return null;
  const date = new Date(`${paidOn}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== paidOn) return null;
  return { receiptNo, memberCode, amount, paidOn, method };
}

export async function renderReceiptPdf(receipt) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(`Fitness World receipt ${receipt.receiptNo}`);
  const page = pdf.addPage([420, 420]);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.10, 0.13, 0.19);
  const dim = rgb(0.32, 0.37, 0.45);
  const accent = rgb(0.65, 0.06, 0.25);
  const draw = (text, y, size = 11, font = regular, color = ink) => {
    page.drawText(text, { x: 32, y, size, font, color });
  };
  draw("FITNESS WORLD", 374, 22, bold, accent);
  draw("Payment receipt", 346, 16, bold);
  page.drawRectangle({ x: 32, y: 258, width: 356, height: 63, color: rgb(0.98, 0.93, 0.95) });
  page.drawText("Amount received", { x: 46, y: 299, size: 11, font: regular, color: dim });
  const amount = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(receipt.amount));
  page.drawText(`INR ${amount}`, { x: 46, y: 274, size: 19, font: bold, color: accent });
  const pairs = [["Receipt number", receipt.receiptNo], ["Member ID", receipt.memberCode], ["Payment date (IST)", receipt.paidOn], ["Payment method", receipt.method]];
  pairs.forEach(([label, value], index) => {
    const y = 231 - index * 42;
    draw(label, y, 10, bold, dim);
    const width = regular.widthOfTextAtSize(value, 12);
    draw(value, y - 17, Math.min(12, 356 * 12 / width));
  });
  draw("Thank you for training with us.", 35, 11, regular, dim);
  return Buffer.from(await pdf.save());
}
