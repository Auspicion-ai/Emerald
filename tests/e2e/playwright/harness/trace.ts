export function redactTraceArtifact(text: string, markers: readonly string[]): string {
  let out = text
  for (const marker of markers) out = out.split(marker).join('<redacted>')
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, '<redacted>')
  out = out.replace(/(?:file:\/\/|\/|~\/|[A-Za-z]:[\\/]|\\\\)[^\n\r"'}\]\),;]*/g, '<redacted-path>')
  return out.replace(/(?:token|secret|password|cookie|capability|authorization)\s*[:=]\s*\S+/gi, '<redacted>')
}
