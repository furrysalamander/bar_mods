import type { ReactNode, SVGProps } from "react";

type IconName =
  | "chat"
  | "box"
  | "layers"
  | "book"
  | "plus"
  | "send"
  | "stop"
  | "copy"
  | "trash"
  | "file"
  | "check"
  | "alert"
  | "sidebar"
  | "refresh"
  | "download"
  | "spark";

const paths: Record<IconName, ReactNode> = {
  chat: <path d="M4 5h16v11H9l-5 4V5Z" />,
  box: <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Zm0 0v9m8-4.5L12 12 4 7.5" />,
  layers: <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5m-18 4 9 5 9-5" />,
  book: <path d="M5 4h10a4 4 0 0 1 4 4v12H7a2 2 0 0 1-2-2V4Zm2 12h12" />,
  plus: <path d="M12 5v14M5 12h14" />,
  send: <path d="m4 4 16 8-16 8 3-8-3-8Zm3 8h13" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  copy: <path d="M8 8h11v11H8V8Zm-3 8H4V4h12v1" />,
  trash: <path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13M10 11v5m4-5v5" />,
  file: <path d="M6 3h8l4 4v14H6V3Zm8 0v4h4" />,
  check: <path d="m5 12 4 4L19 6" />,
  alert: <path d="M12 4 3 20h18L12 4Zm0 5v5m0 3v.5" />,
  sidebar: <path d="M4 5h16v14H4V5Zm5 0v14" />,
  refresh: <path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6" />,
  download: <path d="M12 4v11m-4-4 4 4 4-4M5 20h14" />,
  spark: <path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" />,
};

export function Icon({
  name,
  size = 18,
  ...props
}: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {paths[name]}
    </svg>
  );
}
