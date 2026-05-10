export function slugifyRunIdPart(value: string, maxLength = 48): string {
  const slug = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, maxLength)
    .replace(/-+$/g, "");

  return slug.length > 0 ? slug : "task";
}

export type RunIdInput =
  | string
  | {
      title?: string;
      task?: string;
      content?: string;
    };

export function createRunId(input: RunIdInput, now = new Date()): string {
  const source =
    typeof input === "string" ? input : (input.title ?? input.task ?? input.content ?? "task");
  return `${formatUtcTimestamp(now)}-${slugifyRunIdPart(source)}`;
}

function formatUtcTimestamp(value: Date): string {
  const year = value.getUTCFullYear().toString().padStart(4, "0");
  const month = (value.getUTCMonth() + 1).toString().padStart(2, "0");
  const day = value.getUTCDate().toString().padStart(2, "0");
  const hour = value.getUTCHours().toString().padStart(2, "0");
  const minute = value.getUTCMinutes().toString().padStart(2, "0");
  const second = value.getUTCSeconds().toString().padStart(2, "0");
  return `${year}${month}${day}-${hour}${minute}${second}`;
}
