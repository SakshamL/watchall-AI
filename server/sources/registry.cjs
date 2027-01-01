// Canonical server registry for the extraction API.
//
// Server selection only accepts the canonical source ids, the generic public
// aliases server1...server11, and Auto. Legacy numeric codes and old provider
// aliases are deliberately not recognized so a request cannot silently fall
// through to a different server.

const CANONICAL_SOURCES = [
  "viduki",
  "vidnest",
  "netnaija",
  "movy",
  "vidrock",
  "vidly",
  "netmirror",
  "khdhub",
  "vixsrc",
  "hdhub4u",
  "vaplayer",
];

const SOURCE_ALIASES = Object.freeze(
  Object.assign(
    { auto: "auto" },
    ...CANONICAL_SOURCES.map((id, index) => ({
      [id]: id,
      [`server${index + 1}`]: id,
    }))
  )
);

function normalizeSource(value) {
  const token = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  if (!token) return "";
  return SOURCE_ALIASES[token] || "";
}

module.exports = { CANONICAL_SOURCES, SOURCE_ALIASES, normalizeSource };
