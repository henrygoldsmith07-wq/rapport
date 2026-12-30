import type { CSSProperties, ReactNode } from "react";

// A row of related facts aligned with space and type instead of separator
// characters (unslop part 5, rule 4). Items are spaced by the flex gap; the
// space text node between spans keeps the reading order intact for screen
// readers and for copied text.
export function Meta({
  items,
  className = "",
  style,
}: {
  items: ReactNode[];
  className?: string;
  style?: CSSProperties;
}) {
  const shown = items.filter((item) => item !== null && item !== undefined && item !== false && item !== "");
  if (shown.length === 0) return null;
  return (
    <p className={`flex flex-wrap items-center gap-x-2.5 gap-y-1 ${className}`} style={style}>
      {shown.map((item, index) => (
        <span key={index}>
          {index > 0 ? " " : null}
          {item}
        </span>
      ))}
    </p>
  );
}
