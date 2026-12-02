export interface PixPayloadInput {
  key: string;
  name: string;
  city: string;
  amount?: number;
  txid?: string;
  description?: string;
}

function normalizeText(value: string, maxLength: number): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w\s.-]/g, "")
    .trim()
    .toUpperCase()
    .slice(0, maxLength);
}

function emv(id: string, value: string): string {
  const len = String(value.length).padStart(2, "0");
  return `${id}${len}${value}`;
}

function crc16Ccitt(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if (crc & 0x8000) crc = ((crc << 1) ^ 0x1021) & 0xffff;
      else crc = (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

export function generatePixPayload(input: PixPayloadInput): string {
  const key = input.key.trim();
  const name = normalizeText(input.name, 25) || "RECEBEDOR";
  const city = normalizeText(input.city, 15) || "BRASIL";
  const txid = normalizeText(input.txid || "***", 25).replace(/\s+/g, "") || "***";
  const description = input.description ? normalizeText(input.description, 50) : "";

  const merchantAccountParts = [emv("00", "br.gov.bcb.pix"), emv("01", key)];
  if (description) merchantAccountParts.push(emv("02", description));
  const merchantAccount = emv("26", merchantAccountParts.join(""));

  const additionalData = emv("62", emv("05", txid));

  const parts = [
    emv("00", "01"),
    merchantAccount,
    emv("52", "0000"),
    emv("53", "986"),
  ];

  if (input.amount !== undefined && Number.isFinite(input.amount) && input.amount > 0) {
    parts.push(emv("54", input.amount.toFixed(2)));
  }

  parts.push(emv("58", "BR"));
  parts.push(emv("59", name));
  parts.push(emv("60", city));
  parts.push(additionalData);
  parts.push("6304");

  const payload = parts.join("");
  return payload + crc16Ccitt(payload);
}
