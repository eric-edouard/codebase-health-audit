import type { ComponentChildren } from "preact";

interface MatrixTableShellProps {
  areas: string[];
  angles: string[];
  renderCell: (area: string, angle: string) => ComponentChildren;
}

/** Shared matrix table shell used by both LiveRunView and ReaderView. */
export function MatrixTableShell({ areas, angles, renderCell }: MatrixTableShellProps) {
  return (
    <div class="overflow-x-auto">
      <table class="w-full text-left border-collapse">
        <thead>
          <tr class="text-xs text-[var(--fg-muted)]">
            <th class="py-2 pr-4 font-normal">Area</th>
            {angles.map((a) => (
              <th key={a} class="py-2 px-2 font-normal text-center">
                {a}
              </th>
            ))}
          </tr>
        </thead>
        <tbody class="divide-y divide-stone-200/40 dark:divide-stone-800/40">
          {areas.map((area) => (
            <tr key={area}>
              <td class="py-2.5 pr-4 text-sm font-medium">{area}</td>
              {angles.map((angle) => {
                const content = renderCell(area, angle);
                if (!content) {
                  return (
                    <td key={angle} class="py-2 px-2 text-center text-[var(--fg-muted)]">
                      ·
                    </td>
                  );
                }
                return (
                  <td key={angle} class="py-2 px-2 text-center">
                    {content}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
