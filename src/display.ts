import { fields, type Json } from "./model.js";

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function showRows(rows: Json[], key: string, detail: string): string {
  return rows
    .filter(fields)
    .map((row) => {
      const summary = String(row[detail] ?? row.error ?? "")
        .replaceAll(/\s+/g, " ")
        .trim();
      return String(row[key]) + (summary ? "  " + summary : "");
    })
    .join("\n");
}

export function display(cmd: string, value: unknown): string {
  if (Array.isArray(value)) {
    if (cmd === "list")
      return (
        value
          .filter(fields)
          .map((row) => {
            const lines = [showRows([row], "name", "description")];
            // Several ways in: name each with the inputs it needs.
            if (Array.isArray(row.starts) && row.starts.length > 1)
              for (const start of row.starts.filter(fields))
                lines.push(
                  "  --start " +
                    start.name +
                    "  needs " +
                    (Array.isArray(start.inputs) && start.inputs.length
                      ? start.inputs.join(", ")
                      : "no input") +
                    (start.description ? "  " + start.description : ""),
                );
            return lines.join("\n");
          })
          .join("\n") || "No workflows yet. Use overmaind new NAME."
      );
    if (cmd === "runs")
      return (
        value
          .map((r) =>
            [r.name, r.id, r.finished ? "closed" : "active", r.workflow].filter(Boolean).join("  "),
          )
          .join("\n") || "No runs in this project."
      );
    if (cmd === "steps")
      return showRows(
        value.filter(fields).map((step) => ({ ...step, name: step.name ?? step.file })),
        "name",
        "description",
      ) || "No reusable steps in this project.";
  }
  if (!fields(value) || typeof value.status !== "string") return pretty(value);
  const lines = [
    [value.name, value.workflow, value.status].filter(Boolean).join(" · "),
    "Run " + value.run,
  ];
  if (value.activeRun && value.activeRun !== value.run)
    lines.push("Child " + value.activeRun + " · " + value.activeWorkflow);
  if (value.title)
    lines.push("", String(value.title), String(value.instructions));
  if (Array.isArray(value.held) && value.held.length) {
    lines.push("", "Assigned visits");
    for (const visit of value.held.filter(fields))
      lines.push(
        visit.step + " · " + visit.owner + " · ownership " + visit.ownership,
      );
  }
  if (Array.isArray(value.available) && value.available.length)
    lines.push(
      "",
      "Available visits",
      ...value.available.filter(fields).map((v) => v.step + " · " + v.visit),
    );
  const handoff = Array.isArray(value.transfers) && value.transfers.at(-1);
  if (fields(handoff))
    lines.push("", "Handoff from " + handoff.from, String(handoff.note));
  if (fields(value.inputs) && Object.keys(value.inputs).length)
    lines.push("", "Inputs", pretty(value.inputs));
  if (value.previous != null)
    lines.push("", "Previous result", pretty(value.previous));
  if (value.reason) lines.push("", String(value.reason));
  if (fields(value.action))
    lines.push(value.action.label + ": " + value.action.url);
  if (fields(value.publication))
    lines.push("Visit results: " + value.publication.route);
  if (Array.isArray(value.outcomes) && value.outcomes.length > 1)
    lines.push("", "Outcomes: " + value.outcomes.join(", "));
  if (Array.isArray(value.command)) {
    const options =
      value.command[0] === "done"
        ? Array.isArray(value.outcomes) && value.outcomes.length > 1
          ? " --outcome NAME --result JSON"
          : " [--result JSON]"
        : "";
    lines.push("", "overmaind " + value.command.join(" ") + options);
  }
  if (value.outputs) lines.push("", "Outputs", pretty(value.outputs));
  return lines.join("\n");
}
