/**
 * The viewer must not move when a new image arrives.
 *
 * The gallery is newest-first, so a new arrival is PREPENDED and every index
 * shifts by one. Keeping the index meant the same number pointed at a different
 * picture, which is the "it jumps to the next image" report; the clamp then slid
 * it to a third one on the way back.
 *
 * This mirrors the identity tracking in image-stage.ts against a plain list.
 */
const failures: string[] = [];
function check(label: string, condition: boolean) {
  if (!condition) failures.push(label);
  console.log(`${condition ? "ok  " : "fail"}  ${label}`);
}

type Entry = { id: string; url: string };

/** The fixed refresh: re-find the cursor by identity. */
function refreshByIdentity(list: Entry[], currentId: string, index: number) {
  if (list.length === 0) return 0;
  const found = list.findIndex((e) => e.id === currentId);
  return found >= 0 ? found : Math.min(Math.max(0, index), list.length - 1);
}

/** The old refresh: hold the number, then clamp. */
function refreshByIndex(list: Entry[], index: number) {
  return Math.min(index, list.length - 1);
}

const list: Entry[] = [
  { id: "c", url: "c" },
  { id: "b", url: "b" },
  { id: "a", url: "a" },
];

// The reader is looking at "b", which is index 1.
const lookingAt = 1;
check("starts on b", list[lookingAt].id === "b");

// A new image is generated and prepended, as the gallery does.
const grown: Entry[] = [{ id: "d", url: "d" }, ...list];

const oldIdx = refreshByIndex(grown, lookingAt);
const newIdx = refreshByIdentity(grown, "b", lookingAt);

check(
  `old behaviour slid to a different image (index ${oldIdx} = "${grown[oldIdx].id}")`,
  grown[oldIdx].id !== "b",
);
check(
  `identity tracking keeps the same image (index ${newIdx} = "${grown[newIdx].id}")`,
  grown[newIdx].id === "b",
);

// Three arrivals in a row must still hold.
let many = list.slice();
for (const id of ["d", "e", "f"]) {
  many = [{ id, url: id }, ...many];
  const at = refreshByIdentity(many, "b", lookingAt);
  check(`after ${many.length - list.length} arrival(s) still on b`, many[at].id === "b");
}

// Deleting the current image must not produce a blank frame: fall back cleanly.
const withoutB = grown.filter((e) => e.id !== "b");
const fallback = refreshByIdentity(withoutB, "b", 1);
check("a deleted current image falls back in range", fallback >= 0 && fallback < withoutB.length);

// An empty gallery must not throw or produce a negative index.
check("empty gallery is safe", refreshByIdentity([], "b", 0) === 0);

if (failures.length) {
  console.error(`\n${failures.length} failure(s):`);
  for (const f of failures) console.error(" - " + f);
  process.exit(1);
}
console.log("\nall viewer-index checks passed");
