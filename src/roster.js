function splitLine(line) {
  if (line.includes(",")) {
    return line.split(",").map((x) => x.trim());
  }
  return line
    .split(/\s{2,}|\t+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export async function parseRosterFile(file) {
  if (!file) return [];

  const raw = await file.text();
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];

  const rows = lines.map(splitLine).filter((row) => row.length > 0);
  const roster = [];

  for (const row of rows) {
    const name = row[0] || "";
    const email = row.find((v) => v.includes("@")) || "";
    const id = row.find((v) => /^\d{6,12}$/.test(v)) || "";

    if (!name && !email && !id) continue;

    roster.push({
      name: name.trim(),
      email: email.trim(),
      id: id.trim(),
    });
  }

  return roster;
}

export function buildRosterMatchers(roster) {
  const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const names = roster
    .map((r) => r.name)
    .filter(Boolean)
    .map((name) => new RegExp(`\\b${escaped(name)}\\b`, "gi"));

  const emails = roster
    .map((r) => r.email)
    .filter(Boolean)
    .map((email) => new RegExp(escaped(email), "gi"));

  const ids = roster
    .map((r) => r.id)
    .filter(Boolean)
    .map((id) => new RegExp(`\\b${escaped(id)}\\b`, "g"));

  return { names, emails, ids };
}
