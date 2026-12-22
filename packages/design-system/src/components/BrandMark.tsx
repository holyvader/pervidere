import { useColorMode } from "../colorMode.ts";

/** Match docs/brand/pervidere-iso.svg, using a single silhouette below 24 px. */
export function BrandMark({ size = 24, title = "Pervidere" }: { size?: number; title?: string }) {
  const mode = useColorMode();
  const small = size < 24;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      role="img"
      aria-label={title}
      data-brand={small ? "small" : "full"}
      style={{ display: "block", flexShrink: 0 }}
    >
      {small ? (
        <path fill={mode === "dark" ? "#86EFAC" : "#006B50"} fillRule="evenodd" transform="translate(256 256) scale(39.837168574 23)" d="M0 -10 5 -5 5 5 0 10 -3 7 -3 9 -4 10 -5 9 -5 -5Z M0 -6 -3 -3 -3 3 0 6 3 3 3 -3 0 -6Z"/>
      ) : (
        <g transform="translate(256 256) scale(39.837168574 23)">
          <path fill="#006B50" d="M-5 -5 -3 -3 -3 3 0 6 3 3 5 5 0 10 -3 7 -3 9 -4 10 -5 9Z"/>
          <path fill="#00AD83" d="M-4 -5 0 -9 4 -5 4.5 -4.5 4.5 4.5 4 4 3 3 3 -3 0 -6 -3 -3 -3 3 -4 4Z"/>
          <path fill="#00C9A7" d="M4 -4 5 -5 5 5 4 4Z"/>
          <path fill="#86EFAC" d="M-5 -5 0 -10 5 -5 4 -4 0 -8 -4 -4Z"/>
          <path fill="#00C9A7" d="M-4 4 -3 3 0 6 3 3 4 4 0 8Z"/>
          <path fill="#00AD83" d="M-4 6 -3 7 -3 9 -4 10Z"/>
        </g>
      )}
    </svg>
  );
}
