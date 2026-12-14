export function shouldDenyRead(bytes, maxReadBytes = 20480) {
  if (bytes > maxReadBytes) {
    return { deny: true, reason: `Read ${bytes} bytes exceeds ${maxReadBytes}` };
  }
  return { deny: false, reason: "" };
}
