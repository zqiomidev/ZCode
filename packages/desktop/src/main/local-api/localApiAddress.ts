function parseIpv4(value: string): [number, number, number, number] | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  if (octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return octets as [number, number, number, number];
}

function isLoopbackOrPrivateIpv4(value: string): boolean {
  const parsed = parseIpv4(value);
  if (!parsed) return false;
  const [a, b] = parsed;
  if (a === 127) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

export function normalizeLocalApiHost(host: string): string {
  const trimmed = host.trim().toLowerCase();
  const unbracketed =
    trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  if (unbracketed === "localhost") return "127.0.0.1";
  return unbracketed;
}

export function isLoopbackOrPrivateAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = normalizeLocalApiHost(address);
  const mappedV4 = normalized.startsWith("::ffff:") ? normalized.slice("::ffff:".length) : "";
  if (mappedV4) return isLoopbackOrPrivateIpv4(mappedV4);
  if (parseIpv4(normalized)) return isLoopbackOrPrivateIpv4(normalized);
  if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") return true;
  if (normalized.startsWith("fe80:") || normalized.startsWith("fc") || normalized.startsWith("fd")) {
    return true;
  }
  return false;
}

export function isAllowedLocalApiBindHost(host: string): boolean {
  const normalized = normalizeLocalApiHost(host);
  if (normalized === "0.0.0.0" || normalized === "::") return true;
  return isLoopbackOrPrivateAddress(normalized);
}
