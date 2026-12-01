import { css } from "styled-components";

/* Squircle corners where the browser draws them (corner-shape), and a plain
   rounded corner elsewhere. A squircle curves less than a circle of the same
   radius, so it takes the larger radius to read as rounded. "top" rounds only
   the top corners, for a header that has to follow its card's outline. */
export const squircle = (
  fallbackRadius: string,
  squircleRadius: string,
  corners: "all" | "top" = "all",
) =>
  corners === "all"
    ? css`
        border-radius: ${fallbackRadius};
        @supports (corner-shape: squircle) {
          border-radius: ${squircleRadius};
          corner-shape: squircle;
        }
      `
    : css`
        border-top-left-radius: ${fallbackRadius};
        border-top-right-radius: ${fallbackRadius};
        @supports (corner-shape: squircle) {
          border-top-left-radius: ${squircleRadius};
          border-top-right-radius: ${squircleRadius};
          corner-shape: squircle;
        }
      `;
