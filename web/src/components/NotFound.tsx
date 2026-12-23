import { useEffect } from "react";
import { onLinkClick } from "../router";

export function NotFound({
  message = "Sorry, this page doesn't exist.",
  home = true,
}: {
  message?: string;
  home?: boolean;
}) {
  useEffect(() => {
    document.title = "404";
  }, []);
  return (
    <main className="not-found">
      <svg viewBox="0 0 660 340" preserveAspectRatio="xMinYMax meet" aria-hidden="true">
        <text transform="translate(30 320) rotate(-9)">4</text>
        <text transform="translate(215 335) rotate(4)">0</text>
        <text transform="translate(410 290) rotate(19)">4</text>
      </svg>
      <div>
        <h1>{message}</h1>
        {home && (
          <a href="/" onClick={onLinkClick}>
            Back to list
          </a>
        )}
      </div>
    </main>
  );
}
